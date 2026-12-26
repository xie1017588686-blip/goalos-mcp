import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {front} from '../src/glow/delivery.mjs'
import {methodHead,methodTurn} from '../src/glow/method-head.mjs'

const card={
  title:'借书前先核查馆藏地',principle:'用读者证试借一册馆内的书。',
  appliesWhen:'读者打算去分馆借书。',counterexample:'购买电子版无需到馆。',
  sources:['https://example.org/catalogue'],scope:'general',stages:['choose']
}
const adopt=(f,overrides={})=>f.adopt(f.edit('propose',{card:{...card,...overrides}}))
const stranger=()=>({threadId:randomUUID()})
const unrelated='换一副鞋垫合适吗'
const size=o=>JSON.stringify(o).length
const quiet=r=>assert.ok(!r.lessonHints&&!r.lessonOptions&&!r.lessonLookup)

test('an unbound question can browse general choices without selecting a project or mistaking a stage for a match',async t=>{
  const f=await lessonFixture(t)
  const shared=adopt(f)
  const local=adopt(f,{title:'甲地馆藏内部编号',scope:'project'})
  const other=adopt(f,{title:'入库后再查重',stages:['verify']})
  const args={query:unrelated,stage:'choose'}
  const caller=stranger()
  const first=f.call('recall',args,caller)
  assert.equal(first.ambiguous,true)
  assert.equal(first.stepDelivery.state,'select')
  assert.equal(first.lessonHints,undefined)
  assert.deepEqual(first.lessonOptions.map(r=>r.id),[shared.id])
  assert.doesNotMatch(JSON.stringify(first.lessonOptions),/principle|sources|甲地/)
  assert.equal(f.call('recall',args,caller).lessonOptions,undefined)
  assert.deepEqual(f.call('recall',{...args,stage:'verify'},caller).lessonOptions.map(x=>x.id),[other.id])
  const same=f.call('recall',{...args,work:f.peer},caller)
  assert.ok(same.lessonOptions.some(x=>x.id===local.id))
  const elsewhere=f.call('recall',{...args,work:f.away},caller)
  assert.deepEqual(elsewhere.lessonOptions.map(r=>r.id),[shared.id])
  const split=f.call('recall',{query:'同项目新话题',stage:'choose'})
  assert.ok(split.threadWork)
  assert.ok(!JSON.stringify([split.lessonHints,split.lessonOptions]).includes(local.id))
})

test('matching does not edit the spoken request, route, boundary, receipt or local ownership',async t=>{
  const f=await lessonFixture(t),shared=adopt(f)
  const args={query:unrelated,stage:'choose',work:f.away}
  const before=f.current(f.away)
  for(let i=0;i<10;i++)f.record('现场观察'.repeat(100),f.away)
  const baseline=f.call('compose',args)
  const raw=f.call('compose',{...args,lessonQueries:[card.title]})
  assert.equal(raw.inputDigest,baseline.inputDigest)
  assert.deepEqual(raw.clauses,baseline.clauses)
  assert.deepEqual(raw.evidence.work,baseline.evidence.work)
  assert.deepEqual(raw.stepDelivery,baseline.stepDelivery)
  assert.equal(raw.stepCheck,baseline.stepCheck)
  assert.equal(Object.keys(raw.evidence)[0],'stepCheck')
  assert.ok(size(raw.evidence)<=3500)
  const h=raw.evidence.lessonHints?.[0]??raw.evidence.lessonLookup
  assert.equal(h?.id,shared.id)
  assert.equal(h.revision,shared.revision)
  assert.ok(!h.principle&&!h.sources)
  const detail=f.call('lessons',{work:f.away,id:h.id,revision:h.revision}).items[0]
  assert.equal(detail.counterexample,card.counterexample)
  assert.equal(f.current(f.away).generation,before.generation)
  assert.equal(f.brief(f.away).handoff.owner,'self')
})

