import test from 'node:test'
import assert from 'node:assert/strict'
import {lessonFixture} from './data/lesson-fixture.mjs'

const method={
  title:'开课前先从报名者这端走一遍',
  principle:'先看报名截止时间。后台显示成功，就可以确认报名者收到了回执。',
  appliesWhen:'报名系统已经完成上线前的功能测试，需要判断学员能否自己入场。',
  counterexample:'只有一张界面草图时不能确认交付。',
  sources:['https://example.org/guide'],scope:'general',
  cues:['二维码登不上','参加者收不到票'],stages:['verify','deliver'],
  reviewWhen:'更换通知方式后重做收件人测试。'
}
const ref=({id,revision})=>({id,revision})
const example=(evidence,edits={})=>({
  field:'principle',quote:'后台显示成功，就可以确认报名者收到了回执',
  verdict:'disputes',context:'场地甲的普通学员',observation:'内部码已经生成，学员未收到邮件。',
  alternative:'从学员邮箱打开回执。',evidence,...edits
})
const read=(f,row,more={},who=f.user)=>f.call('lessons',{work:f.work,...ref(row),...more},who)
const write=(f,row,annotation)=>f.edit('annotate',{...ref(row),annotation})
const proposal=(f,edits={})=>f.edit('propose',{card:{...method,...edits}})

test('isolated MCP journey: a finding follows the exact passage, not a whole rule or private proof',async t=>{
  const f=await lessonFixture(t)
  const original=f.adopt(proposal(f))
  const dependent=f.adopt(proposal(f,{title:'复查关联的上游流程',dependencies:[ref(original)]}))
  const proof=f.record('现场核对。').id
  const first=write(f,original,example(proof))
  write(f,original,example(proof,{quote:'先看报名截止时间',verdict:'supports',observation:'晚到会被拒。'}))
  f.reopen()
  const self=read(f,original).items[0]
  assert.equal(self.revision,original.revision)
  assert.equal(self.principle,method.principle)
  assert.equal(self.status,'adopted')
  assert.equal(self.annotations.items[0].event,first.event)
  assert.equal(self.annotations.items[0].evidence,proof)
  assert.equal(self.annotations.counts.supports,1)
  assert.equal(self.partReview.counts.disputes,1)
  const stranger=f.call('lessons',{work:f.away,...ref(original)},f.other).items[0]
  assert.deepEqual(stranger.annotations.items[0],{
    field:'principle',quote:example(proof).quote,verdict:'disputes',state:'current'})
  assert.doesNotMatch(JSON.stringify(stranger),/场地甲|邮箱打开|e_[a-f0-9]{32}|w_[a-f0-9]{32}/)
  assert.equal(f.call('lessons',{work:f.away,dependencies:[ref(original)]},f.other).dependencies[0].state,'needs-review')
  assert.equal(read(f,dependent).items[0].needsReview,true)
  for(const name of ['recall','compose']){
    const raw=f.call(name,{work:f.peer,stage:'verify',query:'参加者收不到票',budget:5500},f.other)
    const result=raw.evidence??raw
    const item=result.lessonHints?.find(r=>r.id===original.id)
    assert.ok(item?.partReview)
    assert.doesNotMatch(JSON.stringify(item),/邮箱|学员|e_[a-f0-9]{32}/)
    assert.ok(!result.lessonOptions?.some(r=>r.id===dependent.id))
  }
  assert.throws(()=>read(f,original,{includeHistory:true},f.other),/负责人/)
  const next=f.record('新入口实测现场真实收到').id
  write(f,original,example(next,{verdict:'supports',observation:'从新入口的收件人端核过',supersedes:first.event}))
  assert.ok(!read(f,original).items[0].partReview)
  assert.ok(!read(f,dependent).items[0].needsReview)
  const trail=read(f,original,{includeHistory:true}).noteHistory.items
  assert.equal(trail.length,3)
  assert.equal(trail.at(-1).state,'superseded')
  f.call('remember',{work:f.work,kind:'withdraw',title:'换了测试账号',replaces:next,body:'这不是正式收件现场。'})
  assert.equal(read(f,original).items[0].partReview.counts.needsReview,1)
  assert.equal(read(f,dependent).items[0].needsReview,true)
})

