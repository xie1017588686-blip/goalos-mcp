import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {extension} from '../src/glow/mcp.mjs'

const contrast={rival:'路线图被展示架挡住',ifAssumption:'更换路线颜色后，原地可辨认',
  ifRival:'不换颜色，只移开架子即可看清'}
const direct={signal:'rival',extent:'observed',freshness:'new',origin:'original'}
const seen={source:'公开样例/场地.md#入口',body:'原位置标识完全被遮挡。只移开架子，提示可见。'}
const result={part:'use',result:'partial',quote:'第二处仍走错',correction:'入口已能找到，第二处仍需另核'}

async function prepare(t){
  const f=await lessonFixture(t,{temp:process.cwd()})
  const goal='初次来访者能自己找到两个入口'
  const g=f.call('listen',{work:f.work,mode:'record',query:goal,
    points:[{topic:'来访',kind:'goal',quote:goal,priority:'carry'}]}).saved[0].id
  const common={action:'propose',stage:'choose',aim:goal,candidate:'重印彩色路线图',assumption:'原有颜色难辨',
    alternative:'移开挡路的展架',probe:'从入口只移动展架，复查两个方向',switchWhen:'若旧图已看清，无需重印',
    basedOn:[g],contrast}
  const write=(args,who=f.user)=>f.call('weigh_step',{...f.current(),request:randomUUID(),...args},who)
  const propose=(values={})=>write({...common,...values})
  const change=(prior,values={})=>write({action:'resolve',prior,verdict:'change',finding:'遮挡足以解释看不见的现象',
    next:'先移开架子再核对第二处',observation:seen,assessment:direct,...values})
  const review=(prior,proof,results=[result])=>write({action:'review',prior,proof,results})
  const open=id=>f.call('open_record',{id})
  return {f,common,write,propose,change,review,open}
}

test('real MCP branch keeps rival predictions fixed, records only partial work, then accepts a new distinguishing test',async t=>{
  const {f,propose,write,change,open,common}=await prepare(t)
  const action=extension(f.svc).tools.find(x=>x.name==='weigh_step').inputSchema.properties.action
  assert.ok(action.enum.includes('review'))
  const j=propose()
  assert.equal(j.judgment.aim,common.aim)
  const reading=f.call('read_step',{work:f.work,stage:'choose'})
  assert.match(reading.stepCheck,/contrast/)
  assert.ok(!JSON.stringify(reading).includes(contrast.rival))
  const before=f.current()
  const partial={action:'resolve',prior:j.id,verdict:'open',finding:'只看到标识，不知道访客能否找到两处',
    next:'请新访客从原位试走',assessment:{...direct,signal:'unclear',extent:'partial',gap:'缺第二处实测'},
    observation:{source:'公开样例/照片.md#平面图',body:'只核对到第一处位置'}}
  for(const invalid of [
    {...partial,contrast},
    {...partial,assessment:{...partial.assessment,gap:''}},
    {...partial,assessment:{...partial.assessment,extra:1}},
    {...partial,verdict:'change'},
    {...partial,verdict:'change',assessment:undefined},
    {...partial,observation:{...partial.observation,source:'https://example.org/?token=test'}},
  ]){
    assert.throws(()=>write(invalid))
    assert.deepEqual(f.current(),before)
  }
  const waiting=write(partial)
  assert.ok(waiting.proof)
  assert.equal(open(waiting.proof).body,partial.observation.body)
  assert.equal(waiting.judgment.status,'open')
  assert.equal(waiting.judgment.assessment.gap,'缺第二处实测')
  assert.equal(waiting.judgment.selected,undefined)
  f.reopen()
  const decided=change(waiting.id)
  assert.equal(decided.judgment.status,'change')
  assert.equal(decided.judgment.assessment.extent,'observed')
  assert.deepEqual(decided.judgment.contrast,contrast)
  assert.equal(open(decided.proof).body,seen.body)
  assert.ok(!Object.hasOwn(decided.judgment,'sameSourceAndText'))
  assert.equal(open(waiting.id).judgment.assessment.extent,'partial')
  assert.equal(f.brief().judgment.id,decided.id)
})

