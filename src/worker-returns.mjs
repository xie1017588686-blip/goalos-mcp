import { afterCommit } from './recovery.mjs';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { buildReviewInstruction } from './auto-learn.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const runFile = promisify(execFile);
const learningNoticeRetryMs = 30_000;
const threadId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function codexQueueHost(env = process.env, invoke = runFile) {
  const target = env.CODEX_THREAD_ID;
  if (env.GOALOS_CODEX_QUEUE !== '1' || !threadId.test(target ?? '')) return null;
  const command = env.GOALOS_CODEX_QUEUE_COMMAND || (process.platform === 'win32' ? 'codex.exe' : 'codex');
  return {
    kind: 'codex_queue',
    target,
    canSendTo: destination => threadId.test(destination),
    send({ submission_id, scope, worker_id }, destination = target) {
      const message = [
        'GoalOS automated submission notice',
        `A worker submitted to the original task board. Scope: ${scope}. Worker: ${worker_id}. Receipt: ${submission_id}.`,
        'Open GoalOS return_receipts and the original board to inspect the submission.',
      ].join('\n');
      return enqueue(message, destination);
    },
    sendLearning({ candidate_id, scope, pattern, suggested_scope }) {
      const message = [
        'GoalOS learning review ready',
        `Task scope: ${scope}. Candidate: ${candidate_id}.`,
        `Summary: ${pattern.replace(/\s+/g, ' ').trim()}. Suggested scope: ${suggested_scope}.`,
        'Use GoalOS handoff with the exact task scope to read the draft.',
        buildReviewInstruction('en', 1),
      ].join('\n');
      return enqueue(message, target);
    },
  };

  async function enqueue(message, destination) {
    if (!threadId.test(destination)) throw new Error('Invalid registered controller destination.');
    try {
      const output = await invoke(command, ['queue', '--thread', destination, '--message', message, '--resume'], {
        windowsHide: true, timeout: 15_000,
      });
      // The CLI can succeed while warning that the target session did not resume.
      const warning = String(output?.stderr ?? '');
      return /(?:warn|fail|unable|could not).*resum|resum.*(?:warn|fail|unable|could not)/is.test(warning)
        ? 'queued_resume_unconfirmed' : 'queued';
    } catch (error) {
      return error.code === 'ENOENT' ? 'retryable' : 'unknown';
    }
  }
}

// A controller MCP can start outside the chat shell. Pair only the lease it just claimed.
export function requestChatBinding(ctx, scope, controllerId, claimedAt) {
  const ticket = randomBytes(32).toString('hex');
  ctx.db.prepare('INSERT INTO controller_return_hosts VALUES (?,?,?,?,?)')
    .run(scope, controllerId, claimedAt, 'pending_codex_shell', hash(ticket));
  ctx.localLeases ??= new Map();
  ctx.localLeases.set(scope, {controllerId, claimedAt});
  return {
    status: 'requires_chat_shell',
    instruction: 'Finish this claim in your current chat shell using the following argument vector. Use the inherited chat identity. Do not supply a thread ID. Then continue with the original task.',
    argv: [process.execPath, '--experimental-sqlite', fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url)),
      '--config', ctx.config.configPath, 'attach-chat', ticket],
  };
}

export function attachChat(ctx, ticket, env = process.env) {
  if (!/^[a-f0-9]{64}$/.test(ticket ?? '') || !threadId.test(env.CODEX_THREAD_ID ?? '') ||
      env.GOALOS_WORKER_RETURN_PROOF || env.GOALOS_WORKER_ID) throw new Error('Use the current controller chat shell.');
  const row = ctx.db.prepare(`UPDATE controller_return_hosts SET host_kind='codex_queue', host_target=?
    WHERE host_kind='pending_codex_shell' AND host_target=? AND EXISTS (SELECT 1 FROM controllers c
      WHERE c.scope=controller_return_hosts.scope AND c.controller_id=controller_return_hosts.controller_id
        AND c.claimed_at=controller_return_hosts.claimed_at) RETURNING scope, controller_id`)
    .get(env.CODEX_THREAD_ID, hash(ticket));
  if (!row) throw new Error('Pairing expired, already used, or superseded by another controller.');
  return { ...row, status: 'bound' };
}

