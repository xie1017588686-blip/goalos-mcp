import test from 'node:test'
import assert from 'node:assert/strict'
import {screenEvidence} from '../src/glow/evidence.mjs'
import {compareTrial, sourceChanges} from '../src/glow/study.mjs'
import {initHome,openService,version} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {inspectProjects} from '../bin/glow-upstream.mjs'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'

const asOf='2026-12-15T23:30:00+08:00'
const item=(id,fields={})=>({id,event:id,kind:'request',seen:asOf,occurred:'2026-12-14',state:'open',access:'yes',...fields})
const run=(events,args={})=>screenEvidence({events,asOf,...args})
const result=events=>Object.fromEntries(run(events).groups.map(x=>[x.event,x.category]))
test('old work and a fresh question, chosen seller, unknown date, two clients, one confirmed mirror',()=>{
  const rows=[item('art',{kind:'work',occurred:'2023-09-11'}),item('ask',{kind:'inquiry'}),item('signed',{state:'selected'}),
    item('missing',{occurred:undefined}),item('party'),item('copy',{event:'party'}),item('another')]
  const report=run(rows)
  assert.deepEqual(report.candidates.sort(),['another','party'])
  assert.equal(report.total,6)
  assert.deepEqual(result(rows),{art:'history',ask:'inquiry',signed:'closed',missing:'undated',party:'candidate',another:'candidate'})
  assert.deepEqual(report.groups.find(x=>x.event==='party').observations.sort(),['copy','party'])
  assert.equal(report.counts.candidate,2)
})
test('deduplicate across days before the limit, preserve independent evidence and chronology',()=>{
  const obs=Array.from({length:8},(_,i)=>item('x'+i,{event:'x',occurred:'2026-12-08',seen:'2026-12-'+(8+i+'').padStart(2,'0')+'T12:00:00+08:00'}))
  const out=run([...obs,item('b')],{limit:2})
  assert.equal(out.groups.length,2)
  assert.deepEqual(out.candidates,['b'])
  assert.equal(out.groups.find(x=>x.event==='x').category,'history')
  assert.equal(out.groups.find(x=>x.event==='x').observations.length,8)
})
test('later observation can close a request; unknown detail cannot erase prior refusal or reopen without review',()=>{
  let before=item('first',{seen:'2026-12-14T22:00:00+08:00'})
  let after=item('last',{event:'first',state:'selected'})
  assert.equal(result([after,before]).first,'closed')
  assert.equal(result([before,{...after,occurred:'2026-12-12'}]).first,'conflict')
  assert.equal(result([{...before,state:'closed'},{...after,state:'open'}]).first,'conflict')
  assert.equal(result([{...before,state:'closed'},{...after,state:'unknown'}]).first,'closed')
})
test('time zones, exact deadlines, same-day precision, certainty and eligibility',()=>{
  const rows=[item('from',{occurred:'2026-12-08T16:00:00Z'}),item('prev',{occurred:'2026-12-08T15:59:59Z'}),
    item('deadline',{until:asOf}),item('day',{until:'2026-12-15'}),item('future',{seen:'2026-12-15T15:31:00Z'}),
    item('unclear',{state:'unknown'}),item('restricted',{access:'no'}),item('fee',{access:undefined}),
    item('later',{occurred:'2026-12-16'}),item('mirror',{suspect:true}),item('payment',{kind:'payment'}),
    item('stale',{seen:'2026-12-14T20:10:00+08:00'})]
  assert.deepEqual(result(rows),{from:'candidate',prev:'history',deadline:'closed',day:'review',unclear:'review',restricted:'restricted',
    fee:'review',later:'conflict',mirror:'possible_repeat',payment:'payment_signal',stale:'review'})
  assert.deepEqual(run(rows).excluded,['future'])
})
test('bad data fail closed, no silent truncation, no count as sales',()=>{
  for(const rows of [[item('a'),item('a')],[item('a',{occurred:'2026-02-30'})],[item('a',{seen:'2026-12-12T04:00:00'})],
    [item('b',{state:'estimated'})],[item('a',{kind:'email'})],[item('a',{raw:'unwanted'})],Array(121).fill(item('b'))]){
    assert.throws(()=>run(rows))
  }
  assert.throws(()=>run([item('a')],{days:0}))
  assert.throws(()=>run([item('a')],{asOf:'2026-12-15'}))
  assert.equal(run([item('a'),item('b')],{limit:1}).total,2)
  assert.equal(run([item('a'),item('b')],{limit:1}).groups.length,1)
})
const checks=[{id:'real',area:'problem',before:false,after:true},{id:'old',area:'guard',before:true,after:true},
  {id:'new',area:'transfer',before:true,after:true}]
test('a new candidate needs transfer and safety; tested performance cannot excuse an error',()=>{
  assert.equal(compareTrial(checks).verdict,'candidate')
  assert.equal(compareTrial(checks.slice(0,2)).verdict,'incomplete')
  assert.equal(compareTrial(checks.map(x=>({...x,before:true}))).verdict,'unchanged')
  assert.equal(compareTrial(checks.map(x=>x.area==='guard'?{...x,after:false}:x)).verdict,'reject')
  assert.throws(()=>compareTrial([...checks,checks[0]]))
  assert.throws(()=>compareTrial([{...checks[0],after:1}]))
})
test('a single change upstream is visible without treating popularity as a new improvement',()=>{
  let s={id:'owner/repo',revision:'a'.repeat(40),stars:98,release:'v2'}
  assert.equal(sourceChanges([],[s])[0].change,'first')
  assert.equal(sourceChanges([s],[{...s,stars:106}])[0].change,'same')
  assert.equal(sourceChanges([s],[{...s,revision:'b'.repeat(40)}])[0].change,'head')
  assert.equal(sourceChanges([s],[{...s,release:'v3'}])[0].change,'release')
  assert.equal(sourceChanges([s],[])[0].change,'unseen')
  assert.throws(()=>sourceChanges([],[s,s]))
})

