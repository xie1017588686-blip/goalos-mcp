import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {appendFileSync,writeFileSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {createFixture,lesson,scope} from './fixtures.mjs';
import {getToolCatalog} from '../src/mcp.mjs';
import {claimController,readHandoff} from '../src/handoff.mjs';
import {collectLearningOverview} from '../src/ui/learning-api.mjs';
import {recordLearning,queryLearning,selectInjectedLearnings,learningHistory} from '../src/learning.mjs';

const call=(name,controller=false)=>getToolCatalog(controller).find(t=>t.name===name).run;
function setup(t) {
  const fixture=createFixture(t);
  for (const root of [fixture.projectRoot,path.join(fixture.root,'elsewhere')]) {
    const dir=path.join(root,'docs/tasks/Renewal');
    mkdirSync(dir,{recursive:true});
    writeFileSync(path.join(root,'README.md'),root===fixture.projectRoot?'One active lease':'Closed account');
    writeFileSync(path.join(dir,'brief.md'),'Renew the current lease.');
    writeFileSync(path.join(dir,'process.md'),'First\n'+'📎'.repeat(145000)+'\nHold for invoice 51.');
    writeFileSync(path.join(dir,'board.md'),'');
  }
  const ctx=fixture.openContext();
  const dir=path.join(fixture.projectRoot,'docs/tasks/Renewal');
  ctx.config.boardRoutes=[{taskDirectory:dir}];
  const map=call('workspace_map');
  const p=map(ctx).projects.find(p=>p.description==='One active lease');
  const [{scope}]=map(ctx,{project_id:p.project_id}).tasks;
  return {ctx,dir,scope,p};
}

test('a read-only cold start can find a project without the task name and inspect a long original without claiming', t=>{
  const {ctx,scope,p,dir}=setup(t);
  const map=call('workspace_map'),read=call('source_read');
  assert.equal(map(ctx,{limit:1}).next_offset,1);
  assert.equal(map(ctx,{offset:1,limit:1}).next_offset,null);
  assert.equal(readHandoff(ctx,{keyword:'Renewal'}).matches.length,2);
  assert.equal(read(ctx,{project_id:p.project_id}).text,'One active lease');
  const original={scope,document:'process.md'};
  const a=read(ctx,{...original,offset:6,limit:3});
  const b=read(ctx,{...original,offset:a.next_offset,limit:2,sha256:a.sha256});
  assert.equal(a.text+b.text,'📎📎');
  const hit=read(ctx,{...original,find:'Hold for invoice'});
  assert.equal(hit.text,'Hold for invoice 51.');
  assert.equal(read(ctx,{...original,find:'There is no match'}).found,false);
  appendFileSync(path.join(dir,'process.md'),'\nChanged.');
  assert.throws(()=>read(ctx,{...original,sha256:hit.sha256}),/changed/);
  assert.throws(()=>read(ctx,{scope,document:'../../README.md'}),/Unknown/);
  assert.throws(()=>read(ctx,{scope,document:'__proto__'}),/Unknown/);
  assert.throws(()=>read(ctx,{scope,project_id:p.project_id}),/one source/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM controllers').get().n,0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM workers').get().n,0);
});

test('assessments preserve prior evidence, distinguish changed sources and cannot silently overwrite a successor',t=>{
  const {ctx,scope,dir}=setup(t);
  const read=call('source_read'),record=call('record_decision',true);
  const source=read(ctx,{scope,document:'brief.md'});
  const draft={scope,controller_id:'lead',goal:'Renew',acceptance:'Confirm amount',remaining:'Need new quote',
    next_action:'Wait',state:'waiting',expected_revision:0,
    evidence:[{document:source.document,anchor:source.text,sha256:source.sha256}]};
  assert.throws(()=>record(ctx,draft),/controller/);
  claimController(ctx,{scope,engine:'test',controller_id:'lead'});
  assert.throws(()=>record(ctx,{...draft,state:'done'}),/delivery/);
  assert.throws(()=>record(ctx,{...draft,evidence:[{...draft.evidence[0],anchor:'made up'}]}),/anchor/);
  assert.equal(record(ctx,draft).revision,1);
  assert.equal(readHandoff(ctx,{scope}).snapshot.statement.stale,false);
  assert.throws(()=>record(ctx,draft),/changed/);
  appendFileSync(path.join(dir,'board.md'),'Correction received.\n');
  const next=claimController(ctx,{scope,engine:'test',controller_id:'next'});
  assert.equal(next.snapshot.statement.stale,true);
  assert.throws(()=>record(ctx,{...draft,expected_revision:1}),/controller/);
  assert.equal(record(ctx,{...draft,controller_id:'next',state:'working',expected_revision:1}).revision,2);
  const history=call('decision_history')(ctx,{scope,limit:1});
  assert.equal(history.history[0].controller_id,'next');
  assert.equal(call('decision_history')(ctx,{scope,before_revision:history.next_before_revision}).history[0].controller_id,'lead');
});

