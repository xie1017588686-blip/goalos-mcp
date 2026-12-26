import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {initHome,openService} from '../src/glow/service.mjs'
import {workBrief,workBriefSchema} from '../src/glow/work-brief.mjs'

function lab(t){
  const temp=realpathSync(tmpdir()),root=mkdtempSync(path.join(temp,'glow-work-brief-'))
  const home=path.join(root,'store')
  initHome(home,root)
  const service=openService(home,{scan:false})
  t.after(()=>{
    service.close()
    assert.equal(realpathSync(root),root)
    assert.equal(path.dirname(root),temp)
    assert.match(path.basename(root),/^glow-work-brief-/)
    rmSync(root,{recursive:true,force:true})
  })
  const ctx={origin:'local',thread:randomBytes(12).toString('hex')}
  const work=service.call('new_work',{title:'纸张比较',project:'样本'}).id
  const call=(name,args={})=>service.call(name,{work,...args},ctx.origin,ctx)
  const state=()=>{
    const {handoff:{generation,phase},expected}=call('brief')
    return {generation,phase,expected}
  }
  const listen=(points,extra={})=>call('listen',{mode:'record',query:points.map(p=>p.quote).join('。'),points,...extra})
  const take='你来接着做。'
  const goal='让读者分清两种纸的用途',keep='只用公开样张'
  const hidden=randomBytes(10).toString('hex')
  const a=listen([{topic:hidden,kind:'goal',quote:goal,summary:'比较两类用纸'},
    {topic:'材料',kind:'decision',aspect:'scope',quote:keep},
    {topic:'风格',kind:'example',quote:'比如'+hidden}],
    {...state(),mode:'take',query:take+goal+'。'+keep+'。比如'+hidden,assignment:take,
      plan:{purpose:hidden,result:'成稿',next:'准备'+hidden,checks:['对照样张']}})
  assert.equal(a.effect.owner,'self')
  assert.deepEqual(a.declined,[])
  const [g,k,x]=a.saved.map(p=>p.id)
  const record=(kind,body,extra={})=>call('remember',{kind,title:hidden,source:'样张'+hidden,body,...extra}).id
  const run=(args={},origin=ctx)=>workBrief(service.db,{work,role:'executor',...args},origin)
  return {work,service,ctx,run,listen,state,record,call,goal,keep,hidden,g,k,x,plan:a.planId}
}

test('separate original speech, interpretation, advice, evidence and independent material without writing',t=>{
  const {service,run,state,record,g,k,x,hidden,goal,keep,plan}=lab(t)
  const advice=record('idea','建议'+hidden),counter=record('evidence','实测'+hidden)
  const raw=record('quote','样张标签'+hidden)
  const input={...state(),scope:[g,k,x,plan],advice:[advice],counter:[counter],materials:[raw]}
  const writes=()=>service.db.prepare('SELECT total_changes() AS n').get().n
  const before=writes()
  const out=run(input)
  assert.equal(out.status,'ready',JSON.stringify(out))
  assert.deepEqual(out.control.origins,[{id:g,source:'submitted'},{id:k,source:'submitted'}])
  assert.equal(out.packet.purpose[0].quote,goal)
  assert.equal(out.packet.limits[0].quote,keep)
  assert.equal(out.packet.purpose[0].reading,undefined)
  assert.deepEqual(out.packet.referenceOnly.map(x=>x.id),[x])
  assert.deepEqual(out.packet.inference.map(x=>x.id),[g,plan])
  assert.equal(out.packet.advice[0].id,advice)
  assert.equal(out.packet.counter[0].id,counter)
  const blind={...input,role:'challenger'}
  assert.equal(run(blind).status,'blocked')
  assert.equal(run({...blind,neutral:[g,k,x,raw]}).packet,undefined)
  const b=run({...blind,neutral:[g,k,raw]})
  assert.equal(b.status,'ready')
  assert.deepEqual(b.packet,{role:'challenger',purpose:[goal],limits:[keep],materials:[raw]})
  assert.ok(!JSON.stringify(b).includes(hidden))
  assert.deepEqual(b.control.referenceOnly,[x,plan,advice,counter])
  assert.equal(run({role:'challenger',previous:b.receipt}).status,'blocked')
  assert.equal(writes(),before)
})

