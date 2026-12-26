import test from 'node:test'
import assert from 'node:assert/strict'
import {ensureContinuity} from '../src/glow/continuity.mjs'
import {ensureImpacts} from '../src/glow/impacts.mjs'
import {createWork,lastSeq,remember} from '../src/glow/journal.mjs'
import {appendLessonNote,lessonNotes,noteSchema} from '../src/glow/lesson-notes.mjs'
import {ensurePoints,recordWithBasis} from '../src/glow/points.mjs'
import {openStore,tx,uid} from '../src/glow/store.mjs'
import {ensureOverrides,rememberLimit} from '../src/glow/validity.mjs'

const body={principle:'区分发生日期与转述日期',appliesWhen:'资料来源存在转述',counterexample:'重复段段段落'}
const sample={field:'principle',quote:'发生日期',verdict:'untested',
  context:'虚构项目的私有情境',observation:'一条未公开的测试观察'}

function fixture(t){
  const db=openStore(':memory:',process.cwd())
  t.after(()=>db.close())
  ensureContinuity(db)
  ensurePoints(db)
  ensureImpacts(db)
  ensureOverrides(db)
  const work=createWork(db,{title:'记录所在工作'}).id
  const outside=createWork(db,{title:'另一工作'}).id
  const row={id:uid('l'),revision:1,work,status:'adopted',scope:'general'}
  const options={row,work,body}
  const put=(kind,params)=>remember(db,{work,kind,title:'隔离测试记录',body:'仅含虚构试验数据',...params})
  const add=(fields={},opts={})=>tx(db,()=>appendLessonNote(db,{...options,note:{...sample,...fields},
    event:put('note',{work:opts.localWork??work}),...opts}))
  const read=(opts={})=>lessonNotes(db,{...options,...opts})
  const evidence=(params={})=>put('evidence',params).id
  const hasStorage=()=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_lesson_notes'").get())
  function edition(revision,card,action='revise'){
    db.exec('CREATE TABLE IF NOT EXISTS glow_learning_revisions(id TEXT,revision INTEGER,action TEXT,body TEXT,PRIMARY KEY(id,revision))')
    db.prepare('INSERT INTO glow_learning_revisions VALUES(?,?,?,?)').run(row.id,revision,action,JSON.stringify(card))
    return {row:{...row,revision},body:card,sinceRevision:1,acrossEdits:true}
  }
  return {db,work,outside,row,put,add,read,evidence,hasStorage,edition}
}

test('legacy reads and rejected writes leave storage untouched',t=>{
  const f=fixture(t)
  assert.equal(noteSchema.additionalProperties,false)
  assert.equal(f.read(),undefined)
  assert.equal(f.hasStorage(),false)
  const mark=lastSeq(f.db,f.work)
  assert.throws(()=>f.add({quote:'缺少的原文'}),/连续短引/)
  assert.throws(()=>f.add({field:'counterexample',quote:'段段'}),/唯一/)
  assert.throws(()=>f.add({observation:'密码: fake-test-value'}),/疑似私密/)
  assert.throws(()=>f.add({extra:'输入'}),/批注位置/)
  assert.throws(()=>f.add({context:'一行\n另一行'}),/单行/)
  assert.throws(()=>f.add({}, {work:f.outside}),/负责人/)
  assert.throws(()=>f.add({}, {row:{...f.row,status:'archived'}}),/当前经验状态/)
  assert.equal(lastSeq(f.db,f.work),mark)
  assert.equal(f.hasStorage(),false)
  const added=f.add()
  assert.equal(f.hasStorage(),true)
  assert.equal(added.state,'current')
  assert.equal(added.verdict,'untested')
  assert.equal(f.db.prepare('PRAGMA user_version').get().user_version,2)
})

test('asserted results need live same-work evidence and public views omit private provenance',t=>{
  const f=fixture(t)
  const other=f.evidence({work:f.outside})
  const proof=f.evidence()
  assert.throws(()=>f.add({verdict:'supports'}),/有效实证/)
  assert.throws(()=>f.add({verdict:'disputes',evidence:other}),/实证已变化/)
  assert.throws(()=>f.add({verdict:'supports',evidence:f.put('done').id}),/实证已变化/)
  assert.throws(()=>f.add({evidence:proof}),/待验批注/)
  const written=f.add({verdict:'supports',evidence:proof,alternative:'由负责人查看的候选调法'})
  const publicView=f.read({work:f.outside,manage:true})
  assert.deepEqual(publicView.items,[{field:'principle',quote:'发生日期',state:'current',verdict:'supports'}])
  assert.throws(()=>f.read({work:f.outside,manage:true,history:true}),/负责人查看/)
  assert.deepEqual(f.read({manage:true}).items,[written])
  assert.equal(f.read({row:{...f.row,status:'candidate'}}),undefined)
})

