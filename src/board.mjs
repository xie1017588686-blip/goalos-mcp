import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getPendingLearningPayload, isAcceptanceMessage, triggerAutoLearning } from './auto-learn.mjs';
import { ensureRuntimeLayout, isPathInside, preferredLayoutFile, resolveProject, validateScope, workspaceRoots } from './config.mjs';
import { bindBoardTask, diskScope, findWorkspaceItem } from './workspace.mjs';
import { securePath, fileText } from './ui/fs-api.mjs';
import { artifactInTask, artifactStatus, verdictPattern, verdictState } from './review-evidence.mjs';
import { approveWorkspaceBundle, cancelWorkspaceApproval } from './deliverables.mjs';
import { bundleReview, checkBundle, describeWorkspaceSubmission, rememberWorkspaceSubmission } from './workspace-release.mjs';
import { confirmSubmission, deliverWorkerReturns, makeSubmissionId, receiveWorkerReturn, reserveSubmission, requireCurrentChat, workerReturnIdentity, workerReturnReceipts } from './worker-returns.mjs';

function diskBoard(ctx, scope, write = false, processNote = false) {
  const item = findWorkspaceItem(ctx.config, scope);
  if (!item.directory) throw new Error('Unknown task board.');
  if (write) bindBoardTask(ctx.config, item);
  const fileName = processNote
    ? (item.process_file ?? preferredLayoutFile(ctx.config, 'process'))
    : (item.board_file ?? preferredLayoutFile(ctx.config, 'board'));
  return securePath(workspaceRoots(ctx.config), path.join(item.directory, fileName), { write });
}

function appendNote(target,sender,body, { createdAt = new Date().toISOString(), durable = false } = {}) {
  const fd = openSync(target, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW || 0), 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error('Expected a regular, unshared task file.');
    const safeSender=String(sender).replace(/[\r\n]/g,' ');
    writeFileSync(fd,'\n'+createdAt+' · '+safeSender+'\n'+body+'\n');
    if (durable) fsyncSync(fd);
  } finally { closeSync(fd); }
}

const postMarker = /^<!-- goalos:post ([A-Za-z0-9_-]+) -->$/;

export function diskBoardPosts(lines) {
  // A submitted Markdown body can quote another complete post. The enclosing
  // footer is written last; skip its whole body before looking for earlier
  // records, so a quoted receipt never becomes an independent verdict.
  const posts = [];
  for (let index = lines.length - 1; index >= 0; index--) {
    const marker = lines[index].match(postMarker);
    if (!marker) continue;
    try {
      const { body_lines, body_sha256, ...fields } = JSON.parse(Buffer.from(marker[1], 'base64url').toString('utf8'));
      if (!Number.isSafeInteger(body_lines) || body_lines < 1 || body_lines >= index) continue;
      const start = index - body_lines;
      if (lines[start - 1] !== fields.created_at + ' · ' + fields.sender) continue;
      const body = lines.slice(start, index).join('\n');
      if (createHash('sha256').update(body).digest('hex') !== body_sha256) continue;
      posts.push([start, { ...fields, post_text: body }]);
      index = start - 1;
    } catch {
      // Raw Markdown precedes structured posts and can contain arbitrary text.
    }
  }
  return new Map(posts.reverse());
}

