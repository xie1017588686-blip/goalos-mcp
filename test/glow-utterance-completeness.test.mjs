import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {compareTurn,observeTurn} from '../src/glow/turn-source.mjs'
import {lessonFixture} from './data/lesson-fixture.mjs'

function utterance(f,query,verified=true){
  const meta={...f.user,'x-codex-turn-metadata':{turn_id:randomUUID()}}
  if(verified)assert(observeTurn(f.home,{...sessionFromMeta(meta),text:query}))
  return fields=>f.call('listen',{work:f.work,query,mode:'record',...fields},meta)
}
function longInput(){
  const topics=['封面','封底','目录','内页','书脊','腰封','扉页','附录','插图','书签','外盒','版权页','邮寄','外发']
  const short=topics.map((topic,i)=>({topic,kind:i===13?'hold':'decision',
    quote:i===13?'没有确认先不要外发':i===12?'邮寄不超过 3 天':topic+'保留蓝色'}))
  const points=short.map(p=>({...p,quote:'我是说'.repeat(26).slice(0,76-p.quote.length)+p.quote}))
  const context=Array.from({length:121},(_,i)=>'普通叙述背景'+(i<49?'啊':''))
  const query=[...points.slice(0,10).map(p=>p.quote),...context,...points.slice(10).map(p=>p.quote)].join('。')
  assert.equal(query.length,1973)
  return {query,points,short}
}
function privateCheck(f,phrases){
  const db=f.svc.db
  for(const name of ['events','glow_points','glow_checks','glow_utterances','glow_unchecked']){
    const body=JSON.stringify(db.prepare('SELECT * FROM '+name).all())
    for(const phrase of phrases)assert(!body.includes(phrase),name)
  }
}
test('135 clauses: a legacy oversized retry rolls back, opt-in keeps later small holds and exposes the exact remainder',async t=>{
  const f=await lessonFixture(t),{query,points,short}=longInput()
  const send=utterance(f,query)
  const first=send({points})
  assert.equal(first.coverage.total,135)
  assert.equal(first.saved.length,10)
  assert.equal(first.declined.length,4)
  assert.equal(first.coverage.remaining,140)
  assert.throws(()=>send({points:points.slice(10)}),/短证据/)
  assert.equal(f.brief().expected,first.expected)
  const input={incremental:true,points:[...points.slice(10,12),...short.slice(12)]}
  const next=send(input)
  assert.deepEqual(next.saved.map(x=>x.topic),['外盒','邮寄','外发'])
  assert.equal(next.declined[0].limit,'input')
  assert.deepEqual(next.declined[0].ids,[133])
  assert.equal(next.coverage.unread[0].id,133)
  assert.equal(next.coverage.unread.length,8)
  assert.equal(next.coverage.moreCount+8,next.coverage.unchecked)
  assert.equal(next.coverage.remaining,140-76-short[12].quote.length-short[13].quote.length)
  assert.equal(send(input).duplicate,true)
  const gaps=f.call('review_input',{work:f.work,check:first.coverage.check})
  assert.equal(gaps.unchecked,next.coverage.unchecked)
  const repaired=send({incremental:true,points:[short[11]],inputDigest:first.coverage.inputDigest,
    omit:[{reason:'context',ids:Array.from({length:121},(_,i)=>i+11)},{reason:'filler',ids:[133,134,135]}]})
  assert.equal(repaired.saved[0].topic,'版权页')
  assert.equal(repaired.coverage.status,'accounted')
  assert.equal(f.brief().coverage.pending,0)
  assert(f.brief().active.some(r=>r.kind==='hold'&&r.quote===short[13].quote))
  privateCheck(f,[query,points[11].quote,'普通叙述背景'])
})
test('short evidence for all fourteen clauses fits in a single pass, unmarked text and numbers remain open',async t=>{
  const f=await lessonFixture(t),{query,short}=longInput()
  const send=utterance(f,query)
  const a=send({incremental:true,points:short})
  assert.equal(a.saved.length,14)
  assert.equal(a.declined.length,0)
  assert.equal(a.coverage.remaining,900-short.reduce((n,x)=>n+x.quote.length,0))
  assert.equal(a.coverage.unchecked,135)
  const done=send({incremental:true,inputDigest:a.coverage.inputDigest,omit:[
    {ids:Array.from({length:121},(_,i)=>i+11),reason:'context'},
    {ids:[1,2,3,4,5,6,7,8,9,10,132,133,134,135],reason:'filler'}]})
  assert.equal(done.coverage.unchecked,0)
  const b=utterance(f,'交箱要准时并且不得超过 45 分钟')({incremental:true,points:[{topic:'交箱',kind:'decision',quote:'交箱要准时'}]})
  assert.equal(b.coverage.quantities,1)
  assert.equal(b.coverage.unchecked,1)
  assert.equal(b.coverage.status,'review')
  assert.equal(f.brief().coverage.latest.unverified[0].referenceOnly,true)
  const pending=f.call('review_input',{work:f.work,check:b.coverage.check})
  assert.deepEqual(pending.items[0].evidence,[b.saved[0].id])
  assert.equal(pending.items[0].start,0)
  assert.equal(pending.items[0].text,undefined)
  privateCheck(f,['普通叙述背景','不得超过'])
})
test('historical recovery uses host identity plus exact input, logs a later background check, and cannot revise a hold',async t=>{
  const f=await lessonFixture(t),{work}=f
  const query='外发等我确认。窗边试稿是举例。之前说过的停印先不动。'
  const result=utterance(f,query)({points:[{topic:'外发许可',quote:'外发等我确认',kind:'hold'}]})
  assert.equal(result.coverage.scope,'host')
  const check=f.brief().coverage.latest.check
  // Keep only the original release's receipt keys. There is no new host cache
  // to consult on recovery, and no current-turn claim for this source.
  const row=f.svc.db.prepare('SELECT * FROM glow_checks WHERE id=?').get(check)
  const receipt=JSON.parse(row.receipt)
  for(const key of Object.keys(receipt))assert(['scope','total','excerpted','omitted','unchecked','quantities','declined','status','ranges','skip','missing','amounts'].includes(key))
  f.reopen()
  const prior=f.record('交接后仍可见的独立实测')
  const read=(fields={},meta)=>f.call('review_input',{work,check,...fields},meta)
  const ref=read()
  assert.equal(ref.readOnly,true)
  assert.deepEqual(ref.items,[{id:2},{id:3}])
  assert.throws(()=>read({work:f.away}),/找不到/)
  assert.throws(()=>read({query:query.slice(0,-2)}),/不符/)
  assert.throws(()=>read({query:query.replace('等我','无需')}),/不符/)
  assert.throws(()=>read({query:'私钥=模拟的内容'}),/私密/)
  const exact=read({query})
  assert(exact.items.every(i=>i.referenceOnly&&query.slice(i.start,i.start+i.text.length)===i.text))
  const fields={...f.current(),revision:exact.revision,query,omit:[{ids:[2],reason:'illustration'}]}
  assert.throws(()=>read(fields,f.other),/现任/)
  assert.throws(()=>read(fields,{...f.user,agent_id:'worker'}),/现任/)
  assert.throws(()=>read({...fields,resume:true}),/未知参数/)
  assert.throws(()=>read({...fields,expected:0}),/已变/)
  assert.throws(()=>read({...fields,phase:9}),/已变/)
  assert.throws(()=>read({...fields,generation:3}),/已变/)
  assert.throws(()=>read({...fields,query:undefined}))
  assert.throws(()=>read({...fields,omit:[{ids:[1],reason:'repeated'}]}),/尚未处理/)
  assert.throws(()=>read({...fields,omit:[{ids:[2,2],reason:'context'}]}),/重复/)
  const ok=read(fields)
  assert.equal(ok.time,row.recorded)
  assert.equal(ok.unchecked,1)
  assert.equal(ok.expected,fields.expected+1)
  assert.equal(ok.items[0].id,3)
  assert.throws(()=>read({...fields,...f.current()}),/版本/)
  const audit=f.call('open_record',{id:ok.rechecked.event})
  assert.equal(audit.source,row.source)
  assert.equal(audit.kind,'evidence')
  assert.equal(audit.output.type,'background')
  assert.equal(audit.recorded,ok.rechecked.time)
  assert.equal(f.brief().results[0].id,prior.id)
  assert.equal(f.brief().coverage.pending,1)
  assert(f.brief().active.some(x=>x.id===result.saved[0].id&&x.kind==='hold'))
  privateCheck(f,['窗边试稿','停印先不动',query])
})
test('a submitted fragment cannot become host-verified and pending pages never skip records after an edit',async t=>{
  const f=await lessonFixture(t),{work}=f
  const old='尚无对照。还有另一件。'
  const item=utterance(f,old,false)({})
  const review=fields=>f.call('review_input',{work,...fields})
  assert.throws(()=>review({check:item.coverage.check,query:old}),/宿主/)
  for(let i=0;i<8;i++)utterance(f,'待核编号'+i)({})
  const query='示例而已。'.repeat(38)+'尚待确认。'
  const {coverage:{check}}=utterance(f,query)({})
  const list=review({})
  assert.equal(list.pending,10)
  assert.equal(list.nextOffset,8)
  const tail=review({offset:list.nextOffset,revision:list.revision})
  assert.equal(new Set([...list.items,...tail.items].map(i=>i.check)).size,10)
  const page=review({check,query})
  assert.equal(page.nextOffset,16)
  const last=review({check,offset:32,revision:page.revision,query})
  assert.equal(last.items.at(-1).text,'尚待确认')
  assert.throws(()=>review({check,offset:16}),/版本/)
  const outcome=review({...f.current(),query,check,revision:page.revision,omit:[{reason:'illustration',ids:[1,5,23]}]})
  assert.equal(outcome.unchecked,36)
  assert.throws(()=>review({offset:list.nextOffset,revision:list.revision}),/版本/)
  assert.throws(()=>review({check,offset:16,revision:page.revision}),/版本/)
  assert.equal(review({check}).items[0].id,2)
  privateCheck(f,['示例而已','尚待确认'])
})

