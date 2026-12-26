import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {digest} from '../src/glow/store.mjs'

// Synthetic receipts exercise the protocol only; this fixture has no real
// reviewers. No application data, accounts, model calls or timers.
const finding={finding:'是否应说清闭馆日期',source:1,quote:'周一闭馆'}
const item={id:'R1',source:1,quote:'周一闭馆',draftQuote:'每天开馆',decision:'adopt',reason:'遗漏闭馆日'}
const extra={id:'D1',source:1,quote:'东门',draftQuote:'西门',decision:'adopt',finding:'入口写错',reason:'会走错门'}
const checks=[{id:'R1',quote:'周一闭馆',reason:'补全闭馆例外'},{id:'D1',quote:'东门',reason:'已改回入口'}]

async function fixture(t,{clear=false}={}){
  const f=await lessonFixture(t,{temp:process.cwd()})
  const file=(name,text)=>{
    const path='甲工作室/'+name
    writeFileSync(join(f.root,path),text)
    return {path,sha256:digest(text)}
  }
  const input=file('原件.md','周一闭馆。开放日从东门入场。')
  const author=file('封版.md',clear?'开放日由东门入场，周一闭馆。':'每天开馆，从西门入场。')
  const reviewer=file('独审.json',JSON.stringify({checked:'核了开放日和入口',findings:clear?[]:[finding]}))
  const fixed=file('修订稿.md','开放日请从东门入场。周一闭馆。')
  const call=(args,meta=f.user)=>f.call('parallel_review',args,meta)
  const {expected,...base}=f.current()
  const start=(fields={})=>call({...base,action:'start',expected:f.current().expected,question:'到馆须知',sources:[input.path],...fields})
  const step=(r,action,fields={},who)=>call({...base,action,review:r.review,
    ...(action!=='inspect'&&{revision:r.revision}),...fields},who)
  const seal=(r,role,fields={})=>step(r,'seal',{role,lineage:'branch/'+role,cutoff:r.cutoff,
    unseen:true,...(role==='author'?author:reviewer),...fields})
  const inspect=r=>step(r,'inspect')
  const compare=(r,items,fields={})=>step(r,'compare',{draftSha256:author.sha256,summary:'对照日期和入口',items,...fields})
  const verify=(r,fields={})=>step(r,'verify',{...fixed,summary:'按修订稿寻找入口，核对日期',checks,...fields})
  const recent=()=>call({...base,action:'inspect'})
  return {f,start,step,inspect,recent,seal,compare,verify,author,reviewer,fixed,input,file,expected}
}

