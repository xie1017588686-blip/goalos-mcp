import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { loadConfig, workspaceRoots } from './config.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createContext } from './db.mjs';
import { diskScope, resolveScopeTarget } from './workspace.mjs';
import { entryStat, fileIdentity, inspectTree, moveTree, overlap, pathKey, precisePath, requireDirectory, samePath } from './temp-recovery-fs.mjs';

const closed = new Set(['done', 'archived']);
const occupied = "'registered','held','moving','moved','restoring','attention'";
const idPattern = /^temp-[a-f0-9]{32}$/;
const retryDelay = 5 * 60_000;
const abandonedAfter = 120_000;

function policyFor(config) {
  const file = path.join(path.dirname(config.configPath), 'temp-recovery.json');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 4096) throw new Error('invalid_temp_recovery_config');
  const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!['off', 'dry-run', 'move'].includes(raw?.mode)) throw new Error('invalid_temp_recovery_mode');
  const sourceRoot = precisePath(raw.sourceRoot);
  const trashRoot = precisePath(raw.trashRoot);
  const protectedRoots = [...workspaceRoots(config), config.runtimeRoot];
  if (overlap(sourceRoot, trashRoot) || protectedRoots.some(root => overlap(root, sourceRoot) || overlap(root, trashRoot))) {
    throw new Error('temp_recovery_roots_overlap_protected_data');
  }
  return { mode: raw.mode, sourceRoot, trashRoot };
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireScope(ctx, scope) {
  if (!diskScope(scope)) throw new Error('temp_recovery_requires_a_disk_task');
  return resolveScopeTarget(ctx.config, scope, { requireAuthorized: true });
}

function requireController(ctx, scope) {
  requireScope(ctx, scope);
  const local = ctx.localLeases?.get(scope);
  const row = ctx.db.prepare(
    'SELECT c.controller_id, c.claimed_at, h.host_kind, h.host_target FROM controllers c '
    + 'LEFT JOIN controller_return_hosts h USING(scope,controller_id,claimed_at) WHERE c.scope=?',
  ).get(scope);
  const direct = ctx.returnHost;
  if (row && ((local && row.controller_id === local.controllerId && row.claimed_at === local.claimedAt)
      || (direct?.target && row.host_kind === direct.kind && row.host_target === direct.target))) return;
  throw new Error('temp_recovery_requires_current_controller');
}

function sourcePath(policy, supplied) {
  const normalized = precisePath(supplied);
  if (!samePath(path.dirname(normalized), policy.sourceRoot)) throw new Error('temp_recovery_requires_exact_task_directory');
  return normalized;
}

function existingRef(source, ref) {
  return typeof ref === 'string' && path.isAbsolute(ref) && overlap(source, ref);
}

function busyReason(ctx, row) {
  const { scope, source } = row;
  const task = ctx.db.prepare('SELECT state FROM task_meta WHERE scope=?').get(scope);
  if (!closed.has(task?.state)) return 'task_not_finished';
  let target;
  try { target = requireScope(ctx, scope); } catch { return 'task_authorization_unavailable'; }
  const hubDependencies = ctx.db.prepare(
    "SELECT depends_on FROM task_meta WHERE scope<>? AND state NOT IN ('done','archived')",
  ).all(scope);
  const taskName = target.taskName.toLowerCase();
  for (const { depends_on } of hubDependencies) {
    let deps;
    try { deps = JSON.parse(depends_on); } catch { return 'task_references_unverified'; }
    if (!Array.isArray(deps) || deps.some(dep => typeof dep !== 'string')) return 'task_references_unverified';
    if (deps.some(dep => dep === scope || dep.toLowerCase() === taskName)) return 'active_task_dependency';
  }
  const activeWorkers = ctx.db.prepare("SELECT scope,cwd,log_path FROM workers WHERE status IN ('queued','running')").all();
  if (activeWorkers.some(worker => worker.scope === scope || existingRef(source, worker.cwd) || existingRef(source, worker.log_path))) {
    return 'active_worker_reference';
  }
  if (ctx.db.prepare("SELECT 1 FROM learning_runs WHERE scope=? AND status IN ('queued','running')").get(scope)) {
    return 'active_learning_reference';
  }
  const references = ctx.db.prepare("SELECT path AS ref FROM artifacts UNION SELECT evidence_path FROM learnings WHERE evidence_path != ''").all();
  if (references.some(({ ref }) => existingRef(source, ref))) return 'registered_artifact_or_evidence';
  const roots = Object.values(ctx.config.projects).flatMap(project => [
    project.root, project.docs, project.playbook, project.workerRules, ...project.allowedCwds,
  ]);
  if (roots.some(ref => existingRef(source, ref))) return 'configured_project_reference';
  return null;
}