test('the last four gaps in an old long input can be recovered after expiry and handoff without storing them',async t=>{
  const f=await lessonFixture(t),{work}=f,{query,points}=longInput()
  const meta={...f.user,'x-codex-turn-metadata':{turn_id:randomUUID()}}
  const original={...sessionFromMeta(meta),text:query}
  assert(observeTurn(f.home,original))
  const legacy=f.call('listen',{work,mode:'record',query,points},meta)
  const check=legacy.coverage.check
  assert.equal(legacy.coverage.unchecked,125)
  assert.equal(legacy.coverage.declined,4)
  f.reopen()
  t.mock.timers.enable({apis:['Date'],now:Date.now()+21*60*1000})
  assert.equal(compareTurn(f.home,original).available,false)
  f.take(work,f.other)
  const review=fields=>f.call('review_input',{work,...fields},f.other)
  const list=review({})
  assert.equal(list.items[0].source,original.source)
  assert.equal(list.items[0].check,check)
  const pointer=review({check})
  assert(!JSON.stringify(pointer).includes('没有确认先不要外发'))
  const last=review({check,query,offset:112,revision:pointer.revision})
  assert.equal(last.items.at(-1).id,135)
  assert.equal(last.items.at(-1).text,points[13].quote)
  const after=review({...f.current(work,f.other),check,query,revision:pointer.revision,
    omit:[{reason:'context',ids:Array.from({length:121},(_,i)=>i+11)}]})
  assert.deepEqual(after.items.map(i=>i.id),[132,133,134,135])
  assert.equal(after.declined,4)
  assert.equal(after.status,'review')
  assert.equal(f.brief(work,f.other).coverage.pending,1)
  assert(!f.brief(work,f.other).active.some(p=>p.kind==='hold'))
  privateCheck(f,['没有确认先不要外发','邮寄不超过','普通叙述背景'])
})