test('first seal stays opaque, then reconcile omissions and draft-only errors before separate acceptance',async t=>{
  const {f,start,step,inspect,recent,seal,compare,verify,author,reviewer,fixed,expected}=await fixture(t)
  const first=seal(start(),'reviewer')
  assert.equal(first.status,'collecting')
  f.reopen()
  for(const page of [first,inspect(first)]){
    assert.equal(page.seals,undefined)
    for(const value of [reviewer.path,reviewer.sha256,finding.finding,'branch/reviewer'])assert.ok(!JSON.stringify(page).includes(value))
  }
  assert.throws(()=>compare(first,[]),/两份/)
  assert.throws(()=>step(first,'inspect',{},f.other),/负责人/)
  assert.throws(()=>step(first,'inspect',{},{...f.user,agent_id:'worker'}),/主控/)
  assert.throws(()=>seal(first,'reviewer'),/封版/)
  assert.throws(()=>seal(first,'author',{lineage:'branch/REVIEWER'}),/重复/)
  assert.throws(()=>seal(first,'author',{...reviewer}),/重复/)
  assert.throws(()=>seal(first,'author',{unseen:false}),/未看/)
  assert.throws(()=>seal(first,'author',{cutoff:'another'}),/批次/)
  assert.throws(()=>seal(first,'author',{sha256:fixed.sha256}),/摘要/)
  const both=seal(first,'author')
  assert.equal(both.status,'compare')
  assert.deepEqual(both.seals.reviewer.findings,[{id:'R1',...finding}])
  assert.equal(both.seals.author.sha256,author.sha256)
  assert.throws(()=>seal(first,'author'),/更新/)
  assert.throws(()=>compare(both,[]),/遗漏/)
  assert.throws(()=>compare(both,[item,item]),/编号/)
  assert.throws(()=>compare(both,[item],{draftSha256:fixed.sha256}),/封版/)
  assert.throws(()=>compare(both,[{...item,quote:'不存在'}]),/短引/)
  assert.throws(()=>compare(both,[{...item,draftQuote:'不存在'}]),/短引/)
  const open=compare(both,[{...item,decision:'pending'},{...extra,decision:'return'}])
  assert.equal(open.status,'unresolved')
  assert.deepEqual(open.open,['R1','D1'])
  assert.throws(()=>verify(open),/待查/)
  assert.throws(()=>compare(open,[item]),/遗漏/)
  const agreed=compare(open,[item,extra])
  assert.equal(agreed.status,'verify')
  assert.throws(()=>verify(agreed,{...author}),/修订版/)
  assert.throws(()=>verify(agreed,{checks:checks.slice(0,1)}),/逐一/)
  assert.throws(()=>verify(agreed,{checks:[checks[0],checks[0]]}),/编号/)
  assert.throws(()=>verify(agreed,{checks:[checks[0],{...checks[1],quote:'西门'}]}),/短引/)
  const ready=verify(agreed)
  assert.throws(()=>verify(agreed),/更新/)
  assert.equal(inspect(ready).revision,ready.revision)
  assert.equal(ready.status,'awaiting_acceptance')
  assert.equal(ready.verification.sha256,fixed.sha256)
  assert.equal(ready.accepted,undefined)
  assert.equal(f.current().expected,expected)
  f.reopen()
  assert.equal(recent().review,ready.review)
  const old=step(ready,'inspect',{revision:open.revision})
  assert.equal(old.status,'historical')
  assert.equal(old.currentRevision,ready.revision)
  assert.deepEqual(old.open,['R1','D1'])
  assert.equal(step(ready,'inspect',{revision:first.revision}).seals,undefined)
  assert.throws(()=>step(ready,'inspect',{revision:999}),/历史/)
  assert.equal(compare(ready,[item,extra]).verification,undefined)
})

test('normal question adds no review table, clean item can stay unchanged and still gets a separate comparison',async t=>{
  const {f,start,seal,inspect,compare,verify,author,file}=await fixture(t,{clear:true})
  f.call('recall',{work:f.work,query:'开放日',stage:'routine'})
  assert.equal(f.svc.db.prepare("SELECT name FROM sqlite_schema WHERE name='glow_parallel_review'").get(),undefined)
  const single=seal(start(),'author')
  assert.ok(!JSON.stringify(inspect(single)).includes(author.path))
  const both=seal(single,'reviewer')
  assert.equal(both.status,'compare')
  assert.throws(()=>verify(both,{...author,checks:[]}),/对照/)
  assert.throws(()=>compare(both,[],{summary:''}),/空/)
  const checked=verify(compare(both,[]),{...author,checks:[]})
  assert.equal(checked.status,'awaiting_acceptance')
  const keep=compare(checked,[{...extra,decision:'keep',draftQuote:'东门',finding:'是否还需重复入口',reason:'原稿已写东门'}])
  const retain=verify(keep,{...author,checks:[{id:'D1',quote:'东门',reason:'与现行入口一致，保留原文'}]})
  assert.equal(retain.status,'awaiting_acceptance')
  file('封版.md','门口临时调整')
  assert.equal(inspect(retain).status,'stale')
  assert.throws(()=>compare(retain,[]),/摘要/)
})