test('proposals retain unresolved evidence through state changes but never copy it to a rewrite',async t=>{
  const f=await lessonFixture(t)
  const start=proposal(f)
  const uncertain=write(f,start,{field:'counterexample',quote:'只有一张界面草图',verdict:'untested',
    context:'线框稿',observation:'还没测过这一种'})
  const trial=f.trial(start)
  assert.throws(()=>f.adopt(start,trial),/分项查证/)
  const proof=f.record().id
  const scoped=write(f,start,{field:'counterexample',quote:'只有一张界面草图',verdict:'caution',
    context:'线框稿',observation:'只确认排版',supersedes:uncertain.event,evidence:proof})
  const adopted=f.adopt(start,trial)
  assert.throws(()=>read(f,start),/版本已变化/)
  const page=read(f,adopted,{includeHistory:true})
  assert.equal(page.items[0].annotations.items[0].event,scoped.event)
  assert.equal(page.items[0].partReview.counts.caution,1)
  const next=f.edit('demote',{...ref(adopted),reason:'重读方法'})
  const revised=f.edit('revise',{...ref(next),reason:'重写反例适用范围',card:{...method,counterexample:'锁定终端未启用时先确认权限。'}})
  const changed=read(f,revised,{includeHistory:true})
  assert.equal(changed.items[0].annotations,undefined)
  assert.ok(changed.noteHistory.items.some(x=>x.event===scoped.event&&x.state==='historical'))
})

test('a borrower can annotate a shared lesson without changing its author, audience or another project',async t=>{
  const f=await lessonFixture(t)
  const shared=f.adopt(proposal(f))
  const project=f.adopt(proposal(f,{scope:'project'}))
  const proof=f.record('场地甲已核查。').id
  const outside=f.record('场地乙首次试用。',f.away).id
  const authored=write(f,shared,example(proof,{verdict:'supports',observation:'场地甲有自动确认。'}))
  const local={...ref(shared),annotation:example(outside,{context:'场地乙需要纸质回执',observation:'客户没能收到纸质确认。'})}
  const writeLocal=(fields=local)=>f.edit('annotate',fields,f.away)
  const seq=f.brief().expected
  const foreign=writeLocal()
  assert.equal(foreign.layer,'local')
  assert.equal(f.brief().expected,seq)
  const req={...ref(shared),work:f.away,includeNoteHistory:true}
  const result=f.call('lessons',req)
  const card=result.items[0]
  assert.equal(card.partReview.counts.disputes,1)
  assert.equal(card.partReview.counts.supports,1)
  assert.equal(card.annotations.items[0].verdict,'supports')
  assert.equal(card.localAnnotations.items[0].event,foreign.event)
  assert.equal(card.localAnnotations.items[0].observation,local.annotation.observation)
  assert.doesNotMatch(JSON.stringify(result),/场地甲|自动确认/)
  assert.deepEqual(result.noteHistory.items.map(x=>x.event),[foreign.event])
  assert.equal(read(f,shared).items[0].partReview,undefined)
  assert.doesNotMatch(JSON.stringify(read(f,shared,{includeHistory:true})),/场地乙|纸质/)
  assert.equal(f.call('lessons',{work:f.peer,...ref(shared)}).items[0].localAnnotations,undefined)
  assert.doesNotMatch(JSON.stringify(f.call('lessons',{work:f.away,...ref(shared)},f.other)),/场地乙|纸质/)
  assert.throws(()=>f.call('lessons',req,f.other),/负责人/)
  assert.throws(()=>writeLocal({...local,annotation:example(outside,{supersedes:authored.event})}),/只能取代/)
  assert.throws(()=>writeLocal({...local,annotation:example(proof)}),/实证/)
  assert.throws(()=>writeLocal({...local,...ref(project)}),/作用域/)
  assert.throws(()=>f.edit('demote',{...ref(shared),reason:'越权变更'},f.away),/作用域/)
  const peerProof=f.record('另一处限制。',f.peer).id
  f.edit('annotate',{...ref(project),annotation:example(peerProof)},f.peer)
  assert.equal(f.call('lessons',{work:f.peer,...ref(project)}).items[0].localAnnotations.counts.disputes,1)
  assert.equal(read(f,project).items[0].localAnnotations,undefined)
  f.reopen()
  assert.equal(f.call('lessons',{work:f.away,dependencies:[ref(shared)]}).dependencies[0].state,'needs-review')
  assert.equal(f.call('lessons',{work:f.peer,dependencies:[ref(shared)]}).dependencies[0].state,'current')
})

