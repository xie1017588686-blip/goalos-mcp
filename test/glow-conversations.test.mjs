import {test} from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {openService,initHome} from '../src/glow/service.mjs'
import {sessionFromMeta,localCaller} from '../src/glow/session.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {archive} from '../src/glow/archive.mjs'

const uuid=n=>'246299d2-49aa-4d7c-b60e-'+String(n).padStart(12,'0')
const actor=n=>sessionFromMeta({threadId:uuid(n)})
function lab(t){
  const parent=fs.realpathSync(os.tmpdir())
  const root=fs.mkdtempSync(path.join(parent,'glow-voice-'))
  const folder=path.join(root,'工作区'),home=path.join(root,'资料')
  fs.mkdirSync(folder)
  initHome(home,folder)
  const s=openService(home)
  const work=s.call('new_work',{title:'生活周刊',project:'海桐文社'}).id
  t.after(()=>{
    s.close()
    assert.equal(path.dirname(fs.realpathSync(root)),parent)
    assert(path.basename(root).startsWith('glow-voice-'))
    fs.rmSync(root,{force:true,recursive:true})
  })
  const run=(name,o={},who=1)=>s.call(name,{work,...o},'mcp',actor(who))
  const talk=(mode,query,points,more={},who=1)=>run('listen',{mode,query,points,...more},who)
  return {s,root,work,home,folder,talk,run}
}
const firstTurn='这件事你接着做。比如我们可以做个地图。这个颜色我挺喜欢的。首页布局就按第二版。搜索别动。'
const firstTake={assignment:'这件事你接着做',generation:0,expected:0}
const firstPoints=[
  {topic:'地图',kind:'example',frame:'illustration',quote:'比如我们可以做个地图'},
  {topic:'配色',kind:'interest',frame:'preference',quote:'这个颜色我挺喜欢的'},
  {topic:'首页布局',kind:'decision',frame:'direct',priority:'carry',quote:'首页布局就按第二版'},
  {topic:'搜索',kind:'keep',quote:'搜索别动'},
]
test('a newly named tool preserves a separate route back to the user’s goal without copying its contents',t=>{
  const {s,work,talk,run}=lab(t)
  const other=s.call('new_work',{title:'木棉排版器',project:'工程'})
  talk('take',firstTurn,firstPoints,firstTake)
  const q={query:'木棉排版器',budget:920}
  for(const page of [s.call('recall',q,'mcp',actor(1)),s.call('compose',q,'mcp',actor(1)).evidence]){
    assert.equal(page.work.id,other.id)
    assert.equal(page.threadWork,work)
    assert(!JSON.stringify(page).includes('首页布局就按第二版'))
    assert(JSON.stringify(page).length<=q.budget)
  }
  assert.equal(s.call('recall',q,'mcp',actor(2)).threadWork,undefined)
  assert.equal(s.call('recall',{...q,work:other.id},'mcp',actor(1)).threadWork,undefined)
  assert.equal(s.call('recall',{...q,known:new Date().toISOString()},'mcp',actor(1)).threadWork,undefined)
  assert.equal(s.call('recall',{query:'接着做'},'mcp',actor(1)).work.id,work)
  assert.equal(run('brief',{work:other.id}).handoff.owner,'none')
  assert.equal(run('brief').handoff.owner,'self')
})

