import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {initHome,openService} from '../src/glow/service.mjs'
import {compareTrial,logStudy,study,studyProof} from '../src/glow/study.mjs'

const checks=[
  {id:'original-error',area:'problem',before:false,after:true},
  {id:'retained-function',area:'guard',before:true,after:true},
  {id:'other-case',area:'transfer',before:true,after:true},
]
const source={id:'example/repo',revision:'a'.repeat(40),release:'v1'}
const newRevision={...source,revision:'b'.repeat(40)}
const owner={thread:'1'.repeat(24)}
const successor={thread:'2'.repeat(24)}
const details={
  title:'复查测试中出现的问题',
  reason:'预期修复问题并保留原能力',
  body:'在隔离实例运行对照并保留输出。',
  source:'测试证据.md',
  keep:'证据只覆盖隔离实例',
  next:'用新的未见例验证',
}

function fixture(t,{withPlan=true}={}){
  const root=mkdtempSync(path.join(tmpdir(),'glow-study-integrity-'))
  const home=path.join(root,'store')
  initHome(home,root)
  let svc=openService(home,{scan:false})
  let peer=openService(home,{scan:false})
  t.after(()=>{svc.close();peer.close();rmSync(root,{recursive:true,force:true})})
  const call=(method,args,ctx=owner)=>svc.call(method,args,'mcp',ctx)
  const callPeer=(method,args,ctx=owner)=>peer.call(method,args,'mcp',ctx)
  const work=call('new_work',{title:'隔离学习验证'}).id
  const current=(ctx=owner)=>call('brief',{work},ctx)
  const take=(ctx=owner,plan=withPlan,label='接续问题')=>{
    const brief=current(ctx), query='请你接着负责'+label
    const result=call('listen',{
      work,query,assignment:query,mode:'take',
      expected:brief.expected,generation:brief.handoff.generation,
      ...(plan&&{plan:{purpose:label,result:'实际对照',checks:['保留原能力'],next:'换案例复验'}}),
    },ctx)
    assert.equal(result.effect.owner,'self')
    return result.planId
  }
  const reading=take()
  const inputs={work,baseline:'old-version',candidate:'new-version',checks,sources:[source]}
  const make=({input=inputs,summary,ctx=owner,basedOn}={})=>{
    const brief=current(ctx)
    return {...input,...details,expected:brief.expected,...{
      generation:brief.handoff.generation,phase:brief.handoff.phase,
      basedOn:basedOn??[brief.reading?.id].filter(Boolean),
      receipt:(summary??call('study',input,ctx)).receipt,
    }}
  }
  return {home,work,reading,inputs,call,callPeer,current,take,make,
    get db(){return svc.db},
    restart(){svc.close();peer.close();svc=openService(home,{scan:false});peer=openService(home,{scan:false})},
  }
}

test('a case that failed before cannot establish protection of working behavior',()=>{
  const bad=checks.map(c=>c.area==='guard'?{...c,before:false}:c)
  assert.equal(compareTrial(bad).verdict,'incomplete')
  assert.deepEqual(compareTrial(bad).missing,['guard'])
  assert.throws(()=>compareTrial([...checks,{...checks[2],id:checks[0].id.toUpperCase()}]),/重复测试编号/)
})

test('a rotating active window retains the latest 32 sources and records displacement on each proof',t=>{
  const f=fixture(t)
  const first=Array.from({length:32},(_,i)=>({id:'example/repo-'+i,revision:'a'.repeat(40),release:'v1'}))
  const newcomer={id:'example/novel-source',revision:'c'.repeat(40)}
  const one=f.call('log_study',f.make({input:{...f.inputs,sources:first}}))
  assert.equal(one.tracked,32)
  const two=f.call('log_study',f.make({input:{...f.inputs,candidate:'with-new-source',sources:[newcomer]}}))
  assert.equal(two.tracked,32)
  assert.deepEqual(two.outOfWindow,[first.at(-1).id])
  const three=f.call('log_study',f.make({input:{...f.inputs,candidate:'followup-no-new-source',sources:[]}}))
  assert.equal(three.tracked,32)
  assert.equal(three.outOfWindow,undefined)
  f.restart()
  const observed=f.call('study',{work:f.work,sources:[newcomer,first.at(-1)]})
  assert.equal(observed.changes.find(v=>v.id===newcomer.id).change,'same')
  assert.equal(observed.changes.find(v=>v.id===first.at(-1).id).change,'first')
  const meta=key=>JSON.parse(f.db.prepare("SELECT v FROM meta WHERE k=?").get(key).v)
  const cursor=meta('study:'+f.work)
  const ctx={...owner,origin:'mcp',profileHash:cursor.profileHash}
  const audit=id=>studyProof(f.db,{work:f.work,event:id,includeSources:true},ctx,cursor.version)
  const result=audit(two.id)
  assert.deepEqual(result.sourcesObserved,[newcomer])
  assert.deepEqual(result.sourcesBefore,first)
  assert.deepEqual(result.sourcesOutside,[first.at(-1).id])
  assert.deepEqual(audit(three.id).sourcesObserved,[])
  assert.deepEqual(audit(one.id).sourcesObserved,first)
  assert.equal(meta('study-proof:'+one.id).before,meta('study-proof:'+three.id).observed,
    'the unchanged empty snapshot shares its stored content')
})

