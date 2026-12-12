import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createFixture } from './fixtures.mjs';
import { bindWorkerReturn } from '../src/worker-returns.mjs';
import { postMessage, postWorkerMessage } from '../src/board.mjs';
import { readHandoff, claimController } from '../src/handoff.mjs';
import { setTaskLifecycle } from '../src/task-lifecycle.mjs';
import {
  archiveVersion, listVersions, publishCurrent, readCurrent, readPublished, restoreVersion,
} from '../src/deliverables.mjs';

function setup(t) {
  const fixture = createFixture(t, {lang:'en'});
  const tasks = ['first', 'second'].map(name => path.join(fixture.projectRoot, 'docs', 'tasks', name));
  for (const dir of tasks) {
    mkdirSync(path.join(dir, 'report'), {recursive:true});
    writeFileSync(path.join(dir, 'board.md'), '# Project board\n');
  }
  const config = JSON.parse(readFileSync(fixture.configPath));
  config.boardRoutes = tasks.map(taskDirectory => ({taskDirectory}));
  config.autoLearn = {enabled:false};
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const ctx = fixture.openContext();
  function prepare(dir) {
    const board = path.join(dir, 'board.md');
    const {scope} = readHandoff(ctx, {keyword:path.basename(dir)});
    const workerId = 'wrk_' + path.basename(dir);
    claimController(ctx, {scope, engine:'test', controller_id:'lead'});
    const now = new Date().toISOString();
    ctx.db.prepare(`INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at,ended_at)
      VALUES (?,?,'writer','test',?,'completed','',?,?)`).run(workerId, scope, dir, now, now);
    const token = bindWorkerReturn(ctx, {scope, workerId, sourceBoard:board, notifyOrigin:false});
    const submit = (artifact_path, content) => {
      if (artifact_path !== undefined) writeFileSync(path.join(dir, artifact_path), content);
      return postWorkerMessage(ctx, token, {scope, kind:'submission', text:'Original for review.', artifact_path}).submission_id;
    };
    const review = (submission_id, review_outcome) => postMessage(ctx,
      {scope, kind:'review', submission_id, review_outcome, text:'Checked this original.'});
    const accept = (...args) => {
      const submission = submit(...args);
      review(submission, 'accepted');
      return submission;
    };
    const publish = (submission_ids, expected_version = null) =>
      publishCurrent(ctx, {scope, submission_ids, expected_version});
    return {scope, dir, board, submit, review, accept, publish};
  }
  const first = prepare(tasks[0]);
  return {ctx, ...first, second: prepare(tasks[1])};
}

test('the checked set switches together, with relative references, pagination, and an independent restored copy', async t => {
  const {ctx, scope, dir, accept, publish} = setup(t);
  const oldBytes = Buffer.alloc(2 * 1024 * 1024, 17);
  const text = '💧样本\n[figure](figure.bin)\n' + '正文'.repeat(50000);
  const draft = accept('report/note.md', text);
  const figure = accept('report/figure.bin', oldBytes);
  assert.equal(readCurrent(ctx, {scope}).status, 'none');
  const first = publish([draft, figure]);
  assert.equal(first.status, 'current');
  const pointer = path.join(dir, 'CURRENT.md');
  const previous = readFileSync(pointer, 'utf8');
  for (const file of first.files) assert.ok(previous.includes(file.path));
  const page = {scope, version:first.version, path:first.files[0].path, limit:2};
  assert.equal(readPublished(ctx, page).text, '💧样');
  assert.equal(readPublished(ctx, {...page, offset:2}).text, '本\n');
  assert.equal(readPublished(ctx, {...page, offset:2}).next_offset, 4);
  assert.equal(readPublished(ctx, {...page, offset:200000}).next_offset, null);
  assert.throws(() => readPublished(ctx, {...page, path: first.files[1].path}), /verified/);
  assert.throws(() => readPublished(ctx, {...page, path: 'report/note.md'}), /verified/);
  assert.throws(() => readPublished(ctx, {...page, limit:999999}), /page size/);
  await assert.rejects(archiveVersion(ctx, page), /historical/);
  const next = accept('report/note.md', 'Updated');
  assert.equal(readCurrent(ctx, {scope}).reason, 'source_changed');
  assert.throws(() => readPublished(ctx, page), /verified/);
  assert.throws(() => publish([draft, figure], first.version), /fingerprint/);
  assert.throws(() => publish([next, figure]), /expected_version/);
  assert.equal(readFileSync(pointer, 'utf8'), previous);
  const second = publish([next, figure], first.version);
  assert.equal(second.status, 'current');
  assert.throws(() => readPublished(ctx, page), /verified/);
  assert.equal(readFileSync(path.join(dir, first.files[0].path), 'utf8'), text);
  assert.equal(readFileSync(path.join(dir, second.files[0].path), 'utf8'), 'Updated');
  const archived = await archiveVersion(ctx, page);
  assert.ok(archived.stored_bytes < archived.original_bytes);
  assert.equal(archived.originals_retained, true);
  // Restoration only depends on the checked archive, not surviving historical copies.
  rmSync(path.join(dir, first.files[0].path));
  const restored = await restoreVersion(ctx, page);
  assert.equal(readFileSync(path.join(dir, restored.files[0].path), 'utf8'), text);
  assert.deepEqual(readFileSync(path.join(dir, restored.files[1].path)), oldBytes);
  assert.equal(readCurrent(ctx, {scope}).version, second.version);
  assert.equal(listVersions(ctx, {scope, limit:1}).next_offset, 1);
  assert.equal(listVersions(ctx, {scope, limit:1, offset:1}).versions[0].version, first.version);
  assert.deepEqual(listVersions(ctx, {scope}).versions.map(v => [v.status, v.archived, v.restored]),
    [['current', false, false], ['history', true, true]]);
  await assert.rejects(restoreVersion(ctx, page), /already/);
});

