import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, createReadStream, fstatSync, linkSync, lstatSync, mkdirSync,
  openSync, opendirSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { isPathInside } from '../config.mjs';

export const TEXT_LIMIT = 512 * 1024;
const RAW_LIMIT = 20 * 1024 * 1024;
const MARKDOWN_LIMIT = 64 * 1024;
const BLOCKED = /^(?:\.git|node_modules|\.env.*|.*\.(?:key|pem|dpapi)|.*(?:secret|credential).*|auth\.json|id_rsa.*|id_ed25519.*)$/i;
const CHECKBOX = /^(\s*(?:[-*]|\d+\.)\s+\[)([ xX])(\].*)$/;
const SECTION_ID = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const WRITABLE = /\.(?:md|json)$/i;
const DEVICES = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/i;
const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.json': 'application/json',
  '.md': 'text/plain', '.txt': 'text/plain', '.log': 'text/plain',
};

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function blockedName(name) {
  return BLOCKED.test(name) || /[:\x00-\x1f]|[. ]$/.test(name) ||
    (process.platform === 'win32' && DEVICES.test(name));
}

function hasBlockedSegment(file) {
  return file.slice(path.parse(file).root.length).split(/[\\/]/).some(blockedName);
}

export function securePath(roots, candidate, { write = false } = {}) {
  if (hasBlockedSegment(candidate)) fail(403, 'Forbidden path.');
  const root = roots.find(base => isPathInside(base, candidate));
  if (!root) fail(403, 'Path is outside the allowed roots.');
  if (write && lstatSync(root).isSymbolicLink()) fail(403, 'Symbolic links are blocked.');
  const realRoot = realpathSync(root);
  if (write && path.relative(root, realRoot)) fail(403, 'Symbolic links are blocked.');
  let target = realRoot;
  const segments = path.relative(root, candidate).split(path.sep).filter(Boolean);
  for (let index = 0; index < segments.length; index++) {
    const next = path.join(target, segments[index]);
    const entry = lstatSync(next, { throwIfNoEntry: !write });
    if (entry?.isSymbolicLink()) fail(403, 'Symbolic links are blocked.');
    if (!entry) {
      const parent = realpathSync(target);
      if (!isPathInside(realRoot, parent) || hasBlockedSegment(parent)) fail(403, 'Forbidden path.');
      return path.join(parent, ...segments.slice(index));
    }
    target = next;
  }
  const real = realpathSync(target);
  if (!isPathInside(realRoot, real) || hasBlockedSegment(real)) {
    fail(403, 'Forbidden path.');
  }
  return real;
}

function projectRoots(config, project) {
  return [project.root, ...project.allowedCwds, path.resolve(config.runtimeRoot, 'projects', project.id)];
}

function getProject(config, id) {
  if (typeof id !== 'string' || !Object.hasOwn(config.projects, id)) fail(404, 'Project not found.');
  return config.projects[id];
}

function workspacePath(config, { project: id, section = '', path: input = '' }, reading, write = false) {
  const project = getProject(config, id);
  const roots = projectRoots(config, project);
  if (typeof input !== 'string' || typeof section !== 'string') fail(400, 'Invalid file path or section.');
  const rel = input.replaceAll('\\', '/');
  if (write && (section === '@runtime' || rel.split('/').includes('..'))) fail(403, 'Forbidden path.');
  if (path.posix.isAbsolute(rel) || rel.split('/').some(name => name !== '..' && name !== '.' && blockedName(name))) {
    fail(403, 'Forbidden path.');
  }

  let base = project.root;
  let overview;
  if (section === '@overview') {
    overview = project.overview ?? project.docs;
    if (!overview) fail(404, 'No overview configured.');
    base = roots.find(root => isPathInside(root, overview));
    if (!base) fail(403, 'Overview is outside the allowed roots.');
  } else if (section === '@runtime') {
    base = roots.at(-1);
  } else if (/^@cwd-\d+$/.test(section)) {
    base = project.allowedCwds[Number(section.slice(5))];
    if (!base) fail(404, 'Folder not found.');
  } else if (section) {
    base = project.sections?.find(item => item.id === section)?.path;
    if (!base) fail(404, 'Section not found.');
  }
  const candidate = reading && !rel && overview ? overview : path.resolve(base, rel);
  if (!isPathInside(base, candidate)) fail(403, 'Path escapes the selected folder.');
  // Runtime project directories are validated beneath the configured runtime root.
  const boundaries = !write && base === roots.at(-1) ? [config.runtimeRoot] : roots.slice(0, -1);
  return { real: securePath(boundaries, candidate, { write }), relative: path.relative(base, candidate).split(path.sep).join('/'), candidate };
}