test('same-spot explicit replacement preserves separate observations and history',t=>{
  const f=fixture(t)
  const proof=f.evidence()
  const agree=f.add({verdict:'supports',evidence:proof})
  const context='涉及另一种情境'
  const disagree=f.add({verdict:'disputes',context,evidence:proof})
  assert.equal(f.read({limit:1}).items[0].verdict,'disputes')
  assert.deepEqual(f.read({limit:1}).counts,{supports:1,disputes:1,untested:0,caution:0,needsReview:0})
  assert.equal(f.read({limit:1,offset:1}).items[0].verdict,'supports')
  assert.throws(()=>f.add({quote:'转述日期',supersedes:disagree.event}),/同版本同一处/)
  assert.throws(()=>f.add({supersedes:disagree.event},{row:{...f.row,id:uid('l')}}),/同版本同一处/)
  assert.throws(()=>f.add({context,verdict:'caution',supersedes:disagree.event}),/实证争议/)
  assert.throws(()=>f.add({context,verdict:'caution',evidence:proof,supersedes:disagree.event}),/实证争议/)
  assert.throws(()=>f.add({context,supersedes:disagree.event}),/实证争议/)
  assert.throws(()=>f.add({context,verdict:'supports',evidence:proof,supersedes:disagree.event}),/新的复验证据/)
  const newProof=f.evidence()
  assert.throws(()=>f.add({verdict:'supports',evidence:newProof,supersedes:disagree.event}),/同一情境/)
  const resolved=f.add({context,verdict:'supports',evidence:newProof,supersedes:disagree.event})
  assert.throws(()=>f.add({context,supersedes:disagree.event}),/只能取代/)
  assert.deepEqual(f.read({manage:true}).items.map(i=>i.event),[resolved.event,agree.event])
  const history=f.read({manage:true,history:true,limit:2})
  assert.equal(history.nextOffset,2)
  assert.deepEqual(history.items.map(i=>[i.event,i.state]),[[resolved.event,'current'],[disagree.event,'superseded']])
  assert.equal(history.items[1].supersededBy,resolved.event)
  assert.equal(f.read({manage:true,history:true,offset:2}).items[0].event,agree.event)
})

test('supersession can follow a pure status change, while a content revision requires new notes',t=>{
  const f=fixture(t)
  const previous=f.add()
  const adopted={...f.row,revision:2}
  assert.equal(f.read({row:adopted}),undefined)
  assert.equal(f.read({row:adopted,sinceRevision:1}).items[0].quote,sample.quote)
  assert.throws(()=>f.add({supersedes:previous.event},{row:adopted}),/同版本同一处/)
  const update=f.add({supersedes:previous.event},{row:adopted,sinceRevision:1})
  assert.equal(update.revision,2)
  const revised={...f.row,revision:3}
  const revisedBody={...body,principle:'日期已按发生日期归类'}
  assert.equal(f.read({row:revised,body:revisedBody,sinceRevision:1}),undefined)
  assert.equal(f.read({row:revised,body:revisedBody}),undefined)
  assert.deepEqual(f.read({row:revised,body:revisedBody,manage:true,history:true}).items.map(i=>[i.revision,i.state,i.quote]),
    [[2,'historical',sample.quote],[1,'superseded',sample.quote]])
})

test('direct withdrawal and changed bases downgrade evidence and remain traceable',t=>{
  const f=fixture(t)
  const original=f.evidence()
  const downstream=recordWithBasis(f.db,{work:f.work,kind:'evidence',title:'转用早期记录',body:'隔离试验观察',basedOn:[original]},'mcp').id
  const observed=f.add({verdict:'disputes',evidence:original})
  const derived=f.add({verdict:'supports',evidence:downstream})
  const independent=f.evidence()
  const current=f.add({verdict:'supports',evidence:independent})
  const withdrawal=f.put('withdraw',{replaces:original}).id
  const result=f.read({manage:true})
  assert.deepEqual(result.items.map(i=>i.event),[derived.event,observed.event,current.event])
  assert.deepEqual(result.counts,{supports:1,disputes:0,untested:0,caution:0,needsReview:2})
  assert.equal(result.items[0].evidenceState,'stale')
  assert.equal(result.items[1].reportedVerdict,'disputes')
  assert.equal(result.items[1].evidenceState,'withdrawn')
  assert.equal(result.items[1].evidenceChange,withdrawal)
  assert.deepEqual(f.read({limit:1}).items,[{field:'principle',quote:'发生日期',state:'needs-review',verdict:'untested'}])
  assert.throws(()=>f.add({verdict:'disputes',evidence:original}),/实证已变化/)
  assert.throws(()=>f.add({verdict:'caution',supersedes:observed.event}),/待复核批注/)
  assert.throws(()=>f.add({supersedes:observed.event}),/待复核批注/)
  f.add({verdict:'caution',evidence:independent,supersedes:observed.event})
  assert.equal(f.read().counts.needsReview,1)
  assert.equal(f.read({manage:true,history:true}).items.find(i=>i.event===observed.event).reportedVerdict,'disputes')
})