function policyStillMatches(config, expected, requireMove) {
  const current = policyFor(config);
  if (!current || (requireMove && current.mode !== 'move')
      || !samePath(current.sourceRoot, expected.sourceRoot) || !samePath(current.trashRoot, expected.trashRoot)) {
    throw new Error('temp_recovery_policy_changed');
  }
  return current;
}

function observed(row) {
  const { fingerprint, identity, git_info, source_key, ...visible } = row;
  return visible;
}

export function registerTempRecovery(ctx, { scope, directory, disposable, keep_until, retain_reason } = {}) {
  const policy = policyFor(ctx.config);
  if (!policy || policy.mode === 'off') throw new Error('temp_recovery_disabled');
  requireController(ctx, scope);
  const source = sourcePath(policy, directory);
  const hold = typeof retain_reason === 'string' ? retain_reason.trim().slice(0, 200) : '';
  if (!hold && disposable !== true) throw new Error('confirm_disposable_without_unique_results');
  if (keep_until !== undefined && (typeof keep_until !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(keep_until))) {
    throw new Error('invalid_keep_until');
  }
  const keep = keep_until === undefined ? 0 : Date.parse(keep_until);
  if (!Number.isFinite(keep)) throw new Error('invalid_keep_until');
  const checked = hold ? { identity: fileIdentity(requireDirectory(source)) } : inspectTree(source, policy);
  const now = Date.now();

  return transaction(ctx.db, () => {
    requireController(ctx, scope);
    if (policyStillMatches(ctx.config, policy, false).mode === 'off') throw new Error('temp_recovery_disabled');
    const others = ctx.db.prepare('SELECT * FROM temp_recovery WHERE state IN (' + occupied + ')').all();
    const prior = others.find(row => overlap(source, row.source));
    if (prior && (!samePath(prior.source, source) || prior.scope !== scope || !['registered', 'held'].includes(prior.state))) {
      throw new Error('temp_recovery_overlapping_registration');
    }
    if (checked.identity !== fileIdentity(entryStat(source))) throw new Error('source_identity_changed');
    const state = hold ? 'held' : 'registered';
    const gitInfo = checked.git && JSON.stringify(checked.git);
    if (prior && prior.fingerprint === (checked.fingerprint ?? null) && prior.hold_reason === hold && prior.keep_until === keep) {
      return observed(prior);
    }
    const id = prior?.id ?? 'temp-' + randomUUID().replaceAll('-', '');
    ctx.db.prepare('INSERT INTO temp_recovery (id,scope,source,source_key,state,identity,fingerprint,git_info,keep_until,hold_reason,updated_at)'
      + ' VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,identity=excluded.identity,'
      + ' fingerprint=excluded.fingerprint,git_info=excluded.git_info,keep_until=excluded.keep_until,hold_reason=excluded.hold_reason,'
      + ' last_error=NULL,next_check=0,updated_at=excluded.updated_at')
      .run(id, scope, source, pathKey(source), state, checked.identity, checked.fingerprint ?? null,
        gitInfo ?? null, keep, hold, now);
    return observed(ctx.db.prepare('SELECT * FROM temp_recovery WHERE id=?').get(id));
  });
}

function inspection(ctx, policy, row, now) {
  sourcePath(policy, row.source);
  if (row.hold_reason) return { reason: 'held_by_controller' };
  if (row.keep_until > now) return { reason: 'keep_until_not_reached' };
  const busy = busyReason(ctx, row);
  if (busy) return { reason: busy };
  const snapshot = inspectTree(row.source, policy);
  if (row.identity !== snapshot.identity || row.fingerprint !== snapshot.fingerprint
      || row.git_info !== (snapshot.git ? JSON.stringify(snapshot.git) : null)) return { reason: 'source_changed_since_registration' };
  if (entryStat(row.source)?.dev !== requireDirectory(policy.trashRoot).dev) return { reason: 'cross_volume_move' };
  return { snapshot };
}

function reasonOf(err) {
  if (err.message === 'windows_attributes_unverified' && /^[a-z_0-9]+$/i.test(String(err.cause ?? ''))) {
    return err.message + '_' + String(err.cause).toLowerCase();
  }
  return /^[a-z][a-z0-9_]{0,100}$/.test(err.message ?? '') ? err.message : 'operation_failed' + (err.code ? '_' + err.code : '');
}