function openRegular(file, limit = Infinity) {
  const expected = lstatSync(file);
  if (!expected.isFile()) fail(404, 'File not found.');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(404, 'File not found.');
    if (stat.dev !== expected.dev || stat.ino !== expected.ino) fail(403, 'File changed during preview.');
    if (stat.size > limit) fail(413, 'File exceeds the preview size limit.');
    return { fd, size: stat.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function fileBytes(file, limit = TEXT_LIMIT) {
  const { fd, size } = openRegular(file, limit);
  try {
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, bytes, offset, size - offset);
      if (!count) fail(409, 'File changed during preview.');
      offset += count;
    }
    if (fstatSync(fd).size !== size) fail(409, 'File changed during preview.');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function fileText(file, limit = TEXT_LIMIT, range) {
  const { fd, size } = openRegular(file, range ? Infinity : limit);
  try {
    const bytes = Buffer.alloc(Math.min(size, limit));
    const offset = range === 'tail' ? Math.max(0, size - limit) : 0;
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, offset + length);
      if (!count) break;
      length += count;
    }
    const start = offset ? Math.max(0, bytes.subarray(0, length).indexOf(10) + 1) : 0;
    return bytes.toString('utf8', start, length);
  } finally {
    closeSync(fd);
  }
}

export function streamFile(res, file, limit = RAW_LIMIT) {
  const { fd, size } = openRegular(file, limit);
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': size,
    'Content-Security-Policy': "sandbox; default-src 'none'",
    ...(type === 'application/octet-stream' && { 'Content-Disposition': 'attachment' }),
  });
  if (!size) { closeSync(fd); res.end(); return; }
  const stream = createReadStream(file, { fd, start: 0, end: size - 1 });
  stream.on('error', error => res.destroy(error));
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

export function files(config, params, reading) {
  const request = Object.fromEntries(params);
  const { real, relative, candidate } = workspacePath(config, request, reading);
  let editable = false;
  if (!reading || WRITABLE.test(relative)) {
    try {
      workspacePath(config, request, reading, true);
      editable = true;
    } catch { /* Preview-only path. */ }
  }
  if (reading && params.get('raw') === '1') return { raw: real };
  if (reading) {
    const text = fileText(real);
    return { path: relative, absolute_path: candidate, text, editable, ...(editable && { version: fileVersion(real, text) }),
      ...(/\.md$/i.test(relative) && markdownInfo(text, path.basename(relative))) };
  }
  if (!lstatSync(real).isDirectory()) fail(404, 'Folder not found.');
  const entries = readdirSync(real, { withFileTypes: true })
    .filter(item => !blockedName(item.name) && (item.isFile() || item.isDirectory()))
    .map(item => {
      if (item.isDirectory()) return { name: item.name, type: 'directory' };
      return { name: item.name, type: 'file', ...(/\.md$/i.test(item.name) && markdownFileInfo(real, item.name)) };
    })
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { path: relative, entries, editable };
}

