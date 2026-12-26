import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'

const observed={source:'甲工作室/校样 观察.md#L17',body:'收件端显示首页，末页提示缺少内容。'}
function propose(f,basedOn){
  return f.call('weigh_step',{...f.current(),action:'propose',request:randomUUID(),stage:'verify',
    aim:'让接收人核对整份样张',candidate:'交给接收人试开',assumption:'链接能打开所有页',
    alternative:'改交本机小样',probe:'从收件端打开首页和末页',switchWhen:'末页缺失就改交本机小样',basedOn:[basedOn]})
}
async function setup(t){
  const f=await lessonFixture(t)
  const base=f.record('纸质样张已准备，等收件端核对。')
  const open=propose(f,base.id)
  const args=(extra={},meta=f.user)=>{
    const request={...f.current(f.work,meta),action:'resolve',request:randomUUID(),
      prior:open.id,verdict:'change',finding:'收件端无法完整打开，改交样张可继续核对。',
      next:'试用本机样张复核末页',...extra}
    if(request.next===undefined)delete request.next
    return request
  }
  const resolve=(extra={},meta=f.user)=>f.call('weigh_step',args(extra,meta),meta)
  const snapshot=()=>{
    const db=f.svc.db
    const count=table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n
    return ['events','search','glow_outputs','glow_basis','glow_judgments'].map(count)
  }
  return {...f,base,open,args,resolve,snapshot}
}

test('a one-step observation is a separate evidence record and a stable resolution receipt',async t=>{
  const f=await setup(t)
  const before=f.snapshot()
  const input=f.args({observation:observed})
  const result=f.call('weigh_step',input)
  assert.ok(result.proof)
  assert.notEqual(result.id,result.proof)
  assert.equal(result.proof,result.judgment.proof)
  assert.equal(result.seq,f.current().expected)
  assert.equal(result.judgment.selected,input.next)
  assert.equal(result.judgment.origin,'assistant')
  assert.equal(result.judgment.proofTiming,'recorded-later')
  assert.equal(result.judgment.observation,undefined)
  const proof=f.call('open_record',{id:result.proof})
  assert.equal(proof.kind,'evidence')
  assert.equal(proof.source,observed.source)
  assert.equal(proof.body,observed.body)
  assert.equal(proof.origin,'mcp')
  assert.equal(proof.author,'')
  assert.equal(proof.seq,result.seq-1)
  assert.equal(proof.output.phase,f.current().phase)
  assert.equal(proof.basedOn,undefined)
  assert.equal(f.call('open_record',{id:result.id}).basedOn.includes(proof.id),true)
  assert.deepEqual(f.snapshot().map((n,i)=>n-before[i]),[2,2,2,2,1])

  f.reopen()
  const retried=f.call('weigh_step',input)
  assert.equal(retried.repeated,true)
  assert.equal(retried.id,result.id)
  assert.equal(retried.proof,result.proof)
  assert.equal(retried.seq,result.seq)
  assert.deepEqual(f.snapshot().map((n,i)=>n-before[i]),[2,2,2,2,1])
  assert.throws(()=>f.call('weigh_step',{...input,observation:{...observed,body:'重试同时改正文'}}),/重试内容有变/)
  const correction=f.record('先前取错样张。正确样张可以打开末页。',f.work,{replaces:proof.id})
  assert.equal(f.brief().judgment.status,'recheck')
  assert.ok(f.brief().judgment.changedBasis.some(row=>row.after===correction.id))
})

