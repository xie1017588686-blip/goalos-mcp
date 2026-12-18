
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {initHome,openService} from '../src/glow/service.mjs'
import {createWork,remember} from '../src/glow/journal.mjs'
import {continuity} from '../src/glow/continuity.mjs'
import {lessons,reviseLesson,lessonHints} from '../src/glow/lessons.mjs'
import {study,logStudy} from '../src/glow/study.mjs'

const runtime='1.5.0-fixture'
const owner={origin:'mcp',thread:'1'.repeat(24),profileHash:'same-method'}
const successor={...owner,thread:'2'.repeat(24)}
const tests=[
  {id:'old-failure',area:'problem',before:false,after:true},
  {id:'still-works',area:'guard',before:true,after:true},
  {id:'unseen-example',area:'transfer',before:false,after:true}
]
const sample={
  title:'逐项核对日期',
  principle:'区分事件发生日与转述日',
  appliesWhen:'公开项目与买方原帖有版本差异',
  counterexample:'采集时间不能替代现场时间',
  scope:'project',
  sources:['项目甲/研究/验证.md']
}
const general={...sample,scope:'general',sources:['https://www.wohlin.eu/ease14.pdf']}

function start(t){
  const folder=mkdtempSync(path.join(tmpdir(),'glow-lesson-test-'))
  const home=path.join(folder,'home')
  for(const project of ['项目甲','项目乙']){
    mkdirSync(path.join(folder,project))
    writeFileSync(path.join(folder,project,'README.md'),'# '+project,'utf8')
  }
  initHome(home,folder)
  let svc=openService(home,{scan:false})
  let peer=openService(home,{scan:false})
  t.after(()=>{svc.close();peer.close();rmSync(folder,{recursive:true,force:true})})
  svc.call('rescan')
  const projects=new Map(svc.call('library',{category:'project'}).items.map(p=>[p.project,p.id]))
  const first=createWork(svc.db,{title:'本机学习',parent:projects.get('项目甲')}).id
  const sameProject=createWork(svc.db,{title:'主题不同的同项目',parent:projects.get('项目甲')}).id
  const outside=createWork(svc.db,{title:'外部项目',parent:projects.get('项目乙')}).id
  const alias=createWork(svc.db,{title:'显示名相同的便笺',project:'项目甲'}).id
  let serial=0
  function take(work,who=owner){
    const old=svc.call('brief',{work},'mcp',who)
    const query='请你接着负责项目学习'
    const r=svc.call('listen',{work,query,assignment:query,mode:'take',
      expected:old.expected,generation:old.handoff.generation},'mcp',who)
    assert.equal(r.effect.owner,'self')
  }
  for(const work of [first,sameProject,outside])take(work)
  const brief=(work=first,who=owner)=>svc.call('brief',{work},'mcp',who)
  const args=(action,fields={},work=first,who=owner)=>{
    const b=brief(work,who)
    return {action,work,expected:b.expected,generation:b.handoff.generation,phase:b.handoff.phase,
      request:'lesson-test-'+ ++serial,...fields}
  }
  const change=(action,fields,work=first,who=owner)=>reviseLesson(svc.db,args(action,fields,work,who),who,runtime)
  function observe(card,{work=first,who=owner,checks=tests,candidate=card.trialKey,basis}={}){
    const evidence=basis??remember(svc.db,{work,kind:'evidence',title:'公开原件验证',body:'隔离对照结果及上下游条件'},'mcp').id
    const b=brief(work,who)
    const inputs={work,baseline:'previous practice',candidate,checks}
    return logStudy(svc.db,{...inputs,receipt:study(svc.db,inputs,who,runtime).receipt,basedOn:[evidence],
      expected:b.expected,generation:b.handoff.generation,phase:b.handoff.phase,title:'已换例并保留输入与对照结果',
      body:'测试一例近日报告和另一例公开活动，两例均过。',reason:'应按真实发生日归类',
      source:'项目甲/研究/初验.md',keep:'同一来源合并',next:'用新形式继续核对条件'},who,runtime)
  }
  const verification=id=>({study:id,unseenCase:'旧餐馆小票上的实际发生日与实际看到日被分开',
    reference:'项目甲/研究/换例验收.md'})
  const adopt=(r,options)=>change('adopt',{...ref(r),reason:'上一个确认保留，新例也已通过',
    verification:verification(observe(r,options).id)})
  return {first,sameProject,outside,alias,brief,change,adopt,take,args,observe,verification,
    call(name,args,ctx=owner){return svc.call(name,args,'mcp',ctx)},
    get db(){return svc.db},get peer(){return peer.db},
    reopen(){svc.close();peer.close();svc=openService(home,{scan:false});peer=openService(home,{scan:false})}}
}