test('reuse a scope after chatter, trace only the corrected item and its basedOn descendants',t=>{
  const {run,state,listen,record,g,k,plan}=lab(t)
  const draft=record('progress','样张说明',{basedOn:[k]})
  const layout=record('progress','说明排版',{basedOn:[draft]})
  const parallel=record('progress','另一段',{refs:[k],basedOn:[g]})
  const {receipt}=run({...state(),scope:[g,k]})
  listen([{topic:'闲谈',kind:'interest',quote:'这张我也挺喜欢'}],{mode:'discuss'})
  const second=run({previous:receipt})
  assert.equal(second.status,'ready')
  assert.deepEqual(second.packet.limits.map(x=>x.id),[k])
  const next=listen([{topic:'材料',kind:'correction',aspect:'scope',quote:'只用公开的再生纸样张',target:k}],state()).saved[0].id
  const stale=run({previous:receipt})
  assert.equal(stale.status,'recheck')
  assert.equal(stale.packet,undefined)
  assert.ok(stale.control.recheck.some(x=>x.id===k&&x.after===next))
  assert.deepEqual(stale.control.unchanged,[g])
  assert.deepEqual(new Set(stale.control.affected),new Set([draft,layout,plan]))
  assert.ok(!stale.control.affected.includes(parallel))
  const fresh=run({previous:receipt,replace:[{before:k,after:next}],expected:state().expected})
  assert.equal(fresh.status,'ready',JSON.stringify(fresh))
  assert.deepEqual(fresh.receipt.scope,[g,next])
  assert.equal(fresh.packet.limits[0].replaces,k)
  assert.equal(run({previous:receipt,replace:[{before:k,after:parallel}],expected:state().expected}).status,'blocked')
})

test('rejects foreign, tentative, unlocated and dependent raw material, hidden constraints, stale phases and child calls',t=>{
  const {run,state,service,ctx,record,listen,call,g,k,x}=lab(t)
  const other=service.call('new_work',{title:'另一本',project:'无关'}).id
  const foreign=call('remember',{work:other,kind:'quote',title:'其他样本',body:'原料'}).id
  const idea=record('idea','仅供参考')
  const derivative=record('evidence','派生',{basedOn:[k]})
  const unsourced=record('evidence','没有定位',{source:''})
  const pending=listen([{topic:'数量',kind:'uncertain',quote:'数量还没确定'}]).saved[0].id
  const base={...state(),scope:[g,k]}
  assert.equal(run({...base,materials:[foreign]}).status,'blocked')
  for(const id of [x,idea,derivative,unsourced])assert.equal(run({...base,materials:[id]}).packet,undefined)
  assert.equal(run({...base,scope:[g,k,pending]}).status,'recheck')
  assert.equal(run({...base,scope:[g]}).status,'recheck')
  assert.equal(run({...base,scope:[x,k]}).status,'recheck')
  assert.equal(run(base,{...ctx,child:true}).status,'blocked')
  assert.equal(run(base,{...ctx,thread:randomBytes(12).toString('hex')}).status,'blocked')
  const previous=run(base).receipt
  call('returns',{action:'phase',generation:base.generation,phase:base.phase,label:'下一轮',reason:'样张确认'})
  assert.equal(run({previous,...state()}).status,'blocked')
  assert.equal(run(base).status,'blocked')
  assert.equal(run({...state(),scope:[g,k]}).status,'ready')
})

test('mixed goal and illustration cannot be released even with a manual neutral selection',t=>{
  const {run,state,listen,k}=lab(t)
  const example='像手册那样',quote='方便翻阅，'+example
  const mixed=listen([{topic:'查找',kind:'goal',quote},{topic:'参照',kind:'example',quote:example}],{query:quote})
  assert.deepEqual(mixed.declined,[])
  const id=mixed.saved[0].id,scope=[id,k]
  const b=run({...state(),role:'challenger',scope,neutral:scope})
  assert.equal(b.status,'blocked')
  assert.equal(b.packet,undefined)
  assert.ok(!JSON.stringify(b).includes(example))
})

test('changed facts require a recheck, budget yields no fragment, receipt cannot supply text or versions',t=>{
  const {run,state,record,g,k}=lab(t)
  const input={...state(),scope:[g,k]}
  const r=run(input),tiny=run({...input,budget:256})
  assert.equal(tiny.status,'pointer')
  assert.ok(JSON.stringify(tiny).length<=256)
  assert.equal(tiny.packet,undefined)
  assert.throws(()=>run({previous:{...r.receipt,role:'challenger'}}))
  assert.throws(()=>run({previous:{...r.receipt,content:'覆盖'}}))
  assert.throws(()=>run({...input,at:new Date().toISOString()}))
  assert.equal(workBriefSchema.additionalProperties,false)
  record('evidence','样张许可已变',{affects:[k]})
  const changed=run({previous:r.receipt})
  assert.equal(changed.status,'recheck')
  assert.ok(changed.control.recheck.some(x=>x.id===k&&x.reason==='basis'))
  assert.equal(changed.packet,undefined)
  assert.equal(run({...state(),scope:[g],outside:[k]}).status,'blocked')
})

