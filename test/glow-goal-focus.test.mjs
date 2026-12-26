import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {lessonFixture} from './data/lesson-fixture.mjs'

function say(f,topic,quote,kind='goal',extra={},work=f.work){
  const r=f.call('listen',{work,query:quote,mode:'record',points:[{topic,quote,kind,...extra}]})
  assert.deepEqual(r.declined,[])
  return r.saved[0].id
}
const ids=rows=>rows.map(row=>row.id)

test('a new reader sees independent aims, including the oldest, before unrelated material',async t=>{
  const f=await lessonFixture(t),work=f.work
  const quotes=['找到空位','看清出口','辨别方向','看懂标记','优先照顾初次来访者']
  const goals=quotes.map((quote,i)=>say(f,'目的'+i,quote))
  const hold=say(f,'去向','只在室内核对','hold')
  const scope=say(f,'范围','不改动墙面','decision',{aspect:'scope'})
  say(f,'示例','在墙上画圈','example',{priority:'carry'})
  say(f,'原话待核','可能只看颜色','uncertain')
  say(f,'同项目','看清楼层','goal',{},f.peer)
  say(f,'外部目标','识别另一处','goal',{},f.away)
  f.call('listen',{work,query:'考虑用蓝色',mode:'discuss',points:[{topic:'颜色',kind:'option',quote:'考虑用蓝色',priority:'carry'}]})
  f.call('remember',{work,kind:'goal',title:'旧的摘要',author:'用户',body:'只看颜色'})
  for(let i=0;i<30;i++)say(f,'无关决定'+i,'边角采用编号'+i,'decision')
  f.reopen()
  const before=f.current()
  for(const who of [f.other,{...f.user,agent_id:'reader'},f.user]){
    const page=f.call('brief',{work,budget:900,limit:2,query:'边角'},who)
    const focus=page.goalFocus
    assert.equal(page.goal.id,goals.at(-1))
    assert.equal(focus.latest,page.goal.id)
    assert.deepEqual(ids(focus.goals),goals.toReversed())
    assert.deepEqual(focus.goals.map(row=>row.quote),quotes.toReversed())
    assert.deepEqual(ids(focus.checks).slice(0,2),[scope,hold])
    assert.deepEqual(focus.goals.map(row=>f.call('open_record',{id:row.id},who).body),quotes.toReversed())
    assert.doesNotMatch(JSON.stringify(focus),/原话待核|摘要|颜色|画圈|楼层|另一处/)
    assert.match(focus.note,/不授予权限/)
    assert.ok(JSON.stringify(focus).length<=900)
    for(const id of [...goals,scope,hold])assert.ok(JSON.stringify(page).slice(0,900).includes(id))
    assert.ok(JSON.stringify(page).indexOf('"goalFocus"')<JSON.stringify(page).indexOf('"active"'))
  }
  assert.deepEqual(f.current(),before)
})

test('repeated edits do not replace a different standing aim, discussion stays separate',async t=>{
  const f=await lessonFixture(t),work=f.work
  const manual=f.svc.call('remember',{work,kind:'goal',title:'长期用途',body:'能独自找到指定座位'},'ui')
  const base=say(f,'独立目的','能辨认楼层','goal',{priority:'carry',summary:'只关心出口'})
  const revisions=[say(f,'先后','优先看颜色')]
  for(const quote of ['优先看形状','先看文字','先看方向'])revisions.push(say(f,'先后',quote,'goal',{target:revisions.at(-1)}))
  const r=f.call('listen',{work,mode:'discuss',query:'或许只用颜色',points:[{topic:'先后',quote:'或许只用颜色',kind:'goal'}]})
  assert.equal(r.declined.length,1)
  const child=say(f,'新增用途','能判断还有几步')
  const b=f.call('brief',{work,budget:900,query:'颜色',limit:2},f.other)
  assert.equal(b.goal.id,child)
  assert.deepEqual(ids(b.goalFocus.goals),[child,revisions.at(-1),base,manual.id])
  assert.doesNotMatch(JSON.stringify(b.goalFocus),/颜色|形状|文字|只关心出口/)
  assert.deepEqual(b.goalFocus.goals.map(x=>x.quote),['能判断还有几步','先看方向','能辨认楼层','能独自找到指定座位'])
  assert.equal(b.handoff.owner,'other')
})

