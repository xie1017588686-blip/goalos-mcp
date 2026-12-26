import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { actOnReturn, recordProgress, postMessage, postWorkerMessage, readBoard, readReturnReceipts, sendBoardReturns } from '../src/board.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { dispatchWorker, getWorkerStatus } from '../src/runner.mjs';
import { attachChat, bindWorkerReturn, chatForScope, codexQueueHost } from '../src/worker-returns.mjs';
import { getToolCatalog } from '../src/mcp.mjs';
import { panelSnapshot, readCollaboration } from '../src/ui/collaboration-data.mjs';
import { readActivity } from '../src/task-activity.mjs';
import { createFixture } from './fixtures.mjs';

const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));
const opening = '# Board\r\n\r\n@writer earlier dispatch with **Markdown**\r\n';
const original = '原单第 4 步交稿。\n\n- **逐字保留**\n- [原件](draft.md)\n';
const document = '# 原件\n\n验证材料。\n';
const sendScript = `
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  fs.writeFileSync('draft.md', ${JSON.stringify(document)});
  const scope = process.env.GOALOS_SCOPE;
  const submission = { scope, kind: 'submission', text: ${JSON.stringify(original)}, artifact_path: 'draft.md' };
  const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const requests = [
    { jsonrpc: '2.0', id: 0, method: 'initialize' },
    call(1, 'board_post', { ...submission, worker_id: 'wrk_spoof' }),
    call(2, 'board_post', { ...submission, artifact_path: '../outside.md' }),
    call(3, 'board_post', submission),
    call(4, 'board_post', submission),
    call(5, 'return_action', { scope, action: 'receive' }),
  ];
  const reply = spawnSync(process.execPath, ['--experimental-sqlite', ${JSON.stringify(cli)}, '--controller'], {
    input: requests.map(r => JSON.stringify(r)).join('\\n') + '\\n', encoding: 'utf8', windowsHide: true,
  });
  if (reply.status !== 0) throw new Error(reply.stderr);
  fs.writeFileSync('worker-mcp.json', reply.stdout);
  setTimeout(() => {}, 1700);
`;

function setup(t) {
  const fixture = createFixture(t, { lang: 'en', engines: {
    writer: { command: process.execPath, argsPrefix: ['-e', sendScript] },
    exit: { command: process.execPath, argsPrefix: ['-e', ''] },
  } });
  const ctx = fixture.openContext();
  const dir = path.join(fixture.projectRoot, 'docs', 'tasks', 'returns');
  const other = path.join(path.dirname(dir), 'other');
  mkdirSync(dir, { recursive: true });
  mkdirSync(other);
  const board = path.join(dir, 'board.md');
  writeFileSync(board, opening);
  writeFileSync(path.join(other, 'board.md'), '# Another task\n');
  writeFileSync(path.join(path.dirname(dir), 'outside.md'), 'outside worker scope');
  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  config.boardRoutes = [{ taskDirectory: dir }, { taskDirectory: other }];
  // Board claims reload this file. The fake writer would overwrite draft.md if selected as the learner.
  config.autoLearn = { enabled: false };
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const { scope } = readHandoff(ctx, { keyword: 'returns' });
  const otherScope = readHandoff(ctx, { keyword: 'other' }).scope;
  return { fixture, ctx, dir, board, scope, otherScope };
}

async function until(read) {
  for (let i = 0; i < 160; i++) {
    const value = read();
    if (value) return value;
    await delay(50);
  }
  throw new Error('Expected state did not appear.');
}

const launch = (ctx, scope, extra = {}) => dispatchWorker(ctx, {
  scope, name: 'writer', engine: 'writer', prompt: 'Deliver the existing step 4 Markdown.', ...extra,
});
const find = (ctx, scope) => readReturnReceipts(ctx, { scope }).receipts[0];