test('low budget gives a retry and only emitted directory rows expire',async t=>{
  const f=await lessonFixture(t),shared=adopt(f)
  const args={query:unrelated,stage:'choose',work:f.away}
  const caller=stranger()
  const small=f.call('recall',{...args,budget:900},caller)
  assert.ok(size(small)<=900)
  assert.equal(small.lessonHints,undefined)
  assert.equal(small.lessonOptions,undefined)
  const {next,...lookup}=small.lessonLookup
  assert.equal(next,'lessons')
  assert.ok(f.call(next,lookup,caller).items.some(x=>x.id===shared.id))
  const large=f.call('recall',args,caller)
  assert.equal(large.lessonOptions[0].id,shared.id)
  assert.equal(f.call('recall',args,caller).lessonOptions,undefined)
  const second=adopt(f,{title:'跨区归还要核对网点'})
  const db=f.svc.db,directories=new Map(),ctx={origin:'mcp',thread:'a'.repeat(24)}
  const page={work:{id:f.away},ambiguous:false,items:[{kind:'hold',body:'留'.repeat(1600)}]}
  const run=limit=>methodHead(db,page,{args,input:args.query,ctx,limit,directories})
  quiet(run(size(page)+5))
  assert.equal(directories.size,0)
  const one=run(size(page)+145)
  assert.equal(one.lessonOptions.length,1)
  assert.deepEqual(one.items,page.items)
  const rest=run(5000)
  assert.deepEqual(new Set([...one.lessonOptions,...rest.lessonOptions].map(x=>x.id)),new Set([shared.id,second.id]))
  assert.equal(rest.lessonOptions.length,1)
})

test('quiet paths stay quiet and child reads cannot acknowledge a parent decision',async t=>{
  const f=await lessonFixture(t),shared=adopt(f)
  const args={query:card.title,stage:'choose',work:f.away}
  const now=new Date().toISOString()
  for(const change of [{stage:'routine'},{at:now},{known:now},{query:'请别记录口令'},{lessonQueries:['请别记录口令']}]){
    quiet(f.call('recall',{...args,...change},stranger()))
  }
  quiet(f.svc.call('recall',args,'hook'))
  const unstaged=f.call('recall',{work:f.away,query:card.title})
  assert.equal(unstaged.lessonOptions,undefined)
  assert.equal(unstaged.lessonHints[0].id,shared.id)
  quiet(f.call('recall',{query:unrelated}))
  const child=f.call('recall',args,{...f.user,agent_id:'helper'})
  assert.equal(child.lessonHints[0].id,shared.id)
  assert.ok(!child.stepDelivery&&!child.roundDue&&!child.crossLearning)
})

test('short child reads are independent and do not browse inferred project methods',async t=>{
  const f=await lessonFixture(t)
  adopt(f)
  const name='库房机位附近的馆藏'
  adopt(f,{title:name,scope:'project'})
  const args={query:unrelated,stage:'choose',budget:900}
  const directories=new Map()
  const page={work:{id:f.work},items:[]}
  const head=(child,fields={})=>methodHead(f.svc.db,page,{args:{...args,...fields},input:args.query,
    ctx:{origin:'mcp',child,thread:'d'.repeat(24)},limit:900,directories})
  for(const agent_id of ['first','second']){
    const r=f.call('recall',args,{...f.user,agent_id})
    assert.equal(r.lessonIndex?.includes(card.title),true)
    assert.ok(!JSON.stringify(r.lessonIndex).includes(name))
    assert.ok(size(r)<=900&&!r.stepDelivery&&!r.roundDue&&!r.crossLearning)
  }
  assert.deepEqual(head(true).lessonIndex,[card.title])
  assert.ok(head(true,{work:f.work}).lessonIndex.includes(name))
  assert.equal(directories.size,0)
  assert.ok(head(false,{work:f.work}).lessonIndex.includes(name))
})

