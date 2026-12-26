import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { postMessage, readBoard, waitBoard } from '../src/board.mjs';
import { scanCleanup, stageCleanup } from '../src/cleanup.mjs';
import { assertAllowedCwd, ensureRuntimeLayout, loadConfig } from '../src/config.mjs';
import { claimController, parkHandoff, readHandoff } from '../src/handoff.mjs';
import { queryLearning, recordLearning } from '../src/learning.mjs';
import { createFixture, lesson, scope } from './fixtures.mjs';

function addActiveWorker(ctx, { id, logPath, status = 'running', workerScope = scope }) {
  ctx.db.prepare(
    'INSERT INTO workers (worker_id, scope, name, engine, cwd, status, log_path, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, workerScope, id, 'fixture', ctx.config.projects.sample.root, status, logPath, new Date().toISOString());
}

test('config resolves workspace paths, enforces allowedCwds, and creates four runtime buckets', t => {
  const fixture = createFixture(t);
  const config = loadConfig(fixture.configPath);
  const project = config.projects.sample;
  assert.equal(config.workspaceRoot, fixture.root);
  assert.equal(config.runtimeRoot, path.join(fixture.root, 'runtime'));
  assert.equal(config.tempRoot, path.join(config.runtimeRoot, 'temp'));
  assert.equal(config.trashRoot, path.join(config.runtimeRoot, 'trash'));
  assert.deepEqual(project.allowedCwds, [fixture.projectRoot]);
  assert.equal(project.overview, project.docs);
  assert.deepEqual(project.sections, []);
  assert.equal(fs.existsSync(config.runtimeRoot), false);

  ensureRuntimeLayout(config);
  assert.deepEqual(fs.readdirSync(config.runtimeRoot, { withFileTypes: true }).map(entry => {
    assert.ok(entry.isDirectory(), entry.name);
    return entry.name;
  }).sort(), ['archive', 'learning', 'projects', 'state']);

  ensureRuntimeLayout(config, 'sample');
  assert.deepEqual(fs.readdirSync(config.runtimeRoot).sort(), ['archive', 'learning', 'projects', 'state']);
  assert.deepEqual(fs.readdirSync(path.join(config.runtimeRoot, 'projects', 'sample')).sort(), ['artifacts', 'logs', 'notes']);
  assert.equal(fs.existsSync(config.tempRoot), false);
  assert.equal(fs.existsSync(config.trashRoot), false);

  const nestedCwd = path.join(project.root, 'nested');
  const siblingCwd = path.join(fixture.root, 'sample-neighbor');
  fs.mkdirSync(nestedCwd);
  fs.mkdirSync(siblingCwd);
  assert.equal(assertAllowedCwd(project), project.root);
  assert.equal(assertAllowedCwd(project, nestedCwd), nestedCwd);
  assert.throws(() => assertAllowedCwd(project, siblingCwd), /outside allowedCwds/);
});

test('config resolves overviews and sections and rejects invalid ids, escapes, and symlinked ancestors', t => {
  const fixture = createFixture(t);
  const raw = JSON.parse(fs.readFileSync(fixture.configPath, 'utf8'));
  const entry = raw.projects.sample;
  const load = () => {
    fs.writeFileSync(fixture.configPath, JSON.stringify(raw));
    return loadConfig(fixture.configPath).projects.sample;
  };
  entry.allowedCwds = ['extra'];
  entry.overview = 'sample/README.md';
  const valid = { id: 'preview-1', label: 'Previews', path: 'extra/images', view: 'gallery' };
  entry.sections = [valid, { id: 'docs', label: 'Notes', path: 'sample/docs' }];
  const project = load();
  assert.equal(project.overview, path.join(fixture.projectRoot, 'README.md'));
  assert.deepEqual(project.sections, [
    { ...valid, path: path.join(fixture.root, 'extra', 'images') },
    { id: 'docs', label: 'Notes', path: path.join(fixture.projectRoot, 'docs') },
  ]);
  fs.mkdirSync(path.join(fixture.projectRoot, 'folder'));
  fs.writeFileSync(path.join(fixture.projectRoot, 'readme.md'), '# Sample\n');
  entry.overview = 'sample/folder';
  assert.throws(load, /overview must point to a file/);
  entry.sections.push({ id: 'file', label: 'Not a dir', path: 'sample/readme.md' });
  entry.overview = 'sample/readme.md';
  assert.throws(load, /Section "file" must point to a directory/);
  entry.sections.pop();
  entry.overview = 'other/README.md';
  assert.throws(load, /overview path is outside/);
  delete entry.overview;
  entry.docs = 'other/README.md';
  assert.equal(load().overview, path.join(fixture.root, 'other', 'README.md'));

  for (const id of ['Bad', 'invalid/slash', '-first', 'a'.repeat(42)]) {
    entry.sections = [{ ...valid, id }];
    assert.throws(load, /section id/);
  }
  entry.sections = [valid, valid];
  assert.throws(load, /duplicate section id/);
  for (const target of ['sample/../outside', 'sample-neighbor/assets', 'sample', 'extra']) {
    entry.sections = [{ ...valid, path: target }];
    assert.throws(load, /Section .* path is outside/);
  }
  fs.symlinkSync(fixture.root, path.join(fixture.projectRoot, 'outside'), 'junction');
  entry.sections = [{ ...valid, path: 'sample/outside/not-created' }];
  assert.throws(load, /Section .* path is outside/);
});

test('handoff reports project rules and active workers, and parks one deterministic note', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const project = ctx.config.projects.sample;
  fs.writeFileSync(project.docs, 'Project documentation');
  fs.writeFileSync(project.workerRules, 'Project rules for workers');

  const initial = readHandoff(ctx, { scope });
  assert.equal(initial.status, 'unclaimed');
  assert.equal(initial.controller, null);
  assert.deepEqual(initial.project_rules, {
    project: 'sample',
    root: fixture.projectRoot,
    docs: { path: path.join(fixture.projectRoot, 'docs.md'), exists: true },
    playbook: { path: path.join(fixture.projectRoot, 'playbook.md'), exists: false },
    workerRules: { path: path.join(fixture.projectRoot, 'worker-rules.md'), exists: true },
    allowedCwds: [fixture.projectRoot],
  });

  const first = claimController(ctx, { scope, engine: ' fixture ', controller_id: ' first ', note: ' hello ' });
  assert.equal(first.claimed, true);
  assert.equal(first.previous_controller, null);
  assert.equal(first.warning, null);
  assert.equal(first.controller.controller_id, 'first');
  assert.equal(first.controller.engine, 'fixture');
  assert.equal(first.controller.note, 'hello');

  const reason = 'Pause for review';
  const parked = parkHandoff(ctx, { scope, controller_id: 'first', reason: '  Pause\n for   review ' });
  const noteText = fs.readFileSync(parked.note_file, 'utf8');
  const note = JSON.parse(noteText);
  const expectedId = createHash('sha256').update(scope + '\n' + reason).digest('hex');
  const notesDir = path.join(ctx.config.runtimeRoot, 'projects', 'sample', 'notes');
  assert.deepEqual(parked, {
    status: 'parked', id: expectedId, scope, reason, note_file: path.join(notesDir, expectedId + '.json'),
  });
  assert.deepEqual(note, { id: expectedId, scope, controller_id: 'first', reason, created_at: note.created_at });
  assert.ok(Number.isFinite(Date.parse(note.created_at)));

  addActiveWorker(ctx, { id: 'running-worker', logPath: path.join(fixture.root, 'running.log') });
  addActiveWorker(ctx, { id: 'queued-worker', logPath: path.join(fixture.root, 'queued.log'), status: 'queued' });
  const second = claimController(ctx, { scope, engine: 'fixture', controller_id: 'second' });
  assert.equal(second.status, 'workers_active');
  assert.match(second.warning, /已有 2 个工位正在运行或排队/);
  assert.deepEqual(second.previous_controller, first.controller);
  assert.equal(second.controller.controller_id, 'second');
  assert.deepEqual(second.active_workers.map(worker => worker.status).sort(), ['queued', 'running']);

  assert.deepEqual(parkHandoff(ctx, { scope, controller_id: 'second', reason }), parked);
  assert.equal(fs.readFileSync(parked.note_file, 'utf8'), noteText);
  assert.deepEqual(fs.readdirSync(notesDir), [expectedId + '.json']);
  const final = readHandoff(ctx, { scope });
  assert.deepEqual(final.parked.map(row => ({ ...row })), [{
    id: expectedId, controller_id: 'first', reason, created_at: note.created_at,
  }]);
  assert.deepEqual(final.active_workers, second.active_workers);
  assert.equal(final.board_head_seq, second.board_head_seq);
  assert.throws(() => parkHandoff(ctx, { scope, reason: '   ' }), /non-empty "reason"/);
});

