import {readPlan} from './store.mjs'
import { check, clean, digest, iso, tx, uid } from './store.mjs'
import { getWork, safeText } from './journal.mjs'

const initialized = new WeakSet()

// Schema additions leave the primary journal readable by the previous release.
export function ensureContinuity(db) {
  if (initialized.has(db)) return
  const alreadyInstalled = db.prepare("SELECT 1 AS found FROM sqlite_schema WHERE type='table' AND name='continuity_actions'").get()
  if (!alreadyInstalled) tx(db, () => db.exec(schema))
  if (!db.isTransaction) initialized.add(db)
}

const schema = `
  CREATE TABLE IF NOT EXISTS continuity_state (
    work TEXT PRIMARY KEY REFERENCES works(id),
    phase INTEGER NOT NULL,
    phase_label TEXT NOT NULL,
    generation INTEGER NOT NULL,
    owner TEXT
  );
  CREATE TABLE IF NOT EXISTS continuity_jobs (
    seq INTEGER PRIMARY KEY,
    ticket TEXT NOT NULL UNIQUE,
    work TEXT NOT NULL REFERENCES works(id),
    phase INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    request TEXT NOT NULL,
    title TEXT NOT NULL,
    awaited INTEGER NOT NULL CHECK(awaited IN (0,1)),
    status TEXT NOT NULL CHECK(status IN ('waiting','blocked','returned')),
    started TEXT NOT NULL,
    UNIQUE(work,request)
  );
  CREATE INDEX IF NOT EXISTS continuity_pending_jobs
    ON continuity_jobs(work,phase,seq DESC) WHERE status<>'returned';
  CREATE TABLE IF NOT EXISTS continuity_results (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    work TEXT NOT NULL REFERENCES works(id),
    job INTEGER NOT NULL REFERENCES continuity_jobs(seq),
    phase INTEGER NOT NULL,
    result_key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    evidence TEXT NOT NULL,
    impact TEXT NOT NULL,
    priority TEXT NOT NULL CHECK(priority IN ('urgent','review','background')),
    received TEXT NOT NULL,
    resolution TEXT CHECK(resolution IN ('use','dismiss','defer')),
    resolution_version INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    keep TEXT,
    resolved_at TEXT,
    resolved_phase INTEGER,
    UNIQUE(work,result_key)
  );
  CREATE INDEX IF NOT EXISTS continuity_history
    ON continuity_results(work,seq DESC);
  CREATE INDEX IF NOT EXISTS continuity_attention
    ON continuity_results(work,phase,priority,seq DESC)
    WHERE priority<>'background' AND (resolution IS NULL OR resolution='defer');
  CREATE TABLE IF NOT EXISTS continuity_actions (
    seq INTEGER PRIMARY KEY,
    work TEXT NOT NULL REFERENCES works(id),
    kind TEXT NOT NULL,
    phase INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    label TEXT NOT NULL,
    occurred TEXT NOT NULL,
    reason TEXT NOT NULL,
    result TEXT,
    outcome TEXT,
    keep TEXT
  );
  CREATE INDEX IF NOT EXISTS continuity_actions_by_work
    ON continuity_actions(work,seq DESC);
`

function checkedThread(ctx) {
  // Service supplies thread context, separately from tool arguments.
  if (!ctx || typeof ctx !== 'object') return null
  if (ctx.origin !== 'mcp' && ctx.origin !== 'local') return null
  return typeof ctx.thread === 'string' && /^[a-f0-9]{24}$/.test(ctx.thread) ? ctx.thread : null
}

function integer(value, label, minimum = 0) {
  check(Number.isSafeInteger(value) && value >= minimum, label + '无效，请刷新工作后重试')
  return value
}

function key(value, label) {
  const text = safeText(value, 160, true)
  check(/^[a-z0-9][-a-z0-9_/.:]*$/i.test(text), label + '须为稳定的英文或数字标识')
  return text
}

function getState(db, work) {
  return readPlan(db,'SELECT * FROM continuity_state WHERE work=?').get(work)
    ?? { work, phase: 1, phase_label: '当前阶段', generation: 0, owner: null }
}

function viewState(state, thread) {
  return {
    work: state.work,
    phase: state.phase,
    phaseLabel: state.phase_label,
    generation: state.generation,
    owner: state.owner ? (state.owner === thread ? 'self' : 'other') : 'none',
  }
}

function changed(db) {
  db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('continuity',?)").run(uid('v'))
}

