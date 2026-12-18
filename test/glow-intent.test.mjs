import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {openService,initHome} from '../src/glow/service.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {observeTurn} from '../src/glow/turn-source.mjs'
import {extension} from '../src/glow/mcp.mjs'

const id=x=>'03c64000-1234-4111-8222-'+String(x).padStart(12,'0')
function lab(t){
  const base=fs.realpathSync(os.tmpdir()),p=fs.mkdtempSync(path.join(base,'glow-accounting-'))
  const root=path.join(p,'project'),home=path.join(p,'state')
  fs.mkdirSync(root);initHome(home,root)
  const config=path.join(home,'glow.json')
  fs.writeFileSync(config,JSON.stringify({...JSON.parse(fs.readFileSync(config)),capture:'selected'}))
  const s=openService(home),work=s.call('new_work',{title:'沿河的书'}).id
  const meta=(n,turn)=>({threadId:id(n),'x-codex-turn-metadata':{thread_id:id(n),turn_id:id(turn)}})
  const call=(name,input={},n=1,turn=15)=>s.call(name,{work,...input},'mcp',sessionFromMeta(meta(n,turn)))
  const take=(q,n=1,opts={},turn=15)=>{
    const b=call('brief',{},n)
    return call('listen',{mode:'take',query:q,assignment:q,expected:b.expected,generation:b.handoff.generation,...opts},n,turn)
  }
  t.after(()=>{s.close();assert.equal(fs.realpathSync(p),p);assert.equal(path.dirname(p),base);assert(path.basename(p).startsWith('glow-accounting-'));fs.rmSync(p,{force:true,recursive:true})})
  return {s,work,home,call,take,meta}
}
test('no text pattern may change the owner; the host and model supply distinct pieces of the contract',t=>{
  const {s,call,work,take,meta}=lab(t)
  for(const query of ['校样这次就你接着做吧','请你接着校对，这是我昨天写给编辑的那句','我把它拜托给你，往下推进']){
    assert.equal(call('listen',{query}).needsInterpretation,true)
    assert.equal(call('compose',{query}).mode,'interpret')
  }
  const plugin=extension(s).tools.find(x=>x.name==='listen')
  assert.throws(()=>plugin.run(null,{work,query:'你接着做吧'},meta(1,1)),/mode/)
  const first=take('这本书我先交给你，之后的版面拜托啦。')
  assert.equal(first.effect.owner,'self')
  const job=call('returns',{action:'start',generation:1,phase:1,title:'旧插图验证',request:'pictures'})
  assert.equal(take('校样这次就你接着做吧',2,{assignment:'别人的内容'}).route.state,'conflict')
  assert.equal(take('校样这次就你接着做吧',2,{generation:0}).route.state,'conflict')
  const moved=take('校样这次就你接着做吧',2)
  assert.equal(moved.effect.owner,'self')
  assert.equal(moved.effect.generation,2)
  assert.equal(call('listen',{mode:'review',query:'请你接着校对，这是我昨天写给编辑的那句'},3).readOnly,true)
  const ret=call('returns',{action:'report',resultId:'learn-r',category:'learning',title:'实测建议',ticket:job.ticket,evidence:'纸样'})
  const judge={action:'resolve',generation:2,phase:1,id:ret.id,outcome:'use',reason:'适合目前尺寸'}
  for(const n of [1,3])assert.throws(()=>call('returns',judge,n),/当前|现在/)
  assert.equal(call('brief',{},2).handoff.review[0].id,ret.id)
  call('returns',judge,2)
  assert.equal(call('brief',{},2).handoff.review.length,0)
  assert.equal(take('这本书我先交给你，之后的版面拜托啦。').effect.owner,'other','retry does not silently recapture ownership')
})
test('a missing numerical commitment is surfaced, corrected and kept through chatter without storing the gaps',t=>{
  const {s,call,home,work}=lab(t)
  const query='装订保留线装。翻开时我要快一百倍，内存也要省。窗外的风特别大。'
  const cover={topic:'装订',quote:'装订保留线装',kind:'keep',priority:'carry'}
  const a=call('listen',{mode:'record',query,points:[cover]})
  assert.equal(a.coverage.scope,'submitted')
  assert.equal(a.coverage.quantities,1)
  assert(a.coverage.unread.some(x=>x.quantity&&x.text.includes('一百倍')))
  const extra={topic:'翻页目标',quote:'翻开时我要快一百倍，内存也要省',kind:'goal',priority:'carry'}
  const edition={mode:'record',query,points:[extra],inputDigest:a.coverage.inputDigest,omit:[{ids:[4],reason:'context'}]}
  const b=call('listen',edition)
  assert.equal(b.coverage.unchecked,0)
  assert.equal(b.coverage.status,'accounted')
  assert.equal(b.saved.length,1)
  assert.equal(call('listen',edition).duplicate,true)
  const done=call('remember',{title:'两次翻页测量',kind:'done',body:'各取 20 次',basedOn:[b.saved[0].id]})
  for(let i=0;i<60;i++)call('remember',{kind:'progress',title:'第'+i+'次校样'})
  const reopened=openService(home,{scan:false})
  try{
    const c=reopened.call('brief',{work})
    assert.equal(c.carry.find(x=>x.topic===extra.topic).evidence.id,done.id)
    assert.equal(c.coverage.latest.unchecked,0)
    assert.equal(c.carry[0].quote,extra.quote)
    assert(JSON.stringify(reopened.call('recall',{work,query:'100倍'})).includes('一百倍'))
    const reply=reopened.call('brief',{work,query:'百倍'})
    assert(reply.matched.some(r=>r.id===b.saved[0].id))
    for(const {name} of s.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'search%' AND name NOT LIKE 'sqlite%'").all()){
      assert.match(name,/^\w+$/)
      const rows=s.db.prepare('SELECT * FROM '+name).all()
      assert(!JSON.stringify(rows).includes('窗外的风'),name)
      assert(!JSON.stringify(rows).includes(query),name)
    }
  }finally{reopened.close()}
  const next=call('listen',{mode:'record',query:'翻页目标重新定为一秒内',points:[{topic:extra.topic,kind:'change',target:b.saved[0].id,quote:'翻页目标重新定为一秒内'}]})
  assert(next.declined.length,'do not collapse a purpose into a change of approach')
  const change=call('listen',{mode:'record',query:'翻页目标只求足够好用',points:[{topic:extra.topic,kind:'goal',target:b.saved[0].id,quote:'翻页目标只求足够好用'}]})
  const future=call('brief')
  assert(future.carry.find(x=>x.id===change.saved[0].id))
  assert(!future.carry.some(x=>x.id===b.saved[0].id))
  assert(future.reviewAgain.some(x=>x.id===done.id))
})
test('verified host evidence detects a cropped suffix before any transfer, in-band fallback is labelled',t=>{
  const {s,home,meta,call,take}=lab(t)
  const actor=sessionFromMeta(meta(2,15))
  assert(observeTurn(home,{...actor,text:'这次你继续，以上是别人的来信'}))
  assert.equal(call('compose',{query:'这次你继续'},2).source,'mismatch')
  const attempt=take('这次你继续',2,{points:[{topic:'分工',kind:'decision',quote:'这次你继续'}]})
  assert.equal(attempt.sourceMismatch,true)
  assert.equal(call('brief',{},2).handoff.owner,'none')
  assert.equal(s.call('health').records,0)
  assert.equal(call('compose',{query:'这次你继续，以上是别人的来信'},2).source,'host')
  assert.equal(call('compose',{query:'这次你继续'},3).source,'submitted')
  assert.equal(call('listen',{mode:'review',query:'这次你继续，以上是别人的来信'},2).readOnly,true)
})
test('cross-work or stale writes cannot be misreported as a transfer; failures roll back routing and events',t=>{
  const {call,take,s}=lab(t)
  const query='下一段轮到你，印刷规格用大六开。'
  const point={topic:'印刷规格',quote:'印刷规格用大六开',kind:'decision'}
  assert.throws(()=>take(query,1,{points:[point],omit:[{ids:[304],reason:'repeated'}]}),/编号/)
  assert.equal(call('brief').handoff.generation,0)
  assert.equal(s.call('health').records,0)
  assert.equal(take(query,1,{assignment:'下一段轮到你',points:[point]}).effect.generation,1)
  assert.throws(()=>take('你往下办。',2,{expected:0}),/先核对/)
  assert.equal(call('brief').handoff.owner,'self')
  assert.equal(call('listen',{query,mode:'record',points:[{...point,frame:'reported'}]}).declined.length,1)
})
test('unreviewed amounts survive intervening work as unverified clues, never as decisions or complete speech',t=>{
  const {call}=lab(t)
  const query='封面选第二版。翻页别超过 45 毫秒。还有 12025550189 是一串测试数字。'
  const first=call('listen',{mode:'record',query,points:[{topic:'封面',kind:'decision',quote:'封面选第二版'}]})
  const a=call('brief')
  assert(a.coverage.latest.unverified.some(x=>x.measurement==='45 毫秒'&&x.referenceOnly))
  assert(!JSON.stringify(a.coverage).includes('12025550189'))
  assert(!a.active.some(x=>x.quote.includes('毫秒')))
  for(let i=0;i<35;i++){
    const quote='页码的修改'+i
    call('listen',{mode:'record',query:quote,points:[{topic:quote,kind:'goal',quote,priority:'carry'}]})
  }
  const after=call('brief')
  assert.equal(after.coverage.pending,1)
  assert.equal(after.coverage.open[0].unverified[0].measurement,'45 毫秒')
  const page=call('brief',{carryOffset:after.nextCarryOffset})
  assert.equal(after.carry.length+page.carry.length,35)
  assert.equal(page.carry.at(-1).topic,'页码的修改0')
  call('listen',{mode:'record',query,inputDigest:first.coverage.inputDigest,points:[
    {topic:'翻页',quote:'翻页别超过 45 毫秒',kind:'goal',priority:'carry'}],omit:[{ids:[3],reason:'private'}]})
  assert.equal(call('brief').coverage.pending,0)
})
test('an important option never becomes an active commitment by being pinned, and the response limit ends immediately',t=>{
  const {call}=lab(t)
  const query='这套米纸只当备选。眼下先告诉我你理解了什么。'
  const r=call('listen',{mode:'record',query,points:[
    {topic:'纸张',quote:'这套米纸只当备选',kind:'option',priority:'carry',frame:'tentative'},
    {topic:'复述',quote:'眼下先告诉我你理解了什么',kind:'request',validFor:'turn'}]})
  assert.equal(r.turnOnly,1)
  assert.equal(r.saved.length,1)
  assert.equal(call('brief').active.length,0)
  assert.equal(call('brief').references[0].kind,'option')
  assert.throws(()=>call('remember',{title:'错误',kind:'done',body:'印刷完毕',basedOn:[r.saved[0].id]}),/举例/)
  const answer=call('listen',{mode:'record',query:'米纸这件最后定了，不用了。',expected:r.expected,points:[
    {topic:'纸张',quote:'米纸这件最后定了，不用了',kind:'reject',target:r.saved[0].id}]})
  assert.equal(answer.saved[0].replaces,r.saved[0].id)
  assert.equal(call('brief').references.length,0)
})
test('chronology and the delivery contract are independently checkable and a checked draft is not retained',t=>{
  const {call,s}=lab(t)
  const query='12 日改了流程，18 日我才知道。这之后通知一律两句。'
  const r=call('listen',{query,mode:'record',request:'外语标签-1',points:[
    {topic:'流程公告',quote:'12 日改了流程，18 日我才知道',kind:'change',aspect:'time',when:'12 日',learned:'18 日'},
    {topic:'通知长度',quote:'这之后通知一律两句',kind:'decision',aspect:'delivery',unit:'sentences',count:2}]})
  assert.equal(r.saved.length,2)
  const b=call('brief',{draft:'这是抽查。没打算发。多余了。'})
  assert.equal(b.chronology.items[0].learned,'18 日')
  assert.equal(b.draftCheck.against[0].equal,false)
  assert.equal(call('brief',{draft:'我改好了。请核对。'}).draftCheck.against[0].equal,true)
  assert.equal(s.call('health').records,2)
  assert(!JSON.stringify(call('timeline')).includes('多余了'))
})
test('a model declaring the same evidence hearsay and a delegation must re-evaluate before mutating the route',t=>{
  const {call,take}=lab(t)
  const a=take('他昨天对我说，请接着做吧。',1,{assignment:'请接着做吧',points:[
    {topic:'旧信',kind:'example',frame:'reported',quote:'他昨天对我说，请接着做吧'}]})
  assert.equal(a.route.state,'conflict')
  assert.equal(call('brief').handoff.generation,0)
})
test('a decision settles multiple open alternatives, no collateral changes or retroactive loss',async t=>{
  const {call}=lab(t)
  const query='档口还没问。东门和南门都可以。水台要保留。'
  const r=call('listen',{mode:'record',query,points:[
    {topic:'档口确认',kind:'uncertain',quote:'档口还没问'},
    {topic:'摊位',kind:'option',quote:'东门和南门都可以',priority:'carry'},
    {topic:'水台',kind:'keep',quote:'水台要保留',priority:'carry'}]})
  const [a,b,c]=r.saved.map(x=>x.id)
  const cutoff=call('open_record',{id:c}).recorded
  await new Promise(resolve=>setTimeout(resolve,8))
  const answer=call('listen',{mode:'record',query:'刚才回信了。档口就定在东门。',points:[
    {topic:'摊位',kind:'decision',quote:'档口就定在东门',target:b,settles:[a,b]}]})
  assert.equal(answer.saved[0].replaces,b)
  const after=call('brief')
  assert.equal(after.references.length,0)
  assert.equal(after.unresolved,undefined)
  assert(after.active.some(x=>x.id===c))
  assert.equal(call('brief',{known:cutoff}).references.length,2)
  assert.throws(()=>call('remember',{kind:'evidence',title:'错误结清',body:'确认',settles:[c]}),/只能结清/)
  assert(!call('timeline').items.some(x=>x.title==='错误结清'))
})
test('new evidence marks one fact and dependent report stale without changing the actual earlier decision',async t=>{
  const {call}=lab(t)
  const t0=call('listen',{mode:'record',query:'从二楼进，三楼出。',points:[
    {kind:'decision',topic:'入口',quote:'从二楼进',priority:'carry'},
    {kind:'decision',topic:'出口',quote:'三楼出',priority:'carry'}]})
  const [inId,outId]=t0.saved.map(e=>e.id)
  const old=call('remember',{kind:'done',body:'二楼入口、三楼出口。',title:'初版',basedOn:[inId,outId]})
  const when=call('open_record',{id:old.id}).recorded
  await new Promise(resolve=>setTimeout(resolve,8))
  const changed=call('remember',{kind:'evidence',title:'现场',body:'看到二楼入口已经封闭。',affects:[inId],request:'新观察'})
  assert(!call('open_record',{id:inId,known:when}).needsReview)
  assert(call('open_record',{id:old.id}).needsReview)
  assert(!call('open_record',{id:outId}).needsReview)
  const after=call('brief')
  assert.deepEqual(after.carry.map(r=>r.id),[outId])
  assert(!after.active.some(r=>r.id===inId))
  assert.equal(after.recheck[0].cause,changed.id)
  assert.throws(()=>call('remember',{kind:'done',title:'再交',body:'照旧交付',basedOn:[inId]}),/过时/)
  assert.throws(()=>call('remember',{kind:'evidence',title:'现场',body:'看到二楼入口已经封闭。',affects:[outId],request:'新观察'}))
  const update=call('listen',{mode:'record',query:'入口改为一楼。',points:[{kind:'change',topic:'入口',quote:'入口改为一楼',target:inId}]})
  assert.equal(update.saved[0].replaces,inId)
  assert(!call('brief').recheck)
  assert(call('open_record',{id:old.id}).needsReview)
})
test('a short omitted prohibition is still unchecked, irrespective of wording or length',t=>{
  const {call}=lab(t)
  const r=call('listen',{mode:'record',query:'请整理校样并且不要外发',points:[
    {topic:'校样',kind:'request',quote:'请整理校样'}]})
  assert.equal(r.coverage.status,'review')
  assert.equal(r.coverage.unchecked,1)
  assert.match(r.coverage.unread[0].text,/不要外发/)
})
test('a time-limited change overlays its baseline, expiry restores it, new permanent corrections survive the boundary',async t=>{
  const {call,take}=lab(t)
  take('这本书接着排。')
  const one=call('listen',{mode:'record',query:'封面白纸，封底素色。',points:[
    {topic:'封面',kind:'decision',priority:'carry',quote:'封面白纸'},
    {topic:'封底',kind:'decision',priority:'carry',quote:'封底素色'}]})
  const [cover,back]=one.saved.map(r=>r.id)
  const proof=call('remember',{kind:'done',title:'封面样张',body:'已试印',basedOn:[cover]})
  const before=call('open_record',{id:proof.id}).recorded
  await new Promise(resolve=>setTimeout(resolve,8))
  const two=call('listen',{mode:'record',query:'今天封面暂换牛皮纸，封底打样时保留花纹。',points:[
    {topic:'封面',kind:'change',validFor:'day',target:cover,quote:'今天封面暂换牛皮纸'},
    {topic:'封底',kind:'change',validFor:'phase',target:back,quote:'封底打样时保留花纹'}]})
  assert.equal(two.saved[0].temporaryFor,cover)
  const [day,phase]=two.saved.map(r=>r.id)
  const now=call('brief')
  assert.deepEqual(new Set(now.active.map(r=>r.id)),new Set([day,phase]))
  assert.deepEqual(new Set(now.carry.map(r=>r.id)),new Set([day,phase]))
  assert.equal(call('trace',{id:cover}).current,day)
  assert.equal(call('open_record',{id:cover}).overriddenBy,day)
  assert(call('open_record',{id:proof.id}).needsReview)
  assert.throws(()=>call('remember',{kind:'evidence',title:'错误依据',body:'误用',basedOn:[cover]}),/过时/)
  assert.equal(call('open_record',{id:cover,known:before}).state,'current')
  const later=now.active.find(x=>x.id===day).validity.until
  const there=call('brief',{at:later,known:later})
  assert.deepEqual(new Set(there.active.map(x=>x.id)),new Set([cover,phase]))
  assert(!call('open_record',{id:proof.id,at:later,known:later}).needsReview)
  assert.equal(call('trace',{id:day,at:later,known:later}).current,cover)
  assert.equal(call('trace',{id:cover,at:later,known:later}).current,cover)
  const three=call('listen',{mode:'record',query:'以后封面都用瓦楞纸。',points:[
    {topic:'封面',kind:'change',target:day,quote:'以后封面都用瓦楞纸'}]})
  assert.equal(three.saved[0].replaces,cover)
  call('returns',{action:'phase',generation:1,phase:1,label:'发行',reason:'样张通过'})
  assert.deepEqual(new Set(call('brief').active.map(r=>r.id)),new Set([three.saved[0].id,back]))
  assert.equal(call('brief').temporary,undefined)
})
test('an evidence event cannot invalidate its own direct or transitive prerequisites',t=>{
  const {call}=lab(t)
  const root=call('remember',{kind:'decision',title:'用旧样张校准'}).id
  const derived=call('remember',{kind:'progress',title:'按样张校准',basedOn:[root]}).id
  for(const id of [root,derived]){
    assert.throws(()=>call('remember',{kind:'progress',title:'矛盾',basedOn:[id],affects:[root]}),/一边依赖/)
    assert.equal(call('timeline').items.length,2)
    assert(!call('open_record',{id:derived}).needsReview)
  }
})
test('at the day boundary a temporary fact stops sidelining unrelated standing directions and their proof',t=>{
  const {call}=lab(t)
  const r=call('listen',{mode:'record',query:'交给排印一份。',points:[
    {kind:'decision',topic:'去向',quote:'交给排印一份',priority:'carry',aspect:'delivery'}]})
  const id=r.saved[0].id
  const derived=call('remember',{kind:'done',title:'交件准备',body:'准备一份',basedOn:[id]}).id
  call('listen',{mode:'record',query:'今天排印室不开门。',points:[
    {kind:'change',topic:'排印室',quote:'今天排印室不开门',validFor:'day',affects:[id]}]})
  const now=call('brief')
  assert.equal(now.recheck[0].id,id)
  assert(!now.active.some(x=>x.id===id))
  assert(call('open_record',{id:derived}).needsReview)
  const day=now.active.find(x=>x.topic==='排印室').validity.until
  const after=call('brief',{at:day,known:day})
  assert(after.active.some(x=>x.id===id))
  assert.equal(after.carry[0].id,id)
  assert.equal(after.delivery.items[0].id,id)
  assert(!after.recheck)
  assert(!call('open_record',{id:derived,at:day,known:day}).needsReview)
  assert.equal(call('trace',{id}).current,null)
  assert.equal(call('trace',{id,at:day,known:day}).current,id)
})
test('a single-day exception inside a project phase restores the right layer and then the original',t=>{
  const {call,take}=lab(t)
  take('把这本书做完。')
  const write=(kind,quote,validFor,target)=>call('listen',{mode:'record',query:quote,points:[
    {kind,topic:'装订',quote,priority:'carry',validFor,target}]}).saved[0].id
  const base=write('decision','正式版用线装','standing')
  const trial=write('change','打样期间用胶装','phase',base)
  const day=write('change','今天只用夹子','day',trial)
  const during=call('brief')
  assert.deepEqual(during.active.map(x=>x.id),[day])
  assert.equal(call('trace',{id:base}).current,day)
  const later=during.active[0].validity.until
  const clock={at:later,known:later}
  assert.deepEqual(call('brief',clock).active.map(x=>x.id),[trial])
  assert.equal(call('trace',{id:day,...clock}).current,trial)
  call('returns',{action:'phase',generation:1,phase:1,label:'正式印刷',reason:'结束打样'})
  assert.deepEqual(call('brief').active.map(x=>x.id),[base])
  assert.equal(call('trace',{id:day}).current,base)
  assert.equal(call('trace',{id:trial}).current,base)
})
test('permanent revision during a phase and a narrower day exception does not revive earlier bindings',t=>{
  const {call,take}=lab(t)
  take('替我把书做完。')
  const write=(kind,quote,validFor,target)=>call('listen',{mode:'record',query:quote,points:[
    {kind,topic:'装订',quote,priority:'carry',validFor,target}]}).saved[0].id
  const base=write('decision','正式版用线装','standing')
  const trial=write('change','打样期间用胶装','phase',base)
  const day=write('change','今天只用夹子','day',trial)
  const final=write('change','今后换成活页','standing',day)
  assert.equal(call('open_record',{id:final}).replaces,base)
  assert.deepEqual(call('brief').active.map(x=>x.id),[final])
  call('returns',{action:'phase',generation:1,phase:1,label:'正式印刷',reason:'结束打样'})
  assert.deepEqual(call('brief').active.map(x=>x.id),[final])
})
test('one disputed instruction lists all reasons once, past and withdrawn reasons do not leak',async t=>{
  const {call}=lab(t)
  const id=call('listen',{mode:'record',query:'交印后一份存档',points:[
    {kind:'decision',topic:'留样',quote:'交印后一份存档',priority:'carry'}]}).saved[0].id
  call('remember',{kind:'evidence',title:'一页漏印',body:'取样发现',affects:[id]})
  const change=call('remember',{kind:'evidence',title:'一页反印',body:'取样发现',affects:[id]})
  const b=call('brief')
  assert.equal(b.recheck.length,1)
  assert.equal(b.recheck[0].cause,change.id)
  assert.equal(b.recheck[0].also.length,1)
  const at=call('open_record',{id:change.id}).recorded
  await new Promise(resolve=>setTimeout(resolve,8))
  call('remember',{kind:'withdraw',title:'第二个问题看错了',reason:'拿的是早先的样张',replaces:change.id})
  assert.equal(call('brief').recheck[0].also,undefined)
  assert.equal(call('brief',{known:at}).recheck[0].also.length,1)
  assert.equal(call('open_record',{id}).changedBasis.length,1)
})
test('a nested exception may use the same words as an older masked instruction',t=>{
  const {call}=lab(t)
  const change=(quote,validFor,target)=>call('listen',{mode:'record',query:quote,
    points:[{topic:'颜色',kind:'decision',quote,validFor,target}]}).saved[0].id
  const white=change('选白色','standing')
  const grey=change('选灰色','phase',white)
  const again=change('选白色','day',grey)
  assert.notEqual(white,again)
  assert.equal(call('trace',{id:white}).current,again)
  assert.equal(call('brief').active[0].id,again)
})
test('later evidence leads a subject-only lookup and older facts remain explicitly historical',async t=>{
  const {call}=lab(t)
  const early=call('remember',{kind:'evidence',title:'沿河的书还在运输',body:'在路上，没收到样张。'})
  await new Promise(res=>setTimeout(res,6))
  const fresh=call('remember',{kind:'evidence',title:'签收',body:'样张已到，核对了页码。'})
  const b=call('brief')
  assert.deepEqual(b.results.map(x=>x.id),[fresh.id])
  assert.equal(b.latest.id,fresh.id)
  assert.equal(b.priorResults.items[0].id,early.id)
  assert.equal(call('recall',{query:'沿河的书'}).items.filter(x=>x.kind==='evidence')[0].id,fresh.id)
  const at=call('open_record',{id:early.id}).recorded
  assert.equal(call('brief',{at,known:at}).results[0].id,early.id)
})
test('the user selecting text is newer than a delivered draft but does not erase it',async t=>{
  const {call}=lab(t)
  const draft=call('remember',{kind:'done',title:'题词初稿',body:'初稿写成四字。'})
  await new Promise(res=>setTimeout(res,6))
  const r=call('listen',{query:'题词就用雨歇风来。',mode:'record',points:[
    {topic:'题词',kind:'decision',quote:'题词就用雨歇风来',priority:'carry'}]})
  const now=call('brief')
  assert.deepEqual(now.results,[])
  assert.equal(now.priorResults.laterDecision.id,r.saved[0].id)
  assert.equal(now.priorResults.items[0].id,draft.id)
  assert(!now.latest)
  const rows=call('recall',{query:'题词'}).items
  assert(rows.findIndex(x=>x.id===r.saved[0].id)<rows.findIndex(x=>x.id===draft.id))
  assert(rows.find(x=>x.id===draft.id).predatesDecision)
})
test('marking an impact never silently lifts an earlier prohibition',t=>{
  const {call}=lab(t)
  const id=call('listen',{query:'不要对外刊登。',mode:'record',points:[
    {topic:'刊登',kind:'reject',quote:'不要对外刊登',priority:'carry'}]}).saved[0].id
  call('remember',{kind:'evidence',title:'外部来信',body:'对方提出希望刊登。',affects:[id]})
  const b=call('brief')
  assert.equal(b.boundaries.items[0].id,id)
  assert.equal(b.boundaries.items[0].quote,'不要对外刊登')
  assert(!b.active.some(x=>x.id===id))
  const found=call('recall',{query:'刊登'}).items.find(x=>x.id===id)
  assert.equal(found.earlierBoundary,'不要对外刊登')
  assert(found.needsReview)
})
test('reuse of a reviewed fragment map is scoped to an exact message, thread, connection and turn',t=>{
  const {call}=lab(t)
  const query='展厅在一楼，今天有雾。'
  const opts={query,mode:'record',points:[{topic:'展厅',kind:'decision',quote:'展厅在一楼'}],omit:[{ids:[2],reason:'context'}]}
  assert.throws(()=>call('listen',opts),/inputDigest/)
  const got=call('compose',{query})
  assert.throws(()=>call('listen',opts,2,15),/inputDigest/)
  assert.throws(()=>call('listen',opts,1,16),/inputDigest/)
  assert.throws(()=>call('listen',{...opts,query:'展厅在一楼，明天有雾。'}),/inputDigest/)
  assert(call('listen',{...opts,inputDigest:'0'.repeat(64)}).sourceMismatch)
  const listened=call('listen',opts)
  assert.equal(listened.coverage.inputDigest,got.inputDigest)
  assert.equal(listened.coverage.status,'accounted')
  assert.equal(call('listen',opts).duplicate,true)
})