test('a text hit can shorten an older observation but cannot replace a rejection or the first result',async t=>{
  const f=await lessonFixture(t),shared=adopt(f)
  const first={id:'e_first',kind:'evidence',applicability:'observation',body:'头'.repeat(250)}
  const hold={id:'e_stop',kind:'reject',body:'暂停'.repeat(260)}
  const last={id:'e_tail',kind:'evidence',applicability:'observation',body:'稿'.repeat(420)}
  const page={work:{id:f.away},ambiguous:false,items:[first,hold,last]}
  const args={query:card.title,stage:'choose'}
  const opts={args,input:args.query,ctx:{origin:'mcp'},directories:new Map(),limit:size(page)+15}
  const result=methodHead(f.svc.db,page,opts)
  assert.equal(result.lessonHints[0].id,shared.id)
  assert.deepEqual(result.items,[first,hold,{id:last.id,kind:'evidence',pointer:true}])
  assert.ok(size(result)<=opts.limit)
  assert.ok(result.partial)
  assert.deepEqual(page.items,[first,hold,last])
  const guarded={...page,items:[first,hold,{...last,needsReview:true}]}
  assert.deepEqual(methodHead(f.svc.db,guarded,opts),guarded)
})

test('owner follow-ups keep a brief pointer before a current correction is dropped',()=>{
  const page={work:{id:'w'},expected:3,ambiguous:false,judgment:{status:'recheck'},
    crossLearning:{items:[{id:'a',title:'学'.repeat(280)}]},
    roundDue:{round:2,state:'due',trigger:'查'.repeat(240)},
    items:[{kind:'reject',body:'暂缓改动'.repeat(120)}]}
  const notice={stepCheck:'回原件核实纠正',stepDelivery:{state:'pending'}}
  const out=front(page,notice,900)
  assert.ok(size(out)<=900)
  assert.deepEqual(out.items,page.items)
  assert.deepEqual(out.judgment,page.judgment)
  assert.equal(out.stepCheck,notice.stepCheck)
  assert.equal(out.roundDue.next,'brief')
  assert.equal(out.crossLearning.next,'brief')
  assert.deepEqual(front(page,undefined,2000).crossLearning,page.crossLearning)
})

