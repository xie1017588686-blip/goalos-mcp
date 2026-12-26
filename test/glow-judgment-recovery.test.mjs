import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'

const propose=(f,id)=>f.call('weigh_step',{...f.current(),request:randomUUID(),
  action:'propose',stage:'invest',aim:'把校对稿交给读者',candidate:'增加纸质打样',
  assumption:'对方无法读取电子稿',alternative:'先用原设备打开电子稿',
  probe:'从收件人设备打开',switchWhen:'电子稿已经可读就取消打样',basedOn:[id]})

test('an optional investment does not erase an unrelated earlier delivery across handoff',async t=>{
  const f=await lessonFixture(t)
  const need=f.record('原门店打样有排期。')
  const progress=f.record('线上校对完成',f.work,{kind:'progress',next:'今晚把电子校对稿交给读者'})
  const choice=propose(f,need.id)
  assert.equal(f.brief().nextSource.id,progress.id)
  f.take(f.work,f.other)
  const b=f.brief(f.work,f.other)
  assert.equal(b.next,'今晚把电子校对稿交给读者')
  assert.equal(b.nextSource.reviewAlongside,choice.id)
  assert.equal(b.judgment.status,'propose')
})

test('an older action actually used as the assumption is still retired',async t=>{
  const f=await lessonFixture(t)
  const prior=f.record('纸样可能需要加急',f.work,{next:'先去店里打印'})
  assert.equal(f.brief().nextSource.id,prior.id)
  propose(f,prior.id)
  assert.equal(f.brief().next,undefined)
  assert.equal(f.call('open_record',{id:prior.id}).next,'先去店里打印')
})

test('old backfill with no reuse explanation is flagged on read, leaving its history intact',async t=>{
  const f=await lessonFixture(t)
  const before=f.record('早前试过')
  await new Promise(resolve=>setTimeout(resolve,9))
  const p=propose(f,before.id)
  const e=f.record('补录一次旧试读',f.work,{occurred:before.recorded})
  const done=f.call('weigh_step',{...f.current(),request:randomUUID(),action:'resolve',
    prior:p.id,proof:e.id,reuse:'该设备和文件未变',verdict:'keep',finding:'仍无法打开'})
  assert.equal(f.brief().judgment.status,'keep')
  // Make a disposable pre-fix assessment by removing the explanation.
  f.svc.db.prepare("UPDATE glow_judgments SET payload=json_remove(payload,'$.reuse','$.proofOccurred') WHERE event=?").run(done.id)
  const expected=f.current().expected
  f.reopen()
  const review=f.brief().judgment
  assert.equal(review.status,'check-scope')
  assert.equal(review.reviewProof,e.id)
  assert.equal(review.selected,undefined)
  assert.equal(f.current().expected,expected)
  assert.equal(f.call('open_record',{id:done.id}).judgment.verdict,'keep')
})

test('long work keeps critical rechecks and the original scope without repeated cues',async t=>{
  const f=await lessonFixture(t)
  const q='先别付款'
  f.call('listen',{work:f.work,mode:'record',query:q,points:[{topic:'费用',kind:'hold',quote:q,priority:'carry'}]})
  const source=f.record('打样车间已开放')
  const proposal=propose(f,source.id)
  f.record('新地址尚未启用',f.work,{replaces:source.id})
  for(let i=0;i<19;i++)f.record('这里只是较早的核对情况。'.repeat(22),f.work,
    {title:'本次打印记录'+i,kind:i%2?'evidence':'progress',keep:'只验证现有一页纸。'.repeat(7)})
  for(const budget of [2000,2400,2900,3300,3500,4000,5100,6200]){
    f.reopen()
    const args={work:f.work,stage:'invest',query:'本次打印记录',budget}
    const page=f.call('recall',args)
    assert.ok(JSON.stringify(page).length<=budget)
    assert.equal(page.judgment?.status,'recheck','bad budget '+budget)
    assert.equal(page.judgment?.id,proposal.id)
    assert.equal(page.carry?.[0].quote,q)
    assert.ok(page.stepCheck?.includes('变更'))
    assert.equal(f.call('recall',args).stepCheck,page.stepCheck)
    const received={id:page.stepDelivery.id,stage:args.stage,stepCheck:page.stepCheck}
    assert.equal(f.call('brief',{work:f.work,received}).stepDelivery.state,'received')
    assert.equal(f.call('recall',args).stepCheck,undefined)
    assert.equal(f.call('recall',{...args,stage:'routine'}).stepCheck,undefined)
  }
})