test('proof and new observations are distinct and malformed sources leave nothing behind',async t=>{
  const f=await setup(t)
  const prior=f.snapshot()
  const bad=[
    [{proof:'https://example.org/source'},/请引用真实记录编号.*observation\.source/],
    [{proof:f.base.id,observation:observed},/二选一/],
    [{observation:observed,reuse:'与先前相同'},/二选一/],
    [{verdict:'open',observation:observed},/待核时/],
    [{observation:{...observed,author:'看起来是房主写的'}},/只填 source/],
    [{observation:{...observed,source:'原件已经看过'}},/observation\.source/],
    [{observation:{...observed,source:'https://'}},/observation\.source/],
    [{observation:{...observed,source:'https://example.org/file?accessToken=mock-value'}},/私密信息/],
    [{observation:{...observed,source:'https://example.org/file#signature=mock-value'}},/私密信息/],
    [{observation:{...observed,body:'打开 https://example.org/file?sig=mock-value'}},/私密信息/],
    [{observation:{...observed,body:' \t '}},/observation\.body/],
    [{observation:{...observed,body:'样'.repeat(321)}},/320/]
  ]
  for(const [params,error] of bad){
    assert.throws(()=>f.resolve(params),error)
    assert.deepEqual(f.snapshot(),prior)
  }
  const advice=f.resolve({verdict:'open',finding:'接收端缺资料',next:'先定位原件再验证'})
  assert.equal(advice.proof,undefined)
  assert.equal(advice.judgment.status,'open')
})

test('a failure after writing the evidence rolls it back and a later retry can complete',async t=>{
  const f=await setup(t)
  const input=f.args({observation:observed})
  const before=f.snapshot()
  f.svc.db.exec(`CREATE TEMP TRIGGER fail_one_resolution BEFORE INSERT ON glow_judgments
    WHEN NEW.prior IS NOT NULL BEGIN SELECT RAISE(ABORT,'test: simulated resolution failure'); END`)
  assert.throws(()=>f.call('weigh_step',input),/simulated resolution failure/)
  assert.deepEqual(f.snapshot(),before)
  assert.equal(f.current().expected,f.open.seq)
  assert.equal(f.brief().judgment.id,f.open.id)
  f.svc.db.exec('DROP TRIGGER fail_one_resolution')
  assert.ok(f.call('weigh_step',input).proof)
})

test('observation respects prior, phase, ownership and changes that require a new proposal',async t=>{
  const f=await setup(t)
  const before=f.snapshot()
  assert.throws(()=>f.resolve({observation:observed,prior:f.base.id}),/prior/)
  assert.throws(()=>f.resolve({observation:observed,phase:f.current().phase+1}),/负责人或阶段/)
  assert.throws(()=>f.resolve({observation:observed},f.other),/负责人或阶段/)
  assert.throws(()=>f.resolve({observation:observed},{...f.user,agent_id:'child'}),/现任主控/)
  assert.deepEqual(f.snapshot(),before)
  f.record('复核发现样张版本已改。',f.work,{replaces:f.base.id})
  const changed=f.snapshot()
  assert.throws(()=>f.resolve({observation:observed}),/重新提议/)
  assert.deepEqual(f.snapshot(),changed)
})

test('formal work orders and public addresses support both keep and stop',async t=>{
  for(const [verdict,source] of [['keep','工单 QA-872'],['stop','https://example.org/releases/sample?version=2#download']]){
    const f=await setup(t)
    const result=f.resolve({verdict,observation:{...observed,source},next:undefined})
    assert.equal(result.judgment.status,verdict)
    assert.equal(f.call('open_record',{id:result.proof}).source,source)
  }
})

