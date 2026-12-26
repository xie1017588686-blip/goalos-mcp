import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { readIncoming } from '../src/glow/legacy-incoming.mjs'

const scope = 'p-aaaaaaaaaaaaaaaaaaaa/t-bbbbbbbbbbbbbbbbbbbb'
const otherScope = 'p-aaaaaaaaaaaaaaaaaaaa/t-cccccccccccccccccccc'
const cutoff = '2026-12-15T01:00:00.000Z'
const earlier = '2026-12-15T00:59:00.000Z'
const after = offset => '2026-12-15T01:00:' + String(offset).padStart(2, '0') + '.000Z'
const candidate = index => 'cand_' + index.toString(16).padStart(12, '0')
const submission = index => 'sub_' + index.toString(16).padStart(64, '0')
const privateData = 'E:\\LocalOnly\\source-and-account@example.test.md'

const schema = `
  CREATE TABLE learning_runs (run_id TEXT PRIMARY KEY, scope TEXT, status TEXT, started_at TEXT, finished_at TEXT);
  CREATE TABLE learning_candidates (
    candidate_id TEXT PRIMARY KEY, run_id TEXT, scope TEXT, status TEXT, created_at TEXT, pattern TEXT, evidence_path TEXT
  );
  CREATE INDEX idx_learning_candidates_scope ON learning_candidates(scope,status);
  CREATE TABLE workers (worker_id TEXT PRIMARY KEY, scope TEXT, started_at TEXT, name TEXT);
  CREATE INDEX idx_workers_scope ON workers(scope,started_at DESC);
  CREATE TABLE worker_return_bindings (worker_id TEXT PRIMARY KEY, host_kind TEXT, host_target TEXT);
  CREATE TABLE worker_returns (
    submission_id TEXT PRIMARY KEY, worker_id TEXT, created_at TEXT, received_at TEXT, delivery_state TEXT, board_path TEXT
  );
  CREATE INDEX idx_worker_returns_worker ON worker_returns(worker_id,created_at);
`

function lab(t) {
  const parent = fs.realpathSync(os.tmpdir())
  const scratch = fs.mkdtempSync(path.join(parent, 'glow-legacy-reader-'))
  const file = path.join(scratch, 'workbench.sqlite')
  const db = new DatabaseSync(file)
  t.after(() => {
    if (db.isOpen) db.close()
    assert.equal(path.dirname(fs.realpathSync(scratch)), parent)
    assert(path.basename(scratch).startsWith('glow-legacy-reader-'))
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 4 })
  })
  db.exec(schema)
  return { scratch, file, db }
}

function learn(db, index, {
  at = after(1), runStarted = earlier, runScope = scope, candidateScope = scope, runStatus = 'done',
  candidateStatus = 'pending_review', id = candidate(index),
} = {}) {
  const runId = 'run-' + index
  db.prepare('INSERT INTO learning_runs VALUES (?, ?, ?, ?, ?)').run(runId, runScope, runStatus, runStarted, at)
  db.prepare('INSERT INTO learning_candidates VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id, runId, candidateScope, candidateStatus, at, privateData, privateData,
  )
}

function deliver(db, index, {
  at = after(1), task = scope, transport = 'awaiting_controller',
  received = null, state = 'pending',
} = {}) {
  const workerId = 'worker-' + index
  db.prepare('INSERT INTO workers VALUES (?, ?, ?, ?)').run(workerId, task, earlier, privateData)
  db.prepare('INSERT INTO worker_return_bindings VALUES (?, ?, ?)').run(workerId, transport, privateData)
  db.prepare('INSERT INTO worker_returns VALUES (?, ?, ?, ?, ?, ?)').run(submission(index), workerId, at, received, state, privateData)
}

test('a learning job started before handoff remains visible when its result arrives after handoff', t => {
  const { file, db } = lab(t)
  learn(db, 1, { at: after(3) })
  learn(db, 2, { at: earlier })
  learn(db, 3, { at: cutoff })
  learn(db, 4, { at: after(4), candidateStatus: 'approved' })
  learn(db, 5, { at: after(5), runStatus: 'running' })
  learn(db, 6, { at: after(6), runScope: otherScope, candidateScope: otherScope })
  learn(db, 7, { at: after(7), runScope: otherScope })
  learn(db, 8, { at: after(8), candidateScope: scope.toUpperCase(), runScope: scope.toUpperCase() })
  db.close()

  const initialBytes = fs.readFileSync(file)
  const result = readIncoming(file, scope, '2026-12-15T01:00:00Z')
  assert.equal(result.available, true)
  assert.equal(result.partial, false)
  assert.deepEqual(result.items.map(({ key, status, time }) => [key, status, time]),
    [[candidate(1), 'awaiting_review', after(3)]])
  assert.equal(result.items[0].category, 'learning')
  assert.equal(result.items[0].awaited, true)
  assert.equal(result.items[0].evidence, candidate(1))
  assert(!JSON.stringify(result).includes('LocalOnly'))
  assert.deepEqual(fs.readFileSync(file), initialBytes)
  assert(!fs.existsSync(file + '-journal'))
})

