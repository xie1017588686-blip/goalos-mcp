import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createFixture } from './fixtures.mjs';
import { bindWorkerReturn } from '../src/worker-returns.mjs';
import { actOnReturn, postWorkerMessage, inspectReturnReceipts, postMessage, readReturnReceipts } from '../src/board.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { dispatchWorker } from '../src/runner.mjs';
import { archiveVersion, listVersions, publishCurrent, readCurrent, readPublished, restoreVersion } from '../src/deliverables.mjs';
import { setTaskLifecycle } from '../src/task-lifecycle.mjs';

const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));
const writer = [
  "const fs=require('node:fs');",
  "const {spawnSync}=require('node:child_process');",
  "const task=JSON.parse(fs.readFileSync('submission.json','utf8'));",
  "const call={scope:process.env.GOALOS_SCOPE,kind:'submission',text:task.text,artifact_path:task.path};",
  'const r=spawnSync(process.execPath,["--experimental-sqlite",'+JSON.stringify(cli)+',"board-post",JSON.stringify(call)],{encoding:"utf8",windowsHide:true});',
  'if(r.status!==0) throw new Error(r.stderr);',
].join('\n');

async function waitFor(read) {
  for (let i=0;i<200;i++) {
    const value=read();
    if (value) return value;
    await delay(50);
  }
  throw new Error('Signed submission did not arrive.');
}

