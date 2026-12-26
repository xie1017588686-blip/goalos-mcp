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
import { bundleReview, checkBundle, occupiedLegacySlot, workspaceReleaseRoute } from './workspace-release.mjs';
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
    const pending = bundleReview(ctx, scope);
    if (pending) return {...conflict('release_pending_recovery'), recovery_submission_id:pending.submission_id};
    if (record && occupiedLegacySlot(ctx, item)) return conflict('official_slot_conflict');
    if (!pointerMatches(dir, record)) return conflict('pointer_conflict');
  } catch { return conflict('unverifiable'); }
  if (!record) return {...result, status: 'none'};
  try {
    if (!publishedProof(ctx, item, record)) return conflict('review_invalid');
  } catch { return conflict('review_invalid'); }
  try {
    checkFiles(item, record, true);
  } catch { return conflict('snapshot_changed'); }
  try {
    checkFiles(item, record, false);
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

// For a v1 task the worker signs the complete manifest via the same
// submission ID as the entry. Neither a typed verdict nor a copied marker
// can authorize any extra files. One board verdict covers all listed bytes.
function signedBundle(ctx, item, row, requireReview) {
  const plan = JSON.parse(row.plan);
  const submission_id = row.submission_id;
  const [receipt] = readReturnReceipts(ctx, {scope:item.scope, submission_id}, item).receipts;
  const original = receipt?.original;
  const review = receipt?.reviews.at(-1);
  const entry = plan.files.find(file => file.path === plan.entry);
  if (!entry || !original || receipt.delivery_state === 'board_write_unknown' ||
      !originalMatches(item.scope, original) || original.workspace_release?.bundle !== plan.source ||
      original.workspace_release.expected_version !== plan.expected_version ||
      original.workspace_release.entry !== plan.entry || original.workspace_release.sha256 !== plan.sha256 ||
      original.artifact_relative_path !== plan.source + '/' + plan.entry ||
      path.join(item.directory, original.artifact_relative_path) !== original.artifact_path ||
      original.artifact_sha256 !== entry.sha256 || digest(JSON.stringify(plan.files)) !== plan.sha256) {
    throw new Error('Bundle approval requires the original signed submission.');
  }
  if (!requireReview) return {plan, reviews:receipt.reviews};
  if (!row.approval_key || review?.workspace_release_approval !== row.approval_key ||
      !review.workspace_release_reviewer || review.review_outcome !== 'accepted' ||
      !['owner','controller'].includes(review.sender_role) || review.board_path !== receipt.board_path ||
      review.seq <= original.seq) throw new Error('Bundle approval is no longer current.');
  const proof = {submission_id, reviewed_at:review.created_at,
    review_sha256:digest(JSON.stringify([review.sender_role, review.sender, review.post_text,
      review.workspace_release_reviewer, row.approval_key]))};
  const {files, ...meta} = plan;
  return {
    bundle:{...meta, submission_id, reviewer:review.workspace_release_reviewer, approved_at:review.created_at},
    files:files.map(file => ({source:plan.source + '/' + file.path, sha256:file.sha256, ...proof})),
  };
}

function publishedProof(ctx, item, record) {
  if (!record.bundle) return approved(ctx, item, record.files);
  const row = bundleReview(ctx, item.scope, record.bundle.submission_id);
  if (row?.state !== 'published' && row?.state !== 'prepared') return false;
  const proof = signedBundle(ctx, item, row, true);
  return JSON.stringify(proof.bundle) === JSON.stringify(record.bundle) &&
    proof.files.length === record.files.length &&
    proof.files.every((file, i) => Object.keys(file).every(key => file[key] === record.files[i][key]));
}

function checkFiles(item, record, frozen) {
  if (record.bundle) {
    const dir = frozen ? STORE + '/versions/' + record.version + '/' : '';
    checkBundle(item, dir + record.bundle.source, record.bundle);
  } else {
    for (const file of record.files) verify(item.directory, file, frozen ? file.path : file.source);
  }
}

function locked(ctx, operation) {
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    ctx.db.exec('COMMIT');
    return result;
  } catch (error) {
    if (ctx.db.isTransaction) ctx.db.exec('ROLLBACK');
    throw error;
  }
}