test('an indexed proof remains tied to the current working basis, stage and runtime after a newer result',t=>{
  const f=fixture(t)
  const earliest=f.call('log_study',f.make())
  const latest=f.call('log_study',f.make({input:{...f.inputs,candidate:'next learnable candidate'}}))
  assert.notEqual(earliest.id,latest.id)
  const cursor=JSON.parse(f.db.prepare("SELECT v FROM meta WHERE k=?").get('study:'+f.work).v)
  const ctx={...owner,origin:'mcp',profileHash:cursor.profileHash}
  const atCurrent=()=>studyProof(f.db,{work:f.work,event:earliest.id},ctx,cursor.version)
  assert.equal(atCurrent().recheck,false)
  assert.equal(studyProof(f.db,{work:f.work,event:earliest.id},ctx,'different-runtime').recheck,true)
  assert.equal(studyProof(f.db,{work:f.work,event:earliest.id},{...ctx,profileHash:'different-method'},cursor.version).recheck,true)
  const cross=f.call('new_work',{title:'无关工作'}).id
  assert.equal(studyProof(f.db,{work:cross,event:earliest.id},ctx,cursor.version),null)
  f.take(owner,true,'改用新的有效依据')
  assert.equal(atCurrent().recheck,true)
})

test('late comparison cannot be restamped with a new phase or a new owner',t=>{
  const f=fixture(t)
  const ownerPreview=f.call('study',f.inputs)
  const original=f.current()
  f.take(successor,false,'延续第一次实验')
  assert.equal(f.current(successor).expected,original.expected)
  assert.throws(()=>f.call('log_study',f.make({summary:ownerPreview,ctx:successor}),successor),/重新比较/)
  const phasePreview=f.call('study',f.inputs,successor)
  f.call('returns',{work:f.work,action:'phase',generation:original.handoff.generation+1,
    phase:original.handoff.phase,label:'第二轮',reason:'改用另一套材料'},successor)
  assert.equal(f.current(successor).expected,original.expected)
  assert.throws(()=>f.call('log_study',f.make({summary:phasePreview,ctx:successor,basedOn:[f.reading]}),successor),/重新比较/)
  assert.throws(()=>f.call('log_study',f.make({ctx:successor,basedOn:[f.reading]}),successor),/此前的方案或阶段/)
  assert.equal(f.call('study',{work:f.work}).previous,null)
  f.take(successor,true,'第二阶段重新验证')
  const saved=f.call('log_study',f.make({ctx:successor}),successor)
  assert.equal(saved.verdict,'candidate')
  assert.equal(f.current(successor).checkpoint.id,saved.id)
})

test('an updated comparison still needs the latest applicable reading and same work dependencies',t=>{
  const f=fixture(t)
  const prior=f.make()
  const goal=f.call('remember',{work:f.work,kind:'goal',title:'只看有效证据'}).id
  assert.throws(()=>f.call('log_study',{...f.make(),receipt:prior.receipt}),/重新比较/)
  assert.throws(()=>f.call('log_study',f.make({basedOn:[goal]})),/当前.*依据|当前.*方案/)
  const revised=f.take(owner,true,'新校验路径')
  assert.notEqual(revised,f.reading)
  assert.throws(()=>f.call('log_study',f.make({basedOn:[f.reading]})),/当前.*依据|当前.*方案/)
  const elsewhere=f.call('new_work',{title:'平行项目'}).id
  const foreign=f.call('remember',{work:elsewhere,kind:'evidence',title:'同名素材',body:'来自别的工作'}).id
  assert.throws(()=>f.call('log_study',f.make({basedOn:[revised,foreign]})),/不属于本工作/)
  assert.equal(f.call('study',{work:f.work}).previous,null)
  const saved=f.call('log_study',f.make())
  assert.equal(f.call('study',{work:f.work}).previous.recheck,false)
  f.take(owner,true,'调整适用条件')
  assert.equal(f.current().checkpoint.status,'planned')
  const after=f.call('study',{work:f.work})
  assert.equal(after.previous.event,saved.id)
  assert.equal(after.previous.recheck,true)
})