test('unread portions of the selected original block release until accounted for, unrelated chatter does not',t=>{
  const {run,listen,state,g,k}=lab(t)
  const point={topic:'阅读方式',kind:'goal',quote:'两页都要能单独阅读'}
  const extra={topic:'字号',kind:'decision',quote:'采用相同字号'}
  const query=point.quote+'。'+extra.quote
  const incomplete=listen([point],{query})
  const id=incomplete.saved[0].id
  assert.equal(incomplete.coverage.status,'review')
  const check=run({...state(),scope:[id,k]})
  assert.ok(check.control.recheck.some(x=>x.reason==='coverage'))
  assert.equal(check.packet,undefined)
  assert.equal(run({...state(),scope:[g,k]}).status,'ready')
  const fixed=listen([extra],{query,inputDigest:incomplete.coverage.inputDigest})
  assert.equal(fixed.coverage.status,'accounted')
  assert.equal(run({...state(),scope:[id,k]}).status,'recheck')
  assert.equal(run({...state(),scope:[id,k,fixed.saved[0].id]}).status,'ready')
})

test('a phase exception masks the baseline, then expires without granting any authority',t=>{
  const {run,listen,state,call,g,k}=lab(t)
  const change=listen([{topic:'材料',kind:'change',target:k,aspect:'scope',quote:'这阶段只用印刷样张',validFor:'phase'}],state())
  const temporary=change.saved[0].id
  const suppressed=run({...state(),scope:[g,k]})
  assert.ok(suppressed.control.recheck.some(r=>r.id===k&&r.after===temporary))
  const active=run({...state(),scope:[g,temporary]})
  assert.equal(active.status,'ready')
  call('returns',{action:'phase',label:'下个阶段',reason:'首批核完',
    generation:change.effect.generation,phase:change.effect.phase})
  const expired=run({...state(),scope:[g,temporary]})
  assert.ok(expired.control.recheck.some(r=>r.id===temporary&&r.reason==='inactive'))
  assert.equal(run({...state(),scope:[g,k]}).status,'ready')
})

test('a prior assistant plan cannot silently reissue its next step or hide a new instruction',t=>{
  const {run,listen,state,plan,g,k}=lab(t)
  const initial=run({...state(),scope:[g,k,plan]})
  assert.ok(!Object.hasOwn(initial.packet.inference.find(i=>i.id===plan).plan,'next'))
  const added=listen([{topic:'幅面',kind:'decision',quote:'按对折页做'}]).saved[0].id
  const stale=run({...state(),scope:[g,k,plan,added]})
  assert.ok(stale.control.recheck.some(x=>x.reason==='plan'))
  assert.equal(stale.packet,undefined)
  assert.equal(run({...state(),scope:[g,k,added]}).status,'ready')
})