// Record the intent before appending the durable board verdict. On retry,
// a matching verdict is reused. Only delivery_versions can make it current.
export function approveWorkspaceBundle(ctx, item, submission_id, controller, appendReview) {
  const {scope} = item;
  if (!bundleReview(ctx, scope, submission_id)) return null;
  const lead = authority(ctx, scope);
  const prepared = locked(ctx, () => {
    if (lead !== authority(ctx, scope) || JSON.parse(lead).controller_id !== controller) throw new Error('Delivery controller changed.');
    const latest = task(ctx, scope, true);
    const row = bundleReview(ctx, scope, submission_id);
    const current = registered(ctx, scope);
    if (row.state === 'published') {
      const active = current?.bundle?.submission_id === submission_id;
      if (active && readCurrent(ctx, {scope}, latest).status !== 'current') {
        throw new Error('Current approval changed. Submit a new signed revision.');
      }
      return {done:true, state:active ? 'current' : 'retired'};
    }
    if (latest.directory !== item.directory || !workspaceReleaseRoute(ctx.config, latest)) {
      throw new Error('Workspace release is no longer authorized.');
    }
    const {plan} = signedBundle(ctx, latest, row, false);
    checkBundle(latest, plan.source, plan);
    if (row.state === 'candidate') {
      const expected = plan.expected_version;
      canPublish(ctx, latest, expected);
      ctx.db.prepare("UPDATE workspace_bundle_reviews SET state='prepared',expected_version=?,approval_key=? WHERE submission_id=?")
        .run(expected, randomUUID(), submission_id);
    }
    return bundleReview(ctx, scope, submission_id);
  });
  if (prepared.done) return prepared;
  locked(ctx, () => {
    const latest = task(ctx, scope, true);
    if (latest.directory !== item.directory || lead !== authority(ctx, scope)) throw new Error('Delivery task or controller changed.');
    canPublish(ctx, latest, prepared.expected_version, prepared);
    const {plan, reviews} = signedBundle(ctx, latest, prepared, false);
    checkBundle(latest, plan.source, plan);
    if (!reviews.some(r => r.workspace_release_approval === prepared.approval_key)) {
      appendReview(prepared.approval_key);
    }
    signedBundle(ctx, latest, prepared, true);
  });
  const result = publishSet(ctx, {scope, submission_ids:[submission_id], expected_version:prepared.expected_version}, prepared, lead);
  if (result.status !== 'current') throw new Error('Publication requires verification: ' + result.reason);
  return {state:'current', version:result.version, path:STORE + '/versions/' + result.version + '/' + result.bundle.source,
    entry:result.bundle.entry, sha256:result.bundle.sha256};
}

// An interrupted rename is recoverable only if its exact, previously
// journaled pointer is still present. Never overwrite unfamiliar bytes.
export function cancelWorkspaceApproval(ctx, item, submission_id) {
  const {scope, directory} = item;
  if (bundleReview(ctx, scope, submission_id)?.state !== 'prepared') return;
  locked(ctx, () => {
    const latest = task(ctx, scope, true);
    const pending = bundleReview(ctx, scope, submission_id);
    if (pending?.state !== 'prepared') return;
    if (latest.directory !== directory || !workspaceReleaseRoute(ctx.config, latest)) {
      throw new Error('Workspace release is no longer authorized.');
    }
    const current = registered(ctx, scope);
    if ((current?.version ?? null) !== pending.expected_version) throw new Error('Delivery changed before rollback.');
    if (!pointerMatches(directory, current)) {
      if (!pending.staged_manifest || !pointerMatches(directory, JSON.parse(pending.staged_manifest))) {
        throw new Error('Conflicting CURRENT pointer. Inspect it before rollback.');
      }
      const target = checked(directory, CURRENT, true);
      const held = checked(directory, STORE + '/.rollback-' + id(), true);
      if (current) {
        writeFileSync(held, pointer(current), {flag:'wx', mode:0o600, flush:true});
        renameSync(held, target);
      } else {
        renameSync(target, held);
      }
    }
    ctx.db.prepare("UPDATE workspace_bundle_reviews SET state='candidate',approval_key=NULL,expected_version=NULL,staged_manifest=NULL WHERE submission_id=?")
      .run(submission_id);
  });
}

function canPublish(ctx, item, expected, prepared = null) {
  const {scope, directory} = item;
  const current = registered(ctx, scope);
  if (expected !== (current?.version ?? null)) throw new Error('Stale expected_version. Read CURRENT again.');
  const pending = bundleReview(ctx, scope);
  if (pending || prepared) {
    if (!prepared || pending?.approval_key !== prepared.approval_key || pending.submission_id !== prepared.submission_id ||
        !workspaceReleaseRoute(ctx.config, item)) throw new Error('A prior release is pending recovery or authorization.');
  }
  if (occupiedLegacySlot(ctx, item)) throw new Error('Conflicting legacy official slot. Inspect it before publishing.');
  if (!pointerMatches(directory, current) &&
      !(pending?.staged_manifest && pointerMatches(directory, JSON.parse(pending.staged_manifest)))) {
    throw new Error('Conflicting CURRENT pointer. Inspect it before publishing.');
  }
  if (onHold(ctx, item)) throw new Error('A blocked, waiting or archived task cannot publish.');
}