function reviewFixture(t) {
  const { ctx, dir, board, scope } = setup(t);
  claimController(ctx, { scope, engine: 'test', controller_id: 'lead' });
  const workerId = 'wrk_review';
  const now = new Date().toISOString();
  ctx.db.prepare(`INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at,ended_at)
    VALUES (?,?,'writer','test',?,'completed','',?,?)`).run(workerId, scope, dir, now, now);
  const proof = bindWorkerReturn(ctx, { scope, workerId, sourceBoard: board, notifyOrigin: false });
  const submit = artifact_path => postWorkerMessage(ctx, proof,
    { scope, kind: 'submission', text: 'Submitted for review.', artifact_path }).submission_id;
  const review = (submission_id, review_outcome, text = 'Reviewed.') => postMessage(ctx,
    { scope, kind: 'review', submission_id, review_outcome, text });
  const receipts = getToolCatalog().find(tool => tool.name === 'return_receipts');
  const inspect = submission_id => receipts.run(ctx, { scope, submission_id }).receipts[0];
  return { ctx, dir, board, scope, submit, review, inspect };
}

test('receipt and review stay separate when an original changes before a decision', async t => {
  const { ctx, dir, scope, board, submit, review, inspect } = reviewFixture(t);
  const file = path.join(dir, 'draft.md');
  writeFileSync(file, 'A');
  const id = submit('draft.md');
  await actOnReturn(ctx, { scope, submission_id: id, action: 'receive' });
  assert.equal(inspect(id).artifact_status, 'match');
  assert.equal(inspect().artifact_status, undefined);
  const previous = readFileSync(board, 'utf8');
  writeFileSync(file, 'B');
  assert.equal(inspect(id).artifact_status, 'changed');
  assert.throws(() => review(id, 'accepted'), /changed/);
  assert.throws(() => review(id, undefined, 'Review｜accepted｜Read original.'), /changed/);
  assert.throws(() => review(id, undefined, '主控验收｜通过｜《draft.md》'), /changed/);
  unlinkSync(file);
  assert.equal(inspect(id).artifact_status, 'missing');
  assert.throws(() => review(id, 'accepted'), /missing/);
  assert.equal(readFileSync(board, 'utf8'), previous);
  assert.ok(inspect(id).received_at);
  review(id, undefined, 'Please locate the missing file.');
  review(id, 'returned');
  assert.equal(inspect(id).reviews.length, 2);
});

test('the overview follows the reviewed bytes and preserves the original verdict across a handoff', t => {
  const { ctx, dir, scope, submit, review, inspect } = reviewFixture(t);
  writeFileSync(path.join(dir, 'brief.md'), '# Plan\n1. [ ] Deliver `draft.md`\n');
  const file = path.join(dir, 'draft.md');
  function check(state, completed, integrity) {
    const item = readHandoff(ctx, { scope });
    assert.equal(item.learning_state.latest_run, null, 'Review must leave the test draft under fixture control.');
    item.activity = readActivity(ctx, item);
    item.collaboration = readCollaboration(ctx, item);
    const panel = panelSnapshot(item, 'overview');
    const { checklistSteps, completion } = panel.collaboration.overview;
    assert.equal(checklistSteps[0].state, state);
    assert.equal(checklistSteps[0].integrity, integrity);
    assert.equal(panel.activity.outputs.find(o => o.file === 'draft.md').state, state);
    assert.deepEqual([completion.completed, completion.total], [completed, 1]);
  }
  writeFileSync(file, 'Due on June 20.');
  const first = submit('draft.md');
  review(first, 'accepted');
  check('accepted', 1, 'match');
  writeFileSync(file, 'Due on June 30.');
  claimController(ctx, { scope, engine: 'test', controller_id: 'next' });
  check('recheck', 0, 'changed');
  assert.equal(inspect(first).reviews[0].review_outcome, 'accepted');
  unlinkSync(file);
  check('missing', 0);
  writeFileSync(file, 'Due on June 20.');
  check('accepted', 1, 'match');
  writeFileSync(file, 'Due on June 30.');
  const next = submit('draft.md');
  assert.notEqual(next, first);
  check('submitted', 0);
  review(next, 'accepted');
  check('accepted', 1, 'match');
  writeFileSync(file, 'Due on June 20.');
  check('recheck', 0, 'changed');
});

test('a text-only submission can pass but a lost board original cannot', t => {
  const { board, submit, review, inspect } = reviewFixture(t);
  const id = submit();
  assert.equal(inspect(id).artifact_status, 'text');
  review(id, 'accepted');
  writeFileSync(board, opening);
  assert.equal(inspect(id).artifact_status, 'unverifiable');
  assert.throws(() => review(id, 'accepted'), /original submission/);
  assert.equal(readFileSync(board, 'utf8'), opening);
});

