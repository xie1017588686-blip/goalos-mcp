import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  activeRelease, checkRelease, CONNECT, ENTRY, HOOK, plainDirectory, plainFile, switchRelease,
} from './desktop/release.mjs';

const installedRoot = fileURLToPath(new URL('.', import.meta.url));
const usage = '用法 node launch.mjs ui|mcp|hook|doctor|call|status|activate <version>|rollback';

function pickWorkspace() {
  if (process.platform !== 'win32') throw Error('请先使用 GlowOS init 指定工作区');
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '$form = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$form.Description = "请选择 GlowOS 工作区的根目录"',
    '$form.ShowNewFolderButton = $false',
    'try { if ($form.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($form.SelectedPath) } } finally { $form.Dispose() }',
  ].join('\n');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], { windowsHide: true, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('未能打开工作区选择窗口');
  return result.stdout;
}

function runNode(entry, args = [], env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { windowsHide: true, stdio: 'inherit', env });
    const signals = ['SIGINT', 'SIGTERM'];
    const stop = signal => { if (!child.killed) child.kill(signal); };
    for (const signal of signals) process.on(signal, stop);
    const unbind = () => signals.forEach(signal => process.off(signal, stop));
    child.once('error', error => { unbind(); reject(error); });
    child.once('exit', (code, signal) => {
      unbind();
      resolve(code ?? (signal === 'SIGINT' ? 130 : 1));
    });
  });
}

// A connected client must not leave a second Node supervisor sleeping in RAM.
// Initialization still happens in its own process before the chosen program starts.
async function enter(entry,args){
  process.argv=[process.execPath,entry,...args];
  await import(pathToFileURL(entry).href);
  return process.exitCode??0;
}

function dataDirectory(root) {
  const dir = path.join(root, 'data');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  return plainDirectory(root, 'data');
}

function configExists(dir) {
  try { plainFile(dir, 'glow.json'); return true; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function installedVersions(root) {
  return fs.readdirSync(plainDirectory(root, 'versions'), { withFileTypes: true })
    .filter(item => item.isDirectory() && !item.name.startsWith('.')).map(item => item.name).sort();
}

export async function launch(argv, root = installedRoot) {
  const [command, arg, ...extra] = argv;
  if (command === 'help' || command === '--help' || !command) {
    console.log(usage);
    return 0;
  }
  if (command === 'connect') {
    const { root: version } = checkRelease(root, activeRelease(root).current);
    return runNode(path.join(version, CONNECT), argv.slice(1), { ...process.env, GLOWOS_RELEASE_ROOT: root });
  }
  if (extra.length || (command !== 'activate' && arg !== undefined)) throw Error(usage);
  if (command === 'activate' || command === 'rollback') {
    const result = switchRelease(root, arg, command === 'rollback');
    console.log(JSON.stringify(result));
    return 0;
  }
  if (!['status', 'doctor', 'mcp', 'hook', 'ui', 'window', 'call'].includes(command)) throw Error(usage);
  const state = activeRelease(root);
  if (command === 'status') {
    console.log(JSON.stringify({ ...state, installed: installedVersions(root) }));
    return 0;
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('请使用 Node.js 24 或更新版');
  const { root: version } = checkRelease(root, state.current, command === 'hook' ? HOOK : '');
  const data = dataDirectory(root);
  const entry = path.join(version, command === 'hook' ? HOOK : ENTRY);
  const present = configExists(data);
  if (command === 'hook') return present ? enter(entry, ['--home', data]) : 0;
  if (command === 'doctor') {
    console.log(JSON.stringify({ ...state, installed: installedVersions(root),
      integrity: 'verified', workspaceConfigured: present }));
    if (!present) return 0;
  }
  if (!present && ['call','mcp'].includes(command)) throw Error('请先打开 GlowOS 并选择工作区');
  if (!present && (command === 'ui' || command === 'window')) {
    const chosen = pickWorkspace();
    if (!chosen) return 0;
    const result = await runNode(entry, ['init', '--home', data, '--root', chosen]);
    if (result) return result;
  }
  if (command === 'window') {
    // The native viewer owns both anonymous pipes. The temporary invitation
    // stays off the process command line. A closed pipe ends this UI only.
    const result = await enter(entry, ['ui', '--home', data]);
    if (result) return result;
    const finish = () => { process.stdin.pause(); process.emit('SIGTERM', 'SIGTERM'); };
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    process.stdin.resume();
    return result;
  }
  return enter(entry, [command, '--home', data, ...(command === 'ui' ? ['--open'] : [])]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  launch(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    console.error('GlowOS · ' + error.message);
    process.exitCode = 1;
  });
}