test('board paginates one scope and joins registered artifacts to their messages', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const artifactPath = path.join(fixture.projectRoot, 'report.txt');
  const artifactBytes = Buffer.from('Completed report\n');
  fs.writeFileSync(artifactPath, artifactBytes);

  const first = postMessage(ctx, { scope, text: 'First note' });
  const other = postMessage(ctx, { scope: 'sample/other', text: 'Different scope' });
  const artifact = postMessage(ctx, {
    scope, text: ' Report ready ', artifact_path: artifactPath, artifact_caption: 'Summary', artifact_kind: 'report',
  });
  const last = postMessage(ctx, { scope, text: 'Last note' });
  assert.ok(first.seq < other.seq && other.seq < artifact.seq && artifact.seq < last.seq);
  assert.equal(first.artifact_id, null);
  assert.match(artifact.artifact_id, /^art_[a-f0-9]{16}$/);

  const firstPage = readBoard(ctx, { scope, limit: 1 });
  assert.equal(firstPage.head_seq, last.seq);
  assert.deepEqual(firstPage.messages.map(message => message.seq), [first.seq]);
  const secondPage = readBoard(ctx, { scope, since: firstPage.messages[0].seq, limit: 1 });
  assert.equal(secondPage.since, first.seq);
  assert.deepEqual(secondPage.messages.map(message => message.seq), [artifact.seq]);
  const [message] = secondPage.messages;
  assert.equal(message.artifact_id, artifact.artifact_id);
  assert.equal(message.artifact_path, artifactPath);
  assert.equal(message.artifact_sha256, createHash('sha256').update(artifactBytes).digest('hex'));
  assert.equal(message.artifact_caption, 'Summary');
  assert.equal(message.artifact_kind, 'report');
  assert.equal(message.text, 'Report ready');
  assert.deepEqual(readBoard(ctx, { scope, since: artifact.seq }).messages.map(row => row.seq), [last.seq]);
  assert.deepEqual(readBoard(ctx, { scope, since: last.seq }).messages, []);
});