export function chatForScope(ctx, scope) {
  if (ctx.returnHost) return ctx.returnHost;
  const lease = ctx.localLeases?.get(scope);
  if (!lease) return null;
  const row = ctx.db.prepare(`SELECT h.host_target FROM controllers c JOIN controller_return_hosts h
    USING(scope,controller_id,claimed_at) WHERE scope=? AND controller_id=? AND claimed_at=? AND host_kind='codex_queue'`)
    .get(scope, lease.controllerId, lease.claimedAt);
  return row ? codexQueueHost({...process.env, GOALOS_CODEX_QUEUE:'1', CODEX_THREAD_ID:row.host_target}) : null;
}

// Authorized board watchers have no chat of their own. Use only the registered task route.
function registeredBoardHost(ctx, scope) {
  return ctx.db.prepare(`SELECT controller_id, claimed_at, host_target FROM controllers JOIN controller_return_hosts
    USING(scope,controller_id,claimed_at) WHERE scope=? AND host_kind='codex_queue'`).get(scope);
}

export function boardControllerTransport(ctx, scope) {
  const route = registeredBoardHost(ctx, scope);
  return route ? makeBoardHost(route.host_target) : null;
}

function makeBoardHost(destination, invoke) {
  return codexQueueHost({...process.env, GOALOS_CODEX_QUEUE:'1', CODEX_THREAD_ID:destination}, invoke);
}

const hostDelivery = {
  queued: { state: 'queued', detail: 'host_queue_acknowledged' },
  queued_resume_unconfirmed: { state: 'queued', detail: 'host_queue_acknowledged_resume_unconfirmed' },
  retryable: { state: 'retryable', detail: 'host_command_not_started' },
  unknown: { state: 'unknown', detail: 'host_enqueue_unconfirmed' },
};

export async function deliverLearningNotices(ctx, scopes, { invoke, ownsLease = () => true } = {}) {
  const ready = "(state='pending' OR (state='retryable' AND (attempted_at IS NULL OR attempted_at <= ?)))";
  const pending = ctx.db.prepare(`SELECT c.candidate_id, c.scope, c.pattern, c.suggested_scope
    FROM learning_notice_delivery d JOIN learning_candidates c USING(candidate_id)
    WHERE c.scope=? AND c.status='pending_review' AND ${ready}
    ORDER BY c.created_at, c.candidate_id LIMIT 10`);
  const reserve = ctx.db.prepare(`UPDATE learning_notice_delivery
    SET state='unknown',detail='host_enqueue_unconfirmed',controller_id=?,claimed_at=?,host_target=?,attempted_at=?
    WHERE candidate_id=? AND ${ready}
    AND EXISTS (SELECT 1 FROM learning_candidates WHERE candidate_id=? AND scope=? AND status='pending_review')
    AND EXISTS (SELECT 1 FROM controllers JOIN controller_return_hosts USING(scope,controller_id,claimed_at)
      WHERE scope=? AND controller_id=? AND claimed_at=? AND host_kind='codex_queue' AND host_target=?)`);
  const finish = ctx.db.prepare('UPDATE learning_notice_delivery SET state=?,detail=? WHERE candidate_id=?');
  const stateSince = new Date(Date.now() - learningNoticeRetryMs).toISOString();
  for (const scope of scopes) {
    if (!ctx.db.isOpen || !ownsLease()) return;
    for (const candidate of pending.all(scope, stateSince)) {
      if (!ctx.db.isOpen || !ownsLease()) return;
      const route = registeredBoardHost(ctx, scope);
      const host = route && makeBoardHost(route.host_target, invoke);
      if (!host) break;
      const { controller_id, claimed_at, host_target } = route;
      const { candidate_id } = candidate;
      if (!reserve.run(controller_id, claimed_at, host_target, new Date().toISOString(), candidate_id, stateSince,
        candidate_id, scope, scope, controller_id, claimed_at, host_target).changes) continue;
      const result = await host.sendLearning(candidate);
      if (!ctx.db.isOpen) return;
      const delivery = hostDelivery[result];
      finish.run(delivery.state, delivery.detail, candidate_id);
    }
  }
}

