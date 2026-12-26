import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ensureContinuity } from '../src/glow/continuity.mjs'
import { ensureImpacts } from '../src/glow/impacts.mjs'
import { createWork, remember } from '../src/glow/journal.mjs'
import { auditMemorySnapshot } from '../src/glow/memory-audit.mjs'
import { ensurePoints } from '../src/glow/points.mjs'
import { openStore } from '../src/glow/store.mjs'
import { ensureOverrides } from '../src/glow/validity.mjs'

const cutoff = '2026-11-10T00:00:00.000Z'
const beforeCorrection = '2026-11-04T00:00:00.000Z'
const sensitiveMarker = 'SYNTHETIC_PRIVATE_MATERIAL'
const cli = fileURLToPath(new URL('../scripts/glow-audit.mjs', import.meta.url))

function fixture(t, prepare, features = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'glow-memory-audit-'))
  const file = path.join(dir, 'fixture 测试 #% SQLite.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openStore(file, dir)
  try {
    if (features) {
      ensureContinuity(db)
      ensurePoints(db)
      ensureImpacts(db)
      ensureOverrides(db)
    }
    const { id: work } = createWork(db, { title: `Work ${sensitiveMarker}` })
    function add(name, options = {}) {
      const { at = '2026-11-01T00:00:00.000Z', ...args } = options
      const result = remember(db, {
        work, kind: 'progress', title: name + ' ' + sensitiveMarker,
        body: 'Body ' + sensitiveMarker, source: `C:/${sensitiveMarker}/original.txt`,
        occurred: at, ...args,
      }, 'local')
      db.prepare('UPDATE events SET recorded=? WHERE id=?').run(at, result.id)
      return result.id
    }
    const result = prepare(db, add, work)
    return { file, dir, work, ...result }
  } finally {
    db.close()
  }
}

const entryIds = finding => finding.items.map(item => item.entryId).sort()