test('MCP route creates separate packets, shares the live review basis, and denies child or rejected input',async t=>{
  const f=await lessonFixture(t,{temp:process.cwd()})
  const {work,call,current,user,other}=f
  const input='甲工作室/样张.md'
  writeFileSync(path.join(f.root,input),'纸样目录及尺寸')
  const goal='让读者比较样张',limit='只用公开目录'
  const points=[{topic:'结果',kind:'goal',quote:goal},{topic:'材料',kind:'decision',quote:limit,aspect:'scope'}]
  const heard=call('listen',{work,mode:'record',query:goal+'。'+limit,points})
  const [g,k]=heard.saved.map(r=>r.id)
  const raw=f.record('两张公开样张',work,{source:input}).id
  const state=current(),scope=[g,k]
  const prepare=(args,who=user)=>call('work_brief',{work,role:'executor',...args},who)
  const first=prepare({...state,scope,materials:[raw]})
  assert.equal(first.status,'ready')
  const blind=prepare({...state,scope,role:'challenger',materials:[raw],neutral:[...scope,raw]})
  assert.deepEqual(blind.packet,{role:'challenger',purpose:[goal],limits:[limit],materials:[raw]})
  for(const who of [{...user,agent_id:'branch'},other]){
    const denied=prepare({previous:first.receipt},who)
    assert.equal(denied.status,'blocked')
    assert.ok(!JSON.stringify(denied).includes(goal))
  }
  const review=call('parallel_review',{...state,action:'start',question:blind.packet.purpose[0],
    sources:[input],basedOn:blind.receipt.scope})
  assert.equal(review.status,'collecting')
  f.reopen()
  assert.equal(prepare({previous:first.receipt}).status,'ready')
  const changed='只用公开目录的首页'
  const edit=call('listen',{work,mode:'record',query:changed,expected:current().expected,
    points:[{topic:'材料',kind:'correction',quote:changed,target:k,aspect:'scope'}]})
  const next=edit.saved[0].id
  const check=prepare({previous:first.receipt})
  assert.equal(check.status,'recheck')
  assert.ok(check.control.recheck.some(x=>x.id===k&&x.after===next))
  const fresh=prepare({previous:first.receipt,replace:[{before:k,after:next}],expected:current().expected})
  assert.equal(fresh.packet.limits[0].quote,changed)
  const {expected,...route}=current()
  assert.equal(call('parallel_review',{...route,action:'inspect',review:review.review}).status,'stale')
  const marker=randomBytes(12).toString('hex')
  const unsafe='密钥：'+marker
  assert.throws(()=>call('listen',{work,query:unsafe,mode:'record',points:[{topic:'附记',kind:'goal',quote:unsafe}]}),
    error=>!error.message.includes(marker)&&error.status===400)
  assert.equal(current().expected,expected)
  const example='可以参考'+marker
  const old=call('listen',{work,mode:'discuss',query:example,points:[{topic:'例子',kind:'example',quote:example}]}).saved[0].id
  const reject='不使用'+marker
  const no=call('listen',{work,mode:'record',query:reject,expected:current().expected,
    points:[{topic:'例子',kind:'reject',quote:reject,target:old}]}).saved[0].id
  for(const id of [old,no]){
    const selection=[g,next,id]
    const denied=prepare({...current(),scope:selection,role:'challenger',neutral:selection})
    assert.equal(denied.packet,undefined)
    assert.ok(!JSON.stringify(denied).includes(marker))
  }
  const worker=prepare({...current(),scope:[g,next,no]})
  assert.equal(worker.packet.limits.at(-1).kind,'reject')
})

test('cross-turn deadlines, delivery and privacy rules remain required with a fresh version or an old receipt',async t=>{
  const {call,work,current,brief}=await lessonFixture(t,{temp:process.cwd()})
  const save=(kind,topic,quote,extra={},mode='record')=>{
    const r=call('listen',{work,mode,query:quote,expected:current().expected,points:[{kind,topic,quote,...extra}]})
    assert.equal(r.coverage.status,'accounted')
    return r.saved[0].id
  }
  const g=save('goal','用途','给到场的人写一份入场通知')
  const prepare=(role,scope,extra={})=>call('work_brief',{...current(),role,scope,...role==='challenger'&&{neutral:scope},...extra})
  const roles=['executor','challenger']
  const receipts=roles.map(role=>prepare(role,[g]).receipt)
  const deadline=save('decision','时间','周六早上八点前必须到场',{aspect:'time',priority:'carry'})
  assert.ok(brief().goalFocus.checks.some(x=>x.id===deadline))
  const required=[deadline]
  function checkMissing(){
    for(const [i,role] of roles.entries()){
      const previous=receipts[i]
      const alone={work,role,previous,...role==='challenger'&&{neutral:[g]}}
      for(const r of [prepare(role,[g]),call('work_brief',alone),call('work_brief',{...alone,expected:current().expected})]){
        assert.equal(r.status,'recheck')
        assert.equal(r.packet,undefined)
        assert.deepEqual(new Set(r.control.recheck.find(x=>x.reason==='limits').ids),new Set(required))
      }
      const all=prepare(role,[g,...required])
      assert.equal(all.status,'ready')
      assert.equal(all.packet.limits.length,required.length)
    }
  }
  checkMissing()
  const privacy=save('decision','隐私','不得透露家庭地址',{priority:'carry'})
  const delivery=save('decision','收件','给入场者一条短消息',{aspect:'delivery',count:1,unit:'items'})
  const style=save('keep','版式','保留原有大字版')
  const gate=save('decision','入口','走北门')
  required.push(privacy,delivery,style,gate)
  save('option','分发','也许可以印海报',{priority:'carry'},'discuss')
  save('interest','评论','喜欢这张背景图',{},'discuss')
  checkMissing()
  const unrelated=save('decision','另一手册','另一本手册用米色封面')
  const previous=prepare('executor',[g,...required,unrelated]).receipt
  assert.equal(prepare('executor',[g,...required],{previous,outside:[unrelated]}).status,'blocked')
  const scoped=prepare('executor',[g,...required],{outside:[unrelated]})
  assert.equal(scoped.status,'ready')
  assert.ok(!JSON.stringify(scoped.packet).includes('米色'))
  assert.notEqual(prepare('executor',[g,...required],{outside:[unrelated,privacy]}).status,'ready')
  const revised=save('change','入口','改走东门',{target:gate})
  const update=prepare('executor',[g,privacy,delivery,style,deadline],{outside:[unrelated]})
  assert.deepEqual(update.control.recheck.find(x=>x.reason==='limits').ids,[revised])
  assert.notEqual(prepare('executor',[g,privacy,delivery,style,deadline,revised],{outside:[unrelated,gate]}).status,'ready')
})