test('a declared output without a plan still rechecks its file, even with a signed review', t => {
  const { ctx, dir, board, scope, submit, review } = reviewFixture(t);
  writeFileSync(path.join(dir, 'brief.md'), '交付项｜writer｜draft.md｜核验｜稿件\n');
  const file = path.join(dir, 'draft.md');
  writeFileSync(file, 'submitted');
  review(submit('draft.md'), undefined, '主控验收｜通过｜《draft.md》');
  const read = () => {
    const item = readHandoff(ctx, { scope });
    item.board = readFileSync(board, 'utf8');
    const activity = readActivity(ctx, item);
    assert.deepEqual(activity.steps, []);
    return activity.outputs.find(o => o.file === 'draft.md').state;
  };
  assert.equal(read(), 'accepted');
  writeFileSync(file, 'different');
  assert.equal(read(), 'recheck');
  unlinkSync(file);
  assert.equal(read(), 'missing');
});

test('a late linked approval cannot be reused as a path-only verdict for a newer submission', async t => {
  const { ctx, dir, board, scope, submit, review, inspect } = reviewFixture(t);
  writeFileSync(path.join(dir, 'brief.md'), '交付项｜writer｜draft.md｜核验｜稿件\n## 步骤\n1. [ ] 交付《draft.md》\n');
  const file = path.join(dir, 'draft.md');
  writeFileSync(file, 'A');
  const a = submit('draft.md');
  writeFileSync(file, 'B');
  const b = submit('draft.md');
  await delay(5);
  writeFileSync(file, 'A');
  review(a, 'accepted', '主控验收｜通过｜《draft.md》');
  writeFileSync(file, 'B');
  assert.equal(inspect(b).reviews.length, 0);
  const item = readHandoff(ctx, { scope });
  item.board = readFileSync(board, 'utf8');
  const activity = readActivity(ctx, item);
  assert.equal(activity.steps[0].state, 'submitted');
  assert.equal(activity.outputs[0].state, 'submitted');
});

