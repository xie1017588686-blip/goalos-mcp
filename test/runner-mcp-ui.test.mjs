import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { postMessage, readBoard, waitBoard } from '../src/board.mjs';
import { stageCleanup } from '../src/cleanup.mjs';
import { loadConfig } from '../src/config.mjs';
import { claimController, parkHandoff } from '../src/handoff.mjs';
import { dispatchWorker, getWorkerStatus, stopWorker } from '../src/runner.mjs';
import { resolveRoleSkills } from '../src/skills.mjs';
import { createUiServer } from '../src/ui.mjs';
import { createFixture, lesson, scope } from './fixtures.mjs';

const cliPath = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));
const readTools = ['resource_read','workspace_map','source_read','skill_read','delivery_read','decision_history', 'handoff', 'workbench_url', 'board_read', 'return_receipts', 'board_wait', 'worker_status', 'learning_query', 'cleanup_temp_status', 'cleanup_scan'];
const writeTools = ['experiment_record','resource_update','feedback_record', 'learning_snapshot', 'record_decision','delivery_update', 'claim_controller', 'park', 'board_post', 'return_action', 'record_progress', 'dispatch_worker', 'learning_record', 'learning_trigger', 'learning_review', 'workspace_init', 'task_state', 'cleanup_temp_register', 'cleanup_stage'];

function nodeEngine(script, ...args) {
  return { command: process.execPath, argsPrefix: [script, ...args] };
}

function workerStatus(ctx, worker) {
  return getWorkerStatus(ctx, { scope, worker_id: worker.worker_id }).workers[0];
}

async function waitForReceipts(ctx, workers) {
  const expected = new Set(workers.map(worker => worker.worker_id));
  const receipts = [];
  const deadline = Date.now() + 8000;
  let since = 0;
  while (expected.size && Date.now() < deadline) {
    const batch = await waitBoard(ctx, { scope, since, timeout_sec: 0.25, poll_ms: 50 });
    for (const message of batch.messages) {
      since = message.seq;
      if (message.kind !== 'worker_done' && message.kind !== 'worker_error') continue;
      const worker = workers.find(candidate => message.text.includes('(' + candidate.worker_id + ')'));
      if (worker) {
        expected.delete(worker.worker_id);
        receipts.push(message);
      }
    }
  }
  assert.deepEqual([...expected], [], 'Workers missing terminal board receipts');
  return receipts;
}

test('dispatch enforces allowedCwds, supplies worker rules, and posts success and crash receipts', async t => {
  const fixture = createFixture(t, {
    engines: { succeed: nodeEngine('worker.mjs', 'succeed'), crash: nodeEngine('worker.mjs', 'crash') },
  });
  const ctx = fixture.openContext();
  assert.equal(ctx.config.lang, 'zh');
  const rules = 'Keep fixture output in the assigned directory.';
  writeFileSync(ctx.config.projects.sample.workerRules, rules);
  writeFileSync(path.join(fixture.projectRoot, 'worker.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "const prompt = readFileSync(0, 'utf8');",
    'console.log(prompt);',
    "if (process.argv[2] === 'crash') throw new Error('fixture crash');",
  ].join('\n'));

  const prompt = 'Reply with the assigned test output.';
  assert.throws(() => dispatchWorker(ctx, { scope, engine: 'succeed', prompt, cwd: fixture.root }), /outside allowedCwds/);
  assert.deepEqual(getWorkerStatus(ctx, { scope }).workers, []);

  for (const [engine, kind, status, exitCode] of [
    ['succeed', 'worker_done', 'completed', 0],
    ['crash', 'worker_error', 'failed', 1],
  ]) {
    const name = engine + '-worker';
    const worker = dispatchWorker(ctx, { scope, name, engine, prompt, cwd: fixture.projectRoot });
    const receipts = await waitForReceipts(ctx, [worker]);
    assert.equal(worker.status, 'running');
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].kind, kind);
    assert.equal(receipts[0].sender, name);
    assert.equal(receipts[0].sender_role, 'worker');
    assert.ok(receipts[0].text.includes('退出码 ' + exitCode));
    const result = workerStatus(ctx, worker);
    assert.equal(result.status, status);
    assert.equal(result.exit_code, exitCode);
    assert.ok(result.ended_at);
    const log = readFileSync(worker.log_path, 'utf8');
    assert.ok(log.includes('--- 项目规则 ---\n' + rules + '\n--- 项目规则结束 ---'));
    assert.ok(log.includes('--- 任务 ---\n' + prompt));
    if (exitCode === 1) assert.match(log, /Error: fixture crash/);
  }
});