test('blind review checks shared receipt spans even when a preference or illustration reuses a prior event',t=>{
  const {run,state,listen,k}=lab(t)
  for(const [index,kind] of ['preference','example'].entries()){
    const ref={topic:'参照'+index,kind,quote:index?'例如先看红色样张':'我偏向选甲方'}
    const old=listen([ref],{mode:'discuss'}).saved[0].id
    const purpose='查谁能按时完成'+(index?'🔍':'')
    const quote=purpose+'，'+ref.quote
    const mixed=listen([{topic:'问题'+index,kind:'goal',quote},ref],{query:quote})
    assert.equal(mixed.coverage.status,'accounted')
    assert.ok(mixed.kept.some(x=>x.id===old))
    const scope=[mixed.saved[0].id,k]
    const denied=run({...state(),role:'challenger',scope,neutral:scope})
    assert.equal(denied.status,'blocked')
    assert.ok(!JSON.stringify(denied).includes(ref.quote))
    const separate=listen([{topic:'单独的问题'+index,kind:'goal',quote:purpose},ref],
      {query:purpose+'。'+ref.quote})
    assert.ok(separate.kept.some(x=>x.id===old))
    const safe=[separate.saved[0].id,k]
    const approved=run({...state(),role:'challenger',scope:safe,neutral:safe})
    assert.equal(approved.status,'ready')
    assert.deepEqual(approved.packet.purpose,[purpose])
  }
})

test('inactive, withdrawn and expired constraints cannot block a live packet',t=>{
  const {run,state,listen,g,k,call,service,work}=lab(t)
  const previous=run({...state(),scope:[g,k]}).receipt
  const temporary=listen([{topic:'当次细节',kind:'request',quote:'仅在本阶段给一页样式'}]).saved[0].id
  assert.ok(run({...state(),scope:[g,k]}).control.recheck.some(x=>x.ids?.includes(temporary)))
  const {generation,phase}=state()
  call('returns',{action:'phase',generation,phase,label:'新阶段',reason:'临时条件到期'})
  assert.equal(run({previous}).status,'blocked')
  const current=run({...state(),scope:[g,k]}).receipt
  const old=listen([{topic:'备用材料',kind:'decision',quote:'附目录页'}]).saved[0].id
  service.call('remember',{work,kind:'withdraw',title:'撤回目录要求',replaces:old},'ui')
  assert.equal(run({previous:current}).status,'ready')
  assert.equal(run({...state(),scope:[g,k]}).status,'ready')
})

test('the same short word at an independent offset is not an answer embedded in the selected span',t=>{
  const {run,state,listen,k}=lab(t)
  const ref={topic:'样品',kind:'example',quote:'目录'}
  const old=listen([ref],{mode:'discuss'}).saved[0].id
  const goal={topic:'用途',kind:'goal',quote:'读者能查到目录'}
  const query=goal.quote+'。'+ref.quote
  const heard=listen([goal,{...ref,start:query.lastIndexOf(ref.quote)}],{query})
  assert.ok(heard.kept.some(x=>x.id===old))
  const scope=[heard.saved[0].id,k]
  assert.equal(run({...state(),role:'challenger',scope,neutral:scope}).status,'ready')
})
