import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileText, securePath } from './ui/fs-api.mjs';
import path from 'node:path';
import { workerRole } from './skills.mjs';
import { refreshBoardConfig, workspaceRoots } from './config.mjs';

// A task-only grant permits follow-ups to seats actually dispatched in that task.
// Explicit seat lists remain restrictive. Mentions in a document never create seats.
export function taskRoutes(ctx, scope, directory) {
  refreshBoardConfig(ctx.config);
  const grants = ctx.config.boardRoutes.filter(r => path.resolve(ctx.config.workspaceRoot, r.taskDirectory) === directory);
  if (!grants.some(r => !r.seat && !r.engine)) return grants;
  const result = [...grants];
  const seen = new Set(grants.map(r => r.seat));
  const rows = ctx.db.prepare('SELECT name,engine FROM workers WHERE scope=? ORDER BY started_at DESC,rowid DESC').all(scope);
  for (const { name, engine } of rows) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (Object.hasOwn(ctx.config.engines, engine)) result.push({ taskDirectory: directory, seat: name, engine });
  }
  return result;
}

export function readDispatchBoard(config, board) {
  return fileText(securePath(workspaceRoots(config), board), Infinity);
}

export function boardMentions(body, seat) {
  return body.split(/\r?\n/).slice(0, -1)
      .map(line => line.match(/^\s*(?:-\s+)?@([\p{L}\p{N}_-]+)[\s：:]+(.+)$/u))
      .filter(m => m && m[1] === seat).map(m => ({
        text: m[2].trim(), hash: createHash('sha256').update(m[2].trim()).digest('hex'),
      }));
}

// Capture old mentions before the first dispatch or follow-up becomes visible.
// A fast reply between two watcher ticks must not be mistaken for old history.
export function primeSeat(ctx, scope, seat, board) {
  const db = ctx.db;
  if (db.prepare('SELECT 1 FROM board_route_init WHERE scope=? AND seat=?').get(scope,seat)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('INSERT OR IGNORE INTO board_route_init VALUES(?,?)').run(scope,seat).changes && existsSync(board)) {
      const text = readDispatchBoard(ctx.config, board);
      const insert = db.prepare("INSERT OR IGNORE INTO board_delivery VALUES(?,?,?,'baseline',NULL)");
      for (const msg of boardMentions(text, seat)) insert.run(scope,seat,msg.hash);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

const workerRoles = new Set(['executor', 'research', 'verifier']);

// A board mention selects a seat, not a permission. Look up registered roles
// exactly as a direct dispatch does. Never infer a role from free-form text.
export function resolveWorkerRole(ctx, { scope, directory, seat, requested, resumeId }) {
  const configured = new Set((ctx.config.boardRoutes ?? [])
    .filter(route => directory && route.seat === seat && route.role !== undefined &&
      path.resolve(ctx.config.workspaceRoot, route.taskDirectory) === directory)
    .map(route => route.role));
  if (configured.size > 1) throw new Error('Conflicting worker roles for this seat.');
  const [routeRole] = configured;
  const previous = resumeId && workerRole(ctx, scope, resumeId);
  for (const value of [requested, routeRole, previous]) {
    if (value != null && !workerRoles.has(value)) throw new Error('Unsupported worker role.');
  }
  if (new Set([requested, routeRole, previous].filter(Boolean)).size > 1) {
    throw new Error('Worker role conflicts with the configured seat or resumed session.');
  }
  if (routeRole) return { role: routeRole, source: 'route' };
  if (requested) return { role: requested, source: 'explicit' };
  if (previous) return { role: previous, source: 'resume' };
  const priorId = ctx.db.prepare(`SELECT worker_id FROM workers WHERE scope=? AND name=?
    ORDER BY started_at DESC,rowid DESC LIMIT 1`).get(scope, seat)?.worker_id;
  const priorRole = priorId && workerRole(ctx, scope, priorId);
  if (priorRole) return { role: priorRole, source: 'seat' };
  if (workerRoles.has(seat)) return { role: seat, source: 'standard' };
  return { role: 'executor', source: 'default' };
}