test('a correction changes one aim only and disputed goals cannot evict the surviving version',async t=>{
  const f=await lessonFixture(t),work=f.work
  const original=say(f,'可见范围','能看清入口')
  const kept=say(f,'方向','能辨认返回路线')
  const old=f.call('open_record',{id:kept}).recorded
  await delay(8)
  const updated=say(f,'可见范围','能看清出口','goal',{target:original})
  const disputed=Array.from({length:7},(_,i)=>say(f,'暂定区域'+i,'只看区域'+i))
  const held=say(f,'公开范围','不允许公开','reject')
  f.record('区域编号需要重新核对',work,{affects:[...disputed,held]})
  const b=f.brief()
  assert.equal(b.goal.id,updated)
  assert.deepEqual(ids(b.goalFocus.goals),[updated,kept])
  assert.deepEqual(b.goalFocus.checks,[])
  assert.equal(b.boundaries.items[0].id,held)
  const replay=f.call('brief',{work,known:old})
  assert.equal(replay.goalFocus.latest,kept)
  assert.deepEqual(ids(replay.goalFocus.goals),[kept,original])
  assert.equal(replay.goal.inputScope,undefined)
  assert.equal(replay.alignment,undefined)
  assert.equal(replay.handoff,undefined)
  assert.doesNotMatch(JSON.stringify(replay.goalFocus),/出口|暂定|公开|submitted|host/)
})

test('day and phase end restore just the underlying terms, preserving historical lookup',async t=>{
  const f=await lessonFixture(t),work=f.work
  const base=say(f,'地点','能找到一层')
  const current=say(f,'地点','试用时找二层','goal',{target:base,validFor:'phase'})
  const day=say(f,'地点','今天先找三层','goal',{target:current,validFor:'day'})
  const hold=say(f,'试用范围','只读草图','hold',{validFor:'phase'})
  const b=f.brief()
  assert.deepEqual(ids(b.goalFocus.goals),[day])
  assert.deepEqual(ids(b.goalFocus.checks),[hold])
  const until=b.goalFocus.goals[0].until
  assert.ok(until)
  const at=f.call('open_record',{id:hold}).recorded
  const after=f.call('brief',{work,at:until,known:at})
  assert.deepEqual(ids(after.goalFocus.goals),[current])
  assert.equal(after.goalFocus.latest,after.goal.id)
  await delay(8)
  f.call('returns',{work,action:'phase',generation:1,phase:1,label:'复核',reason:'试用结束'})
  assert.deepEqual(ids(f.brief().goalFocus.goals),[base])
  assert.deepEqual(f.brief().goalFocus.checks,[])
  assert.deepEqual(f.call('brief',{work,at,known:at}).goalFocus,b.goalFocus)
})

test('small pages retain every locator without quoting a sentence missing its final condition',async t=>{
  const f=await lessonFixture(t),work=f.work
  const sentence=i=>'第'+i+'处'+'反复核对'.repeat(40)+'仅限室内'
  const goals=Array.from({length:18},(_,i)=>say(f,'目标'+i+'甲'.repeat(40),sentence(i)))
  const checks=Array.from({length:11},(_,i)=>say(f,'边界'+i+'乙'.repeat(40),sentence(i+20),'reject'))
  const seen=[],terms=[]
  let focusOffset=0
  do{
    const b=f.call('brief',{work,budget:900,limit:2,...(focusOffset&&{focusOffset})})
    const page=b.goalFocus
    assert.equal(page.latest,goals.at(-1))
    assert.equal(b.goal.id,page.latest)
    assert.ok(JSON.stringify(page).length<=900)
    for(const row of [...page.goals,...page.checks]){
      const original=f.call('open_record',{id:row.id})
      assert.ok(original.body.endsWith('仅限室内'))
      if(row.quote)assert.equal(row.quote,original.body)
    }
    seen.push(...ids(page.goals))
    terms.push(...ids(page.checks))
    assert.ok(!page.nextFocusOffset||page.nextFocusOffset>focusOffset)
    focusOffset=page.nextFocusOffset
  }while(focusOffset)
  assert.deepEqual(seen,goals.toReversed())
  assert.deepEqual(terms,checks.toReversed())
})
