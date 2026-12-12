// A delivery is an explicitly reviewed set. Only a completed set has a CURRENT pointer.
// Readers compare it to the registration in the runtime DB. An interrupted publication,
// manually edited pointer, stale receipt or missing byte must never look approved.
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, createReadStream, createWriteStream, fstatSync, lstatSync,
  mkdirSync, mkdtempSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { Writable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { readReturnReceipts } from './board.mjs';
import { workspaceRoots } from './config.mjs';
import { artifactInTask } from './review-evidence.mjs';
import { controllerClaims, taskContinuity } from './continuity.mjs';
import { getTaskLifecycle } from './task-lifecycle.mjs';
import { blockedName, securePath } from './ui/fs-api.mjs';
import { makeSubmissionId, requireCurrentChat } from './worker-returns.mjs';
import { bindBoardTask, diskScope, findWorkspaceItem } from './workspace.mjs';

const CURRENT = 'CURRENT.md';
const STORE = 'deliveries';
const id = () => randomUUID().replaceAll('-', '');
const digest = text => createHash('sha256').update(text).digest('hex');
const exists = file => lstatSync(file, {throwIfNoEntry: false}) !== undefined;
const checked = (dir, name, write = false) => securePath([dir], path.join(dir, name), {write});
const folder = (dir, name) => mkdirSync(checked(dir, name, true), {recursive: true, mode: 0o700});

function task(ctx, scope, writing = false, knownItem) {
  if (!diskScope(scope)) throw new Error('Select a disk task.');
  const item = knownItem ?? findWorkspaceItem(ctx.config, scope);
  if (!item.directory || item.scope !== scope) throw new Error('Unknown task for delivery.');
  securePath(workspaceRoots(ctx.config), item.directory, {write: writing});
  if (writing) {
    bindBoardTask(ctx.config, item);
    requireCurrentChat(ctx, scope);
  }
  return item;
}

function authority(ctx, scope) {
  return JSON.stringify(ctx.db.prepare('SELECT controller_id,claimed_at FROM controllers WHERE scope=?').get(scope));
}

// No schema initialization or filesystem writes on discovery.
function registered(ctx, scope) {
  if (!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_versions'").get()) return null;
  const row = ctx.db.prepare('SELECT manifest FROM delivery_versions WHERE scope=? ORDER BY id DESC LIMIT 1').get(scope);
  return row ? JSON.parse(row.manifest) : null;
}

function pointer(record) {
  const title = record.lang === 'en' ? 'Current delivery' : '当前交付';
  const links = record.files.map(file => {
    const name = file.source.replace(/([\\`*_{}[\]()<>!|])/g, '\\$1');
    const url = file.path.split('/').map(segment => encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29')).join('/');
    return `- [${name}](${url}) · ${file.bytes} B\n  - SHA-256 \`${file.sha256}\` · \`${file.submission_id}\``;
  });
  return [`# ${title}`, '', `${record.version} · ${record.created_at}`, '',
    record.lang === 'en' ? 'Verify the live review status in GoalOS before use.' : '使用前请在 GoalOS 中核对最新验收状态。', '',
    ...links, ''].join('\n');
}

function pointerMatches(dir, record) {
  const names = readdirSync(dir).filter(name => /^current(?:\.md|\.json)?$/i.test(name));
  if (!record) return !names.length;
  return names.length === 1 && names[0] === CURRENT && artifactInTask(dir, CURRENT).sha === digest(pointer(record));
}

function eligible(item, source) {
  if (typeof source !== 'string' || !source || source.includes('\\')) return false;
  const parts = source.split('/');
  if (parts.some(part => !part || part.startsWith('.') || blockedName(part) ||
    /(?:凭据|密钥|私钥|令牌|password|access.token)/i.test(part) ||
    /^(?:experiments?|paused|history|archived?|superseded|(?:在途)?实验(?:版)?|(?:已)?暂停(?:版本)?|历史|已替代|待返修|过程与历史)$/i.test(part))) return false;
  return ![STORE, CURRENT, item.board_file, item.process_file, item.brief_file]
    .some(reserved => reserved && reserved.toLowerCase() === parts[0].toLowerCase());
}

function originalMatches(scope, original) {
  // The Markdown marker is editable. Recompute the submission ID reserved in
  // SQLite before trusting its path or SHA. A board normalizes CRLF to LF.
  const {created_at, post_text, seq, ...fields} = original;
  fields.submission_id = null;
  const text = post_text.slice(0, post_text.lastIndexOf('\n'));
  return [text, text.replaceAll('\n', '\r\n')].some(raw => makeSubmissionId(scope, [fields, raw]) === original.submission_id);
}

function reviews(ctx, item, ids) {
  const { scope } = item;
  const {receipts} = readReturnReceipts(ctx, {scope}, item, {submissionIds: ids});
  const lookup = new Map(receipts.map(row => [row.submission_id, row]));
  return ids.map(submission_id => {
    const receipt = lookup.get(submission_id);
    const original = receipt?.original;
    const review = receipt?.reviews.at(-1);
    const source = original?.artifact_relative_path;
    if (!original || receipt.delivery_state === 'board_write_unknown' || !eligible(item, source) ||
        !/^[0-9a-f]{64}$/.test(original.artifact_sha256) || path.join(item.directory, source) !== original.artifact_path ||
        !originalMatches(scope, original) ||
        review?.review_outcome !== 'accepted' || !['owner', 'controller'].includes(review.sender_role) ||
        review.board_path !== receipt.board_path || review.seq <= original.seq) {
      throw new Error('Every file requires an explicit, current approval for a fingerprinted submission on this task.');
    }
    return {source, submission_id, sha256: original.artifact_sha256, reviewed_at: review.created_at,
      review_sha256: digest(JSON.stringify([review.sender_role, review.sender, review.post_text]))};
  });
}

function approved(ctx, item, files) {
  const proof = reviews(ctx, item, files.map(f => f.submission_id));
  return proof.every((check, i) => Object.keys(check).every(key => check[key] === files[i][key]));
}

function verify(dir, file, name = file.path) {
  if (artifactInTask(dir, name).sha !== file.sha256) throw new Error('Delivery fingerprint mismatch.');
}

export function readCurrent(ctx, {scope}, knownItem) {
  const item = task(ctx, scope, false, knownItem);
  const dir = item.directory;
  const record = registered(ctx, scope);
  const result = record ?? {scope, version: null, files: []};
  const conflict = reason => ({...result, status: 'needs_review', reason});
  try {
    if (!pointerMatches(dir, record)) return conflict('pointer_conflict');
  } catch { return conflict('unverifiable'); }
  if (!record) return {...result, status: 'none'};
  try {
    if (!approved(ctx, item, record.files)) return conflict('review_invalid');
  } catch { return conflict('review_invalid'); }
  try {
    for (const file of record.files) verify(dir, file);
  } catch { return conflict('snapshot_changed'); }
  try {
    for (const file of record.files) verify(dir, file, file.source);
  } catch { return conflict('source_changed'); }
  return {...result, status: 'current'};
}

// A signed work hold and an unresolved dependency are independent signals.
// An accepted earlier edition remains readable even while the next one is held.
export function onHold(ctx, item) {
  const state = item.lifecycle ?? getTaskLifecycle(ctx, item.scope);
  if (!state || state.waiting || ['blocked', 'archived'].includes(state.state)) return true;
  const continuity = item.continuity ?? taskContinuity(item,
    controllerClaims(ctx,item).flatMap(r=>[r.id,r.name,r.engine]));
  return Boolean(continuity.hold);
}

function canPublish(ctx, item, expected) {
  const {scope, directory} = item;
  const current = registered(ctx, scope);
  if (expected !== (current?.version ?? null)) throw new Error('Stale expected_version. Read CURRENT again.');
  if (!pointerMatches(directory, current)) throw new Error('Conflicting CURRENT pointer. Inspect it before publishing.');
  if (onHold(ctx, item)) {
    throw new Error('A blocked, waiting or archived task cannot publish.');
  }
}

export function publishCurrent(ctx, {scope, submission_ids, expected_version}) {
  const item = task(ctx, scope, true);
  const lead = authority(ctx, scope);
  const dir = item.directory;
  if (!Array.isArray(submission_ids) || !submission_ids.length || new Set(submission_ids).size !== submission_ids.length ||
      !submission_ids.every(s => typeof s === 'string' && /^sub_[a-f0-9]{64}$/.test(s))) {
    throw new Error('Provide the complete set of submission IDs without duplicates.');
  }
  canPublish(ctx, item, expected_version);
  const files = reviews(ctx, item, submission_ids);
  if (new Set(files.map(f => f.source.normalize().toLowerCase())).size !== files.length) {
    throw new Error('Ambiguous duplicate delivery path.');
  }
  for (const file of files) verify(dir, file, file.source);
  const version = 'v-' + id();
  const target = `${STORE}/versions/${version}`;
  const record = {scope, version, created_at: new Date().toISOString(), lang: ctx.config.lang, files};
  folder(dir, `${STORE}/versions`);
  mkdirSync(checked(dir, target, true), {mode: 0o700});
  const pending = checked(dir, `${STORE}/.current-${id()}`, true);
  try {
    for (const file of files) {
      file.path = `${target}/${file.source}`;
      folder(dir, path.posix.dirname(file.path));
      const copy = checked(dir, file.path, true);
      copyFileSync(checked(dir, file.source), copy, constants.COPYFILE_EXCL);
      verify(dir, file);
      file.bytes = lstatSync(copy).size;
    }
    writeFileSync(pending, pointer(record), {flag: 'wx', mode: 0o600, flush: true});
    // Serialize publication across controllers. A failed commit after rename leaves a
    // visible conflict, never a silently accepted unregistered set.
    ctx.db.exec('BEGIN IMMEDIATE');
    try {
      const latest = task(ctx, scope, true);
      if (latest.directory !== dir || lead !== authority(ctx, scope)) throw new Error('Delivery controller changed.');
      canPublish(ctx, latest, expected_version);
      if (!approved(ctx, item, files)) throw new Error('Approvals changed while preparing delivery.');
      for (const file of files) verify(dir, file, file.source);
      ctx.db.exec(`CREATE TABLE IF NOT EXISTS delivery_versions (
        id INTEGER PRIMARY KEY, scope TEXT NOT NULL, version TEXT NOT NULL, manifest TEXT NOT NULL,
        archived INTEGER DEFAULT 0, restored INTEGER DEFAULT 0, UNIQUE(scope,version))`);
      ctx.db.prepare('INSERT INTO delivery_versions(scope,version,manifest) VALUES(?,?,?)')
        .run(scope, version, JSON.stringify(record));
      renameSync(pending, checked(dir, CURRENT, true));
      ctx.db.exec('COMMIT');
    } catch (error) {
      ctx.db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    // Only the private staging pointer can be removed here. No delivery or input is deleted.
    rmSync(pending, {force: true});
  }
  return readCurrent(ctx, {scope});
}

export function canPreviewPublished(name) {
  return typeof name === 'string' && /\.(?:md|txt|html?|jsonl?|csv|tsv|ya?ml|xml)$/i.test(name);
}

export function readPublished(ctx, {scope, version, path: name, offset = 0, limit = 4000}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 16000) {
    throw new Error('Use nonnegative character offsets and a page size of 1–16000.');
  }
  const item = task(ctx, scope);
  const current = readCurrent(ctx, {scope}, item);
  const file = current.files.find(f => f.path === name);
  if (current.status !== 'current' || current.version !== version || !file || !canPreviewPublished(name)) {
    throw new Error('Select a verified text file from the current delivery.');
  }
  const filename = checked(item.directory, file.path);
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let position = 0;
  let text = '';
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size !== file.bytes) throw new Error('Delivery changed before preview.');
    const decoder = new TextDecoder('utf-8', {fatal: true});
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    // Bound memory even for large reports. Hash the actual bytes being previewed.
    for (;;) {
      const count = readSync(fd, buffer);
      const chunk = buffer.subarray(0, count);
      hash.update(chunk);
      const value = decoder.decode(chunk, {stream: count > 0});
      if (value.includes('\x00')) throw new Error('Binary content is not previewable.');
      if (position <= offset + limit) {
        for (const character of value) {
          if (position >= offset && position < offset + limit) text += character;
          if (++position > offset + limit) break;
        }
      }
      if (!count) break;
    }
    if (hash.digest('hex') !== file.sha256) throw new Error('Delivery changed while previewing.');
  } finally { closeSync(fd); }
  return {scope, version, path: name, sha256: file.sha256, bytes: file.bytes, text, offset,
    next_offset: position > offset + limit ? offset + limit : null};
}

export function listVersions(ctx, {scope, offset = 0, limit = 10}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('Use a nonnegative offset and a version page size of 1–50.');
  }
  const current = readCurrent(ctx, {scope});
  const total = current.version ? ctx.db.prepare('SELECT count(*) AS n FROM delivery_versions WHERE scope=?').get(scope).n : 0;
  const versions = total ? ctx.db.prepare(
    'SELECT version, manifest, archived, restored FROM delivery_versions WHERE scope=? ORDER BY id DESC LIMIT ? OFFSET ?'
  ).all(scope, limit, offset).map(row => ({
    ...JSON.parse(row.manifest), archived: Boolean(row.archived), restored: Boolean(row.restored),
    status: row.version === current.version ? current.status : 'history',
  })) : [];
  return {scope, version: current.version, status: current.status, reason: current.reason,
    total, offset, next_offset: offset + limit < total ? offset + limit : null, versions};
}

// Limit expansion to the signed length. Hash the decompressed stream on both archive
// and recovery. Never trust archive-internal filenames or write into an original.
async function unpack(archive, file, destination) {
  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, encoding, done) {
      bytes += chunk.length;
      if (bytes > file.bytes) return done(new Error('Archive exceeds the approved size.'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const st = lstatSync(archive);
  if (!st.isFile() || st.nlink !== 1) throw new Error('Expected a regular archive.');
  const sink = destination
    ? createWriteStream(destination, {flags:'wx', mode:0o600})
    : new Writable({write(chunk, encoding, done) { done(); }});
  await pipeline(stream(archive), createGunzip(), meter, sink);
  if (bytes !== file.bytes || hash.digest('hex') !== file.sha256) throw new Error('Archive fingerprint mismatch.');
}

function stream(file) {
  return createReadStream(file, {flags:constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)});
}

async function processHistory(ctx, {scope, version}, restore) {
  const item = task(ctx, scope, true);
  const lead = authority(ctx, scope);
  const dir = item.directory;
  const current = registered(ctx, scope);
  const row = current && typeof version === 'string' && version !== current.version &&
    ctx.db.prepare('SELECT manifest, archived, restored FROM delivery_versions WHERE scope=? AND version=?').get(scope, version);
  if (!row || !pointerMatches(dir, current)) throw new Error('Select a registered historical version.');
  if (restore && !row.archived) throw new Error('No verified archive for this version.');
  const entry = JSON.parse(row.manifest);
  const action = restore ? 'restored' : 'archived';
  if (row[action]) throw new Error('This version was already processed. Existing files are protected.');
  const base = `${STORE}/${restore ? 'restored' : 'archive'}`;
  const target = `${base}/${version}`;
  folder(dir, base);
  const stage = mkdtempSync(checked(dir, base + '/.pending-', true));
  let stored = 0;
  const files = [];
  try {
    for (const file of entry.files) {
      const relative = file.source + (restore ? '' : '.gz');
      folder(stage, path.posix.dirname(relative));
      const output = checked(stage, relative, true);
      if (restore) {
        const archive = checked(dir, `${STORE}/archive/${version}/${file.source}.gz`);
        await unpack(archive, file, output);
        verify(stage, file, relative);
      } else {
        verify(dir, file);
        await pipeline(stream(checked(dir, file.path)), createGzip(), createWriteStream(output, {flags:'wx', mode:0o600}));
        await unpack(output, file);
      }
      stored += lstatSync(output).size;
      files.push({path: `${target}/${relative}`, source: file.source, sha256: file.sha256, bytes: file.bytes});
    }
    ctx.db.exec('BEGIN IMMEDIATE');
    try {
      const latest = task(ctx, scope, true);
      if (lead !== authority(ctx, scope)) throw new Error('Delivery controller changed.');
      const output = checked(dir, target, true);
      if (latest.directory !== dir || exists(output)) throw new Error('Historical destination changed or already exists.');
      renameSync(stage, output);
      ctx.db.prepare(`UPDATE delivery_versions SET ${action}=1 WHERE scope=? AND version=?`).run(scope, version);
      ctx.db.exec('COMMIT');
    } catch (error) {
      ctx.db.exec('ROLLBACK');
      throw error;
    }
  } finally { rmSync(stage, {force: true, recursive: true}); }
  return {scope, version, status: action, files, stored_bytes: stored,
    original_bytes: files.reduce((sum, f) => sum + f.bytes, 0), originals_retained: true};
}

export const archiveVersion = (ctx, args) => processHistory(ctx, args, false);
export const restoreVersion = (ctx, args) => processHistory(ctx, args, true);