const ref=card=>({id:card.id,revision:card.revision})
const get=(f,args={},who=owner)=>lessons(f.db,args,who,runtime)

test('older libraries remain read-only until a confirmed owner makes the first change',t=>{
  const f=start(t)
  const schema=()=>f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='glow_learning_cards'").get().n
  assert.equal(schema(),0)
  assert.deepEqual(get(f,{work:f.first}).items,[])
  assert.deepEqual(lessonHints(f.db,{work:f.first,query:'逐项核对日期'}),[])
  assert.equal(schema(),0)
  const payload=f.args('propose',{card:sample})
  assert.throws(()=>reviseLesson(f.db,payload,{...owner,child:true},runtime),/当前负责人/)
  assert.throws(()=>reviseLesson(f.db,payload,successor,runtime),/当前负责人/)
  assert.throws(()=>reviseLesson(f.db,{...payload,generation:0},owner,runtime),/代次/)
  assert.equal(schema(),0)
  const proposed=reviseLesson(f.db,payload,owner,runtime)
  assert.equal(proposed.status,'candidate')
  assert.equal(schema(),1)
  assert.equal(f.db.prepare('PRAGMA user_version').get().user_version,2)
  assert.equal(f.brief().expected,payload.expected+1)
  assert.deepEqual(reviseLesson(f.peer,payload,owner,runtime),{...proposed,repeated:true})
  assert.throws(()=>reviseLesson(f.peer,{...payload,card:{...sample,title:'不同内容'}},owner,runtime),/内容已变化/)
  assert.deepEqual(get(f,{work:f.first,id:proposed.id,includeHistory:true}).history.map(r=>r.status),['candidate'])
  const archived=f.change('archive',{...ref(proposed),reason:'先留原件，再复验'})
  assert.deepEqual(reviseLesson(f.peer,payload,owner,runtime),
    {...proposed,repeated:true,superseded:true,current:{...ref(archived),status:'archived'}})
})