test('an old report filed now and a repeated original cannot be counted as new independent support',async t=>{
  const {f,propose,write,change}=await prepare(t)
  const existing=f.record('上次入口标识被遮挡')
  await new Promise(resolve=>setTimeout(resolve,8))
  const head=propose()
  const late=f.record('上次观测补录',f.work,{occurred:existing.recorded})
  const item={action:'resolve',prior:head.id,verdict:'change',proof:late.id,reuse:'场地设施未动',
    assessment:direct,next:'保留旧图，调整摆放',finding:'只有上次观测'}
  assert.throws(()=>write(item),/新发生/)
  const echoed=write({...item,verdict:'open',assessment:{...direct,origin:'repeat',freshness:'existing',sameAs:existing.id}})
  assert.equal(echoed.judgment.proofTiming,'backfilled')
  assert.equal(echoed.judgment.assessment.sameAs,existing.id)
  assert.equal(echoed.judgment.selected,undefined)
  const check=f.record(seen.body,f.work,{source:seen.source})
  const before=f.current()
  assert.throws(()=>change(echoed.id),/同源同文/)
  assert.deepEqual(f.current(),before)
  const wait=change(echoed.id,{verdict:'open',assessment:{...direct,origin:'repeat',sameAs:check.id}})
  assert.equal(wait.judgment.sameSourceAndText,check.id)
  assert.equal(wait.judgment.selected,undefined)
  const fresh=change(wait.id,{observation:{source:seen.source,body:'次日上午，两位新访客在移动架子后均看清路线图。'}})
  assert.equal(fresh.judgment.status,'change','one public record can contain multiple distinct trials')
  assert.equal(fresh.judgment.sameSourceAndText,undefined)
})

test('a sole change to the use result retains the other corrections and their own proof; retries and archived reads stay stable',async t=>{
  const {f,propose,change,write,review,open}=await prepare(t)
  const decision=change(propose().id)
  const proof=f.record('颜色可以看清。入口暂时找到了。第二处仍走错。')
  const assumption={part:'assumption',result:'contradicted',quote:'颜色可以看清',correction:'无需重新印刷'}
  const choice={part:'choice',result:'supported',quote:'入口暂时找到了',correction:'保留展架位置的调整'}
  const args={...f.current(),action:'review',prior:decision.id,request:randomUUID(),proof:proof.id,results:[assumption,choice,result]}
  const reviewed=f.call('weigh_step',args)
  assert.equal(f.call('weigh_step',args).id,reviewed.id)
  assert.equal(reviewed.judgment.status,'reviewed')
  assert.equal(reviewed.judgment.selected,undefined)
  assert.equal(reviewed.judgment.reviewOf,decision.id)
  assert.equal(reviewed.judgment.decisionProof,decision.proof)
  assert.equal(reviewed.judgment.results.length,3)
  assert.equal(open(decision.id).judgment.verdict,'change')
  assert.equal(f.brief().handoff.owner,'self')
  assert.throws(()=>review(reviewed.id,proof.id),/事后复核/)
  const updated={part:'use',result:'supported',quote:'两处都能独立找到',correction:'两处通过，其他路线未测'}
  const changeOne=write({action:'review',prior:reviewed.id,results:[updated],
    observation:{source:'公开样例/回访.md',body:'换一位访客试走，两处都能独立找到。'}})
  f.reopen()
  const latest=f.brief().judgment
  assert.equal(latest.reviewOf,decision.id)
  assert.equal(latest.id,changeOne.id)
  assert.equal(latest.selected,undefined)
  assert.deepEqual(latest.results.map(x=>x.proof),[proof.id,proof.id,changeOne.proof])
  assert.deepEqual(latest.results.map(x=>x.result),['contradicted','supported','supported'])
  assert.equal(open(reviewed.id).judgment.results[2].result,'partial')
  assert.ok(open(latest.id).basedOn.includes(proof.id))
  const corrected=f.record('最初记录的入口编号有误',f.work,{replaces:proof.id})
  const stale=f.brief().judgment
  assert.equal(stale.status,'recheck')
  assert.ok(stale.changedBasis.some(c=>c.after===corrected.id))
  assert.equal(stale.results,undefined)
})

