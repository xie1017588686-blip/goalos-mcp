import { existsSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { matchLayoutFile, workspaceRoots } from './config.mjs';
import { blockedName, fileText, securePath } from './ui/fs-api.mjs';
import { discoverWorkspace, resolveScopeTarget } from './workspace.mjs';

export const VALID_TASK_STATES = new Set(['active', 'review', 'blocked', 'done', 'archived']);

const STATE_ALIASES = new Map([
  ['active', 'active'], ['open', 'active'], ['in_progress', 'active'], ['working', 'active'],
  ['进行中', 'active'], ['活跃', 'active'], ['推进中', 'active'], ['开展中', 'active'],
  ['review', 'review'], ['awaiting_review', 'review'], ['待验收', 'review'], ['待审', 'review'], ['待复核', 'review'],
  ['blocked', 'blocked'], ['阻塞', 'blocked'], ['卡住', 'blocked'], ['挂起', 'blocked'],
  ['done', 'done'], ['completed', 'done'], ['closed', 'done'], ['已完成', 'done'], ['已完结', 'done'], ['已结单', 'done'],
  ['archived', 'archived'], ['history', 'archived'], ['已归档', 'archived'], ['归档', 'archived'], ['历史', 'archived'],
]);

function normalizeState(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return STATE_ALIASES.get(key) ?? null;
}

function parseDepList(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map(v => String(v ?? '').trim()).filter(Boolean))].slice(0, 20);
  }
  if (typeof raw !== 'string') return [];
  const cleaned = raw.trim();
  if (!cleaned || /^(?:无|none|n\/a|-)$/i.test(cleaned)) return [];
  return [...new Set(
    cleaned.split(/[,，、;；]/).map(item => item.trim().replace(/^`+|`+$/g, '').replace(/^《|》$/g, '')).filter(Boolean)
  )].slice(0, 20);
}

