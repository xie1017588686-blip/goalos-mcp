import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildRelease } from '../scripts/glow-build.mjs';
import { activeRelease, checkRelease, payloadName, DEFAULT_VERSION } from '../scripts/desktop/release.mjs';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

function file(root, name, bytes) {
  const target = path.resolve(root, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function fixture(t) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-release-中文空格 '));
  const src = path.join(work, '源代码');
  const out = path.join(work, '发布 目录');
  t.after(() => {
    if (path.dirname(fs.realpathSync(work)) === fs.realpathSync(os.tmpdir()) &&
        path.basename(work).startsWith('glow-release-')) fs.rmSync(work, { recursive: true, force: true });
  });
  for (const dirname of [src, out]) fs.mkdirSync(dirname);
  const git = args => execFileSync('git', ['-c', 'user.name=Release Test', '-c', 'user.email=fixture@example.test',
    '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(work, 'empty-hooks'), ...args],
  { cwd: src, windowsHide: true, stdio: 'pipe' });
  git(['init', '-q']);
  for (const name of ['scripts/glow-launch.mjs', 'scripts/desktop/release.mjs', 'scripts/desktop/GlowHook.ps1',
    'scripts/desktop/Quickstart.md', 'scripts/desktop/Open.vbs', 'scripts/desktop/ConnectLauncher.mjs']) {
    file(src, name, fs.readFileSync(path.join(PACKAGE, name)));
  }
  file(src, 'scripts/desktop/connect.mjs',
    'console.log(JSON.stringify({ root: process.env.GLOWOS_RELEASE_ROOT, args: process.argv.slice(2) }));\n');
  file(src, 'bin/glow.mjs',
    `import fs from 'node:fs';
const [, , op, homeFlag, home, open] = process.argv;
const result = JSON.stringify({ op, homeFlag, home, open, note: fs.readFileSync(new URL('../src/marker.txt',import.meta.url), 'utf8') });
if (process.env.GLOWOS_LAUNCH_TEST_PATH) fs.writeFileSync(process.env.GLOWOS_LAUNCH_TEST_PATH, result);
console.log(result);`);
  file(src, 'bin/glow-hook.mjs',
    `const [, , homeFlag, home] = process.argv;
let input = ''; for await (const chunk of process.stdin) input += chunk;
console.log(JSON.stringify({ homeFlag, home, input }));`);
  file(src, 'LICENSE', 'license\n');
  file(src, 'package.json', '{"name":"fixture","type":"module"}\n');
  file(src, 'src/marker.txt', 'one');
  file(src, 'src/界面.css', 'html{color:beige}');
  file(src, 'skills/controller/references/local-mcp.md', 'reference\n');
  file(src, 'docs/glow-release.md', 'public release guide\n');
  file(src, 'docs/unrelated.md', 'private test content\n');
  file(src, 'data/glow.json', 'private config\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'packable revision']);
  file(src, 'src/ignored-uncommitted.md', 'do not package\n');
  file(src, 'src/marker.txt', 'two');
  const run = (command, args = [], input) => spawnSync(process.execPath,
    [path.join(out, 'launch.mjs'), command, ...args], {
      encoding: 'utf8', input, windowsHide: true, timeout: 10000,
    });
  return { src, out, git, run, work };
}

test('committed Windows release shares one local store and preserves it across activation and rollback', t => {
  const { src, out, git, run } = fixture(t);
  const releaseOne = DEFAULT_VERSION;
  const releaseTwo = DEFAULT_VERSION.split('-')[0] + '-trial.1';
  const result = buildRelease({ source: src, out });
  assert.equal(result.active, true);
  const first = checkRelease(out, releaseOne);
  assert.equal(first.manifest.files.some(item => item.path === 'data/glow.json'), false);
  assert.equal(first.manifest.files.some(item => item.path === 'docs/unrelated.md'), false);
  assert.equal(first.manifest.files.some(item => item.path === 'src/ignored-uncommitted.md'), false);
  assert.equal(first.manifest.files.some(item => item.path === 'docs/glow-release.md'), true);
  assert.equal(fs.existsSync(path.join(out, 'data')), false);
  assert.equal(fs.readFileSync(path.join(out, '打开 GlowOS.vbs')).readUInt16LE(), 0xfeff);
  assert.equal(fs.existsSync(path.join(out, 'connect.mjs')), true);
  const setup = spawnSync(process.execPath, [path.join(out, 'connect.mjs'), '--workspace', out, 'plan'],
    { encoding: 'utf8', windowsHide: true });
  assert.deepEqual(JSON.parse(setup.stdout), { root: out + path.sep, args: ['--workspace', out, 'plan'] });
  assert.equal(JSON.parse(run('doctor').stdout).integrity, 'verified');
  const originalData = Buffer.from('{"root":"用户已配置"}', 'utf8');
  file(out, 'data/glow.json', originalData);
  const mcp = JSON.parse(run('mcp').stdout);
  assert.equal(mcp.note, 'one');
  const ui = JSON.parse(run('ui').stdout);
  assert.equal(ui.open, '--open');
  assert.equal(ui.home, mcp.home);
  const embedded = run('window', [], '');
  assert.equal(embedded.status, 0);
  assert.deepEqual(JSON.parse(embedded.stdout), { op:'ui', homeFlag:'--home', home:mcp.home, note:'one' });
  assert.deepEqual(JSON.parse(run('hook', [], 'turn\n').stdout),
    { homeFlag: '--home', home: mcp.home, input: 'turn\n' });

  git(['add', 'src/marker.txt']);
  git(['commit', '-q', '-m', 'second release']);
  assert.equal(buildRelease({ source: src, out, version: releaseTwo }).active, false);
  assert.throws(() => buildRelease({ source: src, out }), /版本已存在/);
  assert.equal(JSON.parse(run('status').stdout).current, releaseOne);
  const badFile = path.join(out, 'versions', releaseTwo, 'src', 'marker.txt');
  fs.writeFileSync(badFile, 'bogus');
  assert.equal(run('activate', [releaseTwo]).status, 1);
  assert.equal(activeRelease(out).current, releaseOne);
  fs.writeFileSync(badFile, 'two');
  const extra = path.join(out, 'versions', releaseTwo, 'src', 'extra.mjs');
  fs.writeFileSync(extra, '');
  assert.equal(run('activate', [releaseTwo]).status, 1);
  fs.unlinkSync(extra);
  assert.equal(run('activate', [releaseTwo]).status, 0);
  assert.equal(JSON.parse(run('mcp').stdout).note, 'two');
  assert.equal(run('rollback').status, 0);
  assert.equal(JSON.parse(run('mcp').stdout).note, 'one');
  assert.deepEqual(fs.readFileSync(path.join(out, 'data', 'glow.json')), originalData);
});

test('release rejects unrecognized output, unsafe sources, and concurrent changes', t => {
  const { src, out, git, run, work } = fixture(t);
  assert.throws(() => payloadName('src/foo/../source.mjs'), /不允许/);
  assert.throws(() => payloadName('src/NUL.txt'), /不允许/);
  assert.throws(() => payloadName('src/.env'), /不允许/);
  assert.throws(() => payloadName('src/凭据.json'), /不允许/);
  const unrelated = path.join(work, 'other-directory');
  file(unrelated, 'keep.txt', 'unchanged');
  assert.throws(() => buildRelease({ source: src, out: unrelated }));
  assert.deepEqual(fs.readdirSync(unrelated), ['keep.txt']);
  buildRelease({ source: src, out });
  file(out, '.release-lock', 'another process');
  assert.match(run('activate', [DEFAULT_VERSION]).stderr, /发布操作正在进行/);
  assert.equal(fs.readFileSync(path.join(out, '.release-lock'), 'utf8'), 'another process');
  file(src, 'src/credential.txt', 'fixture only');
  git(['add', 'src/credential.txt']);
  git(['commit', '-q', '-m', 'invalid package entry']);
  assert.throws(() => buildRelease({ source: src, out, version: DEFAULT_VERSION.split('-')[0] + '-trial.1' }), /不允许/);
  assert.equal(activeRelease(out).previous, null);
});

test('all product descriptors, guidance and runtime files must be in one release commit', t => {
  const {src,out,git} = fixture(t);
  const save = (name,obj) => file(src,name,JSON.stringify(obj));
  save('package.json',{name:'goalos-mcp',version:DEFAULT_VERSION});
  save('plugin.json',{version:DEFAULT_VERSION});
  save('.codex-plugin/plugin.json',{version:'0.0.1'});
  git(['add','.']);git(['commit','-q','-m','mismatched plugin']);
  assert.throws(()=>buildRelease({source:src,out}),/插件与程序版本不同/);
  save('.codex-plugin/plugin.json',{version:DEFAULT_VERSION});
  git(['add','.']);git(['commit','-q','-m','same plugin']);
  assert.throws(()=>buildRelease({source:src,out}),/缺少必要的接续组件/);
  assert.deepEqual(fs.readdirSync(out),[]);
});

test('Windows Script Host opens the released UI with the configured local store',
  { skip: process.platform !== 'win32' }, t => {
    const { src, out, work } = fixture(t);
    buildRelease({ source: src, out });
    file(out, 'data/glow.json', '{}');
    const proof = path.join(work, '启动 结果.json');
    const command = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cscript.exe');
    const result = spawnSync(command, ['//nologo', '//b', path.join(out, '打开 GlowOS.vbs')], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
        GLOWOS_LAUNCH_TEST_PATH: proof },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(proof, 'utf8')), {
      op: 'ui', homeFlag: '--home', home: path.join(out, 'data'), open: '--open', note: 'one',
    });
  });