test('snapshots can be retried independently after a successful save and early Node SQLite still selects lessons', t=>{
  const ctx=createFixture(t).openContext();
  const target=path.join(ctx.config.runtimeRoot,'learning/sample.json');
  mkdirSync(target,{recursive:true});
  const saved=recordLearning(ctx,{...lesson,scope,verified_status:'verified'});
  assert.equal(saved.snapshot_warning.retry,'learning_snapshot');
  assert.equal(saved.status,'recorded');
  rmSync(target,{recursive:true});
  call('learning_snapshot',true)(ctx,{project:'sample'});
  assert.equal(JSON.parse(readFileSync(target)).items[0].hit_count,1);
  assert.throws(()=>call('learning_snapshot',true)(ctx,{project:'../sample'}),/known project/);
  const compat={...ctx,db:{prepare(sql){const st=ctx.db.prepare(sql);return {all:st.all.bind(st),get:st.get.bind(st)};}}};
  assert.equal(selectInjectedLearnings(compat,{scope,text:lesson.pattern}).length,1);
  assert.equal(learningHistory(compat,{scope,id:saved.item.id},{controller:true}).count,1);
});

test('a full unrelated queue cannot hide a project lesson from the scoped library',t=>{
  const ctx=createFixture(t).openContext();
  recordLearning(ctx,{...lesson,scope,verified_status:'verified',scope_level:'project'});
  const add=ctx.db.prepare(`INSERT INTO learnings(project,scope_level,task_scope,role,pattern,when_it_happens,bad_example,
    good_example,check_how,scope_limit,evidence_path,verified_status,updated_at)
    VALUES('sample','task','sample/other','all',?,'x','x','x','x','x','x','verified','2026-01-01')`);
  for(let i=0;i<140;i++) add.run('unrelated '+i);
  for (const filter of ['relevant','project']) {
    const result=collectLearningOverview(ctx,{scope,filter});
    assert.equal(result.verified.length,1);
    assert.equal(result.verified[0].pattern,lesson.pattern);
  }
  assert.equal(collectLearningOverview(ctx,{scope,filter:'verified',offset:120}).verified.length,21);
  assert.equal(queryLearning(ctx,{scope}).count,1);
});

