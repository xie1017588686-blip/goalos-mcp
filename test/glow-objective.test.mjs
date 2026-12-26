import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {observeTurn} from '../src/glow/turn-source.mjs'

const raw=f=>f.call('remember',{work:f.work,kind:'goal',title:'旧的处理意见',body:'按时把所有页面传出去。',next:'立刻上传。'})
const aim='读者在打印件能看清需要改的两行。'
const record=(f,quote=aim,opts={},who=f.user)=>f.call('listen',{work:f.work,query:quote,mode:'record',
  points:[{kind:'goal',quote,topic:'阅读目的',...opts}]},who)
const proposal=(f,id)=>f.call('weigh_step',{...f.current(),request:randomUUID(),action:'propose',stage:'verify',aim:'读者能对照两页',
  candidate:'看纸上排版',alternative:'在屏幕高对比度模式预览',assumption:'字体可读',probe:'印一张',switchWhen:'字太小就先调版面',basedOn:[id]})

test('unattributed goal never replaces a spoken goal, supplies an action, or justifies a verdict',async t=>{
 const f=await lessonFixture(t),work=f.work
 const old=raw(f)
 assert.equal(f.brief().goal,undefined)
 assert.equal(f.brief().alignment.source,'prior-only')
 assert.equal(f.brief().next,undefined)
 assert.throws(()=>proposal(f,old.id),/旧目标/)
 const good=record(f)
 for(let i=0;i<12;i++)raw(f)
 f.reopen()
 const b=f.call('brief',{work,budget:900})
 assert.equal(b.goal.id,good.saved[0].id)
 assert.equal(b.goal.body,aim)
 assert.equal(b.goal.inputScope,'submitted')
 assert.equal(b.next,undefined)
 assert.equal(b.priorGoals.length,2)
 assert(!JSON.stringify(b.priorGoals).includes('传出去'))
 assert.equal(f.call('open_record',{id:old.id}).body,'按时把所有页面传出去。')
 const r=f.call('recall',{work,query:'阅读目的',stage:'choose',budget:1800})
 assert.ok(!JSON.stringify(r).includes('立刻上传。'))
 assert.equal(r.items.find(x=>x.kind==='goal'&&!x.pointer)?.body,aim)
 assert.ok(proposal(f,good.saved[0].id).id)
})
test('host matched coverage remains attached to that goal, not to the next submitted message',async t=>{
 const f=await lessonFixture(t)
 const config=join(f.home,'glow.json')
 writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config)),capture:'selected'}))
 f.reopen()
 const meta={...f.user,'x-codex-turn-metadata':{thread_id:f.user.threadId,turn_id:randomUUID()}}
 const {thread,turn}=sessionFromMeta(meta)
 assert.equal(observeTurn(f.home,{thread,turn,text:aim}),true)
 const good=record(f,aim,{},meta)
 assert.equal(good.coverage.scope,'host')
 f.call('listen',{mode:'record',work:f.work,query:'只在纸上看。还有另一句。',points:[{topic:'限制',quote:'只在纸上看',kind:'decision'}]})
 const b=f.brief()
 assert.equal(b.alignment.latest,'submitted')
 assert.ok(b.alignment.unread>=1)
 assert.equal(b.goal.inputScope,'host')
 assert.equal(b.alignment.input,'host')
 const history=f.call('brief',{work:f.work,known:new Date().toISOString()})
 assert.equal(history.alignment,undefined)
 assert.equal(history.goal.inputScope,undefined)
 const newer='只检查屏幕上这份。'
 const updated=record(f,newer,{target:good.saved[0].id})
 assert.equal(updated.declined.length,0)
 const now=f.brief()
 assert.equal(now.goal.body,newer)
 assert.equal(now.goal.inputScope,'submitted')
})
test('project-only reference stays distinct from work and never hides a current limitation',async t=>{
 const f=await lessonFixture(t),work=f.work
 writeFileSync(join(f.root,'甲工作室','README.md'),'# 项目\n<!-- glow-purpose:v1 -->\n读者自己复查结果。\n<!-- /glow-purpose -->\n')
 raw(f)
 const quote='本次只讨论，不发布'
 f.call('listen',{work,mode:'record',query:quote,points:[{kind:'hold',topic:'范围',priority:'carry',quote}]})
 const b=f.brief()
 assert.equal(b.alignment.source,'project-only')
 assert.equal(b.alignment.project,'unreviewed')
 assert.equal(b.goal,undefined)
 assert.equal(b.carry[0].quote,quote)
 const r=f.call('read_step',{work,stage:'invest'})
 assert.match(r.stepCheck,/projectPurpose/)
 assert.ok(!JSON.stringify(r).includes(b.projectPurpose.quote))
 assert.equal(r.input,'submitted')
})
test('a restricted brief cannot reveal or deny a private purpose review, even when its source changes',async t=>{
 const f=await lessonFixture(t),work=f.work
 const source=join(f.root,'甲工作室','README.md')
 const write=line=>writeFileSync(source,'# 项目\n<!-- glow-purpose:v1 -->\n'+line+'\n<!-- /glow-purpose -->\n')
 write('分清当前正在使用的版本。')
 const evidence=f.record(),viewer={...f.user,agent_id:'child'}
 const observers=[f.other,viewer]
 const ui=()=>f.svc.call('brief',{work},'ui')
 const restricted=who=>{
   const b=f.brief(work,who)
   assert.equal(b.alignment.project,'not-visible')
   assert.match(b.alignment.projectNote,/不能据此判断/)
   assert.equal(b.judgment,undefined)
   assert.equal(b.review,undefined)
   assert.equal(JSON.stringify(b.alignment).includes('被隐藏的假设'),false)
   return b.alignment
 }
 const prior=observers.map(restricted)
 assert.equal(f.brief().alignment.project,'unreviewed')
 assert.equal(ui().alignment.project,'unreviewed')
 const revision=f.brief().projectPurpose.revision
 f.call('weigh_step',{...f.current(),action:'propose',stage:'verify',request:randomUUID(),basedOn:[evidence.id],
  aim:'让人一眼看到版本',candidate:'查接手方的界面',alternative:'查文件清单',assumption:'被隐藏的假设',
  probe:'打开当前版本核对',switchWhen:'仍显示旧版则查快捷方式',purposeReview:{revision,scope:'serves',
   miss:'可能已有旧连接',test:'开一个新连接取版本'}})
 assert.equal(f.brief().alignment.project,'serves')
 assert.equal(ui().alignment.project,'serves')
 assert.deepEqual(observers.map(restricted),prior)
 write('用当前的原件判断。')
 assert.equal(ui().judgment.status,'recheck')
 assert.equal(ui().judgment.reason,'project-purpose-changed')
 assert.equal(f.brief().alignment.project,'unreviewed')
 assert.deepEqual(observers.map(restricted),prior)
 assert.equal(f.call('brief',{work,at:new Date().toISOString()},viewer).alignment,undefined)
})
test('a restricted brief does not invent a project review when no purpose is available',async t=>{
 const f=await lessonFixture(t)
 record(f)
 for (const who of [f.other,{...f.user,agent_id:'child'}]){
   const b=f.brief(f.work,who)
   assert.equal(b.projectPurpose,undefined)
   assert.equal(b.alignment.project,undefined)
   assert.equal(b.alignment.projectNote,undefined)
   assert.equal(b.alignment.input,'submitted')
 }
})
test('a person typing in the workbench still controls the goal; a client-supplied byline cannot mimic that',async t=>{
 const f=await lessonFixture(t),work=f.work
 const manual=f.svc.call('remember',{work,kind:'goal',title:'这次要给谁看',body:aim,next:'核第二张纸。'},'ui')
 f.call('remember',{work,kind:'goal',author:'用户',title:'替代的说法',body:'直接发布。',next:'上传。'})
 const b=f.brief()
 assert.equal(b.goal.id,manual.id)
 assert.equal(b.alignment.input,'workspace')
 assert.equal(b.next,'核第二张纸。')
 const j=proposal(f,manual.id)
 assert.equal(f.svc.call('brief',{work},'ui').judgment.id,j.id)
 assert.equal(f.brief(work,f.other).judgment,undefined)
})
