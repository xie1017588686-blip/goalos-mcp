import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const scopePattern = /^p-[a-f0-9]{20}\/t-[a-f0-9]{20}$/
const candidatePattern = /^cand_[a-f0-9]{12}$/
const submissionPattern = /^sub_[a-f0-9]{64}$/
const sqliteMagic = Buffer.from('SQLite format 3\0')
const requiredTables = ['learning_candidates', 'learning_runs', 'workers', 'worker_return_bindings', 'worker_returns']

const readLearning = `
  SELECT c.candidate_id AS id, c.created_at AS time, l.finished_at
  FROM learning_candidates AS c INDEXED BY idx_learning_candidates_scope
  CROSS JOIN learning_runs AS l ON l.run_id = c.run_id AND l.scope = c.scope COLLATE BINARY
  WHERE c.scope = ? COLLATE BINARY AND c.status = 'pending_review' AND c.created_at > ?
    AND l.status = 'done' AND l.finished_at IS NOT NULL
  ORDER BY c.created_at DESC, c.candidate_id
  LIMIT ?
`

const readDeliveries = `
  SELECT r.submission_id AS id, r.created_at AS time, r.received_at,
         r.delivery_state, b.host_kind
  FROM workers AS w INDEXED BY idx_workers_scope
  CROSS JOIN worker_returns AS r INDEXED BY idx_worker_returns_worker ON r.worker_id = w.worker_id
  CROSS JOIN worker_return_bindings AS b ON b.worker_id = w.worker_id
  WHERE w.scope = ? COLLATE BINARY AND r.created_at > ?
    AND r.delivery_state IN ('pending', 'queued', 'retryable', 'unknown')
    AND (b.host_kind IS NULL OR b.host_kind IN ('awaiting_controller', 'codex_queue'))
  ORDER BY (r.received_at IS NULL AND b.host_kind IS NOT NULL) DESC,
           r.created_at DESC, r.submission_id
  LIMIT ?
`

function utcIso(value) {
  if (typeof value !== 'string') return null
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value)
  if (!match) return null
  const canonical = match[1] + '.' + (match[2] ?? '').padEnd(3, '0') + 'Z'
  const date = new Date(canonical)
  return Number.isFinite(date.getTime()) && date.toISOString() === canonical ? canonical : null
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino
}

function regularFile(file) {
  const st = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (st && (!st.isFile() || st.nlink !== 1n || path.relative(file, fs.realpathSync.native(file)) !== '')) {
    throw new Error('Unsafe source file')
  }
  return st
}

function inspectSource(location) {
  if (typeof location !== 'string' || !path.isAbsolute(location) || /[\0\r\n]/.test(location)) {
    throw new Error('Expected a configured local source')
  }
  const root = path.parse(location).root
  if (process.platform === 'win32' && !/^[a-z]:[\\/]$/i.test(root)) {
    throw new Error('Expected a local drive')
  }
  const parts = location.slice(root.length).split(process.platform === 'win32' ? /[\\/]/ : /\//)
  if (parts.some(part => !part || part === '..' || part === '.' ||
    (process.platform === 'win32' && /:|[\s.]$/.test(part)))) {
    throw new Error('Unsafe source directory')
  }

  let dir = root
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part)
    if (!fs.lstatSync(dir).isDirectory() || path.relative(dir, fs.realpathSync.native(dir)) !== '') {
      throw new Error('Unsafe source directory')
    }
  }
  const file = path.join(dir, parts.at(-1))
  const entry = regularFile(file)
  if (!entry) throw new Error('Missing source')
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  let walMode
  try {
    const opened = fs.fstatSync(fd, { bigint: true })
    const header = Buffer.alloc(20)
    if (!opened.isFile() || opened.nlink !== 1n || !sameFile(entry, opened) ||
        fs.readSync(fd, header, 0, header.length, 0) !== header.length ||
        !header.subarray(0, sqliteMagic.length).equals(sqliteMagic)) {
      throw new Error('Unrecognized source')
    }
    const [writeVersion, readVersion] = header.subarray(18, 20)
    if (writeVersion !== readVersion || (readVersion !== 1 && readVersion !== 2)) {
      throw new Error('Unrecognized source format')
    }
    walMode = readVersion === 2
  } finally {
    fs.closeSync(fd)
  }

  const wal = regularFile(file + '-wal')
  const shm = regularFile(file + '-shm')
  const rollback = regularFile(file + '-journal')
  // SQLite may create WAL sidecars in a writable directory even for a read-only db.
  // Require the live source to supply them. Never ignore committed WAL changes.
  if (rollback || (walMode ? !wal || !shm : wal || shm)) {
    throw new Error('Source journal is unavailable')
  }
  return { file, entry }
}