test('a new subject gets a small list to choose from even after a tiny first read or a change of project',async t=>{
  const f=await lessonFixture(t)
  const common=adopt(f)
  const other=adopt(f,{title:'馆内书刊按期归还',stages:['verify']})
  const local=adopt(f,{title:'仅限分馆内部的准备办法',scope:'project'})
  const alt=adopt(f,{title:'不同分馆借书前比较实际距离'})
  const turn={threadId:randomUUID(),'x-codex-turn-metadata':{turn_id:randomUUID()}}
  const query='核查馆藏地、分馆借书前、归还书刊'
  const response=f.call('recall',{query,work:f.work,stage:'choose',budget:900},turn)
  assert.ok(JSON.stringify(response).length<=900)
  const item=f.call('new_work',{project:'甲工作室',title:'馆藏地分馆借书前确认'},turn)
  assert.equal(item.parent,null)
  assert.equal(item.methodIndex.stage,'choose')
  assert.deepEqual(new Set(item.methodIndex.items.map(x=>x.id)),new Set([common.id,alt.id]))
  for(const ref of item.methodIndex.items){
    assert.ok(ref.when)
    const {id,revision}=ref
    assert.equal(f.call('lessons',{work:item.id,id,revision},turn).items[0].counterexample,card.counterexample)
  }
  assert.ok(!JSON.stringify(item.methodIndex).includes(other.id)&&!JSON.stringify(item.methodIndex).includes(local.id))
  assert.doesNotMatch(JSON.stringify(item.methodIndex),/principle|counterexample|来源数据|https:/)
  assert.equal(f.call('new_work',{title:'再建工作'},turn).methodIndex,undefined)
  assert.equal(f.brief(item.id,turn).handoff.owner,'none')
  const plainMeta={threadId:randomUUID()}
  f.call('recall',{stage:'choose',query,budget:900},plainMeta)
  assert.equal(f.call('new_work',{title:'不含回合号'},plainMeta).methodIndex.stage,'choose')
})
test('anonymous, stale, time-travel, sensitive, child and mismatched turns do not forward an index',async t=>{
  const f=await lessonFixture(t)
  adopt(f)
  let time=0
  const flow=methodTurn(()=>time)
  const ctx={origin:'mcp',thread:'c'.repeat(24),turn:'a'}
  const entry={present:1,title:'那本书',id:f.away}
  const q='怎么规划一次借还'
  const check=(who,extra={},input=q,other=who)=>{
    flow.observe(who,{stage:'choose',...extra},input)
    assert.equal(flow.fresh(f.svc.db,entry,other).methodIndex,undefined)
  }
  check(ctx,{at:new Date().toISOString()})
  check(ctx,{offset:2});check(ctx,{stage:'routine'})
  check(ctx,{},'密码不要记')
  check({...ctx,child:true});check({origin:'mcp'})
  check(ctx,{},q,{...ctx,turn:'b'})
  flow.observe(ctx,{stage:'choose'},q)
  time+=180001
  assert.equal(flow.fresh(f.svc.db,entry,ctx).methodIndex,undefined)
  const bare={...ctx,turn:undefined}
  flow.observe(bare,{stage:'choose'},q)
  time+=45001
  assert.equal(flow.fresh(f.svc.db,entry,bare).methodIndex,undefined)
})
test('two different text hits remain intelligible under a short budget',async t=>{
  const f=await lessonFixture(t)
  const one=adopt(f),two=adopt(f,{title:'借书前先核查到达的时间'})
  const ctx={origin:'mcp',thread:'d'.repeat(24)}
  const response=methodHead(f.svc.db,{items:[],work:{id:f.away},ambiguous:false},
    {args:{stage:'choose'},input:'借书前先核查馆藏地，借书前先核查到达的时间',ctx,limit:900,directories:new Map()})
  assert.ok([one.id,two.id].includes(response.lessonLookup.id))
  assert.ok(response.lessonIndex.length>=2)
  assert.ok(size(response)<=900)
})

test('a first small create request has titles and a usable lookup before a new work exists',async t=>{
  const f=await lessonFixture(t)
  const make=(title,stages=['create'],scope='general')=>adopt(f,{
    title,stages,scope,principle:'分别核对各个接收方的试用结果。',
    appliesWhen:'建立可复用的交付样本。',counterexample:'只有一张未测试的预览。'
  })
  const wrong='演出结束后核对实际入场人数与后台票数'
  const ok=['配音前比较不同话筒的底噪','排版前预留装订边距','制作展签前确认展品编号']
  const query='我现在准备做一个小样，先看看有什么值得考虑。'
  make(wrong,['verify'])
  const first=make(ok[0])
  const one=f.call('recall',{query,stage:'create',budget:900,lessonQueries:[wrong,ok[0]]},stranger())
  assert.equal(one.ambiguous,true)
  assert.deepEqual(one.lessonIndex,[ok[0]])
  assert.equal(one.lessonLookup.id,first.id)
  assert.match(one.lessonUse,/条件.*反例/)
  assert.ok(size(one)<=900)
  make(ok[1]);make(ok[2])
  const local='排版文件内部命名'
  make(local,['create'],'project')
  for(const budget of [900,1100]){
    const args={query,stage:'create',budget,lessonQueries:[wrong,local,ok[0]]}
    const caller=stranger()
    const raw=f.call('compose',args,caller)
    const page=raw.evidence
    assert.equal(page.ambiguous,true)
    assert.equal(page.stepDelivery.state,'select')
    assert.equal(page.lessonIndex[0],ok[0])
    assert.deepEqual(new Set(page.lessonIndex),new Set(ok))
    assert.ok(!JSON.stringify(raw.clauses).includes(ok[0]))
    assert.ok(size(page)<=budget)
    const {next,id,revision}=page.lessonLookup
    assert.equal(f.call(next,{id,revision},caller).items[0].title,ok[0])
    for(const title of page.lessonIndex.slice(1)){
      const list=f.call('lessons',{query:title,compact:true},caller)
      assert.equal(list.items[0].title,title)
    }
    assert.doesNotMatch(JSON.stringify(page.lessonIndex),/接收方|交付样本|预览|https:/)
  }
})