test('annotation writes are atomic, idempotent and respect version, identity, phase, consent and ownership',async t=>{
  const f=await lessonFixture(t)
  const item=f.adopt(proposal(f))
  const proof=f.record().id
  const args={...ref(item),...f.current(),request:'review-A',action:'annotate',annotation:example(proof)}
  const attempt=(opts={},who=f.user)=>f.call('revise_lesson',{...args,...opts},who)
  assert.throws(()=>attempt({annotation:{...args.annotation,quote:'正文中不存在'}}),/连续短引/)
  assert.throws(()=>attempt({revision:item.revision-1}),/版本/)
  assert.throws(()=>attempt({generation:99}),/阶段/)
  assert.throws(()=>attempt({phase:88}),/阶段/)
  assert.throws(()=>attempt({},f.other),/负责人/)
  assert.throws(()=>attempt({},{...f.user,agent_id:'helper'}),/负责人/)
  assert.equal(f.brief().expected,args.expected)
  const saved=attempt()
  assert.ok(attempt().repeated)
  assert.equal(f.brief().expected,args.expected+1)
  assert.throws(()=>attempt({request:'review-B'}),/有新记录/)
  assert.throws(()=>attempt({annotation:example(proof,{observation:'改了措辞'})}),/内容已变化/)
  const review=read(f,item,{includeHistory:true})
  assert.equal(review.noteHistory.items[0].event,saved.event)
  assert.equal(review.noteHistory.items.length,1)
  f.take(f.work,f.other)
  assert.throws(()=>attempt(),/负责人/)
  assert.doesNotMatch(JSON.stringify(read(f,item)),/场地甲/)
  assert.equal(read(f,item,{includeHistory:true},f.other).noteHistory.items.length,1)
})

test('an unfamiliar paraphrase has a bounded optional directory, never an order, snapshot, or hook disclosure',async t=>{
  const f=await lessonFixture(t)
  const item=f.adopt(proposal(f))
  const privateCard=f.adopt(proposal(f,{scope:'project',title:'仅在甲工作室核对灯码'}))
  const common=f.adopt(proposal(f,{title:'不带阶段的旧卡也能浏览',stages:[],cues:[]}))
  const args={work:f.away,query:'到了门口才发现有一批同学说空手去不行，我接下来该先处理哪件事？',stage:'verify',budget:3200}
  const options=f.call('recall',args,f.other)
  assert.ok(options.lessonOptions.some(x=>x.id===item.id))
  assert.ok(options.lessonOptions.some(x=>x.id===common.id))
  assert.ok(options.lessonOptions.every(x=>x.id!==privateCard.id&&!x.principle&&!x.sources))
  assert.ok(JSON.stringify(options).length<=args.budget)
  assert.equal(f.call('recall',args,f.other).lessonOptions,undefined)
  assert.ok(f.call('recall',args).lessonOptions.length)
  const list=f.call('lessons',{work:f.away,stage:'learn',compact:true}).items
  assert.deepEqual(list.map(x=>x.id),[common.id])
  assert.ok(list[0].when&&!list[0].principle&&!list[0].sources)
  assert.throws(()=>f.call('lessons',{work:f.away,stage:'learn',query:'其他'}),/目录/)
  assert.throws(()=>f.call('lessons',{work:f.away,query:'查核',alternatives:['太长'.repeat(50)]}),/64/)
  assert.throws(()=>f.call('lessons',{revision:1}),/经验编号/)
  const e=f.record('场地乙抽查结果。',f.away)
  f.edit('annotate',{...ref(item),annotation:example(e.id)},f.away)
  assert.ok(f.call('recall',args,f.other).lessonOptions.find(x=>x.id===item.id)?.partReview)
  for(const change of [{stage:'routine'},{at:new Date().toISOString()},{known:new Date().toISOString()},
    {budget:1000},{query:'口令请不要收集'}]){
    const result=f.call('recall',{...args,...change},{threadId:'40cd77ac-14b0-45cc-bbde-2ce93babc30d'})
    assert.ok(!result.lessonOptions&&!result.lessonHints)
  }
  const hook=f.svc.call('recall',args,'hook')
  assert.ok(!hook.lessonOptions&&!hook.lessonHints)
  const start=f.call('compose',{...args,stage:'choose',lessonQueries:['二维码登不上']})
  assert.equal(start.evidence.lessonHints[0].id,item.id)
  assert.ok(start.evidence.lessonHints[0].partReview)
  assert.ok(!JSON.stringify(start.clauses).includes('二维码登不上'))
  assert.equal(start.evidence.work.id,f.away)
})

