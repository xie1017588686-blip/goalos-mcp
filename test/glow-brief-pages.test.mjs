import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {initHome,openService} from '../src/glow/service.mjs'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {collectBriefPages,assembleBriefPages,briefPartDigest} from '../src/glow/brief-pages.mjs'

function lab(t,initial={kind:'goal',topic:'比较对象',quote:'辨明两种纸的用途'}){
  const temp=realpathSync(tmpdir()),root=mkdtempSync(path.join(temp,'glow-pages-test-'))
  const home=path.join(root,'home')
  initHome(home,root)
  let svc
  t.after(()=>{
    svc?.close()
    assert.equal(realpathSync(root),root)
    assert.equal(path.dirname(root),temp)
    assert.match(path.basename(root),/^glow-pages-test-/)
    rmSync(root,{recursive:true,force:true})
  })
  const reopen=()=>{
    svc?.close()
    svc=openService(home,{scan:false})
  }
  reopen()
  const ctx={thread:randomBytes(12).toString('hex')}
  const work=svc.call('new_work',{project:'样本',title:'纸张核验'}).id
  const call=(name,args={},who=ctx)=>svc.call(name,{work,...args},'local',who)
  const state=()=>{
    const {expected,handoff:{generation,phase}}=call('brief')
    return {generation,phase,expected}
  }
  const listen=(points,extra={})=>call('listen',{mode:'record',query:points.map(p=>p.quote).join('。'),points,...extra})
  const assignment='请你继续处理。'
  const taken=listen([initial],{...state(),mode:'take',assignment,query:assignment+initial.quote})
  assert.equal(taken.effect.owner,'self')
  const goal=taken.saved[0].id
  const add=(n,prefix='版式')=>{
    const ids=[]
    while(ids.length<n){
      const points=Array.from({length:Math.min(17,n-ids.length)},(_,i)=>({
        kind:'decision',topic:prefix+(i+ids.length),quote:prefix+(i+ids.length)+'号需要图注'}))
      const out=listen(points)
      assert.deepEqual(out.declined,[])
      assert.equal(out.saved.length,points.length)
      ids.push(...out.saved.map(x=>x.id))
    }
    return ids
  }
  const record=(kind,body,extra={})=>call('remember',{kind,title:'原料',source:'试阅记录',body,...extra}).id
  const run=(base,action,prior,options={},who)=>call('work_brief',{role:'executor',...base,...options,page:{action,
    ...(prior&&{token:prior.token}),...(action==='next'&&{received:briefPartDigest(prior.part)}),...options.page}},who)
  const db=()=>svc.db
  const ui=args=>svc.call('remember',{work,...args},'ui')
  return {ctx,work,call,state,listen,goal,add,run,record,reopen,db,ui}
}

function gather(run,base,first,select=()=>({}),parts=[]){
  let r=first
  while(r.status!=='options'){
    assert.ok(JSON.stringify(r).length<=(base.budget||6000))
    assert.equal(r.incomplete,true,JSON.stringify(r))
    assert.equal(r.packet,undefined)
    if(r.status==='select'){
      assert.ok(r.ids.length)
      r=run(base,'select',r,select(r.ids))
    }else{
      assert.equal(r.status,'partial')
      assert.ok(r.part.chunk)
      parts.push(r.part)
      r=run(base,'next',r)
    }
  }
  return {parts,last:r}
}
function finish(run,base,{parts,last}){
  const ready=run(base,'finish',last)
  assert.equal(ready.status,'ready',JSON.stringify(ready))
  assert.equal(ready.packet,undefined)
  return {packet:assembleBriefPages(ready.receipt,parts),receipt:ready.receipt}
}