test('only retained small directory titles expire, without hiding the full directory or shrinking live evidence',async t=>{
  const f=await lessonFixture(t)
  const titles=['初稿保留独立音轨','实体预览核对切边','登车前设置提示','配色先查对比度']
  for(const title of titles)adopt(f,{title,stages:['create']})
  const args={stage:'create',query:unrelated}
  const caller=stranger()
  const a=f.call('recall',{...args,budget:900},caller)
  assert.equal(a.lessonIndex.length,3)
  assert.equal(a.lessonLookup.compact,true)
  assert.equal(a.lessonLookup.stage,'create')
  assert.ok(!a.lessonLookup.id)
  const b=f.call('recall',{...args,budget:1100},caller)
  assert.equal(b.lessonIndex.length,1)
  assert.deepEqual(new Set([...a.lessonIndex,...b.lessonIndex]),new Set(titles))
  assert.equal(f.call('recall',{...args,budget:900},caller).lessonIndex,undefined)
  assert.equal(f.call('recall',{...args,budget:4000},caller).lessonOptions.length,4)
  const directories=new Map()
  const opts={args,input:args.query,ctx:{origin:'mcp',thread:'e'.repeat(24)},directories,limit:900}
  const head={work:{id:f.away},ambiguous:false,stepCheck:'核对现行限制',items:[
    {kind:'reject',body:'先别改'}, {kind:'evidence',id:'e_2',applicability:'observation',body:''}
  ]}
  head.items[1].body='实'.repeat(895-size(head))
  assert.deepEqual(methodHead(f.svc.db,head,opts),head)
  assert.equal(directories.size,0)
  const matched=methodHead(f.svc.db,head,{...opts,input:titles[0]})
  assert.deepEqual(matched,head)
  assert.equal(directories.size,0)
  head.items[1].body=head.items[1].body.slice(75)
  const retry=methodHead(f.svc.db,head,opts)
  assert.deepEqual(retry.items,head.items)
  assert.equal(retry.stepCheck,head.stepCheck)
  assert.ok(retry.lessonIndex.length>0&&size(retry)<=900)
  assert.equal(directories.size,retry.lessonIndex.length)
})

test('an ordinary spoken cue alone opens the one compatible title with no work or search rewrite',async t=>{
  const f=await lessonFixture(t)
  const args={query:'镜头一转就听不清对白',stage:'create',budget:900}
  const audio={title:'先试听镜头切换处的音量',cues:[args.query],stages:['create'],
    principle:'逐个试听转场两端的人声。',appliesWhen:'不同机位分别收声。',counterexample:'无对白的空镜。'}
  const chosen=adopt(f,audio)
  adopt(f,{...audio,title:'导出后复查音量',stages:['verify']})
  const caller=stranger()
  const page=f.call('recall',args,caller)
  assert.deepEqual(page.lessonIndex,[audio.title])
  assert.equal(page.lessonLookup.id,chosen.id)
  assert.equal(page.lessonLookup.revision,chosen.revision)
  assert.ok(size(page)<=args.budget)
  for(const change of [{stage:'routine'},{stage:'learn'},{at:new Date().toISOString()},{query:'不要记录密码'}]){
    const silent=f.call('recall',{...args,...change},caller)
    assert.ok(!silent.lessonIndex&&!silent.lessonUse&&!silent.lessonLookup)
  }
  assert.equal(f.call('recall',{...args,query:unrelated},{}).lessonIndex,undefined)
})