function plainText(line) {
  return line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '').replace(/\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_|`([^`]+)`/g,
      (_match, ...parts) => parts.slice(0, 5).find(part => part !== undefined))
    .trim().replace(/\s+/g, ' ');
}

function checklistProgress(done, total) {
  return { done, total, pct: total ? Math.round(done * 100 / total) : 0 };
}

function markdownInfo(text, fallback) {
  let title;
  let excerpt;
  let done = 0;
  let total = 0;
  let fence;
  let inComment = false;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (fence || !line.trim()) continue;
    if (inComment || /^\s*<!--/.test(line)) {
      inComment = !line.includes('-->');
      continue;
    }
    const item = line.match(CHECKBOX);
    if (item) {
      total++;
      if (item[2] !== ' ') done++;
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (heading) {
      if (heading[1] === '#' && !title) title = plainText(heading[2].replace(/\s+#+\s*$/, ''));
      continue;
    }
    if (!excerpt && !/^\s*(?:[-+*]\s|\d+\.\s|>|\||<|(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(line)) {
      excerpt = plainText(line).slice(0, 120);
    }
  }
  return { title: title || fallback, excerpt: excerpt ?? '', ...(total && { progress: checklistProgress(done, total) }) };
}

function markdownFileInfo(directory, name) {
  try {
    return markdownInfo(fileText(path.join(directory, name), MARKDOWN_LIMIT, 'head'), name);
  } catch { return { title: name, excerpt: '' }; }
}

function atomicText(file, content, create = false) {
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) fail(403, 'Symbolic links are blocked.');
  if (create && existing) fail(409, 'File already exists.');
  if (existing && !existing.isFile()) fail(403, 'Target is not a regular file.');
  const temp = path.join(path.dirname(file), `.goalos-write-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'wx', existing ? existing.mode & 0o777 : 0o666);
  try {
    try { writeFileSync(fd, content, 'utf8'); }
    finally { closeSync(fd); }
    // A hard link publishes the complete file without replacing a concurrent creation.
    if (create) linkSync(temp, file);
    else renameSync(temp, file);
  } catch (error) {
    if (error.code === 'EEXIST' && create) fail(409, 'File already exists.');
    throw error;
  } finally {
    try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function writablePath(config, body, extension) {
  const { real } = workspacePath(config, body, true, true);
  if (!extension.test(real)) fail(403, 'File type is not writable.');
  return real;
}

function fileVersion(file, content) {
  return createHash('sha256').update(file).update('\0').update(content).digest('hex');
}

function checkVersion(file, content, version) {
  if (version !== undefined && version !== fileVersion(file, content)) fail(409, 'File changed since it was opened.');
}

export function writeDocument(config, body) {
  const { content, create = false, version } = body;
  if (typeof content !== 'string' || typeof create !== 'boolean') fail(400, 'Invalid content or create flag.');
  if (Buffer.byteLength(content, 'utf8') > TEXT_LIMIT) fail(413, 'File exceeds the editing size limit.');
  const file = writablePath(config, body, WRITABLE);
  if (!create && version !== undefined) checkVersion(file, fileText(file), version);
  mkdirSync(path.dirname(file), { recursive: true });
  atomicText(writablePath(config, body, WRITABLE), content, create);
  return { ok: true };
}

export function toggleCheckbox(config, body) {
  const { line_index: index, checked } = body;
  if (!Number.isSafeInteger(index) || index < 0 || typeof checked !== 'boolean') fail(400, 'Invalid checkbox update.');
  const file = writablePath(config, body, /\.md$/i);
  const text = fileText(file);
  checkVersion(file, text, body.version);
  const lines = text.split(/(\r?\n)/);
  const original = lines[index * 2];
  const bom = index === 0 && original?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const item = original?.slice(bom.length).match(CHECKBOX);
  if (!item) fail(409, 'The selected line is no longer a checklist item.');
  lines[index * 2] = bom + item[1] + (checked ? 'x' : ' ') + item[3];
  const content = lines.join('');
  if (lines[index * 2] !== original) {
    atomicText(writablePath(config, body, /\.md$/i), content);
  }
  return { ok: true, content, progress: markdownInfo(content).progress ?? checklistProgress(0, 0),
    ...(body.version !== undefined && { version: fileVersion(file, content) }) };
}

export function updateSections(config, { project: id, sections }) {
  const project = getProject(config, id);
  if (!Array.isArray(sections)) fail(400, 'Sections must be an array.');
  const roots = [project.root, ...project.allowedCwds];
  const ids = new Set();
  const directories = [];
  const updated = sections.map(section => {
    const { id, label, view, path: folder, createDir = false } = section ?? {};
    if (typeof id !== 'string' || !SECTION_ID.test(id) || ids.has(id) ||
        typeof label !== 'string' || !label.trim() || !['files', 'gallery'].includes(view) ||
        typeof folder !== 'string' || !folder.trim() || typeof createDir !== 'boolean') {
      fail(400, 'Invalid or duplicate section.');
    }
    ids.add(id);
    if (folder.split(/[\\/]/).includes('..')) fail(403, 'Forbidden path.');
    const target = path.resolve(project.root, folder);
    const boundaries = roots.filter(root => path.relative(root, target) !== '');
    const real = securePath(boundaries, target, { write: true });
    const stat = lstatSync(real, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) fail(400, 'Section must point to a directory.');
    if (!stat && createDir) {
      if (!isPathInside(project.root, target)) fail(403, 'New sections must be created inside the project root.');
      directories.push(target);
    }
    return { id, label: label.trim(), path: target, view };
  });

  const configFile = config.configPath;
  let raw;
  if (configFile && lstatSync(configFile, { throwIfNoEntry: false })) {
    raw = JSON.parse(fileText(configFile, Infinity).replace(/^\uFEFF/, ''));
    if (!Object.hasOwn(raw.projects ?? {}, id)) fail(409, 'Project is missing from the config file.');
    raw.projects[id].sections = updated.map(section => ({ ...section,
      path: (path.relative(config.workspaceRoot, section.path) || '.').split(path.sep).join('/'),
    }));
  }
  for (const directory of directories) {
    mkdirSync(securePath([project.root], directory, { write: true }), { recursive: true });
  }
  if (raw) atomicText(configFile, JSON.stringify(raw, null, 2) + '\n');
  project.sections = updated;
  return { ok: true, sections: updated };
}

const progressCache = new WeakMap();
export function projectProgress(project) {
  const cached = progressCache.get(project);
  if (cached && cached.sections === project.sections && cached.until > Date.now()) return cached.progress;
  const roots = [project.root, ...project.allowedCwds];
  const pending = (project.sections ?? []).map(section => section.path);
  const seen = new Set();
  let done = 0;
  let total = 0;
  let budget = 2000;
  let documents = 0;
  while (pending.length && budget > 0 && documents < 200) {
    let directory;
    try {
      budget--;
      const real = securePath(roots, pending.pop());
      if (seen.has(real)) continue;
      seen.add(real);
      directory = opendirSync(real);
      while (budget > 0 && documents < 200) {
        const item = directory.readSync();
        if (!item) break;
        budget--;
        if (blockedName(item.name)) continue;
        if (item.isDirectory()) pending.push(path.join(real, item.name));
        else if (item.isFile() && /\.md$/i.test(item.name)) {
          documents++;
          const progress = markdownFileInfo(real, item.name).progress;
          done += progress?.done ?? 0;
          total += progress?.total ?? 0;
        }
      }
    } catch { /* A section may not exist yet. */ }
    finally { directory?.closeSync(); }
  }
  const progress = checklistProgress(done, total);
  progressCache.set(project, { sections: project.sections, until: Date.now() + 1000, progress });
  return progress;
}

export function invalidateProgress(project) {
  progressCache.delete(project);
}

export function workerProgress(config, worker, now) {
  const elapsed_sec = Math.max(0, Math.floor(((worker.ended_at ? Date.parse(worker.ended_at) : now) -
    Date.parse(worker.started_at)) / 1000)) || 0;
  let latest_line = '';
  try {
    const project = getProject(config, worker.scope.split('/')[0]);
    const runtime = config.runtimeRoot;
    const log = path.resolve(worker.log_path);
    if (isPathInside(path.join(runtime, 'projects', project.id, 'logs'), log)) {
      const lines = fileText(securePath([runtime], log), 8 * 1024, 'tail').split(/[\r\n]+/);
      latest_line = lines.reverse().map(line => stripVTControlCharacters(line).trim()).find(line =>
        /[\p{L}\p{N}]/u.test(line) && !/^(?:\[goalos-mcp\]|session\s*id\s*[:=]|会话\s*(?:id|编号)\s*[:=：])/i.test(line))?.slice(0, 140) ?? '';
    }
  } catch { /* Queued workers may have no log, and cleanup may move finished logs. */ }
  return { elapsed_sec, latest_line };
}