test('an explicit historical exclusion resolves only that receipt, including its old quantity hint',async t=>{
  const f=await lessonFixture(t),{work}=f
  const query='内文沿用宽边。刚说 45 分钟只是例子。'
  const {coverage:{check}}=utterance(f,query)({points:[{topic:'内文',quote:'内文沿用宽边',kind:'decision'}]})
  const other=utterance(f,'依然待核的另一条')({})
  const page=f.call('review_input',{work,check})
  const done=f.call('review_input',{...f.current(),check,revision:page.revision,query,omit:[{ids:[2],reason:'illustration'}]})
  assert.equal(done.status,'accounted')
  assert.equal(done.quantities,0)
  assert(!JSON.stringify(done).includes('45 分钟'))
  assert.equal(f.brief().coverage.pending,1)
  assert.equal(f.call('review_input',{work}).items[0].check,other.coverage.check)
  assert.equal(f.call('review_input',{work,check}).rechecked.event,done.rechecked.event)
})

test('an over-budget replacement cannot lift a hold or store its rejected sibling as a topic',async t=>{
  const f=await lessonFixture(t),{work}=f
  const initial=utterance(f,'现在请暂停送稿')({points:[{kind:'hold',topic:'送稿',quote:'现在请暂停送稿'}]})
  const points=longInput().points.slice(0,10)
  const target=initial.saved[0].id
  points.push({topic:'送稿',kind:'change',target,resume:true,quote:'批准这次送稿'},
    {topic:'另一个未收的句子',kind:'decision',quote:'另一个未收的句子'})
  const query=points.map(p=>p.quote).join('。')
  const submit=utterance(f,query)
  const report=submit({points,incremental:true,expected:initial.expected})
  assert.equal(report.saved.length,10)
  assert.deepEqual(report.declined.map(x=>x.limit),['batch','batch'])
  assert.deepEqual(report.coverage.unread.map(x=>x.id),[11,12])
  assert.equal(f.call('open_record',{id:target}).state,'current')
  assert(f.call('brief',{work,query:'送稿'}).active.some(x=>x.id===target&&x.kind==='hold'))
  assert(f.brief().goalFocus.checks.some(x=>x.id===target&&x.kind==='hold'))
  const page=f.call('review_input',{work,check:report.coverage.check})
  assert(page.items.every(item=>item.overLimit&&item.start>=760&&!item.text))
  assert.equal(submit({incremental:true}).coverage.unchecked,2)
  assert.equal(f.brief().coverage.pending,1)
  privateCheck(f,['批准这次送稿','另一个未收的句子'])
})

