import { focusPage } from './focus.mjs';
import { taskSnapshot } from './navigation.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getLearningStatus, triggerAutoLearning } from './auto-learn.mjs';
import { bindBoardTask, diskScope, findWorkspaceItem } from './workspace.mjs';
import { workspaceLayout } from './workspace-layout.mjs';
import { fileText, securePath } from './ui/fs-api.mjs';
import { postMessage, readReturnReceipts, sendBoardReturns } from './board.mjs';
import { ensureRuntimeLayout, resolveProject, validateScope, workspaceRoots } from './config.mjs';
import { selectInjectedLearnings } from './learning.mjs';
import { controllerBrief, resolveControllerContext } from './skills.mjs';
import { controllerClaims, taskContinuity } from './continuity.mjs';
import { ensureTaskActiveOnClaim, getTaskLifecycle } from './task-lifecycle.mjs';
import { uninitializedGuidance } from './workspace-init.mjs';
import { readStatusNotices } from './status-notices.mjs';
import { bindControllerReturnHost, requestChatBinding } from './worker-returns.mjs';

function projectRuleStatus(project) {
  const describe = filePath => (filePath ? { path: filePath, exists: existsSync(filePath) } : null);
  return {
    project: project.id,
    root: project.root,
    docs: describe(project.docs),
    playbook: describe(project.playbook),
    workerRules: describe(project.workerRules),
    allowedCwds: project.allowedCwds,
  };
}

