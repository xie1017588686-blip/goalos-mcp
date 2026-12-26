import test from 'node:test'
import assert from 'node:assert/strict'
import {lessonFixture} from './data/lesson-fixture.mjs'

test('a historical success without a locator remains findable but cannot silently supply the next action',async t=>{
  const f=await lessonFixture(t)
  const old=f.record('曾说可以打印。',f.work,{source:'',title:'打印旧记录',next:'采购相纸'})
  f.reopen()
  const q={work:f.work,budget:6400,query:'打印旧记录'}
  const page=f.call('brief',q)
  assert.equal(page.results[0].id,old.id)
  assert.equal(page.latest.applicability,'unverified')
  assert.equal(page.next,undefined)
  assert.equal(page.reviewNext.id,old.id)
  const from=(items)=>items.find(r=>r.id===old.id)
  for(const row of [page.results[0],from(page.matched),from(f.call('recall',q).items),
    from(f.call('search',{work:f.work,query:q.query}).items),f.call('open_record',{id:old.id})])
    assert.match(row.sourceCheck,/原件/)
  assert.equal(f.call('open_record',{id:old.id}).next,'采购相纸')
  const fixed=f.record('两个文件均在试用机打开。',f.work,{next:'再核印刷尺寸',replaces:old.id})
  assert.equal(f.brief().nextSource.id,fixed.id)
  assert.equal(f.brief().results[0].sourceCheck,undefined)
  const follow=f.record('原件在前项。',f.work,{source:'',basedOn:[fixed.id],next:'复查尺寸'})
  assert.equal(f.brief().nextSource.id,follow.id)
  assert.equal(f.brief().latest.sourceCheck,undefined)
  const transfer=f.record('已经交接，等待是否签收。',f.work,{kind:'done',source:'',next:'等待答复'})
  assert.equal(f.brief().nextSource.id,transfer.id)
  assert.match(f.brief().nextSource.sourceCheck,/核实/)
  assert.equal(f.brief().reviewNext.id,transfer.id)
})