export function controllerClaims(ctx, item) {
  const seats = new Map((item.workers ?? []).map(w => [w.worker_id, w.name]));
  return ctx.db.prepare(`SELECT b.sender, b.text, b.created_at, w.name AS seat FROM board_messages b
    LEFT JOIN workers w ON w.worker_id=b.sender AND w.scope=b.scope
    WHERE b.scope=? AND b.kind='controller_claim' ORDER BY b.seq`)
    .all(item.scope).map(row => {
      const engine = row.text.match(/^(?:Controller claimed by (.+?) \(|(.+?)（)/u)?.slice(1).find(Boolean);
      return { time: row.created_at, id: row.sender, engine, name: seats.get(row.sender) ?? row.seat ?? engine };
    });
}

function boardLines(file) {
  const lines = fileText(file, Infinity).split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();
  return lines;
}

export function postWorkerMessage(ctx, proof, args) {
  const worker = workerReturnIdentity(ctx, proof);
  const kind = args.kind ?? 'note';
  if (args.scope !== worker.scope || (args.worker_id !== undefined && args.worker_id !== worker.worker_id)
      || (args.sender !== undefined && args.sender !== worker.name)
      || (args.sender_role !== undefined && args.sender_role !== 'worker')
      || !['note', 'submission'].includes(kind)) throw new Error('Worker board writes must match the launched worker and task.');
  if (!['running', 'completed', 'failed'].includes(worker.status)) throw new Error('Worker cannot post in its current state.');
  return postMessage(ctx, {
    scope: worker.scope, sender: worker.name, sender_role: 'worker', worker_id: worker.worker_id,
    kind, text: args.text, artifact_path: args.artifact_path,
    artifact_caption: args.artifact_caption, artifact_kind: args.artifact_kind,
  }, { workerBoard: worker.source_board });
}

export function recordProgress(ctx,{scope,sender,text,phase,learn_from_correction = false}, {worker=false} = {}) {
  validateScope(scope);
  if(!diskScope(scope) || typeof text!=='string' || !text.trim() || typeof sender!=='string' || !sender.trim())throw new Error('Expected a disk task, author and work note.');
  // A progress entry has a signed header, but unlike a board post no footer.
  // Require quotes for pasted signatures rather than letting a worker start
  // what would look like a second, controller-authored entry.
  if (worker && /^[ \t]*(?:#{1,6}\s+)?\d{4}-\d\d-\d\dT\S+\s+·\s+.+$/mu.test(text)) {
    throw new Error('Quote embedded progress signatures with a Markdown > prefix.');
  }
  const target=diskBoard(ctx,scope,true,true);
  const state = phase ?? 'update';
  if (!['update','working','waiting','blocked','recovered','review'].includes(state)) throw new Error('Invalid progress phase.');
  appendNote(target,sender,(worker ? '<!-- goalos:actor worker -->\n' : '')+'<!-- goalos:phase '+state+' -->\n'+text.trim());
  if (learn_from_correction === true) {
    try {
      const {status, run_id, reason} = triggerAutoLearning(ctx, {
        scope, trigger_source: 'chat_correction', context_note: text.trim(),
      });
      return {scope, file:target, learning:{status, run_id, reason}};
    } catch (error) {
      return {scope, file:target, learning:{status:'failed', reason:error.message}};
    }
  }
  return {scope,file:target};
}

function computeArtifactSha(config, project, candidatePath) {
  const abs = path.resolve(candidatePath);
  const allowed = [config.workspaceRoot, config.runtimeRoot, config.tempRoot, project.root, ...project.allowedCwds];
  if (!allowed.some(base => isPathInside(base, abs))) {
    throw new Error(`Artifact path "${abs}" is outside configured project/runtime roots.`);
  }
  if (!existsSync(abs)) {
    return { abs, sha256: null };
  }
  const sha256 = createHash('sha256').update(readFileSync(abs)).digest('hex');
  return { abs, sha256 };
}

function approvesSubmission(outcome, text) {
  if (outcome) return outcome === 'accepted';
  // The receipt reader evaluates the review body, the legacy board reader also sees individual lines.
  const accepted = line => {
    const verdict = line.match(verdictPattern);
    return verdict && verdictState(verdict[1]) === 'accepted';
  };
  return accepted(text) || text.split(/\r?\n/).some(accepted);
}

export function postMessage(ctx, {
  scope,
  sender = 'controller',
  sender_role = 'controller',
  kind = 'note',
  text,
  artifact_path,
  artifact_caption = '',
  artifact_kind = 'file',
  worker_id = null,
  submission_id = null,
  review_outcome = null,
  controller_id = null,
}, { workerBoard } = {}) {
  validateScope(scope);
  if (review_outcome !== null && (!diskScope(scope) || kind !== 'review' || !submission_id ||
      !['accepted', 'returned'].includes(review_outcome))) {
    throw new Error('A review outcome must refer to a submitted original on this task board.');
  }
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('board_post requires non-empty "text".');
  }
  if (diskScope(scope)) {
    const target = diskBoard(ctx, scope, true);
    if (workerBoard && path.relative(target, workerBoard)) throw new Error('The worker source board no longer matches this task.');
    const verifiedWorker = Boolean(workerBoard);
    const cleanSender = String(sender || 'controller').replace(/[\r\n]/g, ' ');
    const isSubmission = verifiedWorker && kind === 'submission';
    if (submission_id !== null) {
      requireCurrentChat(ctx, scope);
      if (kind !== 'review' || !['controller', 'owner'].includes(sender_role)) throw new Error('Only controller reviews can link a submission.');
      const [receipt] = workerReturnReceipts(ctx, { scope, submission_id });
      if (!receipt || receipt.delivery_state === 'board_write_unknown' || (worker_id && worker_id !== receipt.worker_id)) {
        throw new Error('Review does not match a confirmed submission in this scope.');
      }
      if (review_outcome && bundleReview(ctx, scope, submission_id) &&
          (controller_id ?? sender) !== receipt.current_controller_id) throw new Error('Current controller identity required.');
      if (approvesSubmission(review_outcome, text)) {
        const [submission] = inspectReturnReceipts(ctx, { scope, submission_id }).receipts;
        if (!submission?.original) throw new Error('Cannot locate the original submission on this task board.');
        const status = submission.artifact_status;
        if (status !== 'match' && status !== 'text') {
          throw new Error(`Cannot accept this submission. The original artifact is ${status}. Verify the original or request a new submission.`);
        }
      }
      worker_id = receipt.worker_id;
    }
    const artifact = verifiedWorker && artifact_path !== undefined
      ? artifactInTask(path.dirname(target), artifact_path)
      : null;
    const originalPath = artifact?.path ?? artifact_path ?? null;
    const visiblePath = artifact_path ? String(artifact_path).replace(/[\r\n]/g, ' ') : '';
    const body = text + (visiblePath ? '\n' + visiblePath : '');
    const fields = {
      sender: cleanSender, sender_role, kind, worker_id, submission_id,
      ...(review_outcome && { review_outcome }),
      artifact_path: originalPath, artifact_sha256: artifact?.sha ?? null,
      artifact_relative_path: artifact ? path.relative(path.dirname(target), artifact.path).split(path.sep).join('/') : null,
      artifact_caption, artifact_kind: originalPath ? artifact_kind : null,
      board_path: target, verified_worker: verifiedWorker,
    };
    const createdAt = new Date().toISOString();
    const layoutItem = isSubmission || review_outcome !== null ? findWorkspaceItem(ctx.config, scope) : null;
    const releasePlan = isSubmission ? describeWorkspaceSubmission(ctx,layoutItem,fields.artifact_relative_path) : null;
    if (releasePlan) fields.workspace_release = { bundle:releasePlan.source, entry:releasePlan.entry, sha256:releasePlan.sha256, expected_version:releasePlan.expected_version };
    if (isSubmission) {
      fields.submission_id = makeSubmissionId(scope, [fields, text]);
      const id = fields.submission_id;
      if (releasePlan) rememberWorkspaceSubmission(ctx,scope,id,releasePlan);
      if (!reserveSubmission(ctx, { submissionId: id, workerId: worker_id, board: target, createdAt })) {
        recoverBoardReturns(ctx, scope, [id]);
        return { scope, board: target, head_seq: existsSync(target) ? boardLines(target).length : 0,
          ...fields, ...workerReturnReceipts(ctx, { scope, submission_id: id })[0] };
      }
    }
    const normalized = body.replace(/\r\n/g, '\n');
    const metadata = {
      ...fields, created_at: createdAt, body_lines: normalized.split('\n').length,
      body_sha256: createHash('sha256').update(normalized).digest('hex'),
    };
    const structured = kind !== 'note' || worker_id || artifact_path;
    const footer = structured ? '\n<!-- goalos:post ' + Buffer.from(JSON.stringify(metadata)).toString('base64url') + ' -->' : '';
    if (review_outcome==='returned') cancelWorkspaceApproval(ctx,layoutItem,submission_id);
    let workspaceRelease;
    if (review_outcome === 'accepted' && layoutItem) {
      workspaceRelease = approveWorkspaceBundle(ctx, layoutItem, submission_id, controller_id ?? sender, approvalKey => {
        const reviewer = ctx.db.prepare('SELECT controller_id FROM controllers WHERE scope=?').get(scope);
        const audit = { ...metadata, workspace_release_approval:approvalKey, workspace_release_reviewer:reviewer.controller_id };
        const mark = Buffer.from(JSON.stringify(audit)).toString('base64url');
        appendNote(target,cleanSender,body + '\n<!-- goalos:post ' + mark + ' -->',{createdAt,durable:true});
      });
      if (workspaceRelease?.done) {
        return { scope, board:target, head_seq:boardLines(target).length, ...fields, workspace_release:workspaceRelease };
      }
    }
    if (!workspaceRelease) appendNote(target, cleanSender, body + footer, { createdAt, durable: isSubmission });
    if (isSubmission) confirmSubmission(ctx, fields.submission_id);
    const head_seq = boardLines(target).length;
    if (!verifiedWorker && isAcceptanceMessage(kind, text)) {
      triggerAutoLearning(ctx, { scope, trigger_source: 'acceptance', context_note: text.trim().slice(0, 500) });
    }
    const [receipt] = isSubmission ? workerReturnReceipts(ctx, { scope, submission_id: fields.submission_id }) : [];
    return { scope, board: target, head_seq, ...fields, ...receipt, ...(workspaceRelease && {workspace_release:workspaceRelease}) };
  }
  const project = resolveProject(ctx.config, scope);
  ensureRuntimeLayout(ctx.config, project.id);

  const createdAt = new Date().toISOString();
  let artifactId = null;

  if (artifact_path) {
    const { abs, sha256 } = computeArtifactSha(ctx.config, project, artifact_path);
    artifactId = `art_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    ctx.db.prepare(
      `INSERT INTO artifacts (artifact_id, scope, worker_id, kind, path, sha256, caption, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(artifactId, scope, worker_id, String(artifact_kind || 'file'), abs, sha256, String(artifact_caption || ''), createdAt);
  }

  const info = ctx.db.prepare(
    `INSERT INTO board_messages (scope, sender, sender_role, kind, text, artifact_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(scope, String(sender || 'controller'), String(sender_role || 'controller'), String(kind || 'note'), text.trim(), artifactId, createdAt);

  if (isAcceptanceMessage(kind, text)) {
    triggerAutoLearning(ctx, { scope, trigger_source: 'acceptance', context_note: text.trim().slice(0, 500) });
  }

  return {
    seq: Number(info.lastInsertRowid),
    scope,
    artifact_id: artifactId,
    created_at: createdAt,
  };
}

export function readBoard(ctx, { scope, since = 0, limit = 50 }) {
  validateScope(scope);
  const safeSince = Number.isFinite(Number(since)) && Number(since) >= 0 ? Math.floor(Number(since)) : 0;
  const safeLimit = Number.isFinite(Number(limit)) ? Math.min(200, Math.max(1, Math.floor(Number(limit)))) : 50;
  if (diskScope(scope)) {
    const lines = boardLines(diskBoard(ctx, scope));
    const posts = diskBoardPosts(lines);
    return { scope, since: safeSince, head_seq: lines.length,
      messages: lines.slice(safeSince, safeSince + safeLimit).map((text, i) => ({
        scope, seq: safeSince + i + 1, text, ...posts.get(safeSince + i),
      })) };
  }
  resolveProject(ctx.config, scope);

  const headRow = ctx.db.prepare(
    'SELECT COALESCE(MAX(seq), 0) AS head_seq FROM board_messages WHERE scope = ?'
  ).get(scope);

  const messages = ctx.db.prepare(
    `SELECT m.seq, m.scope, m.sender, m.sender_role, m.kind, m.text, m.artifact_id, m.created_at,
            a.path AS artifact_path, a.sha256 AS artifact_sha256, a.caption AS artifact_caption, a.kind AS artifact_kind
     FROM board_messages m
     LEFT JOIN artifacts a ON m.artifact_id = a.artifact_id
     WHERE m.scope = ? AND m.seq > ?
     ORDER BY m.seq ASC
     LIMIT ?`
  ).all(scope, safeSince, safeLimit);

  return {
    scope,
    since: safeSince,
    head_seq: headRow?.head_seq ?? 0,
    messages,
  };
}

function recoverBoardReturns(ctx, scope, ids) {
  const target = diskBoard(ctx, scope, true);
  if (!existsSync(target)) return;
  const posts = diskBoardPosts(boardLines(target));
  for (const id of ids) {
    const [receipt] = workerReturnReceipts(ctx, { scope, submission_id: id });
    if (receipt?.delivery_state !== 'board_write_unknown') continue;
    if ([...posts.values()].some(post => isOriginalSubmission(post, receipt, target))) confirmSubmission(ctx, id);
  }
}

function isOriginalSubmission(post, receipt, target) {
  return post.kind === 'submission' && post.verified_worker && post.submission_id === receipt.submission_id
    && post.worker_id === receipt.worker_id && post.created_at === receipt.created_at
    && post.board_path === target && receipt.board_path === target;
}

export function readReturnReceipts(ctx, args, knownItem, { submissionIds } = {}) {
  validateScope(args.scope);
  if (!diskScope(args.scope)) return { scope: args.scope, receipts: [] };
  const item = knownItem ?? findWorkspaceItem(ctx.config, args.scope);
  if (!item.directory || item.scope !== args.scope) throw new Error('Unknown task board.');
  // A registered multi-file delivery can predate the latest 100 submissions.
  // Use an internal ID list, never an unbounded request from a board reader.
  const receipts = submissionIds
    ? submissionIds.flatMap(submission_id => workerReturnReceipts(ctx, { ...args, submission_id }))
    : workerReturnReceipts(ctx, args);
  const candidate = path.join(item.directory, item.board_file ?? preferredLayoutFile(ctx.config, 'board'));
  const target = receipts.length && existsSync(candidate) ? diskBoard(ctx, args.scope) : null;
  const posts = target ? diskBoardPosts(boardLines(target)) : new Map();
  const bySubmission = new Map(receipts.map(row => [row.submission_id, []]));
  for (const entry of posts) bySubmission.get(entry[1].submission_id)?.push(entry);
  return {
    scope: args.scope, receipts: receipts.map(receipt => {
      const events = bySubmission.get(receipt.submission_id).filter(([, post]) => post.worker_id === receipt.worker_id);
      const original = events.find(([, post]) => isOriginalSubmission(post, receipt, target));
      const reviews = events.filter(([, post]) => post.kind === 'review')
        .map(([line, post]) => ({ ...post, seq: line + 1 }));
      return { ...receipt, original: original ? { ...original[1], seq: original[0] + 1 } : null, reviews };
    }),
  };
}

// Only an explicit single-submission lookup or decision should read the file.
// Notification delivery, receipt lists and handoff can contain many historical versions.
export function inspectReturnReceipts(ctx, args) {
  const result = readReturnReceipts(ctx, args);
  if (args.submission_id && result.receipts.length) {
    const [receipt] = result.receipts;
    const directory = path.dirname(receipt.board_path);
    receipt.artifact_status = artifactStatus(directory, receipt.original);
    const row = bundleReview(ctx, args.scope, args.submission_id);
    if (row && receipt.artifact_status === 'match') {
      const plan = JSON.parse(row.plan);
      receipt.bundle = {state:row.state, entry:plan.entry, files:plan.files, sha256:plan.sha256, expected_version:plan.expected_version};
      try {
        if (receipt.original.workspace_release?.sha256 !== plan.sha256) throw new Error('Bundle identity changed.');
        checkBundle({directory}, plan.source, plan);
      } catch { receipt.artifact_status = 'changed'; }
    }
  }
  return result;
}

export function sendBoardReturns(ctx, options) {
  return deliverWorkerReturns(ctx, options, row => {
    try {
      diskBoard(ctx, row.scope, true);
      return Boolean(readReturnReceipts(ctx, row).receipts[0]?.original);
    } catch {
      return false;
    }
  });
}

export async function actOnReturn(ctx, { scope, submission_id, action }) {
  if (typeof submission_id !== 'string' || !/^sub_[0-9a-f]{64}$/.test(submission_id)) {
    throw new Error('A valid submission_id is required.');
  }
  if (!['receive', 'deliver'].includes(action)) throw new Error('Unknown return action.');
  const before = readReturnReceipts(ctx, { scope, submission_id }).receipts[0];
  if (!before?.original) throw new Error('Cannot locate the original submission on this task board.');
  recoverBoardReturns(ctx, scope, [submission_id]);
  if (action === 'receive') receiveWorkerReturn(ctx, { scope, submission_id });
  else await sendBoardReturns(ctx, { scope, submissionId: submission_id, retry: true });
  return readReturnReceipts(ctx, { scope, submission_id });
}

export async function waitBoard(ctx, { scope, since = 0, timeout_sec = 120, poll_ms = 250 }) {
  validateScope(scope);
  if (!diskScope(scope)) resolveProject(ctx.config, scope);

  const safeSince = Number.isFinite(Number(since)) && Number(since) >= 0 ? Math.floor(Number(since)) : 0;
  const clampedSec = Math.min(180, Math.max(0.1, Number(timeout_sec) || 120));
  const safePoll = Math.min(2000, Math.max(50, Number(poll_ms) || 250));
  const deadline = Date.now() + clampedSec * 1000;

  while (true) {
    const batch = readBoard(ctx, { scope, since: safeSince, limit: 50 });
    if (batch.messages.length > 0) {
      return {
        status: 'events',
        ...batch,
      };
    }

    const pendingReviews = getPendingLearningPayload(ctx, scope, { onlyUnnotified: true, markNotified: true });
    if (pendingReviews) {
      return {
        status: 'learning_review_ready',
        scope,
        since: safeSince,
        head_seq: batch.head_seq,
        messages: [],
        pending_learning_reviews: pendingReviews,
      };
    }

    const activeWorkers = ctx.db.prepare(
      `SELECT worker_id, name, engine, status, gpu_lock, started_at
       FROM workers WHERE scope = ? AND status IN ('running', 'queued') ORDER BY started_at ASC`
    ).all(scope);

    if (Date.now() >= deadline) {
      return {
        status: activeWorkers.length > 0 ? 'still_running' : 'idle',
        scope,
        since: safeSince,
        head_seq: batch.head_seq,
        active_workers: activeWorkers,
        messages: [],
      };
    }

    const remaining = deadline - Date.now();
    await new Promise(resolve => setTimeout(resolve, Math.min(safePoll, Math.max(10, remaining))));
  }
}
