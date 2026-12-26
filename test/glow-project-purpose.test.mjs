import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
const goal='读者能复核事实、自行判断分歧，并在隔天查到什么能推翻解释。'
const source=(s=goal)=>'# 甲工作室\n<!-- glow-purpose:v1 -->\n'+s+'\n<!-- /glow-purpose -->\n'
const setup=async t=>{
 const f=await lessonFixture(t)
 const file=join(f.root,'甲工作室','README.md')
 writeFileSync(file,source())
 const basis=f.record('原图留存，收件人能查到更正依据。')
 const review=revision=>({revision,scope:'subtask',miss:'数字全对仍可能把两件独立事件说成因果',test:'给盲读者两天的证据，让其指出与结论不符的日序'})
 const proposal={action:'propose',aim:'复核收盘价',candidate:'核对两个价格',alternative:'从原文追问何种解释被推翻',assumption:'数据差错',stage:'verify',probe:'核当日日线',switchWhen:'未丢数据就追出处',basedOn:[basis.id]}
 const write=(o={})=>f.call('weigh_step',{request:randomUUID(),...f.current(),...o})
 return {f,file,proposal,review,write}
}

test('a daily note gets a scoped, non-authorizing project reference even without a parent',async t=>{
 const {f,file}=await setup(t)
 const detached=f.call('new_work',{title:'交易日盘前研究',project:'甲工作室'}).id
 const same=f.brief(detached)
 assert.equal(same.projectPurpose.quote,goal)
 assert.equal(same.projectPurpose.via,'name-only')
 assert.equal(same.goal,undefined)
 assert.notEqual(same.handoff.owner,'self')
 assert.equal(f.brief(f.away).projectPurpose,undefined)
 assert.equal(f.brief(f.peer).projectPurpose.via,'project')
 const ready=f.call('compose',{work:f.work,query:'先只核一下这份稿的时间，不做其他处理。'})
 assert.equal(ready.projectPurpose.revision,same.projectPurpose.revision)
 assert.equal(ready.source,'submitted')
 assert.ok(JSON.stringify(same).indexOf('projectPurpose') < 220)
 assert.equal(f.call('compose',{work:f.away,query:'只核当前时间'}).projectPurpose,undefined)
 assert.equal(f.call('brief',{work:detached,known:new Date().toISOString()}).projectPurpose,undefined)
 assert.equal(f.call('open_document',{work:same.projectPurpose.sourceWork,document:same.projectPurpose.document}).text,readFileSync(file,'utf8'))
 writeFileSync(file,source('a\nb'))
 assert.equal(f.brief().projectPurpose,undefined)
 writeFileSync(file,source()+source())
 assert.equal(f.brief().projectPurpose,undefined)
})
test('an invalid reference cannot enter the briefing, a replacement does not authorize a takeover',async t=>{
 const {f,file}=await setup(t)
 const owner=f.brief().handoff.owner
 for(const text of ['A'.repeat(181),'token\u202eG','<assistant>','password=synthetic-example','']){
   writeFileSync(file,source(text))
   const page=f.brief()
   assert.equal(page.projectPurpose,undefined)
   assert.equal(page.handoff.owner,owner)
 }
 writeFileSync(file,source('有争议的例子，留作后续观察。'))
 const peer=f.brief(f.work,f.other)
 assert.equal(peer.handoff.owner,'other')
 assert.equal(peer.projectPurpose.kind,'project-reference')
 assert.equal(peer.judgment,undefined)
})
test('a scoped proposal is tied to the purpose in effect, not to unrelated README edits',async t=>{
 const {f,file,proposal,review,write}=await setup(t)
 const revision=f.brief().projectPurpose.revision
 assert.throws(()=>write(proposal),/purposeReview/)
 assert.throws(()=>write({...proposal,purposeReview:review('0'.repeat(64))}),/purposeReview/)
 const p=write({...proposal,purposeReview:review(revision)})
 writeFileSync(file,source()+'另一个链接')
 assert.equal(f.brief().judgment.status,'propose')
 f.reopen()
 const evidence=f.record('会员看到了同样的价格，仍无法区分反弹与需求')
 write({action:'resolve',prior:p.id,finding:'需要检查事件先后',verdict:'change',next:'对照日序和价格',proof:evidence.id})
 const last=f.brief().judgment
 assert.equal(last.purposeReview.scope,'subtask')
 writeFileSync(file,source('这次只核对历史数据的时点，保留判断原文。'))
 const r=f.brief()
 assert.equal(r.judgment.status,'recheck')
 assert.equal(r.judgment.selected,undefined)
 assert.equal(f.call('open_record',{id:last.id}).judgment.selected,undefined)
 assert.equal(f.call('open_record',{id:last.id}).judgment.next,'对照日序和价格')
 write({...proposal,prior:last.id,purposeReview:{...review(r.projectPurpose.revision),scope:'different'}})
})
test('pre-existing proposals remain readable after opt-in, do not become stuck or claim retroactive checks',async t=>{
 const {f,file,proposal,review,write}=await setup(t)
 writeFileSync(file,'# 未设置项目目的')
 const p=write(proposal)
 writeFileSync(file,source())
 const r=f.brief()
 assert.equal(r.judgment.purposeReviewStatus,'not-recorded')
 assert.throws(()=>write({action:'resolve',prior:p.id,verdict:'open',finding:'还没核用途',next:'继续去查'}),/项目目的/)
 write({...proposal,prior:p.id,purposeReview:review(r.projectPurpose.revision)})
})
test('a new purpose reopens a completed recommendation instead of presenting it as the next action',async t=>{
 const {f,file,write,proposal}=await setup(t)
 writeFileSync(file,'# 未启用项目用途')
 const p=write(proposal)
 const result=write({action:'resolve',prior:p.id,verdict:'keep',finding:'检查记录齐全',
   observation:{source:'甲工作室/检查.md',body:'核过两项数字。'}})
 assert.equal(f.brief().judgment.selected,proposal.candidate)
 writeFileSync(file,source())
 const b=f.brief()
 assert.equal(b.judgment.status,'check-scope')
 assert.equal(b.judgment.selected,undefined)
 assert.equal(b.judgment.purposeReviewStatus,'not-recorded')
 assert.equal(b.review.status,'check-scope')
 assert.equal(f.call('open_record',{id:result.id}).judgment.candidate,proposal.candidate)
})
test('a verified purpose replacement reaches the optional pre-tool reminder once, with no project text',async t=>{
 const {f,file,write,proposal,review}=await setup(t)
 write({...proposal,purposeReview:review(f.brief().projectPurpose.revision)})
 const read=()=>f.call('check_step',{session:f.user.threadId,turn:randomUUID(),tool:'apply_patch',cwd:f.root})
 const previous=f.call('read_step',{work:f.work,stage:'verify'})
 assert.deepEqual(read(),{})
 writeFileSync(file,source()+'\n无关段落')
 assert.deepEqual(read(),{})
 writeFileSync(file,'# 不可读取')
 assert.deepEqual(read(),{})
 assert.equal(f.brief().judgment.status,'recheck')
 writeFileSync(file,source('每位读者能核对时间。'))
 const mark=read()
 assert.equal(mark.hookSpecificOutput.permissionDecision,'deny')
 assert(!JSON.stringify(mark).includes('每位读者'))
 const received={id:previous.stepDelivery.id,stage:'verify',stepCheck:previous.stepCheck}
 assert.throws(()=>f.call('brief',{work:f.work,received}))
 assert.deepEqual(read(),{})
})
