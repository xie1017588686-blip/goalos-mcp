import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import path from 'node:path';
import { isPathInside } from './config.mjs';

const windows = process.platform === 'win32';
const limit = 4096;
const windowsCheck = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$paths=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:GOALOS_TEMP_GUARD)).Split([char]0)
function Assert-Regular($item) {
  if (([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {exit 41}
}
try {
  for ($index=1; $index -lt $paths.Length; $index++) {Assert-Regular $paths[$index]}
  if ($paths[0]) {
    $queue=[Collections.Generic.Stack[string]]::new()
    $queue.Push($paths[0])
    $count=0
    while ($queue.Count) {
      foreach ($item in [IO.Directory]::EnumerateFileSystemEntries($queue.Pop())) {
        if ((++$count) -gt 4096) {exit 42}
        $attrs=[IO.File]::GetAttributes($item)
        if (($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0) {exit 41}
        if (($attrs -band [IO.FileAttributes]::Directory) -and [IO.Path]::GetFileName($item) -ine '.git') {$queue.Push($item)}
      }
    }
  }
} catch {exit 43}
`;

export const pathKey = value => windows ? path.resolve(value).toLowerCase() : path.resolve(value);
export const samePath = (a, b) => pathKey(a) === pathKey(b);
export const overlap = (a, b) => isPathInside(a, b) || isPathInside(b, a);

export function precisePath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f]/.test(value)
      || (windows && !/^[A-Za-z]:[\\/]/.test(value))) throw new Error('invalid_absolute_path');
  const tail = value.slice(path.parse(value).root.length);
  const pieces = tail.split(windows ? /[\\/]/ : /\//);
  if (pieces.some(segment => segment === '.' || segment === '..' || (windows && segment
      && (/[<>:"|?*]|[ .]$/.test(segment) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment))))) {
    throw new Error('unsafe_path_component');
  }
  const resolved = path.resolve(value);
  if (resolved === path.parse(resolved).root) throw new Error('root_directory_forbidden');
  return resolved;
}

export function entryStat(target) {
  return lstatSync(target, { bigint: true, throwIfNoEntry: false });
}

export function requireDirectory(target, { tree = false } = {}) {
  const ancestors = [];
  for (let current = target;; current = path.dirname(current)) {
    ancestors.unshift(current);
    if (current === path.dirname(current)) break;
  }
  for (const item of ancestors) {
    if (!entryStat(item)?.isDirectory() || !samePath(realpathSync.native(item), item)) {
      throw new Error('not_plain_directory');
    }
  }
  if (windows) {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(windowsCheck, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 12000, stdio: 'ignore',
      env: { ...process.env, GOALOS_TEMP_GUARD: Buffer.from([tree ? target : '', ...ancestors].join('\0')).toString('base64') },
    });
    if (result.status === 41) throw new Error('reparse_point');
    if (result.status === 42) throw new Error('tree_inspection_limit');
    if (result.status !== 0) {
      const cause = result.error?.code ?? ('exit_' + String(result.status));
      throw Object.assign(new Error('windows_attributes_unverified'), { cause });
    }
  }
  return entryStat(target);
}

export function fileIdentity(stat) {
  if (!stat?.isDirectory() || !stat.ino) throw new Error('directory_identity_unavailable');
  return String(stat.dev) + ':' + String(stat.ino);
}

function git(directory, args, { probing = false } = {}) {
  const env = { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/i.test(key)) delete env[key];
  }
  const result = spawnSync('git', ['-C', directory, '-c', 'core.fsmonitor=false', ...args],
    { env, windowsHide: true, timeout: 3000, encoding: 'utf8', maxBuffer: 256 * 1024 });
  if (result.status === 0) return result.stdout.trim();
  if (probing && result.status === 128 && /not a git repository/i.test(result.stderr ?? '')) return null;
  throw new Error('git_operation_unverified');
}

function gitWorktree(directory, gitMarker, policy) {
  const top = git(directory, ['rev-parse', '--show-toplevel'], { probing: true });
  if (!top && !gitMarker) return null;
  if (!top || !samePath(top, directory) || !gitMarker?.isFile()) throw new Error('unsupported_git_layout');
  const gitDir = git(directory, ['rev-parse', '--path-format=absolute', '--absolute-git-dir']);
  const common = git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const metadataRoot = path.join(common, 'worktrees');
  if (!samePath(path.dirname(gitDir), metadataRoot) || overlap(common, policy.sourceRoot)
      || overlap(common, policy.trashRoot)) throw new Error('git_metadata_not_protected');
  requireDirectory(gitDir);
  if (entryStat(path.join(gitDir, 'locked')) || entryStat(path.join(directory, '.gitmodules'))) {
    throw new Error('git_worktree_locked_or_submodules');
  }
  if (git(directory, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching'])) {
    throw new Error('git_has_changes_or_untracked_files');
  }
  const head = git(directory, ['rev-parse', '--verify', 'HEAD']);
  if (!git(directory, ['for-each-ref', '--contains', head, '--format=%(refname)', 'refs/remotes/'])) {
    throw new Error('git_commit_not_preserved');
  }
  return { common: path.resolve(common), gitDir: path.resolve(gitDir), head };
}

export function inspectTree(directory, policy) {
  const root = requireDirectory(directory, { tree: true });
  const identity = fileIdentity(root);
  const deadline = Date.now() + 1200;
  const digest = createHash('sha256');
  const stack = [directory];
  let count = 0;
  let gitMarker;
  while (stack.length) {
    const target = stack.pop();
    if (++count > limit || Date.now() > deadline) throw new Error('tree_inspection_limit');
    const info = entryStat(target);
    if (!info || !(info.isDirectory() || (info.isFile() && info.nlink === 1n))
        || !samePath(realpathSync.native(target), target)) throw new Error('unsupported_file_or_link');
    const relative = path.relative(directory, target);
    if (path.basename(target).toLowerCase() === '.git') {
      if (relative.toLowerCase() !== '.git' || !info.isFile()) throw new Error('unsupported_git_layout');
      gitMarker = info;
    }
    if (info.isDirectory()) {
      const children = readdirSync(target).sort();
      if (children.length + count + stack.length > limit) throw new Error('tree_inspection_limit');
      for (const child of children) stack.push(path.join(target, child));
    }
    digest.update(JSON.stringify([relative, String(info.ino), String(info.dev), String(info.mode),
      String(info.size), String(info.mtimeNs), String(info.ctimeNs)]));
  }
  return { identity, fingerprint: digest.digest('hex'), git: gitWorktree(directory, gitMarker, policy) };
}

export function moveTree(source, destination, snapshot, parentIdentity) {
  if (snapshot.identity !== fileIdentity(entryStat(source)) || entryStat(destination)) throw new Error('path_changed_before_move');
  const parent = entryStat(path.dirname(destination));
  if (fileIdentity(parent) !== parentIdentity) throw new Error('destination_parent_changed');
  if (entryStat(source).dev !== parent.dev) throw new Error('cross_volume_move');
  if (snapshot.git) git(snapshot.git.common, ['worktree', 'move', '--', source, destination]);
  else renameSync(source, destination);
}