test('board wait returns existing events immediately and distinguishes idle from active timeouts', async t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const posted = postMessage(ctx, { scope, text: 'Already on the board' });
  const pending = waitBoard(ctx, { scope, timeout_sec: 0.1 });
  const nextTurn = Symbol('next turn');
  const immediate = await Promise.race([pending, setImmediate(nextTurn)]);
  const events = await pending;
  assert.equal(immediate, events);
  assert.equal(events.status, 'events');
  assert.deepEqual(events.messages.map(message => message.seq), [posted.seq]);

  const waiting = waitBoard(ctx, { scope, since: posted.seq, timeout_sec: 1, poll_ms: 50 });
  const followUp = postMessage(ctx, { scope, text: 'Posted during the wait' });
  const update = await waiting;
  assert.equal(update.status, 'events');
  assert.deepEqual(update.messages.map(message => message.seq), [followUp.seq]);

  const idle = await waitBoard(ctx, { scope, since: followUp.seq, timeout_sec: 0.1, poll_ms: 50 });
  assert.deepEqual(idle, {
    status: 'idle', scope, since: followUp.seq, head_seq: followUp.seq, active_workers: [], messages: [],
  });

  addActiveWorker(ctx, { id: 'waiting-worker', logPath: path.join(fixture.root, 'waiting.log') });
  const active = await waitBoard(ctx, { scope, since: followUp.seq, timeout_sec: 0.1, poll_ms: 50 });
  assert.equal(active.status, 'still_running');
  assert.equal(active.head_seq, followUp.seq);
  assert.deepEqual(active.messages, []);
  assert.deepEqual(active.active_workers.map(worker => [worker.worker_id, worker.status]), [['waiting-worker', 'running']]);
});

