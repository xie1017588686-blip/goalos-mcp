import { scopedExperiments, requireLead } from './navigation.mjs';
import { checkDependencies } from './experiments.mjs';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ensureRuntimeLayout, validateScope } from './config.mjs';
import { rankLessons } from './lesson-ranking.mjs';
import { discoverWorkspace, diskProjectId, resolveScopeTarget } from './workspace.mjs';

const VALID_ROLES = new Set(['controller', 'executor', 'verifier', 'research', 'all']);
const VALID_STATUS = new Set(['unverified', 'verified', 'deprecated']);
const VALID_SCOPE_LEVELS = new Set(['task', 'project', 'common']);

function requireText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`learning_record requires non-empty "${field}".`);
  }
  return value.trim();
}

function resolveProjectLabel(config, projectId) {
  if (projectId === 'common') return 'common';
  if (diskProjectId(projectId)) {
    const found = discoverWorkspace(config).find(p => p.projectId === projectId);
    if (found) return found.name;
  }
  return projectId;
}

function isKnownProject(config, projectId) {
  if (projectId === 'common' || Object.hasOwn(config.projects,projectId) && Boolean(config.projects[projectId])) return true;
  if (diskProjectId(projectId)) {
    return discoverWorkspace(config).some(p => p.projectId === projectId);
  }
  return false;
}

export function writeLearningSnapshot(ctx, project) {
  ensureRuntimeLayout(ctx.config);
  const rows = ctx.db.prepare(
    `SELECT id, project, scope_level, task_scope, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at
     FROM learnings WHERE project = ? ORDER BY updated_at DESC`
  ).all(project);

  const usable=lessonCheck(ctx);
  for(const row of rows) {
    if(!usable(row.id)){row.needs_recheck=true;if(row.verified_status==='verified')row.verified_status='unverified';}
    delete row.id;
  }
  const target = path.join(ctx.config.runtimeRoot, 'learning', `${project}.json`);
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ project, count: rows.length, items: rows }, null, 2) + '\n', 'utf8');
    renameSync(tmp, target);
  } finally {
    if (existsSync(tmp)) {
      try { unlinkSync(tmp); } catch {}
    }
  }
  return target;
}

// SQLite is authoritative. A failed derivative export must not cause
// a second approval or inflate the write counter on a caller retry.
export function exportLessons(ctx,{project}) {
  return snapshot(ctx,project,false);
}

function snapshot(ctx,project,committed) {
  let known=false;
  try {
    known=typeof project==='string' && /^[a-zA-Z0-9_-]+$/.test(project) && isKnownProject(ctx.config,project);
    if (!known) throw new Error('Select a known project for export.');
    return {snapshot_path:writeLearningSnapshot(ctx,project)};
  } catch(error) {
    if (!known && !committed) throw error;
    return {snapshot_path:null,snapshot_warning:{project,code:error.code ?? 'export_failed',retry:'learning_snapshot'}};
  }
}

function changeLearning(db, change) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = change();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Dispatch stores {id, updated_at}. Rapid edits must never share a version.
function versionTime(previous) {
  return new Date(Math.max(Date.now(), (Date.parse(previous?.updated_at) || 0) + 1)).toISOString();
}

function saveVersion(db, item, source, scope, details) {
  db.prepare(`INSERT INTO learning_history(learning_id,source,source_scope,item,details)
    VALUES (?,?,?,?,?)`).run(item.id, source, scope || '', JSON.stringify(item), JSON.stringify(details));
}

// A dependency applies to the lesson identity across edits. Only an explicit
// rebind to reviewed replacement evidence may clear a dependency warning.
function bindLesson(ctx,row,input) {
  if(input.depends_on===undefined) return;
  const {scope,controller_id,depends_on}=input;
  requireLead(ctx,scope,controller_id);
  if(!depends_on?.length) throw Error('Supply a retained source');
  checkDependencies(depends_on,scopedExperiments(ctx,scope));
  ctx.db.exec('CREATE TABLE IF NOT EXISTS lesson_dependencies(lesson INTEGER PRIMARY KEY REFERENCES learnings(id) ON DELETE CASCADE,scope TEXT NOT NULL,refs TEXT NOT NULL)');
  const result=ctx.db.prepare(`INSERT INTO lesson_dependencies VALUES(?,?,?)
    ON CONFLICT(lesson) DO UPDATE SET refs=excluded.refs WHERE scope=excluded.scope`)
    .run(row.id,scope,JSON.stringify(depends_on));
  if(!result.changes) throw Error('Rebind in the original task');
}