test('signed review promotes one bundle, is idempotent, and recovers across pointer rename and SQL rollback', async t => {
  const f=createFixture(t,{engines:{writer:{command:process.execPath,argsPrefix:['-e',writer]}}});
  const root=path.join(f.projectRoot,'docs','tasks','workspace-release');
  mkdirSync(root,{recursive:true});
  writeFileSync(path.join(root,'board.md'),'# Local review board\n');
  const raw=JSON.parse(readFileSync(f.configPath,'utf8'));
  raw.boardRoutes=[{ taskDirectory:root,workspaceLayout:'v1' }];
  writeFileSync(f.configPath,JSON.stringify(raw));
  const ctx=f.openContext();
  ctx.returnHost={kind:'test_host',target:'isolated-controller',send:async()=> 'queued'};
  const {scope}=readHandoff(ctx,{keyword:'workspace-release'});
  claimController(ctx,{scope,engine:'test',controller_id:'release-controller'});
  const at=rel=>path.join(root,rel);
  const current=()=>readHandoff(ctx,{scope}).workspace_layout.official;
  const submit=async (revision,text,large=false) => {
    const source='实验/待返修/report--'+revision;
    mkdirSync(at(source+'/assets'),{recursive:true});
    writeFileSync(at(source+'/index.md'),text);
    writeFileSync(at(source+'/assets/notes.txt'),'Referenced supporting evidence');
    if (large) {
      const fd=openSync(at(source+'/assets/media.bin'),'wx');
      try {ftruncateSync(fd,21*1024*1024);} finally {closeSync(fd);}
    }
    writeFileSync(at('submission.json'),JSON.stringify({text:'Deliver '+revision,path:source+'/index.md'}));
    const job=dispatchWorker(ctx,{scope,name:'writer',engine:'writer',prompt:'Submit the prepared original'});
    return waitFor(()=>readReturnReceipts(ctx,{scope,worker_id:job.worker_id}).receipts.find(r=>r.original));
  };
  const review=(submission_id,review_outcome='accepted')=>postMessage(ctx,
    {scope,submission_id,kind:'review',review_outcome,sender:'release-controller',text:'Checked exact original'});
  const first=await submit('first','first approved report',true);
  assert.equal(current().state,'empty');
  assert.equal(first.original.workspace_release.entry,'index.md');
  await actOnReturn(ctx,{scope,submission_id:first.submission_id,action:'receive'});
  const pointer = at('CURRENT.md');
  writeFileSync(pointer, 'Existing owner-authored entry');
  assert.throws(() => review(first.submission_id), /Conflicting CURRENT/);
  assert.equal(readFileSync(pointer, 'utf8'), 'Existing owner-authored entry');
  renameSync(pointer, at('old-entry.md'));
  setTaskLifecycle(ctx, {scope, state:'blocked'});
  assert.throws(() => review(first.submission_id), /blocked/);
  setTaskLifecycle(ctx, {scope, state:'active'});
  assert.throws(() => postMessage(ctx,{scope,submission_id:first.submission_id,kind:'review',review_outcome:'accepted',
    sender:'former-lead',text:'Previous identity'}),/controller identity/);
  const candidate = inspectReturnReceipts(ctx,{scope,submission_id:first.submission_id}).receipts[0];
  assert.equal(candidate.bundle.files.length,3);
  assert.equal(candidate.bundle.expected_version,null);
  const firstResult=review(first.submission_id).workspace_release;
  assert.equal(firstResult.state,'current');
  assert.equal(readCurrent(ctx,{scope}).version, firstResult.version);
  assert.equal(readHandoff(ctx,{scope}).snapshot.current.version, firstResult.version);
  assert.equal(listVersions(ctx,{scope}).total,1);
  assert(!existsSync(at('交付/正式')));
  assert.equal(readHandoff(ctx,{scope,document:'交付/正式/report--first'}).text,'first approved report');
  const saved = readFileSync(pointer, 'utf8');
  assert(saved.includes(encodeURI(firstResult.path)));
  assert.equal(readPublished(ctx,{scope,version:firstResult.version,path:firstResult.path+'/index.md'}).text,'first approved report');
  assert.throws(()=>publishCurrent(ctx,{scope,expected_version:firstResult.version,submission_ids:[first.submission_id]}), /approval/);
  assert.equal(current().revision,'first');
  assert.equal(current().assets,3);
  assert.equal(current().delivery.state,'not_sent');
  assert.equal(current().worker_return.received_by,'release-controller');
  assert.equal(readHandoff(ctx,{scope,document:firstResult.path}).text,'first approved report');
  assert.match(readHandoff(ctx,{scope,document:firstResult.path}).file,/index\.md$/);
  review(first.submission_id);
  assert.equal(readReturnReceipts(ctx,{scope,submission_id:first.submission_id}).receipts[0].reviews.length,1);

  const second=await submit('second','corrected report');
  review(second.submission_id,'returned');
  assert.equal(current().revision,'first');
  writeFileSync(at('实验/待返修/report--second/index.md'),'changed after signed delivery');
  assert.throws(()=>review(second.submission_id),/artifact is changed/);
  assert.equal(current().revision,'first');
  writeFileSync(at('实验/待返修/report--second/index.md'),'corrected report');

  writeFileSync(at('实验/待返修/report--second/assets/notes.txt'),'new support content');
  assert.equal(inspectReturnReceipts(ctx,{scope,submission_id:second.submission_id}).receipts[0].artifact_status,'changed');
  assert.throws(()=>review(second.submission_id),/artifact is changed/);
  writeFileSync(at('实验/待返修/report--second/assets/notes.txt'),'Referenced supporting evidence');
  // Inject an actual SQLite rollback after CURRENT was replaced, before
  // the transaction commits. Preserve disk bytes as a crash would.
  const crashAfterRename = () => {
    const exec = ctx.db.exec.bind(ctx.db);
    const failure = t.mock.method(ctx.db, 'exec', sql => {
      if (sql==='COMMIT' && readFileSync(pointer,'utf8') !== saved) throw new Error('injected commit failure');
      return exec(sql);
    });
    try { assert.throws(()=>review(second.submission_id), /injected commit failure/); }
    finally { failure.mock.restore(); }
    assert.equal(current().reason,'release_pending_recovery');
    assert.equal(readCurrent(ctx,{scope}).status,'needs_review');
    assert.equal(listVersions(ctx,{scope}).total,1);
    assert.notEqual(readFileSync(pointer,'utf8'),saved);
  };
  crashAfterRename();
  ctx.returnHost={kind:'test_host',target:'unrelated',send:async()=> 'queued'};
  assert.throws(()=>review(second.submission_id),/current controller chat/);
  ctx.returnHost={kind:'test_host',target:'isolated-controller',send:async()=> 'queued'};
  review(second.submission_id,'returned');
  assert.equal(readFileSync(pointer,'utf8'),saved);
  assert.equal(current().revision,'first');
  assert(existsSync(at('实验/待返修/report--second/index.md')));
  crashAfterRename();
  const pending = readFileSync(pointer,'utf8');
  const before = readReturnReceipts(ctx,{scope,submission_id:second.submission_id}).receipts[0].reviews.length;
  const secondResult=review(second.submission_id).workspace_release;
  assert.equal(secondResult.state,'current');
  assert.equal(readFileSync(pointer,'utf8'),pending);
  assert.equal(readReturnReceipts(ctx,{scope,submission_id:second.submission_id}).receipts[0].reviews.length,before);
  assert.equal(current().revision,'second');
  assert.equal(readHandoff(ctx,{scope,document:secondResult.path}).text,'corrected report');
  assert(existsSync(at(firstResult.path+'/assets/media.bin')));
  assert.equal(review(first.submission_id).workspace_release.state,'retired');
  const history = {scope, version:firstResult.version};
  await archiveVersion(ctx, history);
  const restored = await restoreVersion(ctx, history);
  assert.equal(restored.files.length,3);
  assert.equal(listVersions(ctx,{scope}).total,2);
  assert.equal(current().version,secondResult.version);
  writeFileSync(at(secondResult.path+'/assets/notes.txt'),'tampered support file');
  assert.equal(current().reason,'snapshot_changed');
  assert.throws(()=>readHandoff(ctx,{scope,document:'交付/正式/report--second'}),/Unknown/);
});