test('learning requires a pattern and six fields, merges by project and role, and filters snapshots', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const input = { scope, role: 'executor', ...lesson };
  for (const field of Object.keys(lesson)) {
    for (const invalid of [undefined, ' \n ']) {
      assert.throws(() => recordLearning(ctx, { ...input, [field]: invalid }), { message: 'learning_record requires non-empty "' + field + '".' });
    }
  }
  assert.equal(queryLearning(ctx).count, 0);

  const first = recordLearning(ctx, input);
  const snapshotPath = path.join(ctx.config.runtimeRoot, 'learning', 'sample.json');
  assert.equal(first.status, 'recorded');
  assert.equal(first.merged, false);
  assert.equal(first.item.hit_count, 1);
  assert.equal(first.item.verified_status, 'unverified');
  assert.equal(first.snapshot_path, snapshotPath);
  assert.equal(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')).items[0].verified_status, 'unverified');

  const revised = {
    when_it_happens: 'When a worker reports completion',
    bad_example: 'Rely on a dispatch response',
    good_example: 'Read the updated receipt',
    check_how: 'Match the receipt to the worker ID',
    scope_limit: 'Applies to local worker runs',
    evidence_path: 'notes/updated-receipt.md',
  };
  const merged = recordLearning(ctx, { ...input, ...revised, verified_status: 'verified' });
  assert.equal(merged.merged, true);
  assert.equal(merged.item.id, first.item.id);
  assert.equal(merged.item.hit_count, 2);
  assert.equal(merged.item.verified_status, 'verified');
  for (const [field, value] of Object.entries(revised)) assert.equal(merged.item[field], value, field);

  const verifier = recordLearning(ctx, { ...input, role: 'verifier' });
  const common = recordLearning(ctx, { ...lesson, project: 'common', role: 'all' });
  assert.equal(verifier.item.hit_count, 1);
  assert.equal(common.item.hit_count, 1);
  recordLearning(ctx, { ...input, pattern: 'Write a progress note' });

  const filtered = queryLearning(ctx, { scope, role: 'executor', query: 'updated receipt', include_common: false });
  assert.equal(filtered.project, 'sample');
  assert.equal(filtered.count, 1);
  assert.equal(filtered.items[0].role, 'executor');
  assert.equal(filtered.items[0].hit_count, 2);
  const includeCommon = queryLearning(ctx, { project: 'sample', role: 'executor', query: lesson.pattern });
  assert.deepEqual(includeCommon.items.map(row => [row.project, row.role]), [['sample', 'executor'], ['common', 'all']]);
  assert.equal(queryLearning(ctx, { project: 'sample', limit: 1 }).count, 1);

  const expectedSnapshot = queryLearning(ctx, { project: 'sample', include_common: false, include_meta: true });
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  assert.equal(snapshot.project, 'sample');
  assert.equal(snapshot.count, 3);
  const byKey = (a, b) => (a.role + '/' + a.pattern).localeCompare(b.role + '/' + b.pattern);
  assert.deepEqual(snapshot.items.sort(byKey), expectedSnapshot.items.map(({ id, project_name, ...row }) => row).sort(byKey));
});