test('an observation must be tied to this plan; a new premise makes it unsafe to reuse',t=>{
  const {s,run,talk}=lab(t)
  const other=s.call('new_work',{title:'青石排版器'})
  const outside=s.call('remember',{kind:'evidence',work:other.id,title:'独立试验',body:'不应夹带进来'})
  const plan={purpose:'让读者找上一期',result:'版式小样',checks:['真机不借说明找刊号'],next:'用旧读者试用'}
  const initial=talk('take',firstTurn,firstPoints,{...firstTake,plan})
  assert(initial.planId)
  run('remember',{kind:'evidence',title:'无关',body:'邻近记录不作数',audience:'background',refs:[initial.planId]})
  assert.equal(run('brief').checkpoint.status,'planned')
  const sample={kind:'evidence',audience:'background',basedOn:[initial.planId],title:'能否找刊号',body:'实测找错期数',refs:[outside.id]}
  const trial=run('remember',sample)
  assert.equal(run('brief').checkpoint.status,'partial')
  const checked=run('remember',{...sample,replaces:trial.id,body:'加月份后找对',source:'试读记录.md',reason:'预计按编号找',keep:'仅手机',next:'换新读者'})
  const b=run('brief',{},2)
  assert.equal(b.handoff.owner,'other')
  assert.equal(b.checkpoint.status,'observed')
  assert.equal(b.checkpoint.id,checked.id)
  assert.equal(b.checkpoint.expected,'预计按编号找')
  assert.equal(b.checkpoint.nextTest,'换新读者')
  assert.equal(b.next,'换新读者')
  run('remember',{kind:'done',title:'已提交',body:'实际完成了验证',next:'等待对方决定'})
  assert.equal(run('brief').next,'等待对方决定')
  assert.deepEqual(b.checkpoint.related,[{work:other.id,via:outside.id}])
  assert(!JSON.stringify(b).includes('不应夹带进来'))
  assert.equal(b.results.length,0)
  assert(!run('brief',{known:new Date().toISOString()}).checkpoint)
  talk('record','首页布局改第三版。',[{topic:'首页布局',kind:'change',target:initial.saved[2].id,quote:'首页布局改第三版'}],{expected:run('brief').expected})
  const revised=run('brief')
  assert.equal(revised.checkpoint.status,'recheck')
  assert(!revised.checkpoint.nextTest)
  assert(!revised.checkpoint.observed)
})

test('a separate phase, ordinary question and later plan never inherit a prior practice as proof',t=>{
  const {run,talk}=lab(t)
  assert.equal(run('brief').checkpoint,undefined)
  const plan={purpose:'校验灯光',result:'小样',checks:['试拍'],next:'比较两版'}
  const first=talk('take',firstTurn,firstPoints,{...firstTake,plan})
  run('remember',{kind:'evidence',title:'观察',body:'夜景偏暗',audience:'background',basedOn:[first.planId]})
  const b=run('brief')
  assert.equal(b.checkpoint.status,'partial')
  run('returns',{action:'phase',label:'现场复验',generation:b.handoff.generation,phase:b.handoff.phase})
  assert.equal(run('brief').checkpoint,undefined)
  const now=run('brief')
  const q='先拍白天。'
  talk('record',q,[{topic:'白天',kind:'decision',quote:'先拍白天'}],{expected:now.expected,plan})
  assert.equal(run('brief').checkpoint.status,'planned')
})

