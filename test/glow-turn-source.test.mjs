import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { compareSource, compareTurn, ensureSource, observeSource, observeTurn } from '../src/glow/turn-source.mjs'

const primary = { thread: 'eab1dd2d54a05cf4f01bd079', turn: '87c327e6-a800-4b80-89b9-86aa948f7d17' }
const anotherThread = { ...primary, thread: '8ef97cf9a17411fbe5c42ca6' }
const anotherTurn = { ...primary, turn: 'dca39fca-ab5f-4ac5-b0f6-8fd6ea3556ba' }
const message = '先做封面。补一条，深色版也留着对照。'
const append = '另补一句，时间线的日期用本地时区。'

function fixture(t) {
  const database = new DatabaseSync(':memory:')
  t.after(() => database.close())
  return database
}

test('exact comparison detects missing clauses, paraphrase and normalization', t => {
  const db = fixture(t)
  assert.equal(compareSource(db, { ...primary, text: message }).available, false)
  ensureSource(db)
  assert.deepEqual(compareSource(db, { ...primary, text: message }), {
    available: false, reason: 'not-observed'
  })
  assert.equal(observeSource(db, { ...primary, text: message }), true)
  assert.deepEqual(compareSource(db, { ...primary, text: message }), {
    available: true, matched: true, seen: 1
  })
  for (const text of ['先做封面。', '先做封面，同时保留深色版。', ' ' + message]) {
    assert.deepEqual(compareSource(db, { ...primary, text }), {
      available: true, matched: false, seen: 1
    })
  }
  const unicode = '日期采用 Cafe\u0301 格式。'
  assert.equal(observeSource(db, { ...anotherTurn, text: unicode }), true)
  assert.equal(compareSource(db, { ...anotherTurn, text: unicode.normalize('NFC') }).matched, false)
})

test('only one transport line ending may differ; do not normalize spaces or content', t => {
  const db = fixture(t)
  const raw = '先等等。\n这句话是我发给他的。'
  observeSource(db,{...primary,text:raw+'\n'})
  for(const text of [raw,raw+'\r\n',raw+'\n']) assert.equal(compareSource(db,{...primary,text}).matched,true)
  for(const text of [raw+' ',raw+'\n\n',raw.replace('\n',''),raw.slice(0,-1),' '+raw,raw+'确认']) {
    assert.equal(compareSource(db,{...primary,text}).matched,false)
  }
  assert.equal(compareSource(db,{...anotherThread,text:raw}).available,false)
})

test('distinct messages in one turn each match, and retransmission is idempotent', t => {
  const db = fixture(t)
  observeSource(db, { ...primary, text: message })
  observeSource(db, { ...primary, text: append })
  const original = db.prepare('SELECT min(observed_ms) AS observed FROM glow_turn_source').get().observed
  observeSource(db, { ...primary, text: message })
  assert.equal(db.prepare('SELECT min(observed_ms) AS observed FROM glow_turn_source').get().observed, original)
  for (const text of [message, append]) {
    assert.deepEqual(compareSource(db, { ...primary, text }), {
      available: true, matched: true, seen: 2
    })
  }
  assert.deepEqual(compareSource(db, { ...primary, text: message + '\n' + append }), {
    available: true, matched: false, seen: 2
  })
})

test('closed by default for wrong thread, wrong turn, unknown identity or malformed input', t => {
  const db = fixture(t)
  observeSource(db, { ...primary, text: message })
  for (const context of [anotherThread, anotherTurn, { thread: primary.thread }, { ...primary, turn: '../work' }]) {
    const result = compareSource(db, { ...context, text: message })
    assert.equal(result.available, false)
    assert.equal(Object.hasOwn(result, 'matched'), false)
  }
  for (const text of ['', ['not', 'text'], '字'.repeat(65537)]) {
    assert.equal(observeSource(db, { ...primary, text }), false)
    assert.deepEqual(compareSource(db, { ...primary, text }), {
      available: false, reason: 'input-unavailable'
    })
  }
})

test('expired or future observations remain unavailable and later observation prunes expiry', t => {
  const db = fixture(t)
  observeSource(db, { ...primary, text: message })
  db.prepare('UPDATE glow_turn_source SET observed_ms=?').run(Date.now() + 60000)
  assert.equal(compareSource(db, { ...primary, text: message }).available, false)
  db.prepare('UPDATE glow_turn_source SET observed_ms=?').run(Date.now() - 21 * 60 * 1000)
  assert.equal(compareSource(db, { ...primary, text: message }).available, false)
  observeSource(db, { ...anotherTurn, text: append })
  assert.equal(db.prepare('SELECT count(*) AS count FROM glow_turn_source').get().count, 1)
})