test('unrelated traffic leaves sealed work valid, a changed dependency or scope requires a fresh cutoff',async t=>{
  const {f,start,seal,compare,inspect,verify}=await fixture(t)
  const primary=f.record('开放日的安排')
  const derivative=f.record('根据开放安排核过日期',f.work,{basedOn:[primary.id]})
  const one=seal(start({basedOn:[derivative.id]}),'author')
  f.call('remember',{work:f.work,kind:'note',title:'随手记',body:'背景闲聊'})
  f.call('remember',{work:f.work,kind:'progress',title:'另一个步骤',body:'附图等待排版'})
  const extraEvidence=f.record('另一处展厅已清扫')
  const both=seal(one,'reviewer')
  assert.equal(both.status,'compare')
  assert.deepEqual(both.recheck,[extraEvidence.id])
  const checked=verify(compare(both,[item,extra]))
  f.record('更新了开放日',f.work,{replaces:primary.id})
  assert.equal(inspect(checked).status,'stale')
  assert.throws(()=>verify(checked),/关键依据/)
  assert.throws(()=>start({basedOn:[primary.id]}),/关键依据/)
  const fresh=start()
  f.call('listen',{work:f.work,expected:f.current().expected,mode:'record',query:'改为只交入口地图',points:[{kind:'change',topic:'交付',quote:'改为只交入口地图'}]})
  assert.equal(inspect(fresh).status,'stale')
  assert.throws(()=>seal(fresh,'author'),/范围/)
})

test('reject mismatched evidence, cross-project paths, stale input and post-verification substitutions',async t=>{
  const {start,file,seal,inspect,verify,compare}=await fixture(t)
  for(const path of ['乙工作室/README.md','甲工作室/../乙工作室/README.md','甲工作室/AGENTS.md']){
    assert.throws(()=>start({sources:[path]}),/本项目/)
  }
  const bad=file('无效引用.json',JSON.stringify({checked:'引文',findings:[{...finding,quote:'周二闭馆'}]}))
  const batch=start()
  assert.throws(()=>seal(batch,'reviewer',bad),/短引/)
  const both=seal(seal(batch,'reviewer'),'author')
  const reviewed=verify(compare(both,[item,extra]))
  file('修订稿.md','另一个版本')
  assert.equal(inspect(reviewed).status,'stale')
  file('原件.md','开放日临时改变')
  assert.throws(()=>compare(reviewed,[item,extra]),/摘要/)
})

test('retry stays in one round, advancing phase or changing controller cannot continue a previous pair',async t=>{
  const {f,start,seal,recent,expected}=await fixture(t)
  const request='visit-round'
  const prior=seal(start({request}),'author')
  const retry=start({request})
  assert.equal(retry.review,prior.review)
  assert.equal(retry.repeated,true)
  assert.equal(recent().revision,prior.revision)
  const quote='这张海报的颜色我也挺喜欢'
  f.call('listen',{work:f.work,mode:'discuss',query:quote,points:[{topic:'闲谈',kind:'interest',quote}]})
  assert.ok(f.current().expected>expected)
  for(const stamp of [expected,f.current().expected]){
    const again=start({request,expected:stamp})
    assert.equal(again.repeated,true)
    assert.equal(again.review,prior.review)
    assert.equal(recent().revision,prior.revision)
  }
  assert.throws(()=>start({request:'another',expected}),/更新/)
  assert.throws(()=>start({request,question:'另一件事'}),/新编号/)
  const {expected:unused,...base}=f.current()
  f.call('returns',{...base,action:'phase',label:'入口临时调整',reason:'新的开放安排'})
  assert.throws(()=>seal(prior,'reviewer'),/阶段/)
  const read=who=>{
    const {expected,...now}=f.current(f.work,who)
    return f.call('parallel_review',{...now,action:'inspect',review:prior.review},who)
  }
  assert.equal(read(f.user).status,'stale')
  f.take(f.work,f.other)
  assert.throws(()=>read(f.user),/负责人/)
  assert.equal(read(f.other).status,'stale')
  assert.equal(read(f.other).seals,undefined)
})

