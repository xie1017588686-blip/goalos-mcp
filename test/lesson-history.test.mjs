import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFixture, lesson, scope } from './fixtures.mjs';
import { getPendingLearningPayload, reviewLearningCandidate, triggerAutoLearning } from '../src/auto-learn.mjs';
import { learningHistory, queryLearning, recordLearning, selectInjectedLearnings, updateLearningEntry, workerLesson } from '../src/learning.mjs';

const verified = { ...lesson, scope, verified_status: 'verified' };
const other = 'sample/other';
const history = (ctx, id, args = {}) => learningHistory(ctx, { scope, id, ...args }, { controller: true });

test('manual edits and scope changes retain distinct versions and never expose a private source via promotion', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const input = { ...verified, scope_level: 'task', rationale: 'An exit did not prove success.',
    evidence_quote: '  Original line.\n', evidence_path: 'notes/early.md' };
  const first = recordLearning(ctx, input).item;
  assert.equal(queryLearning(ctx).count, 0);
  assert.equal(queryLearning(ctx, { include_all_tasks: true }).count, 1);
  const revised = recordLearning(ctx, { ...input, ...lesson, rationale: 'Review actual receipts.',
    good_example: 'Open the file too.', evidence_quote: 'Updated evidence.' }).item;
  assert.equal(revised.id, first.id);
  assert.notEqual(revised.updated_at, first.updated_at);
  assert.throws(() => learningHistory(ctx, { scope, id: first.id, controller: true }), /controller connection/);
  const moved = updateLearningEntry(ctx, { id: first.id, scope_level: 'project' });
  assert.equal(moved.task_scope, '');
  assert.equal(history(ctx, first.id, { scope: other }).count, 0);
  fixture.closeContext();
  const reopened = fixture.openContext();
  const page = history(reopened, first.id, { limit: 2 });
  assert.deepEqual(page.items.map(x => x.source), ['update', 'manual']);
  assert.equal(page.items[0].rationale, 'Review actual receipts.');
  assert.equal(page.items[0].item.scope_level, 'project');
  assert.equal(page.items[1].item.task_scope, scope);
  assert.equal(page.items[1].item.evidence_path, lesson.evidence_path);
  const older = history(reopened, first.id, { before_revision: page.next_before_revision });
  assert.equal(older.next_before_revision, null);
  assert.equal(older.count, 1);
  assert.equal(older.items[0].source_scope, scope);
  assert.equal(older.items[0].original.evidence_quote, input.evidence_quote);
  assert.equal(older.items[0].item.evidence_path, 'notes/early.md');
});

test('approval records the exact draft and final version together, checks quotations and rolls back failed history writes', async t => {
  const quote = 'The report is missing its final page.';
  const proposed = { ...lesson, suggested_scope: 'task', role: 'research', rationale: 'Prevent premature acceptance.',
    evidence_quote: quote, good_example: 'A'.repeat(620) };
  const output = { outcome: 'candidates', candidates: [proposed, proposed,
    { ...proposed, evidence_path: 'second.md', evidence_quote: 'Unsupported assertion' }] };
  const engine = { command: process.execPath, mode: 'generic', argsPrefix: ['-e',
    "process.stdin.resume();process.stdin.on('end',()=>console.log(" + JSON.stringify(JSON.stringify(output)) + '))'] };
  const ctx = createFixture(t, { engines: { learner: engine } }).openContext();
  const run = triggerAutoLearning(ctx, { scope, trigger_source: 'chat_correction', context_note: quote });
  assert.equal((await run._promise).candidate_count, 2);
  const pending = getPendingLearningPayload(ctx, scope);
  const draft = pending.items.find(i => i.evidence_path === lesson.evidence_path);
  assert.equal(draft.evidence_quote, quote);
  assert.equal(pending.items.find(i => i.evidence_path === 'second.md').evidence_quote, '');
  const args = { candidate_id: draft.candidate_id, action: 'approve', edits: {
    good_example: 'Compare every page number.', rationale: 'Owner amendment.' }, note: 'Confirmed in review.' };
  assert.throws(() => reviewLearningCandidate(ctx, args), /target_scope/);
  args.target_scope = 'project';
  ctx.db.exec("CREATE TRIGGER reject_log BEFORE INSERT ON learning_history BEGIN SELECT RAISE(ABORT, 'log failed'); END");
  assert.throws(() => reviewLearningCandidate(ctx, args), /log failed/);
  assert.equal(queryLearning(ctx, { scope }).count, 0);
  assert.equal(getPendingLearningPayload(ctx, scope).count, 2);
  ctx.db.exec('DROP TRIGGER reject_log');
  const result = reviewLearningCandidate(ctx, args);
  const [v] = history(ctx, result.recorded.item.id).items;
  assert.equal(v.source, 'review');
  assert.equal(v.source_scope, scope);
  assert.equal(v.candidate_id, draft.candidate_id);
  assert.equal(v.run_id, run.run_id);
  assert.equal(v.trigger_source, 'chat_correction');
  assert.equal(v.decision_note, args.note);
  assert.equal(v.original.good_example, proposed.good_example);
  assert.equal(v.original.rationale, proposed.rationale);
  assert.equal(v.rationale, args.edits.rationale);
  assert.equal(v.item.good_example, args.edits.good_example);
  assert.equal(v.suggested_scope, 'task');
  assert.equal(v.item.scope_level, 'project');
  assert.equal(v.evidence_quote, quote);
  assert.throws(() => reviewLearningCandidate(ctx, args), /already approved/);
});

