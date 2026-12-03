import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const hash = value => createHash('sha256').update(value).digest('hex');
const runFile = promisify(execFile);
const threadId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function codexQueueHost(env = process.env, invoke = runFile) {
  const target = env.CODEX_THREAD_ID;
  if (env.GOALOS_CODEX_QUEUE !== '1' || !threadId.test(target ?? '')) return null;
  const command = env.GOALOS_CODEX_QUEUE_COMMAND || (process.platform === 'win32' ? 'codex.exe' : 'codex');
  return {
    kind: 'codex_queue',
    target,
    async send({ submission_id, scope, worker_id }) {
      const message = [
        'GoalOS automated submission notice',
        `A worker submitted to the original task board. Scope: ${scope}. Worker: ${worker_id}. Receipt: ${submission_id}.`,
        'Open GoalOS return_receipts and the original board to inspect the submission.',
      ].join('\n');
      try {
        const output = await invoke(command, ['queue', '--thread', target, '--message', message, '--resume'], {
          windowsHide: true, timeout: 15_000,
        });
        // The CLI can succeed while warning that the target session did not resume.
        const warning = String(output?.stderr ?? '');
        return /(?:warn|fail|unable|could not).*resum|resum.*(?:warn|fail|unable|could not)/is.test(warning)
          ? 'queued_resume_unconfirmed' : 'queued';
      } catch (error) {
        return error.code === 'ENOENT' ? 'retryable' : 'unknown';
      }
    },
  };
}

export function bindWorkerReturn(ctx, { scope, workerId, sourceBoard, notifyOrigin }) {
  const proof = randomBytes(32).toString('hex');
  const controller = ctx.db.prepare(`SELECT c.controller_id, h.host_kind, h.host_target FROM controllers c
    LEFT JOIN controller_return_hosts h USING(scope, controller_id, claimed_at) WHERE c.scope=?`).get(scope);
  const host = notifyOrigin && controller?.host_kind === ctx.returnHost?.kind
    && controller?.host_target === ctx.returnHost?.target ? ctx.returnHost : null;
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
}

const SELECT_RETURNS = `SELECT r.*, w.scope, w.name AS worker_name, b.controller_id AS origin_controller_id,
  b.host_kind, b.host_target FROM worker_returns r JOIN workers w USING(worker_id)
  JOIN worker_return_bindings b USING(worker_id)`;

function publicReceipt(row, host) {
  const { host_target, ...receipt } = row;
  const attached = host && host.kind === row.host_kind && host.target === host_target;
  if (row.delivery_state === 'pending') {
    receipt.delivery_detail = host_target
      ? (attached ? 'awaiting_host_enqueue' : 'origin_host_not_attached')
      : 'no_authorized_host_destination';
  }
  return receipt;
}

export function workerReturnReceipts(ctx, { scope, worker_id, submission_id }) {
  const rows = ctx.db.prepare(`${SELECT_RETURNS}
    WHERE w.scope=? AND (? IS NULL OR w.worker_id=?) AND (? IS NULL OR r.submission_id=?)
    ORDER BY r.created_at DESC, r.rowid DESC LIMIT 100`)
    .all(scope, worker_id ?? null, worker_id ?? null, submission_id ?? null, submission_id ?? null);
  return rows.map(row => publicReceipt(row, ctx.returnHost));
}

export function receiveWorkerReturn(ctx, { scope, submission_id }) {
  const controller = ctx.db.prepare('SELECT controller_id FROM controllers WHERE scope=?').get(scope);
  if (!controller) throw new Error('Claim this task before acknowledging a submission.');
  const [receipt] = workerReturnReceipts(ctx, { scope, submission_id });
  if (!receipt || receipt.delivery_state === 'board_write_unknown') throw new Error('No confirmed submission in this scope.');
  ctx.db.prepare(`UPDATE worker_returns SET received_at=?, received_by=?
    WHERE submission_id=? AND received_at IS NULL`).run(new Date().toISOString(), controller.controller_id, submission_id);
  return workerReturnReceipts(ctx, { scope, submission_id })[0];
}

export async function deliverWorkerReturns(ctx, { workerId, scope, submissionId, retry = false }, hasOriginal) {
  const host = ctx.returnHost;
  if (!host) return;
  const rows = ctx.db.prepare(`${SELECT_RETURNS}
    WHERE (? IS NULL OR w.worker_id=?) AND (? IS NULL OR w.scope=?) AND (? IS NULL OR r.submission_id=?)
    AND b.host_kind=? AND b.host_target=?
    AND (r.delivery_state='pending' OR (?=1 AND r.delivery_state='retryable')) AND r.received_at IS NULL
    ORDER BY r.rowid`).all(workerId ?? null, workerId ?? null, scope ?? null, scope ?? null,
    submissionId ?? null, submissionId ?? null, host.kind, host.target, Number(retry));

  for (const row of rows) {
    if (!hasOriginal(row)) continue;
    // Reserve before crossing into a host that accepts no idempotency key.
    const claim = ctx.db.prepare(`UPDATE worker_returns SET delivery_state='unknown',
      delivery_detail='host_enqueue_unconfirmed' WHERE submission_id=? AND delivery_state=? AND received_at IS NULL`)
      .run(row.submission_id, row.delivery_state);
    if (!claim.changes) continue;
    let result;
    try {
      result = await host.send(publicReceipt(row, host));
    } catch {
      result = 'unknown';
    }
    const state = result === 'queued_resume_unconfirmed' ? 'queued'
      : ['queued', 'retryable'].includes(result) ? result : 'unknown';
    const detail = { queued: result === 'queued_resume_unconfirmed' ? 'host_queue_acknowledged_resume_unconfirmed' : 'host_queue_acknowledged', retryable: 'host_command_not_started', unknown: 'host_enqueue_unconfirmed' };
    if (ctx.db.isOpen !== false) {
      ctx.db.prepare('UPDATE worker_returns SET delivery_state=?, delivery_detail=? WHERE submission_id=?')
        .run(state, detail[state], row.submission_id);
    }
  }
}