// Construct a pre-receipt fixture without any real conversation data. The
// original point and its event retain the evidence fields of the old layout.
function legacyFixture(f,query,quote,start=query.indexOf(quote)){
  const sent=utterance(f,query)({points:[{topic:'原稿范围',kind:'hold',quote,start}]})
  const event=sent.saved[0].id,db=f.svc.db
  const {source}=f.call('open_record',{id:event})
  const {id}=db.prepare('SELECT id FROM glow_checks WHERE source=? AND work=?').get(source,f.work)
  const read=(fields={})=>f.call('review_input',{work:f.work,event,...fields})
  assert.throws(()=>read(),new RegExp(id))
  db.prepare('DELETE FROM glow_unchecked WHERE work=? AND id=?').run(f.work,id)
  db.prepare('DELETE FROM glow_checks WHERE work=? AND id=?').run(f.work,id)
  db.prepare("DELETE FROM glow_utterances WHERE work=? AND json_extract(result,'$.saved[0].id')=?").run(f.work,event)
  return {read,source,event,changes:()=>db.prepare('SELECT total_changes() n').get().n}
}

test('legacy event compares the entire digest separately from a matching excerpt and never changes history',async t=>{
  const f=await lessonFixture(t),quote='不要发给印厂',query='🪶留在本地。'+quote+'。等下周核样。'
  const {event,read,source,changes}=legacyFixture(f,query,quote)
  const before=changes()
  const old=read()
  assert.equal(old.source,source)
  assert.equal(old.quote,quote)
  assert.equal(old.start,query.indexOf(quote))
  assert.equal(old.digestMatch,undefined)
  const original=read({query})
  assert.equal(original.digestMatch,true)
  assert.equal(original.atRecordedOffset,true)
  assert.equal(original.occurrences,1)
  assert.equal(original.unique,true)
  assert.equal(original.matchStart,old.start)
  const partial=read({query:quote})
  assert.equal(partial.digestMatch,false)
  assert.equal(partial.atRecordedOffset,false)
  assert.equal(partial.matchStart,0)
  assert.equal(partial.unique,true)
  assert.match(partial.note,/仅当前文字/)
  const changed=read({query:query+'另需确认。'})
  assert.equal(changed.atRecordedOffset,true)
  assert.equal(changed.digestMatch,false)
  assert.equal(read({query:' '+query}).digestMatch,false)
  const missing=read({query:query.replace('不要','可以')})
  assert.equal(missing.occurrences,0)
  assert.equal(missing.unique,false)
  assert.equal(missing.matchStart,undefined)
  for(const result of [old,original,partial,changed,missing]){
    assert.equal(result.scope,'unlinked')
    assert.equal(result.status,'review')
    assert(result.readOnly&&result.referenceOnly)
    assert(!JSON.stringify(result).includes('下周核样'))
  }
  assert.throws(()=>read({work:f.peer}),/找不到/)
  assert.throws(()=>read({check:'not-a-receipt'}),/只读/)
  assert.throws(()=>read({omit:[{reason:'context',ids:[1]}],query}),/只读/)
  assert.throws(()=>read({revision:'new'}),/只读/)
  assert.throws(()=>read({query:'私钥=模拟的内容'}),/私密/)
  assert.throws(()=>read({query:'\ud800'}),/有效/)
  assert.equal(changes(),before)
  assert.equal(f.call('open_record',{id:event}).state,'current')
  privateCheck(f,['下周核样','另需确认'])
})

