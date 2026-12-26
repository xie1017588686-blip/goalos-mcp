import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {makeDelivery} from '../src/glow/delivery.mjs'

const request=(work,stage='deliver')=>({work,stage,query:'谁能核对交件的版本和范围？',budget:900})
const receipt=({stepCheck,stepDelivery:{id,stage}})=>({id,stage,stepCheck})
const weight=o=>Buffer.byteLength(JSON.stringify(o))
const meta=(user,turn=randomUUID())=>({...user,'x-codex-turn-metadata':{thread_id:user.threadId,turn_id:turn}})

test('a branch can recover the public question, never the controller packet or a receipt',async t=>{
 const f=await lessonFixture(t),work=f.work
 const first=meta(f.user),child={...first,agent_id:'helper'}
 const before=f.current()
 const check={work,stage:'verify'}
 const packet=f.call('read_step',check,first)
 const small=f.call('read_step',{...check,bytes:48},child)
 assert.deepEqual(small,{state:'incomplete',next:'read_step'})
 const result=f.call('read_step',{...check,bytes:256},child)
 assert.ok(result.stepCheck&&weight(result)<=256)
 assert.deepEqual(Object.keys(result),['stepCheck','stepDelivery'])
 assert.deepEqual(Object.keys(result.stepDelivery),['state','next'])
 assert.equal(result.stepDelivery.state,'inspect')
 assert.deepEqual(result,f.call('read_step',{...check,work:f.away},child))
 assert.equal(f.call('read_step',{...check,work:'inbox'},child).stepCheck,undefined)
 assert.throws(()=>f.call('read_step',{...check,stage:'routine'},child))
 assert.throws(()=>f.svc.call('read_step',check,'hook',child))
 assert.throws(()=>f.call('read_step',{...check,received:receipt(packet)},child))
 assert.throws(()=>f.call('brief',{work,received:receipt(packet)},child))
 assert.equal(f.call('read_step',check,first).stepDelivery.id,packet.stepDelivery.id)
 assert.equal(f.call('read_step',check,first).stepDelivery.state,'pending')
 assert.deepEqual(f.current(),before)
})