export function readHandoff(ctx, { scope, keyword, document, view } = {}, { includeConfigured = false, seatLookup = false } = {}) {
  if (ctx.config.needsInit && (!scope || !ctx.config.projects[scope.split('/')[0]])) {
    return uninitializedGuidance(ctx.config);
  }
  if (keyword || diskScope(scope) || (scope && !ctx.config.projects[scope.split('/')[0]])) {
    const item = findWorkspaceItem(ctx.config, keyword ?? scope);
    if (item.scope) {
      if (ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gh_transport_messages'").get()) {
        item.github_messages = ctx.db.prepare(
          'SELECT message_id,task_id,state,received_at,source_commit FROM gh_transport_messages WHERE scope=? ORDER BY rowid DESC LIMIT 50'
        ).all(item.scope);
      }
      if (document) {
        if (Object.hasOwn(item.files, document)) {
          return { scope: item.scope, file: item.files[document],
            text: fileText(securePath(workspaceRoots(ctx.config), item.files[document])) };
        }
        const artifact = workspaceLayout(ctx, item, document);
        if (artifact) return artifact;
        throw new Error('Unknown task document.');
      }
      const compact = view === 'focus';
      const fields = compact || seatLookup ? 'worker_id, name, status'
        : 'worker_id, name, status, error_message, exit_code, prompt_preview, session_id, started_at, ended_at';
      item.workers = ctx.db.prepare(`SELECT ${fields} FROM workers WHERE scope=? ORDER BY started_at DESC,rowid DESC`).all(item.scope);
      if (ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_delivery'").get()) {
        const seats = ctx.db.prepare('SELECT worker_id, seat FROM board_delivery WHERE scope=? AND worker_id IS NOT NULL').all(item.scope);
        const byWorker = new Map(seats.map(row => [row.worker_id, row.seat]));
        for (const worker of item.workers) worker.name = byWorker.get(worker.worker_id) ?? worker.name;
      }
      if (seatLookup) return {workers:item.workers};
      const notices = readStatusNotices(ctx, item.scope);
      if (notices.length) item.status_notices = notices;
      item.active_workers = item.workers.filter(w => ['running', 'queued'].includes(w.status));
      item.return_receipts = readReturnReceipts(ctx, { scope: item.scope }, item).receipts;
      item.controller = ctx.db.prepare('SELECT controller_id, engine, claimed_at FROM controllers WHERE scope=?').get(item.scope) ?? null;
      const selected = item.workers.find(worker => worker.worker_id === item.controller?.controller_id);
      if (selected) item.controller.seat = selected.name;
      let brief = '';
      if (!compact && item.brief_file && ctx.config.autoLearn.maxInject > 0) {
        try {
          brief = fileText(securePath(workspaceRoots(ctx.config), item.files[item.brief_file]), 8192, 'head');
        } catch { /* An unreadable brief must not prevent takeover. */ }
      }
      item.lifecycle = getTaskLifecycle(ctx, item.scope);
      if (ctx.localLeases?.has(item.scope)) {
        const lease = ctx.localLeases.get(item.scope);
        const live = ctx.db.prepare('SELECT controller_id,claimed_at,host_kind FROM controller_return_hosts WHERE scope=?').get(item.scope);
        item.chat_route_status = live?.controller_id === lease.controllerId && live.claimed_at === lease.claimedAt
          ? (live.host_kind === 'pending_codex_shell' ? 'requires_chat_shell' : 'bound') : 'superseded';
      }
      const leads = controllerClaims(ctx, item).flatMap(({ id, engine, name }) => [id, engine, name]);
      item.continuity = taskContinuity(item, leads);
      item.snapshot = taskSnapshot(ctx,item,{compact});
      if (compact) return focusPage(item);
      item.learning_state = getLearningStatus(ctx, item.scope);
      const layout = workspaceLayout(ctx, item);
      if (layout) item.workspace_layout = layout;
      item.controller_brief = controllerBrief(ctx.config);
      const { sources, rules, catalog, catalog_size } = resolveControllerContext(ctx.config, {
        includeConfigured,
        projectName: item.project,
        projectId: item.project_id,
        projectDir: item.project_dir,
      });
      item.skills_loaded = sources;
      item.skill_catalog = catalog ?? [];
      item.skill_count = catalog_size ?? item.skill_catalog.length;
      item.controller_rules = rules;
      const { statement, goal, criteria } = item.snapshot;
      const active = statement && !statement.stale ? [statement.goal,statement.remaining] : [];
      const topic = [goal?.text,criteria?.text,...active,item.task,brief].filter(Boolean).join('\n');
      item.learnings = selectInjectedLearnings(ctx, {
        scope: item.scope, role: 'all', text:topic, limit: 12,
      });
    }
    if (keyword || item.scope || item.project || item.matches?.length) return item;
  }
  validateScope(scope);
  const project = resolveProject(ctx.config, scope);
  ensureRuntimeLayout(ctx.config, project.id);

  const controller = ctx.db.prepare(
    'SELECT scope, controller_id, engine, note, claimed_at FROM controllers WHERE scope = ?'
  ).get(scope) ?? null;

  if (view==='focus') {
    const active=ctx.db.prepare("SELECT count(*) AS n FROM workers WHERE scope=? AND status IN ('running','queued')").get(scope).n;
    return {scope,view,controller,active_workers:active,project:project.id,
      more:'Configured project. handoff(scope, view=full) opens the legacy brief, parked notes and worker list.'};
  }
  const parked = ctx.db.prepare(
    'SELECT id, controller_id, reason, created_at FROM park_notes WHERE scope = ? ORDER BY created_at DESC LIMIT 8'
  ).all(scope);

  const activeWorkers = ctx.db.prepare(
    `SELECT worker_id, name, engine, status, gpu_lock, cwd, session_id, log_path, started_at
     FROM workers WHERE scope = ? AND status IN ('running', 'queued') ORDER BY started_at ASC`
  ).all(scope);

  const recentWorkers = ctx.db.prepare(
    `SELECT worker_id, name, engine, status, exit_code, session_id, log_path, started_at, ended_at
     FROM workers WHERE scope = ? ORDER BY started_at DESC LIMIT 5`
  ).all(scope);

  const headRow = ctx.db.prepare(
    'SELECT COALESCE(MAX(seq), 0) AS head_seq FROM board_messages WHERE scope = ?'
  ).get(scope);

  return {
    scope,
    controller,
    active_workers: activeWorkers,
    recent_workers: recentWorkers,
    parked,
    board_head_seq: headRow?.head_seq ?? 0,
    controller_brief: controllerBrief(ctx.config),
    project_rules: projectRuleStatus(project),
    status: activeWorkers.length > 0 ? 'workers_active' : controller ? 'claimed' : 'unclaimed',
  };
}

