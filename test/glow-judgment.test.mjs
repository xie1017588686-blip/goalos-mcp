import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {pendingIntervention} from '../src/glow/judgment.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'

const setup=async t=>{
  const f=await lessonFixture(t)
  const goal=f.record('顾客在门口能找到已付款的包裹。').id
  const premise=f.record('物架标牌在图纸上有显示。').id
  const first={action:'propose',stage:'create',aim:'到场者自己取对包裹',
    candidate:'新增彩色标签',assumption:'找不到是颜色不清楚',alternative:'免印新贴纸，调换挡住标牌的挂架',
    probe:'站在门口按取件单找货架',switchWhen:'如果遮挡就先改挂架',basedOn:[goal,premise]}
  const write=(overrides={},meta=f.user)=>f.call('weigh_step',{...f.current(f.work,meta),request:randomUUID(),...overrides},meta)
  const thread=sessionFromMeta(f.user).thread
  return {...f,goal,premise,first,write,pending:()=>pendingIntervention(f.svc.db,thread)}
}

test('decide on outcomes, carry to a new connection and put old actions aside when evidence changes',async t=>{
  const f=await setup(t)
  const head=f.write(f.first)
  assert.equal(head.judgment.status,'propose')
  assert.equal(f.pending(),null)
  const observation=f.record('从门口看，挡板盖住原有的色标。').id
  const next='移开挡板，再从门口验一件正常取件'
  const changed=f.write({action:'resolve',prior:head.id,verdict:'change',proof:observation,finding:'实物有遮挡，另印标签无效',next})
  f.reopen()
  const j=f.brief().judgment
  assert.equal(j.selected,next)
  assert.equal(j.status,'change')
  assert.equal(j.proof,observation)
  assert.equal(f.call('open_record',{id:j.id}).judgment.prior,head.id)
  assert.equal(f.call('brief',{work:f.work,known:new Date().toISOString()}).judgment,undefined)
  f.record('旁边展位更换桌布')
  assert.equal(f.pending(),null)
  const fixed=f.record('前一张照片看错架号，当天货架没有挡板。',f.work,{replaces:observation})
  assert.deepEqual(f.pending(),{work:f.work,id:changed.id})
  const invalid=f.brief()
  assert.equal(invalid.judgment.status,'recheck')
  assert.ok(invalid.judgment.changedBasis.some(x=>x.after===fixed.id))
  assert.equal(invalid.judgment.selected,undefined)
  assert.equal(invalid.next,undefined)
  assert.ok(!JSON.stringify(invalid.judgment).includes(next))
  const recall=f.call('recall',{work:f.work,budget:9600,stage:'choose',query:'方法复验'})
  assert.equal(recall.judgment?.status,'recheck')
  assert.equal(f.call('open_record',{id:changed.id}).judgment.next,next)
  assert.throws(()=>f.write({action:'resolve',prior:j.id,verdict:'keep',proof:fixed.id,finding:'旧提议不能复活'}))
  const newOne=f.write({...f.first,basedOn:[fixed.id],prior:j.id})
  assert.equal(f.pending(),null)
  const proof=f.record('顾客照取件号独立取对，无需改造。')
  const done=f.write({action:'resolve',prior:newOne.id,verdict:'stop',proof:proof.id,finding:'正常交接当场完成'})
  assert.equal(f.brief().judgment.status,'stop')
  assert.equal(done.judgment.selected,undefined)
  assert.equal(f.pending(),null)
})
test('normal work, ambiguous evidence and unsupported success are separate',async t=>{
  const f=await setup(t)
  assert.equal(f.brief().judgment,undefined)
  const head=f.write(f.first)
  const resolve={action:'resolve',prior:head.id,verdict:'keep',finding:'收件人仍能操作'}
  assert.throws(()=>f.write(resolve))
  assert.throws(()=>f.write({...resolve,proof:head.id}))
  const unsupported=f.record('缺失来源',f.work,{source:''}).id
  assert.throws(()=>f.write({...resolve,proof:unsupported}))
  const elsewhere=f.record('别处的材料',f.peer)
  assert.throws(()=>f.write({...resolve,proof:elsewhere.id}))
  const open=f.write({...resolve,verdict:'open',finding:'目前只看到图纸',next:'请实际收件人按号试取'})
  assert.equal(open.judgment.selected,undefined)
  const proof=f.record('号码相同只能靠色标区分，补色后独立取对。')
  const done=f.write({...resolve,proof:proof.id,prior:open.id})
  assert.equal(done.judgment.selected,f.first.candidate)
  assert.equal(done.judgment.next,undefined)
  assert.equal(f.pending(),null)
  assert.throws(()=>f.record('拿助手判断当依据',f.work,{basedOn:[done.id]}))
  assert.throws(()=>f.record('普通替代判断',f.work,{replaces:done.id}))
  assert.equal(f.brief().judgment.id,done.id)
})
test('handoff, optimistic concurrency, idempotency and scope without thread impersonation',async t=>{
  const f=await setup(t)
  const input={...f.first,request:'stable-1',...f.current()}
  const a=f.call('weigh_step',input)
  assert.equal(f.call('weigh_step',input).id,a.id)
  assert.throws(()=>f.call('weigh_step',{...input,aim:'重放改内容'}))
  assert.throws(()=>f.write({...f.first,candidate:f.first.alternative}))
  assert.throws(()=>f.write({...f.first,probe:'password=secret-example'}))
  assert.throws(()=>f.write({...f.first,prior:a.id}))
  assert.throws(()=>f.write(f.first,f.other))
  assert.throws(()=>f.write(f.first,{...f.user,agent_id:'assistant'}))
  assert.equal(f.brief(f.work,f.other).judgment,undefined)
  f.take(f.work,f.other)
  assert.equal(f.brief(f.work,f.other).judgment.id,a.id)
  assert.equal(f.brief().judgment,undefined)
  assert.throws(()=>f.call('weigh_step',input))
  const proof=f.record('当场认出色标')
  const resolve={action:'resolve',prior:a.id,verdict:'keep',finding:'保留有效部分',proof:proof.id}
  assert.throws(()=>f.write({...resolve,expected:a.seq},f.other))
  f.write(resolve,f.other)
  assert.equal(f.pending(),null)
  assert.equal(f.brief(f.work,f.other).judgment.status,'keep')
})