for (const lang of ['zh', 'en']) {
  test(`generated claims, assignments, worker receipts and cleanup use ${lang}`, async t => {
    const fixture = createFixture(t, {
      lang,
      engines: { worker: nodeEngine('localized.mjs'), holder: nodeEngine('-e', 'setTimeout(() => {}, 5000)') },
    });
    const ctx = fixture.openContext();
    assert.equal(ctx.config.lang, lang);
    const en = lang === 'en';
    const prompt = en ? 'Review the document.' : '请复核文档。';
    writeFileSync(path.join(fixture.projectRoot, 'localized.mjs'), `import { readFileSync } from 'node:fs';
console.log(readFileSync(0, 'utf8'));
console.log('session id: fixture-session');
console.log('session id: nested-tool-session');
`);
    claimController(ctx, { scope, engine: 'worker', controller_id: 'lead', note: en ? 'Ready' : '已就绪' });
    const worker = dispatchWorker(ctx, { scope, engine: 'worker', prompt });
    await waitForReceipts(ctx, [worker]);
    assert.equal(workerStatus(ctx, worker).session_id, 'fixture-session');
    const log = readFileSync(worker.log_path, 'utf8');
    assert.match(log, en ? /Work only inside/ : /请仅在.*内工作/);
    assert.match(log, en ? /--- Task ---\nReview the document/ : /--- 任务 ---\n请复核文档/);

    const holder = dispatchWorker(ctx, { scope, engine: 'holder', prompt });
    const stopped = await stopWorker(ctx, holder);
    assert.equal(stopped.status, 'stopped');
    const folder = path.join(ctx.config.tempRoot, 'sample');
    mkdirSync(folder, { recursive: true });
    const oldFile = path.join(folder, 'old.txt');
    writeFileSync(oldFile, 'fixture');
    stageCleanup(ctx, { scope, batch_name: 'fixture', paths: [oldFile], reason: en ? 'Obsolete' : '已经过时' });
    const byKind = Object.fromEntries(readBoard(ctx, { scope }).messages.map(message => [message.kind, message.text]));
    assert.match(byKind.controller_claim, en ? /^Controller claimed by worker \(lead\): Ready$/ : /^worker（lead）已接任主控：已就绪$/);
    assert.match(byKind.dispatch, en ? /^Dispatched .* via holder\./ : /^已通过 holder 派发工位/);
    assert.match(byKind.worker_done, en ? /completed with exit code 0/ : /已完成，退出码 0/);
    assert.match(byKind.worker_stopped, en ? /was stopped by the owner/ : /已由所有者停止/);
    assert.match(byKind.cleanup, en ? /^Moved 1 item .* for review\. Reason: Obsolete/ : /^已将 1 项移至 .* 等待确认。原因：已经过时/);
  });
}

for (const exposeIsOpen of [true, false]) {
  test(`worker output and exit tolerate database teardown (isOpen exposed: ${exposeIsOpen})`, async t => {
    const fixture = createFixture(t, { engines: {
      worker: nodeEngine('closing.mjs'),
    } });
    writeFileSync(path.join(fixture.projectRoot, 'closing.mjs'), `import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const deadline = Date.now() + 4000;
while (!existsSync('release') && Date.now() < deadline) await delay(20);
console.log('session id: after-close');
`);
    const ctx = fixture.openContext();
    if (!exposeIsOpen) ctx.db = { prepare: ctx.db.prepare.bind(ctx.db) };
    const job = { scope, engine: 'worker', prompt: 'Wait for shutdown.', gpu_lock: 'shared' };
    const holder = dispatchWorker(ctx, job);
    const queued = dispatchWorker(ctx, job);
    assert.equal(queued.status, 'queued');
    const closed = once(ctx.activeProcesses.get(holder.worker_id), 'close');
    fixture.closeContext();
    writeFileSync(path.join(fixture.projectRoot, 'release'), '');
    assert.equal((await closed)[0], 0);
    const deadline = Date.now() + 2000;
    while (ctx.activeProcesses.size && Date.now() < deadline) await delay(20);
    assert.equal(ctx.activeProcesses.size, 0);
    assert.match(readFileSync(holder.log_path, 'utf8'), /session id: after-close/);
    assert.equal(existsSync(queued.log_path), false);
  });
}

test('workers sharing a gpu_lock execute serially and leave ordered receipts', async t => {
  const fixture = createFixture(t, {
    engines: { first: nodeEngine('locked.mjs', 'first'), second: nodeEngine('locked.mjs', 'second') },
  });
  const ctx = fixture.openContext();
  const timeline = path.join(fixture.projectRoot, 'timeline.txt');
  const release = path.join(fixture.projectRoot, 'release-first');
  writeFileSync(path.join(fixture.projectRoot, 'locked.mjs'), [
    "import { appendFileSync, existsSync, writeFileSync } from 'node:fs';",
    "import { setTimeout as delay } from 'node:timers/promises';",
    'const name = process.argv[2];',
    "appendFileSync('timeline.txt', name + ':start\\n');",
    "if (name === 'first') {",
    "  writeFileSync('first-started', '');",
    '  const deadline = Date.now() + 5000;',
    "  while (!existsSync('release-first')) {",
    "    if (Date.now() >= deadline) throw new Error('fixture release timed out');",
    '    await delay(20);',
    '  }',
    '}',
    "appendFileSync('timeline.txt', name + ':finish\\n');",
  ].join('\n'));

  const job = { scope, prompt: 'Run the GPU lock fixture.', gpu_lock: 'shared' };
  const first = dispatchWorker(ctx, { ...job, name: 'first', engine: 'first' });
  let second;
  let statusWhileHeld;
  let markersWhileHeld;
  try {
    second = dispatchWorker(ctx, { ...job, name: 'second', engine: 'second' });
    const deadline = Date.now() + 4000;
    while (!existsSync(path.join(fixture.projectRoot, 'first-started')) && Date.now() < deadline) await delay(20);
    markersWhileHeld = existsSync(timeline) ? readFileSync(timeline, 'utf8').trim() : '';
    statusWhileHeld = [workerStatus(ctx, first).status, workerStatus(ctx, second).status];
  } finally {
    writeFileSync(release, '');
  }
  const receipts = await waitForReceipts(ctx, [first, second]);

  assert.equal(first.status, 'running');
  assert.equal(second.status, 'queued');
  assert.deepEqual(statusWhileHeld, ['running', 'queued']);
  assert.equal(markersWhileHeld, 'first:start');
  assert.deepEqual(readFileSync(timeline, 'utf8').trim().split('\n'), ['first:start', 'first:finish', 'second:start', 'second:finish']);
  assert.deepEqual(receipts.map(message => [message.sender, message.kind]), [['first', 'worker_done'], ['second', 'worker_done']]);
  assert.equal(workerStatus(ctx, second).status, 'completed');
});