export function claimController(ctx, { scope, engine, controller_id, member_worker_id, note = '', model, reasoning_effort, assignment, view }) {
  validateScope(scope);
  if (member_worker_id !== undefined) {
    const item = readHandoff(ctx,{scope,view},{seatLookup:true});
    const worker = item.workers?.find(job => job.worker_id === member_worker_id);
    if (!worker || item.workers.find(job => job.name === worker.name)?.worker_id !== member_worker_id)
      throw new Error('Select the current worker for this task and seat.');
    engine = ctx.db.prepare('SELECT engine FROM workers WHERE scope=? AND worker_id=?').get(scope,member_worker_id).engine;
    controller_id = worker.worker_id;
  }
  if (typeof engine !== 'string' || !engine.trim()) {
    throw new Error('claim_controller requires a non-empty "engine" name.');
  }
  const project = diskScope(scope)
    ? bindBoardTask(ctx.config, findWorkspaceItem(ctx.config, scope))
    : resolveProject(ctx.config, scope);
  ensureRuntimeLayout(ctx.config, project.id);

  const previousController = ctx.db.prepare(
    'SELECT scope, controller_id, engine, note, claimed_at FROM controllers WHERE scope = ?'
  ).get(scope) ?? null;

  const claimedAt = new Date().toISOString();
  const nextId = (typeof controller_id === 'string' && controller_id.trim()) ? controller_id.trim() : `${engine.trim()}-${randomUUID().slice(0, 8)}`;
  const cleanNote = typeof note === 'string' ? note.trim() : '';
  const en = ctx.config.lang === 'en';
  const announcement = en
    ? `Controller claimed by ${engine.trim()} (${nextId})${cleanNote ? `: ${cleanNote}` : '.'}`
    : `${engine.trim()}（${nextId}）已接任主控${cleanNote ? `：${cleanNote}` : '。'}`;

  let chatBinding;
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    ctx.db.prepare(
      `INSERT INTO controllers (scope, controller_id, engine, note, claimed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(scope) DO UPDATE SET
         controller_id = excluded.controller_id,
         engine = excluded.engine,
         note = excluded.note,
         claimed_at = excluded.claimed_at`
    ).run(scope, nextId, engine.trim(), cleanNote, claimedAt);
    ctx.db.prepare('DELETE FROM controller_return_hosts WHERE scope=?').run(scope);
    if (!member_worker_id && diskScope(scope)) bindControllerReturnHost(ctx, scope, nextId, claimedAt);
    if (!member_worker_id && diskScope(scope) && !ctx.returnHost && ctx.allowShellBinding) {
      chatBinding = requestChatBinding(ctx, scope, nextId, claimedAt);
    }
    if (diskScope(scope)) {
      // Older runners filter on the stored destination. Invalidate their old route on takeover.
      const route = member_worker_id ? null : ctx.returnHost;
      ctx.db.prepare(`UPDATE worker_return_bindings SET host_kind=?, host_target=?
        WHERE host_kind IS NOT NULL AND worker_id IN (SELECT worker_id FROM workers WHERE scope=?)`)
        .run(route?.kind ?? 'awaiting_controller', route?.target ?? null, scope);
    }
    ctx.db.exec('COMMIT');
  } catch (error) {
    ctx.db.exec('ROLLBACK');
    throw error;
  }
  const field=(v,limit)=>typeof v==='string'&&v.trim()?v.trim().slice(0,limit):null;
  if (!member_worker_id) ctx.db.prepare('INSERT OR REPLACE INTO member_runtime(scope,actor_id,model,effort,assignment) VALUES(?,?,?,?,?)')
    .run(scope,nextId,field(model,96),field(reasoning_effort,48),field(assignment,220));

  ctx.db.prepare(
    `INSERT INTO board_messages (scope, sender, sender_role, kind, text, created_at)
     VALUES (?, ?, 'system', 'controller_claim', ?, ?)`
  ).run(scope, nextId, announcement, claimedAt);
  if (diskScope(scope)) ensureTaskActiveOnClaim(ctx, scope);

  if (diskScope(scope) && (ctx.returnHost || chatBinding) && !member_worker_id) {
    ctx.returnObservers ??= new Map();
    clearInterval(ctx.returnObservers.get(scope));
    let sending = false;
    const flush = async () => {
      if (sending) return;
      sending = true;
      try {
        const registered = ctx.db.prepare('SELECT controller_id, claimed_at FROM controllers WHERE scope=?').get(scope);
        if (registered?.controller_id !== nextId || registered.claimed_at !== claimedAt) {
          clearInterval(ctx.returnObservers.get(scope));
          ctx.returnObservers.delete(scope);
          return;
        }
        await sendBoardReturns(ctx, {scope});
      } catch (error) {
        console.error('[goalos-mcp] Controller return check failed:', error.message);
      } finally {
        sending = false;
      }
    };
    const timer = setInterval(flush, 2000);
    timer.unref();
    ctx.returnObservers.set(scope, timer);
    void flush();
  }
  const snapshot = readHandoff(ctx, { scope, view }, { includeConfigured: true });
  const count = snapshot.view === 'focus' ? snapshot.active_workers : snapshot.active_workers.length;
  const warning = count > 0
    ? en
      ? `Active workers already running/queued (${count}). Check their status before dispatching duplicate work.`
      : `已有 ${count} 个工位正在运行或排队。请先核对工位状态，避免重复派单。`
    : null;

  return {
    claimed: !chatBinding,
    controller_registered: true,
    chat_binding: chatBinding ?? {status: ctx.returnHost && !member_worker_id ? 'bound' : 'board_only'},
    ...snapshot,
    previous_controller: previousController,
    warning,
  };
}