test('all active goals and constraints across turns, restart in a split batch, immutable receipt and old route',t=>{
  const {run,state,goal,add,listen,call,db,reopen}=lab(t)
  const ids=add(137)
  const other=listen([{kind:'goal',topic:'第二个目的',quote:'同时能核对引文'}]).saved[0].id
  const base={...state(),budget:1100}
  const short=call('work_brief',{role:'executor',...base,scope:[goal]})
  assert.equal(short.status,'recheck')
  assert.equal(short.control.recheck[0].ids.length,12)
  assert.equal(short.control.recheck[0].page.action,'start')
  const start=run(base,'start',null,{page:{all:true}})
  assert.equal(start.status,'partial',JSON.stringify(start))
  assert.equal(db().isTransaction,false)
  assert.ok(!db().prepare('SELECT state FROM glow_brief_pages').get().state.includes('图注'))
  reopen()
  assert.deepEqual(run(base,'resume'),start)
  const result=gather(run,base,start)
  const {packet,receipt}=finish(run,base,result)
  assert.deepEqual(packet.purpose.map(x=>x.id),[goal,other])
  assert.deepEqual(packet.limits.map(x=>x.id),ids)
  assert.deepEqual(run(base,'resume').receipt,receipt)
  assert.equal(state().expected,base.expected)
  assert.equal(db().prepare('SELECT count(*) n FROM glow_brief_members').get().n,0)
  const {parts}=result
  assert.throws(()=>assembleBriefPages(receipt,parts.slice(1)))
  assert.throws(()=>assembleBriefPages(receipt,parts.slice(0,-1)))
  assert.throws(()=>assembleBriefPages(receipt,[parts[0],...parts]))
  assert.throws(()=>assembleBriefPages(receipt,[{...parts[0],chunk:''},...parts.slice(1)]))
  assert.throws(()=>assembleBriefPages(receipt,[{...parts[0],chunk:parts[0].chunk.replace('纸','书')},...parts.slice(1)]))
  assert.throws(()=>assembleBriefPages({...receipt,phase:3},parts))
  assert.throws(()=>assembleBriefPages({...receipt,outside:undefined},parts))
  assert.throws(()=>assembleBriefPages(receipt,parts.map(({chunk,...part})=>part)))
})

test('explicit scope exclusions span multiple pages, neutral approvals are local, no scope expansion or hidden detail',t=>{
  const {add,run,state,goal,listen,record}=lab(t)
  const ids=add(35),other=add(51,'另一工位')
  const secret='只给主控看的备注'
  listen([{topic:'备选',kind:'example',quote:secret}],{mode:'discuss'})
  const raw=record('quote','样张'+secret)
  const base={...state(),role:'challenger',budget:1500}
  assert.throws(()=>run(base,'start',null,{page:{all:true}}))
  const first=run(base,'start')
  assert.equal(run(base,'select',first).control.reason,'neutral')
  assert.equal(run(base,'select',first,{outside:[other.at(-1)]}).control.reason,'outside')
  const select=keys=>({outside:keys.filter(k=>other.includes(k)),neutral:keys.filter(k=>!other.includes(k))})
  const {parts,last}=gather(run,base,first,select)
  assert.equal(run(base,'append',last,{materials:[raw]}).control.reason,'neutral')
  const more=run(base,'append',last,{materials:[raw],neutral:[raw]})
  assert.equal(more.status,'partial')
  const result=gather(run,base,more,select,parts)
  const {packet,receipt}=finish(run,base,result)
  assert.equal(receipt.outside,other.length)
  assert.equal(packet.purpose[0],'辨明两种纸的用途')
  assert.deepEqual(packet.limits,ids.map((_,i)=>'版式'+i+'号需要图注'))
  assert.deepEqual(packet.materials,[raw])
  for(const hidden of [secret,goal,'另一工位',ids[0]])assert.ok(!JSON.stringify(parts).includes(hidden))
})

test('small budget, oversized manual text and supplemental advice survive without clipping or failed pointers',t=>{
  const {run,record,state,ui}=lab(t)
  const text='图📎\\引文"换行\n'.repeat(170)
  ui({kind:'decision',title:'操作细节',body:text})
  const advice=record('idea',text)
  const base={...state(),budget:480}
  const {parts,last}=gather(run,base,run(base,'start',null,{page:{all:true}}))
  const extra=gather(run,base,run(base,'append',last,{advice:[advice]}),undefined,parts)
  assert.equal(run(base,'append',extra.last,{advice:[advice]}).control.reason,'duplicate')
  const {packet}=finish(run,base,extra)
  assert.equal(packet.advice[0].body,text.trim())
  assert.equal(packet.limits[0].quote,text.trim())
  assert.ok(parts.every(p=>p.chunk.isWellFormed()))
})

test('denies bypass, stale receipt, another role or thread, child, phase switch, and replays a corrected record exactly once',t=>{
  const {state,ctx,run,listen,add,call}=lab(t)
  const ids=add(26)
  const base=state()
  const first=run(base,'start',null,{page:{all:true}})
  assert.equal(run(base,'finish',first).control.reason,'sequence')
  assert.equal(run(base,'next',first,{page:{received:'0'.repeat(64)}}).control.reason,'receipt')
  assert.equal(run(base,'next',first,{}, {...ctx,child:true}).control.reason,'controller')
  assert.equal(run(base,'next',first,{}, {thread:randomBytes(12).toString('hex')}).control.reason,'controller')
  assert.equal(run({...base,role:'challenger'},'next',first).status,'blocked')
  assert.throws(()=>run(base,'resume',null,{page:{cursor:30}}))
  assert.throws(()=>run(base,'resume',null,{scope:[ids[0]]}))
  const second=run(base,'next',first)
  assert.equal(run(base,'next',first).control.reason,'cursor')
  const fixed=listen([{kind:'correction',topic:'版式0',quote:'第一项无需图注',target:ids[0]}],base).saved[0].id
  assert.equal(run(base,'next',second).control.reason,'refresh-brief')
  const now=state()
  assert.equal(run(now,'resume').control.reason,'refresh-brief')
  const result=gather(run,now,run(now,'start',null,{page:{all:true}}))
  const {packet}=finish(run,now,result)
  assert.deepEqual(packet.limits.map(x=>x.id),[...ids.slice(1),fixed])
  assert.equal(packet.limits.at(-1).replaces,ids[0])
  call('returns',{action:'phase',phase:now.phase,generation:now.generation,label:'制作',reason:'读样完成'})
  assert.equal(run(state(),'resume').control.reason,'refresh-brief')
})

