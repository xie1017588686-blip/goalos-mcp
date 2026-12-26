import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {capability,capabilityHead,ensureCapabilities} from '../src/glow/capabilities.mjs'
import {openStore} from '../src/glow/store.mjs'
import {lastSeq} from '../src/glow/journal.mjs'

test('MCP checks a declared full delivery in the write transaction without blocking a normal single result',async t=>{
  const f=await lessonFixture(t),work=f.work
  const status=()=>f.call('capability',{work,action:'check'})
  const edit=(action,extra={},meta=f.user)=>f.call('capability',{
    ...f.current(),revision:status().revision,version:'build-12',action,...extra
  },meta)
  const done=extra=>f.call('remember',{...f.current(),kind:'done',audience:'result',
    title:'门店试取',source:'甲工作室/模拟/交接.md',body:'隔离场景中的取件测试',...extra})
  const claim={capabilityVersion:'build-12'}
  assert.equal(f.brief().capabilities,undefined)
  assert.equal(status().revision,0)
  assert.throws(()=>edit('start',{lane:'release'},{...f.user,agent_id:'child'}))
  assert.throws(()=>edit('start',{lane:'release'},f.other))
  edit('start',{lane:'release'})
  edit('add',{id:'locker',title:'独立取件',condition})
  assert.deepEqual(f.brief().capabilities.counts,{pending:1})
  const recall=extra=>f.call('recall',{work,query:'方法复验',stage:'deliver',budget:9600,...extra})
  assert.equal(recall().resume?.capability,'build-12')
  assert.equal(recall({known:new Date().toISOString()}).resume,undefined)
  const expected=f.current().expected
  assert.throws(()=>done(claim),{status:409})
  assert.equal(f.current().expected,expected)
  assert.ok(done({}).id)
  const quote='持单独立找到正确柜门',proof=f.record(quote).id
  edit('assess',{id:'locker',proof,quote,reason,decision:'keep',test:{proof,quote,result:'pass',condition}})
  assert.equal(f.call('capability',{work,action:'list'}).items[0].status,'verified')
  f.reopen()
  assert.equal(f.brief().capabilities.ready,true)
  assert.equal(f.call('brief',{work,known:new Date().toISOString()}).capabilities,undefined)
  const delivery=done(claim)
  assert.deepEqual(delivery.validated,{version:'build-12',revision:status().revision})
  assert.equal(f.call('open_record',{id:delivery.id}).acceptance.current,true)
  f.reopen()
  assert.equal(f.call('open_record',{id:delivery.id}).acceptance.scope,'registered')
  f.record('更正，取件人有工作人员带路',work,{replaces:proof})
  assert.equal(f.brief().capabilities.counts.recheck,1)
  assert.equal(f.call('open_record',{id:delivery.id}).acceptance.current,false)
  assert.equal(recall().resume?.ready,false)
  assert.throws(()=>done(claim),{status:409})
})

const condition='给取件人同一张脱敏取件单，从门口找到正确柜门'
const reason='没有采用加装彩灯的建议，按取件单能找到原柜门'
const setup=async t=>{
  const f=await lessonFixture(t),work=f.work
  const ctx={origin:'mcp',...sessionFromMeta(f.user)}
  const run=(args,who=ctx,db=f.svc.db)=>capability(db,{work,...args},who)
  const read=(version,extra={})=>run({action:'check',...(version&&{version}),...extra})
  const input=(version,action,extra={})=>({...f.current(),revision:read().revision,version,action,...extra})
  const write=(...args)=>run(input(...args))
  const start=(v,lane='release')=>write(v,'start',{lane})
  const add=(v,id)=>write(v,'add',{id,title:'识别柜门 '+id,condition})
  const observed=(quote,fields={},w=work)=>({proof:f.record(quote,w,fields).id,quote})
  let trial=0
  const assess=(v,id,result='pass',fields={})=>{
    const obs=observed(v+' / '+id+' 第'+(++trial)+'次现场取件 '+(result==='pass'?'找对柜门':'没有找对柜门'))
    write(v,'assess',{id,...obs,decision:'reject',reason,test:{...obs,result,condition},...fields})
    return obs
  }
  const list=(v,fields={})=>read(v,{action:'list',...fields})
  const head=()=>capabilityHead(f.svc.db,work)
  return {f,work,ctx,run,read,input,write,start,add,observed,assess,list,head}
}

test('the last new pass cannot conceal a missing old case, a regression, or a first failure',async t=>{
  const {f,read,start,write,add,list,assess,head}=await setup(t)
  assert.equal(head(),undefined)
  start('1')
  assert.equal(read().ready,false)
  assert.throws(()=>write('1','promote'))
  for(const id of ['locker','label']){add('1',id);assess('1',id)}
  assert.equal(read().ready,true)
  write('1','promote')
  assert.equal(head().active,'1')
  assert.throws(()=>add('1','hidden'))
  start('2')
  add('2','screen')
  assess('2','screen')
  assert.deepEqual(read().counts,{pending:2,verified:1})
  assert.equal(list('2',{status:'pending'}).items[0].baseline,'1')
  assert.throws(()=>write('2','promote'))
  assess('2','locker','fail')
  assess('2','label','partial')
  assert.deepEqual(head().counts,{regressed:1,gap:1,verified:1})
  assert.equal(read('1').ready,true)
  start('3')
  assert.deepEqual(read().counts,{pending:3})
  add('3','bell')
  assess('3','bell','fail')
  assert.equal(read().counts.gap,1)
  assert.equal(read().counts.regressed,undefined)
  for(const id of ['locker','label','screen','bell'])assess('3',id)
  assert.equal(read().ready,true)
  write('3','promote')
  f.reopen()
  assert.equal(head().active,'3')
  assert.equal(read('1').ready,false)
  assert.equal(read('3').ready,true)
})

