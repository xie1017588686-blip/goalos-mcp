import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { postMessage, postWorkerMessage, recordProgress } from '../src/board.mjs';
import { publishCurrent } from '../src/deliverables.mjs';
import { claimController, parkHandoff, readHandoff } from '../src/handoff.mjs';
import { runMcpServer } from '../src/mcp.mjs';
import { feedbackRead, readSource, recordDecision, recordFeedback } from '../src/navigation.mjs';
import { setTaskLifecycle } from '../src/task-lifecycle.mjs';
import { bindWorkerReturn } from '../src/worker-returns.mjs';
import { createFixture } from './fixtures.mjs';

function invoices(t) {
  const fixture = createFixture(t, {lang:'en'});
  const dir = path.join(fixture.projectRoot, 'docs', 'tasks', 'Invoices');
  mkdirSync(dir, {recursive:true});
  const put = (name, text) => writeFileSync(path.join(dir, name), text);
  put('brief.md', 'Prepare an invoice including tax and the VAT number.');
  put('board.md', '');
  put('process.md', '');
  put('invoice.md', 'USD 123.00 including tax. VAT ID A-87.');
  const config = JSON.parse(readFileSync(fixture.configPath));
  config.boardRoutes = [{taskDirectory:dir}];
  config.autoLearn = {enabled:false};
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const ctx = fixture.openContext();
  const {scope} = readHandoff(ctx, {keyword:'Invoices'});
  const take = controller_id => claimController(ctx, {scope, engine:'test', controller_id, view:'focus'});
  take('first');
  const page = () => readHandoff(ctx, {scope, view:'focus'});
  const post = (kind, text) => postMessage(ctx, {scope, sender:'first', kind, text});
  const {sha256} = readSource(ctx, {scope, document:'invoice.md'});
  const evidence = [{document:'invoice.md', anchor:'VAT ID A-87', sha256}];
  const assess = state => recordDecision(ctx, {scope, controller_id:'first', state, expected_revision:0,
    goal:'Prepare an invoice', acceptance:'Tax included with VAT number', remaining:'None',
    next_action:'Send invoice to customer', evidence});
  return {fixture, dir, ctx, scope, take, page, post, assess, evidence};
}

function submit({ctx, scope, dir}) {
  const workerId = 'wrk_writer';
  const now = new Date().toISOString();
  ctx.db.prepare(`INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at,ended_at)
    VALUES (?,?,'writer','test',?,'completed','',?,?)`).run(workerId, scope, dir, now, now);
  const proof = bindWorkerReturn(ctx, {scope, workerId, sourceBoard:path.join(dir, 'board.md'), notifyOrigin:false});
  const {submission_id} = postWorkerMessage(ctx, proof, {scope, kind:'submission',
    text:'Please check the invoice.', artifact_path:'invoice.md'});
  const review = (review_outcome, text) => postMessage(ctx, {scope, kind:'review', submission_id, review_outcome, text});
  const publish = () => publishCurrent(ctx, {scope, submission_ids:[submission_id], expected_version:null});
  return {submission_id, review, publish};
}

test('a fresh MCP controller sees the owner correction and only the latest currency requirement', async t => {
  const {fixture, ctx, scope} = invoices(t);
  const correction = 'Owner correction: No send-out. For internal audit only.';
  for (const text of [correction, 'Acceptance change: EUR only.', 'Acceptance change: CNY only.']) {
    recordProgress(ctx, {scope, sender:'first', text});
  }
  fixture.closeContext();
  const input = Readable.from([
    ['claim_controller', {scope, engine:'test', controller_id:'second'}],
    ['handoff', {scope}],
    ['handoff', {scope, view:'full'}],
  ].map(([name, args], id) => JSON.stringify({jsonrpc:'2.0', id, method:'tools/call', params:{name, arguments:args}})+'\n'));
  const replies = [];
  await runMcpServer(fixture.openContext(), {controllerMode:true, focusMode:true, input,
    output:{write:line => replies.push(JSON.parse(line).result)}});
  const [claim, focus, full] = replies.map(result => {
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  });
  for (const view of [claim, focus]) {
    assert.equal(view.view, 'focus');
    assert.equal(view.controller.controller_id, 'second');
    assert.equal(view.acceptance_change.text, 'Acceptance change: CNY only.');
    assert.deepEqual(view.recent_notes.map(n => n.text), [correction]);
    assert.doesNotMatch(JSON.stringify(view), /EUR only/);
  }
  assert.ok(full.continuity.decisions.some(n => n.text === 'Acceptance change: EUR only.'));
  assert.ok(Array.isArray(full.active_workers));
});

