import test from 'node:test'
import assert from 'node:assert/strict'
import {lessonFixture} from './data/lesson-fixture.mjs'

async function setup(t){
  const f=await lessonFixture(t)
  const {work,record,current,call}=f
  const listen=(topic,kind,quote,extra={})=>call('listen',{work,expected:current().expected,query:quote,
    mode:'record',points:[{topic,kind,quote,...extra}]}).saved[0].id
  const goal=listen('目标','goal','让读者每次能从上次没读完的地方接着读')
  const req=listen('昨日任务','request','这次只把第七页装订好')
  const hold=listen('暂缓','hold','原件保留，等我自己验过再送厂')
  const proof=record('第七页已通过实物校样，装订后可顺利回翻。').id
  const write=(fields={},meta=f.user)=>call('milestone',{...current(),action:'finish',topic:'校样',
    proof,quote:'第七页已通过实物校样',summary:'样张可以翻到第七页',lesson:'翻页前先核装订边。',
    applies:'装订的纸样',exception:'未检查连续阅读和屏幕版',next:'再看第六页的待核项',...fields},meta)
  const resolve=[{id:req,quote:'装订后可顺利回翻'}]
  const read=(over={})=>call('milestone',{work,action:'list',...over})
  const recall=()=>call('recall',{work,query:'接着做吧',budget:1600})
  const checks=()=>f.brief().goalFocus.checks.map(x=>x.id)
  return {...f,write,read,listen,checks,recall,goal,req,hold,proof,resolve}
}
test('only a verified small request folds, including across reopen, without removing the source or boundary',async t=>{
  const f=await setup(t)
  assert(f.checks().includes(f.req))
  const original=f.call('open_record',{id:f.req})
  const expected=f.current().expected
  const r=f.write({resolve:f.resolve})
  assert.equal(r.closed,1)
  assert(f.checks().includes(f.hold))
  assert(!f.checks().includes(f.req))
  assert(!f.brief().active.some(x=>x.id===f.req))
  assert.equal(f.read({view:'requests'}).items[0].request,f.req)
  assert.equal(f.call('open_record',{id:f.req}).body,original.body)
  assert.equal(f.write({resolve:f.resolve,expected}).id,r.id)
  assert.equal(f.current().expected,r.expected)
  f.reopen()
  assert.equal(f.brief().milestones.latest.id,r.id)
  assert.equal(f.recall().resume?.next,'brief')
  const past=f.call('brief',{work:f.work,at:original.recorded,known:original.recorded})
  assert(past.goalFocus.checks.some(x=>x.id===f.req))
  assert(!past.milestones)
  const full=f.call('work_brief',{...f.current(),role:'executor',scope:[f.goal,f.hold]})
  assert.equal(full.status,'ready',JSON.stringify(full.control))
  f.call('milestone',{...f.current(),action:'reopen',id:r.id,reason:'新增装订方式，需重新确认。'})
  assert(f.checks().includes(f.req))
  assert.equal(f.read({view:'requests'}).items.length,0)
  assert.equal(f.brief().milestones.latest.state,'reopened')
  assert(!f.brief().milestones.latest.lesson)
  assert.equal(f.call('work_brief',{...f.current(),role:'executor',scope:[f.goal,f.hold]}).status,'recheck')
})
test('reject foreign, expired, selected for carry, unchecked, stale, claim-only and protected facts',async t=>{
  const f=await setup(t)
  const otherProof=f.record('第七页已通过实物校样',f.away).id
  const pinned=f.listen('持续要求','request','以后继续检查样张，必须带回结果',{priority:'carry'})
  const unchecked=f.call('listen',{work:f.work,expected:f.current().expected,mode:'record',query:'查样张。另一个限制要先核对。',
    points:[{topic:'未核完',quote:'查样张',kind:'request'}]}).saved[0].id
  for(const id of [f.hold,f.goal,pinned,unchecked])assert.throws(()=>f.write({proof:f.record('第七页已通过实物校样').id,
    resolve:[{id,quote:'第七页已通过实物校样'}]}))
  const expected=f.current().expected
  for(const extra of [{proof:otherProof},{proof:f.req},{quote:'不存在的原件'},{expected:0},{phase:84},{generation:3},
    {materials:[{item:'样张',keep:'delete',reason:'任务完结'}]},{resolve:[...f.resolve,...f.resolve]}])
    assert.throws(()=>f.write(extra))
  assert.throws(()=>f.write({},f.other))
  assert.throws(()=>f.write({},{...f.user,agent_id:'sub'}))
  assert.equal(f.current().expected,expected)
  assert(f.checks().includes(f.req))
})
test('sixth day question survives the seventh and can close on day eight, including dissent and later correction',async t=>{
  const f=await setup(t)
  const open=()=>f.read({view:'open'}).items
  const a=f.write({questions:[{question:'运输包装会不会挡住订单码？',trigger:'收到试寄照片'}]})
  const id=a.questions[0]
  assert.equal(open()[0].id,id)
  const b=f.record('彩色试印也通过，运输照片仍未收到。').id
  f.write({topic:'彩色试印',proof:b,quote:'彩色试印也通过',answers:[
    {id,verdict:'unresolved',reason:'暂未收到照片。',quote:'运输照片仍未收到'}]})
  assert.equal(f.brief(f.work,f.other).milestones.oldest.id,id)
  assert.equal(f.read({limit:1}).nextOffset,1)
  const revision=f.current().expected
  const c=f.record('两张发货照片中的订单码均无法扫描。').id
  assert.throws(()=>f.read({expected:revision,limit:1,offset:1}))
  const decision={topic:'发货复核',quote:'订单码均无法扫描',proof:c,
    answers:[{id,verdict:'reject',reason:'纸样合格未涵盖标签，须改位置。',quote:'两张发货照片'}]}
  assert.throws(()=>f.write({...decision,answers:[{...decision.answers[0],quote:'未核实的状态'}]}))
  const s=f.write(decision)
  assert.equal(open().length,0)
  const xx=f.call('milestone',{work:f.work,action:'inspect',id:s.id})
  assert.equal(xx.item.details.answers[0].verdict,'reject')
  f.record('更正，照片里的包装是另一批。',f.work,{replaces:c})
  assert.equal(open()[0].id,id)
  assert.equal(f.brief().milestones.latest.state,'recheck')
  assert(!f.brief().milestones.latest.summary)
})
test('a newer proof restores a completed request, history and distinct topics remain available',async t=>{
  const f=await setup(t)
  const a=f.write({resolve:f.resolve,materials:[{item:'实物样张',keep:'needed',reason:'仍要对照。'}]})
  const proof=f.record('新证据说明第七页漏了装订标记。',f.work,{replaces:f.proof})
  assert(f.checks().includes(f.req))
  assert.throws(()=>f.write({topic:'校样',proof:proof.id,quote:'漏了装订标记'}))
  const b=f.write({previous:a.id,proof:proof.id,quote:'漏了装订标记',summary:'第七页待查',lesson:'要核装订标记。'})
  assert.deepEqual(f.read().items.map(x=>x.id),[b.id])
  assert.equal(f.read({view:'history'}).items.length,2)
  assert(!f.recall().items.some(x=>x.id===a.id))
  assert.equal(f.call('open_record',{id:a.id}).body,'样张可以翻到第七页')
})