test('a caller losing the tail can retry from brief or read_step; no write or adoption is implied',async t=>{
 const f=await lessonFixture(t),work=f.work
 const before=f.current()
 const r=f.call('recall',request(work))
 assert.equal(Object.keys(r)[0],'stepCheck')
 assert.ok(weight({stepCheck:r.stepCheck})<210)
 assert.equal(r.stepDelivery.state,'pending')
 assert.equal(f.brief().stepCheck,r.stepCheck)
 assert.equal(f.brief().stepDelivery.id,r.stepDelivery.id)
 assert.equal(f.brief(f.away).stepDelivery,undefined)
 const r2=f.call('recall',request(work))
 assert.deepEqual(r2.stepDelivery,r.stepDelivery)
 const received=receipt(r)
 for(const bad of [null,{}, {...received,id:'wrong'},{...received,stepCheck:r.stepCheck.slice(0,-1)},
   {...received,stage:'invest'},{...received,hint:true}]){
   assert.throws(()=>f.call('brief',{work,received:bad}))
   assert.deepEqual(f.brief().stepDelivery,r.stepDelivery)
 }
 const ack=f.call('brief',{work,received})
 assert.equal(ack.stepCheck,undefined)
 assert.equal(ack.stepDelivery.state,'received')
 assert.equal(ack.judgment,undefined)
 assert.equal(f.brief().stepDelivery,undefined)
 assert.equal(f.call('recall',request(work)).stepCheck,undefined)
 const again=f.call('read_step',{work,stage:'deliver'})
 assert.equal(again.stepCheck,r.stepCheck)
 assert.equal(again.stepDelivery.state,'received')
 assert.deepEqual(f.current(),before)
 assert.equal(f.call('recall',request(work,'invest')).stepDelivery.state,'pending')
})
test('an explicit UTF-8 packet fits, or admits when it cannot fit; no truncated receipt',async t=>{
 const f=await lessonFixture(t),work=f.work
 const read=bytes=>f.call('read_step',{work,stage:'invest',bytes})
 const r=read(512)
 assert.ok(r.stepCheck)
 for(const bytes of [48,49,80,128,160,200,249,270,280,300,335,400,451,512,768,1024,4096]){
   const p=read(bytes)
   assert.ok(weight(p)<=bytes)
   if(!p.stepCheck)assert.deepEqual(p,{state:'incomplete',next:'read_step'})
   else {
     assert.deepEqual(p.stepDelivery,r.stepDelivery)
     assert.equal(p.stepCheck,r.stepCheck)
     assert.equal(p.work,work)
   }
 }
 for(const bytes of [0,-1,47,4097,2.3])assert.throws(()=>read(bytes))
 const received=receipt(r)
 assert.throws(()=>f.call('read_step',{work,stage:'invest',bytes:48,received}))
 assert.throws(()=>f.call('read_step',{work,stage:'deliver',received}))
 assert.equal(read(512).stepDelivery.state,'pending')
 assert.equal(f.call('read_step',{work,stage:'invest',bytes:256,received}).stepDelivery.state,'received')
})
test('a previous work, connection, user turn, source revision, owner or phase cannot confirm a new check',async t=>{
 const f=await lessonFixture(t),work=f.work
 const first=meta(f.user),second=meta(f.user)
 const read=(who=first)=>f.call('read_step',{work,stage:'verify'},who)
 const agree=(p,who=first)=>f.call('brief',{work,received:receipt(p)},who)
 let r=read()
 assert.throws(()=>f.call('brief',{work:f.peer,received:receipt(r)},first))
 assert.throws(()=>agree(r,second))
 assert.throws(()=>agree(r,f.other))
 assert.throws(()=>agree(r,{...first,agent_id:'child'}))
 assert.throws(()=>f.call('brief',{work,at:new Date().toISOString(),received:receipt(r)},first))
 assert.equal(agree(r).stepDelivery.state,'received')
 assert.equal(read(second).stepDelivery.state,'pending')
 r=read()
 f.reopen()
 assert.throws(()=>agree(r))
 r=read()
 f.record('本次只看第一份可交付文件')
 assert.throws(()=>agree(r))
 r=read()
 writeFileSync(join(f.root,'甲工作室','README.md'),'<!-- glow-purpose:v1 -->\n新用途让读者看到两份交件的差异\n<!-- /glow-purpose -->')
 assert.throws(()=>agree(r))
 r=read()
 f.take(work,f.other)
 assert.throws(()=>agree(r))
 assert.equal(read().stepDelivery.state,'review')
 assert.equal(read().stepCheck,undefined)
 // Replaying the initial no-turn packet must not steal it back. A fresh
 // user turn can delegate the work again using exactly the same wording.
 const old='这件工作这次就你接着负责吧'
 const retry=f.call('listen',{work,mode:'take',query:old,assignment:old,expected:f.current().expected,generation:f.current().generation})
 assert.equal(retry.duplicate,true)
 assert.equal(retry.effect.owner,'other')
 f.take(work,meta(f.user))
 assert.throws(()=>agree(r))
 assert.equal(read().stepDelivery.state,'pending')
})
test('long text gets the same cue before the transcript; historical, routine and child reads never acknowledge',async t=>{
 const f=await lessonFixture(t),work=f.work
 const args={...request(work,'invest'),query:'举例，可能用两天。'.repeat(92)+'目前只想听计划。'}
 const p=f.call('compose',args)
 assert.ok(JSON.stringify(p).indexOf(p.stepCheck)<32)
 assert.deepEqual(p.stepDelivery,p.evidence.stepDelivery)
 assert.equal(p.source,'submitted')
 assert.equal(p.nextOffset,120)
 for(const mode of [{stage:'routine'},{at:new Date().toISOString()},{known:new Date().toISOString()}]){
   const r=f.call('compose',{...args,...mode})
   assert.equal(r.stepDelivery,undefined)
   assert.equal(r.stepCheck,undefined)
 }
 assert.equal(f.call('compose',args,{...f.user,agent_id:'other'}).stepCheck,undefined)
 assert.equal(f.brief().stepDelivery.id,p.stepDelivery.id)
 assert.throws(()=>f.call('read_step',{work,stage:'routine'}))
 assert.equal(f.call('recall',{...args,query:'password=example-only'}).stepCheck,undefined)
})
test('expired and evicted receipts fail safely without accumulating event records',()=>{
 let ms=0
 const d=makeDelivery({now:()=>ms})
 const ctx={origin:'mcp',thread:'a'.repeat(24)}
 const get=(id,ack)=>d.notices({page:{work:{id},handoff:{owner:'self'}}},ctx,'create',{ack})
 const a=receipt(get('w0'))
 ms=20*60*1000
 assert.throws(()=>get('w0',a))
 const b=receipt(get('w0'))
 for(let i=1;i<=128;i++)get('w'+i)
 assert.throws(()=>get('w0',b))
 assert.equal(get('w0').stepDelivery.state,'pending')
})
test('receipt and actual delivery agreement coexist in one brief, with the right draft counts',async t=>{
 const f=await lessonFixture(t),work=f.work
 const quote='交给我的版本写两句话'
 const x=f.call('listen',{work,mode:'record',query:quote,points:[
   {kind:'decision',topic:'读者版',quote,aspect:'delivery',unit:'sentences',count:2,priority:'carry'}]})
 assert.equal(x.declined.length,0)
 const r=f.call('recall',request(work))
 const result=f.call('brief',{work,received:receipt(r),draft:'第一句。第二句。'})
 assert.equal(result.delivery.items[0].id,x.saved[0].id)
 assert.equal(result.stepDelivery?.state,'received')
 assert.ok(result.draftCheck.against.length)
})
