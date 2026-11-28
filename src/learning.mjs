import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ensureRuntimeLayout, projectFromScope, resolveProject, validateScope } from './config.mjs';

const VALID_ROLES = new Set(['controller', 'executor', 'verifier', 'all']);
const VALID_STATUS = new Set(['unverified', 'verified', 'deprecated']);

function requireText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`learning_record requires non-empty "${field}".`);
  }
  return value.trim();
}

function writeLearningSnapshot(ctx, project) {
  ensureRuntimeLayout(ctx.config);
  const rows = ctx.db.prepare(
    `SELECT project, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at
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
  if (scope) {
    validateScope(scope);
    resolveProject(ctx.config, scope);
    resolvedProject = projectFromScope(scope);
  }
  if (!resolvedProject || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(resolvedProject)) {
    throw new Error('learning_record requires a valid registered "scope" or lowercase ASCII "project" (e.g. "common").');
  }
  if (resolvedProject !== 'common' && !ctx.config.projects[resolvedProject]) {
    throw new Error(`Project "${resolvedProject}" is not registered (use "common" or a registered project).`);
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

  ctx.db.prepare(
    `INSERT INTO learnings (
       project, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(project, role, pattern) DO UPDATE SET
       when_it_happens = excluded.when_it_happens,
       bad_example = excluded.bad_example,
       good_example = excluded.good_example,
       check_how = excluded.check_how,
       scope_limit = excluded.scope_limit,
       evidence_path = excluded.evidence_path,
       verified_status = excluded.verified_status,
       hit_count = learnings.hit_count + 1,
       updated_at = excluded.updated_at`
  ).run(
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
    updatedAt
  );

  const row = ctx.db.prepare(
    'SELECT * FROM learnings WHERE project = ? AND role = ? AND pattern = ?'
  ).get(resolvedProject, role, fields.pattern);

  const snapshotPath = writeLearningSnapshot(ctx, resolvedProject);
  return {
    status: 'recorded',
    merged: row.hit_count > 1,
    item: row,
    snapshot_path: snapshotPath,
  };
}

export function queryLearning(ctx, {
  scope,
  project,
  role,
  query,
  include_common = true,
  limit = 10,
} = {}) {
  let targetProject = project ? String(project).trim() : null;
  if (scope) {
    validateScope(scope);
    resolveProject(ctx.config, scope);
    targetProject = projectFromScope(scope);
  }

  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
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
  const items = ctx.db.prepare(
    `SELECT project, role, pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at
     FROM learnings ${where}
     ORDER BY CASE verified_status WHEN 'verified' THEN 0 WHEN 'unverified' THEN 1 ELSE 2 END, hit_count DESC, updated_at DESC
     LIMIT ?`
  ).all(...params, safeLimit);

  return {
    project: targetProject,
    count: items.length,
    items,
  };
}
