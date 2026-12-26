import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { actOnReturn, postMessage, postWorkerMessage, readReturnReceipts } from '../src/board.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { readActivity } from '../src/task-activity.mjs';
import { bindWorkerReturn } from '../src/worker-returns.mjs';
import { createFixture } from './fixtures.mjs';

for (const [format, text, revise] of [
  ['natural', 'The totals now reconcile with the ledger.', false],
  ['formatted', 'analyst交稿｜《analysis.md》', false],
  ['returned and resubmitted', 'The initial figures are ready.', true],
]) {
  test(`analyst handoff with a ${format} submission`, async t => {
    const fixture = createFixture(t, { lang: 'en' });
    const dir = path.join(fixture.projectRoot, 'docs', 'tasks', 'probe');
    mkdirSync(dir, { recursive: true });
    const board = path.join(dir, 'board.md');
    const file = 'analysis.md';
    writeFileSync(board, '# Board\n');
    writeFileSync(path.join(dir, 'brief.md'), '交付项｜analyst｜analysis.md｜核验｜对账报告\n');
    const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
    config.boardRoutes = [{ taskDirectory: dir }];
    config.autoLearn = { enabled: false };
    writeFileSync(fixture.configPath, JSON.stringify(config));

    let ctx = fixture.openContext();
    const { scope } = readHandoff(ctx, { keyword: 'probe' });
    function claim(controller_id) {
      fixture.closeContext();
      ctx = fixture.openContext();
      claimController(ctx, { scope, engine: 'test', controller_id });
    }
    // Only the worker process is simulated. Submission, receipt and review use the normal API.
    function submit(workerId, body, message) {
      const now = () => new Date().toISOString();
      ctx.db.prepare(`INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at)
        VALUES (?,?,'analyst','test',?,'running','',?)`).run(workerId, scope, dir, now());
      const proof = bindWorkerReturn(ctx, { scope, workerId, sourceBoard: board, notifyOrigin: false });
      writeFileSync(path.join(dir, file), body);
      const { submission_id } = postWorkerMessage(ctx, proof,
        { scope, kind: 'submission', text: message, artifact_path: file });
      assert.ok(submission_id);
      ctx.db.prepare("UPDATE workers SET status='completed',exit_code=0,ended_at=? WHERE worker_id=?").run(now(), workerId);
      return submission_id;
    }
    async function receive(submission_id, by) {
      const [receipt] = (await actOnReturn(ctx, { scope, submission_id, action: 'receive' })).receipts;
      assert.equal(receipt.received_by, by);
    }
    function review(submission_id, review_outcome, message) {
      postMessage(ctx, { scope, kind: 'review', submission_id, review_outcome, text: message });
    }
    const snapshots = [];
    function record(stage, expected) {
      const snapshot = readHandoff(ctx,{scope});
      snapshot.board = readFileSync(board,'utf8');
      const activity = readActivity(ctx, snapshot);
      const seats = activity.members.filter(m => m.name === 'analyst');
      const outputs = activity.outputs.filter(o => o.file === file && o.seat === 'analyst');
      assert.equal(seats.length, 1);
      assert.equal(outputs.length, 1);
      snapshots.push({ stage, expected, member: seats[0].state, output: outputs[0].state });
    }
    claim('first');
    const original = submit('wrk_first', 'First draft', text);
    record('submitted', 'submitted');
    await receive(original, 'first');
    record('received', 'received');
    claim('second');
    record('handoff', 'received');
    let current = original;
    if (revise) {
      review(original, 'returned', 'Please include the missing total.');
      record('returned', 'returned');
      current = submit('wrk_second', 'Revised draft with total', 'I added the missing figure.');
      assert.notEqual(current, original);
      record('resubmitted', 'submitted');
      await receive(current, 'second');
      record('new receipt', 'received');
    }
    review(current, 'accepted', 'The totals agree.');
    record('approved', 'accepted');
    claim('third');
    record('handoff after approval', 'accepted');
    const outcomes = submission_id => readReturnReceipts(ctx, { scope, submission_id })
      .receipts[0].reviews.map(r => r.review_outcome);
    assert.deepEqual(outcomes(current), ['accepted']);
    if (revise) assert.deepEqual(outcomes(original), ['returned']);
    assert.deepEqual(snapshots.filter(s => s.output !== s.expected), []);
    assert.deepEqual(snapshots.filter(s => s.member !== s.expected), []);
  });
}
