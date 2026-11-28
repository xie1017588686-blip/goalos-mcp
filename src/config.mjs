import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const SCOPE_RE = /^[a-z0-9][a-z0-9_-]{0,63}(?:\/[a-z0-9][a-z0-9_-]{0,63})?$/;
export const BATCH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

export function validateScope(scope) {
  if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) {
    throw new Error(`Invalid scope "${scope}". Expected "<project>" or "<project>/<subtask>" in lowercase ASCII.`);
  }
  return scope;
}

export function projectFromScope(scope) {
  validateScope(scope);
  return scope.split('/')[0];
}

export function isPathInside(root, candidate) {
  const absRoot = path.resolve(root);
  const absCandidate = path.resolve(candidate);
  const rel = path.relative(absRoot, absCandidate);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function resolveMaybeRelative(baseDir, value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new Error('Configured path must be a non-empty string.');
  }
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(baseDir, value);
}

function resolveRealOrAbs(p) {
  const absolute = path.resolve(p);
  try {
    return realpathSync(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(resolveRealOrAbs(parent), path.basename(absolute));
  }
}

function projectPath(base, value, roots, description, type) {
  const target = resolveMaybeRelative(base, value);
  const realTarget = resolveRealOrAbs(target);
  if (!roots.some(root => {
    const realRoot = resolveRealOrAbs(root);
    return isPathInside(root, target) && isPathInside(realRoot, realTarget) && path.relative(realRoot, realTarget) !== '';
  })) {
    throw new Error(`${description} path is outside its allowed roots or equals a required parent directory.`);
  }
  const stat = statSync(realTarget, { throwIfNoEntry: false });
  if (stat && !(type === 'directory' ? stat.isDirectory() : stat.isFile())) {
    throw new Error(`${description} must point to a ${type}.`);
  }
  return target;
}

export function resolveConfigPath(explicitPath) {
  return path.resolve(explicitPath || process.env.GOALOS_CONFIG || path.join(homedir(), '.goalos', 'config.json'));
}

export function loadConfig(explicitPath) {
  const configPath = resolveConfigPath(explicitPath);
  let raw = {};
  let configDir = path.dirname(configPath);
  try {
    const stat = lstatSync(configPath);
    if (!stat.isFile()) {
      throw new Error(`Config path is not a regular file: ${configPath}`);
    }
    raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err?.code !== 'ENOENT' || explicitPath || process.env.GOALOS_CONFIG) {
      throw new Error(`Failed to load GoalOS config at ${configPath}: ${err.message}`);
    }
    configDir = process.cwd();
  }

  const workspaceRoot = raw.workspaceRoot
    ? resolveMaybeRelative(configDir, raw.workspaceRoot)
    : path.resolve(process.cwd());
  const runtimeRoot = raw.runtimeRoot
    ? resolveMaybeRelative(workspaceRoot, raw.runtimeRoot)
    : path.join(homedir(), '.goalos', 'runtime');
  const tempRoot = raw.tempRoot
    ? resolveMaybeRelative(workspaceRoot, raw.tempRoot)
    : path.join(runtimeRoot, 'temp');
  const trashRoot = raw.trashRoot
    ? resolveMaybeRelative(workspaceRoot, raw.trashRoot)
    : path.join(runtimeRoot, 'trash');

  const projects = Object.create(null);
  for (const [id, entry] of Object.entries(raw.projects ?? {})) {
    validateScope(id);
    if (id.includes('/')) {
      throw new Error(`Project key "${id}" cannot contain "/".`);
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Project "${id}" must be an object.`);
    }
    const root = resolveMaybeRelative(workspaceRoot, entry.root ?? id);
    const docs = entry.docs ? resolveMaybeRelative(workspaceRoot, entry.docs) : undefined;
    const playbook = entry.playbook ? resolveMaybeRelative(workspaceRoot, entry.playbook) : undefined;
    const workerRules = entry.workerRules ? resolveMaybeRelative(workspaceRoot, entry.workerRules) : undefined;
    const allowedCwds = Array.isArray(entry.allowedCwds) && entry.allowedCwds.length > 0
      ? entry.allowedCwds.map(p => resolveMaybeRelative(workspaceRoot, p))
      : [root];
    const roots = [root, ...allowedCwds];
    const overview = Object.hasOwn(entry, 'overview')
      ? projectPath(workspaceRoot, entry.overview, [...roots, path.join(runtimeRoot, 'projects', id)], `Project "${id}" overview`, 'file')
      : docs;
    const rawSections = Object.hasOwn(entry, 'sections') ? entry.sections : [];
    if (!Array.isArray(rawSections)) throw new Error(`Project "${id}" sections must be an array.`);
    const sectionIds = new Set();
    const sections = rawSections.map(section => {
      if (typeof section?.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(section.id) || sectionIds.has(section.id)) {
        throw new Error(`Invalid or duplicate section id in project "${id}".`);
      }
      if (typeof section.label !== 'string' || !section.label.trim()) throw new Error(`Section "${section.id}" requires a label.`);
      if (![undefined, 'files', 'gallery'].includes(section.view)) throw new Error(`Invalid view for section "${section.id}".`);
      sectionIds.add(section.id);
      return {
        id: section.id,
        label: section.label.trim(),
        path: projectPath(workspaceRoot, section.path, roots, `Section "${section.id}"`, 'directory'),
        ...(section.view && { view: section.view }),
      };
    });
    projects[id] = { id, root, docs, overview, sections, playbook, workerRules, allowedCwds };
  }

  const engines = Object.create(null);
  for (const [id, entry] of Object.entries(raw.engines ?? {})) {
    if (!entry || typeof entry !== 'object' || typeof entry.command !== 'string' || !entry.command.trim()) {
      throw new Error(`Engine "${id}" requires a valid command.`);
    }
    engines[id] = {
      id,
      command: entry.command,
      argsPrefix: Array.isArray(entry.argsPrefix) ? entry.argsPrefix.map(String) : [],
      mode: entry.mode === 'codex' ? 'codex' : 'generic',
      env: entry.env && typeof entry.env === 'object' ? { ...entry.env } : {},
    };
  }

  const gpuLocks = Array.isArray(raw.gpuLocks) ? raw.gpuLocks.map(String) : [];
  const ui = {
    host: '127.0.0.1',
    port: Number.isInteger(raw.ui?.port) && raw.ui.port >= 0 && raw.ui.port <= 65535 ? raw.ui.port : 3847,
    readOnly: raw.ui?.readOnly === true,
  };

  return {
    configPath,
    boardConfigStamp: configStamp(configPath),
    lang: raw.lang === 'en' ? 'en' : 'zh',
    workspaceRoot,
    runtimeRoot,
    tempRoot,
    trashRoot,
    projects,
    engines,
    gpuLocks,
    boardRoutes: raw.boardRoutes ?? [],
    workspaceView: raw.workspaceView ?? (Object.keys(projects).length === 0),
    ui,
  };
}

function configStamp(file) {
  const info = statSync(file, { bigint: true, throwIfNoEntry: false });
  return info ? [info.ino, info.mtimeNs, info.ctimeNs, info.size].join(':') : '';
}

// Hosts stay open across task grants. Always resolve sends with the current local policy.
export function refreshBoardConfig(config) {
  const stamp = configStamp(config.configPath);
  if (stamp === config.boardConfigStamp) return;
  if (!stamp) throw new Error('Board configuration unavailable.');
  const next = loadConfig(config.configPath);
  if (next.workspaceRoot !== config.workspaceRoot || next.runtimeRoot !== config.runtimeRoot)
    throw new Error('Restart GoalOS to change the workspace or runtime.');
  config.engines = next.engines;
  config.boardRoutes = next.boardRoutes;
  config.boardConfigStamp = stamp;
}

export function resolveProject(config, scope) {
  const projectId = projectFromScope(scope);
  const project = config.projects[projectId];
  if (!project) {
    throw new Error(`Project "${projectId}" (from scope "${scope}") is not registered in config.projects.`);
  }
  return project;
}

export function assertAllowedCwd(project, cwd) {
  const target = cwd ? path.resolve(cwd) : project.root;
  const realTarget = resolveRealOrAbs(target);
  const allowed = project.allowedCwds.some(base => isPathInside(resolveRealOrAbs(base), realTarget));
  if (!allowed) {
    throw new Error(`Working directory "${target}" is outside allowedCwds for project "${project.id}".`);
  }
  return target;
}

export function ensureRuntimeLayout(config, projectId) {
  const buckets = ['state', 'projects', 'learning', 'archive'];
  for (const bucket of buckets) {
    mkdirSync(path.join(config.runtimeRoot, bucket), { recursive: true });
  }
  if (projectId) {
    for (const sub of ['logs', 'notes', 'artifacts']) {
      mkdirSync(path.join(config.runtimeRoot, 'projects', projectId, sub), { recursive: true });
    }
  }
}