export function bindWorkerReturn(ctx, { scope, workerId, sourceBoard, notifyOrigin, transport }) {
  const proof = randomBytes(32).toString('hex');
  const controller = ctx.db.prepare(`SELECT c.controller_id, h.host_kind, h.host_target FROM controllers c
    LEFT JOIN controller_return_hosts h USING(scope, controller_id, claimed_at) WHERE c.scope=?`).get(scope);
  const attached = transport ?? chatForScope(ctx, scope);
  const host = notifyOrigin && controller?.host_kind === attached?.kind
    && controller?.host_target === attached?.target ? attached : null;
  if (notifyOrigin && !host) throw new Error('Claim this task from the connected controller chat before dispatching with notifications. No worker started.');
  ctx.db.prepare('INSERT INTO worker_return_bindings VALUES (?, ?, ?, ?, ?, ?)')
    .run(workerId, hash(proof), sourceBoard, controller?.controller_id ?? null, host?.kind ?? null, host?.target ?? null);
  return proof;
}

export function bindControllerReturnHost(ctx, scope, controllerId, claimedAt) {
  const host = ctx.returnHost;
  if (!host) return;
  ctx.db.prepare(`INSERT INTO controller_return_hosts VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(scope) DO UPDATE SET controller_id=excluded.controller_id, claimed_at=excluded.claimed_at,
      host_kind=excluded.host_kind, host_target=excluded.host_target
    WHERE EXISTS (SELECT 1 FROM controllers WHERE scope=excluded.scope
      AND controller_id=excluded.controller_id AND claimed_at=excluded.claimed_at)`)
    .run(scope, controllerId, claimedAt, host.kind, host.target);
}

export function workerReturnIdentity(ctx, proof) {
  if (!/^[0-9a-f]{64}$/.test(proof)) throw new Error('Invalid worker launch proof.');
  const worker = ctx.db.prepare(`SELECT w.worker_id, w.scope, w.name, w.status, b.source_board
    FROM worker_return_bindings b JOIN workers w USING(worker_id) WHERE b.proof_sha256=?`).get(hash(proof));
  if (!worker) throw new Error('Unknown worker launch proof.');
  return worker;
}

export function makeSubmissionId(scope, fields) {
  return 'sub_' + hash(JSON.stringify([scope, fields]));
}

export function reserveSubmission(ctx, { submissionId, workerId, board, createdAt }) {
  return ctx.db.prepare(`INSERT OR IGNORE INTO worker_returns
    (submission_id, worker_id, board_path, created_at, delivery_state) VALUES (?, ?, ?, ?, 'board_write_unknown')`)
    .run(submissionId, workerId, board, createdAt).changes > 0;
}

export function confirmSubmission(ctx, submissionId) {
  ctx.db.prepare(`UPDATE worker_returns SET delivery_state='pending'
    WHERE submission_id=? AND delivery_state='board_write_unknown'`).run(submissionId);
  const row=ctx.db.prepare('SELECT scope FROM worker_returns JOIN workers USING(worker_id) WHERE submission_id=?').get(submissionId);
  if(row&&!ctx.db.isTransaction) afterCommit(ctx,row.scope,{});
}

const SELECT_RETURNS = `SELECT r.*, w.scope, w.name AS worker_name, b.controller_id AS origin_controller_id,
  c.controller_id AS current_controller_id, c.claimed_at AS route_epoch,
  h.host_kind, h.host_target, n.controller_id AS notified_controller_id
  FROM worker_returns r JOIN workers w USING(worker_id)
  JOIN worker_return_bindings b USING(worker_id)
  LEFT JOIN controllers c ON c.scope=w.scope
  LEFT JOIN controller_return_hosts h ON b.host_kind IS NOT NULL AND h.scope=w.scope
    AND h.controller_id=c.controller_id AND h.claimed_at=c.claimed_at
  LEFT JOIN worker_notice_targets n USING(submission_id)`;

function publicReceipt(row, host) {
  const { host_target, ...receipt } = row;
  const attached = host && host.kind === row.host_kind && host.target === host_target;
  if (row.delivery_state === 'pending') {
    receipt.delivery_detail = host_target
      ? (attached ? 'awaiting_host_enqueue' : 'current_controller_host_not_attached')
      : 'no_authorized_host_destination';
  }
  return receipt;
}