test('the same short assent can refer to a new proposal, an executor gets the right trigger, a blind reader gets no stage',async t=>{
  const f=await setup(t)
  const {collectBriefPages}=await import('../src/glow/brief-pages.mjs')
  const a=f.write({next:'复核长边留白'})
  const agree=(id,target)=>f.listen('接续事项','decision','就按前面商量的接着做',{refs:[id],...(target&&{target})})
  const first=agree(a.id)
  const proof=f.record('纸样确认完毕，继续测屏幕。').id
  const b=f.write({topic:'屏幕阅读',proof,quote:'纸样确认完毕',next:'换到小屏检查折行',questions:[{question:'题签有没有显示？',trigger:'竖屏下打开'}]})
  const second=agree(b.id,first)
  assert.notEqual(first,second)
  assert.equal(f.call('open_record',{id:first}).replacedBy,second)
  const get=args=>f.call('work_brief',args)
  const packet=await collectBriefPages(get,{...f.current(),role:'executor',budget:800},{all:true})
  assert.equal(packet.status,'ready',JSON.stringify(packet.control))
  const inference=packet.packet.inference
  assert.equal(inference.find(x=>x.id===second).links[0].proposal,'换到小屏检查折行')
  assert.equal(inference.find(x=>x.milestones).milestones.oldest.trigger,'竖屏下打开')
  assert(!JSON.stringify(packet.packet.purpose).includes('换到小屏'))
  const neutral=await collectBriefPages(get,{...f.current(),role:'challenger'},{
    select:ids=>({neutral:ids.filter(id=>id!==f.req),outside:ids.filter(id=>id===f.req)})})
  assert.equal(neutral.status,'ready',JSON.stringify(neutral.control))
  assert(!JSON.stringify(neutral.packet).includes('换到小屏'))
  assert(!JSON.stringify(neutral.packet).includes('竖屏下打开'))
})
test('multiple independent consumers must release a named item before recovery is even considered',async t=>{
  const f=await setup(t)
  const item='试装副本'
  f.write({materials:[{item,keep:'recoverable',reason:'可由锁定版本重建'}]})
  const view=()=>f.read({view:'materials'}).items
  assert.equal(view()[0].status,'review')
  f.write({topic:'交接试用',materials:[{item,keep:'needed',reason:'旧客户仍需核对'}]})
  assert.equal(view()[0].status,'retain')
  assert.equal(view()[0].uses.length,2)
  assert.throws(()=>f.record('改掉阶段记录',f.work,{replaces:f.brief().milestones.latest.id}))
})