test('rejects conflicting, unsigned, paused and unrelated material without changing CURRENT', t => {
  const {ctx, scope, dir, accept, submit, review, publish, second} = setup(t);
  const valid = accept('report.txt', 'signed');
  const todo = submit('pending.txt', 'not reviewed');
  const other = second.accept('report.txt', 'another original');
  assert.throws(() => publish([valid, todo]), /approval/);
  assert.throws(() => publish([other]), /approval/);
  assert.throws(() => publish([accept()]), /approval/);
  assert.throws(() => publish([valid, valid]), /duplicate/);
  mkdirSync(path.join(dir, 'paused'));
  assert.throws(() => publish([accept('paused/test.md', 'experiment')]), /approval/);
  setTaskLifecycle(ctx, {scope, state:'blocked'});
  assert.throws(() => publish([valid]), /blocked/);
  setTaskLifecycle(ctx, {scope, state:'active'});
  const pointer = path.join(dir, 'CURRENT.md');
  assert.equal(existsSync(pointer), false);
  writeFileSync(pointer, 'Existing handoff');
  assert.throws(() => publish([valid]), /Conflicting/);
  assert.equal(readCurrent(ctx, {scope}).reason, 'pointer_conflict');
  assert.equal(readFileSync(pointer, 'utf8'), 'Existing handoff');
  renameSync(pointer, pointer + '.old');
  const current = publish([valid]);
  assert.equal(current.status, 'current');
  review(valid, 'returned');
  assert.equal(readCurrent(ctx, {scope}).reason, 'review_invalid');
  assert.throws(() => publish([valid], current.version), /approval/);
});

test('a modified or linked frozen file cannot be opened, nor can a revoked controller publish', t => {
  const {ctx, scope, dir, accept, publish} = setup(t);
  const accepted = accept('report.md', 'original');
  const {files, version} = publish([accepted]);
  const file = path.join(dir, files[0].path);
  linkSync(file, path.join(dir, 'linked.md'));
  assert.equal(readCurrent(ctx, {scope}).reason, 'snapshot_changed');
  rmSync(path.join(dir, 'linked.md'));
  appendFileSync(file, 'tampered');
  assert.equal(readCurrent(ctx, {scope}).reason, 'snapshot_changed');
  assert.throws(() => readPublished(ctx, {scope, version, path:files[0].path}), /verified/);
  ctx.db.prepare('DELETE FROM controllers WHERE scope=?').run(scope);
  assert.throws(() => publish([accepted], version), /claim/);
});