test('a queued or unconfirmed host state does not override an actual receipt or original notify intent', t => {
  const { file, db } = lab(t)
  deliver(db, 1, { at: after(1), state: 'queued' })
  deliver(db, 2, { at: after(2), state: 'queued', received: after(4) })
  deliver(db, 3, { at: after(3), transport: null })
  deliver(db, 4, { at: after(4), state: 'board_write_unknown' })
  deliver(db, 5, { at: after(5), task: otherScope })
  deliver(db, 6, { at: cutoff })
  deliver(db, 7, { at: after(7), state: 'unknown' })
  deliver(db, 8, { at: after(8), transport: 'jumbled_transport' })
  deliver(db, 9, { at: after(9), transport: 'codex_queue', state: 'retryable' })
  deliver(db, 10, { at: after(10), state: 'invented_status' })
  db.close()
  const result = readIncoming(file, scope, cutoff)
  assert.equal(result.available, true)
  assert.deepEqual(result.items.map(({ key, status, received, awaited }) => [key, status, received, awaited]), [
    [submission(9), 'awaiting_review', false, true],
    [submission(7), 'awaiting_review', false, true],
    [submission(1), 'awaiting_review', false, true],
    [submission(3), 'notification_not_requested', false, false],
    [submission(2), 'received', true, false],
  ])
  assert(!JSON.stringify(result).includes('example.test'))
  const bounded = readIncoming(file, scope, cutoff, { limit: 2 })
  assert.equal(bounded.partial, true)
  assert.deepEqual(bounded.items.map(item => item.key), [submission(9), submission(7)])
})

test('a strict cutoff, local regular file, and known indexed schema are required', t => {
  const { file, db, scratch } = lab(t)
  learn(db, 1)
  db.close()
  assert.deepEqual(readIncoming(file, 'p-invalid', cutoff), {
    available: false, items: [], partial: false, reason: 'invalid_query',
  })
  for (const invalid of [undefined, '2026-12-15', '2026-12-15T01:00:00+00:00', '2026-02-30T01:00:00Z']) {
    assert.equal(readIncoming(file, scope, invalid).available, false)
  }
  assert.equal(readIncoming(path.join(scratch, 'missing.sqlite'), scope, cutoff).available, false)
  const link = path.join(scratch, 'linked.sqlite')
  fs.linkSync(file, link)
  assert.equal(readIncoming(link, scope, cutoff).available, false)
  assert.equal(readIncoming(file, scope, cutoff).available, false)
  fs.unlinkSync(link)
  const dir = path.join(scratch, 'plain')
  fs.mkdirSync(dir)
  fs.copyFileSync(file, path.join(dir, 'inside.sqlite'))
  const junction = path.join(scratch, 'point')
  fs.symlinkSync(dir, junction, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(readIncoming(path.join(junction, 'inside.sqlite'), scope, cutoff).available, false)

  const other = new DatabaseSync(file)
  try {
    other.exec('DROP INDEX idx_workers_scope')
    assert.equal(readIncoming(file, scope, cutoff).reason, 'unsupported_schema')
    other.exec('CREATE INDEX idx_workers_scope ON workers(scope,started_at DESC); PRAGMA user_version=1000')
    assert.equal(readIncoming(file, scope, cutoff).reason, 'unsupported_schema')
    other.exec('PRAGMA user_version=0')
    assert.equal(readIncoming(file, scope, cutoff).available, true)
  } finally {
    other.close()
  }
})

test('read committed WAL records only while the original sidecars already exist', t => {
  const { file, db } = lab(t)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
  learn(db, 1)
  assert(fs.existsSync(file + '-wal'))
  assert(fs.existsSync(file + '-shm'))
  const current = readIncoming(file, scope, cutoff)
  assert.equal(current.available, true)
  assert.deepEqual(current.items.map(item => item.key), [candidate(1)])
  db.close()
  assert(!fs.existsSync(file + '-wal') && !fs.existsSync(file + '-shm'))
  assert.equal(readIncoming(file, scope, cutoff).available, false)
  assert(!fs.existsSync(file + '-wal') && !fs.existsSync(file + '-shm'))
})

test('malformed receipt and candidate metadata cannot appear as valid new items', t => {
  const { file, db } = lab(t)
  learn(db, 1, { id: privateData })
  learn(db, 2, { at: 'about yesterday' })
  deliver(db, 3, { received: earlier })
  deliver(db, 4, { received: privateData })
  db.close()
  const result = readIncoming(file, scope, cutoff)
  assert.equal(result.available, true)
  assert.equal(result.partial, true)
  assert.deepEqual(result.items, [])
  assert(!JSON.stringify(result).includes('LocalOnly'))
  assert.deepEqual(readIncoming(file, otherScope, cutoff), { available: true, items: [], partial: false })
})
