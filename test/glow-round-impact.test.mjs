import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {openStore} from '../src/glow/store.mjs'
import {createWork,lastSeq} from '../src/glow/journal.mjs'
import {continuity,ensureContinuity} from '../src/glow/continuity.mjs'
import {ensurePoints,recordWithBasis} from '../src/glow/points.mjs'
import {ensureContext} from '../src/glow/context.mjs'
import {ensureImpacts} from '../src/glow/impacts.mjs'
import {ensureOverrides} from '../src/glow/validity.mjs'
import {closeRound,reviewRoundClue,roundClues,roundStatus} from '../src/glow/rounds.mjs'
import {initHome,openService} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'

const sixHours=6*3600000
const version='clue-trial'
function fixture(t){
  const db=openStore(':memory:',process.cwd())
  t.after(()=>db.close())
  ensureContinuity(db);ensurePoints(db);ensureContext(db);ensureImpacts(db);ensureOverrides(db)
  const now=Date.now()+3000
  function project(id,label){
    db.prepare("INSERT INTO works(id,project,title,created,category) VALUES(?,?,?,?,'project')")
      .run(id,label,label,new Date().toISOString())
  }
  project('trial-project','合成影像')
  project('other-project','另一项目')
  const lead=createWork(db,{title:'检查分辨率',parent:'trial-project'}).id
  const task=createWork(db,{title:'保留可辨细节',parent:'trial-project'}).id
  const outsider=createWork(db,{title:'另一项目同名任务',parent:'other-project'}).id
  const detached=createWork(db,{title:'同显示名的独立工作',project:'合成影像'}).id
  const owner={thread:'b'.repeat(24),origin:'mcp',profileHash:'synthetic'}
  const other={...owner,thread:'c'.repeat(24)}
  const read=(work=lead,extra={},time=now,ctx=owner)=>roundStatus(db,{work,...extra},ctx,version,time)
  const take=(work,ctx=owner)=>continuity(db,'take',{work,expectedGeneration:read(work).generation},ctx)
  for(const work of [lead,task,outsider,detached])take(work)
  const record=(work,fields,ctx=owner)=>recordWithBasis(db,{work,...fields},ctx.origin,ctx)
  const save=(data,time=now,ctx=owner)=>closeRound(db,data,ctx,version,time)
  const review=(data,ctx=owner)=>reviewRoundClue(db,data,ctx,version,now)
  return {db,now,lead,task,outsider,detached,owner,other,take,read,save,review,record}
}
function input(q,{target=q.task,basis,request='first',time=q.now}={}){
  const {work,expected,generation,phase,receipt}=q.read(q.lead,{},time)
  return {work,expected,generation,phase,receipt,request,purpose:'核对影像输出是否保留小字',
    isolation:'separate-worker',source:'https://example.org/round-notes',change:'主线候选只覆盖了高清输出',
    next:'比较低分辨率的小字边缘',findings:[
      {id:'main',agent:'primary',lane:'mature',units:9,question:'高清输出如何复核',outcome:'主线采用大图对比',source:'https://example.org/primary-answer'},
      {id:'blind',agent:'distinct',lane:'independent',units:1,question:'旧设备怎样辨字',outcome:'同样字宽的界面使用位图',source:'https://example.org/independent#example'}],
    clues:[{finding:'blind',target,targetPhase:q.read(target,{},time).phase,...(basis&&{basis}),
      assumption:'小字必须重做编辑器才能辨认',impact:'若独立样片能辨字，可省掉编辑器重做',
      check:'用旧设备打开三份编号未知的样片，记录哪些字可辨'}]}
}
const history=(q,n=1,time=q.now)=>q.read(q.lead,{role:'history',round:n},time).rounds[0]
function proof(q,id,extra={}){
  return q.record(q.task,{kind:'evidence',audience:'background',title:'旧机试读',body:'现有界面两份样片可辨',
    reason:'事前预期三份都难认',keep:'新设备继续用原方案',source:'https://example.org/target-sample',
    next:'换一份实际分析页复验',refs:[id],...extra})
}
function action(q,id,work,extra={}){
  const {expected,generation,phase}=q.read(work)
  return {id,work,expected,generation,phase,request:'verify-one',action:'verify',reason:'原假设只在特殊分辨率成立',...extra}
}

