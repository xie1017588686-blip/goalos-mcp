import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getPendingLearningPayload, isAcceptanceMessage, triggerAutoLearning } from './auto-learn.mjs';
import { ensureRuntimeLayout, isPathInside, preferredLayoutFile, resolveProject, validateScope, workspaceRoots } from './config.mjs';
import { bindBoardTask, diskScope, findWorkspaceItem } from './workspace.mjs';
import { securePath, fileText } from './ui/fs-api.mjs';

function diskBoard(ctx, scope, write = false, processNote = false) {
  const item = findWorkspaceItem(ctx.config, scope);
  if (!item.directory) throw new Error('Unknown task board.');
  if (write) bindBoardTask(ctx.config, item);
  const fileName = processNote
    ? (item.process_file ?? preferredLayoutFile(ctx.config, 'process'))
    : (item.board_file ?? preferredLayoutFile(ctx.config, 'board'));
  return securePath(workspaceRoots(ctx.config), path.join(item.directory, fileName), { write });
}

function appendNote(target,sender,body) {
  const fd = openSync(target, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW || 0), 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error('Expected a regular, unshared task file.');
    const safeSender=String(sender).replace(/[\r\n]/g,' ');
    writeFileSync(fd,'\n'+new Date().toISOString()+' · '+safeSender+'\n'+body+'\n');
  } finally { closeSync(fd); }
}

export function recordProgress(ctx,{scope,sender,text,phase}) {
  validateScope(scope);
  if(!diskScope(scope) || typeof text!=='string' || !text.trim() || typeof sender!=='string' || !sender.trim())throw new Error('Expected a disk task, author and work note.');
  const target=diskBoard(ctx,scope,true,true);
  const state = phase ?? 'update';
  if (!['update','working','waiting','blocked','recovered','review'].includes(state)) throw new Error('Invalid progress phase.');
  appendNote(target,sender,'<!-- goalos:phase '+state+' -->\n'+text.trim());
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
}) {
  validateScope(scope);
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('board_post requires non-empty "text".');
  }
  if (diskScope(scope)) {
    const target = diskBoard(ctx, scope, true);
    const body = text.trim() + (artifact_path ? '\n' + String(artifact_path).replace(/[\r\n]/g, ' ') : '');
    appendNote(target,sender,body);
    const head_seq = readBoard(ctx, { scope }).head_seq;
    if (isAcceptanceMessage(kind, text)) {
      triggerAutoLearning(ctx, { scope, trigger_source: 'acceptance', context_note: text.trim().slice(0, 500) });
    }
    return { scope, board: target, head_seq };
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
    const lines = fileText(diskBoard(ctx, scope)).split(/\r?\n/);
    if (!lines.at(-1)) lines.pop();
    return { scope, since: safeSince, head_seq: lines.length,
      messages: lines.slice(safeSince, safeSince + safeLimit).map((text, i) => ({ scope, seq: safeSince + i + 1, text })) };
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
