import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createContext } from '../src/db.mjs';
import { registerTempRecovery, previewTempRecoveryOnDisk, restoreTempRecovery, runTempRecovery } from '../src/temp-recovery.mjs';
import { setTaskLifecycle } from '../src/task-lifecycle.mjs';
import { discoverWorkspace } from '../src/workspace.mjs';

const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));
const childEnv = { ...process.env, GOALOS_CODEX_QUEUE: '1', CODEX_THREAD_ID: '' };
delete childEnv.GOALOS_WORKER_RETURN_PROOF;
delete childEnv.GOALOS_WATCH_LEASE;

function arrange(t) {
  const parent = realpathSync.native(process.env.GOALOS_TEST_TEMP_BASE || tmpdir());
  const root = mkdtempSync(path.join(parent, 'goalos-temp-recovery-'));
  const workspace = path.join(root, 'workspace');
  const sourceRoot = path.join(root, 'temporary');
  const trashRoot = path.join(root, 'review-bin');
  const taskDirectory = 'sample/docs/tasks/closeout';
  for (const dir of [path.join(workspace, taskDirectory), sourceRoot, trashRoot]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(workspace, taskDirectory, 'board.md'), '# Work order\n');
  const configPath = path.join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify({
    lang: 'en', workspaceRoot: workspace, runtimeRoot: path.join(workspace, 'runtime'),
    boardRoutes: [{ taskDirectory }],
  }));
  const policy = mode => writeFileSync(path.join(root, 'temp-recovery.json'), JSON.stringify({ sourceRoot, trashRoot, mode }));
  policy('dry-run');
  const ctx = createContext(configPath);
  const scope = discoverWorkspace(ctx.config).flatMap(project => project.tasks)[0].scope;
  const claim = 'closed-task-test';
  const claimedAt = new Date().toISOString();
  ctx.db.prepare("INSERT INTO controllers VALUES(?,?,?,'',?)").run(scope, claim, 'codex', claimedAt);
  ctx.localLeases = new Map([[scope, { controllerId: claim, claimedAt }]]);
  t.after(() => {
    ctx.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  });

  function directory(name) {
    const target = path.join(sourceRoot, name);
    mkdirSync(target);
    writeFileSync(path.join(target, 'generated.txt'), 'isolated fixture\n');
    return target;
  }
  const list = () => previewTempRecoveryOnDisk(configPath, scope).entries;
  const register = (directory, options = {}) => registerTempRecovery(ctx, { scope, directory, disposable: true, ...options });
  return { ctx, scope, configPath, root, sourceRoot, trashRoot, policy, directory, list, register };
}

test('registration is idempotent and preview keeps files still; a move can be restored without collisions', t => {
  const f = arrange(t);
  const source = f.directory('case-a');
  const entry = f.register(source);
  assert.equal(f.register(source).id, entry.id);
  assert.equal(f.list()[0].preview, 'task_not_finished');
  setTaskLifecycle(f.ctx, { scope: f.scope, state: 'done' });
  assert.equal(f.list()[0].preview, 'ready_to_move');
  assert.deepEqual(runTempRecovery(f.ctx), { mode: 'dry-run', action: 'no_move' });
  assert.equal(readFileSync(path.join(source, 'generated.txt'), 'utf8'), 'isolated fixture\n');
  f.policy('move');
  assert.equal(runTempRecovery(f.ctx).action, 'moved');
  assert.equal(runTempRecovery(f.ctx).action, 'no_registered_directory');
  const moved = f.list()[0];
  assert.equal(existsSync(source), false);
  assert.ok(moved.destination.startsWith(f.trashRoot + path.sep));
  assert.equal(readFileSync(path.join(moved.destination, 'generated.txt'), 'utf8'), 'isolated fixture\n');
  mkdirSync(source);
  assert.throws(() => restoreTempRecovery(f.ctx, moved.id), /restore_path_or_identity_changed/);
  assert.ok(existsSync(moved.destination));
  rmdirSync(source);
  const restore = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning',cli,'--config',f.configPath,
    'cleanup-temp-restore',moved.id], { encoding:'utf8',timeout:16000,env:childEnv,windowsHide:true });
  assert.equal(restore.status, 0, restore.stderr);
  assert.equal(JSON.parse(restore.stdout).state, 'restored');
  assert.equal(readFileSync(path.join(source, 'generated.txt'), 'utf8'), 'isolated fixture\n');
  assert.throws(() => restoreTempRecovery(f.ctx, moved.id), /registration_not_moved/);
  f.policy('off');
  assert.equal(f.list()[0].state, 'restored');
  assert.throws(() => f.register(source), /temp_recovery_disabled/);
});

