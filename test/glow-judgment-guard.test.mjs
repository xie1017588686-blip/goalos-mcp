import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {pendingIntervention} from '../src/glow/judgment.mjs'

const start=(f,basis)=>f.call('weigh_step',{...f.current(),action:'propose',request:randomUUID(),stage:'invest',
  aim:'把校样交给读者',candidate:'增加容量',assumption:'文件体积过大导致打不开',
  alternative:'保留纸质版或直接发小样',probe:'从接收端打开小样，查错误记录',switchWhen:'权限不足先改共享范围',basedOn:[basis]})
const resolve=(f,id,proof,more={})=>f.call('weigh_step',{...f.current(),prior:id,action:'resolve',request:randomUUID(),
  verdict:'change',finding:'大小符合，原件不允许阅览',proof,next:'核对原有权限后只做本地小样',...more})
test('an older result cannot masquerade as a fresh observation, and an unrelated event does not cancel it',async t=>{
  const f=await lessonFixture(t)
  const ids=[f.record('原版受限。'),f.record('实际附件不大。')]
  const j=start(f,ids[0].id)
  assert.throws(()=>resolve(f,j.id,ids[1].id),/reuse/)
  const reuse='收件人和同一份附件都没有变。'
  const done=resolve(f,j.id,ids[1].id,{reuse})
  assert.equal(done.judgment.proofTiming,'existing')
  assert.equal(f.brief().judgment.reuse,reuse)
  f.record('另一次无关的观察')
  assert.equal(f.brief().judgment.status,'change')
  const query='昨天那件还有个新要求，印刷先缓一缓。'
  const base=f.current()
  f.call('listen',{work:f.work,mode:'record',query,expected:base.expected,generation:base.generation,
    points:[{kind:'hold',topic:'印刷时间',quote:'印刷先缓一缓'}]})
  assert.equal(f.brief().judgment.status,'check-scope')
  assert.equal(f.brief().judgment.selected,undefined)
  assert.equal(pendingIntervention(f.svc.db,sessionFromMeta(f.user).thread),null)
})

test('pre-tool check uses the connected MCP, scopes the caller and deduplicates across reconnects',async t=>{
  const f=await lessonFixture(t)
  const fact=f.record('图上标的是右侧。')
  start(f,fact.id)
  const args={session:f.user.threadId,turn:randomUUID(),tool:'apply_patch',cwd:f.root}
  const check=(x={},meta=f.user)=>f.call('check_step',{...args,...x},meta)
  const n=f.current().expected
  assert.deepEqual(check(),{})
  const entry=f.record('更正，原件指向左侧。',f.work,{replaces:fact.id})
  assert.throws(()=>check({tool_input:'do not forward'}))
  for(const x of [{turn:''},{session:randomUUID()},{tool:'Bash'},{cwd:f.home}])assert.deepEqual(check(x),{})
  assert.deepEqual(check({},f.other),{})
  assert.deepEqual(check({},{...f.user,agent_id:'child'}),{})
  assert.deepEqual(check({},{...f.user,'x-codex-turn-metadata':{turn_id:randomUUID()}}),{})
  const pause=check()
  assert.equal(pause.hookSpecificOutput.permissionDecision,'deny')
  assert.ok(!JSON.stringify(pause).includes('右侧'))
  assert.equal(f.current().expected,entry.seq)
  assert.ok(entry.seq>n)
  f.reopen()
  assert.deepEqual(check({tool:'spawn_agent',turn:randomUUID()}),{})
  assert.equal(f.current().expected,entry.seq)
  assert.equal(f.brief().judgment.status,'recheck')
})

