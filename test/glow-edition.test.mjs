import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {openService,initHome} from '../src/glow/service.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {tx} from '../src/glow/store.mjs'

function lab(t){
  const base=fs.realpathSync(os.tmpdir())
  const dir=fs.mkdtempSync(path.join(base,'glow-edition-'))
  const folder=path.join(dir,'notes'),home=path.join(dir,'state')
  fs.mkdirSync(folder)
  initHome(home,folder)
  const s=openService(home)
  const who=sessionFromMeta({threadId:'1dc661b5-ae97-45f8-afbe-000000000003'})
  t.after(()=>{
    s.close()
    assert.equal(path.dirname(fs.realpathSync(dir)),base)
    assert(path.basename(dir).startsWith('glow-edition-'))
    fs.rmSync(dir,{recursive:true,force:true})
  })
  const work=s.call('new_work',{title:'文集'}).id
  const run=(op,args={})=>s.call(op,{work,...args},'mcp',who)
  const desk=()=>s.call('summary').desk
  const display=(audience,props)=>run('remember',{generation:1,phase:1,audience,kind:'done',title:'文集交稿',body:'已对照原件检查',source:'校阅记录',...props})
  const seed=()=>run('listen',{mode:'take',assignment:'这件事你接着做',generation:0,expected:0,
    query:'这件事你接着做。比如做张地图。首页布局就按第二版。搜索别动。',points:[
      {kind:'example',frame:'illustration',topic:'地图',quote:'比如做张地图'},
      {kind:'decision',priority:'carry',topic:'首页布局',quote:'首页布局就按第二版'},
      {kind:'keep',topic:'搜索',quote:'搜索别动',summary:'搜索改成新版'}]})
  return {run,work,desk,display,seed,s}
}
test('a blank library has no invented output; a thousand background updates cannot bury a real result',t=>{
  const {display,seed,desk,s,work,run}=lab(t)
  assert.deepEqual(desk().picked,[])
  const [idea,layout,search]=seed().saved
  const one=display('result',{refs:[layout.id,idea.id],basedOn:[layout.id]})
  tx(s.db,()=>{for(let i=0;i<1000;i++)display('background',{kind:'progress',title:'后台处理'+i})})
  const page=desk()
  assert.equal(page.picked.length,1)
  assert.equal(page.picked[0].id,one.id)
  assert.equal(page.picked[0].quote.text,'首页布局就按第二版')
  assert.equal(page.lenses[work].find(r=>r.id===search.id).reading,undefined)
  assert.equal(run('brief').results[0].id,one.id)
  assert.equal(page.decisions,0)
  assert(!JSON.stringify(page).includes('后台处理'))
})
test('genuine decisions go first, their blockers stay visible and a resolved choice goes away',t=>{
  const {seed,display,desk,run}=lab(t)
  seed()
  assert.throws(()=>display('choice',{title:'真的需要选择吗'}),/影响/)
  const one=display('choice',{kind:'review',title:'两种交付范围',reason:'新增范围延长制作',next:'先发短版或等全版'})
  const issue=display('obstacle',{kind:'review',title:'原件暂缺',reason:'不能交付',next:'先查本地副本'})
  const done=display('result',{})
  assert.deepEqual(desk().picked.map(r=>r.id),[one.id,done.id])
  assert.deepEqual(desk().obstacles.map(r=>r.id),[issue.id])
  run('remember',{kind:'note',title:'已有明确答复',replaces:one.id})
  assert.equal(desk().decisions,0)
  run('returns',{action:'phase',generation:1,phase:1,label:'印刷',reason:'内容已定'})
  assert.equal(desk().picked.some(r=>r.id===done.id),false)
  assert.equal(desk().obstacles.length,0)
})
test('correcting one field updates the shared reading without retiring an independent result',t=>{
  const {seed,display,desk,s,work,run}=lab(t)
  const [idea,layout,search]=seed().saved
  const replaced=display('result',{refs:[layout.id],basedOn:[layout.id]})
  const still=display('result',{refs:[layout.id,search.id],basedOn:[search.id]})
  const expected=run('brief').expected
  const input={id:layout.id,text:'首页布局改为第一版',kind:'change',expected}
  assert.throws(()=>run('correct_point',input),/本机窗口/)
  const newer=s.call('correct_point',input,'ui')
  assert.throws(()=>s.call('correct_point',input,'ui'),/新版本/)
  const page=desk()
  assert.equal(page.picked.some(r=>r.id===replaced.id),false)
  assert.equal(page.picked.find(r=>r.id===still.id).quote.id,search.id)
  assert.equal(page.pivots[0].before.id,layout.id)
  assert.equal(page.lenses[work].find(r=>r.topic==='首页布局').id,newer.id)
  assert.equal(run('open_record',{id:replaced.id}).needsReview,true)
  assert.equal(run('brief').active.find(r=>r.topic==='搜索').id,search.id)
  assert.equal(run('brief').references[0].id,idea.id)
})
test('recognition and prohibition are different even when both contain 别',t=>{
  const {run}=lab(t)
  const phrase='你也得知道我改的是哪一部分'
  const summary='识别具体改动，其余约定照旧'
  const accepted=run('listen',{mode:'record',query:phrase,points:[{topic:'局部改动',quote:phrase,summary,kind:'goal'}]})
  assert.equal(accepted.saved.length,1,JSON.stringify(accepted))
  assert.equal(run('brief').active[0].reading,summary)
  const other='我希望能看出哪里变了'
  run('listen',{mode:'record',query:other,points:[{topic:'比较',quote:other,kind:'goal',summary:'别再显示改动'}]})
  assert.equal(run('brief').active.find(r=>r.topic==='比较').reading,undefined)
})
test('old subject matches precede the newest hundred turns, independent of reference volume',t=>{
  const {run,seed,s}=lab(t)
  const [idea,layout]=seed().saved
  tx(s.db,()=>{
    for(let i=0;i<265;i++){
      const topic='临时设想'+i
      const quote='比如我们可以做'+topic
      const subject='章节'+i
      run('listen',{mode:'record',query:quote+'。'+subject+'就按第二版。',points:[
        {kind:'example',frame:'illustration',topic,quote},{topic:subject,quote:subject+'就按第二版',kind:'decision'}]})
    }
  })
  const b=run('brief',{limit:3,query:'我记得首页布局和地图是怎么定的来着'})
  assert(b.partial)
  assert.equal(b.active[0].id,layout.id)
  assert.equal(b.references[0].id,idea.id)
})