test('borrower errors never clear another observation and no-evidence claims cannot wash out a finding',async t=>{
  const f=await lessonFixture(t)
  const shared=f.adopt(proposal(f))
  const seen=write(f,shared,example(f.record().id))
  const before=f.brief().expected
  const field={field:'principle',quote:example().quote,context:'试用',observation:'还在查。'}
  for(const verdict of ['caution','untested']){
    assert.throws(()=>write(f,shared,{...field,verdict,supersedes:seen.event}),/实证/)
  }
  assert.equal(f.brief().expected,before)
  write(f,shared,{...field,verdict:'untested'})
  const first=read(f,shared,{limit:1}).items[0].annotations
  const second=read(f,shared,{limit:1,noteOffset:first.nextOffset}).items[0].annotations
  assert.equal(first.items[0].event,seen.event)
  assert.equal(second.items[0].verdict,'untested')
  assert.equal(first.counts.disputes,1)
  assert.equal(second.counts.untested,1)
  assert.equal(second.nextOffset,undefined)
  assert.throws(()=>read(f,shared,{noteOffset:-1}),/参数|批注/)
  assert.throws(()=>read(f,shared,{includeNoteHistory:true},f.other),/负责人/)
})

test('generic journal changes cannot remove a margin, including after the author hands off',async t=>{
  const f=await lessonFixture(t)
  const card=f.adopt(proposal(f))
  const note=write(f,card,example(f.record().id))
  const old=f.brief().expected
  for(const who of [f.other,f.user,{...f.user,agent_id:'assistant'}]){
    for(const kind of ['withdraw','note']){
      assert.throws(()=>f.call('remember',{work:f.work,replaces:note.event,kind,title:'旧记录不再使用'},who),/分项批注/)
    }
  }
  assert.equal(f.brief().expected,old)
  assert.equal(read(f,card).items[0].partReview.counts.disputes,1)
  f.take(f.work,f.other)
  assert.throws(()=>f.call('remember',{work:f.work,replaces:note.event,kind:'withdraw',title:'通用记录试图替换'}),/分项批注/)
  assert.equal(read(f,card,{},f.other).items[0].partReview.counts.disputes,1)
})

test('renaming a card, moving a phrase and changing an unrelated field cannot remove a dispute',async t=>{
  const f=await lessonFixture(t)
  const v1=f.adopt(proposal(f))
  const current=example(f.record().id)
  const dispute=write(f,v1,current)
  const demoted=f.edit('demote',{...ref(v1),reason:'换个名字'})
  const rename=f.edit('revise',{...ref(demoted),reason:'只换标题和提示',card:{...method,
    title:'查看学员报名后的反馈',cues:['核对通知']}})
  assert.equal(read(f,rename).items[0].partReview?.counts.disputes,1)
  const v2=f.edit('revise',{...ref(rename),reason:'补一段说明',card:{...method,
    principle:'使用终端核对。'+method.principle,counterexample:'只内测时另记'}})
  assert.equal(read(f,v2).items[0].annotations.items[0].event,dispute.event)
  const verification=f.trial(v2)
  assert.throws(()=>f.adopt(v2,verification),/分项查证/)
  const evidence=f.record('新终端演示已完成').id
  assert.throws(()=>write(f,v2,example(evidence,{context:'另一个场地',verdict:'supports',supersedes:dispute.event})))
  assert.throws(()=>write(f,v2,example(current.evidence,{verdict:'supports',supersedes:dispute.event})))
  write(f,v2,example(evidence,{verdict:'supports',observation:'同一场地复测成功',supersedes:dispute.event}))
  assert.equal(read(f,v2).noteHistory,undefined)
  assert.equal(read(f,v2).items[0].partReview,undefined)
  const v3=f.edit('revise',{...ref(v2),reason:'删除原句',card:{...method,principle:'请按现场领取反馈核实。'}})
  const v4=f.edit('revise',{...ref(v3),reason:'重新写入同一句',card:method})
  const reread=read(f,v4,{includeHistory:true})
  assert.equal(reread.items[0].annotations,undefined)
  assert.equal(reread.noteHistory.items[0].state,'historical')
})