test('a later pause cannot be cleared by resolving a technically feasible older proposal',async t=>{
  for(const viaVoice of [true,false]){
    const f=await lessonFixture(t)
    const before=f.record('纸质版已排版')
    const initial=start(f,before.id)
    const proof=f.record('技术验证通过')
    if(viaVoice){
      const query='纸质先别印'
      const x=f.call('listen',{mode:'record',work:f.work,query,points:[{topic:'纸质版',kind:'hold',quote:query}]})
      assert.equal(x.declined.length,0)
    }else f.record('暂停制作纸质版',f.work,{kind:'hold'})
    assert.equal(f.brief().judgment.status,'check-scope')
    assert.throws(()=>f.call('weigh_step',{...f.current(),request:randomUUID(),action:'resolve',
      prior:initial.id,verdict:'keep',proof:proof.id,finding:'能够印刷'}),/重新提议/)
    f.take(f.work,f.other)
    assert.equal(f.brief(f.work,f.other).judgment.status,'check-scope')
    assert.equal(f.brief(f.work,f.other).judgment.selected,undefined)
  }
})
test('stopping one investment does not erase a later follow-up, handoff, or newly observed result',async t=>{
  const f=await lessonFixture(t)
  const basis=f.record('图册试印准备')
  const j=start(f,basis.id)
  const proof=f.record('现场所需材料已经齐全')
  f.call('weigh_step',{...f.current(),request:randomUUID(),action:'resolve',prior:j.id,verdict:'stop',
    proof:proof.id,finding:'不再扩容'})
  const later=f.record('线上版校对完成',f.work,{kind:'progress',next:'交读者试开链接'})
  assert.equal(f.brief().next,'交读者试开链接')
  assert.equal(f.brief().nextSource.id,later.id)
  const {phase,...state}=f.current(f.work,f.other)
  const query='你接着负责线上版'
  const result=f.call('listen',{...state,query,mode:'take',assignment:query,points:[],
    plan:{purpose:'让读者打开',result:'能读完全文',next:'从接收端预览',checks:['能翻到最后一页'],basis:[basis.id]}},f.other)
  assert.ok(result.planId)
  const page=f.brief(f.work,f.other)
  assert.equal(page.reading.next,'从接收端预览')
  assert.equal(page.judgment.status,'check-scope')
  f.call('remember',{work:f.work,kind:'evidence',audience:'background',basedOn:[result.planId],
    title:'接收方试用',body:'首页可打开',reason:'需要整册',source:'试读.md',keep:'末页未核实',next:'去试最后一页'},f.other)
  const after=f.brief(f.work,f.other)
  assert.equal(after.checkpoint.nextTest,'去试最后一页')
  assert.equal(after.next,'去试最后一页')
})
test('changed citations put actions up for review without invalidating normal findings or history',async t=>{
  const f=await lessonFixture(t)
  const cited=f.record('原稿说明')
  const v=f.record('封面试读完成',f.work,{refs:[cited.id],next:'安排一份成品'})
  const w=f.brief()
  assert.equal(w.next,'安排一份成品')
  await new Promise(r=>setTimeout(r,4))
  f.record('原稿校对更正',f.work,{kind:'note',replaces:cited.id})
  const read=f.call('open_record',{id:v.id})
  assert.ok(!read.needsReview)
  assert.deepEqual(read.reviewRefs,[cited.id])
  assert.equal(f.brief().next,undefined)
  assert.equal(f.brief().reviewNext.id,v.id)
  const history=f.call('open_record',{id:v.id,at:v.recorded,known:v.recorded})
  assert.ok(!history.reviewRefs)
  const b=f.record('复核无误，封面仍有效',f.work,{refs:[v.id],next:'保留封面'})
  assert.equal(f.brief().next,'保留封面')
  assert.ok(!f.call('open_record',{id:b.id}).reviewRefs)
})
test('quiet routine, transition until actual receipt, no boilerplate for archives or sensitive input',async t=>{
  const f=await lessonFixture(t)
  const read=(stage,extras={})=>f.call('recall',{work:f.work,stage,query:'收件人能不能拿到成稿',budget:6300,...extras})
  assert.equal(read('routine').stepCheck,undefined)
  const first=read('choose')
  assert.ok(first.stepCheck)
  assert.equal(read('choose').stepCheck,first.stepCheck)
  const received={id:first.stepDelivery.id,stage:'choose',stepCheck:first.stepCheck}
  assert.equal(f.call('brief',{work:f.work,received}).stepDelivery.state,'received')
  assert.equal(read('choose').stepCheck,undefined)
  assert.ok(read('deliver').stepCheck)
  assert.equal(read('verify',{at:new Date().toISOString()}).stepCheck,undefined)
  assert.equal(read('verify',{query:'password=do-not-record'}).stepCheck,undefined)
  assert.ok(read('verify').stepCheck)
  assert.ok(JSON.stringify(read('learn',{budget:900})).length<=900)
})
