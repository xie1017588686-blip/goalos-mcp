import { existsSync } from 'node:fs';
import { getLearningStatus, reviewLearningCandidate, triggerAutoLearning } from '../auto-learn.mjs';
import { refreshBoardConfig, updateConfigFile } from '../config.mjs';
import { updateLearningEntry, recheckLessonIds } from '../learning.mjs';
import { setTaskLifecycle } from '../task-lifecycle.mjs';
import { createTaskScaffold, initWorkspace } from '../workspace-init.mjs';
import { resolveProjectNameMap, resolveScopeTarget } from '../workspace.mjs';
import { fail } from './fs-api.mjs';

export const LEARNING_WRITE_ROUTES = new Set([
  '/api/learning/config',
  '/api/learning/trigger',
  '/api/learning/review',
  '/api/learning/entry',
  '/api/workspace/init',
  '/api/task/state',
]);

export function learningBadge(ctx, scope) {
  const globalStatus = getLearningStatus(ctx);
  const scopedStatus = scope ? getLearningStatus(ctx, scope) : globalStatus;
  return {
    enabled: globalStatus.enabled,
    idle_observer: globalStatus.idle_observer,
    running: globalStatus.running,
    pending_count: globalStatus.pending_review_count,
    scoped_pending_count: scopedStatus.pending_review_count,
    latest_status: (scopedStatus.latest_run ?? globalStatus.latest_run)?.status ?? null,
    latest_trigger: (scopedStatus.latest_run ?? globalStatus.latest_run)?.trigger_source ?? null,
    latest_summary: (scopedStatus.latest_run ?? globalStatus.latest_run)?.summary ?? '',
  };
}

export function collectLearningOverview(ctx, { scope, readOnly = false, filter, offset = 0 } = {}) {
  try { refreshBoardConfig(ctx.config); } catch {}
  const nameMap = resolveProjectNameMap(ctx.config);
  let target = null;
  if (scope) {
    try { target = resolveScopeTarget(ctx.config, scope); } catch {}
  }
  const targetProject = target?.projectId ?? null;
  const originals = Object.entries(target?.item?.files ?? {});
  // A relative filename needs a known source task. Project-wide lessons can
  // outlive their original task, so never guess the source from a basename.
  const evidence = ({ evidence_path, source_scope, ...row }) => {
    const origin = row.scope || source_scope || row.task_scope;
    const match = (!origin || origin === scope) && (row.project === targetProject || row.project === 'common')
      && originals.find(([name, full]) => full === evidence_path || (origin === scope && name === evidence_path));
    return { ...row, evidence_file: match ? match[0] : null };
  };

  const pending = ctx.db.prepare(
    `SELECT candidate_id, run_id, scope, project, project_name, task_name, suggested_scope, role,
            pattern, rationale, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, created_at
     FROM learning_candidates
     WHERE status = 'pending_review'
     ORDER BY (scope = ?) DESC, created_at DESC
     LIMIT 30`
  ).all(scope || '').map(evidence);

  // Apply the selected tab before limiting rows. A busy unrelated project
  // must not push all the current project's evidence off the first page.
  const filters = new Map([
    ['verified',["verified_status='verified'"]],
    ['unverified',["verified_status='unverified'"]],
    ['deprecated',["verified_status='deprecated'"]],
    ['common',["verified_status='verified' AND scope_level='common'"]],
    ['task',["verified_status='verified' AND scope_level='task' AND project=? AND task_scope=?",targetProject,scope??'']],
    ['project',["verified_status='verified' AND scope_level='project' AND project=?",targetProject]],
    ['relevant',scope ? ["verified_status='verified' AND (project='common' OR (project=? AND (scope_level!='task' OR task_scope=?)))",targetProject,scope]
      : ["verified_status='verified'"]],
  ]);
  // Derive the tab before paging. Never change the historical approval.
  const blocked=recheckLessonIds(ctx);
  const flag='id IN (SELECT value FROM json_each(?))';
  const status="CASE WHEN verified_status='verified' AND "+flag+" THEN 'unverified' ELSE verified_status END";
  const [base,...params]=filters.get(filter)??['1'];
  const condition=base.replace('verified_status',status);
  if(condition!==base) params.unshift(JSON.stringify(blocked));
  const total = ctx.db.prepare('SELECT count(*) AS n FROM learnings WHERE '+condition).get(...params).n;
  const start = Number.isSafeInteger(offset) && offset>=0 && offset<total ? offset : 0;
  const allLearnings = ctx.db.prepare(
    `SELECT id, project, project_name, scope_level, task_scope, role, pattern, when_it_happens,
            bad_example, good_example, check_how, scope_limit, evidence_path, verified_status, hit_count, updated_at,
            (SELECT source_scope FROM learning_history WHERE learning_id=learnings.id ORDER BY revision DESC LIMIT 1) AS source_scope
     FROM learnings WHERE ${condition}
     ORDER BY CASE verified_status WHEN 'verified' THEN 0 WHEN 'unverified' THEN 1 ELSE 2 END,
       CASE scope_level WHEN 'task' THEN 0 WHEN 'project' THEN 1 ELSE 2 END,
       hit_count DESC, updated_at DESC, id DESC
     LIMIT 120 OFFSET ?`
  ).all(...params,start).map(evidence).map(row => ({
    ...row,
    ...(blocked.includes(row.id) && {needs_recheck:true,verified_status:row.verified_status==='verified'?'unverified':row.verified_status}),
    project_label: row.project === 'common' ? 'common' : (row.project_name || nameMap.get(row.project) || row.project),
    scope_level: row.scope_level || (row.project === 'common' ? 'common' : 'project'),
    relevant_to_scope: !scope
      || row.project === 'common'
      || (row.project === targetProject && (row.scope_level !== 'task' || row.task_scope === scope)),
  }));

  const runs = ctx.db.prepare(
    `SELECT run_id, scope, project, trigger_source, context_note, engine, status, candidate_count, summary, error_message, started_at, finished_at
     FROM learning_runs
     ORDER BY started_at DESC
     LIMIT 20`
  ).all().map(row => ({
    ...row,
    project_label: nameMap.get(row.project) || row.project,
  }));

  return {
    scope: scope || null,
    target_project: targetProject,
    page:{total,offset:start,next_offset:start+120<total?start+120:null},
    auto_learn: { ...ctx.config.autoLearn },
    engines: Object.keys(ctx.config.engines ?? {}),
    config_path: ctx.config.configPath,
    workspace_root: ctx.config.workspaceRoot,
    layout: ctx.config.layout,
    needs_init: Boolean(ctx.config.needsInit),
    read_only: readOnly,
    status: getLearningStatus(ctx),
    pending,
    verified: allLearnings.filter(item => item.verified_status === 'verified'),
    unverified: allLearnings.filter(item => item.verified_status === 'unverified'),
    deprecated: allLearnings.filter(item => item.verified_status === 'deprecated'),
    runs,
  };
}

