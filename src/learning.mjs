import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ensureRuntimeLayout, validateScope } from './config.mjs';
import { rankLessons } from './lesson-ranking.mjs';
import { discoverWorkspace, diskProjectId, resolveScopeTarget } from './workspace.mjs';

const VALID_ROLES = new Set(['controller', 'executor', 'verifier', 'all']);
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
  if (projectId === 'common' || Boolean(config.projects[projectId])) return true;
  if (diskProjectId(projectId)) {
    return discoverWorkspace(config).some(p => p.projectId === projectId);
  }
  return false;
}

export function writeLearningSnapshot(ctx, project) {
  ensureRuntimeLayout(ctx.config);
  const rows = ctx.db.prepare(
    `SELECT project, scope_level, task_scope, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at
     FROM learnings WHERE project = ? ORDER BY updated_at DESC`
  ).all(project);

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

export function recordLearning(ctx, {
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
  const updatedAt = new Date().toISOString();

  const row = ctx.db.prepare(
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
    updatedAt,
    level,
    taskScope,
    projectName
  );

  const snapshotPath = writeLearningSnapshot(ctx, resolvedProject);
  return {
    status: 'recorded',
    merged: row.hit_count > 1,
    item: row,
    snapshot_path: snapshotPath,
  };
}

export function queryLearning(ctx, options) {
  return readLessons(ctx, options);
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
    } else if (targetProject && targetProject !== 'common') {
      // Project-wide queries without a specific task scope omit other tasks' private lessons unless requested.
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
  const columns = include_meta
    ? 'id, project, project_name, scope_level, task_scope, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at'
    : 'project, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at';

  // Apply scope and approval before ranking. A popular unrelated row must not
  // evict a relevant candidate before its trigger has even been examined.
  if (candidates) {
    return ctx.db.prepare(`SELECT ${columns} FROM learnings ${where}`).iterate(...params);
  }
  const items = ctx.db.prepare(
    `SELECT ${columns}
     FROM learnings ${where}
     ORDER BY CASE verified_status WHEN 'verified' THEN 0 WHEN 'unverified' THEN 1 ELSE 2 END,
       CASE scope_level WHEN 'task' THEN 0 WHEN 'project' THEN 1 ELSE 2 END,
       hit_count DESC, updated_at DESC
     LIMIT ?`
  ).all(...params, safeLimit);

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

export function updateLearningEntry(ctx, { id, verified_status, scope_level, scope }) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) throw new Error('Invalid learning id.');
  const existing = ctx.db.prepare('SELECT * FROM learnings WHERE id = ?').get(numericId);
  if (!existing) throw new Error(`Learning #${numericId} not found.`);

  const nextStatus = verified_status ?? existing.verified_status;
  if (!VALID_STATUS.has(nextStatus)) throw new Error(`Invalid verified_status "${nextStatus}".`);

  let nextLevel = scope_level ?? existing.scope_level ?? (existing.project === 'common' ? 'common' : 'project');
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
    const targetScope = scope || existing.task_scope;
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

  const updatedAt = new Date().toISOString();
  ctx.db.prepare(
    `UPDATE learnings SET project = ?, project_name = ?, scope_level = ?, task_scope = ?, verified_status = ?, updated_at = ? WHERE id = ?`
  ).run(nextProject, nextProjectName, nextLevel, nextTaskScope, nextStatus, updatedAt, numericId);

  writeLearningSnapshot(ctx, nextProject);
  if (oldProject !== nextProject) writeLearningSnapshot(ctx, oldProject);
  return ctx.db.prepare('SELECT * FROM learnings WHERE id = ?').get(numericId);
}