function lessonCheck(ctx) {
  if(!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE name='lesson_dependencies'").get()) return ()=>true;
  const byId=new Map(ctx.db.prepare("SELECT * FROM lesson_dependencies").all().map(row=>[row.lesson,row]));
  const cache=new Map();
  return id=>{
    const ref=byId.get(id);
    if(!ref) return true;
    try {
      if(!cache.has(ref.scope)) cache.set(ref.scope,scopedExperiments(ctx,ref.scope));
      checkDependencies(JSON.parse(ref.refs),cache.get(ref.scope));
      return true;
    } catch {return false;}
  };
}

export function recheckLessonIds(ctx) {
  const usable=lessonCheck(ctx);
  if(!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE name='lesson_dependencies'").get()) return [];
  return ctx.db.prepare("SELECT lesson FROM lesson_dependencies").all().map(r=>r.lesson).filter(id=>!usable(id));
}

export function recordLearning(ctx, input, review) {
  const row = changeLearning(ctx.db, () => {
    const saved = upsertLearning(ctx, input);
    bindLesson(ctx,saved,input);
    const details = {
      rationale: typeof input.rationale === 'string' ? input.rationale : '',
      evidence_quote: typeof input.evidence_quote === 'string' ? input.evidence_quote : '',
    };
    if(input.depends_on) details.depends_on=input.depends_on;
    if (review) {
      const { candidate, note, decidedAt } = review;
      const decision = ctx.db.prepare(`UPDATE learning_candidates SET status='approved',
        decided_scope=?, decision_note=?, decided_at=? WHERE candidate_id=? AND status='pending_review'`)
        .run(saved.scope_level, note, decidedAt, candidate.candidate_id);
      if (!decision.changes) throw new Error('This lesson draft has already been reviewed.');
      const run = ctx.db.prepare('SELECT trigger_source, engine, context_note FROM learning_runs WHERE run_id=?')
        .get(candidate.run_id);
      Object.assign(details, {
        candidate_id: candidate.candidate_id, run_id: candidate.run_id, decision_note: note,
        suggested_scope: candidate.suggested_scope, decided_at: decidedAt,
        original: review.original, ...run,
      });
    } else {
      // Store only accepted fields. Never copy unrelated request metadata.
      details.original = Object.fromEntries([...Object.keys(saved), 'scope', 'rationale', 'evidence_quote']
        .filter(k => typeof input[k] === 'string').map(k => [k, input[k]]));
    }
    saveVersion(ctx.db, saved, review ? 'review' : 'manual', review?.candidate.scope ?? input.scope, details);
    return saved;
  });
  return {
    status: 'recorded', merged: row.hit_count > 1, item: row,
    ...snapshot(ctx,row.project,true),
  };
}

function upsertLearning(ctx, {
  scope,
  project,
  scope_level,
  role = 'all',
  pattern,
  when_it_happens,
  bad_example,
  good_example,
  check_how,
  scope_limit,
  evidence_path,
  verified_status = 'unverified',
}) {
  let resolvedProject = project ? String(project).trim() : null;
  let projectName = '';
  let taskScope = '';

  if (scope) {
    const target = resolveScopeTarget(ctx.config, scope);
    resolvedProject = target.projectId;
    projectName = target.projectName;
    taskScope = scope;
  }

  let level = scope_level ? String(scope_level).trim().toLowerCase() : null;
  if (level && !VALID_SCOPE_LEVELS.has(level)) {
    throw new Error(`Invalid scope_level "${scope_level}". Expected task, project, or common.`);
  }
  if (level === 'common') {
    resolvedProject = 'common';
    projectName = 'common';
    taskScope = '';
  } else {
    if (!resolvedProject || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(resolvedProject)) {
      throw new Error('learning_record requires a valid registered "scope" or lowercase ASCII "project" (e.g. "common").');
    }
    if (!isKnownProject(ctx.config, resolvedProject)) {
      throw new Error(`Project "${resolvedProject}" is not registered (use "common" or a registered project).`);
    }
    if (!level) level = resolvedProject === 'common' ? 'common' : 'project';
    if (level === 'task' && !taskScope) {
      throw new Error('scope_level "task" requires a task "scope".');
    }
    if (level !== 'task') taskScope = '';
    if (!projectName) projectName = resolveProjectLabel(ctx.config, resolvedProject);
  }

  if (!VALID_ROLES.has(role)) {
    throw new Error(`Invalid role "${role}". Expected one of: controller, executor, verifier, all.`);
  }
  if (!VALID_STATUS.has(verified_status)) {
    throw new Error(`Invalid verified_status "${verified_status}". Expected unverified, verified, or deprecated.`);
  }

  const fields = {
    pattern: requireText(pattern, 'pattern'),
    when_it_happens: requireText(when_it_happens, 'when_it_happens'),
    bad_example: requireText(bad_example, 'bad_example'),
    good_example: requireText(good_example, 'good_example'),
    check_how: requireText(check_how, 'check_how'),
    scope_limit: requireText(scope_limit, 'scope_limit'),
    evidence_path: requireText(evidence_path, 'evidence_path'),
  };
  const previous = ctx.db.prepare(`SELECT updated_at FROM learnings
    WHERE project=? AND role=? AND pattern=? AND scope_level=? AND task_scope=?`)
    .get(resolvedProject, role, fields.pattern, level, taskScope);
  return ctx.db.prepare(
    `INSERT INTO learnings (
       project, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path,
       verified_status, hit_count, updated_at, scope_level, task_scope, project_name
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(project, role, pattern, scope_level, task_scope) DO UPDATE SET
       when_it_happens = excluded.when_it_happens,
       bad_example = excluded.bad_example,
       good_example = excluded.good_example,
       check_how = excluded.check_how,
       scope_limit = excluded.scope_limit,
       evidence_path = excluded.evidence_path,
       verified_status = excluded.verified_status,
       scope_level = excluded.scope_level,
       task_scope = excluded.task_scope,
       project_name = CASE WHEN excluded.project_name != '' THEN excluded.project_name ELSE learnings.project_name END,
       hit_count = learnings.hit_count + 1,
       updated_at = excluded.updated_at RETURNING *`
  ).get(
    resolvedProject,
    role,
    fields.pattern,
    fields.when_it_happens,
    fields.bad_example,
    fields.good_example,
    fields.check_how,
    fields.scope_limit,
    fields.evidence_path,
    verified_status,
    versionTime(previous),
    level,
    taskScope,
    projectName
  );
}

export function queryLearning(ctx, options) {
  return readLessons(ctx, options);
}

// StatementSync.iterate was added after the earliest supported Node 22 builds.
function rowsOf(stmt,...params) {
  return typeof stmt.iterate === 'function' ? stmt.iterate(...params) : stmt.all(...params);
}

function readLessons(ctx, {
  scope,
  project,
  role,
  query,
  include_common = true,
  verified_only = false,
  include_deprecated = true,
  include_all_tasks = false,
  include_meta = false,
  limit = 10,
} = {}, candidates = false) {
  let targetProject = project ? String(project).trim() : null;
  let exactTaskScope = null;
  if (scope) {
    const target = resolveScopeTarget(ctx.config, scope);
    targetProject = target.projectId;
    exactTaskScope = scope;
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 10));
  const clauses = [];
  const params = [];

  if (targetProject) {
    if (include_common && targetProject !== 'common') {
      clauses.push('(project = ? OR project = ?)');
      params.push(targetProject, 'common');
    } else {
      clauses.push('project = ?');
      params.push(targetProject);
    }
  }

  if (!include_all_tasks) {
    if (exactTaskScope) {
      clauses.push("(scope_level != 'task' OR task_scope = ?)");
      params.push(exactTaskScope);
    } else {
      // A broad search is never a substitute for a task-scoped request.
      clauses.push("scope_level != 'task'");
    }
  }

  if (verified_only) {
    clauses.push("verified_status = 'verified'");
  } else if (!include_deprecated) {
    clauses.push("verified_status != 'deprecated'");
  }

  if (role && role !== 'all') {
    clauses.push('(role = ? OR role = ?)');
    params.push(role, 'all');
  }

  if (typeof query === 'string' && query.trim()) {
    const like = `%${query.trim()}%`;
    clauses.push('(pattern LIKE ? OR when_it_happens LIKE ? OR bad_example LIKE ? OR good_example LIKE ? OR check_how LIKE ?)');
    params.push(like, like, like, like, like);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const usable=lessonCheck(ctx);
  const columns = include_meta
    ? 'id, project, project_name, scope_level, task_scope, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at'
    : 'id, project, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at';

  // Apply scope and approval before ranking. A popular unrelated row must not
  // evict a relevant candidate before its trigger has even been examined.
  if (candidates) {
    const rows=rowsOf(ctx.db.prepare(`SELECT ${columns} FROM learnings ${where}`), ...params);
    return (function*(){for(const row of rows) if(usable(row.id)) yield row;})();
  }
  const items = ctx.db.prepare(
    `SELECT ${columns}
     FROM learnings ${where}
     ORDER BY CASE verified_status WHEN 'verified' THEN 0 WHEN 'unverified' THEN 1 ELSE 2 END,
       CASE scope_level WHEN 'task' THEN 0 WHEN 'project' THEN 1 ELSE 2 END,
       hit_count DESC, updated_at DESC
     LIMIT ?`
  ).all(...params, safeLimit).map(row=>{
    if(!usable(row.id)) {
      row.needs_recheck=true;
      if(row.verified_status==='verified') row.verified_status='unverified';
    }
    if(!include_meta) delete row.id;
    return row;
  }).filter(row=>!verified_only||row.verified_status==='verified');

  return {
    project: targetProject,
    count: items.length,
    items,
  };
}

export function selectInjectedLearnings(ctx, { scope, role = 'executor', text, limit } = {}) {
  const max = Math.min(ctx.config.autoLearn?.maxInject ?? 8, limit ?? 20);
  if (!scope || !text?.trim() || max <= 0) return [];
  const rows = readLessons(ctx, { scope, role, verified_only: true, include_meta: true }, true);
  return rankLessons(rows, text, max);
}

export function updateLearningEntry(ctx, input) {
  const { row, oldProject } = changeLearning(ctx.db, () => updateEntry(ctx, input));
  const warnings=[...new Set([row.project,oldProject])].map(project=>snapshot(ctx,project,true).snapshot_warning).filter(Boolean);
  return warnings.length ? {...row,snapshot_warnings:warnings} : row;
}

function updateEntry(ctx, { id, verified_status, scope_level, scope }) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) throw new Error('Invalid learning id.');
  const existing = ctx.db.prepare('SELECT * FROM learnings WHERE id = ?').get(numericId);
  if (!existing) throw new Error(`Learning #${numericId} not found.`);
  if(verified_status==='verified'&&!lessonCheck(ctx)(numericId)) throw Error('Recheck the source experiment before approval');

  const nextStatus = verified_status ?? existing.verified_status;
  if (!VALID_STATUS.has(nextStatus)) throw new Error(`Invalid verified_status "${nextStatus}".`);

  const nextLevel = scope_level ?? existing.scope_level ?? (existing.project === 'common' ? 'common' : 'project');
  if (!VALID_SCOPE_LEVELS.has(nextLevel)) throw new Error(`Invalid scope_level "${nextLevel}".`);

  let nextProject = existing.project;
  let nextProjectName = existing.project_name;
  let nextTaskScope = existing.task_scope;
  const oldProject = existing.project;

  if (nextLevel === 'common') {
    nextProject = 'common';
    nextProjectName = 'common';
    nextTaskScope = '';
  } else if (nextLevel === 'task') {
    const targetScope = scope_level ? scope || existing.task_scope : existing.task_scope;
    if (!targetScope) throw new Error('Changing to task scope requires a valid scope.');
    validateScope(targetScope);
    const target = resolveScopeTarget(ctx.config, targetScope);
    nextProject = target.projectId;
    nextProjectName = target.projectName;
    nextTaskScope = targetScope;
  } else {
    if (nextProject === 'common') {
      if (!scope) throw new Error('Moving from common to project requires a valid scope.');
      const target = resolveScopeTarget(ctx.config, scope);
      nextProject = target.projectId;
      nextProjectName = target.projectName;
    }
    nextTaskScope = '';
  }

  const collision = ctx.db.prepare(`SELECT id FROM learnings WHERE project=? AND role=? AND pattern=?
    AND scope_level=? AND task_scope=? AND id<>?`)
    .get(nextProject, existing.role, existing.pattern, nextLevel, nextTaskScope, numericId);
  if (collision) throw new Error(`Learning #${collision.id} already has this title and role in that scope. Compare both entries before moving. No changes saved.`);
  const row = ctx.db.prepare(
    `UPDATE learnings SET project = ?, project_name = ?, scope_level = ?, task_scope = ?, verified_status = ?, updated_at = ? WHERE id = ? RETURNING *`
  ).get(nextProject, nextProjectName, nextLevel, nextTaskScope, nextStatus, versionTime(existing), numericId);
  const prior = latestVersion(ctx.db, numericId);
  const { rationale, evidence_quote } = JSON.parse(prior?.details ?? '{}');
  saveVersion(ctx.db, row, 'update', prior?.source_scope || existing.task_scope,
    { rationale, evidence_quote, previous_revision: prior?.revision });
  return { row, oldProject };
}