export function previewTempRecovery(ctx, { scope, evaluate = true } = {}) {
  if (scope !== undefined) requireScope(ctx, scope);
  const policy = policyFor(ctx.config);
  if (!policy) return { mode: 'off', entries: [] };
  const rows = scope
    ? ctx.db.prepare('SELECT * FROM temp_recovery WHERE scope=? ORDER BY updated_at DESC LIMIT 50').all(scope)
    : ctx.db.prepare('SELECT * FROM temp_recovery ORDER BY updated_at DESC LIMIT 50').all();
  let inspections = 0;
  const entries = rows.map(row => {
    const output = observed(row);
    if (policy.mode === 'off' || !evaluate || !['registered', 'held'].includes(row.state) || inspections >= 8) return output;
    inspections++;
    try {
      const { reason } = inspection(ctx, policy, row, Date.now());
      return { ...output, preview: reason ?? 'ready_to_move' };
    } catch (error) { return { ...output, preview: reasonOf(error) }; }
  });
  return { mode: policy.mode, entries };
}

export function previewTempRecoveryOnDisk(configPath, scope) {
  const config = loadConfig(configPath);
  const policy = policyFor(config);
  if (!policy) return { mode: 'off', entries: [] };
  const file = path.join(config.runtimeRoot, 'state', 'workbench.sqlite');
  if (!entryStat(file)?.isFile()) return { mode: policy.mode, entries: [] };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='temp_recovery'").get()) {
      return { mode: policy.mode, entries: [] };
    }
    return previewTempRecovery({ config, db }, { scope });
  } finally { db.close(); }
}

function localDay() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function destinationFor(policy, row) {
  if (!idPattern.test(row.id) || !diskScope(row.scope)) throw new Error('invalid_registration_id');
  return path.join(policy.trashRoot, localDay(), row.scope.replace('/', '--') + '--' + row.id, path.basename(row.source));
}

function checkDestination(policy, row) {
  if (!idPattern.test(row.id) || !diskScope(row.scope)) throw new Error('invalid_registration_id');
  const dest = precisePath(row.destination);
  const batch = path.dirname(dest);
  const day = path.dirname(batch);
  if (!samePath(path.dirname(day), policy.trashRoot) || !/^\d{4}-\d{2}-\d{2}$/.test(path.basename(day))
      || path.basename(batch) !== row.scope.replace('/', '--') + '--' + row.id
      || path.basename(dest) !== path.basename(row.source)) throw new Error('invalid_recovery_destination');
  return dest;
}

function updateRow(db, id, state, reason) {
  db.prepare('UPDATE temp_recovery SET state=?,last_error=?,updated_at=? WHERE id=?').run(state, reason, Date.now(), id);
}

function finishInterrupted(ctx, policy, row) {
  try {
    const source = sourcePath(policy, row.source);
    const destination = checkDestination(policy, row);
    const [from, to] = row.state === 'moving' ? [source, destination] : [destination, source];
    if (entryStat(from) || !entryStat(to)) throw new Error('interrupted_move_requires_review');
    const verified = inspectTree(to, policy);
    if (verified.identity !== row.identity || row.git_info !== (verified.git ? JSON.stringify(verified.git) : null)) {
      throw new Error('interrupted_move_identity_unverified');
    }
    updateRow(ctx.db, row.id, row.state === 'moving' ? 'moved' : 'restored', null);
  } catch (error) { updateRow(ctx.db, row.id, 'attention', reasonOf(error)); }
}