test('withdrawal of an impact leaves the affected report pending explicit reverification',t=>{
  const f=fixture(t)
  const proof=f.evidence()
  const early=f.add({verdict:'supports',evidence:proof})
  const impact=recordWithBasis(f.db,{work:f.work,kind:'evidence',title:'新观察影响原结果',body:'隔离试验发现遗漏',affects:[proof]},'mcp',{origin:'mcp'}).id
  assert.equal(f.read().items[0].state,'needs-review')
  f.put('withdraw',{replaces:impact})
  assert.equal(f.read({manage:true}).items[0].evidenceChange,impact)
  f.add({verdict:'supports',evidence:proof,supersedes:early.event})
  assert.equal(f.read().items[0].state,'current')
  const expiring=f.evidence()
  rememberLimit(f.db,expiring,f.work,'2024-05-01T00:00:00.000Z','day')
  assert.throws(()=>f.add({verdict:'disputes',evidence:expiring}),/实证已变化/)
})

test('counts and page order span multiple evidence batches without a per-version cap',t=>{
  const f=fixture(t)
  for(let i=0;i<70;i++)f.add({verdict:'supports',evidence:f.evidence()})
  const first=f.read({limit:1,manage:true})
  const second=f.read({limit:1,offset:first.nextOffset,manage:true})
  assert.equal(first.counts.supports,70)
  assert.notEqual(first.items[0].event,second.items[0].event)
  assert.equal(second.nextOffset,2)
  assert.equal(f.read({offset:68}).items.length,2)
  assert.equal(f.read({offset:68}).nextOffset,undefined)
})

test('local notes use their own evidence and supersession without leaking into the author layer',t=>{
  const f=fixture(t)
  const local={localWork:f.outside}
  const third=createWork(f.db,{title:'第三个工作'}).id
  const originalProof=f.evidence()
  const localProof=f.evidence({work:f.outside})
  const original=f.add({verdict:'supports',evidence:originalProof})
  assert.equal(f.read({...local,manage:true,history:true}),undefined)
  assert.throws(()=>f.add({verdict:'disputes',evidence:originalProof},local),/不属于当前工作/)
  const disputed=f.add({verdict:'disputes',evidence:localProof,observation:'试用工作私有观察'},local)
  assert.throws(()=>f.add({supersedes:original.event},local),/只能取代/)
  assert.throws(()=>f.add({supersedes:disputed.event}),/只能取代/)
  assert.throws(()=>f.add({supersedes:disputed.event},{localWork:third}),/只能取代/)
  assert.deepEqual(f.read({manage:true,history:true}).items.map(i=>i.event),[original.event])
  assert.deepEqual(f.read({...local,manage:true,history:true}).items.map(i=>i.event),[disputed.event])
  assert.deepEqual(f.read(local).items,[{field:'principle',quote:'发生日期',verdict:'disputes',state:'current'}])
  assert.throws(()=>f.read({...local,history:true}),/负责人查看/)
  assert.equal(f.read({localWork:third}),undefined)
  f.put('withdraw',{work:f.outside,replaces:localProof})
  assert.equal(f.read(local).counts.needsReview,1)
  assert.equal(f.read().counts.needsReview,0)
  const resolved=f.add({verdict:'caution',evidence:f.evidence({work:f.outside}),supersedes:disputed.event},local)
  assert.deepEqual(f.read({...local,manage:true,history:true}).items.map(i=>[i.event,i.state]),
    [[resolved.event,'current'],[disputed.event,'superseded']])
})

test('a project-scoped local layer requires the caller to have verified project visibility',t=>{
  const f=fixture(t)
  const local={localWork:f.outside,row:{...f.row,scope:'project'}}
  assert.throws(()=>f.add({},local),/不接受当前工作/)
  assert.throws(()=>f.read(local),/不接受当前工作/)
  const visible={...local,projectVisible:true}
  const note=f.add({},visible)
  assert.equal(f.read({...visible,manage:true}).items[0].event,note.event)
  assert.equal(f.read({row:local.row}),undefined)
  const candidate={localWork:f.outside,row:{...f.row,status:'candidate'}}
  assert.throws(()=>f.add({},candidate),/不接受当前工作/)
  assert.throws(()=>f.read(candidate),/不接受当前工作/)
  assert.throws(()=>f.read({localWork:f.work}),/不接受当前工作/)
})