test('SQLite carries only scoped fingerprints, lengths and observation time', t => {
  const db = fixture(t)
  observeSource(db, { ...primary, text: message })
  observeSource(db, { ...anotherTurn, text: message })
  const rows = db.prepare('SELECT * FROM glow_turn_source').all()
  assert.equal(rows.length, 2)
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['code_units', 'fingerprint', 'observed_ms', 'scope'])
    assert.equal(row.code_units, message.length)
    assert.equal(row.scope.length, 32)
    assert.equal(row.fingerprint.length, 32)
    assert.equal(typeof row.observed_ms, 'number')
    const values = Object.values(row).map(value =>
      value instanceof Uint8Array ? Buffer.from(value).toString('hex') : String(value)).join(' ')
    for (const value of [primary.thread, primary.turn, anotherTurn.turn, message]) {
      assert.equal(values.includes(value), false)
    }
  }
  assert.notDeepEqual(rows[0].fingerprint, rows[1].fingerprint)
})

function locations(t) {
  const base = fs.realpathSync(os.tmpdir())
  const fixture = fs.mkdtempSync(path.join(base, 'glow-turn-fixture-'))
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(fixture)), base)
    assert.ok(path.basename(fixture).startsWith('glow-turn-fixture-'))
    fs.rmSync(fixture, { recursive: true, force: true })
  })
  const data = path.join(fixture, 'work data')
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(data, 'glow.json'), '{}')
  const directory = path.join(data, '.turn-source')
  return { fixture, data, directory, file: path.join(directory, 'turns.sqlite') }
}

test('independent cache is not attached to the main database and survives a process boundary', t => {
  const { data, directory, file } = locations(t)
  const args = { ...primary, text: message }
  assert.deepEqual(compareTurn(data, args), { available: false, reason: 'not-observed' })
  assert.equal(fs.existsSync(directory), false)
  assert.equal(observeTurn(data, args), true)
  assert.deepEqual(fs.readdirSync(directory), ['turns.sqlite'])
  assert.deepEqual(fs.readdirSync(data).sort(), ['.turn-source', 'glow.json'])
  const output = execFileSync(process.execPath, ['--input-type=module', '-e',
    'const {compareTurn}=await import(process.argv[1]);' +
    'console.log(JSON.stringify(compareTurn(process.argv[2],JSON.parse(process.argv[3]))));',
    new URL('../src/glow/turn-source.mjs', import.meta.url).href, data, JSON.stringify(args)
  ], { encoding: 'utf8', timeout: 5000 })
  assert.deepEqual(JSON.parse(output), { available: true, matched: true, seen: 1 })
  assert.equal(fs.readFileSync(file).includes(Buffer.from(message)), false)
})

test('the cache scope cannot follow a copied database into another home', t => {
  const { data, fixture, file } = locations(t)
  assert.equal(observeTurn(data, { ...primary, text: message }), true)
  const another = path.join(fixture, 'another home')
  const target = path.join(another, '.turn-source')
  fs.mkdirSync(another)
  fs.mkdirSync(target, { mode: 0o700 })
  fs.writeFileSync(path.join(another, 'glow.json'), '{}')
  fs.copyFileSync(file, path.join(target, 'turns.sqlite'))
  assert.equal(compareTurn(another, { ...primary, text: message }).available, false)
})

test('a substituted, hard-linked or sidecar-bearing database is never used', t => {
  const { data, directory, fixture, file } = locations(t)
  const other = path.join(fixture, 'unrelated.sqlite')
  const db = new DatabaseSync(other)
  db.exec('CREATE TABLE example (id INTEGER); INSERT INTO example VALUES (42)')
  db.close()
  const initial = fs.readFileSync(other)
  const args = { ...primary, text: message }
  fs.mkdirSync(directory, { mode: 0o700 })
  fs.linkSync(other, file)
  assert.equal(observeTurn(data, args), false)
  assert.equal(compareTurn(data, args).available, false)
  assert.deepEqual(fs.readFileSync(other), initial)
  fs.unlinkSync(file)
  fs.copyFileSync(other, file)
  assert.equal(observeTurn(data, args), false)
  assert.equal(compareTurn(data, args).available, false)
  assert.deepEqual(fs.readFileSync(file), initial)
  fs.unlinkSync(file)
  fs.writeFileSync(file + '-wal', 'Unrelated synthetic fixture.')
  assert.equal(observeTurn(data, args), false)
  assert.equal(fs.existsSync(file), false)
})

test('a linked cache directory is rejected before touching its target', t => {
  const { data, directory, fixture } = locations(t)
  const target = path.join(fixture, 'non-cache folder')
  fs.mkdirSync(target)
  fs.symlinkSync(target, directory, process.platform === 'win32' ? 'junction' : 'dir')
  const args = { ...primary, text: message }
  assert.equal(observeTurn(data, args), false)
  assert.equal(compareTurn(data, args).available, false)
  assert.deepEqual(fs.readdirSync(target), [])
  fs.unlinkSync(directory)
})