test('unplanned work can use an active direct basis',t=>{
  const f=fixture(t,{withPlan:false})
  const basis=f.call('remember',{work:f.work,kind:'evidence',title:'复查原件',body:'实际对照记录'}).id
  const saved=f.call('log_study',f.make({basedOn:[basis]}))
  assert.equal(saved.verdict,'candidate')
  assert.equal(f.call('study',{work:f.work}).previous.event,saved.id)
})

test('failed proof stays visible as failed and an incomplete proof does not become the checkpoint',t=>{
  const f=fixture(t)
  const bad={...f.inputs,checks:checks.map(c=>c.area==='guard'?{...c,before:false}:c)}
  assert.throws(()=>f.call('log_study',f.make({input:bad})),/对照不完整/)
  assert.equal(f.current().checkpoint.status,'planned')
  const failure={...f.inputs,checks:checks.map(c=>c.area==='guard'?{...c,after:false}:c)}
  const saved=f.call('log_study',{...f.make({input:failure}),body:'声称所有能力都改善了。'})
  assert.equal(saved.verdict,'reject')
  assert.match(f.current().checkpoint.observed,/.*未通过/)
})

test('retries and reordered copies cannot move a newer result or its public-source cursor',t=>{
  const f=fixture(t)
  const first=f.make()
  const concurrent=f.make({input:{...f.inputs,candidate:'next-version',sources:[newRevision]}})
  const accepted=f.call('log_study',first)
  assert.throws(()=>f.callPeer('log_study',concurrent),/新记录/)
  const duplicate={...f.inputs,checks:checks.toReversed(),sources:[newRevision]}
  assert.throws(()=>f.callPeer('log_study',{...f.make({input:duplicate}),title:'重新包装原测试'}),/重复|新增/)
  assert.equal(f.current().checkpoint.id,accepted.id)
  assert.equal(f.call('study',{work:f.work,sources:[newRevision]}).changes[0].change,'head')
  const extended={...duplicate,checks:[...checks,{id:'additional-case',area:'transfer',before:false,after:true}]}
  const second=f.callPeer('log_study',f.make({input:extended}))
  assert.notEqual(second.id,accepted.id)
  f.restart()
  const script = "import {openService} from "+JSON.stringify(new URL('../src/glow/service.mjs',import.meta.url).href)+";"+[
    "import {readFileSync} from 'node:fs'",
    "const {home,first,owner}=JSON.parse(readFileSync(0,'utf8'))",
    "const svc=openService(home,{scan:false})",
    "try{console.log(JSON.stringify(svc.call('log_study',first,'mcp',owner)))}finally{svc.close()}",
  ].join(';')
  for(let attempt=0;attempt<2;attempt++){
    const processResult=spawnSync(process.execPath,['--input-type=module','-e',script],{
      encoding:'utf8',input:JSON.stringify({home:f.home,first,owner}),timeout:10000,windowsHide:true,
    })
    assert.equal(processResult.status,0,processResult.error?.message??processResult.stderr)
    assert.deepEqual(JSON.parse(processResult.stdout),{id:accepted.id,verdict:'candidate',repeated:true})
  }
  assert.equal(f.call('study',{work:f.work,sources:[newRevision]}).changes[0].change,'same')
  assert.equal(f.current().checkpoint.id,second.id)
})

test('a stored cursor from the previous format remains readable across a restart',t=>{
  const f=fixture(t)
  const saved=f.call('log_study',f.make())
  const key='study:'+f.work
  const {event,at,phase,version,verdict,candidate,sources,input}=JSON.parse(f.db.prepare('SELECT v FROM meta WHERE k=?').get(key).v)
  f.db.prepare('UPDATE meta SET v=? WHERE k=?').run(JSON.stringify({event,at,phase,version,verdict,candidate,sources,input}),key)
  f.restart()
  const report=f.call('study',{work:f.work,sources:[newRevision]})
  assert.equal(report.previous.event,saved.id)
  assert.equal(report.previous.recheck,true)
  assert.equal(report.changes[0].change,'head')
  assert.equal(report.changes[0].previous.release,source.release)
})


test('a new running version can log the same test matrix after recomparison',t=>{
  const f=fixture(t)
  const first=f.call('log_study',f.make())
  const ctx={...owner,origin:'mcp'}
  const report=study(f.db,f.inputs,ctx,'isolated-next-version')
  assert.equal(report.previous.recheck,true)
  const next=logStudy(f.db,f.make({summary:report}),ctx,'isolated-next-version')
  assert.notEqual(next.id,first.id)
  assert.equal(f.current().checkpoint.id,next.id)
})
