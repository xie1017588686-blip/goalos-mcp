import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PRODUCT = 'GlowOS';
export const FORMAT = 1;
export const DATA_SCHEMA = 2;
export const DEFAULT_VERSION = '1.6.0-local.5';
export const ENTRY = 'bin/glow.mjs';
export const HOOK = 'bin/glow-hook.mjs';
export const CONNECT = 'bin/glow-connect.mjs';
export const CHANNEL = 'release.json';
const MAX_FILE = 16 * 1024 * 1024;
const MAX_TOTAL = 48 * 1024 * 1024;

export function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function releaseVersion(value) {
  if (typeof value !== 'string' || value.length > 60 ||
      !/^\d+\.\d+\.\d+(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i.test(value)) {
    throw Error('版本必须类似 1.3.0-local.1');
  }
  return value;
}

const UNSAFE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)|[\x00-\x1f<>:"|?*\\]|[ .]$/i;
const PRIVATE = /credential|secret|private|password|token|凭据|密钥|令牌|口令|(?:^|[._-])(?:test|fixture|backup|node_modules)(?:$|[._-])|\.local(?:$|\.)/i;
const PAYLOAD = /\.(?:m?js|css|html|json|md|txt|webp|avif|jpe?g|png|svg|ico|woff2?|ttf|otf|wasm)$/i;

export function payloadName(value) {
  if (value === 'LICENSE' || value === 'package.json') return value;
  if (typeof value !== 'string') throw Error('无效的程序文件路径');
  if (/^docs\/glow-[a-z-]+\.md$/.test(value)) return value;
  const parts = value.split('/');
  if (!['src', 'bin', 'skills', 'templates'].includes(parts[0]) ||
      parts.length < 2 || parts.some(part => !part || part.startsWith('.') || UNSAFE.test(part) ||
        PRIVATE.test(part)) || !PAYLOAD.test(parts.at(-1))) {
    throw Error('程序包含不允许的路径 ' + value);
  }
  return value;
}

export function relativeInside(dir, target) {
  const relative = path.relative(path.resolve(dir), path.resolve(target));
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw Error('路径超出发布目录');
  }
  return relative;
}

function checkedPath(dir, relative, directory) {
  const base = path.resolve(dir);
  const stat = fs.lstatSync(base);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('发布目录应是普通目录');
  let target = base;
  const parts = relativeInside(base, path.resolve(base, relative)).split(path.sep);
  for (const [index, segment] of parts.entries()) {
    target = path.join(target, segment);
    const leaf = index === parts.length - 1;
    const info = fs.lstatSync(target);
    const regular = leaf && !directory ? info.isFile() && info.nlink === 1 : info.isDirectory();
    if (!regular || info.isSymbolicLink()) throw Error('发布目录内存在链接或不属于发布包的文件 ' + relative);
  }
  return target;
}

export function plainDirectory(dir, relative) {
  return checkedPath(dir, relative, true);
}

export function plainFile(dir, relative) {
  return checkedPath(dir, relative, false);
}

function readJson(dir, relative, max) {
  const file = plainFile(dir, relative);
  if (fs.statSync(file).size > max) throw Error('发布清单大小异常');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function activeRelease(dir) {
  const value = readJson(dir, CHANNEL, 4096);
  if (value.product !== PRODUCT || value.format !== FORMAT || value.dataSchema !== DATA_SCHEMA) {
    throw Error('GlowOS 发布目录与此启动器不兼容');
  }
  releaseVersion(value.current);
  if (value.previous !== null) releaseVersion(value.previous);
  return value;
}

export function snapshotManifest(version, commit, files) {
  return { product: PRODUCT, format: FORMAT, dataSchema: DATA_SCHEMA, version, commit, files };
}

function checkManifest(dir, version) {
  releaseVersion(version);
  const root = plainDirectory(dir, 'versions/' + version);
  const manifest = readJson(root, 'manifest.json', 256 * 1024);
  if (manifest.product !== PRODUCT || manifest.format !== FORMAT || manifest.version !== version ||
      manifest.dataSchema !== DATA_SCHEMA || !/^[a-f0-9]{40,64}$/.test(manifest.commit ?? '') ||
      !Array.isArray(manifest.files) || manifest.files.length > 1000) {
    throw Error('发布清单不兼容 ' + version);
  }
  const indexed = new Map();
  let total = 0;
  for (const file of manifest.files) {
    const name = payloadName(file.path).toLowerCase();
    if (indexed.has(name) || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE) {
      throw Error('发布清单包含无效文件条目');
    }
    total += file.size;
    indexed.set(name, file);
  }
  if (total > MAX_TOTAL || ![ENTRY, HOOK, CONNECT, 'LICENSE', 'package.json'].every(name => indexed.get(name.toLowerCase())?.path === name)) {
    throw Error('发布清单缺少运行所需文件或超过大小上限');
  }
  return { root, manifest, indexed };
}

function collectFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    const sub = prefix + item.name;
    if (item.isDirectory()) return collectFiles(path.join(dir, item.name), sub + '/');
    if (item.isFile() && !item.isSymbolicLink()) return [sub];
    throw Error('程序包含有额外的链接或文件类型 ' + sub);
  });
}

// The full check covers every payload file on activation and on demand.
// The hook checks its own entry point to keep the per-turn disk cost bounded.
export function checkRelease(dir, version, entryOnly = '') {
  const { root, manifest, indexed } = checkManifest(dir, version);
  const items = entryOnly ? [indexed.get(entryOnly)] : manifest.files;
  if (!entryOnly) {
    const found = collectFiles(root).filter(name => name !== 'manifest.json');
    if (found.length !== indexed.size ||
        found.some(name => indexed.get(name.toLowerCase())?.path !== name)) {
      throw Error('目录内容与发布清单不同 ' + version);
    }
  }
  for (const info of items) {
    const file = plainFile(root, info.path);
    if (fs.statSync(file).size !== info.size || hash(fs.readFileSync(file)) !== info.sha256) {
      throw Error('程序文件校验失败 ' + info.path);
    }
  }
  return { root, manifest };
}

export function newChannel(version) {
  return { product: PRODUCT, format: FORMAT, dataSchema: DATA_SCHEMA,
    current: releaseVersion(version), previous: null };
}

export function writeChannel(dir, state) {
  const destination = path.join(dir, CHANNEL);
  const temp = path.join(dir, '.release-' + randomUUID() + '.tmp');
  const file = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.fsyncSync(file);
  } finally {
    fs.closeSync(file);
  }
  try { fs.renameSync(temp, destination); }
  catch (error) { fs.unlinkSync(temp); throw error; }
}

export function withReleaseLock(dir, work) {
  const lock = path.join(dir, '.release-lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('另一项发布操作正在进行。确认发布进程退出后检查 .release-lock。');
    throw error;
  }
  try {
    fs.writeFileSync(fd, String(process.pid));
    return work();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

export function switchRelease(dir, requested, rollback = false) {
  return withReleaseLock(dir, () => {
    const state = activeRelease(dir);
    const next = rollback ? state.previous : requested;
    if (!next) throw Error('当前没有可回退的版本');
    checkRelease(dir, next);
    if (next === state.current) return state;
    const updated = { ...state, current: next, previous: state.current };
    writeChannel(dir, updated);
    return updated;
  });
}