test('projects see adopted local lessons and any work can request adopted general lessons without private provenance',t=>{
  const f=start(t)
  const local=f.change('propose',{card:sample})
  const broad=f.change('propose',{card:{...general,title:'对照稿核对日期'}})
  assert.deepEqual(get(f).items,[])
  assert.deepEqual(get(f,{work:f.sameProject,status:'candidate'}).items,[])
  assert.throws(()=>get(f,{work:f.outside,id:local.id}),/没有可读/)
  assert.throws(()=>get(f,{work:f.sameProject,id:broad.id}),/没有可读/)
  const acceptedLocal=f.adopt(local)
  const acceptedBroad=f.adopt(broad)
  assert.deepEqual(new Set(get(f,{work:f.sameProject}).items.map(i=>i.id)),new Set([local.id,broad.id]))
  assert.deepEqual(get(f,{work:f.outside}).items.map(i=>i.id),[broad.id])
  assert.deepEqual(get(f,{work:f.alias}).items.map(i=>i.id),[broad.id])
  assert.throws(()=>get(f,{work:f.alias,id:local.id}),/没有可读/)
  assert.deepEqual(get(f).items.map(i=>i.id),[broad.id])
  const outsider=get(f,{work:f.outside,id:broad.id}).items[0]
  assert.equal(outsider.verification,undefined)
  assert.equal(outsider.event,undefined)
  assert.doesNotMatch(JSON.stringify(outsider),/项目甲|换例验收/)
  const view=get(f,{work:f.first,id:broad.id}).items[0]
  assert.equal(view.verification.assessment,'reported')
  assert.equal(view.verification.reference,'项目甲/研究/换例验收.md')
  const visiting=get(f,{work:f.first,id:local.id},successor).items[0]
  assert.equal(visiting.verification,undefined)
  assert.equal(visiting.event,undefined)
  assert.throws(()=>get(f,{work:f.first,id:local.id,includeHistory:true},successor),/当前负责人/)
  assert.deepEqual(get(f,{work:f.first,status:'candidate'},successor).items,[])
  f.take(f.first,successor)
  assert.equal(get(f,{work:f.first,id:local.id},successor).items[0].verification.assessment,'reported')
  assert.equal(get(f,{work:f.first,id:local.id},owner).items[0].verification,undefined)
  assert.equal(get(f,{work:f.sameProject,id:local.id},owner).items[0].needsReview,undefined)
  assert.deepEqual(lessonHints(f.db,{work:f.outside,query:'对照稿核对日期'}).map(i=>i.id),[broad.id])
  assert.equal(get(f,{work:f.sameProject,dependencies:[ref(acceptedLocal)]}).dependencies[0].state,'current')
  assert.equal(get(f,{work:f.outside,dependencies:[ref(acceptedLocal)]}).dependencies[0].state,'unavailable')
  assert.equal(get(f,{dependencies:[ref(acceptedBroad)]}).dependencies[0].state,'current')
})

test('Chinese oral search keeps late and multi-word clues in explicit results and live recall',t=>{
  const f=start(t)
  const wanted=f.adopt(f.change('propose',{card:{...general,title:'独立原发日期核对'}}))
  f.adopt(f.change('propose',{card:{...general,title:'会议材料中文校对',principle:'会前校对参加人的安排与资料'}}))
  const filler='嗯这个我先把明天开会要说的各种事情大概讲清楚，等对完所有其他东西我们回到以前的问题。'
  const queries=['独立原发日期核对',filler+'独立原发日期核对',
    filler.repeat(5)+'独立原发日期核对',filler.repeat(5)+'我想确认原发日期，避免把报道转述视作同一时间。']
  for(const query of queries){
    const scoped={work:f.outside,query}
    assert.equal(get(f,scoped).items[0]?.id,wanted.id)
    assert.equal(lessonHints(f.db,scoped)[0]?.id,wanted.id)
    assert.equal(f.call('recall',{...scoped,budget:4000}).lessonHints?.[0]?.id,wanted.id)
  }
})

test('adoption binds the live test result to a candidate revision and refuses failures and stale proofs',t=>{
  const f=start(t)
  const candidate=f.change('propose',{card:sample})
  const verification=(studyId)=>({reason:'完成对照',...ref(candidate),verification:f.verification(studyId)})
  assert.throws(()=>f.change('adopt',verification('e_'+'1'.repeat(32))),/当前阶段的对照/)
  const fake=f.observe(candidate,{candidate:'some unrelated experiment'})
  assert.throws(()=>f.change('adopt',verification(fake.id)),/当前阶段的对照/)
  const failed=f.observe(candidate,{checks:tests.map(c=>c.area==='transfer'?{...c,after:false}:c)})
  assert.equal(failed.verdict,'reject')
  assert.throws(()=>f.change('adopt',verification(failed.id)),/当前阶段的对照/)
  const successful=f.observe(candidate)
  const drift={...owner,profileHash:'updated-method'}
  assert.throws(()=>f.change('adopt',verification(successful.id),f.first,drift),/当前阶段的对照/)
  const edit=f.change('revise',{...ref(candidate),reason:'限定使用条件',
    card:{...sample,appliesWhen:'首次发布与转载都可以打开时'}})
  assert.throws(()=>f.change('adopt',{...verification(successful.id),...ref(edit)}),/当前阶段的对照/)
  const adopted=f.adopt(edit)
  assert.equal(adopted.status,'adopted')
  assert.throws(()=>f.change('adopt',{...verification(successful.id),...ref(adopted)}),/当前不能/)
})

