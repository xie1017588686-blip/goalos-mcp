import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {initHome,openService} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {handleHostEvent} from '../src/glow/host.mjs'
import {decisionReader,pickPreference,routeText} from '../src/glow/decision-context.mjs'

const probe='需要在附近两个场地里选择一个展出地点，先看什么？'
const card={scope:'general',stage:'choose',question:'参观者能不能自己到达场地？',unless:'这一次明确线上展示就略过',
  situations:['选择一个展出地点','两个场地先比较什么','场馆的接驳条件'],exclude:['翻译展出地点','线上展示']}
const owner={thread:'e'.repeat(24)}
const peer={thread:'a'.repeat(24)}
function setup(t){
  const base=realpathSync(tmpdir()),root=mkdtempSync(path.join(base,'decision-'))
  const home=path.join(root,'local')
  initHome(home,root)
  const s=openService(home,{scan:false})
  t.after(()=>{s.close();assert.equal(path.dirname(realpathSync(root)),base);rmSync(root,{recursive:true,force:true})})
  const call=(name,args,ctx=owner)=>s.call(name,args,'mcp',ctx)
  const work=call('new_work',{title:'春天的陶瓷展',project:'艺术'}).id
  const meta=()=>{const b=call('brief',{work});return {work,expected:b.expected,generation:b.handoff.generation,phase:b.handoff.phase}}
  const {generation,expected}=meta()
  call('listen',{work,generation,expected,mode:'take',assignment:'请你继续做',query:'请你继续做。'})
  function say(kind='preference',frame='preference',quote='我想让来的人方便到场',topic='场地'){
    const b=meta()
    return call('listen',{work,expected:b.expected,mode:'record',query:quote,points:[{topic,quote,kind,frame}]}).saved[0].id
  }
  const evidence=[say()]
  let index=0
  const add=(partial={})=>call('note_preference',{...meta(),action:'add',card:{...card,evidence,...partial},request:'topic-'+ ++index})
  return {s,work,home,root,meta,call,say,add,evidence}
}
test('a single decision hint follows context and time, not a list of stored identities',t=>{
  const {s,work,call,add,meta,evidence}=setup(t)
  const a=add()
  const args={work,query:probe,budget:3800}
  const first=call('recall',args)
  assert.equal(first.decisionHint.question,card.question)
  assert.equal(first.decisionHint.unless,card.unless)
  assert.ok(!('situations' in first.decisionHint)&&!JSON.stringify(first.decisionHint).includes(evidence[0]))
  assert.equal(first.decisionHint.id,a.id)
  assert.equal(call('recall',args).decisionHint,undefined)
  assert.equal(call('compose',args).evidence.decisionHint,undefined)
  assert.equal(call('recall',args,peer).decisionHint.id,a.id)
  const offer=decisionReader(()=>1)
  const tiny={work:{id:work},items:['a'.repeat(1640)]}
  offer(s.db,tiny,args,{...owner,origin:'mcp'},1700)
  assert.equal(tiny.decisionHint,undefined)
  const named=()=>call('decision_context',{work,stage:'choose',id:a.id,revision:a.revision})
  assert.equal(named().item.id,a.id)
  assert.equal(call('decision_context',{work,stage:'choose'}).options[0].situation,card.situations[0])
  assert.deepEqual(call('decision_context',{work,stage:'verify',query:probe}),{})
  assert.deepEqual(call('decision_context',{work,stage:'routine',query:probe}),{})
  for(const q of [{at:new Date().toISOString()},{known:new Date().toISOString()},{budget:1200},{stage:'routine'},
    {query:probe+'最后改成线上展示。'},{query:'这个人什么时候来'},{query:'请把这次的展览活动时间加两个小时'},{query:probe+'，无需查看凭据。'}]){
    assert.equal(call('recall',{...args,...q},{}).decisionHint,undefined,JSON.stringify(q))
  }
  const revised=call('note_preference',{...meta(),id:a.id,revision:a.revision,action:'revise',request:'second',reason:'调整语气',
    card:{...card,evidence,question:'场地周围的交通是否方便？'}})
  assert.deepEqual(named(),{})
  assert.equal(call('recall',args).decisionHint.revision,revised.revision)
  call('note_preference',{...meta(),id:a.id,revision:revised.revision,action:'retire',request:'last',reason:'本次先停用'})
  assert.deepEqual(call('decision_context',{work,query:probe}),{})
  assert.equal(call('recall',args,{}).decisionHint,undefined)
  const hist=call('decision_context',{history:true,work,id:a.id})
  assert.equal(hist.items.length,3)
  assert.throws(()=>call('decision_context',{history:true,work,id:a.id},peer))
})
test('long speech catches a late topic, keeps privacy, ignores turns already shown and reads no history on a clock snapshot',t=>{
  const {work,call,add}=setup(t)
  const id=add().id
  const query='沿路走走，我当时记得有个问题。'.repeat(192)+probe
  assert.ok(query.length>2000)
  assert.ok(routeText(query).length<=2000&&routeText(query).endsWith(probe))
  assert.equal(call('recall',{work,query,budget:5400}).decisionHint?.id,id)
  assert.equal(call('compose',{work,query,budget:5400},peer).evidence.decisionHint?.id,id)
  assert.equal(call('compose',{work,query,budget:5400,offset:4},{}).evidence.decisionHint,undefined)
  assert.equal(call('recall',{work,query:probe+'中途选用私钥',budget:5400},{}).decisionHint,undefined)
  assert.throws(()=>call('recall',{work,query:'字'.repeat(16001)}),/compose/)
})
test('only a constant route, never a personalized question, can enter host developer text',async t=>{
  const {s,home,root,work,add}=setup(t)
  const id=add().id
  const session='7ac85dcd-032c-4b72-8ee8-e9f0fcf7caa9'
  const run=async prompt=>(await handleHostEvent({cwd:root,session_id:session,thread_id:session,turn_id:'3b193f3d-02ab-4ef8-a020-ecbd056c5e55',
    hook_event_name:'UserPromptSubmit',prompt},{home,cwd:root,env:{}})).hookSpecificOutput.additionalContext
  const hint=await run('这里的环境还不错。'.repeat(132)+probe)
  assert.match(hint,/decisionHint/)
  for(const literal of [card.question,card.unless,id,...card.situations,'陶瓷展',probe])assert(!hint.includes(literal))
  assert(!/decisionHint/.test(await run('换个文件夹')))
  assert(!/decisionHint/.test(await run(probe+' 涉及密码')))
  assert(!/decisionHint/.test(await run(probe+' '.repeat(17)+'线上展示')))
  const tool=extension(s).tools
  for(const name of ['note_preference','decision_context']){
    const m=tool.find(x=>x.name===name)
    assert.equal(m.annotations.readOnlyHint,name==='decision_context')
  }
  assert.equal(s.call('recall',{work,query:probe,budget:1700},'hook').decisionHint,undefined)
})
test('ambiguous examples do not break ties, and an explicit stage can retrieve a fitting question',()=>{
  const b={...card,stage:'verify',question:'验收办法是什么'}
  assert.equal(pickPreference([card,b],probe),undefined)
  assert.equal(pickPreference([card,b],probe,'verify').question,b.question)
  assert.equal(pickPreference([card],'场地'.repeat(32)),undefined)
  assert.equal(pickPreference([card],'参观者能不能自己到达？'),undefined)
  for(const literal of ['“选择一个展出地点”','「两个场地先比较什么」','《选择一个展出地点》','\x60选择一个展出地点\x60']){
    assert.equal(pickPreference([card],'帮我翻译这段文字'+literal),undefined)
  }
  assert.equal(pickPreference([card],'> 选择一个展出地点\n改一个字'),undefined)
  assert.equal(pickPreference([card],'先放下「已经决定」这个说法。'+probe),card)
})
test('a meaning supplied by the caller can bridge a paraphrase without pushing broad hints into ordinary lookups',t=>{
  const {call,work,add}=setup(t)
  const entry=add()
  const q={work,query:'哪个馆对推着婴儿车的家庭友好？',budget:4800}
  assert.equal(call('recall',q).decisionOptions,undefined)
  const response=call('recall',{...q,stage:'choose'})
  assert.equal(response.decisionHint,undefined)
  assert.equal(response.decisionOptions[0].id,entry.id)
  assert.equal(response.decisionOptions[0].question,undefined)
  assert.equal(call('recall',{...q,stage:'choose'}).decisionOptions,undefined)
  assert.equal(call('decision_context',{id:entry.id,revision:entry.revision,work}).item.question,card.question)
  assert.equal(call('recall',{...q,stage:'routine'}).decisionOptions,undefined)
  const excluded=call('recall',{...q,query:'线上展示时的无障碍浏览',stage:'choose'},peer)
  assert(!excluded.decisionOptions&&!excluded.decisionHint)
})
test('the reader can reach older options without injecting an entire growing catalog',t=>{
  const {call,work,add}=setup(t)
  const ids=Array.from({length:7},(_,i)=>add({question:'是否适合场地'+i+'？'}).id)
  const read=(opts={})=>call('decision_context',{work,stage:'choose',...opts})
  const one=read(),two=read({offset:one.nextOffset})
  assert.equal(one.options.length,4)
  assert.equal(one.nextOffset,4)
  assert.equal(two.options.length,3)
  assert.equal(two.nextOffset,undefined)
  const all=[...one.options,...two.options]
  assert.deepEqual(all.map(o=>o.id).sort(),ids.sort())
  assert(all.every(o=>!o.question&&!o.unless))
  assert.throws(()=>read({limit:5}))
  assert.throws(()=>read({offset:1,query:probe}))
  assert.throws(()=>read({offset:-1}))
  assert.throws(()=>read({offset:0,id:ids[0],revision:1}))
})
test('a full page may use event ids in place of optional thread links without sacrificing any decisions or facts',t=>{
  const {work,s,add}=setup(t)
  const entry=add()
  const args={work,query:probe,stage:'choose'}
  const service=()=>decisionReader(()=>1)
  const ctx={...owner,origin:'mcp'}
  const core={work:{id:work},note:'用 open_record 复查',carry:[{topic:'交付',quote:'只在这里'}],
    handoff:{owner:'self',blockedOrAwaited:1,waiting:2},sources:[{document:'原件.md',excerpt:'甲'.repeat(1100)}],
    items:[{id:'e_'+'e'.repeat(32),kind:'hold',body:'保留限制',source:'原件.md'},
      ...[1,2,3,4].map(n=>({id:'e_'+String(n).repeat(32),kind:'change',body:'保留原话',time:'2026-01-01',
        source:'codex://threads/11111111-2222-3333-4444-555555555555#turn-99999999-9999-9999-9999-999999999999'}))]}
  const size=JSON.stringify(core).length
  const page=structuredClone(core)
  service()(s.db,page,args,ctx,size)
  assert.equal(page.decisionHint.id,entry.id)
  assert(JSON.stringify(page).length<=size)
  assert.equal(page.items[0].source,'原件.md')
  delete page.decisionHint
  page.items.forEach((item,i)=>{if(!item.source)item.source=core.items[i].source})
  assert.deepEqual(page,core)
  const packed=structuredClone(core)
  packed.items=packed.items.slice(0,2)
  packed.sources[0].excerpt+='甲'.repeat(700)
  const only=structuredClone(packed)
  const at=JSON.stringify(packed).length+48
  service()(s.db,only,args,ctx,at)
  assert(!only.decisionHint&&only.decisionOptions?.[0]?.id===entry.id)
  assert(JSON.stringify(only).length<=at)
  const full=structuredClone(packed),offer=service()
  offer(s.db,full,args,ctx,1700)
  assert.deepEqual(full,packed)
  offer(s.db,full,args,ctx,5000)
  assert.equal(full.decisionHint.id,entry.id)
})
test('short explicit decisions can still use the index while passive reads, routines and snapshots stay quiet',t=>{
  const {call,work,add}=setup(t)
  const pref=add()
  const query='哪家馆更适合这次家庭出行？'
  const req={work,query,stage:'choose'}
  let n=0
  const fresh=()=>({thread:(++n).toString(16).padStart(24,'0')})
  const tiny=(args)=>call('recall',args,fresh())
  for(const budget of [600,900,1000,1500,1699]){
    const packed=tiny({...req,budget})
    assert(JSON.stringify(packed).length<=Math.max(900,budget))
    assert.equal(packed.decisionOptions?.[0]?.id,pref.id)
    const short=call('compose',{...req,budget},fresh()).evidence
    assert.equal(short.decisionOptions?.[0]?.id,pref.id)
    assert(JSON.stringify(short).length<=Math.max(900,budget))
    const strong=tiny({...req,query:probe,budget})
    assert.equal(strong.decisionHint?.id??strong.decisionOptions?.[0]?.id,pref.id)
    for(const opts of [{stage:undefined,query:probe},{stage:'routine'},{query:'“'+probe+'”'},
      {known:new Date().toISOString()},{at:new Date().toISOString()},{query:'这是访问密钥，'+probe},{query:'线上展示的场地哪一个好？'}]){
      const v=tiny({...req,...opts,budget})
      assert(!v.decisionHint&&!v.decisionOptions)
    }
  }
  const a=call('recall',{...req,budget:1000},owner)
  const b=call('recall',{...req,budget:1000},owner)
  assert(a.decisionOptions&&!b.decisionOptions&&!b.decisionHint)
  assert.equal(call('decision_context',{id:pref.id,revision:pref.revision}).item.question,card.question)
})
test('a readable question in a short index has no new authority or ranking weight and can change without a restart',t=>{
  const {call,work,add,meta,evidence,s}=setup(t)
  const cue='来选展馆时，推车的家庭能独自抵达吗？'
  const saved=add({cue})
  const req={work,stage:'choose',budget:1000,query:'两个选项，家庭出行考虑哪家？'}
  const short=call('recall',req)
  assert.equal(short.decisionOptions[0].situation,cue)
  assert.equal(call('decision_context',{work,stage:'choose'}).options[0].situation,cue)
  assert.deepEqual(call('decision_context',{work,query:cue}),{})
  assert.equal(call('decision_context',{work,id:saved.id,revision:1}).item.unless,card.unless)
  const revised={...card,evidence,cue:'通勤条件类似时，无车家庭能抵达吗？'}
  const updated=call('note_preference',{...meta(),id:saved.id,revision:1,action:'revise',request:'cue-edit',reason:'问题更具体',card:revised})
  const next=call('recall',req)
  assert.equal(next.decisionOptions[0].situation,revised.cue)
  assert.equal(next.decisionOptions[0].revision,2)
  assert.equal(call('decision_context',{work,id:updated.id,revision:2}).item.question,card.question)
  assert.deepEqual(call('decision_context',{work,id:updated.id,revision:1}),{})
  const tiny={work:{id:work},items:['q'.repeat(1020)]}
  const fallback={id:updated.id,stage:'choose',revision:2,situation:card.situations[0]}
  const size=JSON.stringify({...tiny,decisionOptions:[fallback]}).length
  decisionReader()(s.db,tiny,req,{...peer,origin:'mcp'},size)
  assert.deepEqual(tiny.decisionOptions,[fallback])
  for(const bad of ['https://example.org/link','E:/example/person','a@website.example','字'.repeat(43),'   ']){
    assert.throws(()=>add({cue:bad,question:'只看合适的表达吗？'}))
  }
})
test('a second plausible kind of decision suppresses the implicit pick; the caller can still choose deliberately',()=>{
  const other={...card,stage:'create',exclude:[],situations:['制作导览图示','宣传材料放在正面']}
  const mixed=probe+' 也考虑一下展览的宣传材料。'
  assert.equal(pickPreference([other,card],mixed),undefined)
  assert.equal(pickPreference([other,card],mixed,'choose').stage,'choose')
  assert.equal(pickPreference([other,card],"Here's my thought. "+probe).stage,'choose')
})
test('reported and hypothetical thoughts cannot masquerade as personal preferences',t=>{
  const {say,add}=setup(t)
  for(const frame of ['reported','tentative','illustration']){
    const e=say('preference',frame,'有同事说下次想去另一处'+frame,'场景'+frame)
    assert.throws(()=>add({evidence:[e]}))
  }
})
test('a disabled capture setting disables default suggestions, explicit review remains possible',t=>{
  const {call,work,s,add}=setup(t)
  const r=add()
  s.call('set_preference',{name:'capture',value:'off',expected:0},'ui')
  assert.equal(call('recall',{work,query:probe,budget:3000}).decisionHint,undefined)
  assert.equal(call('decision_context',{work,query:probe}).item.id,r.id)
})