function createDestination(policy, row) {
  const dest = checkDestination(policy, row);
  const container = path.dirname(dest);
  const day = path.dirname(container);
  requireDirectory(policy.trashRoot);
  try { mkdirSync(day, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  requireDirectory(day);
  mkdirSync(container, { mode: 0o700 });
  return fileIdentity(requireDirectory(container));
}

export function runTempRecovery(ctx, owns = () => true) {
  const policy = policyFor(ctx.config);
  if (!policy || policy.mode !== 'move' || !owns()) return { mode: policy?.mode ?? 'off', action: 'no_move' };
  const now = Date.now();
  const inflight = ctx.db.prepare("SELECT * FROM temp_recovery WHERE state IN ('moving','restoring') AND updated_at<=? ORDER BY updated_at LIMIT 1")
    .get(now - abandonedAfter);
  if (inflight) {
    transaction(ctx.db, () => {
      if (owns() && ctx.db.prepare('SELECT state FROM temp_recovery WHERE id=?').get(inflight.id)?.state === inflight.state) {
        finishInterrupted(ctx, policy, inflight);
      }
    });
    return { id: inflight.id, action: 'reconciled' };
  }
  const row = ctx.db.prepare("SELECT * FROM temp_recovery WHERE state='registered' AND next_check<=? AND keep_until<=? ORDER BY updated_at,id LIMIT 1")
    .get(now, now);
  if (!row) return { mode: policy.mode, action: 'no_registered_directory' };
  let plan;
  try { plan = inspection(ctx, policy, row, now); } catch (error) { plan = { reason: reasonOf(error) }; }
  if (plan.reason) {
    ctx.db.prepare("UPDATE temp_recovery SET last_error=?,next_check=? WHERE id=? AND state='registered' AND updated_at=?")
      .run(plan.reason, now + retryDelay, row.id, row.updated_at);
    return { id: row.id, action: 'skipped', reason: plan.reason };
  }

  const destination = destinationFor(policy, row);
  const reserved = transaction(ctx.db, () => {
    policyStillMatches(ctx.config, policy, true);
    if (!owns() || busyReason(ctx, row)) return false;
    return ctx.db.prepare("UPDATE temp_recovery SET state='moving',destination=?,updated_at=? WHERE id=? AND state='registered' AND updated_at=?")
      .run(destination, Date.now(), row.id, row.updated_at).changes === 1;
  });
  if (!reserved) return { id: row.id, action: 'skipped', reason: 'reservation_changed' };
  const moving = { ...row, state: 'moving', destination };
  try {
    const parentIdentity = createDestination(policy, moving);
    const checked = inspection(ctx, policy, moving, Date.now());
    if (!checked.snapshot) throw new Error(checked.reason);
    transaction(ctx.db, () => {
      policyStillMatches(ctx.config, policy, true);
      if (!owns() || busyReason(ctx, moving)) throw new Error('task_changed_before_move');
      moveTree(row.source, destination, checked.snapshot, parentIdentity);
      if (fileIdentity(entryStat(destination)) !== row.identity || entryStat(row.source)) throw new Error('move_identity_unverified');
      updateRow(ctx.db, row.id, 'moved', null);
    });
    return { id: row.id, action: 'moved' };
  } catch (error) {
    updateRow(ctx.db, row.id, 'attention', reasonOf(error));
    return { id: row.id, action: 'attention', reason: reasonOf(error) };
  }
}

export function restoreTempRecovery(ctx, id) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('invalid_registration_id');
  const policy = policyFor(ctx.config);
  if (!policy) throw new Error('temp_recovery_configuration_missing');
  const row = ctx.db.prepare('SELECT * FROM temp_recovery WHERE id=?').get(id);
  if (row?.state !== 'moved') throw new Error('registration_not_moved');
  const source = sourcePath(policy, row.source);
  const destination = checkDestination(policy, row);
  const snapshot = inspectTree(destination, policy);
  const parentIdentity = fileIdentity(requireDirectory(policy.sourceRoot));
  if (entryStat(source) || snapshot.identity !== row.identity
      || row.git_info !== (snapshot.git ? JSON.stringify(snapshot.git) : null)) throw new Error('restore_path_or_identity_changed');
  const reserved = ctx.db.prepare("UPDATE temp_recovery SET state='restoring',updated_at=? WHERE id=? AND state='moved'")
    .run(Date.now(), id).changes === 1;
  if (!reserved) throw new Error('restore_reservation_changed');
  try {
    transaction(ctx.db, () => {
      policyStillMatches(ctx.config, policy, false);
      moveTree(destination, source, snapshot, parentIdentity);
      if (fileIdentity(entryStat(source)) !== row.identity || entryStat(destination)) throw new Error('restore_identity_unverified');
      updateRow(ctx.db, id, 'restored', null);
    });
  } catch (error) {
    updateRow(ctx.db, id, 'attention', reasonOf(error));
    throw error;
  }
  return observed(ctx.db.prepare('SELECT * FROM temp_recovery WHERE id=?').get(id));
}

export function startTempRecovery(ctx, token, report, interval = 60_000) {
  let worker;
  const cycle = () => {
    if (worker || !ctx.db.isOpen) return;
    try {
      if (policyFor(ctx.config)?.mode !== 'move') return;
      const now = Date.now();
      if (!ctx.db.prepare("SELECT 1 FROM temp_recovery WHERE (state IN ('moving','restoring') AND updated_at<=?) OR "
          + "(state='registered' AND next_check<=? AND keep_until<=?) LIMIT 1").get(now - abandonedAfter, now, now)) return;
      worker = new Worker(new URL(import.meta.url), {
        workerData: { tempRecovery: true, configPath: ctx.config.configPath, token },
      });
      worker.on('error', error => report({ service: 'temp_recovery', action: 'error', reason: reasonOf(error) }));
      worker.once('exit', () => { worker = undefined; });
      worker.unref();
    } catch (error) { report({ service: 'temp_recovery', action: 'error', reason: reasonOf(error) }); }
  };
  const timer = setInterval(cycle, interval);
  timer.unref();
  cycle();
  return () => clearInterval(timer);
}

if (!isMainThread && workerData?.tempRecovery) {
  const ctx = createContext(workerData.configPath);
  try {
    const owns = () => !!ctx.db.prepare('SELECT 1 FROM watch_service WHERE token=?').get(workerData.token);
    const result = runTempRecovery(ctx, owns);
    if (result.id) console.log(JSON.stringify({ service: 'temp_recovery', ...result }));
  } finally { ctx.close(); }
}