test('stopping a queued worker removes it and stopping the holder terminates it and pumps the next job', async t => {
  const fixture = createFixture(t, { engines: {
    holder: nodeEngine('stop.mjs', 'hold'), next: nodeEngine('stop.mjs', 'finish'),
  } });
  const ctx = fixture.openContext();
  const marker = path.join(fixture.projectRoot, 'running.txt');
  // A newly created file may still be empty. Publish only a complete PID.
  writeFileSync(path.join(fixture.projectRoot, 'stop.mjs'), `import { renameSync, writeFileSync } from 'node:fs';
if (process.argv[2] === 'hold') {
  writeFileSync('running.tmp', String(process.pid));
  renameSync('running.tmp', 'running.txt');
  setTimeout(() => { throw new Error('Worker should have been stopped'); }, 5000);
} else console.log('next worker finished');
`);
  const args = { scope, prompt: 'Run worker stop fixture.', gpu_lock: 'shared' };
  const holder = dispatchWorker(ctx, { ...args, engine: 'holder' });
  const child = ctx.activeProcesses.get(holder.worker_id);
  const closed = once(child, 'close');
  const skipped = dispatchWorker(ctx, { ...args, engine: 'next', name: 'skipped' });
  const next = dispatchWorker(ctx, { ...args, engine: 'next', name: 'next' });
  const deadline = Date.now() + 4000;
  while (!existsSync(marker) && Date.now() < deadline) await delay(20);
  assert.equal(Number(readFileSync(marker, 'utf8')), child.pid);
  await assert.rejects(stopWorker(ctx, { ...holder, scope: 'sample/other' }), /not found/);
  assert.equal((await stopWorker(ctx, skipped)).status, 'stopped');
  assert.equal(workerStatus(ctx, next).status, 'queued');
  const results = await Promise.all([
    stopWorker(ctx, { ...holder, reason: 'Test stop' }),
    stopWorker(ctx, { ...holder, reason: 'Duplicate stop' }),
  ]);
  assert.ok(results.every(row => row.status === 'stopped' && row.error_message === 'Test stop' && row.ended_at));
  const [code, signal] = await closed;
  assert.ok(signal || code !== 0, 'The hold process must exit before the timer finishes');
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
  await waitForReceipts(ctx, [next]);
  assert.equal(workerStatus(ctx, next).status, 'completed');
  assert.equal(workerStatus(ctx, holder).status, 'stopped');
  assert.equal(existsSync(skipped.log_path), false);
  const terminal = readBoard(ctx, { scope }).messages.filter(message => message.kind.startsWith('worker_'));
  assert.deepEqual(terminal.map(message => message.kind), ['worker_stopped', 'worker_stopped', 'worker_done']);
  assert.match(terminal[1].text, /Test stop/);
});