test('a new receiver can locate an actual independent counterexample without copying source work into its brief',t=>{
  const q=fixture(t),{db,lead,task,outsider,now}=q
  assert.equal(roundClues(db,task),null)
  const before=lastSeq(db,task)
  const data=input(q)
  const done=q.save(data)
  const [clue]=done.clues
  assert.deepEqual(clue,{id:clue.id,n:1,work:lead})
  assert.equal(lastSeq(db,task),before)
  assert.equal(done.expected,lastSeq(db,lead))
  assert.deepEqual(q.save(data).clues,done.clues)
  assert.deepEqual(roundClues(db,task),[clue])
  assert.equal(roundClues(db,outsider),null)
  assert.deepEqual(q.read(task).clues,[clue])
  assert.deepEqual(q.read(lead).previous.clues,[clue])
  assert.equal(q.read(lead).nextAt,new Date(now+sixHours).toISOString())
  const [detail]=history(q).clues
  assert.equal(detail.state,'pending')
  assert.equal(detail.check,data.clues[0].check)
  assert.equal(detail.impact,data.clues[0].impact)
  assert.equal(detail.source,data.findings[1].source)
  assert.equal(detail.finding,data.findings[1].id)
  assert.deepEqual(q.read(task,{role:'independent',round:1}),{
    role:'independent',version,budget:q.read(lead).budget,note:q.read(lead,{role:'independent'}).note})
  assert.equal(history(q,2),undefined)
})

test('proof alone, a stale owner, altered retry and unrelated evidence cannot silently resolve a clue',t=>{
  const q=fixture(t),{db,task,owner,other}=q
  const {id}=q.save(input(q)).clues[0]
  const ordinary=proof(q,id,{refs:[]})
  assert.throws(()=>q.review(action(q,id,task,{evidence:ordinary.id})),/引用此线索/)
  const observed=proof(q,id)
  assert.equal(roundClues(db,task)[0].id,id)
  const old=action(q,id,task,{evidence:observed.id})
  q.take(task,other)
  assert.throws(()=>q.review(old,owner),/负责人或阶段/)
  const now=action(q,id,task,{evidence:observed.id})
  assert.throws(()=>q.review(now,{...other,child:true}),/当前会话负责人/)
  assert.throws(()=>q.review({...now,expected:0},other),/有新记录/)
  const result=q.review(now,other)
  assert.equal(result.state,'verified')
  assert.equal(result.expected,lastSeq(db,task))
  assert.equal(q.review(now,other).repeated,true)
  assert.throws(()=>q.review({...now,reason:'改写已登记结论'},other),/数据发生变化/)
  assert.equal(roundClues(db,task),null)
  assert.equal(history(q).clues[0].review.evidence,observed.id)
  q.record(task,{kind:'withdraw',title:'试验原件无效',replaces:observed.id},other)
  assert.equal(roundClues(db,task)[0].id,id)
  assert.equal(q.review(now,other).state,'pending')
})

test('basis and stage changes retire pointers, duplicate rounds do not requeue them, and withdrawal leaves a history',t=>{
  const q=fixture(t),{db,lead,task,owner,now}=q
  const premise=q.record(task,{kind:'decision',title:'交付保留兼容方案',body:'现行输出仍按旧设备限制'}).id
  const original=input(q,{basis:premise})
  original.clues.push({...original.clues[0],basis:undefined,assumption:'静态小字必须独立生成样片'})
  delete original.clues[1].basis
  const [first,second]=q.save(original).clues
  const withdrawn=q.review(action(q,second.id,lead,{action:'withdraw',reason:'更好的基线已覆盖'}))
  assert.equal(withdrawn.state,'withdrawn')
  assert.deepEqual(roundClues(db,task),[first])
  const more=now+sixHours
  const duplicate=q.save(input(q,{basis:premise,request:'next',time:more}),more)
  assert.equal(duplicate.clues,undefined)
  assert.deepEqual(roundClues(db,task),[first])
  q.record(task,{kind:'decision',title:'改用大字验收',body:'另用新版显示环境',replaces:premise})
  assert.equal(roundClues(db,task),null)
  assert.deepEqual(history(q).clues.map(c=>[c.state,c.because]),[['expired','basis'],['withdrawn',undefined]])
  const later=more+sixHours
  const newer=q.save(input(q,{request:'third',time:later}),later).clues[0]
  const route=q.read(task)
  continuity(db,'phase',{work:task,generation:route.generation,phase:route.phase,label:'下一阶段'},owner)
  assert.equal(roundClues(db,task),null)
  assert.equal(history(q,3,later).clues[0].because,'phase')
  assert.equal(history(q,3,later).clues[0].id,newer.id)
})