test('a pause after the subject and an explicit dictation correction remain scoped',t=>{
  const {run}=lab(t)
  const first=run('listen',{mode:'record',query:'首页标题就按第二版。',points:[{topic:'首页标题',kind:'decision',quote:'首页标题就按第二版'}]})
  const target=first.saved[0].id
  const update={topic:'首页标题',kind:'change',target,quote:'你把首页的标题啊，换成蓝色吧'}
  const blocked=run('listen',{mode:'record',query:'如果你把首页的标题啊，换成蓝色吧。',
    points:[{...update,frame:'uncertain'}],expected:run('brief').expected})
  assert.equal(blocked.saved.length,0)
  assert.equal(blocked.declined.length,1)
  const pause=run('listen',{mode:'record',query:'你把首页的标题啊，换成蓝色吧，搜索照旧。',
    points:[update],expected:run('brief').expected})
  assert.equal(pause.saved[0]?.replaces,target,JSON.stringify(pause))
  const quote='刚才我说的是蓝紫色，不是蓝色'
  const correction=run('listen',{mode:'record',query:quote+'。',points:[{topic:'首页标题',kind:'correction',quote,target:pause.saved[0].id}],expected:run('brief').expected})
  assert.equal(correction.saved[0]?.replaces,pause.saved[0].id,JSON.stringify(correction))
})