function localBoard(t) {
  const f=createFixture(t);
  const dir=path.join(f.projectRoot,'docs','tasks','multi-project');
  mkdirSync(dir,{recursive:true});
  const board=path.join(dir,'board.md');
  writeFileSync(board,'# Local cross-check\n');
  const config=JSON.parse(readFileSync(f.configPath));
  config.autoLearn={enabled:false};
  const enable = enabled => {
    config.boardRoutes=[{taskDirectory:dir,...(enabled && {workspaceLayout:'v1'})}];
    writeFileSync(f.configPath,JSON.stringify(config));
  };
  enable(true);
  let ctx=f.openContext();
  const {scope}=readHandoff(ctx,{keyword:'multi-project'});
  claimController(ctx,{scope,engine:'test',controller_id:'lead'});
  const now=new Date().toISOString();
  ctx.db.prepare("INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at,ended_at) VALUES ('probe',?,'writer','test',?,'completed','',?,?)")
    .run(scope,dir,now,now);
  const token=bindWorkerReturn(ctx,{scope,workerId:'probe',sourceBoard:board,notifyOrigin:false});
  const put=(rel,bytes)=>{
    const file=path.join(dir,rel);
    mkdirSync(path.dirname(file),{recursive:true});
    writeFileSync(file,bytes);
    return file;
  };
  const submit=rel=>{
    put(rel,'Report '+rel);
    return postWorkerMessage(ctx, token,{scope,kind:'submission',text:'Cross-check',artifact_path:rel}).submission_id;
  };
  const review=(submission_id,review_outcome='accepted')=>postMessage(ctx,{scope,submission_id,kind:'review',
    review_outcome,controller_id:'lead',text:'Checked the exact files'});
  const reopen=()=>{f.closeContext(); ctx=f.openContext(); return ctx;};
  return {ctx,scope,dir,enable,submit,review,put,reopen,current:()=>readCurrent(ctx,{scope})};
}

test('ordinary and bundle deliveries share a version chain and reject stale submissions', t => {
  const {ctx,scope,submit,review,put,current,enable}=localBoard(t);
  const stale=submit('实验/进行中/site--older/index.md');
  const plain=submit('report.md');
  review(plain);
  const first=publishCurrent(ctx,{scope,submission_ids:[plain],expected_version:null});
  assert.equal(readHandoff(ctx,{scope}).workspace_layout.official.version,first.version);
  assert.throws(()=>review(stale),/expected_version/);
  const next=submit('实验/进行中/site--newer/index.md');
  enable(false);
  assert.throws(()=>review(next),/no longer authorized/);
  enable(true);
  const second=review(next).workspace_release;
  assert.equal(current().version,second.version);
  assert.equal(listVersions(ctx,{scope}).total,2);
  put('实验/进行中/site--newer/extra.txt','unreviewed');
  assert.equal(current().reason,'source_changed');
  const third=publishCurrent(ctx,{scope,submission_ids:[plain],expected_version:second.version});
  assert.equal(current().version,third.version);
  assert.throws(()=>review(next),/artifact is changed/);
  assert.equal(current().version,third.version);
  assert.equal(listVersions(ctx,{scope}).total,3);
  put('交付/正式/conflict--old.md','another claimant');
  assert.equal(current().reason,'official_slot_conflict');
  assert.equal(readHandoff(ctx,{scope}).workspace_layout.official.state,'blocked');
  assert.throws(()=>publishCurrent(ctx,{scope,submission_ids:[plain],expected_version:third.version}),/legacy official/);
});

test('first publication interruption, changed pointer and explicit cancellation protect originals', t => {
  const {ctx,scope,submit,review,put,current,dir,reopen}=localBoard(t);
  const id=submit('实验/进行中/item--one/index.md');
  const pointer=path.join(dir,'CURRENT.md');
  const exec=ctx.db.exec.bind(ctx.db);
  const failure=t.mock.method(ctx.db,'exec',sql=>{
    if (sql==='COMMIT' && existsSync(pointer)) throw new Error('injected commit failure');
    return exec(sql);
  });
  try { assert.throws(()=>review(id),/injected commit failure/); }
  finally { failure.mock.restore(); }
  assert.equal(current().reason,'release_pending_recovery');
  const fresh = reopen();
  assert.equal(readHandoff(fresh,{scope}).workspace_layout.official.submission_id,id);
  assert.equal(listVersions(fresh,{scope}).recovery_submission_id,id);
  const staged=readFileSync(pointer);
  put('CURRENT.md','Owner changed this file');
  assert.throws(()=>review(id),/Conflicting CURRENT/);
  assert.throws(()=>review(id,'returned'),/Conflicting CURRENT/);
  assert.equal(readFileSync(pointer,'utf8'),'Owner changed this file');
  put('CURRENT.md',staged);
  review(id,'returned');
  assert.equal(current().status,'none');
  assert(!existsSync(pointer));
  assert(existsSync(path.join(dir,'实验/进行中/item--one/index.md')));
  assert.equal(review(id).workspace_release.state,'current');
  review(id,'returned');
  assert.equal(current().reason,'review_invalid');
  const replacement=submit('实验/进行中/item--two/index.md');
  assert.equal(review(replacement).workspace_release.state,'current');
  assert.equal(listVersions(fresh,{scope}).total,2);
});

test('nested historical data cannot be included via a bundle entry', t => {
  const {put,submit,current}=localBoard(t);
  put('实验/进行中/item--one/history/draft.md','unreviewed');
  assert.throws(()=>submit('实验/进行中/item--one/index.md'),/experimental and historical/);
  assert.equal(current().status,'none');
});
