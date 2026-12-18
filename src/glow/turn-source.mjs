import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const TTL_MS = 20 * 60 * 1000
const MAX_TEXT_LENGTH = 65536
const CACHE_DIR = '.turn-source'
const CACHE_FILE = 'turns.sqlite'
const APPLICATION_ID = 0x47545331
const WINDOWS = process.platform === 'win32'
const threadPattern = /^[a-f0-9]{24}$/
const turnPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

function hashContext(thread, turn, namespace) {
  if (typeof thread !== 'string' || !threadPattern.test(thread)) return null
  if (typeof turn !== 'string' || !turnPattern.test(turn)) return null
  return createHash('sha256').update('glowos:turn-source:scope:v1\0')
    .update(thread).update('\0').update(turn).update('\0').update(namespace).digest()
}

function textHash(scope, text) {
  if (typeof text !== 'string' || !text.length || text.length > MAX_TEXT_LENGTH) return null
  // Preserve the exact string. The same input in a different turn has a different hash.
  return createHash('sha256').update('glowos:turn-source:input:v1\0')
    .update(scope).update(text, 'utf16le').digest()
}

function removeExpired(db, now) {
  db.prepare('DELETE FROM glow_turn_source WHERE observed_ms <= ?').run(now - TTL_MS)
}

export function ensureSource(db) {
  db.exec('CREATE TABLE IF NOT EXISTS glow_turn_source (' +
    'scope BLOB NOT NULL CHECK(length(scope)=32), ' +
    'fingerprint BLOB NOT NULL CHECK(length(fingerprint)=32), ' +
    'code_units INTEGER NOT NULL CHECK(code_units BETWEEN 1 AND 65536), ' +
    'observed_ms INTEGER NOT NULL, PRIMARY KEY(scope,fingerprint)) WITHOUT ROWID')
  db.exec('CREATE INDEX IF NOT EXISTS glow_turn_source_expiry ON glow_turn_source(observed_ms)')
}

// The caller must already have verified the host's ordinary UserPromptSubmit
// event and the workspace's current capture settings. Never call for tool inputs.
export function observeSource(db, { thread, turn, text } = {}) {
  return observe(db, thread, turn, text, '')
}

function observe(db, thread, turn, text, namespace) {
  const scope = hashContext(thread, turn, namespace)
  if (!scope) return false
  const fingerprint = textHash(scope, text)
  if (!fingerprint) return false
  const now = Date.now()
  ensureSource(db)
  removeExpired(db, now)
  db.prepare('INSERT OR IGNORE INTO glow_turn_source ' +
    '(scope,fingerprint,code_units,observed_ms) VALUES (?,?,?,?)')
    .run(scope, fingerprint, text.length, now)
  return true
}

// A match concerns the input passed in for one message. It does not attest to
// what the agent understood or to delivery of every message in the same turn.
export function compareSource(db, { thread, turn, text } = {}) {
  return compare(db, thread, turn, text, '')
}

function compare(db, thread, turn, text, namespace) {
  const scope = hashContext(thread, turn, namespace)
  if (!scope) return { available: false, reason: 'context-unavailable' }
  const fingerprint = textHash(scope, text)
  if (!fingerprint) return { available: false, reason: 'input-unavailable' }
  const now = Date.now()
  let row
  try {
    row = db.prepare('SELECT count(*) AS seen, max(fingerprint = ? AND code_units = ?) AS matched ' +
      'FROM glow_turn_source WHERE scope = ? AND observed_ms > ? AND observed_ms <= ?')
      .get(fingerprint, text.length, scope, now - TTL_MS, now)
  } catch {
    return { available: false, reason: 'source-unavailable' }
  }
  if (!row.seen) return { available: false, reason: 'not-observed' }
  // Codex may include one final transport newline in its hook envelope.
  // Preserve the original fingerprints. Never trim speech, merge messages
  // or fold interior newlines, multiple blank lines or Unicode differences.
  if (!row.matched) {
    const body = text.replace(/\r?\n$/, '')
    if (body && !/[\r\n]$/.test(body)) {
      const alternatives = [body, body+'\n', body+'\r\n'].filter(x => x!==text && x.length<=MAX_TEXT_LENGTH)
      const find = db.prepare('SELECT 1 FROM glow_turn_source WHERE scope=? AND fingerprint=? AND code_units=? AND observed_ms>? AND observed_ms<=?')
      if (alternatives.some(x=>find.get(scope,textHash(scope,x),x.length,now-TTL_MS,now))) {
        return {available:true,matched:true,seen:row.seen,transportEnding:true}
      }
    }
  }
  return { available: true, matched: Boolean(row.matched), seen: row.seen }
}