test('withdrawing adoption evidence keeps the record for inspection and stops hints and new dependent use',t=>{
  const f=start(t)
  const basis=remember(f.db,{work:f.first,kind:'evidence',title:'原始条件',body:'当前适用'},'mcp').id
  const lesson=f.adopt(f.change('propose',{card:general}),{basis})
  const dependent=f.adopt(f.change('propose',{card:{...general,title:'双证据互校',dependencies:[ref(lesson)]}}))
  const candidate=f.change('propose',{card:{...general,title:'另一张独立试验'}})
  const receipt=f.observe(candidate,{basis})
  assert.ok(lessonHints(f.db,{work:f.outside,query:general.title}).some(x=>x.id===lesson.id))
  const rec=remember(f.peer,{work:f.first,kind:'withdraw',title:'旧条件撤回',replaces:basis,
    body:'新材料让条件失效'},'mcp')
  assert.ok(rec.id)
  assert.equal(f.call('open_record',{work:f.first,id:lesson.verification.study}).needsReview,true)
  assert.equal(get(f,{work:f.outside,id:lesson.id}).items[0].needsReview,true)
  const dependencies=get(f,{work:f.outside,dependencies:[ref(lesson),ref(dependent)]}).dependencies
  assert.equal(dependencies.find(d=>d.id===lesson.id).state,'needs-review')
  assert.equal(dependencies.find(d=>d.id===dependent.id).changed[0].reason,'evidence-changed')
  assert.deepEqual(lessonHints(f.db,{work:f.outside,query:general.title}),[])
  assert.equal(f.call('recall',{work:f.outside,query:general.title,budget:4000}).lessonHints,undefined)
  assert.throws(()=>f.change('propose',{card:{...general,title:'尝试沿用失效条件',dependencies:[ref(lesson)]}}),/依赖已改变/)
  assert.throws(()=>f.change('adopt',{...ref(candidate),reason:'验证结论已撤回',
    verification:f.verification(receipt.id)}),/当前阶段的对照/)
})

test('two eligible observations retain their own verification across a restart and can be adopted in either order',t=>{
  const f=start(t)
  for(const reverse of [false,true]){
    const a=f.change('propose',{card:{...sample,title:reverse?'逐项核对卖方':'逐项核对日期'}})
    const b=f.change('propose',{card:{...sample,title:reverse?'复核原发和细节':'复核原发和转述'}})
    const proofA=f.observe(a)
    const proofB=f.observe(b)
    assert.notEqual(proofA.id,proofB.id)
    assert.equal(study(f.db,{work:f.first},owner,runtime).previous.event,proofB.id)
    f.reopen()
    const pairs=[[a,proofA],[b,proofB]]
    for(const [candidate,proof] of (reverse?pairs.toReversed():pairs)){
      const adopted=f.change('adopt',{...ref(candidate),reason:'独立保留过关的候选',verification:f.verification(proof.id)})
      assert.equal(adopted.status,'adopted')
      assert.equal(adopted.verification.study,proof.id)
      assert.match(adopted.verification.receipt,/^[0-9a-f]{64}$/)
      assert.deepEqual(adopted.verification.transfer,['unseen-example'])
    }
  }
})

test('new project events and new owners stop stale governance across connections',t=>{
  const f=start(t)
  const staged=f.args('propose',{card:sample})
  remember(f.peer,{work:f.first,kind:'note',title:'另一连接较新事件'},'mcp')
  assert.throws(()=>reviseLesson(f.db,staged,owner,runtime),/新记录/)
  const card=f.change('propose',{card:sample})
  const earlier=f.args('archive',{...ref(card),reason:'暂停'})
  f.take(f.first,successor)
  assert.throws(()=>reviseLesson(f.peer,earlier,owner,runtime),/当前负责人/)
  assert.throws(()=>reviseLesson(f.peer,earlier,successor,runtime),/阶段已改变/)
  const next=f.change('archive',{...ref(card),reason:'暂停'},f.first,successor)
  assert.equal(next.status,'archived')
})

