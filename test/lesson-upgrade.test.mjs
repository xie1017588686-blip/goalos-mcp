import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createFixture, lesson, scope } from './fixtures.mjs';
import { recordLearning } from '../src/learning.mjs';

// Exercise the old writer's actual conflict target on a database that has
// never been opened by the new version.
const oldWrite = `INSERT INTO learnings
  (project, role, pattern, when_it_happens, bad_example, good_example, check_how,
   scope_limit, evidence_path, updated_at)
  VALUES ('sample', 'all', 'receipt', 'when', 'avoid', ?, 'check', 'limit', 'a.md', 'then')
  ON CONFLICT(project, role, pattern) DO UPDATE SET good_example=excluded.good_example`;

function legacy(t) {
  const fixture = createFixture(t);
  const state = path.join(fixture.root, 'runtime', 'state');
  mkdirSync(state, { recursive: true });
  const file = path.join(state, 'workbench.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE learnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, role TEXT NOT NULL,
      pattern TEXT NOT NULL, when_it_happens TEXT NOT NULL, bad_example TEXT NOT NULL,
      good_example TEXT NOT NULL, check_how TEXT NOT NULL, scope_limit TEXT NOT NULL,
      evidence_path TEXT NOT NULL, verified_status TEXT NOT NULL DEFAULT 'unverified',
      hit_count INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,
      scope_level TEXT NOT NULL DEFAULT 'project', task_scope TEXT NOT NULL DEFAULT '',
      project_name TEXT NOT NULL DEFAULT '', UNIQUE(project, role, pattern));
    CREATE TABLE unrelated (id INTEGER PRIMARY KEY, parent INTEGER REFERENCES unrelated(id), payload TEXT);
    PRAGMA wal_checkpoint(TRUNCATE);`);
  db.prepare(oldWrite).run('original');
  db.exec("INSERT INTO unrelated VALUES (1, 1, 'pending WAL frame'); UPDATE sqlite_sequence SET seq=42 WHERE name='learnings'");
  return { fixture, db, state, file, backups: () => readdirSync(state).filter(n => n.startsWith('pre-scope-')) };
}

test('first upgrade snapshots the committed WAL and old schema once, and restores a working old writer', t => {
  const { fixture, db, state, file, backups } = legacy(t);
  try {
    assert.ok(statSync(file + '-wal').size > 0);
    const ctx = fixture.openContext();
    assert.equal(ctx.db.prepare('SELECT good_example FROM learnings').get().good_example, 'original');
    assert.ok(recordLearning(ctx, { ...lesson, scope }).item.id > 42);
  } finally { db.close(); }
  fixture.closeContext();
  fixture.openContext();
  fixture.closeContext();
  assert.equal(backups().length, 1);
  const dir = path.join(state, backups()[0]);
  const snapshot = path.join(dir, 'workbench.sqlite');
  if (process.platform !== 'win32') {
    assert.equal(statSync(dir).mode & 0o077, 0);
    assert.equal(statSync(snapshot).mode & 0o077, 0);
  }
  const copy = path.join(fixture.root, 'restored.sqlite');
  copyFileSync(snapshot, copy);
  const restored = new DatabaseSync(copy);
  try {
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(restored.prepare('SELECT payload FROM unrelated').get().payload, 'pending WAL frame');
    assert.equal(restored.prepare("SELECT 1 FROM sqlite_master WHERE name='workers'").get(), undefined);
    assert.equal(restored.prepare('SELECT good_example FROM learnings').get().good_example, 'original');
    restored.prepare(oldWrite).run('after restore');
    assert.equal(restored.prepare('SELECT good_example FROM learnings').get().good_example, 'after restore');
  } finally { restored.close(); }
});

test('a failed snapshot check leaves the original DB writable, without installing any new schema', t => {
  const { fixture, db, backups } = legacy(t);
  try {
    db.exec("PRAGMA foreign_keys=OFF; INSERT INTO unrelated VALUES (2, 404, 'broken'); PRAGMA foreign_keys=ON");
    assert.throws(() => fixture.openContext(), /Invalid pre-upgrade SQLite snapshot/);
    assert.deepEqual(backups(), []);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='workers'").get(), undefined);
    db.prepare(oldWrite).run('still writable');
    db.exec('DELETE FROM unrelated WHERE parent=404');
    assert.equal(fixture.openContext().db.prepare('SELECT good_example FROM learnings').get().good_example, 'still writable');
    assert.equal(backups().length, 1);
  } finally { db.close(); }
});