function invalidPath() {
  return Object.assign(new Error('Unavailable cache path'), { code: 'GLOW_TURN_PATH' })
}

const getStat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
const key = value => WINDOWS ? value.toLowerCase() : value

function plainDirectory(file) {
  const stat = getStat(file)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw invalidPath()
  if (key(fs.realpathSync.native(file)) !== key(file)) throw invalidPath()
  return stat
}

function plainFile(file) {
  const stat = getStat(file)
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
      key(fs.realpathSync.native(file)) !== key(file))) throw invalidPath()
  return stat
}

function sameEntry(expected, actual) {
  return actual && expected.dev === actual.dev && expected.ino === actual.ino &&
    expected.birthtimeNs === actual.birthtimeNs
}

function ordinaryHome(home) {
  if (typeof home !== 'string' || !path.isAbsolute(home) ||
      (WINDOWS && !/^[a-z]:[\\/]/i.test(home))) throw invalidPath()
  const location = path.resolve(home)
  if (location === path.parse(location).root) throw invalidPath()
  const stamp = plainDirectory(location)
  const witness = plainFile(path.join(location, 'glow.json'))
  if (!witness || witness.size > 65536n) throw invalidPath()
  return { location, stamp }
}

function noSidecars(file) {
  for (const name of ['-journal', '-wal', '-shm']) {
    if (getStat(file + name)) throw invalidPath()
  }
}

function currentCache(home, create) {
  const { location, stamp } = ordinaryHome(home)
  const directory = path.join(location, CACHE_DIR)
  if (!getStat(directory)) {
    if (!create) return null
    try { fs.mkdirSync(directory, { mode: 0o700 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  const parent = plainDirectory(directory)
  if (typeof process.getuid === 'function' &&
      (parent.uid !== BigInt(process.getuid()) || (parent.mode & 0o077n) !== 0n)) throw invalidPath()
  const file = path.join(directory, CACHE_FILE)
  noSidecars(file)
  let before = plainFile(file), created = false
  if (!before) {
    if (!create) return null
    let fd
    try {
      fd = fs.openSync(file, 'wx', 0o600)
      before = fs.fstatSync(fd, { bigint: true })
      created = true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      before = plainFile(file)
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }
  if (!before) throw invalidPath()
  if (typeof process.getuid === 'function' &&
      (before.uid !== BigInt(process.getuid()) || (before.mode & 0o077n) !== 0n)) throw invalidPath()
  const verify = () => {
    if (!sameEntry(stamp,plainDirectory(location)) || !sameEntry(parent,plainDirectory(directory)) ||
        !sameEntry(before,plainFile(file))) throw invalidPath()
    noSidecars(file)
  }
  verify()
  return { file, verify, created, namespace: key(location) }
}

function withCache(home, write, handle, fallback) {
  let db
  try {
    const cache = currentCache(home, write)
    if (!cache) return fallback('not-observed')
    db = new DatabaseSync(cache.file, { readOnly: !write, timeout: 100, allowExtension: false })
    cache.verify()
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
    const app = db.prepare('PRAGMA application_id').get().application_id
    if (write && cache.created && app === 0) {
      db.exec('PRAGMA journal_mode=MEMORY; PRAGMA secure_delete=ON; BEGIN IMMEDIATE')
      ensureSource(db)
      db.exec('PRAGMA application_id=' + APPLICATION_ID + '; COMMIT')
    } else {
      if (app !== APPLICATION_ID) return fallback('source-unavailable')
      if (write) db.exec('PRAGMA journal_mode=MEMORY; PRAGMA secure_delete=ON')
    }
    cache.verify()
    const result = handle(db, cache.namespace)
    cache.verify()
    return result
  } catch {
    return fallback('source-unavailable')
  } finally {
    db?.close()
  }
}

export function observeTurn(home, { thread, turn, text } = {}) {
  if (typeof thread !== 'string' || !threadPattern.test(thread) ||
      typeof turn !== 'string' || !turnPattern.test(turn) ||
      typeof text !== 'string' || !text.length || text.length > MAX_TEXT_LENGTH) return false
  return withCache(home, true, (db, namespace) => observe(db, thread, turn, text, namespace), () => false)
}

export function compareTurn(home, { thread, turn, text } = {}) {
  const unavailable = reason => ({ available: false, reason })
  if (typeof thread !== 'string' || !threadPattern.test(thread) ||
      typeof turn !== 'string' || !turnPattern.test(turn)) return unavailable('context-unavailable')
  if (typeof text !== 'string' || !text.length || text.length > MAX_TEXT_LENGTH)
    return unavailable('input-unavailable')
  return withCache(home, false, (db, namespace) => compare(db, thread, turn, text, namespace), unavailable)
}