test('merge keeps original cards useful until its own check passes, and restores with a new proof obligation',t=>{
  const f=start(t)
  const original=f.adopt(f.change('propose',{card:sample}))
  const candidate=f.change('propose',{card:{...sample,title:'先归并再校时',sources:['项目甲/另一原件.md']}})
  const combine=f.change('merge',{...ref(candidate),merge:[ref(original)],reason:'共同覆盖重复与误期',
    card:{...sample,title:'归并之后按原条目发出日期归类',sources:['项目甲/合并记录.md']}})
  const originalVisible=message=>assert.equal(get(f,{work:f.first,id:original.id}).items[0].status,'adopted',message)
  originalVisible('合并试验未完成')
  const beforeProof=f.args('adopt',{...ref(combine),reason:'准备生效',verification:f.verification('e_'+'1'.repeat(32))})
  assert.throws(()=>reviseLesson(f.peer,beforeProof,owner,runtime),/本卡 trialKey/)
  originalVisible('没有发生部分合并')
  const result=f.adopt(combine)
  assert.equal(result.merged.length,1)
  assert.equal(result.merged[0].status,'merged')
  const history=get(f,{work:f.first,id:original.id,includeHistory:true,limit:2})
  assert.equal(history.items[0].mergedInto,combine.id)
  assert.deepEqual(history.history.map(i=>i.status),['merged','adopted'])
  assert.equal(history.nextOffset,2)
  const mergedView=get(f,{work:f.first,id:combine.id,includeHistory:true})
  assert.equal(mergedView.history[0].verification.assessment,'reported')
  assert.deepEqual(mergedView.items[0].sources,['项目甲/另一原件.md','项目甲/合并记录.md','项目甲/研究/验证.md'].sort())
  const demoted=f.change('demote',{...ref(result),reason:'收到推翻整张合并卡的反例'})
  const restoreHint=demoted.recoveryCandidates[0]
  assert.deepEqual(restoreHint,{...result.merged[0],title:sample.title,fromRevision:original.revision})
  assert.deepEqual(get(f,{work:f.first,id:result.id}).items[0].recoveryCandidates,[restoreHint])
  assert.equal(get(f,{work:f.first,id:original.id}).items[0].status,'merged')
  assert.deepEqual(lessonHints(f.db,{work:f.first,query:sample.title}),[])
  const readopted=f.adopt(demoted)
  assert.equal(readopted.status,'adopted')
  assert.equal(readopted.merged,undefined)
  assert.equal(get(f,{work:f.first,id:original.id}).items[0].revision,restoreHint.revision)
  const later=f.change('demote',{...ref(readopted),reason:'新的独立反例'})
  const restoreAgain=later.recoveryCandidates[0]
  const restored=f.change('restore',{...ref(restoreAgain),reason:'核查差异条件',fromRevision:restoreAgain.fromRevision})
  assert.equal(restored.status,'candidate')
  assert.notEqual(restored.trialKey,original.trialKey)
  assert.equal(get(f,{work:f.sameProject}).items.some(i=>i.id===original.id),false)
  const proof=f.observe(later)
  assert.throws(()=>f.change('adopt',{...ref(later),reason:'原卡已另行恢复',
    verification:f.verification(proof.id)}),/版本已更新/)
})