function setup(t){
  const root=mkdtempSync(path.join(tmpdir(),'glow-study-')),home=path.join(root,'data')
  initHome(home,root)
  let svc=openService(home,{scan:false})
  t.after(()=>{svc.close();rmSync(root,{recursive:true,force:true})})
  const owner={thread:'a'.repeat(24)},other={thread:'b'.repeat(24)}
  const call=(op,args,ctx=owner)=>svc.call(op,args,'mcp',ctx)
  const work=call('new_work',{title:'本地复验'}).id
  const fresh=call('brief',{work}),query='校样这次就你接着做吧，先试一轮。'
  const taken=call('listen',{work,query,assignment:'校样这次就你接着做吧',mode:'take',generation:fresh.handoff.generation,
    expected:fresh.expected,points:[{topic:'实验',quote:'先试一轮',kind:'request'}],
    plan:{purpose:'有依据地改善实际使用',result:'对照',checks:['换例也有效'],next:'读原件'}})
  assert.equal(taken.effect.owner,'self')
  const b=call('brief',{work}),{phase,generation}=b.handoff
  const inputs={work,baseline:'v1',candidate:'v2',checks,sources:[{id:'example/cases',revision:'a'.repeat(40),stars:1}]}
  const comparison=call('study',inputs)
  const data={...inputs,expected:b.expected,generation,phase,basedOn:[b.reading.id],receipt:comparison.receipt,
    title:'反例能否保住',reason:'同源应只计一次',body:'合成数据对照',source:'实验报告.md',keep:'仅适用测试资料',next:'用新材料核对'}
  return {root,call,work,other,data,inputs,reset(){svc.close();svc=openService(home,{scan:false})},
    api(){return extension(svc).tools}}
}

test('isolated trial: scope, stale comparisons, safe retry, restart, attribution and phase boundary',t=>{
  const {call,work,other,data,inputs,reset}=setup(t)
  assert.throws(()=>call('log_study',data,other),/接手人/)
  assert.throws(()=>call('log_study',data,{child:true}),/现任/)
  assert.throws(()=>call('log_study',{...data,expected:0}),/新记录/)
  assert.throws(()=>call('log_study',{...data,checks:checks.slice(0,2)}),/重新比较/)
  assert.throws(()=>call('log_study',{...data,source:''}))
  assert.equal(call('study',{work}).previous,null)
  const save=call('log_study',data)
  assert.equal(save.verdict,'candidate')
  assert.equal(call('log_study',data).repeated,true)
  reset()
  const r=call('study',inputs,other)
  assert.equal(r.version,version)
  assert.equal(r.previous.event,save.id)
  assert.equal(r.previous.recheck,false)
  assert.equal(r.changes[0].change,'same')
  assert.equal(call('brief',{work}).checkpoint.id,save.id)
  assert.equal(call('brief',{work},other).handoff.owner,'other')
  assert.equal(call('study',{work:call('new_work',{title:'别的项目'}).id}).previous,null)
  assert.throws(()=>call('log_study',{...data,expected:r.expected,reason:'another'}),/重新比较/)
  call('returns',{work,action:'phase',generation:data.generation,phase:data.phase,label:'下一轮',reason:'验证完毕'})
  assert.equal(call('study',{work}).previous.recheck,true)
})
test('public contract is discoverable, rejects extras and one comparison cannot activate software',t=>{
  const {api,inputs}=setup(t),tools=api()
  const tool=n=>tools.find(x=>x.name===n)
  const s=tool('screen_evidence')
  assert.ok(s.annotations.readOnlyHint&&tool('study').annotations.readOnlyHint)
  assert.equal(tool('log_study').annotations.readOnlyHint,false)
  assert.throws(()=>s.run(null,{events:[item('x')],instruction:'unknown'}))
  assert.equal(s.run(null,{asOf,events:[item('x')]}).counts.candidate,1)
  const result=tool('study').run(null,inputs)
  assert.equal(result.version,version)
  assert.equal(result.previous,null)
  assert.equal(result.assessment.verdict,'candidate')
})
test('hot skill change invalidates the comparison even when the kernel version has not changed',t=>{
  const {root,call,work,inputs,data}=setup(t)
  const dir=path.join(root,'.agents','skills','consumer-service-discovery')
  mkdirSync(dir,{recursive:true})
  const file=path.join(dir,'SKILL.md')
  writeFileSync(file,'review A')
  assert.throws(()=>call('log_study',data),/重新比较/)
  const receipt=call('study',inputs).receipt
  call('log_study',{...data,receipt})
  assert.equal(call('study',{work}).previous.recheck,false)
  writeFileSync(file,'review B')
  assert.equal(call('study',{work}).previous.recheck,true)
})

test('upstream reader accepts listed public projects only and partial data cannot invent a release',async()=>{
  const calls=[]
  const request=async(url,options)=>{
    calls.push(url)
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.equal(options.headers.authorization,undefined)
    if(url.endsWith('/latest'))return {ok:false,status:404}
    return {ok:true,json:async()=>url.endsWith('/main')?{commit:{sha:'a'.repeat(40)}}:
      {private:false,full_name:'obra/superpowers',stargazers_count:123,default_branch:'main'}}
  }
  await assert.rejects(inspectProjects(['local/test'],request))
  assert.equal(calls.length,0)
  const result=await inspectProjects(['obra/superpowers','obra/superpowers'],request)
  assert.equal(calls.length,3)
  assert.equal(result.sources.length,1)
  assert.equal(result.sources[0].release,undefined)
  assert.equal(result.unavailable[0].status,404)
})