test('owner, version, phase and foreign outstanding records cannot be bypassed by later feedback',async t=>{
  const {f,propose,change,review,write}=await prepare(t)
  const early=f.record('上次第二处仍走错')
  const head=propose()
  const action={action:'review',results:[result],prior:head.id,proof:early.id}
  assert.throws(()=>write(action),/当前有效/)
  const done=change(head.id)
  const foreign=f.record('第二处仍走错',f.away)
  const later=f.record('实地核对，第二处仍走错')
  const before=f.current()
  assert.throws(()=>review(done.id,early.id),/事后复核/)
  assert.throws(()=>review(done.id,foreign.id))
  assert.throws(()=>review(done.id,later.id,[result,result]))
  assert.throws(()=>review(done.id,later.id,[{...result,quote:'不在原件中'}]),/短引/)
  assert.throws(()=>write({...action,prior:done.id,proof:later.id},f.other))
  assert.throws(()=>write({...action,prior:done.id,proof:later.id},{...f.user,agent_id:'branch'}))
  assert.throws(()=>write({...action,prior:done.id,proof:later.id,expected:head.seq}))
  assert.throws(()=>write({action:'review',prior:done.id,results:[result],observation:seen}),/事后复核/)
  assert.throws(()=>write({action:'review',prior:done.id,results:[result],
    observation:{...seen,body:'没有提及任何一个入口'}}),/短引/)
  assert.deepEqual(f.current(),before,'invalid or unquoted review rolls back the inline evidence')
  f.call('returns',{work:f.work,generation:before.generation,phase:before.phase,action:'phase',label:'换场地',reason:'前次场地已结束'})
  assert.throws(()=>review(done.id,later.id))
})

test('ordinary work and legacy proposals need no new fields, and a 1800 character recall still points to the evidence',async t=>{
  const {f,common,write,open}=await prepare(t)
  const active={work:f.work,query:'入口',budget:1800}
  assert.equal(f.call('recall',{...active,stage:'routine'}).stepCheck,undefined)
  assert.equal(f.brief().judgment,undefined)
  const asking=f.call('recall',{...active,stage:'choose'})
  assert.match(asking.stepCheck,/另一解释/)
  assert.ok(JSON.stringify(asking).length<=1800)
  const {contrast:unused,...legacy}=common
  const head=write(legacy)
  const judgment=write({action:'resolve',prior:head.id,verdict:'keep',finding:'保留原方案',observation:seen})
  f.reopen()
  assert.equal(f.brief().judgment.selected,common.candidate)
  assert.equal(open(judgment.id).judgment.assessment,undefined)
  const report=write({action:'review',prior:judgment.id,results:[result],
    observation:{source:'公开样例/第二次回访.md',body:'第二处仍走错。'}})
  assert.equal(report.judgment.reviewOf,judgment.id)
  const next=write({...common,prior:report.id})
  const page=f.call('recall',{...active,stage:'choose'})
  assert.ok(JSON.stringify(page).length<=1800)
  assert.ok(!JSON.stringify(page).includes(contrast.rival))
  assert.equal(f.brief().judgment.id,next.id)
  assert.equal(f.call('read_step',{work:f.work,stage:'verify',bytes:48}).state,'incomplete')
})