export function parseBriefLifecycle(text) {
  if (typeof text !== 'string' || !text.trim()) return { state: null, depends_on: [] };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 30);
  let state = null;
  let depends_on = [];
  for (const line of lines) {
    const clean = line.replace(/^\s*[-*>\s]*/, '').replace(/\*\*/g, '').trim();
    if (!state) {
      const mState = clean.match(/^(?:状态|工单状态|status|state)\s*[:：]\s*([^\s#（(]+)/i);
      if (mState) state = normalizeState(mState[1]);
    }
    if (!depends_on.length) {
      const mDep = clean.match(/^(?:前置依赖|依赖工单|依赖|depends_on|depends|blocked_by)\s*[:：]\s*(.+)$/i);
      if (mDep) depends_on = parseDepList(mDep[1]);
    }
  }
  return { state, depends_on };
}

function readTaskBriefMeta(config, roots, taskDir) {
  try {
    const real = securePath(roots, taskDir);
    const mdFiles = readdirSync(real, { withFileTypes: true })
      .filter(e => e.isFile() && !e.isSymbolicLink() && /\.md$/i.test(e.name) && !blockedName(e.name))
      .map(e => e.name);
    let latestMtime = 0;
    for (const name of mdFiles) {
      const st = lstatSync(path.join(real, name), { throwIfNoEntry: false });
      if (st && st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
    }
    const brief = matchLayoutFile(config, 'brief', mdFiles)
      ?? mdFiles.find(n => /^(?:README|TASK)\.md$/i.test(n));
    let parsed = { state: null, depends_on: [] };
    if (brief) {
      const head = fileText(path.join(real, brief), 2048, 'head');
      parsed = parseBriefLifecycle(head);
    }
    return { ...parsed, latestMtime };
  } catch {
    return { state: null, depends_on: [], latestMtime: 0 };
  }
}

function safeJsonArray(raw) {
  try {
    const val = JSON.parse(raw || '[]');
    return Array.isArray(val) ? val.map(v => String(v ?? '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function enrichWorkspaceProjects(ctx, projects) {
  const config = ctx.config;
  const db = ctx.db;
  const roots = workspaceRoots(config);
  const authorizedDirs = new Set(
    (config.boardRoutes ?? []).map(r => path.resolve(config.workspaceRoot, r.taskDirectory))
  );

  const metaMap = new Map();
  const controllerMap = new Map();
  const runningMap = new Map();

  if (db && db.isOpen !== false) {
    try {
      for (const row of db.prepare('SELECT scope, state, depends_on, note, updated_at FROM task_meta').all()) {
        metaMap.set(row.scope, {
          state: VALID_TASK_STATES.has(row.state) ? row.state : 'active',
          depends_on: safeJsonArray(row.depends_on),
          note: row.note || '',
          updated_at: row.updated_at,
        });
      }
    } catch {}
    try {
      for (const row of db.prepare('SELECT scope, controller_id, engine, claimed_at FROM controllers').all()) {
        controllerMap.set(row.scope, row);
      }
    } catch {}
    try {
      for (const row of db.prepare("SELECT scope, COUNT(*) AS cnt FROM workers WHERE status IN ('running', 'queued') GROUP BY scope").all()) {
        runningMap.set(row.scope, row.cnt);
      }
    } catch {}
  }

  // First pass: enrich individual tasks
  const allTasks = [];
  const enrichedProjects = projects.map(project => {
    const tasks = project.tasks.map(task => {
      const authorized = authorizedDirs.has(path.resolve(task.dir));
      const controller = controllerMap.get(task.scope) ?? null;
      const running_workers = runningMap.get(task.scope) ?? 0;
      const meta = metaMap.get(task.scope) ?? null;
      const disk = readTaskBriefMeta(config, roots, task.dir);

      let state;
      let state_source;
      if (meta?.state) {
        state = meta.state;
        state_source = 'meta';
      } else if (disk.state) {
        state = disk.state;
        state_source = 'brief';
      } else if (authorized || controller || running_workers > 0) {
        state = 'active';
        state_source = 'signal';
      } else {
        state = 'archived';
        state_source = 'default';
      }

      const rawDeps = meta?.depends_on?.length ? meta.depends_on : disk.depends_on;
      const active = running_workers > 0 || ['active', 'review', 'blocked'].includes(state);
      const updated_at = meta?.updated_at || (disk.latestMtime ? new Date(disk.latestMtime).toISOString() : null);

      const enriched = {
        ...task,
        authorized,
        has_controller: Boolean(controller),
        controller_engine: controller?.engine ?? null,
        running_workers,
        state,
        state_source,
        active,
        note: meta?.note ?? '',
        depends_on: rawDeps,
        updated_at,
        _mtime: disk.latestMtime,
      };
      allTasks.push(enriched);
      return enriched;
    });
    return { ...project, tasks };
  });

  // Second pass: resolve dependency targets & satisfaction
  const byScope = new Map(allTasks.map(t => [t.scope, t]));
  const resolveDep = (project, ref) => {
    const q = String(ref ?? '').trim();
    const ql = q.toLowerCase();
    if (byScope.has(q)) return byScope.get(q);
    // Prefer same-project match first
    const sameExact = project.tasks.find(t => t.name.toLowerCase() === ql);
    if (sameExact) return sameExact;
    const samePartial = project.tasks.filter(t => t.name.toLowerCase().includes(ql));
    if (samePartial.length === 1) return samePartial[0];
    // Optional cross-project "Project/Task" format or unique global name
    if (q.includes('/')) {
      const [pName, ...rest] = q.split('/');
      const tName = rest.join('/').toLowerCase();
      const targetProj = enrichedProjects.find(p => p.name.toLowerCase() === pName.toLowerCase());
      const found = targetProj?.tasks.find(t => t.name.toLowerCase() === tName);
      if (found) return found;
    }
    const globalExact = allTasks.filter(t => t.name.toLowerCase() === ql);
    if (globalExact.length === 1) return globalExact[0];
    return null;
  };

  const stateRank = task => {
    if (task.running_workers > 0) return 0;
    if (task.state === 'blocked') return 1;
    if (task.state === 'review') return 2;
    if (task.active && !task.waiting) return 3;
    if (task.active && task.waiting) return 4;
    if (task.state === 'done') return 5;
    return 6;
  };

  for (const project of enrichedProjects) {
    for (const task of project.tasks) {
      const deps = [];
      for (const ref of task.depends_on) {
        const target = resolveDep(project, ref);
        if (target && target.scope === task.scope) continue;
        const targetState = target?.state ?? 'unknown';
        const satisfied = target ? ['done', 'archived'].includes(targetState) && target.running_workers === 0 : false;
        deps.push({
          ref,
          name: target?.name ?? ref,
          project: target?.projectName ?? null,
          scope: target?.scope ?? null,
          state: targetState,
          satisfied,
        });
      }
      task.dependencies = deps;
      task.waiting_on = deps.filter(d => !d.satisfied).map(d => d.name);
      task.waiting = task.active && task.waiting_on.length > 0;
      delete task._mtime;
    }

    project.tasks.sort((a, b) => {
      const rankDiff = stateRank(a) - stateRank(b);
      if (rankDiff !== 0) return rankDiff;
      return String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || a.name.localeCompare(b.name);
    });
    project.active_count = project.tasks.filter(t => t.active).length;
    project.history_count = project.tasks.length - project.active_count;
    project.has_active = project.active_count > 0;
  }

  enrichedProjects.sort((a, b) => {
    if (a.has_active !== b.has_active) return a.has_active ? -1 : 1;
    if (a.active_count !== b.active_count) return b.active_count - a.active_count;
    return a.name.localeCompare(b.name);
  });

  return enrichedProjects;
}

export function getTaskLifecycle(ctx, scope) {
  const projects = enrichWorkspaceProjects(ctx, discoverWorkspace(ctx.config));
  for (const project of projects) {
    const found = project.tasks.find(t => t.scope === scope);
    if (found) {
      return {
        scope: found.scope,
        state: found.state,
        active: found.active,
        waiting: found.waiting,
        waiting_on: found.waiting_on,
        dependencies: found.dependencies,
        note: found.note,
        updated_at: found.updated_at,
      };
    }
  }
  return null;
}

export function ensureTaskActiveOnClaim(ctx, scope) {
  if (!ctx.db || ctx.db.isOpen === false) return;
  try {
    const existing = ctx.db.prepare('SELECT state FROM task_meta WHERE scope = ?').get(scope);
    if (!existing || ['archived', 'done'].includes(existing.state)) {
      ctx.db.prepare(
        `INSERT INTO task_meta (scope, state, depends_on, note, updated_at)
         VALUES (?, 'active', '[]', '', ?)
         ON CONFLICT(scope) DO UPDATE SET state = 'active', updated_at = excluded.updated_at`
      ).run(scope, new Date().toISOString());
    }
  } catch {}
}

export function setTaskLifecycle(ctx, { scope, state, depends_on, note } = {}) {
  const target = resolveScopeTarget(ctx.config, scope);
  const existing = ctx.db.prepare('SELECT state, depends_on, note FROM task_meta WHERE scope = ?').get(scope);

  let nextState = existing?.state ?? 'active';
  if (state !== undefined) {
    const normalized = normalizeState(state);
    if (!normalized || !VALID_TASK_STATES.has(normalized)) {
      throw new Error(`Invalid task state "${state}". Expected active, review, blocked, done, or archived.`);
    }
    nextState = normalized;
  }

  let nextDeps = existing ? safeJsonArray(existing.depends_on) : [];
  if (depends_on !== undefined) {
    nextDeps = parseDepList(depends_on).filter(dep => dep !== scope && dep.toLowerCase() !== target.taskName.toLowerCase());
  }

  const nextNote = note !== undefined ? String(note ?? '').trim().slice(0, 300) : (existing?.note ?? '');
  const updatedAt = new Date().toISOString();

  ctx.db.prepare(
    `INSERT INTO task_meta (scope, state, depends_on, note, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET
       state = excluded.state,
       depends_on = excluded.depends_on,
       note = excluded.note,
       updated_at = excluded.updated_at`
  ).run(scope, nextState, JSON.stringify(nextDeps), nextNote, updatedAt);

  return getTaskLifecycle(ctx, scope) ?? {
    scope,
    state: nextState,
    active: ['active', 'review', 'blocked'].includes(nextState),
    waiting: false,
    waiting_on: [],
    dependencies: [],
    note: nextNote,
    updated_at: updatedAt,
  };
}
