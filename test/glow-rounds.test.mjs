import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {openService,initHome,version} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {roundStatus,closeRound} from '../src/glow/rounds.mjs'

const hour=3600000
function fixture(t){
  const dir=mkdtempSync(path.join(tmpdir(),'glow-round-')),home=path.join(dir,'glow')
  initHome(home,dir)
  let service=openService(home,{scan:false})
  const ctx={thread:'b'.repeat(24),origin:'mcp',profileHash:'control'}
  const call=(name,a,c=ctx)=>service.call(name,a,'mcp',c)
  const work=call('new_work',{title:'影像校正',project:'实测'}).id
  const b=call('brief',{work})
  const r=call('listen',{work,mode:'take',query:'这版目录你接着做吧。',assignment:'这版目录你接着做吧',generation:b.handoff.generation,expected:b.expected})
  assert.equal(r.effect.owner,'self')
  t.after(()=>{service.close();rmSync(dir,{force:true,recursive:true})})
  const read=(now,extra={})=>roundStatus(service.db,{work,...extra},ctx,version,now)
  const save=(args,now)=>closeRound(service.db,args,ctx,version,now)
  return {get svc(){return service},ctx,call,work,read,save,reopen(){service.close();service=openService(home,{scan:false})}}
}
function fields(x,id='test'){
  const {work,generation,phase,expected,receipt}=x
  return {work,generation,phase,expected,receipt,request:id,purpose:'检查误差是否能被找到',
    isolation:'fresh-context',findings:[
    {id:'a',lane:'mature',agent:'primary',units:7,question:'如何查原件',outcome:'需核日期和编目',source:'https://example.org/a'},
    {id:'b',lane:'bridge',agent:'primary',units:2,question:'还有什么方法',outcome:'找另一人分别抄录',source:'实测/研究/另例.md'},
    {id:'c',lane:'independent',agent:'other',units:1,question:'换一行业',outcome:'没有找到，保留空白',source:'https://example.org/c'}],
    next:'寻找新材料',change:'两处存疑不能确认',source:'实测/研究/试验.md'}
}
test('six-hour boundary and no fake catch-up, including restart and idempotency',t=>{
  const {read,save,reopen}=fixture(t)
  const now=Date.parse('2026-08-09T20:45:00+08:00')
  const start=read(now)
  assert.equal(start.due,true)
  const a=fields(start)
  const first=save(a,now)
  reopen()
  assert.equal(read(now+6*hour-1).due,false)
  assert.equal(read(now+6*hour).due,true)
  assert.equal(save(a,now+12).repeated,true)
  assert.throws(()=>save({...a,next:'修改相同请求数据'},now+10),/数据发生变化/)
  assert.throws(()=>save(fields(read(now),'other'),now+10),/不足六小时/)
  assert.equal(read(now+72*hour).round,2)
  const second=save(fields(read(now+72*hour),'other'),now+72*hour)
  assert.equal(second.n,2)
  assert.equal(Date.parse(second.nextAt),now+78*hour)
  const h=read(now+72*hour,{role:'history',limit:1})
  assert.equal(h.nextOffset,1)
  assert.equal(h.rounds[0].actual.independentPercent,10)
  assert.equal(h.rounds[0].actual.reported,true)
  assert.equal(read(now+72*hour,{role:'history',offset:1}).rounds[0].event,first.event)
  assert.equal(read(now-1).due,false)
})
test('one blind intake cannot reveal primary answers; cadence reads never trigger a job',t=>{
  const {read,save}=fixture(t),time=Date.now()
  const input=fields(read(time));save(input,time)
  const independent=read(time,{role:'independent'})
  assert.deepEqual(Object.keys(independent).sort(),['budget','note','role','version'])
  assert.equal(JSON.stringify(independent).includes(input.next),false)
  assert.equal(read(time).trigger,'manual')
  assert.equal(read(time).changedSinceLast,false)
})
test('bad budget, repeated entries, unsupported routes, role overlap and private fields leave the ledger untouched',t=>{
  const {read,save}=fixture(t),time=Date.now()
  for(const mutation of [
    a=>a.findings[0].units=8,a=>a.findings[0].units=5.2,a=>a.findings[2].agent='Primary',
    a=>a.findings[2].id='A',a=>a.findings[2].lane='public',a=>a.findings[0].source='其他/正文.md',
    a=>a.findings[0].source='实测/../其他.md',a=>a.findings[0].source='https://example.org/a?q=private',
    a=>a.findings[0].outcome='12345678901@private.example',a=>a.source='file:///local',
    a=>a.findings[2]={...a.findings[0],units:1,lane:'independent',agent:'other',id:'different'},
    a=>a.trials=['e_'+'0'.repeat(32)],a=>a.callAt='1998-01-01',a=>a.isolation=false]){
    const a=fields(read(time));mutation(a)
    assert.throws(()=>save(a,time))
    assert.equal(read(time).round,1)
  }
})
test('MCP read/write scope, service version, original owner, and stale state checks',t=>{
  const q=fixture(t),{call,ctx,work}=q
  const api=extension(q.svc).tools
  for (const name of ['learning_round','lessons','finish_round','revise_lesson']){
    const tool=api.find(r=>r.name===name)
    assert.equal(tool.annotations.readOnlyHint,['learning_round','lessons'].includes(name))
  }
  const plan=call('learning_round',{work})
  const data=fields(plan)
  assert.throws(()=>call('finish_round',data,{...ctx,child:true}),/负责人/)
  assert.throws(()=>call('finish_round',data,{thread:'c'.repeat(24)}),/负责人/)
  assert.throws(()=>call('finish_round',{...data,receipt:'bad'}),/重新读取/)
  assert.throws(()=>call('finish_round',{...data,phase:data.phase+1}),/阶段/)
  call('remember',{work,kind:'note',title:'更新条件',body:'这次只读外部资料'})
  assert.throws(()=>call('finish_round',data),/重新读取/)
  const live=call('learning_round',{work})
  const result=call('finish_round',fields(live))
  assert.equal(result.actual.independent,1)
  assert.equal(call('learning_round',{work}).previous.event,result.event)
  assert.equal(call('lessons',{work}).items.length,0)
})
test('changing methods or program between reading and logging invalidates a receipt',t=>{
  const q=fixture(t),now=Date.now()
  const a=fields(q.read(now))
  assert.throws(()=>closeRound(q.svc.db,a,{...q.ctx,profileHash:'changed'},version,now),/重新读取/)
  assert.throws(()=>closeRound(q.svc.db,a,q.ctx,'future',now),/重新读取/)
})
test('new circumstances call for immediate research, without changing the six-hour window or seeding the independent worker',t=>{
  const {read,save}=fixture(t),now=Date.now()
  const first=save(fields(read(now)),now)
  for(const signal of ['changed','unfamiliar','feedback','unexpected']){
    const r=read(now+20000,{signal})
    assert.equal(r.due,false)
    assert.equal(r.nextAt,first.nextAt)
    assert.equal(r.practice.action,'review-now')
    assert.equal(read(now+20000,{signal,role:'independent'}).practice,undefined)
    assert.throws(()=>save(fields(r,'extra'),now+20000),/不足六小时/)
  }
  assert.throws(()=>read(now,{signal:'always'}),/实践情况/)
  assert.equal(read(now,{signal:'established'}).practice.action,'reuse-with-check')
})
test('real corrections survive restart and unrelated observations, and a retraced check cannot repeal a rejection',t=>{
  const {call,work,reopen}=fixture(t)
  const b=()=>call('brief',{work})
  const observe=a=>call('remember',{work,kind:'evidence',title:'已比较同题样片',audience:'background',
    body:'另一人找不到错行',source:'实测/对照.md',reason:'原以为读者能认出差异',keep:'仅测了局部',next:'实测另一种排序',...a})
  const record=(topic,kind,quote)=>call('listen',{work,mode:'record',query:quote+'。',expected:b().expected,points:[{topic,kind,quote}]}).saved[0].id
  assert.equal(b().practiceReview,undefined)
  record('举例','example','他举例说不要发这份材料')
  record('暂缓','hold','这次先不发')
  assert.equal(b().practiceReview,undefined)
  const a=record('试片','reject','我否掉这版试片')
  const c=record('核对','correction','你少做了实际对照')
  reopen()
  const plan=()=>call('learning_round',{work,signal:'established'})
  assert.deepEqual(b().practiceReview.items.map(x=>x.id),[c,a])
  assert.equal(plan().practice.action,'review-now')
  assert.equal(call('brief',{work,known:new Date().toISOString()}).practiceReview,undefined)
  observe({refs:[a,c]})
  const partial=observe({basedOn:[c],keep:''})
  assert.equal(b().practiceReview.items.length,2)
  observe({basedOn:[c],replaces:partial.id})
  assert.deepEqual(b().practiceReview.items.map(x=>x.id),[a])
  const proof=observe({basedOn:[a]})
  assert.equal(plan().practice.action,'reuse-with-check')
  assert.equal(b().practiceReview,undefined)
  assert.ok(b().active.some(s=>s.id===a&&s.kind==='reject'))
  assert.ok(b().active.some(s=>s.kind==='hold'))
  call('remember',{work,kind:'withdraw',title:'样本无效',replaces:proof.id})
  assert.deepEqual(plan().practice.items.map(x=>x.id),[a])
})