function latestVersion(db, id) {
  return db.prepare('SELECT * FROM learning_history WHERE learning_id=? ORDER BY revision DESC LIMIT 1').get(id);
}

function visibleLesson(row, project, scope) {
  return row && (row.project === 'common' || row.project === project)
    && (row.scope_level !== 'task' || row.task_scope === scope);
}

// Authority comes from the connection, never from the MCP arguments.
export function learningHistory(ctx, { scope, id, before_revision, limit = 10 }, { controller = false } = {}) {
  if (controller !== true) throw new Error('Learning history requires a controller connection.');
  validateScope(scope);
  const project = resolveScopeTarget(ctx.config, scope).projectId;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid learning id.');
  if (before_revision != null && (!Number.isSafeInteger(before_revision) || before_revision < 1)) {
    throw new Error('Invalid before_revision.');
  }
  const pageSize = Math.min(50, Math.max(1, Math.trunc(limit) || 10));
  const items = [];
  let next = null;
  const current = ctx.db.prepare('SELECT * FROM learnings WHERE id=?').get(id);
  if (visibleLesson(current, project, scope)) {
    const rows = rowsOf(ctx.db.prepare(`SELECT * FROM learning_history WHERE learning_id=?
      AND (source_scope='' OR source_scope=?) AND revision<? ORDER BY revision DESC`),
      id, scope, before_revision ?? Number.MAX_SAFE_INTEGER);
    for (const version of rows) {
      const item = JSON.parse(version.item);
      if (!visibleLesson(item, project, scope)) continue;
      if (items.length === pageSize) {
        next = items.at(-1).revision;
        break;
      }
      const { revision, source, source_scope } = version;
      items.push({ revision, source, source_scope, item, ...JSON.parse(version.details) });
    }
  }
  return { scope, id, count: items.length, items, next_before_revision: next };
}