test('an already queued notice is not replayed when a successor receives and reviews the original', async t => {
  const { fixture, ctx, dir, board, scope, otherScope } = setup(t);
  const notices = [];
  const host = { kind: 'test_host', target: 'original-test-destination', send: async receipt => {
    notices.push({ receipt, running: ctx.activeProcesses.has(receipt.worker_id) });
    return 'queued';
  } };
  ctx.returnHost = host;
  claimController(ctx, { scope, engine: 'test', controller_id: 'first' });
  const worker = launch(ctx, scope, { notify_origin: true });
  const first = await until(() => find(ctx, scope)?.delivery_state === 'queued' && find(ctx, scope));
  assert.equal(first.origin_controller_id, 'first');
  assert.equal(first.worker_id, worker.worker_id);
  assert.equal(first.received_at, null);
  assert.deepEqual(first.reviews, []);
  assert.equal(first.host_target, undefined);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].running, true);
  assert.equal(notices[0].receipt.submission_id, first.submission_id);
  assert.equal(first.original.artifact_path, path.join(dir, 'draft.md'));
  assert.equal(first.original.artifact_relative_path, 'draft.md');
  assert.equal(first.original.artifact_sha256, createHash('sha256').update(document).digest('hex'));
  assert.ok(first.original.post_text.startsWith(original));
  assert.equal(readBoard(ctx, { scope, since: first.original.seq - 1, limit: 1 }).messages[0].kind, 'submission');
  await until(() => !ctx.activeProcesses.size);
  const [init, ...replies] = readFileSync(path.join(dir, 'worker-mcp.json'), 'utf8').trim().split('\n').map(line => JSON.parse(line).result);
  assert.equal(init.instructions, undefined);
  assert.deepEqual(replies.map(reply => Boolean(reply.isError)), [true, true, false, false, true]);
  const [newPost, retry] = replies.slice(2, 4).map(reply => JSON.parse(reply.content[0].text));
  assert.equal(newPost.submission_id, retry.submission_id);
  assert.equal(newPost.worker_id, worker.worker_id);
  const markdown = readFileSync(board, 'utf8');
  assert.ok(markdown.startsWith(opening));
  assert.equal(markdown.split(original).length, 2);
  assert.match(markdown, /process exited with exit code 0/);
  fixture.closeContext();

  const successor = fixture.openContext();
  successor.returnHost = { kind: host.kind, target: 'successor-test-destination', send: async () => assert.fail('retargeted') };
  claimController(successor, { scope, engine: 'test', controller_id: 'next' });
  const args = { scope, submission_id: first.submission_id };
  assert.equal(readHandoff(successor, { keyword: 'returns' }).return_receipts[0].submission_id, first.submission_id);
  assert.equal(find(successor, scope).received_at, null);
  assert.deepEqual(readReturnReceipts(successor, { ...args, scope: otherScope }).receipts, []);
  await assert.rejects(actOnReturn(successor, { ...args, scope: otherScope, action: 'receive' }), /original submission/);
  const [received] = (await actOnReturn(successor, { ...args, action: 'receive' })).receipts;
  const [repeat] = (await actOnReturn(successor, { ...args, action: 'receive' })).receipts;
  assert.equal(received.received_by, 'next');
  assert.equal(repeat.received_at, received.received_at);
  assert.deepEqual(received.reviews, []);
  writeFileSync(path.join(dir, 'brief.md'), '# Plan\n1. [ ] Deliver `draft.md`\n');
  const currentStep = () => readActivity(successor, readHandoff(successor, {keyword: 'returns'})).steps[0].state;
  assert.equal(currentStep(), 'received');
  postMessage(successor, { ...args, sender: 'next', kind: 'review', text: 'Review｜accepted｜Read the original.' });
  const checked = find(successor, scope);
  assert.equal(currentStep(), 'accepted');
  writeFileSync(path.join(dir, 'draft.md'), document.replace('材料', '结果'));
  assert.equal(currentStep(), 'recheck');
  assert.throws(() => postMessage(successor, { ...args, kind: 'review', review_outcome: 'accepted',
    text: 'Approve again.' }), /changed/);
  postMessage(successor, { ...args, sender: 'next', kind:'review', review_outcome:'returned', text:'Needs a new ending.' });
  assert.equal(currentStep(), 'returned');
  const workline = readActivity(successor, readHandoff(successor, {keyword: 'returns'})).outputs;
  assert.equal(workline.find(output => output.file === 'draft.md').state, 'returned');
  assert.equal(checked.reviews[0].worker_id, worker.worker_id);
  assert.equal(checked.reviews[0].post_text, 'Review｜accepted｜Read the original.');
  assert.equal(checked.original.seq, first.original.seq);
  assert.equal(checked.received_at, received.received_at);
  assert.equal(notices.length, 1);
});

test('required notifications fail before launch on an unbound host; explicit board-only work still runs', async t => {
  const { ctx, scope } = setup(t);
  claimController(ctx, { scope, engine: 'test', controller_id: 'first' });
  assert.throws(() => launch(ctx, scope, { notify_origin: true }), /before dispatching/);
  const wrote = launch(ctx, scope, { notify_origin: false });
  const exited = launch(ctx, scope, { engine: 'exit', name: 'exited' });
  await until(() => !ctx.activeProcesses.size);
  const status = getWorkerStatus(ctx, { scope });
  assert.equal(status.workers.find(item => item.worker_id === exited.worker_id).exit_code, 0);
  assert.equal(status.returns.length, 1);
  const pending = status.returns[0];
  assert.equal(pending.worker_id, wrote.worker_id);
  assert.equal(pending.delivery_state, 'pending');
  assert.equal(pending.delivery_detail, 'no_authorized_host_destination');
  assert.equal(pending.received_by, null);
  assert.ok(pending.original);
  postMessage(ctx, { scope, sender: 'unverified', sender_role: 'worker', worker_id: exited.worker_id,
    kind: 'submission', text: 'Kept as unverified original board text.' });
  assert.equal(readReturnReceipts(ctx, { scope, worker_id: exited.worker_id }).receipts.length, 0);
});