test('editing a pending merger preserves the exact versions and sources of the cards it will retire',t=>{
  const f=start(t)
  const original=f.adopt(f.change('propose',{card:sample}))
  const startMerge=f.change('propose',{card:{...sample,title:'合并暂存',sources:['项目甲/另一原件.md']}})
  const staged=f.change('merge',{...ref(startMerge),merge:[ref(original)],reason:'合并相同问题的经验',
    card:{...sample,title:'合并校对',sources:['项目甲/合并记录.md']}})
  const revised=f.change('revise',{...ref(staged),reason:'补上发布前后限制',
    card:{...sample,title:'合并校对',appliesWhen:'候选目前只面向有公开版本的资料'}})
  const revisedDetail=get(f,{work:f.first,id:revised.id}).items[0]
  assert.deepEqual(revisedDetail.merge,[ref(original)])
  assert.deepEqual(revisedDetail.sources,['项目甲/另一原件.md','项目甲/合并记录.md','项目甲/研究/验证.md'].sort())
  assert.equal(get(f,{work:f.first,id:original.id}).items[0].status,'adopted')
  const result=f.adopt(revised)
  assert.equal(result.merged[0].id,original.id)
  assert.equal(get(f,{work:f.first,id:original.id}).items[0].status,'merged')
})

test('stale dependencies stay identifiable, propagate transitively and cannot silently become current after recovery',t=>{
  const f=start(t)
  const a=f.adopt(f.change('propose',{card:general}))
  const b=f.adopt(f.change('propose',{card:{...general,title:'复核两条引用',dependencies:[ref(a)]}}))
  const c=f.adopt(f.change('propose',{card:{...general,title:'复核报价是否近期',dependencies:[ref(b)]}}))
  assert.equal(get(f,{work:f.outside,dependencies:[ref(c)]}).dependencies[0].state,'current')
  const demoted=f.change('demote',{...ref(a),reason:'现场例已经失效'})
  const changed=get(f,{work:f.outside,dependencies:[ref(c),ref(a)]}).dependencies
  assert.equal(changed.find(i=>i.id===a.id).state,'changed')
  assert.equal(changed.find(i=>i.id===c.id).state,'needs-review')
  assert.equal(changed.find(i=>i.id===c.id).changed[0].id,a.id)
  assert.deepEqual(lessonHints(f.db,{work:f.outside,query:'复核报价是否近期'}),[])
  assert.throws(()=>f.change('propose',{card:{...general,title:'伪依赖',dependencies:[ref(a)]}}),/依赖已改变/)
  const adopted=f.adopt(demoted)
  assert.equal(adopted.status,'adopted')
  assert.equal(get(f,{work:f.outside,dependencies:[ref(c)]}).dependencies[0].state,'needs-review')
  f.reopen()
  assert.equal(get(f,{work:f.outside,dependencies:[ref(c)]}).dependencies[0].state,'needs-review')
})

test('foreign routes, URL credentials, protected paths and inapplicable actions stay out of the notebook',t=>{
  const f=start(t)
  for(const url of ['http://abc.example/data','https://member:sample@abc.example/data',
    'https://abc.example/data?access_token=not-a-real-value','https://127.0.0.1/data',
    'https://abc.example/data#access%5Ftoken%3Dsample-test-string',
    'https://abc.example/%E5%AF%86%E9%92%A5/data','项目甲/密钥/data.json','项目乙/研究/data.md',
    '项目甲/研究/../data.md','项目甲/研究/AGENTS.md']){
    assert.throws(()=>f.change('propose',{card:{...sample,sources:[url]}}),/原件|私密|路径/)
  }
  assert.throws(()=>f.change('propose',{card:{...general,sources:sample.sources}}),/通用经验/)
  const privateLesson=f.adopt(f.change('propose',{card:sample}))
  assert.throws(()=>f.change('propose',{card:{...general,dependencies:[ref(privateLesson)]}}),/超出作用域/)
  assert.throws(()=>f.change('propose',{card:{...sample,sources:['项目甲/另一证明.md']}}),/相同经验/)
  assert.throws(()=>f.change('archive',{...ref(privateLesson),reason:'另一个工作不能归档'},f.sameProject),/当前工作/)
  assert.throws(()=>f.change('propose',{card:sample,reason:'字段不适用'}),/不适用字段/)
  assert.throws(()=>f.change('archive',{...ref(privateLesson),reason:'字段不适用',fromRevision:1}),/不适用字段/)
  assert.deepEqual(lessonHints(f.db,{work:f.first,query:'authorization: sample-credential'}),[])
})