test('experiments can pause a contract but cannot replace an active or candidate release',async t=>{
  const {start,add,read,assess,write,run,head}=await setup(t)
  start('lab0','experiment')
  assert.equal(head().version,undefined)
  start('1');add('1','locker');assess('1','locker');write('1','promote')
  start('2');add('2','screen')
  start('lab','experiment')
  write('lab','pause',{id:'locker',reason:'仅在模拟空柜中暂时停用'})
  assert.equal(read('lab').counts.paused,1)
  assert.equal(read('1').ready,true)
  assert.equal(read().candidate,'2')
  assert.equal(read().counts.pending,2)
  assert.throws(()=>write('2','pause',{id:'locker',reason}))
  assess('lab','locker')
  assert.equal(read('lab').ready,false)
  assert.throws(()=>write('lab','promote'))
  assert.equal(run({action:'versions'}).matched,4)
  assert.equal(head().experiments,2)
})

test('retrieval, choice and test are separate. A fresh claim cannot revive a stale source',async t=>{
  const {f,read,observed,start,add,write,list,head}=await setup(t)
  const original=observed('架子上的彩灯亮度不足')
  start('2');add('2','locker')
  const record=fields=>write('2','assess',{id:'locker',...original,decision:'unhandled',reason,...fields})
  record({})
  assert.equal(list().items[0].report.decision,'unhandled')
  assert.equal(read().ready,false)
  record({decision:'keep'})
  assert.equal(read().counts.gap,1)
  const test={...observed('门口试取正确',{basedOn:[original.proof]}),condition,result:'pass'}
  record({decision:'open',test})
  assert.equal(read().ready,false)
  record({decision:'reject',test})
  assert.equal(head().ready,true)
  f.record('门外下雨了')
  assert.equal(read().ready,true)
  f.record('更正，调查的是另一个柜门',f.work,{replaces:original.proof})
  assert.equal(head().counts.recheck,1)
  assert.equal(read().ready,false)
  assert.throws(()=>record({...observed('新取件单'),decision:'keep',test}))
  assert.throws(()=>write('2','promote'))
})

test('misattribution, old observations, unsigned claims, and different conditions do not pass',async t=>{
  const {f,start,add,write,read,observed}=await setup(t)
  const old=observed('上版取件成功')
  start('1');add('1','locker')
  const record=fields=>write('1','assess',{id:'locker',...old,decision:'keep',reason,...fields})
  for(const obs of [observed('在别项工作中',{},f.peer),observed('无出处',{source:''}),
    observed('只写了进展',{kind:'progress'}),{...old,quote:'原文没有这个内容'}]){
    assert.throws(()=>record(obs))
  }
  const backfill=observed('刚刚补录的旧事',{occurred:'2020-01-01T00:00:00.000Z'})
  for(const obs of [old,backfill])assert.throws(()=>record({test:{...obs,result:'pass',condition}}))
  const different=observed('由店员引路取件')
  record({test:{...different,result:'pass',condition:'有店员引路'}})
  assert.equal(read().counts.gap,1)
  assert.throws(()=>record({test:{...different,result:'pass',condition}}))
  assert.throws(()=>record({verified:true}))
  assert.throws(()=>record({test:{result:'pass',condition}}))
})

test('replacement depends on a live successor and a separate explicit comparison, including after inheritance',async t=>{
  const {f,start,observed,read,head,add,write,assess}=await setup(t)
  start('1');add('1','paper');assess('1','paper');write('1','promote')
  start('2');add('2','label')
  const mapping=observed('贴在门上的标签可替代重复打印的纸条')
  const replace=(id,successor)=>write('2','replace',{id,successor,...mapping,reason:'同一张单现在直接对标签'})
  assert.throws(()=>replace('paper','label'))
  assert.throws(()=>replace('paper','paper'))
  const label=assess('2','label')
  replace('paper','label')
  assert.throws(()=>replace('label','paper'))
  assert.deepEqual(read().counts,{verified:1,replaced:1})
  assert.equal(head().ready,true)
  f.record('收件人实际找错',f.work,{replaces:label.proof})
  assert.deepEqual(head().counts,{recheck:2})
  assess('2','label')
  write('2','promote')
  start('3')
  assert.equal(read().ready,false)
  assess('3','label')
  assert.equal(read().ready,true)
  f.record('纸条上另有取件日期，不能取消',f.work,{replaces:mapping.proof})
  assert.equal(head().ready,false)
  assert.equal(read().counts.recheck,1)
})