test('a scoped speech restriction survives handoff and expires at local midnight without changing the design',t=>{
  const {run,work,s,desk}=lab(t)
  const sentence='排版就按第二版'
  const start=run('listen',{mode:'take',assignment:'这个你接着做',generation:0,expected:0,
    query:'这个你接着做。'+sentence+'。咱先不排版。',points:[
      {kind:'decision',topic:'排版',quote:sentence},
      {kind:'hold',topic:'排版',quote:'咱先不排版',validFor:'phase'}
    ]})
  assert.equal(start.route.state,'taken')
  const design=start.saved.find(x=>x.lane==='position'),stop=start.saved.find(x=>x.lane==='pause')
  assert.ok(design&&stop,JSON.stringify(start))
  const current=run('brief')
  assert.equal(current.active.find(r=>r.id===stop.id).validity.phase,1)
  const response=run('listen',{mode:'record',query:'今天先不用排版。',generation:1,expected:current.expected,
    points:[{topic:'排版',kind:'hold',quote:'今天先不用排版',validFor:'day',target:stop.id}]})
  assert.equal(response.saved[0]?.replaces,stop.id,JSON.stringify(response))
  const recent=run('brief')
  assert.equal(recent.active.find(r=>r.topic==='排版'&&r.kind==='decision').id,design.id)
  const hold=recent.active.find(r=>r.kind==='hold')
  const until=hold.validity.until
  assert(until.endsWith('T16:00:00.000Z'))
  assert.equal(hold.topic,'排版')
  const proof=run('remember',{title:'当前只梳理',kind:'progress',body:'等排版',basedOn:[hold.id]})
  const someone=sessionFromMeta({threadId:'1dc661b5-ae97-45f8-afbe-000000000004'})
  s.call('listen',{work,mode:'take',query:'你接着弄吧。',assignment:'你接着弄吧',
    generation:1,expected:run('brief').expected,points:[]},'mcp',someone)
  assert.equal(run('brief').handoff.owner,'other')
  assert.equal(s.call('brief',{work},'mcp',someone).active.find(x=>x.id===hold.id).kind,'hold')
  assert(desk().lenses[work].some(x=>x.id===hold.id))
  const next=run('brief',{at:until})
  assert(!next.active.some(r=>r.kind==='hold'))
  assert(next.active.some(r=>r.id===design.id))
  assert(next.reviewAgain.some(r=>r.id===proof.id))
  assert(!run('timeline',{active:true,at:until}).items.some(r=>r.id===hold.id))
  assert(!run('recall',{query:'排版',at:until}).items.some(r=>r.id===hold.id))
  assert.equal(run('open_record',{id:hold.id,at:until}).state,'expired')
  assert.equal(run('open_record',{id:hold.id}).state,'current')
})
test('stage pause can be lifted only against its own evidence; a new stage does not grant permission',async t=>{
  const {run}=lab(t)
  const start=run('listen',{mode:'take',query:'你接着弄。现在先不出稿，咱们只聊。',
    assignment:'你接着弄',generation:0,expected:0,points:[
      {topic:'出稿',kind:'hold',quote:'现在先不出稿',validFor:'phase'}
    ]})
  const pause=start.saved.find(r=>r.lane==='pause')
  assert.ok(pause,JSON.stringify(start))
  const runAgain=(topic,quote,id)=>run('listen',{mode:'record',query:quote,
    points:[{topic,kind:'request',quote,target:id,resume:true}],expected:run('brief').expected})
  const bad=runAgain('出图','现在可以出图了',pause.id)
  assert.equal(bad.saved.length,0)
  assert.equal(run('brief').active[0].id,pause.id)
  const ok=runAgain('出稿','现在可以出稿了',pause.id)
  assert.equal(ok.saved[0]?.replaces,pause.id,JSON.stringify(ok))
  assert.equal(ok.saved[0].kind,'request')
  const later=run('listen',{mode:'record',query:'咱们先不出图了。',
    points:[{topic:'出图',kind:'hold',quote:'咱们先不出图了',validFor:'phase'}]})
  const held=later.saved[0]
  const previous=run('open_record',{id:held.id}).recorded
  await new Promise(resolve=>setTimeout(resolve,5))
  run('returns',{action:'phase',phase:1,generation:1,label:'印前核对'})
  assert(!run('brief').active.some(r=>r.id===held.id))
  assert(run('brief',{known:previous}).active.some(r=>r.id===held.id))
  assert.throws(()=>run('remember',{kind:'progress',title:'依旧先不出图',basedOn:[held.id]}),/过时/)
  assert.equal(run('open_record',{id:held.id}).state,'expired')
})
test('an explicitly standing restriction persists when the current request expires',t=>{
  const {run}=lab(t)
  const q='这份你接着做。长期保留校样，不对外发未定稿。请先核对页码。'
  const saved=run('listen',{mode:'take',query:q,assignment:'这份你接着做',generation:0,expected:0,points:[
    {topic:'对外发未定稿',kind:'hold',quote:'不对外发未定稿',validFor:'standing',priority:'carry'},
    {topic:'核对页码',kind:'request',quote:'请先核对页码',priority:'normal'},
  ]})
  const standing=saved.saved.find(r=>r.topic==='对外发未定稿')
  const request=saved.saved.find(r=>r.topic==='核对页码')
  assert.ok(standing&&request,JSON.stringify(saved))
  assert.equal(run('brief').active.find(r=>r.id===request.id).validity.phase,1)
  run('returns',{action:'phase',phase:1,generation:1,label:'合订'})
  assert.equal(run('open_record',{id:standing.id}).state,'current')
  assert.equal(run('open_record',{id:request.id}).state,'expired')
  assert(run('brief').carry.some(p=>p.id===standing.id))
})
test('non-direct frames cannot be promoted to a binding pause',t=>{
  const {run}=lab(t)
  const cases=[
    {query:'比如今天先不出稿。',quote:'比如今天先不出稿',topic:'出稿',frame:'illustration'},
    {query:'今天不出稿吗？',quote:'今天不出稿吗',topic:'出稿',frame:'uncertain'},
    {query:'如果今天先不出稿，会怎样？',quote:'如果今天先不出稿',topic:'出稿',frame:'uncertain'},
    {query:'他强调过：今天先不出稿。',quote:'他强调过：今天先不出稿',topic:'出稿',frame:'reported'},
    {query:'咱先不出稿子。刚才那句撤回。',quote:'咱先不出稿子',topic:'出稿',frame:'uncertain'},
    {query:'你举个例子，今天不需要出图。',quote:'你举个例子，今天不需要出图',topic:'出图',frame:'illustration'},
  ]
  // Frames are the supplied interpretation. The service rejects the incompatible hold kind.
  for(const {query,...point} of cases){
    const r=run('listen',{mode:'record',query,points:[{...point,kind:'hold',validFor:'day'}]})
    assert.equal(r.saved.length,0,query+JSON.stringify(r))
    assert.equal(r.declined.length,1,query+JSON.stringify(r))
  }
  assert(!run('brief').active.length)
})

