import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  activeRelease, checkRelease, CONNECT, DEFAULT_VERSION, ENTRY, hash, HOOK, newChannel, payloadName,
  plainDirectory, relativeInside, releaseVersion, snapshotManifest, withReleaseLock, writeChannel,
} from './desktop/release.mjs';

const SOURCE = fileURLToPath(new URL('../', import.meta.url));
const LIMIT = 48 * 1024 * 1024;
const CONNECT_SOURCE = 'scripts/desktop/connect.mjs';
const ASSETS = new Map([
  ['scripts/glow-launch.mjs', 'launch.mjs'],
  ['scripts/desktop/release.mjs', 'desktop/release.mjs'],
  ['scripts/desktop/GlowHook.ps1', 'desktop/GlowHook.ps1'],
  ['scripts/desktop/ConnectLauncher.mjs', 'connect.mjs'],
  ['scripts/desktop/Quickstart.md', '使用 GlowOS.md'],
  ['scripts/desktop/Open.vbs', '打开 GlowOS.vbs'],
]);

function gitBuffer(repo, args, input) {
  return execFileSync('git', args, {
    cwd: repo, input, maxBuffer: LIMIT + 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function committedFiles(repo) {
  const commit = gitBuffer(repo, ['rev-parse', '--verify', 'HEAD']).toString().trim();
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw Error('无法确定发布提交');
  const tree = gitBuffer(repo, ['ls-tree', '-r', '-z', commit, '--',
    'src', 'bin', 'skills', 'templates', 'LICENSE', 'package.json', 'docs', CONNECT_SOURCE, ...ASSETS.keys()]);
  const files = new Map();
  const folded = new Set();
  for (const line of tree.toString('utf8').split('\0').filter(Boolean)) {
    const match = /^(\d+) ([a-z]+) ([a-f0-9]+)\t([^\0]+)$/.exec(line);
    if (!match) throw Error('无法读取 Git 提交中的文件路径');
    const [, mode, type, ref, name] = match;
    if (name.startsWith('docs/') && !/^docs\/glow-[a-z-]+\.md$/.test(name)) continue;
    if (!ASSETS.has(name) && name !== CONNECT_SOURCE) payloadName(name);
    if (!['100644', '100755'].includes(mode) || type !== 'blob' || folded.has(name.toLowerCase())) {
      throw Error('发布提交包含链接、子模块或重名 ' + name);
    }
    folded.add(name.toLowerCase());
    files.set(name, { ref });
  }
  const needed = [ENTRY, HOOK, CONNECT_SOURCE, 'LICENSE', 'package.json', ...ASSETS.keys()];
  const absent = needed.filter(name => !files.has(name));
  if (absent.length) throw Error('先提交发布所需文件 ' + absent.join(', '));
  const data = gitBuffer(repo, ['cat-file', '--batch'], [...files.values()].map(value => value.ref).join('\n') + '\n');
  if (data.length > LIMIT) throw Error('发布内容超过 48 MiB');
  let offset = 0;
  for (const [name, file] of files) {
    const end = data.indexOf(10, offset);
    const header = end < 0 ? [] : data.toString('ascii', offset, end).split(' ');
    const size = Number(header[2]);
    if (header[0] !== file.ref || header[1] !== 'blob' || !Number.isInteger(size) || size < 0 ||
        size > 16 * 1024 * 1024 || data[end + 1 + size] !== 10) {
      throw Error('Git 程序文件无法读取或过大 ' + name);
    }
    file.bytes = data.subarray(end + 1, end + 1 + size);
    offset = end + size + 2;
  }
  if (offset !== data.length) throw Error('程序内容读取不完整');
  return { commit, files };
}

function place(dir, name, bytes) {
  const file = path.resolve(dir, name);
  relativeInside(dir, file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes, { flag: 'wx' });
}

function writePayload(dir, source, version) {
  const files = [];
  for (const [name, file] of source.files) {
    if (ASSETS.has(name)) continue;
    const target = name === CONNECT_SOURCE ? CONNECT : name;
    place(dir, target, file.bytes);
    files.push({ path: target, size: file.bytes.length, sha256: hash(file.bytes) });
  }
  place(dir, 'manifest.json', JSON.stringify(snapshotManifest(version, source.commit, files), null, 2) + '\n');
}

function writeLauncher(dir, source) {
  for (const [name, target] of ASSETS) {
    const { bytes } = source.files.get(name);
    // Windows Script Host recognizes a UTF-16 BOM when running from Explorer.
    place(dir, target, name.endsWith('.vbs') ? Buffer.from('\uFEFF' + bytes.toString('utf8'), 'utf16le') : bytes);
  }
}

function regularEmpty(dir) {
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  return !info || (info.isDirectory() && !info.isSymbolicLink() && fs.readdirSync(dir).length === 0);
}

function stagedIn(parent, build) {
  const dir = fs.mkdtempSync(path.join(parent, '.glow-build-'));
  relativeInside(parent, dir);
  try { return build(dir); }
  finally {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() &&
        !fs.lstatSync(dir).isSymbolicLink() &&
        path.dirname(fs.realpathSync(dir)) === fs.realpathSync(parent)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function initialize(out, source, version) {
  const parent = path.dirname(out);
  fs.mkdirSync(parent, { recursive: true });
  return stagedIn(parent, staging => {
    writePayload(path.join(staging, 'versions', version), source, version);
    checkRelease(staging, version);
    writeLauncher(staging, source);
    writeChannel(staging, newChannel(version));
    if (!regularEmpty(out)) throw Error('目标目录已被使用');
    const created = fs.existsSync(out);
    if (created) fs.rmdirSync(out);
    try { fs.renameSync(staging, out); }
    catch (error) {
      if (created && !fs.existsSync(out)) fs.mkdirSync(out);
      throw error;
    }
    return { active: true };
  });
}

function addVersion(out, source, version) {
  activeRelease(out);
  return withReleaseLock(out, () => {
    const current = activeRelease(out).current;
    const versions = plainDirectory(out, 'versions');
    const target = path.join(versions, version);
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw Error('版本已存在，请使用新的版本号');
    return stagedIn(versions, staging => {
      const payload = path.join(staging, 'versions', version);
      writePayload(payload, source, version);
      checkRelease(staging, version);
      fs.renameSync(payload, target);
      return { active: false, current };
    });
  });
}

export function buildRelease({ source = SOURCE, out, version = DEFAULT_VERSION }) {
  if (!out || typeof out !== 'string') throw Error('使用 --out 指定发布目录');
  const target = path.resolve(out);
  const repository = path.resolve(source);
  const inside = path.relative(repository, target);
  if (!inside || (!inside.startsWith('..' + path.sep) && inside !== '..' && !path.isAbsolute(inside))) {
    throw Error('请选择源代码仓库之外的发布目录');
  }
  releaseVersion(version);
  const snapshot = committedFiles(repository);
  const metadata = JSON.parse(snapshot.files.get('package.json').bytes.toString('utf8'));
  if (metadata.name === 'goalos-mcp' && metadata.version !== version) {
    throw Error('发布号与提交中的程序版本不同，请同时核对代码、插件和发布配置');
  }
  if (metadata.name === 'goalos-mcp') {
    // Release metadata may be edited independently. Verify one committed revision,
    // including descriptors that do not need to ship in the desktop bundle.
    for (const name of ['plugin.json', '.codex-plugin/plugin.json']) {
      let plugin;
      try {plugin=JSON.parse(gitBuffer(repository, ['show', snapshot.commit + ':' + name]).toString('utf8'));}
      catch {throw Error('缺少或无法读取发布描述 ' + name);}
      if (plugin.version !== version) throw Error('插件与程序版本不同 ' + name);
    }
    const releaseConfig=snapshot.files.get('scripts/desktop/release.mjs').bytes.toString('utf8');
    if (!releaseConfig.includes("export const DEFAULT_VERSION = '" + version + "';"))
      throw Error('发布配置与程序版本不同');
    for (const name of ['skills/goalos-controller/SKILL.md', 'skills/goalos-brief/SKILL.md',
      'src/glow/evidence.mjs','src/glow/study.mjs','bin/glow-upstream.mjs','docs/glow-study.md',
      'src/glow/lessons.mjs','src/glow/rounds.mjs','src/glow/discover.mjs','bin/glow-discover.mjs','docs/glow-rounds.md',
      'src/glow/team-desk.mjs','src/glow/round-lease.mjs','src/glow/exchange.mjs','src/glow/method-head.mjs','docs/glow-team.md',
      'src/glow/work-brief.mjs','src/glow/parallel-review.mjs','src/glow/brief-pages.mjs','src/glow/intake-review.mjs',
      'src/glow/milestone.mjs','src/glow/capabilities.mjs','docs/glow-milestones.md',
    'src/glow/project-index.mjs','src/glow/paragraph-index.mjs','docs/glow-project-index.md','docs/glow-purpose-use.md',
      'docs/glow-brief-pages.md','docs/glow-capabilities.md','docs/glow-long-intake.md','docs/glow-resume.md',
      'src/glow/lesson-search.mjs','src/glow/lesson-notes.mjs','docs/glow-knowledge.md',
      'src/glow/judgment.mjs','src/glow/decision-evidence.mjs','src/glow/method-index.mjs',
      'src/glow/stages.mjs','src/glow/reliance.mjs','src/glow/host-edge.mjs','docs/glow-judgment.md',
      'src/glow/delivery.mjs','src/glow/objective.mjs','src/glow/project-purpose.mjs','src/glow/report-profile.mjs',
      'docs/glow-receiving.md','docs/glow-prior-license.md',
      'src/glow/memory-audit.mjs','scripts/desktop/GlowHook.ps1',
      'src/glow/decision-context.mjs','src/glow/preference-records.mjs','docs/glow-preferences.md',
      'templates/workspace-context/skills/consumer-service-discovery/SKILL.md',
      'skills/all/delivery-check/SKILL.md', 'src/glow/web/index.html', 'src/glow/mcp.mjs',
      'src/glow/host.mjs', 'src/glow/integration.mjs', 'src/glow/session.mjs',
      'src/glow/brief.mjs', 'src/glow/review-pointers.mjs', 'src/glow/source-hints.mjs', 'src/glow/practice.mjs', 'skills/controller/research-options/SKILL.md', 'src/glow/continuity.mjs', 'src/glow/edition.mjs', 'src/glow/fragments.mjs',
      'src/glow/points.mjs', 'src/glow/validity.mjs', 'src/glow/turn-source.mjs', 'src/glow/accounting.mjs',
      'src/glow/reader.mjs', 'src/glow/media.mjs', 'src/glow/incoming.mjs', 'src/glow/legacy-incoming.mjs',
      'src/glow/artifacts.mjs', 'src/glow/portfolio.mjs', 'src/glow/local-reports.mjs', 'src/glow/context.mjs', 'src/glow/proofs.mjs', 'src/glow/impacts.mjs',
      'src/glow/web/folio.js', 'src/glow/web/folio.css', 'src/glow/web/visual.js',
      'src/glow/web/sequence.js', 'src/glow/web/sequence.css','src/glow/web/viewer.js', 'src/glow/web/viewer.css', 'src/glow/web/compare.js', 'src/glow/web/pages.js',
      'src/glow/web/art/body.woff2','src/glow/web/art/reading.woff2',
      'src/glow/web/edition.css', 'src/glow/web/app.js', 'src/glow/web/dialogs.js',
      'templates/workspace-context/AGENTS.md', 'docs/glow-continuity.md']) {
      if (!snapshot.files.has(name)) throw Error('缺少必要的接续组件 ' + name);
    }
    for (const file of ['mcp.json', '.mcp.json', 'mcp_config.json']) {
      const config = JSON.parse(gitBuffer(repository, ['show', snapshot.commit + ':' + file]).toString('utf8'));
      const server = config.mcpServers?.glowos;
      if (!server || Object.keys(config.mcpServers).length!==1 || server.command!=='node' ||
          !server.args?.some(x=>x.endsWith('/bin/glow.mjs')) || server.args.at(-1)!=='mcp') {
        throw Error('插件启动入口和发布程序不一致 ' + file);
      }
    }
    if (!snapshot.files.get('LICENSE').bytes.toString('utf8').includes('MITNC-1.0') ||
        metadata.license!=='SEE LICENSE IN LICENSE') throw Error('发布许可与版本声明不一致');
  }
  const result = regularEmpty(target) ? initialize(target, snapshot, version) : addVersion(target, snapshot, version);
  return { path: target, version, revision: snapshot.commit, ...result };
}

function cli(argv) {
  const values = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!['--out', '--version'].includes(flag) || values.has(flag) || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw Error('用法 node scripts/glow-build.mjs --out <发布目录> [--version 1.0.0-local.1]');
    }
    values.set(flag, argv[i + 1]);
  }
  return buildRelease({ out: values.get('--out'), version: values.get('--version') });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(cli(process.argv.slice(2)), null, 2)); }
  catch (error) {
    console.error('GlowOS · ' + error.message);
    process.exitCode = 1;
  }
}
