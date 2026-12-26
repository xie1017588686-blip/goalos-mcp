import { readCurrent } from './deliverables.mjs';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { automaticWorkspaceReceipt, fileDigest, verifiedBundleEntry, workspaceReleaseRoute } from './workspace-release.mjs';
import { blockedName, fileBytes, securePath } from './ui/fs-api.mjs';

const roles = new Map([
  ['交付/正式', 'official'], ['实验/进行中', 'active'], ['实验/暂停', 'paused'],
  ['实验/待返修', 'changes_requested'], ['历史/已替代', 'superseded'],
  ['证据', 'evidence'], ['缓存', 'cache'],
]);
const artifactName = /^([a-z0-9][a-z0-9-]{0,63})--([a-z0-9][a-z0-9-]{0,47})\.([a-z0-9]{1,8})$/;
const shaPattern = /^[a-f0-9]{64}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const limits = { receipt: 8192, text: 512 * 1024 };
const receiptPath = '证据/交付回执.json';

function listFolder(root, folder) {
  const candidate = path.join(root, folder);
  try {
    const dir = securePath([root], candidate);
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function checkedFile(root, relative, limit) {
  const real = securePath([root], path.join(root, relative));
  return { file: real, bytes: fileBytes(real, limit) };
}

function safeName(name) {
  return !blockedName(name) && !name.startsWith('.') && !/(?:凭据|密钥|私钥|令牌|password|access.token)/i.test(name);
}

function officialState(route, item, entry) {
  if (!entry) return { state: 'empty' };
  if (entry.kind!=='file') return {state:'blocked',reason:'unsupported_official_entry'};
  const match = artifactName.exec(path.posix.basename(entry.path));
  if (!match) return { state: 'blocked', reason: 'invalid_official_name' };
  if (!shaPattern.test(route.workspaceReceiptSha256 ?? '')) return { state: 'blocked', reason: 'receipt_not_pinned' };
  try {
    const raw = checkedFile(item.directory, receiptPath, limits.receipt).bytes;
    if (hash(raw) !== route.workspaceReceiptSha256) return { state: 'blocked', reason: 'receipt_changed' };
    const receipt = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    const [, work, revision] = match;
    if (receipt.scope !== item.scope || receipt.path !== entry.path || receipt.work !== work || receipt.revision !== revision ||
        !shaPattern.test(receipt.sha256 ?? '') || typeof receipt.acceptance_ref !== 'string' || !receipt.acceptance_ref.trim()) {
      return { state: 'blocked', reason: 'receipt_identity_mismatch' };
    }
    const actual = fileDigest(securePath([item.directory], path.join(item.directory, entry.path))).sha256;
    if (actual !== receipt.sha256) return { state: 'blocked', reason: 'artifact_changed' };
    const delivery = receipt.delivery;
    if (!delivery || !['not_sent', 'sent'].includes(delivery.state) ||
      (delivery.state === 'sent' && (
        typeof delivery.ref !== 'string' || !delivery.ref.trim() ||
        typeof delivery.audience !== 'string' || !delivery.audience.trim() ||
        (delivery.at !== undefined && !Number.isFinite(Date.parse(delivery.at)))
      ))) {
      return { state: 'blocked', reason: 'invalid_delivery_receipt' };
    }
    const deliveryProof = delivery.state === 'sent'
      ? { state: delivery.state, ref: delivery.ref, audience: delivery.audience, ...(delivery.at && { at: delivery.at }) }
      : { state: delivery.state };
    return { state: 'verified', path: entry.path, work, revision, sha256: receipt.sha256,
      acceptance_ref: receipt.acceptance_ref, delivery: deliveryProof };
  } catch (error) {
    if (error.code === 'ENOENT') return { state: 'blocked', reason: 'receipt_or_artifact_missing' };
    if (error instanceof SyntaxError || error instanceof TypeError || [403, 404, 413].includes(error.status)) {
      return { state: 'blocked', reason: 'unsupported_receipt_or_artifact' };
    }
    throw error;
  }
}

export function workspaceLayout(ctx, item, document) {
  const route = workspaceReleaseRoute(ctx.config, item);
  if (!route) return null;
  const files = [];
  const officialEntries = [];
  for (const [folder, status] of roles) {
    for (const entry of listFolder(item.directory, folder)) {
      const relative = folder + '/' + entry.name;
      if (status === 'official') officialEntries.push(relative);
      if (!safeName(entry.name) || entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) continue;
      files.push({ path: relative, status, kind: entry.isFile() ? 'file' : 'directory' });
    }
  }
  const selected = files.find(entry => entry.status === 'official');
  const current = Object.hasOwn(item.files, 'CURRENT.md') ? 'CURRENT.md' : null;
  // The alias exists only as a handoff lookup. It is never a second copy.
  const delivery = item.snapshot?.current ?? readCurrent(ctx, item, item);
  const bundle = delivery.bundle;
  const published = bundle && 'deliveries/versions/' + delivery.version + '/' + bundle.source;
  if (published && delivery.status === 'current') {
    files.push({path:published, status:'official', kind:'directory', alias:bundle.alias});
  }
  function verify() {
    if (delivery.reason === 'release_pending_recovery') return {state:'blocked', reason:delivery.reason, submission_id:delivery.recovery_submission_id};
    if (delivery.version) {
      if (delivery.status !== 'current') return {state:'blocked', reason:delivery.reason};
      if (!bundle) return {state:'registered', version:delivery.version, files:delivery.files};
      const entry = delivery.files.find(f => f.source === bundle.source + '/' + bundle.entry);
      const worker = ctx.db.prepare('SELECT received_at,received_by,delivery_state FROM worker_returns WHERE submission_id=?')
        .get(bundle.submission_id);
      return {...bundle, state:'verified', version:delivery.version, path:published, assets:delivery.files.length,
        entry_sha256:entry.sha256, acceptance_ref:'board-review:' + bundle.submission_id, delivery:{state:'not_sent'},
        ...(worker && {worker_return:worker})};
    }
    if (!officialEntries.length && delivery.status === 'needs_review') return {state:'blocked', reason:delivery.reason};
    if (!current && !officialEntries.length && delivery.status === 'none') return {state:'empty'};
    if (!current) return { state: 'blocked', reason: 'current_missing' };
    if (officialEntries.length > 1) return { state: 'blocked', reason: 'multiple_official_entries' };
    if (officialEntries.length && !selected) return { state: 'blocked', reason: 'unsupported_official_entry' };
    return automaticWorkspaceReceipt(ctx,item,selected) ?? officialState(route, item, selected);
  }
  if (document === undefined) return { version: 1, current, files, official: verify() };
  const entry = files.find(row => row.path === document || row.alias === document);
  if (!entry) return null;
  if (entry.status === 'official') {
    const official = verify();
    if (official.state !== 'verified') throw new Error('Official artifact is blocked: ' + official.reason);
    const file = verifiedBundleEntry(item,official) ?? securePath([item.directory],path.join(item.directory,entry.path));
    const bytes = /\.(md|txt)$/i.test(file) && lstatSync(file).size <= limits.text ? fileBytes(file, limits.text) : null;
    if (bytes && hash(bytes) !== (official.entry_sha256 ?? official.sha256)) throw new Error('Official entry changed while opening.');
    return { scope: item.scope, file, status: entry.status, official, text:bytes?.toString('utf8') ?? null };
  }
  if (entry.kind !== 'file') return null;
  // History remains available for an explicit comparison; caches and receipt bytes stay out of task previews.
  if (!['active', 'paused', 'changes_requested', 'superseded', 'evidence'].includes(entry.status) ||
    entry.path === receiptPath || !/\.(md|txt)$/i.test(entry.path)) return null;
  const { file, bytes } = checkedFile(item.directory, entry.path, limits.text);
  return { scope: item.scope, file, status: entry.status, text: bytes.toString('utf8') };
}
