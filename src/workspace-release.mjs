import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { refreshBoardConfig } from './config.mjs';
import { blockedName, securePath } from './ui/fs-api.mjs';

export const officialFolder = '交付/正式';
const bundlePath = /^(实验\/(?:进行中|待返修)\/([a-z0-9][a-z0-9-]{0,63})--([a-z0-9][a-z0-9-]{0,47}))\/(.+)$/;
const maxAssets = 4096;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stat = p => lstatSync(p, { bigint: true, throwIfNoEntry: false });

export function workspaceReleaseRoute(config, item) {
  refreshBoardConfig(config);
  return config.boardRoutes.find(route => route.workspaceLayout === 'v1' &&
    path.resolve(config.workspaceRoot, route.taskDirectory ?? '') === item.directory);
}

function inTask(item, relative, write = false) {
  if (typeof relative !== 'string' || relative.split('/').some(part => !part || part === '.' || part === '..' ||
    part.startsWith('.') || blockedName(part) || /[\\:]|凭据|密钥|私钥|令牌|password|access.token/i.test(part))) {
    throw new Error('Invalid workspace release path.');
  }
  return securePath([item.directory], path.join(item.directory, relative), { write });
}

export function fileDigest(file, unshared = false) {
  const before = stat(file);
  if (!before?.isFile() || (unshared && before.nlink !== 1n)) throw new Error('Expected a regular release file.');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const read = fstatSync(fd, { bigint: true });
    if (!read.isFile() || read.ino !== before.ino || read.dev !== before.dev) throw new Error('Release file identity changed.');
    const sha = createHash('sha256');
    const buffer = Buffer.allocUnsafe(128 * 1024);
    let length;
    while ((length = readSync(fd, buffer)) > 0) sha.update(buffer.subarray(0, length));
    const after = fstatSync(fd, { bigint: true });
    const atPath = stat(file);
    if (!atPath || atPath.dev !== read.dev || atPath.ino !== read.ino || (unshared && atPath.nlink !== 1n) ||
        after.size !== read.size || after.mtimeNs !== read.mtimeNs || after.ctimeNs !== read.ctimeNs) {
      throw new Error('Release file changed while it was read.');
    }
    return { sha256: sha.digest('hex'), bytes: read.size.toString() };
  } finally { closeSync(fd); }
}

function bundleManifest(item, bundle) {
  const folder = inTask(item, bundle);
  if (!stat(folder)?.isDirectory()) throw new Error('Expected a workspace release bundle.');
  const items = [];
  const pending = readdirSync(folder).sort().reverse();
  let visited = 0;
  while (pending.length) {
    if (++visited > maxAssets) throw new Error('Workspace bundle has too many entries.');
    const asset = pending.pop();
    if (asset.split('/').some(part =>
      /^(?:experiments?|paused|history|archived?|superseded|(?:在途)?实验(?:版)?|(?:已)?暂停(?:版本)?|历史|已替代|待返修|过程与历史)$/i.test(part))) {
      throw new Error('Exclude experimental and historical files from the workspace release.');
    }
    const file = inTask(item, bundle + '/' + asset);
    if (stat(file)?.isDirectory()) {
      for (const child of readdirSync(file).sort().reverse()) pending.push(asset + '/' + child);
    } else {
      items.push({ path: asset, ...fileDigest(file, true) });
    }
  }
  return items.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function describeWorkspaceSubmission(ctx, item, relative) {
  const match = bundlePath.exec(relative ?? '');
  if (!match || !workspaceReleaseRoute(ctx.config, item)) return null;
  const [, source, work, revision, entry] = match;
  const files = bundleManifest(item, source);
  if (!files.some(file => file.path === entry)) throw new Error('The entry must be inside the submitted bundle.');
  const prior = ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_versions'").get() &&
    ctx.db.prepare('SELECT version FROM delivery_versions WHERE scope=? ORDER BY id DESC LIMIT 1').get(item.scope);
  return { source, expected_version:prior?.version ?? null, alias: officialFolder + '/' + path.posix.basename(source), work, revision, entry,
    sha256: hash(JSON.stringify(files)), files };
}

export function rememberWorkspaceSubmission(ctx, scope, id, plan) {
  ctx.db.prepare("INSERT INTO workspace_bundle_reviews(scope,submission_id,plan,state) VALUES(?,?,?,'candidate') ON CONFLICT(submission_id) DO NOTHING")
    .run(scope, id, JSON.stringify(plan));
}

// Discovery and read-only snapshots can predate this opt-in extension.
export function bundleReview(ctx, scope, id) {
  if (!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_bundle_reviews'").get()) return null;
  return id === undefined
    ? ctx.db.prepare("SELECT * FROM workspace_bundle_reviews WHERE scope=? AND state='prepared'").get(scope)
    : ctx.db.prepare("SELECT * FROM workspace_bundle_reviews WHERE scope=? AND submission_id=?").get(scope, id);
}

export function checkBundle(item, relative, plan) {
  if (hash(JSON.stringify(bundleManifest(item, relative))) !== plan.sha256) {
    throw new Error('Workspace bundle differs from the signed submission.');
  }
}

export function occupiedLegacySlot(ctx, item) {
  const folder = inTask(item, officialFolder, true);
  if (stat(folder) && readdirSync(folder).length) return true;
  return Boolean(ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_releases'").get()
    && ctx.db.prepare("SELECT 1 FROM workspace_releases WHERE scope=? AND state IN ('prepared','reverting','current')").get(item.scope));
}

// Compatibility for existing local workspaces. Never write a new physical
// 交付/正式 directory or infer that its contents were approved from its name.
export function automaticWorkspaceReceipt(ctx,item,entry) {
  if (!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_releases'").get()) return null;
  const state = (ctx, scope, name) => ctx.db.prepare('SELECT * FROM workspace_releases WHERE scope=? AND state=?').get(scope, name);
  if (state(ctx,item.scope,'prepared') || state(ctx,item.scope,'reverting')) return {state:'blocked',reason:'release_pending_recovery'};
  const row=state(ctx,item.scope,'current');
  if (!row) return null;
  const plan=JSON.parse(row.plan);
  if (entry?.path!==plan.target) return {state:'blocked',reason:'official_slot_differs'};
  try { checkBundle(item,plan.target,plan); }
  catch { return {state:'blocked',reason:'artifact_changed'}; }
  const worker=ctx.db.prepare('SELECT received_at,received_by,delivery_state FROM worker_returns WHERE submission_id=?')
    .get(row.submission_id);
  return {state:'verified', path:plan.target, work:plan.work, revision:plan.revision,
    entry:plan.entry, entry_sha256:plan.files.find(file => file.path===plan.entry).sha256, assets:plan.files.length, sha256:plan.sha256, submission_id:row.submission_id,
    acceptance_ref:'board-review:' + row.submission_id, approved_at:row.approved_at, reviewer:row.reviewer,
    delivery:{state:'not_sent'}, ...(worker && {worker_return:worker}) };
}

export function verifiedBundleEntry(item,receipt) {
  return receipt.entry ? inTask(item,receipt.path+'/'+receipt.entry) : null;
}