test('only part of a spoken turn is revised; the previous view stays reproducible',async t=>{
  const {s,talk,run,work,home}=lab(t)
  const one=talk('take',firstTurn,firstPoints,firstTake)
  assert.equal(one.saved.length,4,JSON.stringify(one))
  assert.equal(one.route.state,'taken')
  assert.equal(talk('take',firstTurn,firstPoints,firstTake).duplicate,true)
  const [example,like,old,search]=one.saved
  const initial=run('brief')
  assert.deepEqual(new Set(initial.active.map(r=>r.topic)),new Set(['首页布局','搜索']))
  assert.equal(initial.references.length,2)
  assert(initial.carry.some(p=>p.id===old.id))
  assert(!initial.carry.some(p=>p.id===example.id||p.id===like.id))
  assert.equal(run('open_record',{id:like.id}).interpretation.kind,'interest')
  assert.throws(()=>run('remember',{title:'误采纳',kind:'done',body:'误用',basedOn:[example.id]}),/举例/)
  const dep=run('remember',{title:'已校验小样',kind:'done',body:'已看过新布局',basedOn:[old.id]})
  const dep2=run('remember',{title:'准备下轮出片',kind:'progress',basedOn:[dep.id]})
  const side=run('remember',{title:'搜索结果不变',kind:'note',basedOn:[search.id],refs:[old.id]})
  const before=run('open_record',{id:side.id}).recorded
  const patch={kind:'change',topic:'首页布局',quote:'只把首页布局改成第一版',target:old.id,keep:'搜索照旧'}
  await new Promise(resolve=>setTimeout(resolve,6))
  const two=talk('record','只把首页布局改成第一版，搜索照旧。',[
    patch,{kind:'keep',topic:'搜索',quote:'搜索照旧',target:search.id}
  ],{expected:run('brief').expected})
  assert.equal(two.saved.length,1,JSON.stringify(two))
  assert.equal(two.kept[0].id,search.id)
  assert.equal(two.saved[0].replaces,old.id)
  const now=run('brief'),prior=run('brief',{known:before})
  assert(now.active.some(f=>f.id===two.saved[0].id)&&now.active.some(f=>f.id===search.id))
  assert(!now.active.some(f=>f.id===old.id))
  assert(now.carry.some(f=>f.id===two.saved[0].id))
  assert(!now.carry.some(f=>f.id===old.id))
  assert(prior.active.some(f=>f.id===old.id))
  assert(!prior.active.some(f=>f.id===two.saved[0].id))
  assert.equal(prior.handoff,undefined)
  assert.equal(run('open_record',{id:dep.id}).needsReview,true)
  assert.equal(run('open_record',{id:dep2.id}).needsReview,true)
  assert(!run('open_record',{id:side.id}).needsReview)
  assert(!run('open_record',{id:dep.id,known:before}).needsReview)
  assert(now.reviewAgain.find(r=>r.id===dep.id))
  assert(!now.results.some(r=>r.id===dep.id))
  assert(run('timeline',{active:true}).items.some(r=>r.id===dep.id&&r.needsReview))
  assert.equal(run('trace',{id:old.id}).current,two.saved[0].id)
  const stale=talk('record','首页布局改成大字号。',[{...patch,quote:'首页布局改成大字号',keep:''}],{expected:run('brief').expected})
  assert.equal(stale.saved.length,0)
  assert.equal(stale.declined.length,1)
  const loop=openService(home,{scan:false})
  try{assert.equal(loop.call('brief',{work}).active.find(r=>r.topic==='首页布局').id,two.saved[0].id)}
  finally{loop.close()}
  const snap=await archive(s)
  const book=fs.readFileSync(path.join(snap.directory,'工作记录.txt'),'utf8')
  assert(!book.includes(firstTurn))
  assert(book.includes('第一版')&&book.includes('搜索别动'))
})
test('review, read-only requests, hearsay and an unverified actor cannot hijack a delivery',t=>{
  const {s,work,talk,run}=lab(t)
  const original={assignment:'这事你接着做吧',generation:0,expected:0,request:'start-A'}
  const a=talk('take','行，这事你接着做吧。',[],original)
  assert.equal(a.route.generation,1)
  const started=run('returns',{action:'start',generation:1,phase:1,title:'版式研究',request:'work-1'})
  const see=talk('review','你帮我看看这事做得怎么样，先别动。',[],{},2)
  assert(see.readOnly&&see.route.state==='unchanged')
  // Supply the independent judgments. The service is responsible for applying the chosen mode.
  for(const input of [
    {query:'假设你来接着做呢？',mode:'discuss'},
    {query:'他说你来接着做。',mode:'record',point:{topic:'接手',kind:'uncertain',frame:'reported',quote:'他说你来接着做'}},
    {query:'比如说我换了个会话，说你接着做呢？',mode:'discuss'},
    {query:'你接着做吗？',mode:'discuss'},
    {query:'先不要接手。',mode:'record'},
  ]){
    const checked=talk(input.mode,input.query,input.point?[input.point]:[],{generation:1},2)
    assert.equal(checked.route.state,'unchanged',input.query)
  }
  assert.equal(run('brief',{},1).handoff.owner,'self')
  assert.equal(run('brief',{},2).handoff.owner,'other')
  const transfer={assignment:'这事你来负责',generation:1,expected:run('brief').expected,request:'start-C'}
  const unverified=s.call('listen',{work,query:'这事你来负责。',mode:'take',points:[],
    ...transfer,thread:actor(2).thread},'mcp')
  assert.equal(unverified.route.state,'unrouted')
  assert.equal(run('brief',{},1).handoff.owner,'self')
  const c=talk('take','这事你来负责。',[],transfer,3)
  assert.equal(c.route.generation,2)
  const late=talk('take','行，这事你接着做吧。',[],original,1)
  assert.equal(late.duplicate,true)
  assert.equal(run('brief',{},3).handoff.owner,'self')
  assert.equal(talk('take','你继续做这个。',[],{assignment:'你继续做这个',generation:1,expected:run('brief').expected},1).route.state,'conflict')
  const report=run('returns',{action:'report',ticket:started.ticket,resultId:'learn-1',category:'learning',title:'分栏实测',evidence:'内部试用版'},1)
  assert.equal(report.priority,'review')
  assert.equal(run('brief',{},3).handoff.review[0].id,report.id)
  assert.equal(run('recall',{query:'接着做'},3).handoff.forReview,1)
  assert.throws(()=>run('returns',{action:'take',expectedGeneration:2},1),/listen/)
  assert.throws(()=>run('returns',{action:'resolve',id:report.id,generation:2,phase:1,outcome:'use',reason:'错误接收'},1),/当前|现在/)
  run('returns',{action:'resolve',id:report.id,generation:2,phase:1,outcome:'dismiss',reason:'仅适用旧版'},3)
  assert.equal(run('brief',{},3).handoff.review.length,0)
  assert(!JSON.stringify(run('brief')).includes(actor(3).thread))
})
test('a useful clause survives adjacent unsafe inferences and no sensitive turn is stored',t=>{
  const {s,work,talk,run}=lab(t)
  const query='比如我们可以做个地图。这个颜色我挺喜欢的。首页布局就按第二版。搜索别动。'
  const bad=talk('record',query,[{...firstPoints[0],kind:'decision'},{...firstPoints[1],kind:'decision'},
    {...firstPoints[2],quote:'根本不存在的指令'},firstPoints[3]])
  assert.deepEqual(bad.saved.map(r=>r.topic),['搜索'],JSON.stringify(bad))
  assert.equal(bad.declined.length,3)
  assert.throws(()=>talk('record','别忘了密码是'+('x'.repeat(20)),[]),/私密/)
  const wrong=talk('review','接下来先改排版。',[
    {kind:'request',topic:'排版',quote:'接下来先改排版',validFor:'phase'}
  ])
  assert.equal(wrong.readOnly,true)
  assert.equal(run('timeline').items.length,1)
  const prev=run('brief')
  assert.throws(()=>talk('record',firstTurn,firstPoints,{expected:0}),/新记录/)
  assert.deepEqual(prev,run('brief'))
  const before=run('brief')
  const guessed=talk('record','首页布局改成小字号。搜索改用拼音。',[
    {kind:'change',topic:'首页布局',target:bad.saved[0].id,quote:'首页布局改成小字号'},
    {kind:'change',topic:'搜索',quote:'搜索改用拼音',target:bad.saved[0].id}
  ],{expected:before.expected})
  assert.equal(guessed.declined.length,1)
  assert.equal(guessed.saved.length,1)
  assert.equal(before.active[0].id,guessed.saved[0].replaces)
  assert(!JSON.stringify(s.call('timeline',{work})).includes('根本不存在'))
})
test('model-provided thread identifiers cannot take over the server envelope',t=>{
  const {s,work}=lab(t),api=extension(s).tools
  const ask=(tool,args,meta)=>api.find(t=>t.name===tool).run(null,args,meta)
  const input={work,mode:'take',query:'这事你来负责。',assignment:'这事你来负责',points:[],generation:0,expected:0}
  assert.throws(()=>ask('listen',{...input,thread:actor(1).thread},{threadId:uuid(2)}),/未知参数/)
  const a=ask('listen',input,{threadId:uuid(1)})
  assert.equal(a.route.state,'taken')
  assert.equal(ask('brief',{work},{sessionId:uuid(1)}).handoff.owner,'other')
  assert.equal(ask('brief',{work},{threadId:uuid(1)}).handoff.owner,'self')
  // A host prompt hint used by earlier clients must never grant a read caller ownership.
  assert.equal(ask('brief',{work,thread:actor(1).thread,budget:450},{threadId:uuid(2)}).handoff.owner,'other')
  assert.equal(ask('brief',{work,thread:actor(2).thread,budget:450},{threadId:uuid(1)}).handoff.owner,'self')
  assert.throws(()=>ask('brief',{work,thread:'not-an-id'},{threadId:uuid(2)}),/关联值/)
  assert.equal(ask('brief',{work,thread:actor(1).thread},{}).handoff.owner,'other')
  assert(ask('listen',{...input,generation:1},{threadId:uuid(2),'x-codex-turn-metadata':JSON.stringify({parent_thread_id:uuid(1)})}).readOnly)
  assert(!localCaller({CODEX_THREAD_ID:uuid(1)}).thread)
  assert.equal(localCaller({CODEX_THREAD_ID:uuid(2),CODEX_SESSION_ID:uuid(1)}).child,true)
  assert.equal(localCaller({CODEX_THREAD_ID:uuid(1),CODEX_SESSION_ID:uuid(1)}).thread,actor(1).thread)
})
test('missing mode and incomplete takeover prerequisites do not change the route or save points',t=>{
  const {run}=lab(t)
  const input={query:firstTurn,points:firstPoints}
  const unresolved=run('listen',input)
  assert.equal(unresolved.needsInterpretation,true)
  assert.equal(unresolved.route.state,'unchanged')
  assert.deepEqual(run('brief').active,[])
  assert.equal(run('brief').handoff.owner,'none')
  for(const params of [
    {mode:'take',assignment:firstTake.assignment,generation:0},
    {mode:'take',assignment:firstTake.assignment,expected:0},
    {mode:'take',generation:0,expected:0,assignment:'这是改写过的委托'},
  ]){
    assert.equal(run('listen',{...input,...params}).route.state,'conflict')
    assert.equal(run('brief').handoff.owner,'none')
    assert.deepEqual(run('brief').active,[])
  }
})
test('the assistant’s plan is not a user decision and loses applicability when its premise changes',t=>{
  const {run,talk}=lab(t)
  const plan={purpose:'让读者能找到上一期内容',result:'本期版式小样',avoid:'插画不是必须',checks:['用小屏试读','核对旧目录'],next:'将样张给编辑试读'}
  const first=talk('take',firstTurn,firstPoints,{...firstTake,plan})
  assert(first.planId)
  const previous=run('brief')
  assert.equal(previous.reading.status,'assistant')
  assert.equal(previous.next,plan.next)
  assert.equal(previous.reading.checks.length,2)
  assert(!previous.priorDecisions.some(d=>d.id===first.planId))
  const now=talk('record','首页布局改成小字号。',[{topic:'首页布局',kind:'change',target:first.saved[2].id,quote:'首页布局改成小字号'}],{expected:previous.expected})
  assert.equal(now.saved.length,1,JSON.stringify(now))
  const b=run('brief')
  assert.equal(b.reading.status,'recheck')
  assert(!b.reading.next)
  assert(!b.next)
  assert(!run('brief',{known:new Date().toISOString()}).reading)
})
test('a claimed delivery needs proof, is tied to this stage and cannot come from an old controller',t=>{
  const {talk,run}=lab(t)
  talk('take','你现在接着做。',[],{assignment:'你现在接着做',generation:0,expected:0})
  const payload={kind:'done',title:'读者能找到旧刊',body:'入口已在小屏核验',audience:'result',generation:1,phase:1}
  assert.throws(()=>run('remember',payload),/证据/)
  const r=run('remember',{...payload,proof:'核验稿.md',request:'edition-delivered'})
  assert.equal(run('open_record',{id:r.id}).output.proof,'核验稿.md')
  assert.throws(()=>run('remember',{...payload,proof:'旧稿.md',request:'edition-delivered'}),/范围|原件/)
  talk('take','你接着做吧。',[],{assignment:'你接着做吧',generation:1,expected:run('brief').expected},2)
  assert.throws(()=>run('remember',{...payload,proof:'旧稿.md'}),/当前负责人/)
  assert.throws(()=>run('remember',{...payload,proof:'旧稿.md'},2),/有变/)
  run('returns',{action:'phase',generation:2,phase:1,label:'秋季新版'},2)
  assert.equal(run('brief',{},2).results.length,0)
  assert.equal(run('timeline').items.find(i=>i.id===r.id).output.phase,1)
})
test('a plausible phrase and a real record id are insufficient when their subjects disagree',t=>{
  const {run,talk}=lab(t)
  const first=talk('take',firstTurn,firstPoints,firstTake)
  const known=first.saved[3].id
  // The model named the subject correctly, but its target belongs to a different topic.
  const last=talk('record','首页布局改成小字号。',[
    {kind:'change',topic:'首页布局',quote:'首页布局改成小字号',target:known}
  ],{expected:run('brief').expected})
  assert.equal(last.saved.length,0)
  assert(run('brief').active.find(p=>p.id===known))
  const mismatch=talk('record','首页布局改成蓝色。',[{topic:'首页布局',kind:'change',quote:'首页布局改成蓝色',summary:'首页布局改为黄色',target:first.saved[2].id}],{expected:run('brief').expected})
  const rec=run('open_record',{id:mismatch.saved[0].id})
  assert.equal(rec.body,'首页布局改成蓝色')
  assert(!rec.interpretation.reading)
  const confused=talk('record','我说的是绿色，不是蓝色。',[{topic:'搜索',kind:'correction',frame:'uncertain',quote:'我说的是绿色，不是蓝色',target:known}],{expected:run('brief').expected})
  assert.equal(confused.saved.length,0)
  const before=run('brief')
  const shared=talk('record','首页布局改成第一版，首页布局改成第三版。',[
    {kind:'change',topic:'首页布局',quote:'首页布局改成第一版',target:rec.id},
    {kind:'change',topic:'首页布局',quote:'首页布局改成第三版',target:rec.id}],{expected:before.expected})
  assert.equal(shared.saved.length,0)
  assert.deepEqual(run('brief').active,before.active)
})
test('compound legacy decisions change in part while retaining verbatim siblings and the old as-of view',async t=>{
  const {run,talk}=lab(t)
  const old=run('remember',{kind:'decision',title:'首页布局和搜索设置',body:'首页布局就按第一版，搜索保留。'})
  const before=run('open_record',{id:old.id}).recorded
  await new Promise(r=>setTimeout(r,7))
  const update=talk('record','首页布局改成蓝色。',[{kind:'change',topic:'首页布局',quote:'首页布局改成蓝色',target:old.id}],{expected:run('brief').expected})
  assert.equal(update.saved.length,1,JSON.stringify(update))
  assert.equal(update.saved[0].partialOf,old.id)
  const now=run('brief'),earlier=run('brief',{known:before})
  assert.equal(now.priorDecisions[0].body,'搜索保留')
  assert.equal(now.active[0].quote,'首页布局改成蓝色')
  assert.equal(earlier.active.length,0)
  assert(!('expected' in earlier))
  assert(earlier.priorDecisions[0].body.includes('第一版'))
  assert(!('expected' in run('recall',{at:before})))
  const open=run('open_record',{id:old.id})
  assert.equal(open.body,'首页布局就按第一版，搜索保留。')
  assert.equal(open.partialEdit.changes[0].by,update.saved[0].id)
  assert(!run('open_record',{id:old.id,known:before}).partialEdit)
  const newer=talk('record','首页布局改成第三版。',[{kind:'change',topic:'首页布局',quote:'首页布局改成第三版',target:update.saved[0].id}],{expected:now.expected})
  assert.equal(newer.saved[0].replaces,update.saved[0].id)
  assert.equal(run('brief').priorDecisions[0].body,'搜索保留')
})
test('changing only the overseas scope does not erase the shared default, and a manual statement is protected',t=>{
  const {run,talk,s,work}=lab(t)
  const all=talk('record','搜索改成标题匹配。',[{kind:'change',topic:'搜索',quote:'搜索改成标题匹配'}])
  // The explicit scope exception links back to the shared default without replacing it.
  const patch=talk('record','海外搜索改为全文搜索，国内搜索照旧。',[
    {kind:'decision',topic:'海外搜索',quote:'海外搜索改为全文搜索',refs:[all.saved[0].id]}
  ],{expected:run('brief').expected})
  assert.equal(patch.saved[0].topic,'海外搜索')
  assert.equal(run('brief').active.length,2)
  assert(run('brief').active.find(p=>p.id===all.saved[0].id))
  assert(run('open_record',{id:patch.saved[0].id}).refs.includes(all.saved[0].id))
  const hand=s.call('remember',{work,kind:'decision',title:'排版',body:'排版保持大字号。'},'ui')
  const attempt=talk('record','排版改成小字号。',
    [{kind:'change',topic:'排版',quote:'排版改成小字号',target:hand.id}],{expected:run('brief').expected})
  assert.equal(attempt.declined.length,1)
  assert.equal(run('open_record',{id:hand.id}).state,'current')
  assert(!run('brief').active.some(p=>p.id!==hand.id&&p.topic==='排版'))
  assert.equal(attempt.saved.length,1)
  assert.equal(attempt.saved[0].kind,'uncertain')
  assert(run('brief').references.find(p=>p.id===attempt.saved[0].id))
})
test('an unresolved work reference stays in discussion; a learning does not finish an awaited delivery',t=>{
  const {run,talk,s}=lab(t)
  s.call('new_work',{title:'独立展览首页'})
  talk('take','这事你接着做。',[],{assignment:'这事你接着做',generation:0,expected:0})
  // The named work belongs to another route, so the independent judgment withholds takeover.
  const alt=talk('discuss','独立展览首页，你接着做吧。',[],{generation:1},2)
  assert.equal(alt.route.state,'unchanged')
  assert.equal(run('brief').handoff.owner,'self')
  const ticket=run('returns',{action:'start',phase:1,generation:1,request:'letter',title:'交回报样',awaited:true}).ticket
  run('returns',{action:'report',ticket,resultId:'memo',category:'learning',title:'字体经验',evidence:'试读'})
  assert.equal(run('brief').handoff.pending,1)
  const item=run('returns',{action:'report',ticket,resultId:'issue',category:'delivery',title:'排版样张',evidence:'排版稿'})
  assert.equal(item.priority,'urgent')
  assert.equal(run('brief').handoff.pending,0)
})

test('a late delivery stays in its original stage without finishing the new one',t=>{
  const {run,talk}=lab(t)
  talk('take','这事你接着做。',[],{assignment:'这事你接着做',generation:0,expected:0})
  const old=run('returns',{action:'start',phase:1,generation:1,request:'proof-old',title:'初审样张',awaited:true})
  run('returns',{action:'phase',phase:1,generation:1,label:'付印前复核'})
  run('returns',{action:'start',phase:2,generation:1,request:'proof-current',title:'校对版样张',awaited:true})
  const late=run('returns',{action:'report',ticket:old.ticket,resultId:'late-proof',category:'delivery',
    title:'迟到的初审样张',evidence:'样张一校.md'})
  assert.equal(late.state,'past')
  const current=run('brief').handoff
  assert.equal(current.phase,2)
  assert.equal(current.pending,1)
  assert.equal(current.jobs[0].title,'校对版样张')
  assert(![...current.urgent,...current.review].some(x=>x.id===late.id))
  assert(run('returns',{action:'inspect'}).history.some(x=>x.id===late.id))
})