test('inventory covers both sides of an unresolved receipt without issuing an executable packet',async t=>{
  const f=await setup(t)
  const g=f.call('listen',{work:f.work,expected:f.current().expected,mode:'record',query:'再检查一次西门。另一个限制先别忘。',
    points:[{topic:'位置',quote:'再检查一次西门',kind:'request'}]})
  const other=f.listen('外箱','decision','外箱纸单留在店内')
  const base={...f.current(),role:'executor',budget:520}
  const collect=page=>f.call('work_brief',{...base,page})
  let reply=collect({action:'inventory'}),items=[]
  const old=reply.nextPage
  do{
    assert.equal(reply.status,'inventory')
    assert.equal(reply.dispatchable,false)
    assert(!reply.packet&&!reply.receipt)
    items.push(...reply.items)
    if(!reply.nextPage)break
    reply=collect(reply.nextPage)
  }while(true)
  assert.equal(reply.complete,true)
  assert.equal(reply.pending,1)
  assert.equal(items.length,new Set(items.map(x=>x.id)).size)
  assert(items.some(x=>x.id===other))
  assert(items.some(x=>x.id===f.hold))
  assert.deepEqual(items.find(x=>x.id===g.saved[0].id).issues,['coverage'])
  assert.equal(collect(old).status,'blocked')
  assert.equal(collect({action:'start',all:true}).status,'partial')
})
test('repeated assent with a new reference cannot silently preserve the first assignment',async t=>{
  const f=await setup(t)
  const a=f.write({next:'检查边角'})
  f.listen('定案','decision','照这个做',{refs:[a.id]})
  const b=f.write({topic:'寄出',next:'保留试寄回单'})
  const result=f.call('listen',{work:f.work,expected:f.current().expected,mode:'record',query:'照这个做',
    points:[{topic:'定案',kind:'decision',quote:'照这个做',refs:[b.id]}]})
  assert(result.declined[0].note.includes('关联方案'))
  assert.equal(result.kept.length,0)
})