function recordAction(db, state, kind, reason, extras = {}) {
  db.prepare(
    `INSERT INTO continuity_actions(work,kind,phase,generation,label,occurred,reason,result,outcome,keep)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    state.work, kind, state.phase, state.generation, state.phase_label, iso(), reason,
    extras.result ?? null, extras.outcome ?? null, extras.keep ?? null,
  )
  changed(db)
}

function requireOwner(state, thread, generation) {
  check(thread && state.owner === thread, '请由现在负责这项工作的会话处理回传', 403)
  check(integer(generation, '接手版本') === state.generation, '接手人已有变化，请刷新工作', 409)
}

function requirePhase(state, value) {
  check(integer(value, '阶段', 1) === state.phase, '工作阶段已有变化，请刷新工作', 409)
}

function rowView(row, phase) {
  // Resolution and receipt provenance remain available from the work's history.
  return {
    id: row.id,
    phase: row.phase,
    category: row.category,
    title: row.title,
    summary: row.summary,
    evidence: row.evidence,
    impact: row.impact,
    priority: row.priority,
    state: row.phase !== phase ? 'past' : row.resolution && row.resolution !== 'defer' ? 'resolved' : 'open',
    received: row.received,
    resolutionVersion: row.resolution_version,
    ...(row.resolution && {
      resolution: row.resolution, reason: row.reason, keep: row.keep,
      resolvedAt: row.resolved_at, resolvedPhase: row.resolved_phase,
    }),
  }
}

function inspect(db, state, thread, args) {
  const limit = Math.min(integer(args.limit ?? 8, '展示数量', 1), 30)
  const before = integer(args.before ?? Number.MAX_SAFE_INTEGER, '历史游标', 1)
  const attention = "work=? AND phase=? AND priority<>'background' AND (resolution IS NULL OR resolution='defer')"
  const urgent = readPlan(db,
    'SELECT * FROM continuity_results WHERE ' + attention + " AND priority='urgent' AND resolution IS NULL ORDER BY seq DESC LIMIT ?",
  ).all(state.work, state.phase, limit)
  const review = readPlan(db,
    'SELECT * FROM continuity_results WHERE ' + attention + " AND (priority='review' OR resolution='defer') ORDER BY seq DESC LIMIT ?",
  ).all(state.work, state.phase, limit)
  const totals = readPlan(db,
    'SELECT count(*) AS total, count(*) FILTER(WHERE priority=\'urgent\' AND resolution IS NULL) AS urgent FROM continuity_results WHERE ' + attention,
  ).get(state.work, state.phase)
  const totalResults = readPlan(db,'SELECT count(*) AS n FROM continuity_results WHERE work=?').get(state.work).n
  const old = readPlan(db,
    `SELECT * FROM continuity_results WHERE work=? AND seq<?
      AND (phase<>? OR priority='background' OR resolution IN ('use','dismiss'))
      ORDER BY seq DESC LIMIT ?`,
  ).all(state.work, before, state.phase, limit + 1)
  const pending = readPlan(db,
    "SELECT count(*) AS n FROM continuity_jobs WHERE work=? AND phase=? AND status<>'returned'",
  ).get(state.work, state.phase).n
  const pendingJobs = readPlan(db,
    `SELECT title,awaited,status,started FROM continuity_jobs
      WHERE work=? AND phase=? AND status<>'returned' ORDER BY awaited DESC,seq DESC LIMIT ?`,
  ).all(state.work, state.phase, limit)
  const changes = readPlan(db,
    `SELECT kind,phase,generation,label,occurred,reason,result,outcome,keep FROM continuity_actions
      WHERE work=? ORDER BY seq DESC LIMIT ?`,
  ).all(state.work, limit)
  const project = rows => rows.map(row => rowView(row, state.phase))
  return {
    ...viewState(state, thread), pending,
    pendingJobs: pendingJobs.map(job => ({ ...job, awaited: Boolean(job.awaited) })),
    counts: { urgent: totals.urgent, review: totals.total - totals.urgent, history: totalResults - totals.total },
    urgent: project(urgent),
    review: project(review),
    history: project(old.slice(0, limit)),
    ...(old.length > limit && { nextBefore: old[limit - 1].seq }),
    changes,
  }
}

function readSnapshot(db, read) {
  if (db.isTransaction) return read()
  db.exec('BEGIN')
  try {
    const result = read()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

// The desktop asks for an overview without claiming a work or looking up a
// thread. Join only records still awaiting attention in their current stage.
export function continuityOverview(db, { limit = 8 } = {}) {
  const size = Math.min(integer(limit, '展示数量', 1), 30)
  ensureContinuity(db)
  const active = `FROM continuity_state s
    JOIN works w ON w.id=s.work AND w.present=1
    JOIN continuity_results r ON r.work=s.work AND r.phase=s.phase
    WHERE r.priority<>'background' AND (r.resolution IS NULL OR r.resolution='defer')`
  const priority = "r.priority='urgent' AND r.resolution IS NULL"
  return readSnapshot(db, () => {
    const rows = filter => db.prepare(
      'SELECT r.*,w.title AS workTitle,w.project ' + active + ' AND (' + filter + ') ORDER BY r.seq DESC LIMIT ?',
    ).all(size).map(row => ({
      ...rowView(row, row.phase), work: row.work, workTitle: row.workTitle, project: row.project,
    }))
    const counts = db.prepare('SELECT count(*) AS total,count(*) FILTER (WHERE ' + priority + ') AS urgent ' + active).get()
    return {
      urgent: rows(priority),
      review: rows("r.priority='review' OR r.resolution='defer'"),
      counts: { urgent: counts.urgent, review: counts.total - counts.urgent },
    }
  })
}

function take(db, state, thread, args, item) {
  check(thread, '当前会话没有可核对的宿主身份', 403)
  check(item.id !== 'inbox' && item.present === 1, '请先找到仍在使用的工作', 404)
  if (state.owner === thread) return viewState(state, thread)
  check(integer(args.expectedGeneration, '接手版本') === state.generation, '工作已有新的接手人，请先查看', 409)
  const next = { ...state, generation: state.generation + 1, owner: thread }
  const reason = safeText(args.reason, 300)
  db.prepare(
    `INSERT INTO continuity_state(work,phase,phase_label,generation,owner) VALUES(?,?,?,?,?)
      ON CONFLICT(work) DO UPDATE SET owner=excluded.owner,generation=excluded.generation`,
  ).run(next.work, next.phase, next.phase_label, next.generation, thread)
  recordAction(db, next, 'take', reason)
  return viewState(next, thread)
}

function start(db, state, thread, args) {
  requireOwner(state, thread, args.generation)
  requirePhase(state, args.phase)
  const request = key(args.request, '工作约定编号')
  const title = safeText(args.title, 140, true)
  check(args.awaited === undefined || typeof args.awaited === 'boolean', '是否等待交付须为布尔值')
  const awaited = args.awaited ? 1 : 0
  const prior = db.prepare('SELECT * FROM continuity_jobs WHERE work=? AND request=?').get(state.work, request)
  if (prior) {
    check(prior.phase === state.phase && prior.generation === state.generation
      && prior.title === title && prior.awaited === awaited, '工作约定已记录，不能用同一编号改变内容', 409)
    return { ticket: prior.ticket, work: state.work, phase: state.phase, duplicate: true }
  }
  const ticket = uid('ct')
  db.prepare(
    `INSERT INTO continuity_jobs(ticket,work,phase,generation,request,title,awaited,status,started)
      VALUES(?,?,?,?,?,?,?,'waiting',?)`,
  ).run(ticket, state.work, state.phase, state.generation, request, title, awaited, iso())
  changed(db)
  return { ticket, work: state.work, phase: state.phase }
}

function classifyReport(category, job, evidence, impact) {
  if (category === 'progress') return 'background'
  if (category === 'delivery' && (!job.awaited || !evidence)) return 'background'
  if (category === 'delivery' && job.status === 'returned') return 'review'
  if (category === 'blocker' && (!evidence || !impact || job.status === 'returned')) return 'review'
  return category === 'learning' ? 'review' : 'urgent'
}

function report(db, state, args) {
  const ticket = clean(args.ticket, 35, true)
  check(/^ct_[a-f0-9]{32}$/.test(ticket), '回传凭据无效')
  const job = db.prepare('SELECT * FROM continuity_jobs WHERE work=? AND ticket=?').get(state.work, ticket)
  check(job, '找不到此工作的回传凭据', 404)
  const resultId = key(args.resultId, '来源结果编号')
  const { category } = args
  check(['delivery', 'learning', 'blocker', 'progress'].includes(category), '回传类型有误')
  const title = safeText(args.title, 140, true)
  const summary = safeText(args.summary, 900)
  const evidence = safeText(args.evidence, 460)
  const impact = safeText(args.impact, 300)
  const fingerprint = digest(JSON.stringify([job.seq, category, title, summary, evidence, impact]))
  const prior = db.prepare('SELECT * FROM continuity_results WHERE work=? AND result_key=?').get(state.work, resultId)
  if (prior) {
    check(prior.fingerprint === fingerprint, '同一来源结果已有不同内容，请换一个结果编号', 409)
    return { ...reportReceipt(prior, state), duplicate: true }
  }
  const id = uid('r')
  const priority = classifyReport(category, job, evidence, impact)
  db.prepare(
    `INSERT INTO continuity_results(id,work,job,phase,result_key,fingerprint,category,title,summary,evidence,impact,priority,received)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, state.work, job.seq, job.phase, resultId, fingerprint, category, title, summary, evidence, impact, priority, iso())
  if (job.status !== 'returned') {
    if (category === 'blocker' && evidence && impact) {
      db.prepare("UPDATE continuity_jobs SET status='blocked' WHERE seq=?").run(job.seq)
    } else if ((category === 'delivery' || (category === 'learning' && !job.awaited)) && evidence) {
      db.prepare("UPDATE continuity_jobs SET status='returned' WHERE seq=?").run(job.seq)
    }
  }
  changed(db)
  return reportReceipt({ id, phase: job.phase, priority, resolution: null }, state)
}