test('checks declared review and stale refs with normal citations and earlier time as controls', t => {
  const source = fixture(t, (db, add, work) => {
    const old = add('original', { kind: 'evidence' })
    const linked = add('declared dependency', { refs: [old] })
    const secondHop = add('second dependency', { refs: [linked] })
    const loose = add('ordinary citation only', { refs: [old, old] })
    const looseSecond = add('citation to pending record', { refs: [linked] })
    const background = add('ordinary historical account', { refs: [old] })
    const directExcerpt = add('typed direct excerpt', { kind: 'note', refs: [old] })
    const unaffected = add('unaffected source', { kind: 'evidence' })
    const valid = add('unaffected dependency', { refs: [unaffected] })
    const corrected = add('replacement', { kind: 'evidence', replaces: old, refs: [old], at: '2026-11-05T00:00:00.000Z' })
    const cancelled = add('cancelled', { kind: 'evidence' })
    const withdrawal = add('withdrawal', { kind: 'withdraw', replaces: cancelled, at: '2026-11-05T00:00:00.000Z' })
    const expiration = add('temporarily valid', { kind: 'evidence' })
    const expiredRefs = add('citation to expired evidence', { refs: [expiration] })
    const impactSource = add('source affected by evidence', { kind: 'evidence' })
    const impactCause = add('explicit impact', { kind: 'evidence', refs: [impactSource], at: '2026-11-05T00:00:00.000Z' })
    const expiredImpactSource = add('source of expired impact', { kind: 'evidence' })
    const expiredImpactCause = add('impact until cutoff', { kind: 'evidence', at: '2026-11-05T00:00:00.000Z' })
    const withdrawnImpactSource = add('source of withdrawn impact', { kind: 'evidence' })
    const withdrawnImpactCause = add('impact withdrawn', { kind: 'evidence', at: '2026-11-05T00:00:00.000Z' })
    add('withdrawal of impact', { kind: 'withdraw', replaces: withdrawnImpactCause, at: '2026-11-06T00:00:00.000Z' })
    const install = add('GlowOS 1.3.0-local.1 已在本机激活，换话题可回查原工作', { kind: 'done' })
    const noSource = add('source absent', { source: '' })
    const withProof = add('has output proof', { source: '' })
    const future = add('future correction', { kind: 'evidence', replaces: unaffected, effective: '2026-11-11T00:00:00.000Z' })

    const insert = db.prepare('INSERT INTO glow_basis VALUES(?,?)')
    for (const [key, value] of [[linked, old], [secondHop, linked], [valid, unaffected]]) insert.run(key, value)
    db.prepare('INSERT INTO glow_points VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(directExcerpt, work, sensitiveMarker, 'field', 'example', sensitiveMarker, '', '', 0, '', 'reference')
    const output = db.prepare('INSERT INTO glow_outputs VALUES(?,?,?,?,?)')
    output.run(background, work, 1, 'background', '')
    output.run(withProof, work, 1, 'result', sensitiveMarker)
    const limit = db.prepare('INSERT INTO glow_limits VALUES(?,?,?,?)')
    limit.run(expiration, work, 1, '2026-11-06T00:00:00.000Z')
    limit.run(expiredImpactCause, work, 1, '2026-11-09T00:00:00.000Z')
    const impact = db.prepare('INSERT INTO glow_impacts VALUES(?,?,?)')
    impact.run(impactSource, impactCause, work)
    impact.run(expiredImpactSource, expiredImpactCause, work)
    impact.run(withdrawnImpactSource, withdrawnImpactCause, work)
    return {
      old, linked, secondHop, loose, looseSecond, corrected, cancelled, withdrawal, expiredRefs,
      impactSource, impactCause, withdrawnImpactCause, install, noSource, future,
    }
  })
  const original = readFileSync(source.file)
  const names = readdirSync(source.dir)
  const report = auditMemorySnapshot(source.file, { asOf: cutoff })
  assert.equal(report.integrity.completeForDeclaredChecks, true)
  assert.equal(report.counts.storedEntries, 25)
  assert.equal(report.counts.visibleEntries, 24)
  assert.equal(report.counts.currentEntries, 17)
  const { knownReview, withdrawn, refsOnly, versionObservation, missingSource } = report.findings
  assert.deepEqual(entryIds(knownReview), [source.linked, source.secondHop, source.impactSource].sort())
  assert.deepEqual(knownReview.items.find(item => item.entryId === source.secondHop).reasons, [{
    reason: 'replaced', entryId: source.old, triggerId: source.corrected, via: 'declared_basis',
  }])
  assert.equal(knownReview.evidenceEntries, 4)
  assert.equal(knownReview.evidenceWithDistinctRecordedSourceLabels, 1)
  assert.deepEqual(entryIds(withdrawn), [source.cancelled, source.withdrawnImpactCause].sort())
  assert.deepEqual(entryIds(refsOnly), [source.loose, source.looseSecond, source.expiredRefs].sort())
  assert.deepEqual(refsOnly.items.find(item => item.entryId === source.looseSecond).reasons,
    [{ reason: 'referenced_entry_needs_review', entryId: source.linked }])
  const loose = refsOnly.items.find(item => item.entryId === source.loose)
  assert.equal(loose.reasonCount, 1)
  assert.equal(loose.distinctReferencedEntries, 1)
  assert.equal(loose.distinctTriggerEntries, 1)
  assert.deepEqual(refsOnly.reasonCounts, [
    { reason: 'expired', entries: 1, referencedEntries: 1, links: 1 },
    { reason: 'referenced_entry_needs_review', entries: 1, referencedEntries: 1, links: 1 },
    { reason: 'replaced', entries: 1, referencedEntries: 1, links: 1 },
  ])
  assert.deepEqual(auditMemorySnapshot(source.file, { asOf: cutoff, limit: 0 }).findings.refsOnly.reasonCounts, refsOnly.reasonCounts)
  assert.deepEqual(entryIds(versionObservation), [source.install])
  assert.deepEqual(entryIds(missingSource), [source.noSource])
  assert.equal(report.counts.entriesWithFindings, 10)
  assert.equal(knownReview.denominator.entries, report.counts.currentEntries)
  assert.equal(withdrawn.denominator.entries, report.counts.visibleEntries)
  assert.ok(!JSON.stringify(report).includes(sensitiveMarker))
  assert.deepEqual(auditMemorySnapshot(source.file, { asOf: cutoff }), report)
  assert.deepEqual(readFileSync(source.file), original)
  assert.deepEqual(readdirSync(source.dir), names)

  const earlier = auditMemorySnapshot(source.file, { asOf: beforeCorrection })
  assert.equal(earlier.findings.knownReview.entries, 0)
  assert.equal(earlier.findings.refsOnly.entries, 0)
  assert.equal(earlier.findings.withdrawn.entries, 0)
})

test('finds version formats across uses and screens explicit address and date formats', t => {
  const source = fixture(t, (db, add) => {
    const packaged = add('候选封装 1.6.0-local.5', { kind: 'idea' })
    const sync = add('仓库同步 v0.9.0.1', { kind: 'note' })
    const delivery = add('交件 1.2.3，附件也标 1.2.3。', { kind: 'done' })
    const fourPart = add('审查 0.9.0.1', { kind: 'review' })
    const shortLabel = add('软件版本：2.12', { kind: 'quote' })
    const previous = add('版本 2.3.4')
    add('撤回版本 2.3.4', { kind: 'withdraw', replaces: previous })
    add('校对日期 2026.12.20 和 20.12.2026')
    add('查网关地址 192.168.0.1')
    add('访问 http://127.0.0.1:8080 技术入口')
    add('IP address 8.8.8.8')
    add('只测 1.25 厘米')
    return { packaged, sync, delivery, fourPart, shortLabel, previous }
  })
  const report = auditMemorySnapshot(source.file, { asOf: cutoff })
  const finding = report.findings.versionObservation
  const reasons = new Map(finding.items.map(item => [item.entryId, item.reasons.map(({ reason, identifierCount }) => [reason, identifierCount])]))
  assert.equal(report.reportVersion, 2)
  assert.equal(finding.denominator.entries, 11)
  assert.deepEqual(entryIds(finding), Object.values(source).filter(id => /^e_/.test(id)).sort())
  assert.deepEqual(reasons.get(source.packaged), [['qualified_version_identifier', 1]])
  assert.deepEqual(reasons.get(source.sync), [['prefixed_version_identifier', 1]])
  assert.deepEqual(reasons.get(source.delivery), [['three_part_version_identifier', 1]])
  assert.deepEqual(reasons.get(source.fourPart), [['ambiguous_four_part_identifier', 1]])
  assert.deepEqual(reasons.get(source.shortLabel), [['labelled_version_identifier', 1]])
  assert.deepEqual(finding.formatCounts, [
    { format: 'ambiguous_four_part_identifier', entries: 1, identifiersAcrossEntries: 1 },
    { format: 'labelled_version_identifier', entries: 2, identifiersAcrossEntries: 2 },
    { format: 'prefixed_version_identifier', entries: 1, identifiersAcrossEntries: 1 },
    { format: 'qualified_version_identifier', entries: 1, identifiersAcrossEntries: 1 },
    { format: 'three_part_version_identifier', entries: 1, identifiersAcrossEntries: 1 },
  ])
  assert.equal(finding.items.find(item => item.entryId === source.previous).inCurrentJournalView, false)
  assert.equal(JSON.stringify(finding).includes('1.6.0-local.5'), false)
})

test('reports uncovered checks and malformed relations without exposing input', t => {
  const source = fixture(t, (db, add) => {
    const entry = add('broken refs')
    db.prepare('UPDATE events SET refs=? WHERE id=?').run(sensitiveMarker, entry)
    const missingRef = add('orphan ref')
    db.prepare('UPDATE events SET refs=? WHERE id=?').run(JSON.stringify(['e_' + '1'.repeat(32)]), missingRef)
  }, false)
  const report = auditMemorySnapshot(source.file, { asOf: cutoff })
  assert.equal(report.integrity.completeForDeclaredChecks, false)
  assert.ok(report.integrity.missingFeatureTables.includes('glow_basis'))
  assert.equal(report.integrity.malformedRefsEntries, 1)
  assert.equal(report.integrity.unresolvedRefs, 1)
  assert.ok(!JSON.stringify(report).includes(sensitiveMarker))
})

test('tracks live temporary overlays and partial edits without treating their own ancestry as a loose citation', t => {
  const source = fixture(t, (db, add, work) => {
    const old = add('overlaid baseline', { kind: 'evidence' })
    const derived = add('depends on baseline')
    const overlay = add('temporary overlay', { refs: [old], at: '2026-11-05T00:00:00.000Z' })
    const whole = add('multi-fact evidence', { kind: 'evidence' })
    const fragment = add('partial correction', { kind: 'evidence', refs: [whole] })
    const citesWhole = add('cites evidence after fragment correction', { refs: [whole] })
    const judgment = add('explicitly marked judgment', { refs: [whole] })

    db.prepare('INSERT INTO glow_basis VALUES(?,?)').run(derived, old)
    db.prepare('INSERT INTO glow_limits VALUES(?,?,?,?)').run(overlay, work, 1, '2026-11-09T00:00:00.000Z')
    db.prepare('INSERT INTO glow_overrides VALUES(?,?,?)').run(overlay, work, old)
    db.prepare('INSERT INTO glow_parts VALUES(?,?,?,?,?)').run(whole, fragment, sensitiveMarker, 0, 3)
    db.exec('CREATE TABLE glow_judgments(event TEXT PRIMARY KEY, payload TEXT NOT NULL)')
    db.prepare('INSERT INTO glow_judgments VALUES(?,?)').run(judgment, sensitiveMarker)
    return { derived, old, overlay, whole, fragment, citesWhole }
  })
  const live = auditMemorySnapshot(source.file, { asOf: '2026-11-07T00:00:00.000Z' })
  assert.deepEqual(entryIds(live.findings.knownReview), [source.derived])
  assert.deepEqual(live.findings.knownReview.items[0].reasons, [{
    reason: 'temporarily_overridden', entryId: source.old, triggerId: source.overlay, via: 'declared_basis',
  }])
  assert.deepEqual(entryIds(live.findings.refsOnly), [source.citesWhole])
  assert.deepEqual(live.findings.refsOnly.items[0].reasons,
    [{ reason: 'partially_edited', entryId: source.whole, triggerId: source.fragment }])
  const after = auditMemorySnapshot(source.file, { asOf: cutoff })
  assert.equal(after.findings.knownReview.entries, 0)
  assert.deepEqual(entryIds(after.findings.refsOnly), [source.citesWhole])
})

test('runs from the CLI with full counts, caps items and rejects sidecars with a path-free error', t => {
  const source = fixture(t, (db, add) => {
    const install = add('GlowOS 1.3.0 installed', { kind: 'done' })
    return { install }
  })
  const run = (...args) => spawnSync(process.execPath, ['--experimental-sqlite', cli, ...args], { encoding: 'utf8', windowsHide:true })
  const full = run('--db', source.file, '--as-of', cutoff)
  assert.equal(full.status, 0, full.stderr)
  assert.deepEqual(entryIds(JSON.parse(full.stdout).findings.versionObservation), [source.install])

  const compact = run('--db', source.file, '--as-of', cutoff, '--limit', '0')
  assert.equal(compact.status, 0, compact.stderr)
  const { items, entries, omittedEntries } = JSON.parse(compact.stdout).findings.versionObservation
  assert.deepEqual(items, [])
  assert.equal(entries, 1)
  assert.equal(omittedEntries, 1)

  writeFileSync(source.file + '-wal', sensitiveMarker)
  const sidecar = run('--db', source.file)
  assert.equal(sidecar.status, 2)
  assert.equal(sidecar.stdout, '')
  assert.match(sidecar.stderr, /"error":"snapshot_has_sidecars"/)
  assert.ok(!sidecar.stderr.includes(source.file))
  assert.ok(!sidecar.stderr.includes(sensitiveMarker))
})