export function parkHandoff(ctx, { scope, reason, controller_id = 'controller' }) {
  validateScope(scope);
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new Error('park requires a non-empty "reason".');
  }
  const cleanReason = reason.replace(/\s+/g, ' ').trim();
  if (cleanReason.length > 500) {
    throw new Error('park "reason" must be at most 500 characters.');
  }
  if (diskScope(scope)) {
    const label = ctx.config.lang === 'en' ? 'Handoff' : '交班';
    const receipt = postMessage(ctx, { scope, sender: controller_id, kind: 'handoff', text: label + ' · ' + cleanReason });
    triggerAutoLearning(ctx, { scope, trigger_source: 'park', context_note: cleanReason });
    return { status: 'parked', ...receipt };
  }
  const project = resolveProject(ctx.config, scope);
  ensureRuntimeLayout(ctx.config, project.id);

  const payload = {
    scope,
    controller_id: String(controller_id || 'controller'),
    reason: cleanReason,
  };
  const id = createHash('sha256').update(`${scope}\n${cleanReason}`).digest('hex');
  const createdAt = new Date().toISOString();
  const noteFile = path.join(ctx.config.runtimeRoot, 'projects', project.id, 'notes', `${id}.json`);

  if (!existsSync(noteFile)) {
    const tmpFile = `${noteFile}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpFile, JSON.stringify({ id, ...payload, created_at: createdAt }, null, 2) + '\n', 'utf8');
      renameSync(tmpFile, noteFile);
    } finally {
      if (existsSync(tmpFile)) {
        try { unlinkSync(tmpFile); } catch {}
      }
    }
  }

  ctx.db.prepare(
    'INSERT OR IGNORE INTO park_notes (id, scope, controller_id, reason, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, scope, payload.controller_id, cleanReason, createdAt);

  triggerAutoLearning(ctx, { scope, trigger_source: 'park', context_note: cleanReason });

  return {
    status: 'parked',
    id,
    scope,
    reason: cleanReason,
    note_file: noteFile,
  };
}