function reportReceipt(row, state) {
  return {
    id: row.id, work: state.work, phase: row.phase, priority: row.priority,
    state: row.phase !== state.phase ? 'past' : row.resolution && row.resolution !== 'defer' ? 'resolved' : 'open',
  }
}

function resolve(db, state, thread, args) {
  requireOwner(state, thread, args.generation)
  requirePhase(state, args.phase)
  const id = clean(args.id, 110, true)
  const row = db.prepare('SELECT * FROM continuity_results WHERE work=? AND id=?').get(state.work, id)
  check(row, '找不到此工作的回传', 404)
  check(row.phase === state.phase || row.category === 'learning', '这条回传属于结束前的阶段，可在历史中查看', 409)
  const { outcome } = args
  check(['use', 'dismiss', 'defer'].includes(outcome), '请指定处置方式')
  const reason = safeText(args.reason, 450, true)
  const keep = safeText(args.keep, 450)
  const expected = integer(args.expectedResolution ?? 0, '回传修订号')
  if (row.resolution_version === expected + 1 && row.resolution === outcome && row.reason === reason
    && row.keep === keep && row.resolved_phase === state.phase) return { ...rowView(row, state.phase), duplicate: true }
  check(row.resolution_version === expected, '这条回传已被处理，请先查看现在的处理依据', 409)
  const updated = {
    ...row, resolution: outcome, resolution_version: expected + 1, reason, keep,
    resolved_at: iso(), resolved_phase: state.phase,
  }
  db.prepare(
    `UPDATE continuity_results SET resolution=?,resolution_version=?,reason=?,keep=?,resolved_at=?,resolved_phase=? WHERE id=?`,
  ).run(outcome, updated.resolution_version, reason, keep, updated.resolved_at, state.phase, id)
  recordAction(db, state, 'resolve', reason, { result: id, outcome, keep })
  return rowView(updated, state.phase)
}