function schemaSupported(db) {
  if (db.prepare('PRAGMA main.user_version').get().user_version !== 0) return false
  const ordinaryTables = new Set(db.prepare('PRAGMA main.table_list').all()
    .filter(row => row.type === 'table' && row.schema === 'main')
    .map(row => row.name))
  return requiredTables.every(name => ordinaryTables.has(name))
}

function learningItem(row, cutoff) {
  const time = utcIso(row.time)
  const completed = utcIso(row.finished_at)
  if (!time || time <= cutoff || !completed || completed > time || !candidatePattern.test(row.id)) return null
  return {
    key: row.id, category: 'learning', title: '有一条经验待判断',
    summary: '沿候选编号查看原件，判断这条经验是否影响当前工作。',
    evidence: row.id, time, status: 'awaiting_review', received: false, awaited: true,
  }
}

function deliveryItem(row, cutoff) {
  const time = utcIso(row.time)
  const actualReceipt = row.received_at === null ? null : utcIso(row.received_at)
  if (!time || time <= cutoff || !submissionPattern.test(row.id) ||
      (row.received_at !== null && (!actualReceipt || actualReceipt < time))) return null
  const received = actualReceipt !== null
  const awaited = row.host_kind !== null && !received
  const status = received ? 'received' : awaited ? 'awaiting_review' : 'notification_not_requested'
  const summaries = {
    received: '旧账已有实收。若要判断是否通过，仍需查阅原件。',
    awaiting_review: '有交件登记。请沿编号核实原件、当前版本和实际收件。',
    notification_not_requested: '有交件登记，当次没有请求主动通知。',
  }
  return {
    key: row.id, category: 'delivery', title: awaited ? '有一项交件待核实' : '交件记录',
    summary: summaries[status], evidence: row.id, time, status, received, awaited,
  }
}

function unavailable(reason) {
  return { available: false, items: [], partial: false, reason }
}

// location comes from trusted local configuration, never a user prompt, MCP
// argument, citation, or old receipt. This reader never imports or queues work.
export function readIncoming(location, scope, afterIso, { limit = 20 } = {}) {
  const cutoff = utcIso(afterIso)
  if (typeof scope !== 'string' || !scopePattern.test(scope) || !cutoff ||
      !Number.isSafeInteger(limit) || limit < 1) {
    return unavailable('invalid_query')
  }

  const cap = Math.min(limit, 50)
  let db
  try {
    const { file, entry } = inspectSource(location)
    db = new DatabaseSync(file, { readOnly: true, timeout: 125, allowExtension: false })
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN')
    if (!schemaSupported(db)) return unavailable('unsupported_schema')

    let queries
    try {
      queries = [db.prepare(readLearning), db.prepare(readDeliveries)]
    } catch {
      return unavailable('unsupported_schema')
    }
    const [rawLearning, rawDeliveries] = queries.map(query => query.all(scope, cutoff, cap + 1))
    const rows = [
      ...rawLearning.map(row => learningItem(row, cutoff)),
      ...rawDeliveries.map(row => deliveryItem(row, cutoff)),
    ]
    const items = rows.filter(Boolean).sort((left, right) =>
      Number(right.awaited) - Number(left.awaited) ||
      right.time.localeCompare(left.time) || left.key.localeCompare(right.key))
    db.exec('COMMIT')
    const finished = regularFile(file)
    if (!finished || !sameFile(entry, finished)) return unavailable('source_unavailable')
    return {
      available: true, items: items.slice(0, cap),
      partial: items.length > cap || items.length < rows.length,
    }
  } catch {
    return unavailable('source_unavailable')
  } finally {
    try { db?.close() } catch { /* No source path or SQLite error leaves the reader. */ }
  }
}