test('existing evidence and legacy done proof remain usable with current phase provenance',async t=>{
  const f=await setup(t)
  const stale=f.record('此前阶段观察，没有输出相位元数据。')
  await new Promise(resolve=>setTimeout(resolve,8))
  const {work,phase,generation}=f.current()
  f.call('returns',{work,phase,generation,action:'phase',label:'实际交接验证',reason:'退出准备阶段'})
  const j=propose(f,f.base.id)
  const input={prior:j.id,verdict:'keep',next:undefined}
  assert.throws(()=>f.resolve({...input,proof:stale.id,reuse:'有人称旧阶段相同'}),/当前阶段/)
  f.take(f.work,f.other)
  const noSource=f.record('没有原件定位。',f.work,{source:'',audience:'background',proof:'只写下做过什么'})
  assert.throws(()=>f.resolve({...input,proof:noSource.id},f.other),/需要有出处.*remember 的 source/)
  const ordinary=f.call('remember',{work,kind:'evidence',title:'同阶段接手后有实测',
    body:'接班人核对了附件首页。',source:'试读 日志.md#L23'},f.other)
  const open=f.resolve({prior:j.id,verdict:'open',proof:ordinary.id,next:'再试最后一页'},f.other)
  assert.equal(open.proof,ordinary.id)
  assert.equal(open.judgment.status,'open')
  const done=f.call('remember',{...f.current(f.work,f.other),kind:'done',title:'交付核验',
    body:'收件端核对到最后一页。',audience:'result',proof:'交付记录 D-102，接收方见证'},f.other)
  const result=f.resolve({...input,prior:open.id,proof:done.id},f.other)
  assert.equal(result.proof,done.id)
  assert.equal(result.judgment.proofTiming,'recorded-later')
})

test('tagging a backfilled observation with the current phase does not change its actual phase',async t=>{
  const f=await setup(t)
  const {work,phase,generation}=f.current()
  await new Promise(resolve=>setTimeout(resolve,8))
  f.call('returns',{work,phase,generation,action:'phase',label:'交付验证',reason:'进入收件验收'})
  const {id:prior}=propose(f,f.base.id)
  const earlier=f.record('准备阶段打开过内部预览。',work,{audience:'background',occurred:f.base.recorded})
  const entry=f.call('open_record',{id:earlier.id})
  assert.equal(entry.output.phase,phase+1)
  assert.equal(entry.occurred,f.base.recorded)
  assert.ok(entry.occurred<entry.recorded)
  const before=f.snapshot()
  assert.throws(()=>f.resolve({prior,proof:entry.id,reuse:'使用同一份样张'}),/当前阶段/)
  assert.deepEqual(f.snapshot(),before)
  assert.ok(f.resolve({prior,observation:observed}).proof)
})

test('an observation before the proposal keeps its time when logged afterwards',async t=>{
  const f=await setup(t)
  const occurred=new Date(Date.parse(f.open.recorded)-1000).toISOString()
  const entry=f.record('稍早查看了同一张样张，末页没有展开。',f.work,{occurred})
  assert.ok(entry.seq>f.open.seq)
  const prior=f.snapshot()
  assert.throws(()=>f.resolve({proof:entry.id}),/reuse/)
  assert.deepEqual(f.snapshot(),prior)
  const result=f.resolve({proof:entry.id,reuse:'文件版本与接收端都和之前查看时相同，此次只复用该观察。'})
  assert.equal(result.judgment.proofTiming,'backfilled')
  assert.equal(result.judgment.proofRecorded,entry.recorded)
  assert.equal(result.judgment.proofOccurred,occurred)
  assert.equal(f.call('open_record',{id:result.id}).judgment.proofOccurred,occurred)
})

test('a new observation between proposal and open follow-up need not be repeated when logged later',async t=>{
  const f=await setup(t)
  await new Promise(resolve=>setTimeout(resolve,8))
  const occurred=new Date().toISOString()
  await new Promise(resolve=>setTimeout(resolve,8))
  const followup=f.resolve({verdict:'open',finding:'仍需取得先前试开时的记录',next:'补录可定位的结果'})
  assert.ok(f.open.recorded<occurred&&occurred<followup.recorded)
  const evidence=f.record('拿到实际查证时留下的试开记录。',f.work,{occurred})
  assert.ok(evidence.seq>followup.seq)
  const result=f.resolve({prior:followup.id,proof:evidence.id})
  assert.equal(result.judgment.proofTiming,'recorded-later')
  assert.equal(result.judgment.proofOccurred,occurred)
  assert.equal(result.judgment.proofRecorded,evidence.recorded)
})