test('cleanup protects active logs and stages obsolete files with a reversible manifest', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const { runtimeRoot, tempRoot, trashRoot } = ctx.config;
  ensureRuntimeLayout(ctx.config, 'sample');
  const projectRuntime = path.join(runtimeRoot, 'projects', 'sample');
  const logs = path.join(projectRuntime, 'logs');
  const activeLog = path.join(logs, 'active.log');
  const oldLog = path.join(logs, 'obsolete.log');
  const tempDir = path.join(tempRoot, 'sample');
  const oldTemp = path.join(tempDir, 'obsolete.tmp');
  const stateDir = path.join(runtimeRoot, 'state');
  const learningDir = path.join(runtimeRoot, 'learning');
  const note = path.join(projectRuntime, 'notes', 'keep.md');
  const traversal = [logs, '..', 'notes', 'keep.md'].join(path.sep);
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(activeLog, 'Still working');
  fs.writeFileSync(oldLog, 'Completed work');
  fs.writeFileSync(oldTemp, 'Temporary work');
  fs.writeFileSync(note, 'Keep this note');
  const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(oldLog, oldDate, oldDate);
  fs.utimesSync(oldTemp, oldDate, oldDate);
  addActiveWorker(ctx, { id: 'active-worker', logPath: activeLog, workerScope: 'sample/parallel' });

  const scan = scanCleanup(ctx, { scope, older_than_hours: 1 });
  assert.equal(scan.trash_root, trashRoot);
  assert.deepEqual(scan.candidates.map(item => item.path).sort(), [oldLog, oldTemp].sort());
  assert.deepEqual(scan.protected.map(item => item.path), [activeLog]);
  assert.match(scan.protected[0].reason, /运行中或排队中的工位/);

  const batch = { scope, batch_name: 'test-batch', reason: ' Remove obsolete test output ' };
  assert.throws(() => stageCleanup(ctx, { ...batch, paths: [activeLog] }), /仍由活动工位使用/);
  for (const forbidden of [stateDir, learningDir, traversal]) {
    assert.throws(() => stageCleanup(ctx, { ...batch, paths: [oldLog, forbidden] }), /允许清理的目录内/);
    assert.equal(fs.readFileSync(oldLog, 'utf8'), 'Completed work');
  }
  assert.equal(fs.existsSync(trashRoot), false);

  const rename = fs.renameSync;
  const mockedRename = t.mock.method(fs, 'renameSync', (source, destination) => {
    if (source === oldTemp) throw Object.assign(new Error('Simulated cross-device rename'), { code: 'EXDEV' });
    return rename(source, destination);
  });
  syncBuiltinESMExports();
  let staged;
  try {
    staged = stageCleanup(ctx, { ...batch, paths: [oldLog, oldTemp] });
  } finally {
    mockedRename.mock.restore();
    syncBuiltinESMExports();
  }

  const batchDir = path.join(trashRoot, batch.batch_name);
  assert.equal(staged.status, 'staged_to_trash');
  assert.equal(staged.batch_dir, batchDir);
  assert.equal(staged.moved_count, 2);
  assert.deepEqual(staged.items, [oldLog, oldTemp].map(originalPath => ({
    original_path: originalPath, staged_path: path.join(batchDir, path.basename(originalPath)),
  })));
  assert.equal(path.dirname(staged.manifest_path), path.join(runtimeRoot, 'archive'));
  const manifest = JSON.parse(fs.readFileSync(staged.manifest_path, 'utf8'));
  assert.equal(manifest.batch_name, batch.batch_name);
  assert.equal(manifest.scope, scope);
  assert.equal(manifest.reason, batch.reason.trim());
  assert.deepEqual(manifest.items, staged.items);
  for (const [index, item] of manifest.items.entries()) {
    const content = ['Completed work', 'Temporary work'][index];
    assert.equal(fs.existsSync(item.original_path), false);
    assert.equal(fs.readFileSync(item.staged_path, 'utf8'), content);
    fs.renameSync(item.staged_path, item.original_path);
    assert.equal(fs.readFileSync(item.original_path, 'utf8'), content);
  }
  assert.equal(fs.readFileSync(activeLog, 'utf8'), 'Still working');
  assert.equal(fs.readFileSync(note, 'utf8'), 'Keep this note');
  assert.equal(readBoard(ctx, { scope }).messages.at(-1).kind, 'cleanup');
});