test('only a running assigned worker may expand a still-current selection, and evidence stays in its source task', t => {
  const ctx = createFixture(t).openContext();
  const local = recordLearning(ctx, { ...verified, rationale: 'A reason', evidence_quote: 'This task only.' }).item;
  const shared = recordLearning(ctx, { ...verified, scope: other, scope_level: 'common',
    pattern: 'Other title', rationale: 'Private rationale', evidence_quote: 'Other task only.', evidence_path: 'other-private.md' }).item;
  const neverSelected = recordLearning(ctx, { ...verified, pattern: 'Unselected' }).item;
  const worker = { worker_id: 'local', scope };
  const refs = [local, shared].map(({ id, updated_at }) => ({ id, updated_at }));
  ctx.db.prepare(`INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at,prompt_lessons)
    VALUES ('local',?,'probe','mock','.','running','log','now',?)`).run(scope, JSON.stringify(refs));
  const read = (id, extra = {}) => workerLesson(ctx, { scope, id, ...extra }, worker);
  const detail = read(local.id);
  assert.equal(detail.evidence_quote, 'This task only.');
  assert.equal(detail.rationale, 'A reason');
  assert.equal(detail.original, undefined);
  assert.equal(read(shared.id).pattern, shared.pattern);
  assert.doesNotMatch(JSON.stringify(read(shared.id)), /other-private|Private rationale|Other task only/);
  assert.throws(() => read(local.id, { scope: other }), /unavailable/);
  assert.throws(() => read(neverSelected.id), /unavailable/);
  recordLearning(ctx, { ...verified, good_example: 'Changed since assignment.' });
  assert.throws(() => read(local.id), /unavailable/);
  ctx.db.exec("UPDATE workers SET status='done'");
  assert.throws(() => read(shared.id), /unavailable/);
});

test('explicit exclusions do not retrieve advice, role and scope conflicts resolve before the cap', t => {
  const ctx = createFixture(t).openContext();
  const select = (text, role = 'executor') => selectInjectedLearnings(ctx, { scope, text, role });
  const shared = { ...verified, pattern: 'Page numbering', when_it_happens: 'Document export' };
  const project = recordLearning(ctx, shared).item;
  const task = recordLearning(ctx, { ...shared, scope_level: 'task', good_example: 'Use Roman numerals.' }).item;
  recordLearning(ctx, { ...verified, role: 'research', pattern: '会议议程', when_it_happens: '安排会议' });
  recordLearning(ctx, { ...verified, role: 'executor', pattern: '会议议程', when_it_happens: '安排会议' });
  assert.deepEqual(select('Do not touch page numbering. Compare file sizes.'), []);
  assert.deepEqual(select('请勿安排会议，只改页边距'), []);
  assert.deepEqual(select('不要修改页边距，但要安排会议', 'research').map(i => i.role), ['research']);
  assert.deepEqual(select('Arrange page numbering. Skip document export.').map(i => i.id), [task.id]);
  assert.deepEqual(select('会议议程', 'verifier'), []);
  assert.throws(() => updateLearningEntry(ctx, { id: task.id, scope_level: 'project' }), /No changes saved/);
  assert.equal(history(ctx, task.id).count, 1);
  assert.equal(history(ctx, project.id).count, 1);
  assert.equal(queryLearning(ctx, { scope, query: shared.pattern }).count, 2);
  updateLearningEntry(ctx, { id: task.id, scope: other, verified_status: 'deprecated' });
  assert.equal(history(ctx, task.id).items[0].item.task_scope, scope);
  assert.deepEqual(select('Page numbering').map(i => i.id), [project.id]);
});