test('a later handoff keeps its own instructions without lifting an existing hold', t => {
  const {ctx, scope, post, take, page} = invoices(t);
  post('waiting', 'Await finance approval.');
  assert.equal(page().handoff_note, undefined);
  parkHandoff(ctx, {scope, controller_id:'first', reason:'Rebuild only the tax table.'});
  const next = take('second');
  assert.equal(next.paused, true);
  assert.equal(next.checkpoint.phase, 'waiting');
  assert.equal(next.checkpoint.text, 'Await finance approval.');
  assert.match(next.handoff_note.text, /Rebuild only the tax table/);
  postMessage(ctx, {scope, sender:'second', kind:'recovered', text:'Finance approved.'});
  const resumed = page();
  assert.equal(resumed.paused, false);
  assert.equal(resumed.checkpoint.phase, 'recovered');
  assert.equal(resumed.handoff_note, undefined);
});

test('a linked return disappears after approval and resurfaces only upon a fresh return', t => {
  const task = invoices(t);
  const {ctx, scope, take, page, post} = task;
  post('note', 'Review | returned | Old unlinked remark.');
  const {submission_id, review, publish} = submit(task);
  review('returned', 'Missing tax. Return to preparer.');
  assert.equal(page().review.submission_id, submission_id);
  review('accepted', 'Tax is included. Disregard the previous comment.');
  const {version} = publish();
  const next = take('second');
  assert.equal(next.current.version, version);
  assert.equal(next.review, null);
  assert.match(next.historical_review.text, /Old unlinked remark/);
  const {return_receipts} = readHandoff(ctx, {scope, view:'full'});
  assert.deepEqual(return_receipts[0].reviews.map(r => r.review_outcome), ['returned', 'accepted']);
  review('returned', 'Customer address changed.');
  const changed = page();
  assert.equal(changed.review.text, 'Customer address changed.');
  assert.equal(changed.current.status, 'needs_review');
  assert.equal(changed.needs_recheck, true);
});

test('a lifecycle block explains why a previously planned send must wait', t => {
  const {ctx, scope, assess, take, page} = invoices(t);
  const {next_action} = assess('review');
  assert.equal(page().assessment.next_action, next_action);
  const note = 'Never send until the new contract is signed.';
  setTaskLifecycle(ctx, {scope, state:'blocked', note});
  const blocked = take('second');
  assert.equal(blocked.lifecycle.note, note);
  assert.equal(blocked.paused, true);
  assert.ok(!Object.hasOwn(blocked.assessment, 'next_action'));
  setTaskLifecycle(ctx, {scope, state:'active', note:'New contract signed.'});
  const resumed = page();
  assert.equal(resumed.paused, false);
  assert.equal(resumed.assessment.next_action, next_action);
});

test('a mistaken adopted report remains visible ahead of deferred requests until reconsidered', t => {
  const task = invoices(t);
  const {ctx, scope, assess, evidence, take, page} = task;
  const {review, publish} = submit(task);
  review('accepted', 'Tax and VAT ID checked.');
  const {version} = publish();
  const {next_action} = assess('done');
  const add = (observation, verdict, reason) => recordFeedback(ctx, {
    scope, controller_id:'first', expected_revision:0, observation, verdict, reason, evidence});
  const issue = add('VAT number missing.', 'adopted', 'The preview omitted the number.');
  const later = ['Logo', 'Colour', 'Font'].map(name => add(name, 'deferred', 'Consider next edition.'));
  const next = take('second');
  assert.equal(next.current.version, version);
  assert.equal(next.assessment.state, 'done');
  assert.equal(next.needs_recheck, true);
  assert.ok(!Object.hasOwn(next.assessment, 'next_action'));
  assert.equal(next.feedback.open, 4);
  assert.equal(next.feedback.items[0].id, issue.id);
  assert.equal(feedbackRead(ctx, {scope, limit:1}).items[0].id, issue.id);
  const dismiss = ({id, revision}, reason) => recordFeedback(ctx, {scope, controller_id:'second',
    id, expected_revision:revision, verdict:'dismissed', reason, evidence});
  dismiss(issue, 'The original invoice includes VAT ID A-87.');
  assert.deepEqual(feedbackRead(ctx, {scope, id:issue.id}).items.map(i => i.verdict), ['dismissed', 'adopted']);
  assert.equal(page().feedback.open, 3);
  assert.equal(page().feedback.deferred, 3);
  assert.equal(page().assessment.next_action, next_action);
  for (const request of later) dismiss(request, 'Outside the agreed invoice requirements.');
  const checked = page();
  assert.equal(checked.feedback.open, 0);
  assert.equal(checked.needs_recheck, false);
  assert.equal(checked.assessment.next_action, next_action);
  assert.equal(checked.current.version, version);
});
