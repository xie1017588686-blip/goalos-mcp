import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'

const long=(phrase,position=1450)=>'甲'.repeat(position)+'。'+phrase+'。'+'丙'.repeat(6800-position)
test('a cold work lookup sees a title anywhere, with bounded event search and no writes',async t=>{
 const f=await lessonFixture(t),writer={threadId:randomUUID()}
 const before=f.current()
 for(const tool of ['compose','recall']){
  for(const at of [10,600,1150,1750,3000,4330,5670,6550]){
   const query=long('我们还有个方法复验，接到几号了',at)
   const page=f.call(tool,{query,stage:'verify'},writer)
   const seen=page.evidence??page
   assert.equal(seen.work.id,f.work,tool+' '+at)
   assert.equal(seen.ambiguous,false)
   assert.equal(seen.retrieval.text,'sampled')
   assert.equal(seen.retrieval.names,'whole')
   assert.equal(f.brief(f.work,writer).handoff.owner,'other')
  }
 }
 assert.deepEqual(f.current(),before)
})
test('naming two separate works in a long request is not a reliable handoff',async t=>{
 const f=await lessonFixture(t),client={threadId:randomUUID()}
 const query=long('这次方法复验，也有不同项目的情况')+'之前是方法复验。'
 const {evidence:r,stepDelivery,projectPurpose}=f.call('compose',{query,stage:'choose',budget:900},client)
 assert.equal(stepDelivery.state,'select')
 assert.equal(projectPurpose,undefined)
 assert.equal(r.ambiguous,true)
 assert.ok(r.matches.some(x=>x.id===f.work))
 assert.ok(r.matches.some(x=>x.id===f.away))
 assert.equal(f.brief().handoff.owner,'self')
 const explicit=f.call('recall',{work:f.work,query,stage:'verify'},client)
 assert.equal(explicit.work.id,f.work)
 assert.equal(explicit.stepDelivery.state,'review')
})
test('continuation takes the same text and digest; claims are never inferred from being on the last page',async t=>{
 const f=await lessonFixture(t)
 const query='这是一个例子。'.repeat(320)+'老方案仍停用。'
 const call=a=>f.call('compose',{work:f.work,query,...a})
 const first=call({})
 assert.ok(first.nextOffset>0)
 assert.equal(first.window.complete,false)
 assert.equal(first.window.from,1)
 assert.equal(first.window.to,first.nextOffset)
 assert.ok(JSON.stringify(first).indexOf('nextOffset')<440)
 assert.throws(()=>call({offset:first.nextOffset,query:query+'新的一句',inputDigest:first.inputDigest}),/同一份/)
 assert.throws(()=>call({offset:10000,inputDigest:first.inputDigest}))
 const all=[...first.clauses]
 let p=first
 while(p.nextOffset){
   p=call({offset:p.nextOffset,inputDigest:first.inputDigest})
   assert.equal(p.window.from,all.length+1)
   assert.equal(p.window.sameInput,true)
   all.push(...p.clauses)
 }
 assert.equal(all.length,first.count)
 assert.ok(all.every((c,i)=>c.id===i+1&&query.slice(c.start,c.start+c.text.length)===c.text))
 assert.equal(all.at(-1).text,'老方案仍停用')
 assert.equal(p.window.complete,false)
 assert.equal(call({offset:first.nextOffset}).window.sameInput,false)
 assert.equal(call({query:'只要看一眼第一份。'}).window.complete,true)
})