export function publishCurrent(ctx, args) {
  // A caller cannot request the internal bundle path via delivery_update.
  return publishSet(ctx, args, null);
}

function publishSet(ctx, {scope, submission_ids, expected_version}, prepared, expectedLead) {
  const item = task(ctx, scope, true);
  const lead = authority(ctx, scope);
  if (expectedLead && expectedLead !== lead) throw new Error('Delivery controller changed.');
  const dir = item.directory;
  if (!Array.isArray(submission_ids) || !submission_ids.length || new Set(submission_ids).size !== submission_ids.length ||
      !submission_ids.every(s => typeof s === 'string' && /^sub_[a-f0-9]{64}$/.test(s))) {
    throw new Error('Provide the complete set of submission IDs without duplicates.');
  }
  canPublish(ctx, item, expected_version, prepared);
  const {bundle, files} = prepared ? signedBundle(ctx, item, prepared, true) : {files:reviews(ctx, item, submission_ids)};
  if (new Set(files.map(f => f.source.normalize().toLowerCase())).size !== files.length) {
    throw new Error('Ambiguous duplicate delivery path.');
  }
  const staged = prepared?.staged_manifest;
  const record = staged ? JSON.parse(staged) : {scope, version:'v-' + id(), created_at:new Date().toISOString(),
    lang:ctx.config.lang, files, ...(bundle && {bundle})};
  const version = record.version;
  const target = STORE + '/versions/' + version;
  checkFiles(item, record, false);
  if (!staged) {
    folder(dir, STORE + '/versions');
    mkdirSync(checked(dir, target, true), {mode:0o700});
    for (const file of files) {
      file.path = target + '/' + file.source;
      folder(dir, path.posix.dirname(file.path));
      const copy = checked(dir, file.path, true);
      copyFileSync(checked(dir, file.source), copy, constants.COPYFILE_EXCL);
      verify(dir, file);
      file.bytes = lstatSync(copy).size;
    }
    if (prepared) {
      // Persist the exact snapshot before replacing CURRENT. The same
      // review can resume after a crash on either side of the rename.
      const saved = ctx.db.prepare("UPDATE workspace_bundle_reviews SET staged_manifest=? WHERE submission_id=? AND state='prepared' AND approval_key=? AND staged_manifest IS NULL")
        .run(JSON.stringify(record), prepared.submission_id, prepared.approval_key);
      if (!saved.changes) throw new Error('Another approval attempt changed this release.');
    }
  }
  const pending = checked(dir, STORE + '/.current-' + id(), true);
  try {
    writeFileSync(pending, pointer(record), {flag:'wx', mode:0o600, flush:true});
    locked(ctx, () => {
      const latest = task(ctx, scope, true);
      if (latest.directory !== dir || lead !== authority(ctx, scope)) throw new Error('Delivery controller changed.');
      canPublish(ctx, latest, expected_version, prepared);
      if (!publishedProof(ctx, latest, record)) throw new Error('Approvals changed while preparing delivery.');
      checkFiles(latest, record, false);
      checkFiles(latest, record, true);
      ctx.db.exec("CREATE TABLE IF NOT EXISTS delivery_versions (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, version TEXT NOT NULL, manifest TEXT NOT NULL, archived INTEGER DEFAULT 0, restored INTEGER DEFAULT 0, UNIQUE(scope,version))");
      ctx.db.prepare('INSERT INTO delivery_versions(scope,version,manifest) VALUES(?,?,?)')
        .run(scope, version, JSON.stringify(record));
      if (prepared) {
        ctx.db.prepare("UPDATE workspace_bundle_reviews SET state='published',staged_manifest=NULL WHERE submission_id=?")
          .run(prepared.submission_id);
      }
      renameSync(pending, checked(dir, CURRENT, true));
    });
  } finally {
    // Only the private staging pointer can be removed here. No delivery or input is deleted.
    rmSync(pending, {force:true});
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
    ...(current.recovery_submission_id && {recovery_submission_id:current.recovery_submission_id}),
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