test('legacy database, rollback, competing writers, wrong generation, and reconnect',async t=>{
  const {f,work,ctx,run,input,head,read}=await setup(t)
  const db=f.svc.db
  db.exec('DROP TABLE IF EXISTS glow_capability_trials; DROP TABLE IF EXISTS glow_capabilities; DROP TABLE IF EXISTS glow_capability_versions')
  const saved=lastSeq(db,work),version=db.prepare('PRAGMA user_version').get().user_version
  assert.equal(head(),undefined)
  assert.equal(read().revision,0)
  ensureCapabilities(db);ensureCapabilities(db)
  const peer=openStore(path.join(f.home,'library.sqlite'),f.root)
  const first=input('1','start',{lane:'release'})
  try{
    for(const caller of [{...ctx,child:true},{origin:'mcp',...sessionFromMeta(f.other)},{...ctx,origin:'local'},{}])
      assert.throws(()=>run(first,caller),{status:403})
    for(const field of ['generation','phase','revision','expected'])assert.throws(()=>run({...first,[field]:first[field]+1}),{status:409})
    assert.throws(()=>run({...first,thread:ctx.thread}))
    db.exec('BEGIN IMMEDIATE')
    run(first)
    assert.equal(capabilityHead(peer,work),undefined)
    db.exec('ROLLBACK')
    assert.equal(head(),undefined)
    run(first,ctx,peer)
    assert.throws(()=>run({...first,version:'2'}),{status:409})
    assert.equal(head().revision,1)
    assert.equal(lastSeq(db,work),saved)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,version)
    const stale=input('1','add',{id:'locker',title:'找柜门',condition})
    f.record('有新信息')
    assert.throws(()=>run(stale),{status:409})
    f.take(work,f.other)
    assert.throws(()=>run(input('1','add',{id:'locker',title:'找柜门',condition})),{status:403})
  }finally{peer.close()}
  f.reopen()
  assert.equal(head().candidate,'1')
})

test('the short digest and a small page never truncate the inherited set',async t=>{
  const {input,run,list,head,start}=await setup(t)
  start('1')
  const add=input('1','add',{title:'多柜门逐个核验',condition})
  for(let i=0;i<134;i++)run({...add,id:'door'+i,revision:add.revision+i})
  const first=list('1',{limit:23})
  const keys=new Set(first.items.map(i=>i.id))
  const {revision,expected}=first
  let offset=first.nextOffset
  while(offset){
    const page=list('1',{limit:23,offset,revision,expected})
    for(const row of page.items)keys.add(row.id)
    offset=page.nextOffset
  }
  assert.equal(keys.size,134)
  start('2')
  assert.equal(head().counts.pending,134)
  assert.equal(head().items,undefined)
  assert.throws(()=>list('1',{offset:23,revision,expected}),{status:409})
})

test('changing only a record number, clearing an assessment or replaying a pre-failure pass is insufficient',async t=>{
  const {start,add,write,observed,read,assess}=await setup(t)
  const old=observed('第一批标签的门口盲测通过')
  start('2');add('2','locker')
  const record=obs=>write('2','assess',{id:'locker',...old,decision:'keep',reason,test:{...obs,result:'pass',condition}})
  assert.throws(()=>record(observed(old.quote)),/同源同文/)
  const earlier=assess('2','locker')
  const failure=assess('2','locker','fail')
  write('2','assess',{id:'locker',...old,decision:'open',reason})
  assert.throws(()=>record(failure),/同一实测/)
  assert.throws(()=>record(earlier),/后续实测/)
  assert.equal(read().ready,false)
  assess('2','locker')
  assert.equal(read().ready,true)
})

test('a real log_study receipt only covers its own build, case and measured result',async t=>{
  const {f,start,add,write,observed,read}=await setup(t)
  start('lab','experiment');start('2');add('2','problem');add('2','other');add('lab','problem')
  const original=observed('核对取件过程')
  const {study}=f.trial({trialKey:'2'})
  const record=(version,id,result)=>write(version,'assess',{id,...original,decision:'keep',reason,
    test:{proof:study,quote:'仅测试生命周期',condition,result}})
  assert.throws(()=>record('lab','problem','pass'),/study/)
  assert.throws(()=>record('2','other','pass'),/study/)
  assert.throws(()=>record('2','problem','fail'),/study/)
  record('2','problem','pass')
  assert.equal(read().counts.verified,1)
  assert.equal(read().ready,false)
})

test('a corrected earlier pass removes the regression comparison, not an independent new pass',async t=>{
  const {f,start,add,assess,read,list,write}=await setup(t)
  start('1');add('1','locker')
  const previous=assess('1','locker')
  write('1','promote')
  start('2');assess('2','locker','fail')
  assert.equal(read().counts.regressed,1)
  f.record('第一版那次是工作人员代取',f.work,{replaces:previous.proof})
  assert.equal(list().items[0].baselineChanged,true)
  assert.equal(read().counts.recheck,1)
  assess('2','locker')
  assert.equal(read().ready,true)
  assert.equal(read('1').ready,false)
})