export function handleLearningWrite(ctx, pathname, body) {
  if (pathname === '/api/learning/config') {
    const next = { ...ctx.config.autoLearn };
    if (Object.hasOwn(body, 'enabled')) {
      if (typeof body.enabled !== 'boolean') fail(400, 'enabled must be a boolean.');
      next.enabled = body.enabled;
    }
    if (Object.hasOwn(body, 'idleObserver')) {
      if (typeof body.idleObserver !== 'boolean') fail(400, 'idleObserver must be a boolean.');
      next.idleObserver = body.idleObserver;
    }
    if (Object.hasOwn(body, 'idleMinutes')) {
      const mins = Number(body.idleMinutes);
      if (!Number.isFinite(mins) || mins < 1 || mins > 120) fail(400, 'idleMinutes must be between 1 and 120.');
      next.idleMinutes = Math.round(mins);
    }
    if (Object.hasOwn(body, 'engine')) {
      const eng = String(body.engine ?? '').trim();
      if (!eng || (eng !== 'auto' && !Object.hasOwn(ctx.config.engines, eng))) {
        fail(400, `Unknown engine "${eng}".`);
      }
      next.engine = eng;
    }

    if (ctx.config.configPath && existsSync(ctx.config.configPath)) {
      updateConfigFile(ctx.config, raw => {
        raw.autoLearn = { ...(raw.autoLearn ?? {}), ...next };
        return raw;
      });
    } else {
      ctx.config.autoLearn = next;
    }
    return { ok: true, auto_learn: { ...ctx.config.autoLearn } };
  }

  if (pathname === '/api/learning/trigger') {
    if (typeof body.scope !== 'string' || !body.scope.trim()) fail(400, 'scope is required.');
    const { _promise, ...result } = triggerAutoLearning(ctx, {
      scope: body.scope.trim(),
      trigger_source: 'ui_manual',
      context_note: typeof body.context_note === 'string' ? body.context_note.trim() : '',
      force: body.force !== false,
    });
    return result;
  }

  if (pathname === '/api/learning/review') {
    return reviewLearningCandidate(ctx, body);
  }

  if (pathname === '/api/learning/entry') {
    return { ok: true, item: updateLearningEntry(ctx, body) };
  }

  if (pathname === '/api/task/state') {
    return { ok: true, lifecycle: setTaskLifecycle(ctx, body) };
  }

  if (pathname === '/api/workspace/init') {
    const mode = body.mode;
    if (mode === 'new_task') {
      return createTaskScaffold(ctx.config, {
        project: body.project,
        task: body.task,
        goal: body.goal,
        authorize: body.newProject !== true && body.authorize === true,
        newProject: body.newProject === true,
      });
    }
    const res = initWorkspace({
      configPath: ctx.config.configPath,
      workspaceRoot: body.workspace_root,
      lang: body.lang ?? ctx.config.lang,
      mode: mode === 'bind' ? 'bind' : 'scaffold',
      projectName: body.project,
      taskName: body.task,
      taskDirs: Array.isArray(body.task_dirs) ? body.task_dirs : undefined,
      autoGrantStarter: body.authorize !== false,
      dryRun: body.dry_run === true,
      force: body.force === true,
    });
    if (res.status === 'initialized') {
      try { refreshBoardConfig(ctx.config); } catch {}
    }
    return res;
  }

  fail(404, 'Not Found.');
}
