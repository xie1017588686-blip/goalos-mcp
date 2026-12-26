import { lstatSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { impactClock, liveImpact } from './impacts.mjs'
import { instant, iso } from './store.mjs'
import { lapsedSQL, limitClock, overrideClock, overrideLive } from './validity.mjs'

const eventId = /^e_[a-f0-9]{32}$/
const workId = /^(?:inbox|w_[a-f0-9]{32})$/
const utcTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const versionToken = /(?<![A-Za-z0-9_.+-])([vV]?)(\d{1,9}(?:\.\d{1,9}){0,3})((?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?(?:\+[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?)(?![A-Za-z0-9_]|\.[A-Za-z0-9]|[+-][A-Za-z0-9])/g
const versionLabel = /(?:版本|\bversion|\bver\.?)\s*[:=：]?\s*$/i
const trailingVersionLabel = /^\s*(?:版本|version\b)/i
const addressLabel = /(?:\b(?:ipv4|ip(?:\s+address)?|gateway|host|bind)|地址|网关|主机|监听)(?:\s*(?:为|is\b))?\s*[:=：]?\s*$/i
const hostEnd = /^(?::\d+|\/\d{1,3}(?:\b|$))/
const reviewKinds = new Set(['note', 'evidence', 'progress', 'done'])
const observations = new Set(['evidence', 'progress', 'done'])
const featureTables = [
  'continuity_actions', 'glow_basis', 'glow_impacts', 'glow_limits',
  'glow_overrides', 'glow_parts', 'glow_points', 'glow_outputs',
]
const visible = alias => `${alias}.effective<=? AND ${alias}.occurred<=? AND ${alias}.recorded<=?`

export class MemoryAuditError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function openSnapshot(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new MemoryAuditError('absolute_snapshot_path_required')
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new MemoryAuditError('snapshot_file_required')
  file = realpathSync(file)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) throw new MemoryAuditError('snapshot_has_sidecars')
  }
  // A standalone SQLite backup is immutable for the duration of the scan.
  // In particular, SQLite must never create a WAL shared-memory sidecar.
  const url = pathToFileURL(file)
  url.searchParams.set('immutable', '1')
  return new DatabaseSync(url.href, { readOnly: true, allowExtension: false })
}

function calendarDate(year, month, day) {
  return year >= 1900 && year <= 2199 && month >= 1 && month <= 12 &&
    day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function versionFormat(match, title) {
  const [token, prefix, numeric, qualifier] = match
  const parts = numeric.split('.').map(Number)
  const before = title.slice(0, match.index)
  const after = title.slice(match.index + token.length)
  const labelled = versionLabel.test(before) || trailingVersionLabel.test(after)
  const possibleAddress = parts.length === 4 && parts.every(part => part <= 255)
  if (possibleAddress && !prefix && !qualifier &&
      (addressLabel.test(before) || before.endsWith('://') || hostEnd.test(after))) return null
  if (prefix) return 'prefixed_version_identifier'
  if (labelled) return 'labelled_version_identifier'
  if (parts.length < 3) return null
  if (calendarDate(parts[0], parts[1], parts[2]) || calendarDate(parts[2], parts[0], parts[1]) ||
      calendarDate(parts[2], parts[1], parts[0])) return null
  if (qualifier) return 'qualified_version_identifier'
  if (possibleAddress) return 'ambiguous_four_part_identifier'
  return parts.length === 4 ? 'four_part_version_identifier' : 'three_part_version_identifier'
}

function versionFormats(title) {
  const formats = new Map()
  for (const match of title.matchAll(versionToken)) {
    const [, , numeric, qualifier] = match
    const format = versionFormat(match, title)
    if (!format) continue
    const identifier = numeric + qualifier
    const previous = formats.get(identifier)
    if (!previous || previous === 'ambiguous_four_part_identifier') formats.set(identifier, format)
  }
  const counts = new Map()
  for (const format of formats.values()) counts.set(format, (counts.get(format) ?? 0) + 1)
  return counts.size ? JSON.stringify([...counts]) : null
}

function eventRows(db) {
  // Only format counts and a source-label rank enter the scanned row set.
  db.function('audit_version_formats', { deterministic: true, directOnly: true }, versionFormats)
  return db.prepare(`
    SELECT seq,id,work,kind,occurred,effective,recorded,replaces,refs,
      CASE WHEN trim(source)<>'' THEN dense_rank() OVER(ORDER BY trim(source)) END AS sourceGroup,
      audit_version_formats(substr(title,1,140)) AS versionFormats
    FROM events ORDER BY seq
  `).all()
}

function parseRefs(raw) {
  try {
    const refs = JSON.parse(raw)
    if (Array.isArray(refs) && refs.every(id => typeof id === 'string' && eventId.test(id))) return [...new Set(refs)]
  } catch {
    // A bad row must be counted without exporting its values.
  }
  return null
}

function addTo(map, key, value) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

function lookupChanges(db, rows, ids, tables, asOf) {
  const changes = new Map()
  const replaced = new Set()
  const expired = new Set()
  const overridden = new Set()
  const withdrawals = new Map()
  const waivedRefs = new Map()
  const edge = (before, reason, after) => {
    if (!ids.has(before) || (after && !ids.has(after))) return
    addTo(changes, before, { reason, entryId: before, ...(after && { triggerId: after }) })
  }
  for (const row of rows) {
    if (!ids.has(row.replaces)) continue
    replaced.add(row.replaces)
    edge(row.replaces, row.kind === 'withdraw' ? 'withdrawn' : 'replaced', row.id)
    if (row.kind === 'withdraw') withdrawals.set(row.replaces, changes.get(row.replaces).at(-1))
  }
  if (tables.has('glow_limits') && tables.has('continuity_actions')) {
    for (const { event } of db.prepare(`SELECT l.event FROM glow_limits l WHERE ${lapsedSQL()}`).all(...limitClock(asOf, asOf))) {
      expired.add(event)
      edge(event, 'expired')
    }
    if (tables.has('glow_overrides')) {
      const overrides = db.prepare(`SELECT o.base,o.event FROM glow_overrides o
        JOIN events v ON v.id=o.event JOIN glow_limits vl ON vl.event=o.event WHERE ${overrideLive()}`)
      for (const { base, event } of overrides.all(...overrideClock(asOf, asOf))) {
        overridden.add(base)
        edge(base, 'temporarily_overridden', event)
      }
      for (const { base, event } of db.prepare('SELECT base,event FROM glow_overrides').all()) addTo(waivedRefs, event, base)
    }
  }
  if (tables.has('glow_parts')) {
    const parts = db.prepare(`SELECT p.basis,p.event FROM glow_parts p JOIN events e ON e.id=p.event WHERE ${visible('e')}`)
    for (const { basis, event } of parts.all(asOf, asOf, asOf)) {
      addTo(waivedRefs, event, basis)
      edge(basis, 'partially_edited', event)
    }
  }
  const impacts = new Map()
  if (['glow_impacts', 'glow_limits', 'continuity_actions'].every(table => tables.has(table))) {
    const live = db.prepare(`SELECT i.prior,i.cause FROM glow_impacts i JOIN events a ON a.id=i.cause WHERE ${liveImpact}`)
    for (const { prior, cause } of live.all(...impactClock(asOf, asOf))) {
      if (!ids.has(prior) || !ids.has(cause)) continue
      addTo(waivedRefs, cause, prior)
      edge(prior, 'explicit_impact', cause)
      addTo(impacts, prior, changes.get(prior).at(-1))
    }
  }
  return { changes, impacts, replaced, expired, overridden, withdrawals, waivedRefs }
}

function referencedBasis(entryId, basis) {
  const pending = [...(basis.get(entryId) ?? [])]
  const visited = new Set()
  while (pending.length) {
    const id = pending.pop()
    if (id === entryId || visited.has(id)) continue
    visited.add(id)
    pending.push(...(basis.get(id) ?? []))
  }
  return visited
}

function summarize(entries, denominator, population, ids, limit, severity) {
  const evidence = new Set(entries.flatMap(({ reasons }) => reasons.flatMap(({ entryId, triggerId }) => triggerId ? [entryId, triggerId] : entryId ? [entryId] : [])))
  const recordedSourceGroups = new Set()
  let evidenceWithoutRecordedSource = 0
  for (const id of evidence) {
    const group = ids.get(id).sourceGroup
    if (group == null) evidenceWithoutRecordedSource++
    else recordedSourceGroups.add(group)
  }
  return {
    severity,
    entries: entries.length,
    denominator: { population, entries: denominator },
    works: new Set(entries.map(entry => entry.workId)).size,
    evidenceEntries: evidence.size,
    evidenceWithDistinctRecordedSourceLabels: recordedSourceGroups.size,
    evidenceWithoutRecordedSource,
    omittedEntries: Math.max(entries.length - limit, 0),
    items: entries.slice(0, limit),
  }
}

function item(row, reasons) {
  const order = reason => [reason.entryId, reason.triggerId, reason.reason].join('|')
  return {
    workId: row.work,
    entryId: row.id,
    occurredAt: row.occurred,
    recordedAt: row.recorded,
    reasons: reasons.sort((a, b) => order(a).localeCompare(order(b))),
  }
}

function referenceItem(row, reasons) {
  return {
    ...item(row, reasons),
    reasonCount: reasons.length,
    distinctReferencedEntries: new Set(reasons.map(reason => reason.entryId)).size,
    distinctTriggerEntries: new Set(reasons.filter(reason => reason.triggerId).map(reason => reason.triggerId)).size,
  }
}

function referenceSummary(entries, denominator, ids, limit) {
  entries.sort((a, b) => b.distinctReferencedEntries - a.distinctReferencedEntries || b.reasonCount - a.reasonCount)
  const summary = summarize(entries, denominator, 'current_unheld_derived_kind_entries_with_parseable_refs', ids, limit, 'review_clue')
  const byReason = new Map()
  for (const entry of entries) {
    for (const reason of entry.reasons) addTo(byReason, reason.reason, { workEntry: entry.entryId, sourceEntry: reason.entryId })
  }
  return {
    ...summary,
    reasonCounts: [...byReason].sort(([a], [b]) => a.localeCompare(b)).map(([reason, links]) => ({
      reason,
      entries: new Set(links.map(link => link.workEntry)).size,
      referencedEntries: new Set(links.map(link => link.sourceEntry)).size,
      links: links.length,
    })),
  }
}

function versionSummary(entries, denominator, ids, limit) {
  const summary = summarize(entries, denominator, 'visible_nonwithdrawal_journal_entries', ids, limit, 'historical_clue')
  const byFormat = new Map()
  for (const entry of entries) {
    for (const { reason, identifierCount } of entry.reasons) addTo(byFormat, reason, identifierCount)
  }
  return {
    ...summary,
    formatCounts: [...byFormat].sort(([a], [b]) => a.localeCompare(b)).map(([format, counts]) => ({
      format,
      entries: counts.length,
      identifiersAcrossEntries: counts.reduce((sum, count) => sum + count, 0),
    })),
  }
}

function scan(db, asOf, limit) {
  const sqliteUserVersion = db.prepare('PRAGMA user_version').get().user_version
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
  if (![1, 2].includes(sqliteUserVersion) || !tables.has('works') || !tables.has('events')) {
    throw new MemoryAuditError('unsupported_snapshot_schema')
  }
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw new MemoryAuditError('snapshot_integrity_check_failed')

  const allRows = eventRows(db)
  const validRows = allRows.filter(row => eventId.test(row.id) && workId.test(row.work) &&
    [row.occurred, row.effective, row.recorded].every(time => utcTime.test(time) && Number.isFinite(Date.parse(time))))
  const rows = validRows.filter(row => row.occurred <= asOf && row.effective <= asOf && row.recorded <= asOf)
  const ids = new Map(rows.map(row => [row.id, row]))
  const allIds = new Set(validRows.map(row => row.id))
  const { changes, impacts, replaced, expired, overridden, withdrawals, waivedRefs } = lookupChanges(db, rows, ids, tables, asOf)
  const basis = new Map()
  let unresolvedBasisLinks = 0
  if (tables.has('glow_basis')) {
    for (const edge of db.prepare('SELECT event,basis FROM glow_basis').all()) {
      if (!ids.has(edge.event)) continue
      if (ids.has(edge.basis)) addTo(basis, edge.event, edge.basis)
      else if (!allIds.has(edge.basis)) unresolvedBasisLinks++
    }
  }
  // Direct excerpts, explicitly background outputs and lesson margin notes
  // can intentionally refer to stale or withdrawn records.
  const documented = new Set()
  for (const [table, where] of [
    ['glow_points', ''],
    ['glow_outputs', " WHERE audience='background'"],
    ['glow_lesson_notes', ''],
    ['glow_judgments', ''],
  ]) {
    if (tables.has(table)) {
      for (const { event } of db.prepare(`SELECT event FROM ${table}${where}`).all()) documented.add(event)
    }
  }
  const outputProof = tables.has('glow_outputs')
    ? new Set(db.prepare("SELECT event FROM glow_outputs WHERE trim(proof)<>''").all().map(row => row.event))
    : new Set()

  const knownReview = [], withdrawn = [], refsOnly = [], versionObservation = [], missingSource = []
  let refCandidates = 0, sourceCandidates = 0, versionCandidates = 0
  let malformedRefsEntries = 0, unresolvedRefs = 0
  const currentRows = rows.toReversed().filter(row =>
    row.kind !== 'withdraw' && !replaced.has(row.id) && !expired.has(row.id) && !overridden.has(row.id))
  const current = new Set(currentRows.map(row => row.id))
  const pendingReview = new Set()
  for (const row of currentRows) {
    const declared = [...(impacts.get(row.id) ?? [])]
    for (const id of referencedBasis(row.id, basis)) {
      for (const change of changes.get(id) ?? []) declared.push({ ...change, via: 'declared_basis' })
    }
    if (declared.length) {
      pendingReview.add(row.id)
      knownReview.push(item(row, declared))
    }
  }
  for (const row of rows.toReversed()) {
    const refs = parseRefs(row.refs)
    if (refs === null) malformedRefsEntries++
    else unresolvedRefs += refs.filter(id => !allIds.has(id)).length

    const withdrawal = withdrawals.get(row.id)
    if (withdrawal) withdrawn.push(item(row, [withdrawal]))
    if (row.kind !== 'withdraw') {
      versionCandidates++
      if (row.versionFormats) versionObservation.push({
        ...item(row, JSON.parse(row.versionFormats).map(([reason, identifierCount]) => ({
          reason, identifierCount, entryId: row.id,
        }))),
        inCurrentJournalView: current.has(row.id),
      })
    }
    if (!current.has(row.id)) continue
    if (documented.has(row.id) || pendingReview.has(row.id)) continue
    if (observations.has(row.kind) && refs !== null) {
      sourceCandidates++
      if (!row.sourceGroup && !refs.length && !basis.has(row.id) && !outputProof.has(row.id)) {
        missingSource.push(item(row, [{ reason: 'no_source_label_refs_basis_or_output_proof', entryId: row.id }]))
      }
    }
    if (!reviewKinds.has(row.kind) || !refs?.length) continue
    refCandidates++
    const clues = refs
      .filter(id => id !== row.replaces && !waivedRefs.get(row.id)?.includes(id))
      .flatMap(id => {
        if (changes.has(id)) return changes.get(id)
        return pendingReview.has(id) ? [{ reason: 'referenced_entry_needs_review', entryId: id }] : []
      })
    if (clues.length) refsOnly.push(referenceItem(row, clues))
  }

  const missingFeatureTables = featureTables.filter(table => !tables.has(table))
  return {
    reportVersion: 2,
    scope: 'journal_events',
    asOf,
    sqliteUserVersion,
    integrity: {
      sqliteQuickCheck: 'ok',
      completeForDeclaredChecks: !missingFeatureTables.length && validRows.length === allRows.length &&
        !malformedRefsEntries && !unresolvedRefs && !unresolvedBasisLinks,
      missingFeatureTables,
      skippedInvalidMetadataEntries: allRows.length - validRows.length,
      malformedRefsEntries,
      unresolvedRefs,
      unresolvedBasisLinks,
    },
    counts: {
      storedEntries: allRows.length,
      visibleEntries: rows.length,
      visibleWorks: new Set(rows.map(row => row.work)).size,
      currentEntries: currentRows.length,
      entriesWithFindings: new Set([knownReview, withdrawn, refsOnly, versionObservation, missingSource]
        .flatMap(entries => entries.map(entry => entry.entryId))).size,
    },
    findings: {
      knownReview: summarize(knownReview, currentRows.length, 'current_journal_entries', ids, limit, 'documented'),
      withdrawn: summarize(withdrawn, rows.length, 'visible_journal_entries', ids, limit, 'documented_history'),
      refsOnly: referenceSummary(refsOnly, refCandidates, ids, limit),
      versionObservation: versionSummary(versionObservation, versionCandidates, ids, limit),
      missingSource: summarize(missingSource, sourceCandidates, 'current_unheld_undocumented_observation_kind_entries_with_parseable_refs', ids, limit, 'provenance_clue'),
    },
  }
}

export function auditMemorySnapshot(file, { asOf = iso(), limit = 25 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 10_000) throw new MemoryAuditError('invalid_limit')
  try {
    asOf = instant(asOf, undefined)
    if (!asOf) throw new Error()
  } catch {
    throw new MemoryAuditError('invalid_as_of')
  }
  const db = openSnapshot(file)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN')
    return scan(db, asOf, limit)
  } finally {
    db.close()
  }
}
