import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createFixture, lesson, scope } from './fixtures.mjs';
import { queryLearning, recordLearning, selectInjectedLearnings } from '../src/learning.mjs';
import { rankLessons } from '../src/lesson-ranking.mjs';

const verified = { ...lesson, scope, verified_status: 'verified' };
const select = (ctx, text, options) => selectInjectedLearnings(ctx, { scope, text, ...options });

test('search the full eligible pool, ignoring write count and unrelated local history', t => {
  const ctx = createFixture(t).openContext();
  const relevant = recordLearning(ctx, { ...verified, scope_level: 'common',
    pattern: '原画方向', when_it_happens: '对齐侧面参考图' }).item;
  for (let i = 0; i < 105; ++i) {
    recordLearning(ctx, { ...verified, pattern: '字幕排版' + i, when_it_happens: '调整字幕行距' });
  }
  ctx.db.exec("UPDATE learnings SET hit_count=999 WHERE project='sample'");
  const rows = select(ctx, '核对侧面参考图有没有翻转');
  assert.deepEqual(rows.map(x => x.id), [relevant.id]);
  assert.equal(select(ctx, '修改字幕行距').length, 8);
  assert.deepEqual(select(ctx, '修复数据库连接'), []);
  assert.deepEqual(select(ctx, '继续'), []);
  assert.equal(queryLearning(ctx, { scope, limit: 999 }).count, 100);
  ctx.config.autoLearn.maxInject = 0;
  assert.deepEqual(select(ctx, '原画方向', { limit: 12 }), []);
  assert.equal(queryLearning(ctx, { scope, query: '原画方向' }).count, 1);
});

test('versioned assignments respect role, approval, scope and exact duplicates', t => {
  const ctx = createFixture(t).openContext();
  const saved = recordLearning(ctx, verified).item;
  recordLearning(ctx, { ...verified, scope_level: 'common' });
  recordLearning(ctx, { ...verified, role: 'verifier', good_example: 'Verifier only' });
  recordLearning(ctx, { ...verified, pattern: 'completion receipt stale', verified_status: 'deprecated' });
  recordLearning(ctx, { ...verified, pattern: 'completion receipt draft', verified_status: 'unverified' });
  recordLearning(ctx, { ...verified, scope_level: 'task', scope: 'sample/other', good_example: 'Private' });
  const text = 'Obtain the completion receipt';
  assert.deepEqual(select(ctx, text).map(x => x.id), [saved.id]);
  assert.equal(select(ctx, text, { role: 'verifier' }).length, 2);
  assert.deepEqual(select(ctx, 'dispatch means completion only if acknowledged').map(x => x.id), []);
  assert.deepEqual(select(ctx, 'applies to dispatched work'), []);
  assert.equal(queryLearning(ctx, { scope, query: 'dispatch means completion' }).count, 5);
});

test('similar topics can yield to distinct topics but opposing guidance is not silently merged', () => {
  const row = { ...verified, scope_level: 'project', updated_at: '2026-01-01' };
  const rows = [{ ...row, id: 1 }, { ...row, id: 2, good_example: 'Do not wait' },
    { ...row, id: 3, pattern: 'Validate artifact paths', when_it_happens: 'Artifact paths' }];
  const text = 'completion receipt from worker finishing a task, validate artifact paths';
  assert.equal(rankLessons(rows, text, 3).length, 3);
  assert(rankLessons(rows, text, 2).some(x => x.id === 3));
});

test('task-level writes and project-level writes with the same name survive reopening', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const first = recordLearning(ctx, { ...verified, scope_level: 'task' });
  const other = { ...verified, scope: 'sample/other', scope_level: 'task' };
  recordLearning(ctx, other);
  recordLearning(ctx, verified);
  const updated = recordLearning(ctx, { ...other, good_example: 'Only here' });
  assert.equal(updated.item.hit_count, 2);
  assert.notEqual(first.item.id, updated.item.id);
  const snapshot = JSON.parse(readFileSync(updated.snapshot_path));
  assert.deepEqual(snapshot.items.map(i => i.task_scope).sort(), ['', 'sample/other', scope]);
  fixture.closeContext();
  const items = queryLearning(fixture.openContext(), { scope, include_meta: true }).items;
  assert.equal(items.length, 2);
  assert.equal(items[0].id, first.item.id);
  assert.equal(items[0].hit_count, 1);
});

function oldDatabase(fixture, extra) {
  const ctx = fixture.openContext();
  const row = recordLearning(ctx, verified).item;
  const file = path.join(fixture.root, 'runtime/state/workbench.sqlite');
  fixture.closeContext();
  const db = new DatabaseSync(file);
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='learnings'").get().sql;
  db.exec('ALTER TABLE learnings RENAME TO previous');
  db.exec(sql.replace('pattern, scope_level, task_scope)', 'pattern)'));
  db.exec('INSERT INTO learnings SELECT * FROM previous; DROP TABLE previous; ALTER TABLE workers DROP COLUMN prompt_lessons');
  if (extra) db.exec('ALTER TABLE learnings ADD COLUMN custom INTEGER');
  db.close();
  return { file, row };
}

test('upgrade preserves ids, content and integrity, and is idempotent', t => {
  const fixture = createFixture(t);
  const { row } = oldDatabase(fixture);
  for (let i = 0; i < 2; i++) {
    const ctx = fixture.openContext();
    assert.deepEqual(ctx.db.prepare('SELECT * FROM learnings WHERE id=?').get(row.id), row);
    assert.equal(ctx.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(ctx.db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.doesNotThrow(() => ctx.db.prepare('SELECT prompt_lessons FROM workers'));
    const task = recordLearning(ctx, { ...verified, scope_level: 'task' });
    assert.notEqual(row.id, task.item.id);
    fixture.closeContext();
  }
});

test('unknown legacy columns roll back the whole upgrade', t => {
  const fixture = createFixture(t);
  const { file, row } = oldDatabase(fixture, true);
  assert.throws(() => fixture.openContext(), /rolled back/);
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare('SELECT id,custom FROM learnings').get().id, row.id);
    assert.throws(() => db.prepare('SELECT prompt_lessons FROM workers'));
    assert.throws(() => db.prepare('SELECT * FROM learnings_legacy'));
  } finally { db.close(); }
});