test('a disputed or unread item cannot be hidden with outside, and a missing purpose cannot finish',t=>{
  const {goal,run,add,state,listen,record}=lab(t)
  const [id]=add(1)
  const before=state()
  const skipped=gather(run,before,run(before,'start'),()=>({outside:[goal]}))
  assert.equal(run(before,'finish',skipped.last).control.reason,'purpose')
  const gap=listen([{topic:'未读',kind:'decision',quote:'需要概览'}],{query:'需要概览。规格仍待确认'}).saved[0].id
  const open=state(),start=run(open,'start')
  const blocked=run(open,'select',start).control
  assert.equal(blocked.reason,'coverage')
  assert.equal(blocked.next,'review_input')
  assert.match(blocked.check,/^[a-f0-9]{64}$/)
  assert.equal(run(open,'select',start,{outside:[gap]}).control.reason,'outside')
  record('evidence','已换纸样',{affects:[id]})
  const latest=state(),first=run(latest,'start')
  assert.equal(run(latest,'select',first,{outside:[id]}).control.reason,'outside')
})

test('the blind route blocks mixed examples and unanswered requests even with neutral IDs',t=>{
  const {run,state,listen}=lab(t)
  const quote='核对范例，例如蓝本'
  listen([{topic:'辨明',kind:'goal',quote},{topic:'例子',kind:'example',quote:'例如蓝本'}],{query:quote})
  const base={...state(),role:'challenger'},first=run(base,'start')
  const result=run(base,'select',first,{neutral:first.ids})
  assert.equal(result.control.reason,'neutral')
  assert.ok(!JSON.stringify(result).includes('蓝本'))
})

test('a thousand active items and repeated supplemental groups need no selection replay',t=>{
  const {state,run,add,record}=lab(t)
  const ids=add(1003)
  const materials=Array.from({length:55},(_,i)=>record('quote','附页'+i))
  const base=state()
  let result=gather(run,base,run(base,'start',null,{page:{all:true}}))
  for(let i=0;i<materials.length;i+=24){
    const next=run(base,'append',result.last,{materials:materials.slice(i,i+24)})
    result=gather(run,base,next,undefined,result.parts)
  }
  const {packet}=finish(run,base,result)
  assert.deepEqual(packet.limits.map(x=>x.id),ids)
  assert.deepEqual(packet.materials,materials)
})

test('MCP extension reopens mid-stream, isolates reviewer, closes and reopens only the verified temporary request',async t=>{
  const f=await lessonFixture(t,{temp:process.cwd()})
  const {work,current,call,record,reopen}=f
  const points=[{topic:'委托目标',kind:'goal',quote:'按图核对纸样'},{topic:'委托范围',kind:'hold',quote:'不要发到外部'},
    {topic:'一次检查',kind:'request',quote:'先核第一张'},{topic:'示例',kind:'example',quote:'例如绿色样张'}]
  const saved=call('listen',{mode:'record',work,query:points.map(p=>p.quote).join('。'),points}).saved
  const [goal,hold,request,example]=saved.map(p=>p.id)
  const quote='第一张已核准'
  const proof=record(quote).id
  const closed=call('milestone',{...current(),action:'finish',topic:'第一份核对',summary:quote,
    quote,proof,applies:'第一份纸样',exception:'其他纸样仍待核',lesson:'先核对数量',resolve:[{id:request,quote}]})
  const old=call('work_brief',{...current(),role:'executor',scope:[goal,hold,request]})
  assert.equal(old.status,'recheck')
  assert.equal(old.control.recheck[0].reason,'closed-request')
  const base={...current(),role:'executor',budget:256}
  let interrupted=false
  const send=args=>{
    const r=call('work_brief',args)
    assert.ok(JSON.stringify(r).length<=args.budget)
    if(!interrupted&&r.status==='partial'){
      interrupted=true
      reopen()
      assert.equal(call('work_brief',{...base,page:{action:'resume'}},{...f.user,agent_id:'child'}).status,'blocked')
      assert.deepEqual(call('work_brief',{...base,page:{action:'resume'}}),r)
    }
    return r
  }
  const full=await collectBriefPages(send,base,{all:true,append:[{scope:[example]}]})
  assert.equal(full.status,'ready',JSON.stringify(full))
  assert.deepEqual(full.packet.purpose.map(x=>x.id),[goal])
  assert.deepEqual(full.packet.limits.map(x=>x.id),[hold])
  assert.deepEqual(full.packet.referenceOnly.map(x=>x.id),[example])
  assert.ok(interrupted)
  const approved=new Set([goal,hold])
  const blind=await collectBriefPages(send,{...base,role:'challenger'},{
    select:ids=>({neutral:ids.filter(id=>approved.has(id))})})
  assert.deepEqual(blind.packet,{role:'challenger',purpose:[points[0].quote],limits:[points[1].quote],materials:[]})
  await assert.rejects(collectBriefPages(send,{...base,role:'challenger'},{all:true}))
  call('milestone',{...current(),action:'reopen',id:closed.id,reason:'增加样本重新核对'})
  const reopened=await collectBriefPages(send,{...base,...current()},{all:true})
  assert.deepEqual(reopened.packet.purpose.map(x=>x.id),[goal,request])
  const denied=await collectBriefPages(send,{...base,...current(),role:'challenger'},{
    select:ids=>({neutral:ids.filter(id=>approved.has(id)||id===request)})})
  assert.equal(denied.status,'blocked')
  assert.equal(denied.control.reason,'neutral')
})