test('skip unsafe paths, reparse points, active references, known evidence, hold and later edits', t => {
  const f = arrange(t);
  const source = f.directory('safe');
  assert.throws(() => f.register(f.sourceRoot), /exact_task_directory/);
  assert.throws(() => f.register(f.root), /exact_task_directory/);
  assert.throws(() => f.register(f.sourceRoot + path.sep + 'other' + path.sep + '..' + path.sep + 'safe'), /unsafe_path_component/);
  assert.throws(() => f.register(path.join(source,'sub')), /exact_task_directory/);
  assert.throws(() => f.register(source, { disposable: false }), /confirm_disposable/);
  const target = f.directory('link-target');
  symlinkSync(target, path.join(source, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.register(source), /reparse_point|unsupported_file_or_link/);
  rmSync(path.join(source, 'link'));
  const reserved = f.register(source);
  const held = f.directory('retained');
  assert.equal(f.register(held, { disposable: false, retain_reason: 'Only copy' }).state, 'held');
  const later = f.directory('later');
  f.register(later, { keep_until: '2999-01-01T00:00:00Z' });
  assert.equal(f.list().find(row => row.source === later).preview, 'keep_until_not_reached');
  setTaskLifecycle(f.ctx, { scope: f.scope, state: 'archived' });
  f.ctx.db.prepare("INSERT INTO task_meta(scope,state,depends_on,updated_at) VALUES(?,'active',?,?)")
    .run('dependent/task', JSON.stringify([f.scope]), new Date().toISOString());
  assert.equal(f.list().find(row => row.id === reserved.id).preview, 'active_task_dependency');
  f.ctx.db.prepare("UPDATE task_meta SET state='done' WHERE scope='dependent/task'").run();
  f.ctx.db.prepare("INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at) VALUES(?,?,?,?,?,'running',?,?)")
    .run('test-worker', 'another/task', 'runner', 'test', source, path.join(f.root, 'test.log'), new Date().toISOString());
  assert.equal(f.list().find(row => row.id === reserved.id).preview, 'active_worker_reference');
  f.ctx.db.prepare("UPDATE workers SET status='completed' WHERE worker_id='test-worker'").run();
  f.ctx.db.prepare("INSERT INTO artifacts(artifact_id,scope,kind,path,created_at) VALUES(?,?,?,?,?)")
    .run('proof', 'another/task', 'file', path.join(source, 'generated.txt'), new Date().toISOString());
  assert.equal(f.list().find(row => row.id === reserved.id).preview, 'registered_artifact_or_evidence');
  f.ctx.db.prepare("DELETE FROM artifacts WHERE artifact_id='proof'").run();
  writeFileSync(path.join(source, 'generated.txt'), 'changed while still in use\n');
  assert.equal(f.list().find(row => row.id === reserved.id).preview, 'source_changed_since_registration');
  f.policy('move');
  assert.equal(runTempRecovery(f.ctx).action, 'skipped');
  assert.ok(existsSync(source));
  assert.equal(f.list().find(row => row.id === reserved.id).last_error, 'source_changed_since_registration');
});

function git(cwd, ...args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8', timeout: 8000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('Git worktrees are moved and restored by Git with their metadata intact', { timeout: 90000 }, t => {
  const f = arrange(t);
  const repo = path.join(f.root, 'repo');
  mkdirSync(repo);
  git(repo, 'init');
  git(repo, 'config', 'user.name', 'Isolated fixture');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(path.join(repo, 'tracked.txt'), 'preserved\n');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'Fixture baseline');
  const head = git(repo, 'rev-parse', 'HEAD');
  const linked = path.join(f.sourceRoot, 'linked');
  git(repo, 'worktree', 'add', '--detach', linked, head);
  assert.throws(() => f.register(linked), /git_commit_not_preserved/);
  git(repo, 'update-ref', 'refs/remotes/proof/saved', head);
  writeFileSync(path.join(linked, 'unique.txt'), 'unique\n');
  assert.throws(() => f.register(linked), /git_has_changes_or_untracked_files/);
  rmSync(path.join(linked, 'unique.txt'));
  const entry = f.register(linked);
  setTaskLifecycle(f.ctx, { scope: f.scope, state: 'done' });
  f.policy('move');
  assert.equal(runTempRecovery(f.ctx).action, 'moved');
  const moved = f.list().find(row => row.id === entry.id);
  assert.equal(git(moved.destination, 'rev-parse', 'HEAD'), head);
  assert.ok(git(repo, 'worktree', 'list', '--porcelain').includes(moved.destination.replaceAll('\\', '/')));
  assert.equal(git(moved.destination, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching'),
    '', `Expected a clean worktree after moving to a ${moved.destination.length}-character path`);
  assert.equal(restoreTempRecovery(f.ctx, entry.id).state, 'restored');
  assert.equal(git(linked, 'rev-parse', 'HEAD'), head);
  assert.ok(git(repo, 'worktree', 'list', '--porcelain').includes(linked.replaceAll('\\', '/')));
});