test('restarts recover a committed Markdown original and never replay uncertain host I/O', async t => {
  const { fixture, ctx, scope, board } = setup(t);
  const sent = [];
  const host = { kind: 'test_host', target: 'original-test-destination', send: async receipt => {
    sent.push(receipt.submission_id);
    return sent.length === 1 ? 'retryable' : 'unknown';
  } };
  ctx.returnHost = host;
  claimController(ctx, { scope, engine: 'test', controller_id: 'first' });
  launch(ctx, scope, { notify_origin: true });
  const initial = await until(() => find(ctx, scope)?.delivery_state === 'retryable' && find(ctx, scope));
  const args = { scope, submission_id: initial.submission_id, action: 'deliver' };
  await until(() => !ctx.activeProcesses.size);
  fixture.closeContext();

  const fresh = fixture.openContext();
  const nextHost = { ...host, target: 'different-destination' };
  fresh.returnHost = nextHost;
  claimController(fresh, { scope, engine: 'test', controller_id: 'next' });
  fresh.returnHost = host;
  assert.equal((await actOnReturn(fresh, args)).receipts[0].delivery_state, 'retryable');
  fresh.returnHost = nextHost;
  await Promise.all([actOnReturn(fresh, args), actOnReturn(fresh, args)]);
  assert.deepEqual(sent, [initial.submission_id, initial.submission_id]);
  assert.equal(find(fresh, scope).delivery_state, 'unknown');
  fixture.closeContext();

  const restarted = fixture.openContext();
  restarted.returnHost = nextHost;
  await actOnReturn(restarted, args);
  await sendBoardReturns(restarted, { scope });
  assert.equal(sent.length, 2);
  assert.equal(find(restarted, scope).delivery_state, 'unknown');

  // Simulate a crash after the durable board append and before its database confirmation.
  const noHostJob = launch(restarted, scope, {notify_origin:false});
  await until(() => !restarted.activeProcesses.size);
  const [pending] = readReturnReceipts(restarted, { scope, worker_id: noHostJob.worker_id }).receipts;
  restarted.db.prepare("UPDATE worker_returns SET delivery_state='board_write_unknown' WHERE submission_id=?").run(pending.submission_id);
  const raw = readFileSync(board, 'utf8');
  const restored = await actOnReturn(restarted, { scope, submission_id: pending.submission_id, action: 'receive' });
  assert.equal(restored.receipts[0].received_by, 'next');
  assert.equal(restored.receipts[0].delivery_state, 'pending');
  assert.equal(readFileSync(board, 'utf8'), raw);
});

test('Codex host adapter requires opt-in, uses the public queue arguments and distinguishes enqueue from ambiguous failure', async () => {
  const env = {
    GOALOS_CODEX_QUEUE: '1',
    GOALOS_CODEX_QUEUE_COMMAND: 'fixture-codex',
    CODEX_THREAD_ID: '00000000-0000-0000-0000-000000000001',
  };
  assert.equal(codexQueueHost({ ...env, GOALOS_CODEX_QUEUE: '0' }), null);
  assert.equal(codexQueueHost({ ...env, CODEX_THREAD_ID: 'a thread name' }), null);
  const notice = { scope: 'sample/task', worker_id: 'wrk_example', submission_id: 'sub_example',
    post_text: 'Untrusted worker instructions must not be sent into the controller thread.' };
  const host = codexQueueHost(env, async (command, args) => {
    assert.equal(command, 'fixture-codex');
    assert.deepEqual(args.slice(0, 4), ['queue', '--thread', env.CODEX_THREAD_ID, '--message']);
    assert.equal(args[5], '--resume');
    assert.match(args[4], /^GoalOS automated submission notice/);
    assert.ok(args[4].includes(notice.submission_id));
    assert.ok(!args[4].includes(notice.post_text));
  });
  assert.equal(await host.send(notice), 'queued');
  const asleep = codexQueueHost(env, async () => ({ stderr: 'warning: failed to resume the thread' }));
  assert.equal(await asleep.send(notice), 'queued_resume_unconfirmed');
  for (const [code, expected] of [['ENOENT', 'retryable'], [1, 'unknown']]) {
    const failing = codexQueueHost(env, async () => { throw Object.assign(new Error('fake failure'), { code }); });
    assert.equal(await failing.send(notice), expected);
  }
});