test('a new receipt for an old point without a new event invalidates the running batch and locates the original gap',t=>{
  const {run,state,goal,call,listen}=lab(t)
  const base=state(),start=run(base,'start',null,{page:{all:true}})
  const prior={kind:'goal',topic:'比较对象',quote:'辨明两种纸的用途'}
  const repeated=listen([prior],{query:prior.quote+'。还未核对第二条'})
  assert.equal(repeated.kept[0].id,goal)
  assert.equal(state().expected,base.expected)
  assert.equal(run(base,'next',start).control.reason,'refresh-brief')
  const stale=run(base,'start',null,{page:{all:true}})
  assert.equal(stale.control.reason,'coverage')
  const receipt=call('review_input',{check:stale.control.check})
  assert.equal(receipt.status,'review')
  assert.equal(receipt.items.length,1)
  assert.equal(receipt.items[0].text,undefined)
  assert.equal(receipt.readOnly,true)
})

test('scheduled activation cancels a live snapshot even if no event was appended',t=>{
  const {ui,run,state}=lab(t)
  const now=Date.now()
  t.mock.timers.enable({apis:['Date'],now})
  ui({kind:'hold',body:'暂停样张外发',title:'临时边界',effective:new Date(now+60000).toISOString()})
  const base=state(),first=run(base,'start',null,{page:{all:true}})
  t.mock.timers.tick(60001)
  assert.equal(run(base,'next',first).control.reason,'refresh-brief')
  const after=gather(run,base,run(base,'start',null,{page:{all:true}}))
  assert.equal(finish(run,base,after).packet.limits[0].quote,'暂停样张外发')
})

test('manual revision carries the complete body to executor only, and an unlinked original never silently passes',t=>{
  const {add,ui,run,state,db,goal}=lab(t)
  const [prior]=add(1)
  const body='纸样核对'.repeat(100)+'，禁止外发。'
  const current=ui({kind:'decision',title:'版式0',body,replaces:prior})
  const base=state()
  const pages=gather(run,base,run(base,'start',null,{page:{all:true}}))
  assert.equal(finish(run,base,pages).packet.limits[0].quote,body)
  const blind={...base,role:'challenger'}
  const first=run(blind,'start')
  assert.ok(first.ids.includes(current.id))
  const denied=run(blind,'select',first,{neutral:first.ids})
  assert.equal(denied.status,'blocked')
  assert.ok(!JSON.stringify(denied).includes('纸样核对'))
  // Simulate a historical point with a lost receipt in this disposable database.
  db().prepare('DELETE FROM glow_checks WHERE receipt LIKE ?').run('%'+goal+'%')
  assert.equal(run(base,'start',null,{page:{all:true}}).control.reason,'unlinked')
  const normal=run(base,'start')
  assert.equal(run(base,'select',normal,{outside:[goal]}).control.reason,'outside')
})

test('an executor request without a goal cannot masquerade as a complete work brief',t=>{
  const {state,run}=lab(t,{kind:'request',topic:'检查',quote:'先核一张纸'})
  const base=state()
  const result=gather(run,base,run(base,'start',null,{page:{all:true}}))
  assert.equal(run(base,'finish',result.last).control.reason,'purpose')
})