test('a preview is read-only, and the explicitly chosen limits end with the phase',t=>{
  const {run}=lab(t)
  const query='那个文集你接着弄。今天咱们先别出图。请你核对原件。'
  const preview=run('compose',{query})
  assert.equal(preview.evidence.work.id,run('brief').work.id)
  assert.equal(run('brief').handoff.owner,'none')
  // Compose provides evidence for the model. The test supplies the separate decision and scope.
  const reply=run('listen',{mode:'take',assignment:'那个文集你接着弄',generation:0,expected:0,query,points:[
    {topic:'出图',quote:'今天咱们先别出图',kind:'hold',validFor:'day'},
    {topic:'核对原件',quote:'请你核对原件',kind:'request'},
  ]})
  assert.equal(reply.route.state,'taken')
  const b=run('brief')
  assert.equal(b.active.find(r=>r.topic==='出图').lane,'pause')
  assert.equal(b.active.find(r=>r.topic==='核对原件').validity.phase,1)
  run('returns',{action:'phase',phase:1,generation:1,label:'装订'})
  assert.deepEqual(run('brief').active,[])
})

test('an unresolved book name leaves both routes untouched until the work is selected',t=>{
  const {s,run}=lab(t)
  const work=s.call('new_work',{title:'《初雪纪事》冬季特刊'}).id
  const query='那个初雪纪事你接着弄。'
  const preview=run('compose',{work,query})
  assert.equal(preview.evidence.work.id,work)
  const step=run('listen',{mode:'take',assignment:'那个初雪纪事你接着弄',generation:0,expected:0,
    query,work,points:[]})
  assert.equal(step.route.state,'taken')
  const second=s.call('new_work',{title:'《初雪纪事》第二辑'}).id
  // The second work makes the short name ambiguous. The independent decision withholds takeover.
  const blocked=run('listen',{query,work:second,points:[],request:'alias-dupe'})
  assert.equal(blocked.needsInterpretation,true)
  assert.equal(blocked.route.state,'unchanged')
  assert.equal(run('brief',{work}).handoff.generation,1)
  assert.equal(run('brief',{work:second}).handoff.generation,0)
  const ok=run('listen',{mode:'take',query:'《初雪纪事》第二辑你接着弄。',work:second,points:[],
    assignment:'《初雪纪事》第二辑你接着弄',generation:0,expected:0})
  assert.equal(ok.route.state,'taken')
})

test('a combined request does not repeat a one-day pause as tomorrow’s instruction',t=>{
  const {run}=lab(t)
  const query='今天先不排版，咱们先把思路对一下。'
  // The model detaches the two literal clauses and applies the stated day to both.
  const one=run('listen',{mode:'record',query,points:[
    {kind:'hold',topic:'排版',quote:'今天先不排版',validFor:'day'},
    {kind:'request',topic:'内容沟通',quote:'咱们先把思路对一下',validFor:'day'},
  ]})
  assert.equal(one.saved.length,2,JSON.stringify(one))
  const now=run('brief').active
  const at=now.find(x=>x.kind==='hold').validity.until
  assert.deepEqual(now.map(x=>x.validity.until),[at,at])
  assert.deepEqual(run('brief',{at}).active,[])
})