export function workerReturnReceipts(ctx, { scope, worker_id, submission_id }) {
  const rows = ctx.db.prepare(`${SELECT_RETURNS}
    WHERE w.scope=? AND (? IS NULL OR w.worker_id=?) AND (? IS NULL OR r.submission_id=?)
    ORDER BY r.created_at DESC, r.rowid DESC LIMIT 100`)
    .all(scope, worker_id ?? null, worker_id ?? null, submission_id ?? null, submission_id ?? null);
  return rows.map(row => publicReceipt(row, chatForScope(ctx, scope)));
}

export function requireCurrentChat(ctx, scope) {
  const binding = ctx.db.prepare(`SELECT h.host_kind, h.host_target FROM controllers c
    LEFT JOIN controller_return_hosts h USING(scope, controller_id, claimed_at) WHERE scope=?`).get(scope);
  const host = chatForScope(ctx, scope);
  if (!binding || ((host || binding.host_kind) && (binding.host_kind !== host?.kind ||
      binding.host_target !== host?.target))) {
    throw new Error('The current controller chat must claim this task before acting.');
  }
}

export function receiveWorkerReturn(ctx, { scope, submission_id }) {
  requireCurrentChat(ctx, scope);
  const controller = ctx.db.prepare('SELECT controller_id FROM controllers WHERE scope=?').get(scope);
  if (!controller) throw new Error('Claim this task before acknowledging a submission.');
  const [receipt] = workerReturnReceipts(ctx, { scope, submission_id });
  if (!receipt || receipt.delivery_state === 'board_write_unknown') throw new Error('No confirmed submission in this scope.');
  ctx.db.prepare(`UPDATE worker_returns SET received_at=?, received_by=?
    WHERE submission_id=? AND received_at IS NULL`).run(new Date().toISOString(), controller.controller_id, submission_id);
  return afterCommit(ctx,scope,workerReturnReceipts(ctx, { scope, submission_id })[0]);
}

export async function deliverWorkerReturns(ctx, { workerId, scope, submissionId, retry = false, transport }, hasOriginal) {
  const host = transport ?? chatForScope(ctx, scope);
  if (!host) return;
  const rows = ctx.db.prepare(`${SELECT_RETURNS}
    WHERE (? IS NULL OR w.worker_id=?) AND (? IS NULL OR w.scope=?) AND (? IS NULL OR r.submission_id=?)
    AND h.host_kind=?
    AND (r.delivery_state='pending' OR (?=1 AND r.delivery_state='retryable')) AND r.received_at IS NULL
    ORDER BY r.rowid`).all(workerId ?? null, workerId ?? null, scope ?? null, scope ?? null,
    submissionId ?? null, submissionId ?? null, host.kind, Number(retry));

  for (const row of rows) {
    if (!hasOriginal(row) || (row.host_target !== host.target && !host.canSendTo?.(row.host_target))) continue;
    // Reserve before crossing into a host that accepts no idempotency key.
    ctx.db.exec('BEGIN IMMEDIATE');
    try {
      const claim = ctx.db.prepare(`UPDATE worker_returns SET delivery_state='unknown',
        delivery_detail='host_enqueue_unconfirmed' WHERE submission_id=? AND delivery_state=? AND received_at IS NULL
        AND EXISTS (SELECT 1 FROM controllers c JOIN controller_return_hosts h USING(scope,controller_id,claimed_at)
          WHERE scope=? AND controller_id=? AND claimed_at=? AND host_kind=? AND host_target=?)`)
        .run(row.submission_id, row.delivery_state, row.scope, row.current_controller_id, row.route_epoch, row.host_kind, row.host_target);
      if (claim.changes) ctx.db.prepare('INSERT OR REPLACE INTO worker_notice_targets VALUES (?,?)')
        .run(row.submission_id, row.current_controller_id);
      ctx.db.exec('COMMIT');
      if (!claim.changes) continue;
    } catch (error) {
      ctx.db.exec('ROLLBACK');
      throw error;
    }
    let result;
    try {
      result = await host.send(publicReceipt(row, host), row.host_target);
    } catch {
      result = 'unknown';
    }
    const delivery = Object.hasOwn(hostDelivery, result) ? hostDelivery[result] : hostDelivery.unknown;
    if (ctx.db.isOpen !== false) {
      ctx.db.prepare('UPDATE worker_returns SET delivery_state=?, delivery_detail=? WHERE submission_id=?')
        .run(delivery.state, delivery.detail, row.submission_id);
    }
  }
}