// The caller supplies a verified launch identity. No file reads, original
// drafts, decision notes or cross-task evidence are exposed to a worker.
export function workerLesson(ctx, { id, scope }, worker) {
  const denied = new Error('Lesson unavailable for this assignment.');
  if (!worker?.worker_id || (scope !== undefined && scope !== worker.scope)
      || !Number.isSafeInteger(id) || id < 1) throw denied;
  const launch = ctx.db.prepare(`SELECT prompt_lessons FROM workers
    WHERE worker_id=? AND scope=? AND status='running'`).get(worker.worker_id, worker.scope);
  const refs = JSON.parse(launch?.prompt_lessons ?? '[]');
  const ref = Array.isArray(refs) && refs.find(r => r.id === id);
  if (!ref) throw denied;
  const project = resolveScopeTarget(ctx.config, worker.scope).projectId;
  const row = ctx.db.prepare("SELECT * FROM learnings WHERE id=? AND verified_status='verified' AND updated_at=?")
    .get(id, ref.updated_at);
  if (!visibleLesson(row, project, worker.scope)||!lessonCheck(ctx)(id)) throw denied;
  const version = latestVersion(ctx.db, id);
  if (!version || JSON.parse(version.item).updated_at !== ref.updated_at) throw denied;
  const { pattern, role, scope_level, when_it_happens, good_example, bad_example, check_how, scope_limit, updated_at } = row;
  const result = { scope: worker.scope, id, revision: version.revision, pattern, role, scope_level, when_it_happens,
    good_example, bad_example, check_how, scope_limit, updated_at };
  if (version.source_scope === worker.scope) {
    const { rationale, evidence_quote } = JSON.parse(version.details);
    Object.assign(result, { rationale, evidence_quote, evidence_path: row.evidence_path });
  }
  return result;
}