test('legacy comparison counts overlapping occurrences and never infers uniqueness from a known offset',async t=>{
  const f=await lessonFixture(t),query='先看纸面。蓝蓝蓝。'
  const {read,changes}=legacyFixture(f,query,'蓝蓝',query.lastIndexOf('蓝蓝'))
  const before=changes(),result=read({query})
  assert.equal(result.digestMatch,true)
  assert.equal(result.atRecordedOffset,true)
  assert.equal(result.occurrences,2)
  assert.equal(result.unique,false)
  assert.equal(result.matchStart,undefined)
  assert.equal(result.status,'review')
  assert.equal(changes(),before)
})

test('an empty clause list with declined points stays visibly under review for submitted and host receipts',async t=>{
  const f=await lessonFixture(t),work=f.work
  for(const verified of [false,true]){
    const query=verified?'装订采用骑马钉':'封面改成牛皮纸'
    const sent=utterance(f,query,verified)({points:[
      {topic:verified?'装订方式':'封面纸张',kind:'decision',quote:query},
      {topic:'转述不作决定',kind:'change',frame:'reported',quote:query}]})
    assert.equal(sent.coverage.unchecked,0)
    assert.equal(sent.declined.length,1)
    const check=sent.coverage.check
    const list=f.call('review_input',{work}).items.find(x=>x.check===check)
    const detail=f.call('review_input',{work,check,...(verified&&{query})})
    for(const row of [list,detail]){
      assert.equal(row.status,'review')
      assert.equal(row.declinedOnly,true)
      assert.equal(row.declined,1)
      assert.match(row.warning,/未采纳/)
    }
    assert.deepEqual(detail.items,[])
    assert.equal(detail.readOnly,true)
  }
  assert.equal(f.call('review_input',{work}).pending,2)
})
