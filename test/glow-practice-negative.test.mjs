import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {initHome,openService} from '../src/glow/service.mjs'

const observation={
  title:'复查同一个问题',reason:'预期修复问题并保留原能力',
  body:'实际对照记录见附表。',source:'验收/对照.md',
  keep:'只覆盖隔离环境',next:'换一个未见案例复核',
}
const checks=[
  {id:'reported-error',area:'problem',before:false,after:true},
  {id:'working-behavior',area:'guard',before:true,after:true},
  {id:'unseen-case',area:'transfer',before:true,after:true},
]
const rejects=checks.map(c=>c.area==='guard'?{...c,after:false}:c)
const unchanged=checks.map(c=>c.area==='problem'?{...c,before:true}:c)

function fixture(t){
  const root=mkdtempSync(path.join(tmpdir(),'glow-practice-negative-'))
  const home=path.join(root,'store')
  initHome(home,root)
  const svc=openService(home,{scan:false})
  t.after(()=>{svc.close();rmSync(root,{recursive:true,force:true})})
  const ctx={thread:'1'.repeat(24)}
  const call=(name,args)=>svc.call(name,args,'mcp',ctx)
  const work=call('new_work',{title:'练习复核'}).id
  const brief=()=>call('brief',{work})
  const initial=brief()
  const assignment='请你接着做这次练习复核'
  const take=call('listen',{work,mode:'take',query:assignment,assignment,
    expected:initial.expected,generation:initial.handoff.generation})
  assert.equal(take.effect.owner,'self')
  const point=(topic,kind,quote)=>call('listen',{work,mode:'record',query:quote,
    expected:brief().expected,points:[{topic,kind,quote}]}).saved[0].id
  const trial=(candidate,checks,basedOn)=>{
    const input={work,baseline:'baseline',candidate,checks}
    const {expected,handoff:{generation,phase}}=brief()
    const {receipt}=call('study',input)
    return call('log_study',{...input,...observation,basedOn,expected,generation,phase,receipt})
  }
  const pending=()=>brief().practiceReview?.items.map(x=>x.id)??[]
  const withdraw=id=>call('remember',{work,kind:'withdraw',title:'这份证据作废',replaces:id})
  return {svc,call,work,brief,point,trial,pending,withdraw}
}

test('failed and unchanged study evidence leaves the linked correction pending until a successful follow-up',t=>{
  const f=fixture(t)
  const point=f.point('遗漏实际对照','correction','你少做了实际对照')
  assert.deepEqual(f.pending(),[point])

  const failed=f.trial('regression',rejects,[point])
  assert.equal(failed.verdict,'reject')
  assert.deepEqual(f.pending(),[point])
  assert.equal(f.call('learning_round',{work:f.work,signal:'established'}).practice.action,'review-now')

  const equal=f.trial('same-outcome',unchanged,[point])
  assert.equal(equal.verdict,'unchanged')
  assert.equal(f.call('study',{work:f.work}).previous.event,equal.id)
  assert.deepEqual(f.pending(),[point])

  const followup=f.trial('fixed',checks,[point])
  assert.equal(followup.verdict,'candidate')
  assert.deepEqual(f.pending(),[])
  f.withdraw(followup.id)
  assert.deepEqual(f.pending(),[point])
})

test('a later failed trial leaves a separate manual observation in force until it is withdrawn',t=>{
  const f=fixture(t)
  const veto=f.point('试做界线','reject','我否决这版结果')
  const correction=f.point('另一项核查','correction','你忽略了其它使用者')
  const manual=f.call('remember',{...observation,body:'已核清原件为什么未通过，并订正事实。',
    work:f.work,kind:'evidence',audience:'background',basedOn:[veto]})
  assert.deepEqual(f.pending(),[correction])

  assert.equal(f.trial('different-failing-approach',rejects,[veto,correction]).verdict,'reject')
  assert.deepEqual(f.pending(),[correction])
  assert.ok(f.brief().active.some(item=>item.id===veto&&item.kind==='reject'))
  f.withdraw(manual.id)
  assert.deepEqual(f.pending(),[correction,veto])
})

test('a legacy latest-study record with a known negative verdict leaves the correction pending',t=>{
  const f=fixture(t)
  const point=f.point('旧版试验','correction','这一步仍不对')
  const failed=f.trial('older-version-failed',rejects,[point])
  // Older versions persisted the verdict only in the latest-study cursor.
  f.svc.db.prepare('DELETE FROM meta WHERE k=?').run('study-proof:'+failed.id)
  assert.deepEqual(f.pending(),[point])
})

test('a failed comparison does not keep a previous phase correction pending in a new phase',t=>{
  t.mock.timers.enable({apis:['Date']})
  const f=fixture(t)
  const point=f.point('上一阶段的修正','correction','这份材料少了一轮对照')
  assert.equal(f.trial('previous-phase-failed',rejects,[point]).verdict,'reject')
  assert.deepEqual(f.pending(),[point])

  t.mock.timers.tick(1000)
  const {generation,phase}=f.brief().handoff
  f.call('returns',{work:f.work,action:'phase',generation,phase,label:'第二阶段',reason:'切换对照材料'})
  assert.equal(f.brief().handoff.phase,phase+1)
  assert.deepEqual(f.pending(),[])
  const next=f.point('新材料遗漏','correction','此处缺少使用者的实测')
  assert.deepEqual(f.pending(),[next])
})
