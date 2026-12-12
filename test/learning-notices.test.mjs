import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { triggerAutoLearning } from '../src/auto-learn.mjs';
import { startBoardWatch } from '../src/board-watch.mjs';
import { recordProgress } from '../src/board.mjs';
import { createContext } from '../src/db.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { attachChat, deliverLearningNotices } from '../src/worker-returns.mjs';
import { createFixture, lesson } from './fixtures.mjs';

const chatA = '10101010-a000-4000-8000-000000000001';
const chatB = '10101010-b000-4000-8000-000000000002';

function setup(t) {
  let peer;
  t.after(() => peer?.close());
  const fixture = createFixture(t, { lang: 'en' });
  const gate = path.join(fixture.root, 'learner-finish');
  const learner = path.join(fixture.root, 'learner.cjs');
  writeFileSync(learner, `
    const { existsSync } = require('node:fs');
    process.stdin.resume();
    process.stdin.on('end', () => {
      const timer = setInterval(() => {
        if (!existsSync(process.argv[2])) return;
        clearInterval(timer);
        console.log(${JSON.stringify(JSON.stringify({
          outcome: 'candidates',
          candidates: [{ ...lesson, suggested_scope: 'task', role: 'all' }],
        }))});
      }, 10);
    });
  `);
  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  config.engines = { learner: { command: process.execPath, mode: 'generic', argsPrefix: [learner, gate] } };
  config.autoLearn = { enabled: true, engine: 'learner', idleObserver: false };
  config.boardRoutes = ['sample/docs/tasks/review', 'beta/docs/tasks/review']
    .map(taskDirectory => ({ taskDirectory }));
  for (const { taskDirectory } of config.boardRoutes) {
    const directory = path.join(fixture.root, taskDirectory);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'process.md'), 'Isolated task.\n');
  }
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const main = fixture.openContext();
  peer = createContext(fixture.configPath);
  const scopes = readHandoff(main, { keyword: 'review' }).matches;
  const scope = scopes.find(item => item.project === 'sample').scope;
  const otherScope = scopes.find(item => item.project === 'beta').scope;
  return { main, peer, scope, otherScope, releaseLearner: () => writeFileSync(gate, '') };
}

function bind(ctx, scope, controller, chat) {
  ctx.allowShellBinding = true;
  const claim = claimController(ctx, { scope, controller_id: controller, engine: 'test' });
  assert.equal(claim.chat_binding.status, 'requires_chat_shell');
  const result = attachChat(ctx, claim.chat_binding.argv.at(-1), { CODEX_THREAD_ID: chat });
  assert.equal(result.status, 'bound');
}

function notice(ctx, scope) {
  return ctx.db.prepare(`SELECT d.*, c.status FROM learning_notice_delivery d
    JOIN learning_candidates c USING(candidate_id) WHERE c.scope=?`).get(scope);
}

test('the watcher sends a draft only to the successor bound when learning finishes', async t => {
  const { main, peer, scope, otherScope, releaseLearner } = setup(t);
  bind(main, scope, 'first', chatA);
  bind(main, otherScope, 'other-project', chatA);
  const posted = recordProgress(main, { scope, sender: 'first', text: 'Read the receipt first.', learn_from_correction: true });
  assert.equal(posted.learning.status, 'started');
  const finished = main.learningInFlight.get(scope).promise;
  bind(peer, scope, 'successor', chatB);
  assert.equal(notice(main, scope), undefined);

  const sent = [];
  const invoke = async (_command, args) => {
    sent.push({ target: args[2], message: args[4], resume: args[5] });
    return { stderr: '' };
  };
  releaseLearner();
  assert.equal((await finished).candidate_count, 1);
  const stop = startBoardWatch(peer, event => assert.fail(event.error), () => {}, () => true, { invoke });
  try {
    for (let i = 0; i < 100 && notice(main, scope).state !== 'queued'; i++) await delay(10);
    const receipt = notice(main, scope);
    assert.equal(receipt.state, 'queued');
    assert.equal(receipt.controller_id, 'successor');
    assert.equal(receipt.host_target, chatB);
    assert.equal(receipt.status, 'pending_review');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].target, chatB);
    assert.equal(sent[0].resume, '--resume');
    assert.ok(sent[0].message.includes(receipt.candidate_id));
    assert.ok(sent[0].message.includes(lesson.pattern));
    assert.match(sent[0].message, /Keep other drafts for review/);
    assert.match(sent[0].message, /only after an explicit Owner decision/);
    assert.ok(!sent[0].message.includes(otherScope));
  } finally {
    stop();
  }

  await deliverLearningNotices(main, [scope, otherScope], { invoke });
  assert.equal(sent.length, 1);
  assert.equal(main.db.prepare('SELECT COUNT(*) AS n FROM learnings').get().n, 0);
});

test('an unbound notice waits and an uncertain queue attempt is never replayed', async t => {
  const { main, peer, scope, otherScope, releaseLearner } = setup(t);
  const run = triggerAutoLearning(main, { scope, force: true });
  releaseLearner();
  assert.equal((await run._promise).candidate_count, 1);

  const attempts = [];
  const invoke = async (_command, args) => {
    attempts.push(args[2]);
    throw Object.assign(new Error('Unconfirmed host timeout'), { code: 'ETIMEDOUT' });
  };
  await deliverLearningNotices(main, [scope], { invoke });
  assert.equal(notice(main, scope).state, 'pending');
  assert.deepEqual(attempts, []);

  bind(main, scope, 'first', chatA);
  await deliverLearningNotices(main, [otherScope], { invoke });
  assert.deepEqual(attempts, []);
  await deliverLearningNotices(main, [scope], { invoke });
  assert.equal(notice(main, scope).state, 'unknown');
  assert.equal(notice(main, scope).host_target, chatA);
  bind(peer, scope, 'successor', chatB);
  await deliverLearningNotices(peer, [scope], { invoke });
  assert.deepEqual(attempts, [chatA]);
});

test('a known launch failure retries only after its cooldown and follows the current chat', async t => {
  const { main, peer, scope, releaseLearner } = setup(t);
  bind(main, scope, 'first', chatA);
  const run = triggerAutoLearning(main, { scope, force: true });
  releaseLearner();
  assert.equal((await run._promise).candidate_count, 1);

  const attempts = [];
  const invoke = async (_command, args) => {
    attempts.push(args[2]);
    if (attempts.length === 1) throw Object.assign(new Error('Command missing'), { code: 'ENOENT' });
    return { stderr: 'warning: could not resume' };
  };
  await deliverLearningNotices(main, [scope], { invoke });
  assert.equal(notice(main, scope).state, 'retryable');
  await deliverLearningNotices(main, [scope], { invoke });
  assert.deepEqual(attempts, [chatA]);

  bind(peer, scope, 'successor', chatB);
  peer.db.prepare('UPDATE learning_notice_delivery SET attempted_at=? WHERE candidate_id=?')
    .run('2000-01-01T00:00:00.000Z', notice(main, scope).candidate_id);
  await deliverLearningNotices(peer, [scope], { invoke });
  assert.equal(notice(main, scope).state, 'queued');
  assert.equal(notice(main, scope).detail, 'host_queue_acknowledged_resume_unconfirmed');
  assert.deepEqual(attempts, [chatA, chatB]);
});