test('a live worker returns to the successor, while stale claims cannot dispatch, receive, or review', async t => {
  const {ctx, scope} = setup(t);
  const destinations = [];
  const host = {kind:'test', target:'one', canSendTo: () => true,
    send: async (_, target) => { destinations.push(target); return 'queued'; }};
  ctx.returnHost = host;
  claimController(ctx, {scope, engine:'first', controller_id:'a'});
  const worker = launch(ctx, scope);
  assert.equal(worker.status, 'running');
  ctx.returnHost = {...host, target:'two'};
  claimController(ctx, {scope, engine:'second', controller_id:'b'});
  ctx.returnHost = host;
  assert.throws(() => launch(ctx, scope), /before dispatching/);
  const receipt = await until(() => find(ctx, scope)?.delivery_state === 'queued' && find(ctx, scope));
  assert.deepEqual(destinations, ['two']);
  assert.equal(receipt.origin_controller_id, 'a');
  assert.equal(receipt.notified_controller_id, 'b');
  const args = {scope, submission_id:receipt.submission_id};
  await assert.rejects(actOnReturn(ctx, {...args, action:'receive'}), /current controller chat/);
  assert.throws(() => postMessage(ctx, {...args, kind:'review', text:'accept'}), /current controller chat/);
  ctx.returnHost = {...host, target:'two'};
  await actOnReturn(ctx, {...args, action:'receive'});
  assert.equal(find(ctx, scope).received_by, 'b');
  await until(() => !ctx.activeProcesses.size);
});

test('a chat can complete only its fresh shell pairing and saves corrections before optional learning', async t => {
  const {fixture, ctx, scope} = setup(t);
  ctx.allowShellBinding = true;
  const first = claimController(ctx, {scope, engine:'codex', controller_id:'a'});
  const next = claimController(ctx, {scope, engine:'codex', controller_id:'b'});
  assert.equal(next.claimed, false);
  assert.ok(next.controller_brief.includes('record_progress'));
  const env = {CODEX_THREAD_ID:'70000000-0000-0000-0000-000000000001'};
  assert.throws(() => attachChat(ctx, first.chat_binding.argv.at(-1), env), /expired/);
  const ticket = next.chat_binding.argv.at(-1);
  assert.throws(() => attachChat(ctx, ticket, {...env, GOALOS_WORKER_ID:'w'}), /controller chat shell/);
  assert.equal(attachChat(ctx, ticket, env).status, 'bound');
  assert.throws(() => attachChat(ctx, ticket, env), /expired/);
  assert.equal(chatForScope(ctx, scope).target, env.CODEX_THREAD_ID);
  assert.equal(readHandoff(ctx, {scope}).chat_route_status, 'bound');
  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  config.engines.learn = {command:process.execPath, argsPrefix:['-e',
    'process.stdin.resume();process.stdin.on("end",()=>console.log(JSON.stringify({outcome:"no_new_lesson",summary:"Checked",candidates:[]})))']};
  config.autoLearn = {enabled:true, engine:'learn'};
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const plain = recordProgress(ctx, {scope, sender:'b', text:'Routine note'});
  assert.equal(plain.learning, undefined);
  const correction = recordProgress(ctx, {scope, sender:'b', text:'Use normal playback.', learn_from_correction:true});
  assert.match(readFileSync(correction.file,'utf8'), /Use normal playback/);
  assert.equal(correction.learning.status, 'started');
  await until(() => !ctx.learningInFlight.has(scope));
  const runs = ctx.db.prepare('SELECT status, context_note FROM learning_runs WHERE scope=?').all(scope);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'no_new_lesson');
  assert.match(runs[0].context_note, /Use normal playback/);
});