test('keep each sealed citation through disputes, allow supplemental evidence and require the adopted change in the revised excerpt',async t=>{
  const {start,seal,file,input,compare,verify}=await fixture(t)
  const other=file('其他说明.md','茶水间在一层。现场请按东门指示入场。')
  const both=seal(seal(start({sources:[input.path,other.path]}),'author'),'reviewer')
  const substitute={...item,source:2,quote:'茶水间在一层',draftQuote:'西门'}
  assert.throws(()=>compare(both,[substitute]),/原始短引/)
  assert.throws(()=>compare(both,[{...item,quote:'东门'}]),/原始短引/)
  const supplement=[{source:2,quote:'茶水间在一层'}]
  const open=compare(both,[{...item,decision:'pending',supplement}])
  assert.equal(open.comparison.items[0].quote,finding.quote)
  assert.deepEqual(open.comparison.items[0].supplement,supplement)
  assert.throws(()=>compare(open,[substitute]),/原始短引/)
  assert.throws(()=>compare(open,[{...item,supplement:[{source:1,quote:'茶水间在一层'}]}]),/短引/)
  const agreed=compare(open,[{...item,supplement}])
  const wrong=file('仅改入口.md','每天开馆，从东门入场。')
  assert.throws(()=>verify(agreed,{...wrong,checks:[{id:'R1',quote:'每天开馆',reason:'入口已改'}]}),/改动/)
  assert.throws(()=>verify(agreed,{...wrong,checks:[{id:'R1',quote:'从东门入场',reason:'入口已改'}]}),/相邻改动/)
  const note=file('补注.md','除周一外每天开馆，从东门入场。')
  assert.equal(verify(agreed,{...note,checks:[{id:'R1',quote:'除周一外每天开馆',reason:'原文旁补明例外'}]}).status,'awaiting_acceptance')
})

test('new separate goal pauses for scope review without losing either seal or waiving a changed dependency',async t=>{
  const {f,start,seal,compare,inspect,step,verify}=await fixture(t)
  const primary=f.record('开放日与现场告示相符')
  const pair=seal(seal(start({basedOn:[primary.id]}),'reviewer'),'author')
  const points=[{kind:'goal',topic:'另项',quote:'把制服交给工作人员'},
    {kind:'decision',topic:'包装',quote:'制服放在纸袋内',priority:'carry'}]
  const heard=f.call('listen',{work:f.work,mode:'record',query:points.map(p=>p.quote).join('。'),points})
  assert.equal(heard.saved.length,2)
  const pending=inspect(pair)
  assert.equal(pending.status,'recheck')
  assert.deepEqual(pending.pendingScope.map(x=>x.id),heard.saved.map(x=>x.id))
  assert.throws(()=>compare(pair,[item,extra]),/新增范围/)
  const outside=heard.saved.map(({id})=>({id,reason:'仅涉及工作人员制服，未改变访客日期或入口'}))
  const resume=(changes={})=>step(pending,'recheck',{outside,expected:pending.currentExpected,...changes})
  assert.throws(()=>resume({outside:outside.slice(0,1)}),/逐项/)
  assert.throws(()=>resume({outside:[{id:primary.id,reason:'排除'}]}),/不能忽略/)
  assert.throws(()=>resume({expected:pair.expected}),/更新/)
  const restored=resume()
  assert.equal(restored.status,'compare')
  assert.deepEqual(restored.seals,pair.seals)
  assert.equal(restored.cutoff,pair.cutoff)
  assert.deepEqual(inspect(restored).outside,outside)
  const ready=verify(compare(restored,[item,extra]))
  f.record('原安排有误',f.work,{replaces:primary.id})
  assert.equal(inspect(ready).status,'stale')
  assert.throws(()=>step(ready,'recheck',{outside,expected:f.current().expected}),/关键依据/)
})