test('handover can trace an authorized nested draft, and one citation never grants the rest of the folder', async t=>{
  const {ctx,dir,scope}=setup(t);
  const {openDecisionEvidence}=await import('../src/navigation.mjs');
  const {symlinkSync,linkSync}=await import('node:fs');
  const folder=path.join(dir,'batch');
  mkdirSync(folder);
  writeFileSync(path.join(folder,'observed.json'),'{"frozen":"A"}');
  writeFileSync(path.join(folder,'unrelated.json'),'{"other":"B"}');
  writeFileSync(path.join(folder,'.env.md'),'internal');
  writeFileSync(path.join(dir,'sample.bin'),'hidden');
  linkSync(path.join(dir,'sample.bin'),path.join(folder,'extra.md'));
  if (process.platform!=='win32') symlinkSync(path.join(dir,'process.md'),path.join(folder,'note.md'));
  const fileList=call('task_files',true);
  assert.deepEqual(fileList(ctx,{scope,folder:'batch'}).entries.map(x=>x.document),['batch/observed.json','batch/unrelated.json']);
  const key={scope,document:'batch/observed.json'};
  assert.throws(()=>call('source_read')(ctx,key),/Unknown/);
  const read=call('source_read',true);
  for (const document of ['batch/../board.md','batch/.env.md','batch/extra.md','/tmp/file.md','deliveries/archive.md','batch/note.md']) {
    assert.throws(()=>read(ctx,{scope,document}));
  }
  const {sha256}=read(ctx,key);
  const other=read(ctx,{scope,document:'batch/unrelated.json'});
  const input={...key,sha256,offset:0};
  assert.throws(()=>openDecisionEvidence(ctx,input),/Unknown/);
  claimController(ctx,{scope,controller_id:'lead',engine:'test'});
  call('record_decision',true)(ctx,{scope,controller_id:'lead',goal:'Test',state:'review',expected_revision:0,
    acceptance:'Frozen',remaining:'Handoff',next_action:'Read',evidence:[{document:key.document,anchor:'frozen',sha256}]});
  assert.equal(openDecisionEvidence(ctx,input).text,'{"frozen":"A"}');
  assert.throws(()=>openDecisionEvidence(ctx,other),/Unknown/);
  writeFileSync(path.join(folder,'observed.json'),'{"frozen":"B"}');
  assert.throws(()=>openDecisionEvidence(ctx,input),/changed/);
  assert.equal(readHandoff(ctx,{scope}).snapshot.statement.stale,true);
});

test('an oversized source request returns a pinned first page; even a one-unit read advances', t=>{
  const {ctx,scope,dir}=setup(t);
  const read=call('source_read');
  const args={scope,document:'process.md',limit:50000};
  let page=read(ctx,args), text=page.text;
  assert.equal(page.next_offset,32000);
  const small=read(ctx,{...args,offset:6,limit:1});
  assert.equal(small.text,'📎');
  assert.equal(small.next_offset,8);
  assert.throws(()=>read(ctx,{...args,limit:0}),/bounds/);
  while (page.next_offset!==null) {
    const offset=page.next_offset;
    page=read(ctx,{...args,offset,sha256:page.sha256});
    assert.ok(page.text.length>0 && page.text.length<=32000);
    text+=page.text;
  }
  assert.equal(text,readFileSync(path.join(dir,'process.md'),'utf8'));
  assert.throws(()=>call('learning_snapshot',true)(ctx,{project:'constructor'}),/known project/);
});

test('a successor can open review evidence without a release, but cannot mistake it for current work', t=>{
  const {ctx,dir,scope}=setup(t);
  const folder=path.join(dir,'follow-up');
  mkdirSync(folder);
  writeFileSync(path.join(folder,'report.md'),'Inspection only');
  writeFileSync(path.join(folder,'private.md'),'Internal');
  const read=call('source_read',true);
  const versions=call('delivery_read',true);
  const draft=read(ctx,{scope,document:'follow-up/report.md'});
  const brief=read(ctx,{scope,document:'brief.md'});
  claimController(ctx,{scope,controller_id:'lead',engine:'test'});
  const entry={document:draft.document,sha256:draft.sha256,anchor:'Inspection'};
  call('record_decision',true)(ctx,{scope,controller_id:'lead',goal:'Test',state:'review',expected_revision:0,
    acceptance:'Frozen',remaining:'Handoff',next_action:'Read',
    evidence:[{document:'brief.md',sha256:brief.sha256,anchor:'lease'},entry,{...entry,anchor:'only'}]});
  const {total,version,status,review}=versions(ctx,{scope});
  assert.equal(total,0);
  assert.equal(status,'none');
  assert.equal(version,null);
  assert.equal(review.grants_approval,false);
  assert.deepEqual(review.sources.map(x=>x.document),[draft.document,'brief.md']);
  assert.equal(read(ctx,{scope,...review.sources[0]}).text,'Inspection only');
  assert.equal(call('delivery_read')(ctx,{scope}).review,undefined);
  appendFileSync(path.join(folder,'report.md'),' edited');
  const changed=versions(ctx,{scope});
  assert.equal(changed.review.stale,true);
  assert.deepEqual(changed.review.sources,[]);
  assert.equal(changed.status,'none');
});
