import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';

export const SCOPE_RE = /^[a-z0-9][a-z0-9_-]{0,63}(?:\/[a-z0-9][a-z0-9_-]{0,63})?$/;
export const BATCH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

export const DEFAULT_LAYOUT = {
  taskDirs: ['文档/任务记录', 'docs/tasks'],
  files: {
    readme: ['README.md', '总览.md'],
    brief: ['需求说明.md', 'brief.md'],
    process: ['过程.md', 'process.md'],
    board: ['留言板.md', 'board.md'],
  },
  ignoreDirs: ['运行数据', '应用数据', '本地缓存', '密钥', 'node_modules', '.git'],
};

function cleanStringList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  const cleaned = value.map(item => String(item ?? '').trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)] : [...fallback];
}

function normalizeLayout(rawLayout) {
  const input = rawLayout && typeof rawLayout === 'object' && !Array.isArray(rawLayout) ? rawLayout : {};
  const rawFiles = input.files && typeof input.files === 'object' && !Array.isArray(input.files) ? input.files : {};
  const normalizeRel = list => list.map(entry => entry.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')).filter(p => p && !p.split('/').includes('..'));
  const taskDirs = normalizeRel(cleanStringList(input.taskDirs, DEFAULT_LAYOUT.taskDirs));
  return {
    taskDirs: taskDirs.length > 0 ? taskDirs : [...DEFAULT_LAYOUT.taskDirs],
    files: {
      readme: cleanStringList(rawFiles.readme, DEFAULT_LAYOUT.files.readme),
      brief: cleanStringList(rawFiles.brief, DEFAULT_LAYOUT.files.brief),
      process: cleanStringList(rawFiles.process, DEFAULT_LAYOUT.files.process),
      board: cleanStringList(rawFiles.board, DEFAULT_LAYOUT.files.board),
    },
    ignoreDirs: cleanStringList(input.ignoreDirs, DEFAULT_LAYOUT.ignoreDirs),
  };
}

export function preferredLayoutFile(config, kind) {
  const list = config?.layout?.files?.[kind] ?? DEFAULT_LAYOUT.files[kind] ?? [];
  if (!list.length) return kind === 'board' ? 'board.md' : kind === 'process' ? 'process.md' : 'README.md';
  const en = config?.lang === 'en';
  if (en) {
    const ascii = list.find(name => /^[a-z0-9._-]+$/i.test(name));
    if (ascii) return ascii;
  } else {
    const nonAscii = list.find(name => /[^\x00-\x7F]/.test(name));
    if (nonAscii) return nonAscii;
  }
  return list[0];
}

export function matchLayoutFile(config, kind, names) {
  const candidates = config?.layout?.files?.[kind] ?? DEFAULT_LAYOUT.files[kind] ?? [];
  const lowerMap = new Map(names.map(name => [name.toLowerCase(), name]));
  for (const candidate of candidates) {
    const found = lowerMap.get(candidate.toLowerCase());
    if (found) return found;
  }
  return undefined;
}

export function workspaceRoots(config) {
  const roots = [config.workspaceRoot];
  for (const dir of Object.values(config.extraProjects ?? {})) {
    if (dir && !roots.includes(dir)) roots.push(dir);
  }
  return roots;
}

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
  let configExists = false;
  try {
    const stat = lstatSync(configPath);
    if (!stat.isFile()) {
      throw new Error(`Config path is not a regular file: ${configPath}`);
    }
    raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    configExists = true;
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

  const layout = normalizeLayout(raw.layout);
  const extraProjects = Object.create(null);
  if (raw.extraProjects && typeof raw.extraProjects === 'object' && !Array.isArray(raw.extraProjects)) {
    for (const [name, target] of Object.entries(raw.extraProjects)) {
      const cleanName = String(name ?? '').trim();
      if (!cleanName || typeof target !== 'string' || !target.trim()) continue;
      extraProjects[cleanName] = resolveMaybeRelative(configDir, target);
    }
  }

  const rawSkills = raw.skills && typeof raw.skills === 'object' && !Array.isArray(raw.skills) ? raw.skills : {};
  const skills = {
    useBuiltin: rawSkills.useBuiltin !== false,
    extraPaths: Array.isArray(rawSkills.extraPaths)
      ? rawSkills.extraPaths.filter(p => typeof p === 'string' && p.trim()).map(p => resolveMaybeRelative(workspaceRoot, p))
      : [],
    byProject: rawSkills.byProject && typeof rawSkills.byProject === 'object' && !Array.isArray(rawSkills.byProject)
      ? rawSkills.byProject
      : {},
  };

  const rawAuto = raw.autoLearn && typeof raw.autoLearn === 'object' && !Array.isArray(raw.autoLearn) ? raw.autoLearn : {};
  const autoLearn = {
    enabled: rawAuto.enabled !== false,
    engine: typeof rawAuto.engine === 'string' && rawAuto.engine.trim() ? rawAuto.engine.trim() : 'auto',
    idleObserver: rawAuto.idleObserver === true,
    idleMinutes: Number.isFinite(Number(rawAuto.idleMinutes)) && Number(rawAuto.idleMinutes) >= 1
      ? Math.min(120, Math.round(Number(rawAuto.idleMinutes)))
      : 10,
    maxInject: Number.isFinite(Number(rawAuto.maxInject)) && Number(rawAuto.maxInject) >= 0
      ? Math.min(20, Math.round(Number(rawAuto.maxInject)))
      : 8,
  };

  const gpuLocks = Array.isArray(raw.gpuLocks) ? raw.gpuLocks.map(String) : [];
  const ui = {
    host: '127.0.0.1',
    port: Number.isInteger(raw.ui?.port) && raw.ui.port >= 0 && raw.ui.port <= 65535 ? raw.ui.port : 3847,
    readOnly: raw.ui?.readOnly === true,
  };

  const boardRoutes = Array.isArray(raw.boardRoutes) ? raw.boardRoutes : [];
  const needsInit = !configExists && Object.keys(projects).length === 0 && boardRoutes.length === 0;

  return {
    configPath,
    configExists,
    needsInit,
    boardConfigStamp: configStamp(configPath),
    lang: raw.lang === 'en' ? 'en' : 'zh',
    workspaceRoot,
    runtimeRoot,
    tempRoot,
    trashRoot,
    layout,
    extraProjects,
    skills,
    autoLearn,
    projects,
    engines,
    gpuLocks,
    boardRoutes,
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
  if (!config.needsInit && (next.workspaceRoot !== config.workspaceRoot || next.runtimeRoot !== config.runtimeRoot))
    throw new Error('Restart GoalOS to change the workspace or runtime.');
  if (config.needsInit) {
    config.workspaceRoot = next.workspaceRoot;
    config.needsInit = next.needsInit;
    config.configExists = next.configExists;
  }
  config.lang = next.lang;
  config.layout = next.layout;
  config.extraProjects = next.extraProjects;
  config.skills = next.skills;
  config.autoLearn = next.autoLearn;
  config.engines = next.engines;
  config.boardRoutes = next.boardRoutes;
  config.boardConfigStamp = stamp;
}

export function updateConfigFile(config, mutator) {
  const target = config.configPath;
  let raw = {};
  if (existsSync(target)) {
    const stat = lstatSync(target);
    if (!stat.isFile()) throw new Error(`Config path is not a regular file: ${target}`);
    raw = JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
  }
  const updated = mutator(raw) ?? raw;
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    renameSync(tmp, target);
  } finally {
    if (existsSync(tmp)) {
      try { unlinkSync(tmp); } catch {}
    }
  }
  const next = loadConfig(target);
  config.configExists = next.configExists;
  config.needsInit = next.needsInit;
  config.lang = next.lang;
  config.layout = next.layout;
  config.extraProjects = next.extraProjects;
  config.skills = next.skills;
  config.autoLearn = next.autoLearn;
  config.engines = next.engines;
  config.boardRoutes = next.boardRoutes;
  config.boardConfigStamp = next.boardConfigStamp;
  return next;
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