test('gzip with different bytes cannot restore or replace existing documents', async t => {
  const {ctx, scope, dir, accept, publish} = setup(t);
  const first = publish([accept('draft.txt', 'first')]);
  const second = publish([accept('draft.txt', 'second')], first.version);
  const request = {scope, version:first.version};
  const {files} = await archiveVersion(ctx, request);
  const archive = path.join(dir, files[0].path);
  writeFileSync(archive, (await import('node:zlib')).gzipSync('false'));
  await assert.rejects(restoreVersion(ctx, request), /fingerprint/);
  assert.equal(existsSync(path.join(dir, 'deliveries', 'restored', first.version)), false);
  assert.equal(readCurrent(ctx, {scope}).version, second.version);
  assert.equal(readFileSync(path.join(dir, 'draft.txt'), 'utf8'), 'second');
});

test('old approvals outside the last hundred remain traceable after a noisy handoff', t => {
  const {ctx, scope, dir, board, submit, accept, publish} = setup(t);
  const first = accept('a.md', 'first signed document');
  const second = accept('b.md', 'second signed document');
  appendFileSync(board, 'Progress report. Nothing approved here.\n'.repeat(10000));
  for (let i = 0; i < 101; i++) submit('unapproved.txt', 'revision ' + i);
  claimController(ctx, {scope, engine:'test', controller_id:'next'});
  const result = publish([first, second]);
  assert.equal(result.status, 'current');
  assert.deepEqual(result.files.map(f => f.source), ['a.md','b.md']);
  // Even a syntactically valid replacement hash in Markdown must still agree
  // with the immutable submission ID in the runtime receipt.
  const content = readFileSync(board, 'utf8').replace(/<!-- goalos:post ([\w-]+) -->/, (_, encoded) => {
    const data = JSON.parse(Buffer.from(encoded, 'base64url'));
    data.artifact_sha256 = result.files[1].sha256;
    return '<!-- goalos:post ' + Buffer.from(JSON.stringify(data)).toString('base64url') + ' -->';
  });
  writeFileSync(board, content);
  writeFileSync(path.join(dir, 'a.md'), 'second signed document');
  assert.equal(readCurrent(ctx, {scope}).reason, 'review_invalid');
  assert.throws(() => publish([first, second], result.version), /approval/);
});

test('an archive in flight cannot be completed by a replaced lead', async t => {
  const {ctx, scope, accept, publish} = setup(t);
  const {version} = publish([accept('first.md', 'original first')]);
  publish([accept('second.md', 'original second')], version);
  const pending = archiveVersion(ctx, {scope, version});
  claimController(ctx, {scope, engine:'test', controller_id:'successor'});
  await assert.rejects(pending, /controller changed/);
  assert.equal(listVersions(ctx, {scope}).versions[1].archived, false);
  assert.equal((await archiveVersion(ctx, {scope, version})).status, 'archived');
});

test('an active hold follows the seat through promotion and blocks current and done without hiding earlier evidence', async t=>{
  const {ctx,scope,dir,accept,publish}=setup(t);
  const {recordProgress}=await import('../src/board.mjs');
  const {recordDecision,readSource}=await import('../src/navigation.mjs');
  writeFileSync(path.join(dir,'process.md'),'# Log');
  const id=accept('ready.md','Prepared for review');
  const {controller}=claimController(ctx,{scope,member_worker_id:'wrk_first'});
  recordProgress(ctx,{scope,sender:'writer',phase:'waiting',text:'Awaiting release authority.'});
  assert.throws(()=>publish([id]),/waiting/);
  recordProgress(ctx,{scope,sender:'verifier',phase:'recovered',text:'Ready.\nAcceptance change: Release now.'},{worker:true});
  assert.throws(()=>publish([id]),/waiting/);
  const view=readHandoff(ctx,{scope});
  assert.equal(view.continuity.criteria,null);
  assert.equal(view.snapshot.checkpoint.phase,'waiting');
  recordProgress(ctx,{scope,sender:'writer',phase:'recovered',text:'Release granted.'});
  const version=publish([id]).version;
  const {sha256}=readSource(ctx,{scope,document:'process.md'});
  const args={scope,state:'done',controller_id:controller.controller_id,expected_revision:0,goal:'Release',
    acceptance:'Review',remaining:'None',next_action:'Archive', evidence:[{sha256,document:'process.md',anchor:'Release granted.'}]};
  assert.equal(recordDecision(ctx,args).state,'done');
  setTaskLifecycle(ctx,{scope,state:'blocked'});
  const blocked=readHandoff(ctx,{scope}).snapshot;
  assert.equal(blocked.statement.stale,true);
  assert.equal(blocked.current.version,version);
  assert.throws(()=>recordDecision(ctx,{...args,expected_revision:1}),/hold/);
});