test('separate post-choice outcomes recorded in one sitting may be reviewed in any order without reverting an already checked part',async t=>{
  const {f,propose,change,review}=await prepare(t)
  const done=change(propose().id)
  const first=f.record('入口处颜色无碍')
  const second=f.record('第二处仍走错')
  const use=review(done.id,second.id)
  const assumption={part:'assumption',result:'contradicted',quote:'颜色无碍',correction:'保留黑白路线图'}
  const combined=review(use.id,first.id,[assumption])
  assert.deepEqual(combined.judgment.results.map(r=>r.part),['use','assumption'])
  assert.throws(()=>review(combined.id,first.id,[{...result,quote:'颜色无碍'}]),/已有结果/)
  assert.equal(f.brief().judgment.id,combined.id)
})

test('identical predictions, mixed evidence, a contradicted premise and unlocated copies cannot settle a new bet',async t=>{
  const {f,propose,common,write,change}=await prepare(t)
  for(const invalid of [
    {...contrast,ifRival:contrast.ifAssumption+'。'},
    {...contrast,rival:common.assumption},
    {...contrast,ifAssumption:''},
    {...contrast,ifRival:'只有一种可能',summary:'未经核实'}
  ])assert.throws(()=>propose({contrast:invalid}))
  const head=propose()
  const before=f.current()
  for(const invalid of [
    {...direct,signal:'mixed'},
    {...direct,origin:'repeat'},
    {...direct,freshness:'unknown'},
    {...direct,origin:'unknown'},
    {...direct,freshness:'existing'},
    {...direct,sameAs:head.id}
  ])assert.throws(()=>change(head.id,{assessment:invalid}))
  assert.throws(()=>write({action:'resolve',prior:head.id,verdict:'keep',finding:'行动照旧',
    observation:seen,assessment:direct}),/前提不成立/)
  assert.deepEqual(f.current(),before)
  const accepted=change(head.id,{assessment:{...direct,freshness:'existing',applicable:'到现场复核，展架和标牌位置未变'}})
  assert.equal(accepted.judgment.assessment.freshness,'existing')
})

test('the 1800-character head keeps full public cues and deferred recheck locators through later volume',async t=>{
  const {f,common,propose,change}=await prepare(t)
  const head=propose({contrast:{...contrast,ifAssumption:'现场观察'.repeat(40)}})
  const j=change(head.id)
  for(let i=0;i<12;i++)f.record('来访者拿到路线图。'.repeat(50),f.work,{title:'试走记录'+i})
  const q={work:f.work,stage:'verify',query:'试走记录',budget:1800}
  const page=f.call('recall',q)
  assert.ok(JSON.stringify(page).length<=1800)
  assert.match(page.stepCheck,/review/)
  assert.ok(!JSON.stringify(page).includes(common.contrast.rival))
  const oldProof=f.record('原记录误写了方向',f.work,{replaces:j.proof})
  const urgent=f.call('recall',q)
  assert.ok(JSON.stringify(urgent).length<=1800)
  assert.equal(urgent.judgment.id,j.id)
  assert.equal(urgent.judgment.status,'recheck')
  assert.ok(f.brief().judgment.changedBasis.some(x=>x.after===oldProof.id))
})

test('a previously identified relay cannot be promoted to a fresh original by reusing its proof ID',async t=>{
  const {f,propose,change}=await prepare(t)
  const first=f.record('早期试走日志。')
  const j=propose()
  const repeat=change(j.id,{verdict:'open',next:'现场重新试走',assessment:{...direct,
    origin:'repeat',freshness:'existing',sameAs:first.id}})
  const fake={...f.current(),request:randomUUID(),action:'resolve',prior:repeat.id,proof:repeat.proof,
    reuse:'材料未变',assessment:direct,verdict:'change',finding:'重复阅读早期日志',next:'调整展架'}
  assert.throws(()=>f.call('weigh_step',fake),/转述|原件|旧事实/)
  assert.equal(f.brief().judgment.status,'open')
  assert.equal(change(repeat.id,{observation:{...seen,body:'下一位访客移动展架后读出了标识。'}}).judgment.status,'change')
})