function phase(db, state, thread, args) {
  requireOwner(state, thread, args.generation)
  requirePhase(state, args.phase)
  const label = safeText(args.label, 120, true)
  const reason = safeText(args.reason, 300)
  const next = { ...state, phase: state.phase + 1, phase_label: label }
  db.prepare('UPDATE continuity_state SET phase=?,phase_label=? WHERE work=?').run(next.phase, label, state.work)
  recordAction(db, next, 'phase', reason)
  return viewState(next, thread)
}

function release(db, state, thread, args) {
  requireOwner(state, thread, args.generation)
  const reason = safeText(args.reason, 300)
  const next = { ...state, generation: state.generation + 1, owner: null }
  db.prepare('UPDATE continuity_state SET generation=?,owner=NULL WHERE work=?').run(next.generation, state.work)
  recordAction(db, next, 'release', reason)
  return viewState(next, thread)
}

const accepted = Object.freeze({
  inspect: ['limit', 'before'],
  take: ['expectedGeneration', 'reason'],
  start: ['phase', 'generation', 'request', 'title', 'awaited'],
  report: ['ticket', 'resultId', 'category', 'title', 'summary', 'evidence', 'impact'],
  resolve: ['id', 'generation', 'phase', 'outcome', 'reason', 'keep', 'expectedResolution'],
  phase: ['generation', 'phase', 'label', 'reason'],
  release: ['generation', 'reason'],
})

export function continuity(db, action, args = {}, ctx = {}) {
  check(Object.hasOwn(accepted, action), '接续操作有误')
  check(args && typeof args === 'object' && !Array.isArray(args), '请提供接续操作参数')
  check(Object.keys(args).every(name => name === 'work' || name === 'action' || accepted[action].includes(name)), '接续操作包含未知参数')
  const thread = checkedThread(ctx)
  ensureContinuity(db)
  if (action === 'inspect') {
    // Both the owner/phase and its queue must come from the same read snapshot.
    return readSnapshot(db, () => {
      const item = getWork(db, args.work)
      return inspect(db, getState(db, item.id), thread, args)
    })
  }
  return tx(db, () => {
    const item = getWork(db, args.work)
    const state = getState(db, item.id)
    switch (action) {
    case 'take': return take(db, state, thread, args, item)
    case 'start': return start(db, state, thread, args)
    case 'report': return report(db, state, args)
    case 'resolve': return resolve(db, state, thread, args)
    case 'phase': return phase(db, state, thread, args)
    case 'release': return release(db, state, thread, args)
    }
  })
}