function readMcp(configPath, messages, controller = true) {
  const args = ['--disable-warning=ExperimentalWarning', cli, '--config', configPath];
  if (controller) args.push('--controller');
  const input = messages.map((message, index) => JSON.stringify({ jsonrpc: '2.0', id: index+1, ...message })).join('\n') + '\n';
  const child = spawnSync(process.execPath, args, { input, encoding: 'utf8', timeout: 18000, env: childEnv, windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout.trim().split('\n').map(line => JSON.parse(line).result);
}

test('the normal MCP closeout and existing watcher can automatically process an isolated entry', { timeout: 90000 }, async t => {
  const f = arrange(t);
  const source = f.directory('watcher-case');
  const call = (name, args) => ({ method:'tools/call', params:{ name, arguments:{ scope:f.scope, ...args } } });
  const denied = readMcp(f.configPath, [call('cleanup_temp_register', { directory:source, disposable:true })], false);
  assert.ok(denied[0].isError);
  const replies = readMcp(f.configPath, [
    call('claim_controller', { engine:'codex' }),
    call('cleanup_temp_register', { directory:source, disposable:true }),
    call('task_state', { state:'done' }),
  ]);
  assert.equal(replies[1].isError, undefined, replies[1].content[0].text);
  const id = JSON.parse(replies[1].content[0].text).id;
  const preview = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning',cli,'--config',f.configPath,
    'cleanup-temp-preview',f.scope], { encoding:'utf8',timeout:16000,env:childEnv,windowsHide:true });
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(JSON.parse(preview.stdout).entries.some(row => row.id === id && row.preview === 'ready_to_move'));
  assert.ok(existsSync(source));
  f.policy('move');
  const watcher = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',cli,'--config',f.configPath,'watch-board'],
    { env:childEnv,windowsHide:true,stdio:['ignore','pipe','pipe'] });
  let diagnostics = '';
  watcher.stderr.setEncoding('utf8').on('data', value => { diagnostics += value; });
  watcher.stdout.resume();
  try {
    // The filesystem rename is observable before the journal transaction
    // commits. Check both pieces within the original sixteen-second window.
    for (let i=0;i<160;i++) {
      if (!existsSync(source) && f.list().find(row => row.id===id)?.state==='moved') break;
      await delay(100);
    }
    assert.ok(!existsSync(source));
    const moved = f.list().find(row => row.id===id);
    assert.equal(moved.state,'moved',diagnostics);
    assert.ok(existsSync(moved.destination));
  } finally {
    const exit = once(watcher,'exit');
    watcher.kill();
    await exit;
  }
});

test('an interrupted committed filesystem move is reconciled once and never repeated', { timeout: 75000 }, t => {
  const f = arrange(t);
  const source = f.directory('completed-before-crash');
  const { id } = f.register(source);
  const day = mkdirSync(path.join(f.trashRoot, '2026-01-01')) ?? path.join(f.trashRoot, '2026-01-01');
  const parent = path.join(day, f.scope.replace('/', '--') + '--' + id);
  mkdirSync(parent);
  const destination = path.join(parent, path.basename(source));
  f.ctx.db.prepare("UPDATE temp_recovery SET state='moving',destination=?,updated_at=0 WHERE id=?").run(destination,id);
  renameSync(source, destination);
  f.policy('move');
  assert.equal(runTempRecovery(f.ctx).action,'reconciled');
  const [moved] = f.list();
  assert.equal(moved.state, 'moved', moved.last_error);
  assert.equal(runTempRecovery(f.ctx).action,'no_registered_directory');
  assert.equal(existsSync(source),false);
  assert.equal(readFileSync(path.join(destination,'generated.txt'),'utf8'),'isolated fixture\n');
});