test('Windows command wrappers terminate as a tree or report a denied taskkill', { skip: process.platform !== 'win32' }, async t => {
  const fixture = createFixture(t);
  const wrapper = path.join(fixture.projectRoot, 'wrapped.cmd');
  const childScript = path.join(fixture.projectRoot, 'wrapped.mjs');
  const ready = path.join(fixture.projectRoot, 'wrapped.pid');
  const release = path.join(fixture.projectRoot, 'release-wrapper');
  writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "%~dp0wrapped.mjs"\r\n`);
  writeFileSync(childScript, `import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
writeFileSync('wrapped.tmp', String(process.pid));
renameSync('wrapped.tmp', 'wrapped.pid');
const deadline = Date.now() + 5000;
while (!existsSync('release-wrapper') && Date.now() < deadline) await delay(20);
`);
  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  config.engines.wrapped = { command: wrapper };
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const ctx = fixture.openContext();
  const worker = dispatchWorker(ctx, { scope, prompt: 'Test the wrapped worker.', engine: 'wrapped' });
  const child = ctx.activeProcesses.get(worker.worker_id);
  const closed = once(child, 'close');
  try {
    const deadline = Date.now() + 3000;
    while (!existsSync(ready) && Date.now() < deadline) await delay(20);
    assert.equal(existsSync(ready), true);
    const pid = Number(readFileSync(ready, 'utf8'));
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    assert.notEqual(pid, child.pid);
    let result;
    try { result = await stopWorker(ctx, worker); }
    catch (error) {
      assert.equal(error.status, 503);
      assert.equal(error.cause.cmd, `taskkill.exe /PID ${child.pid} /T /F`);
      assert.equal(error.cause.code, 1);
      assert.equal(workerStatus(ctx, worker).status, 'running');
      assert.doesNotThrow(() => process.kill(pid, 0));
      t.diagnostic('The host denied taskkill. The worker stays running until the fixture releases it.');
    }
    if (result) {
      assert.equal(result.status, 'stopped');
      await closed;
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    }
  } finally {
    writeFileSync(release, '');
    await closed;
    if (workerStatus(ctx, worker).status === 'running') await waitForReceipts(ctx, [worker]);
  }
});

function callTool(name, args) {
  return { method: 'tools/call', params: { name, arguments: args } };
}

function runStdio(fixture, flags, requests) {
  const input = requests.map((request, id) => JSON.stringify({ jsonrpc: '2.0', id, ...request })).join('\n') + '\n';
  const cli = spawnSync(process.execPath, [...process.execArgv, cliPath, '--config', fixture.configPath, ...flags], {
    cwd: fixture.root,
    env: { ...process.env, GOALOS_MODE: 'read_only' },
    input,
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
  assert.ifError(cli.error);
  assert.equal(cli.status, 0, cli.stderr);
  const replies = cli.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(replies.length, requests.length);
  return replies.map((reply, id) => {
    assert.equal(reply.jsonrpc, '2.0');
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined);
    return reply.result;
  });
}

function toolData(result) {
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.equal(result.content[0].type, 'text');
  return JSON.parse(result.content[0].text);
}

test('controller guidance is available before a task exists and survives a handoff without claiming work', t => {
  const fixture = createFixture(t);
  const init = { method: 'initialize' };
  const [started, snapshot] = runStdio(fixture, ['--controller'], [init, callTool('handoff', { scope })]);
  const { controller_brief: brief, controller, active_workers } = toolData(snapshot);
  assert.equal(controller, null);
  assert.deepEqual(active_workers, []);
  assert.ok(started.instructions.includes(brief));
  assert.match(brief, /讨论想法不等于派单/);
  assert.match(brief, /反证/);
  assert.match(brief, /只暂停依赖答案的部分/);
  assert.match(brief, /重看条件/);
  assert.match(brief, /小样试验收标准.*不同解法/);
  assert.match(brief, /证据不足记待验.*授权内补必要条件/);
  assert.match(brief, /可选改进不拦合格稿.*投入规模.*须明确授权/);
  assert.match(brief, /record_progress/);
  assert.equal(runStdio(fixture, [], [init])[0].instructions, undefined);

  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  config.skills = { useBuiltin: false };
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const [custom, fallback] = runStdio(fixture, ['--controller'], [init, callTool('handoff', { scope })]);
  assert.equal(toolData(fallback).controller_brief, null);
  assert.ok(!custom.instructions.includes(brief));
});

test('the controller fits the built-in budget alongside a short project override', t => {
  const { projectRoot, openContext } = createFixture(t);
  const folder = path.join(projectRoot, '.goalos', 'skills');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'controller.md'), 'Keep the submitted source intact.');
  const { config } = openContext();
  const rules = resolveRoleSkills(config, { role: 'controller', projectDir: projectRoot });
  assert.deepEqual(rules.sources.map(s => s.tier), ['builtin', 'project']);
  assert.ok(rules.sources.every(s => !s.truncated));
  assert.ok(rules.text.endsWith('Keep the submitted source intact.'));
  assert.ok(Buffer.byteLength(rules.text) <= 6144);
});

test('MCP stdio defaults to read-only tools and refuses controller writes', t => {
  const fixture = createFixture(t);
  const [list, claim, dispatch, handoff] = runStdio(fixture, [], [
    { method: 'tools/list' },
    callTool('claim_controller', { scope, engine: 'fixture' }),
    callTool('dispatch_worker', { scope, engine: 'fixture', prompt: 'Run fixture' }),
    callTool('handoff', { scope }),
  ]);

  assert.deepEqual(list.tools.map(tool => tool.name).sort(), [...readTools].sort());
  assert.ok(list.tools.every(tool => tool.annotations.readOnlyHint === true));
  for (const refused of [claim, dispatch]) {
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /requires controller mode/);
  }
  const state = toolData(handoff);
  assert.equal(state.status, 'unclaimed');
  assert.equal(state.board_head_seq, 0);
  assert.deepEqual(state.active_workers, []);
});

test('MCP stdio controller mode exposes controller tools and executes board and learning calls', t => {
  const fixture = createFixture(t);
  const [list, claim, post, board, record, query] = runStdio(fixture, ['--controller'], [
    { method: 'tools/list' },
    callTool('claim_controller', { scope, engine: 'fixture', controller_id: 'controller-fixture' }),
    callTool('board_post', { scope, text: 'Note over MCP' }),
    callTool('board_read', { scope }),
    callTool('learning_record', { scope, role: 'executor', ...lesson }),
    callTool('learning_query', { scope, role: 'executor', query: 'completion receipt' }),
  ]);

  assert.deepEqual(list.tools.map(tool => tool.name).sort(), [...readTools, ...writeTools, 'experiment_read','feedback_read','learning_history', 'task_files'].sort());
  for (const tool of list.tools) assert.equal(tool.annotations.readOnlyHint, readTools.includes(tool.name) || ['experiment_read','feedback_read','learning_history','task_files'].includes(tool.name));
  const claimed = toolData(claim);
  assert.equal(claimed.claimed, true);
  assert.equal(claimed.controller.controller_id, 'controller-fixture');
  const posted = toolData(post);
  const feed = toolData(board);
  assert.equal(feed.head_seq, posted.seq);
  assert.deepEqual(feed.messages.map(message => message.kind), ['controller_claim', 'note']);
  assert.equal(feed.messages[0].seq, claimed.board_head_seq);
  assert.equal(feed.messages[1].text, 'Note over MCP');
  const saved = toolData(record);
  assert.equal(saved.status, 'recorded');
  const matches = toolData(query);
  assert.equal(matches.count, 1);
  assert.equal(matches.items[0].pattern, saved.item.pattern);
  assert.equal(matches.items[0].verified_status, 'unverified');
});

async function ui(t, ctx, options) {
  const { server, url } = await createUiServer(ctx, { ...options, host: '0.0.0.0', port: 0 });
  assert.equal(server.address().address, '127.0.0.1');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return (route, init) => fetch(url + route, { signal: AbortSignal.timeout(5000), ...init });
}

async function readToken(fetchRoute, lang = 'zh-CN') {
  const response = await fetchRoute('/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/html\b/);
  const html = await response.text();
  assert.ok(html.includes(`<html lang="${lang}"`));
  const match = html.match(/<meta name="goalos-token" content="([0-9a-f]{64})">/);
  assert.ok(match, 'Missing per-server token');
  return match[1];
}

test('UI serves assets and snapshots and gates owner notes by token and read-only mode', async t => {
  const ctx = createFixture(t).openContext();
  const event = postMessage(ctx, { scope, text: 'Visible on the workbench' });
  const fetchRoute = await ui(t, ctx);
  const token = await readToken(fetchRoute);
  for (const [route, type] of [['/style.css', 'text/css'], ['/app.js', 'text/javascript']]) {
    const asset = await fetchRoute(route);
    assert.equal(asset.status, 200);
    assert.ok(asset.headers.get('content-type').startsWith(type));
    assert.ok((await asset.text()).length);
  }
  const snapshot = await (await fetchRoute('/api/snapshot')).json();
  assert.deepEqual(snapshot.projects.map(({ id, root, overview, sections }) => ({ id, root, overview, sections })), [{
    id: 'sample', root: ctx.config.projects.sample.root, overview: ctx.config.projects.sample.docs, sections: [],
  }]);
  assert.equal(snapshot.head_seq, event.seq);
  assert.equal(snapshot.messages[0].text, 'Visible on the workbench');
  assert.equal(snapshot.read_only, false);

  const init = { method: 'POST', body: JSON.stringify({ scope, text: 'Owner feedback' }) };
  const route = '/api/board/post';
  assert.equal((await fetchRoute(route, init)).status, 403);
  assert.equal((await fetchRoute(route, { ...init, headers: { 'X-GoalOS-Token': 'wrong' } })).status, 403);
  assert.equal((await fetchRoute(route, { ...init, headers: { 'X-GoalOS-Token': token } })).status, 200);
  const note = readBoard(ctx, { scope }).messages.at(-1);
  assert.deepEqual([note.sender, note.sender_role, note.kind, note.text], ['owner', 'owner', 'owner_note', 'Owner feedback']);

  const readOnly = await ui(t, ctx, { readOnly: true });
  const readOnlyToken = await readToken(readOnly);
  assert.notEqual(readOnlyToken, token);
  assert.equal((await readOnly(route, { ...init, headers: { 'X-GoalOS-Token': readOnlyToken } })).status, 405);
  assert.equal((await readOnly('/api/worker/forbidden/stop', init)).status, 405);
  assert.equal((await (await readOnly('/api/snapshot')).json()).read_only, true);
  assert.equal((await fetchRoute('/', { method: 'POST' })).status, 405);
});

test('UI filesystem confines sections, blocks sensitive paths and links, and caps previews', async t => {
  const fixture = createFixture(t);
  const project = fixture.projectRoot;
  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  config.projects.sample.sections = [{ id: 'docs', label: 'Docs', path: 'sample/docs' }];
  writeFileSync(fixture.configPath, JSON.stringify(config));
  mkdirSync(path.join(project, 'docs'));
  mkdirSync(path.join(project, '.git'));
  writeFileSync(path.join(project, 'README.md'), '# Sample\n');
  const markdown = '## Introduction\n\n# **Inside** the section\n\nA **short** [summary](README.md).\n\n- [x] Set up\n- [X] Review\n- [ ] Sign off\n```md\n- [x] Example\n```\n';
  writeFileSync(path.join(project, 'docs', 'notes.md'), markdown);
  writeFileSync(path.join(project, 'docs', '.env.local'), 'fixture');
  writeFileSync(path.join(project, 'sample.key'), 'fixture');
  writeFileSync(path.join(project, 'big.log'), '');
  truncateSync(path.join(project, 'big.log'), 20 * 1024 * 1024 + 1);
  symlinkSync(fixture.root, path.join(project, 'outside'), 'junction');

  const fetchRoute = await ui(t, fixture.openContext());
  const fs = (action, file = '', section = '', raw = false) => fetchRoute(`/api/fs/${action}?${new URLSearchParams({
    project: 'sample', section, path: file, raw: raw ? '1' : '0',
  })}`);
  const names = await (await fs('list')).json();
  assert.deepEqual(names.entries.map(item => item.name), ['docs', 'big.log', 'README.md']);
  assert.deepEqual((await (await fs('list', '', 'docs')).json()).entries, [{
    name: 'notes.md', type: 'file', title: 'Inside the section', excerpt: 'A short summary.',
    progress: { done: 2, total: 3, pct: 67 },
  }]);
  const note = await (await fs('read', 'notes.md', 'docs')).json();
  assert.equal(note.text, markdown);
  assert.equal(note.absolute_path, path.join(project, 'docs', 'notes.md'));
  assert.equal(await (await fs('read', 'README.md', '', true)).text(), '# Sample\n');
  const ctx = fixture.openContext();
  const publicFile = postMessage(ctx, { scope, text: 'Example file', artifact_path: path.join(project, 'README.md') });
  const blockedFile = postMessage(ctx, { scope, text: 'Blocked file', artifact_path: path.join(project, 'sample.key') });
  const artifact = await fetchRoute(`/api/artifact/${publicFile.artifact_id}`);
  assert.equal(artifact.headers.get('content-security-policy'), "sandbox; default-src 'none'");
  assert.equal(await artifact.text(), '# Sample\n');
  assert.equal((await fetchRoute(`/api/artifact/${blockedFile.artifact_id}`)).status, 403);
  for (const file of ['../config.json', '..\\config.json', 'outside/config.json', 'docs/.env.local', 'sample.key', '.git']) {
    assert.equal((await fs('read', file)).status, 403, file);
    assert.equal((await fs('read', file, '', true)).status, 403, file);
  }
  assert.equal((await fs('list', '..')).status, 403);
  assert.equal((await fs('read', '../README.md', 'docs')).status, 403);
  assert.equal((await fs('read', 'big.log')).status, 413);
  assert.equal((await fs('read', 'big.log', '', true)).status, 413);
});

function postJson(fetchRoute, route, body, token) {
  return fetchRoute(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { 'X-GoalOS-Token': token }) },
    body: JSON.stringify(body),
  });
}

test('UI writes Markdown and JSON atomically and gates all editing by token, path and read-only mode', async t => {
  const fixture = createFixture(t);
  symlinkSync(fixture.root, path.join(fixture.projectRoot, 'outside'), 'junction');
  const ctx = fixture.openContext();
  const fetchRoute = await ui(t, ctx);
  const token = await readToken(fetchRoute);
  const routes = ['/api/fs/write', '/api/fs/toggle-checkbox', '/api/project/sections'];
  const data = { project: 'sample', path: 'tasks/first.md', content: '# 初稿\n', create: true };
  for (const route of routes) {
    assert.equal((await postJson(fetchRoute, route, data)).status, 403);
    assert.equal((await postJson(fetchRoute, route, data, 'wrong')).status, 403);
    assert.equal((await fetchRoute(route)).status, 405);
  }
  assert.equal((await postJson(fetchRoute, routes[0], data, token)).status, 200);
  const file = path.join(fixture.projectRoot, data.path);
  assert.equal(readFileSync(file, 'utf8'), data.content);
  assert.equal((await postJson(fetchRoute, routes[0], { ...data, content: 'overwrite' }, token)).status, 409);
  const edit = { ...data, create: false, content: '# 修订稿\n' };
  assert.equal((await postJson(fetchRoute, routes[0], edit, token)).status, 200);
  assert.equal(readFileSync(file, 'utf8'), edit.content);
  assert.equal((await postJson(fetchRoute, routes[0], { ...edit, version: 'stale' }, token)).status, 409);
  assert.equal((await postJson(fetchRoute, routes[0], { ...data, path: 'tasks/meta.json', content: '{}' }, token)).status, 200);
  for (const denied of ['task.js', '../escaped.md', '..\\escaped.md', 'tasks/../other.md', 'outside/escape.md',
    '/absolute.md', 'key.key', 'keys/secret-notes.md', '.env.md', 'AUTH.JSON']) {
    assert.equal((await postJson(fetchRoute, routes[0], { ...data, path: denied }, token)).status, 403, denied);
  }
  assert.equal(existsSync(path.join(fixture.root, 'escape.md')), false);
  assert.equal(readFileSync(file, 'utf8'), edit.content);

  ctx.config.ui.readOnly = true;
  const reader = await ui(t, ctx, { readOnly: false });
  const readerToken = await readToken(reader);
  for (const route of routes) {
    assert.equal((await postJson(reader, route, data, readerToken)).status, 405);
  }
});

test('UI toggles Markdown checkboxes, preserves line endings, and sends project progress over SSE', async t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const fetchRoute = await ui(t, ctx);
  const token = await readToken(fetchRoute);
  const post = (route, body) => postJson(fetchRoute, '/api/' + route, { project: 'sample', ...body }, token);
  assert.equal((await post('project/sections', { sections: [
    { id: 'tasks', label: '任务', view: 'files', path: 'tasks', createDir: true },
    { id: 'nested', label: '子目录', view: 'files', path: 'tasks/nested', createDir: true },
  ] })).status, 200);
  const stream = await uiEvents(fetchRoute);
  try {
    const before = await stream.next();
    assert.deepEqual(before.projects[0].progress, { done: 0, total: 0, pct: 0 });
    const file = { section: 'tasks', path: 'nested/checklist.md' };
    const content = '\uFEFF# 验收\r\n\r\n  - [ ] 从这里开始\r\n* [X] 核对\r\n1. [ ] 交付\r\n';
    const created = await post('fs/write', { ...file, content, create: true });
    assert.equal(created.status, 200);
    const createdEvent = await stream.next();
    assert.equal(createdEvent.head_seq, before.head_seq);
    assert.deepEqual(createdEvent.projects[0].progress, { done: 1, total: 3, pct: 33 });
    const data = await (await post('fs/toggle-checkbox', { ...file, line_index: 2, checked: true })).json();
    assert.deepEqual(data, {
      ok: true, content: content.replace('- [ ]', '- [x]'), progress: { done: 2, total: 3, pct: 67 },
    });
    const toggled = await stream.next();
    assert.deepEqual(toggled.projects[0].progress, data.progress);
    assert.equal(toggled.projects[0].files_revision, createdEvent.projects[0].files_revision + 1);
    const unchecked = await (await post('fs/toggle-checkbox', { ...file, line_index: 3, checked: false })).json();
    assert.deepEqual(unchecked.progress, { done: 1, total: 3, pct: 33 });
    assert.match(unchecked.content, /\* \[ \] 核对/);
    assert.equal((await post('fs/toggle-checkbox', { ...file, line_index: 0, checked: true })).status, 409);
    assert.equal((await post('fs/toggle-checkbox', { ...file, line_index: -1, checked: true })).status, 400);
    assert.equal((await post('fs/toggle-checkbox', { ...file, path: '../other.md', line_index: 0, checked: true })).status, 403);
  } finally { await stream.close(); }
});

test('UI validates and persists ordered sections while preserving the rest of the config', async t => {
  const fixture = createFixture(t, { lang: 'en' });
  symlinkSync(fixture.root, path.join(fixture.projectRoot, 'linked'), 'junction');
  const ctx = fixture.openContext();
  const fetchRoute = await ui(t, ctx);
  const token = await readToken(fetchRoute, 'en');
  const post = sections => postJson(fetchRoute, '/api/project/sections', { project: 'sample', sections }, token);
  const entry = { id: 'new-gallery', label: '  Gallery  ', path: 'assets/previews', view: 'gallery', createDir: true };
  const before = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  for (const invalid of [{ id: 'bad/id' }, { label: ' ' }, { view: 'other' }]) {
    assert.equal((await post([{ ...entry, ...invalid }])).status, 400);
  }
  assert.equal((await post([entry, entry])).status, 400);
  for (const denied of ['.', '../breakout', '..\\breakout', fixture.root, 'linked/stepped-out', '.env/private']) {
    assert.equal((await post([entry, { ...entry, id: 'second', path: denied }])).status, 403, denied);
  }
  assert.equal(existsSync(path.join(fixture.projectRoot, entry.path)), false);
  const second = { id: 'docs', label: 'Documents', path: 'docs', view: 'files' };
  assert.equal((await post([entry, second])).status, 200);
  assert.equal(existsSync(path.join(fixture.projectRoot, entry.path)), true);
  const html = await (await fetchRoute('/')).text();
  assert.match(html, /<html lang="en"/);
  const snapshot = await (await fetchRoute('/api/snapshot')).json();
  assert.equal(snapshot.lang, 'en');
  assert.deepEqual(snapshot.projects[0].sections, loadConfig(fixture.configPath).projects.sample.sections);
  assert.deepEqual(JSON.parse(readFileSync(fixture.configPath, 'utf8')), {
    ...before, projects: { ...before.projects, sample: { ...before.projects.sample, sections: [
      { id: entry.id, label: 'Gallery', path: 'sample/assets/previews', view: 'gallery' },
      { ...second, path: 'sample/docs' },
    ] } },
  });
  assert.equal((await post([{ ...second, label: 'Renamed' }, entry])).status, 200);
  assert.deepEqual(loadConfig(fixture.configPath).projects.sample.sections.map(section => section.label), ['Renamed', 'Gallery']);
  assert.equal((await post([])).status, 200);
  assert.deepEqual(loadConfig(fixture.configPath).projects.sample.sections, []);
  ctx.config.configPath = path.join(fixture.root, 'absent.json');
  assert.equal((await post([entry])).status, 200);
  assert.equal(ctx.config.projects.sample.sections[0].id, entry.id);
  assert.equal(existsSync(ctx.config.configPath), false);
});

async function uiEvents(fetchRoute) {
  const response = await fetchRoute('/api/events');
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function nextSnapshot() {
    while (!buffer.includes('\n\n')) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      buffer += decoder.decode(value, { stream: true });
    }
    const boundary = buffer.indexOf('\n\n');
    const event = buffer.slice(0, boundary);
    buffer = buffer.slice(boundary + 2);
    assert.match(event, /^event: snapshot\ndata: /);
    return JSON.parse(event.split('\ndata: ')[1]);
  }
  return { next: nextSnapshot, close: () => reader.cancel() };
}

test('UI event stream updates for a park note without a new board message', async t => {
  const ctx = createFixture(t).openContext();
  const fetchRoute = await ui(t, ctx);
  const stream = await uiEvents(fetchRoute);
  try {
    const before = await stream.next();
    assert.deepEqual(before.park_notes, []);
    parkHandoff(ctx, { scope, reason: 'Resume the fixture' });
    const after = await stream.next();
    assert.equal(after.head_seq, before.head_seq);
    assert.equal(after.park_notes[0].reason, 'Resume the fixture');
  } finally { await stream.close(); }
});

test('snapshot and SSE expose running and queued time with the latest meaningful worker output', async t => {
  const fixture = createFixture(t, { engines: { worker: nodeEngine('live.mjs') } });
  const marker = path.join(fixture.projectRoot, 'advance');
  writeFileSync(path.join(fixture.projectRoot, 'live.mjs'), `import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
console.log('准备就绪');
const deadline = Date.now() + 7000;
while (!existsSync('advance') && Date.now() < deadline) await delay(20);
console.log('\\x1b[32m' + '已完成预览'.repeat(30) + '\\x1b[0m');
console.log('session id: local-fixture');
console.log(' ');
await delay(2500);
`);
  const ctx = fixture.openContext();
  const fetchRoute = await ui(t, ctx);
  const job = { scope, engine: 'worker', prompt: '开始预览。', gpu_lock: 'shared' };
  const running = dispatchWorker(ctx, job);
  const queued = dispatchWorker(ctx, job);
  const started = new Date(Date.now() - 3000).toISOString();
  ctx.db.prepare('UPDATE workers SET started_at = ?').run(started);
  const stream = await uiEvents(fetchRoute);
  try {
    const snap = await (await fetchRoute('/api/snapshot')).json();
    const runningRow = snap.workers.find(worker => worker.worker_id === running.worker_id);
    const queuedRow = snap.workers.find(worker => worker.worker_id === queued.worker_id);
    assert.equal(runningRow.status, 'running');
    assert.ok(runningRow.elapsed_sec >= 3);
    assert.equal(queuedRow.status, 'queued');
    assert.ok(queuedRow.elapsed_sec >= 3);
    assert.equal(queuedRow.latest_line, '');
    let before = await stream.next();
    while (before.workers[0].latest_line !== '准备就绪') before = await stream.next();
    writeFileSync(marker, '');
    let after = await stream.next();
    while (!after.workers[0].latest_line.startsWith('已完成预览')) after = await stream.next();
    assert.equal(after.workers[0].latest_line.length, 140);
    assert.equal(after.workers[0].status, 'running');
    assert.ok(after.workers[0].elapsed_sec >= runningRow.elapsed_sec);
  } finally {
    await stream.close();
    await stopWorker(ctx, queued);
    await stopWorker(ctx, running);
  }
});

test('controller CLI serves its live worker log and stop action while MCP stays on stdout', async t => {
  const fixture = createFixture(t, { engines: { worker: nodeEngine('-e', 'console.log("worker ready"); setTimeout(() => {}, 5000);') } });
  const child = spawn(process.execPath, [...process.execArgv, cliPath, '--config', fixture.configPath, '--controller', '--ui', '--port', '0'], {
    stdio: 'pipe', windowsHide: true,
  });
  const closed = once(child, 'close');
  const timeout = AbortSignal.timeout(8000);
  const { createInterface } = await import('node:readline');
  const out = createInterface({ input: child.stdout });
  const err = createInterface({ input: child.stderr });
  try {
    let url;
    while (!url) {
      const [line] = await once(err, 'line', { signal: timeout });
      if (line.startsWith('{')) ({ url } = JSON.parse(line));
    }
    const fetchRoute = (route, init) => fetch(url + route, { signal: timeout, ...init });
    const addressReply = once(out, 'line', { signal: timeout });
    child.stdin.write(JSON.stringify({ id: 0, ...callTool('workbench_url', {}) }) + '\n');
    const [address] = await addressReply;
    assert.equal(toolData(JSON.parse(address).result).url, new URL(url).href);
    const token = await readToken(fetchRoute);
    const reply = once(out, 'line', { signal: timeout });
    child.stdin.write(JSON.stringify({ id: 1, ...callTool('dispatch_worker', { scope, engine: 'worker', prompt: 'Wait for the stop endpoint' }) }) + '\n');
    const [line] = await reply;
    const worker = toolData(JSON.parse(line).result);
    const log = `/api/worker/${worker.worker_id}/log?tail=1`;
    let ready;
    while (!ready && !timeout.aborted) {
      const response = await fetchRoute(log);
      ready = response.ok && (await response.json()).lines[0] === 'worker ready';
      if (!ready) await delay(25);
    }
    assert.equal(ready, true);
    const stop = `/api/worker/${worker.worker_id}/stop`;
    const init = { method: 'POST', body: JSON.stringify({ scope }) };
    assert.equal((await fetchRoute(stop, init)).status, 403);
    const response = await fetchRoute(stop, { ...init, headers: { 'X-GoalOS-Token': token } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'stopped');
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
});

test('UI server source stays below 350 lines', () => {
  const source = readFileSync(new URL('../src/ui/server.mjs', import.meta.url), 'utf8');
  const lineCount = source.replace(/\r?\n$/, '').split(/\r?\n/).length;
  assert.ok(lineCount < 350, 'Expected fewer than 350 lines, found ' + lineCount);
});

test('demo smoke exits successfully with an ephemeral local UI', () => {
  const script = fileURLToPath(new URL('../scripts/demo-ui.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--smoke'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^OK\s*$/);
});