test('continuous unique passages retain concerns and can be reviewed again after the passage moves',t=>{
  const f=fixture(t)
  const first=f.edition(1,{...body,title:'日期核对'},'propose')
  const dispute=f.add({verdict:'disputes',evidence:f.evidence()},first)
  const support=f.add({verdict:'supports',evidence:f.evidence()},first)
  const renamed=f.edition(2,{...first.body,title:'按原件查日期',counterexample:'另一字段的新内容'})
  assert.equal(f.read(renamed).counts.supports,1)
  const moved=f.edition(3,{...renamed.body,principle:'收到转述日期后回看发生日期'})
  const contacts=f.read({...moved,manage:true})
  assert.equal(contacts.counts.disputes,1)
  assert.deepEqual(contacts.items.find(i=>i.event===support.event),{
    ...support,verdict:'untested',state:'needs-review',reportedVerdict:'supports',reviewReason:'edition-changed'
  })
  assert.equal(f.read(moved).items.find(i=>i.verdict==='disputes').quote,sample.quote)
  const newEvidence=f.evidence()
  assert.throws(()=>f.add({context:'另一情境',verdict:'supports',evidence:newEvidence,supersedes:dispute.event},moved),/同一情境/)
  f.add({verdict:'supports',evidence:newEvidence,supersedes:dispute.event},moved)
  assert.equal(f.read(moved).counts.disputes,0)
  assert.equal(f.read({...moved,manage:true,history:true}).items.find(i=>i.event===dispute.event).state,'superseded')
})

test('missing or ambiguous passages stay historical even after a later edition restores the wording',t=>{
  const f=fixture(t)
  const first=f.edition(1,body,'propose')
  const missing=f.add({verdict:'disputes',evidence:f.evidence()},first)
  const ambiguous=f.add({quote:'转述日期',verdict:'caution'},first)
  const edit=f.edition(2,{...body,principle:'对照转述日期与转述日期'})
  assert.equal(f.read(edit),undefined)
  const restored=f.edition(3,body,'restore')
  assert.equal(f.read(restored),undefined)
  const history=f.read({...restored,manage:true,history:true})
  assert.deepEqual(history.items.map(i=>[i.event,i.state]),[[ambiguous.event,'historical'],[missing.event,'historical']])
  assert.throws(()=>f.add({verdict:'supports',evidence:f.evidence(),supersedes:missing.event},restored),/只能取代/)
})

test('scope changes, merges and restores retain advice while earlier endorsements need review',t=>{
  const f=fixture(t)
  const first=f.edition(1,body,'propose')
  const endorsed=f.add({verdict:'supports',evidence:f.evidence()},first)
  const caution=f.add({verdict:'caution'},first)
  const changed=f.edition(2,{...body,appliesWhen:'限同一场景汇总'})
  assert.equal(f.read(changed).counts.needsReview,1)
  const merged=f.edition(3,body,'merge')
  const rechecked=f.add({verdict:'supports',evidence:f.evidence()},merged)
  assert.equal(f.read(merged).counts.needsReview,1)
  const restored=f.edition(4,body,'restore')
  const view=f.read({...restored,manage:true})
  assert.deepEqual(view.items.map(i=>[i.event,i.state]),[[rechecked.event,'needs-review'],[endorsed.event,'needs-review'],[caution.event,'current']])
})

test('a legacy journal withdrawal of the annotation leaves a public review warning and a private audit trail',t=>{
  const f=fixture(t)
  const original=f.add({verdict:'disputes',evidence:f.evidence()})
  const event=f.put('note')
  f.db.prepare("UPDATE events SET kind='withdraw',replaces=? WHERE id=?").run(original.event,event.id)
  assert.deepEqual(f.read().items,[{field:'principle',quote:'发生日期',state:'needs-review',verdict:'untested'}])
  const old=f.read({manage:true,history:true}).items[0]
  assert.equal(old.journalChange,event.id)
  assert.equal(old.reportedVerdict,'disputes')
  assert.throws(()=>f.add({verdict:'caution',supersedes:original.event}),/待复核批注/)
  const resolved=f.add({verdict:'caution',evidence:f.evidence(),supersedes:original.event})
  assert.equal(f.read().items[0].state,'current')
  assert.equal(f.read({manage:true,history:true}).items[1].supersededBy,resolved.event)
})