test('wrong pathways and scopes fail atomically and ordinary rounds retain the previous contract',t=>{
  const q=fixture(t),{db,lead,task,outsider,detached,other}=q
  const before=lastSeq(db,lead)
  for(const mutate of [
    a=>{a.clues[0].finding='main'},a=>{a.clues[0].target=outsider},a=>{a.clues[0].target=detached},
    a=>{delete a.clues[0].targetPhase},a=>{a.clues[0].targetPhase++},
    a=>{a.clues.push({...a.clues[0],check:'联系 person@private.example 核对'})},
    a=>{a.clues.push({...a.clues[0],basis:'unknown-event'})}
  ]){
    const data=input(q);mutate(data)
    assert.throws(()=>q.save(data))
    assert.equal(lastSeq(db,lead),before)
    assert.equal(q.read().round,1)
    assert.equal(roundClues(db,task),null)
  }
  q.take(task,other)
  assert.throws(()=>q.save(input(q)),/自己负责/)
  const data=input(q)
  delete data.clues
  assert.equal(q.save(data).n,1)
  assert.equal(q.read().previous.clues,undefined)
  assert.equal(history(q).clues,undefined)
})

test('MCP continuation reads the persisted pointer, inputs an actual check and records a result without adopting it',t=>{
  const root=mkdtempSync(fileURLToPath(new URL('./.goalos-test-round-impact-',import.meta.url)))
  const home=path.join(root,'test-home')
  let service
  t.after(()=>{service?.close();rmSync(root,{recursive:true,force:true})})
  initHome(home,root)
  service=openService(home,{scan:false})
  const self={threadId:'d98eef93-7477-4da2-8807-1f8a70fe9d15'}
  const stranger={threadId:'e07a9918-28cd-4f9a-9bf4-b2b74ecc5826'}
  const tool=name=>extension(service).tools.find(t=>t.name===name)
  const call=(name,args,meta=self)=>tool(name).run(null,args,meta)
  const work=call('new_work',{title:'拟交付的样片'}).id
  const b=call('brief',{work})
  const handoff=call('listen',{work,mode:'take',query:'接下来你继续做。',assignment:'接下来你继续做',
    expected:b.expected,generation:b.handoff.generation})
  assert.equal(handoff.effect.owner,'self')
  const restriction=call('listen',{work,mode:'record',query:'这次先不发给客户。',expected:call('brief',{work}).expected,
    points:[{topic:'交付限制',kind:'hold',quote:'这次先不发给客户'}]}).saved[0].id
  const q={lead:work,task:work,read:()=>call('learning_round',{work})}
  const payload=input(q)
  delete payload.clues[0].target
  delete payload.clues[0].targetPhase
  assert.equal(tool('review_round_clue').annotations.readOnlyHint,false)
  const [pointer]=call('finish_round',payload).clues
  service.close()
  service=openService(home,{scan:false})
  assert.deepEqual(call('brief',{work}).roundClues,[pointer])
  assert.equal(call('brief',{work},stranger).roundClues,undefined)
  assert.equal(call('brief',{work,known:new Date().toISOString()}).roundClues,undefined)
  assert.equal(call('learning_round',{work,role:'independent'},stranger).clues,undefined)
  assert.equal(call('open_record',{id:pointer.id}).next,payload.clues[0].check)
  assert.equal(call('learning_round',{work,role:'history',round:pointer.n}).rounds[0].clues[0].state,'pending')
  const evidence=call('remember',{work,kind:'evidence',audience:'background',title:'已用旧设备盲测样片',
    reason:'预期小字会失去关键细节',body:'三份中两份能读对，但第三份失败',source:'https://example.org/reading-trial',
    keep:'低对比度样本仍需改稿',next:'下次换三份最终投放分辨率的样片',refs:[pointer.id]}).id
  const {expected,generation,phase}=q.read()
  const review={work,id:pointer.id,expected,generation,phase,action:'verify',request:'mcp-proof',
    evidence,reason:'常态样片可保留现有工具，低对比度继续做小试'}
  assert.throws(()=>call('review_round_clue',review,stranger),/负责人或阶段/)
  assert.equal(call('review_round_clue',review).state,'verified')
  const current=call('brief',{work})
  assert.equal(current.roundClues,undefined)
  assert.ok(current.active.some(item=>item.id===restriction&&item.kind==='hold'))
  assert.equal(call('lessons',{work}).items.length,0)
})