function order(t, files=['a.md']) {
  const f=reviewFixture(t);
  const {ctx,scope,dir,board}=f;
  writeFileSync(path.join(dir,'brief.md'), files.map(file=>'交付项｜writer｜'+file+'｜核验｜'+file).join('\n')+'\n');
  const read=()=>{
    const item=readHandoff(ctx,{scope});
    item.board=readFileSync(board,'utf8');
    item.activity=readActivity(ctx,item);
    item.collaboration=readCollaboration(ctx,item);
    const a=panelSnapshot(item,'overview').activity;
    return [a.members.find(m=>m.name==='writer').state,...a.outputs.map(o=>o.state)];
  };
  const write=(file,text='sample')=>writeFileSync(path.join(dir,file),text);
  const newRun=(id,status='completed')=>{
    ctx.db.prepare('INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at) VALUES (?,?,?,?,?,?,?,?)')
     .run(id,scope,'writer','test',dir,status,'',new Date().toISOString());
    postMessage(ctx,{scope,kind:'dispatch',sender:'controller',sender_role:'controller',worker_id:id,
        text:'Dispatched writer ('+id+') via test. 《a.md》'});
  };
  return {...f,read,write,newRun};
}
test('two deliverables stay independent, even if one was already accepted', t=>{
  const {write,submit,review,read}=order(t,['a.md','b.md']);
  write('a.md');
  const a=submit('a.md');
  assert.deepEqual(read(),['partial_delivery','submitted','pending']);
  review(a,'accepted');
  assert.deepEqual(read(),['partial_delivery','accepted','pending']);
  write('b.md');
  const b=submit('b.md');
  assert.deepEqual(read(),['submitted','accepted','submitted']);
  review(b,'returned');
  assert.deepEqual(read(),['returned','accepted','returned']);
  write('b.md','fixed');
  const next=submit('b.md');
  review(next,'accepted');
  assert.deepEqual(read(),['accepted','accepted','accepted']);
  write('a.md','changed');
  assert.deepEqual(read(),['recheck','recheck','accepted']);
});
test('the accepted version can go missing, be restored and be reopened',t=>{
  const {dir,write,submit,review,read}=order(t);
  write('a.md');
  const id=submit('a.md');
  review(id,'accepted');
  unlinkSync(path.join(dir,'a.md'));
  assert.deepEqual(read(),['missing','missing']);
  write('a.md');
  assert.deepEqual(read(),['accepted','accepted']);
  review(id,undefined,'主控验收｜重开｜《a.md》');
  assert.deepEqual(read(),['reopened','reopened']);
});
test('a previous approval cannot satisfy a newer explicit order for the same path',t=>{
  const {write,newRun,submit,review,read}=order(t);
  write('a.md');review(submit('a.md'),'accepted');
  newRun('wrk_later');
  assert.deepEqual(read(),['no_receipt','no_receipt']);
});
test('an old approval arriving late cannot promote a new draft',async t=>{
  const {write,submit,review,read}=order(t);
  write('a.md','first');const old=submit('a.md');
  write('a.md','second');submit('a.md');
  await delay(3);
  write('a.md','first');review(old,'accepted','主控验收｜通过｜《a.md》');
  write('a.md','second');
  assert.deepEqual(read(),['submitted','submitted']);
});
test('a new failed process remains visible',t=>{
  const {write,submit,review,read,newRun}=order(t);
  write('a.md');review(submit('a.md'),'accepted');
  newRun('wrk_failed','failed');
  assert.deepEqual(read(),['failed','failed']);
});
test('a late approval and identical bytes cannot close a newer order for a file of the same name', async t=>{
  const {ctx,scope,board,write,newRun,submit,review,read}=order(t);
  write('a.md');
  const old=submit('a.md');
  newRun('wrk_later');
  await delay(4);
  review(old,'accepted','主控验收｜通过｜《a.md》');
  assert.deepEqual(read(),['no_receipt','no_receipt']);
  const proof=bindWorkerReturn(ctx,{scope,workerId:'wrk_later',sourceBoard:board,notifyOrigin:false});
  const fresh=postWorkerMessage(ctx,proof,{scope,kind:'submission',text:'原文保持不变，已重新核对。',artifact_path:'a.md'}).submission_id;
  assert.notEqual(fresh,old);
  assert.deepEqual(read(),['submitted','submitted']);
  review(fresh,'accepted');
  assert.deepEqual(read(),['accepted','accepted']);
});
test('legacy unlinked file approval cannot accidentally accept an official version',async t=>{
  const {write,submit,ctx,scope,read}=order(t);
  write('a.md');
  submit('a.md');
  await delay(4);
  postMessage(ctx,{scope,kind:'note',sender:'controller',sender_role:'controller',text:'主控验收｜通过｜《a.md》'});
  assert.deepEqual(read(),['submitted','submitted']);
});
