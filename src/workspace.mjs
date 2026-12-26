import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LAYOUT, matchLayoutFile, preferredLayoutFile, projectFromScope,
  refreshBoardConfig, resolveProject, validateScope, workspaceRoots,
} from './config.mjs';
import { fileText, securePath, blockedName } from './ui/fs-api.mjs';

const key = value => createHash('sha256').update(value).digest('hex').slice(0, 20);
export const diskScope = scope => /^p-[a-f0-9]{20}\/t-[a-f0-9]{20}$/.test(scope);
export const diskProjectId = id => /^p-[a-f0-9]{20}$/.test(id);

function entries(roots, dir, hiddenSet) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(securePath(roots, dir), { withFileTypes: true })
      .filter(e => !e.isSymbolicLink() && !e.name.startsWith('.') && !hiddenSet.has(e.name) && !blockedName(e.name)
        && !/(?:凭据|密钥|私钥|令牌|password|access.token)/i.test(e.name));
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code) || error.status === 403) return [];
    throw error;
  }
}

function scanProjectDir(config, roots, name, dir, hiddenSet, extraBase) {
  const top = entries(roots, dir, hiddenSet);
  const topFiles = top.filter(e => e.isFile()).map(e => e.name);
  const readmeName = matchLayoutFile(config, 'readme', topFiles);
  const taskDirs = config.layout?.taskDirs ?? DEFAULT_LAYOUT.taskDirs;
  const tasks = [];
  const seen = new Set();
  for (const layoutDir of taskDirs) {
    const base = path.resolve(dir, layoutDir);
    for (const item of entries(roots, base, hiddenSet).filter(e => e.isDirectory())) {
      const taskDir = path.join(base, item.name);
      if (seen.has(taskDir)) continue;
      seen.add(taskDir);
      const relative = extraBase
        ? `${name}/${path.relative(dir, taskDir).split(path.sep).join('/')}`
        : path.relative(config.workspaceRoot, taskDir).split(path.sep).join('/');
      tasks.push({
        name: item.name,
        dir: taskDir,
        projectName: name,
        projectId: 'p-' + key(name),
        scope: 'p-' + key(name) + '/t-' + key(relative),
      });
    }
  }
  if (readmeName || tasks.length) {
    return {
      name,
      projectId: 'p-' + key(name),
      dir,
      readme: readmeName ? path.join(dir, readmeName) : undefined,
      tasks,
    };
  }
  return null;
}

export function discoverWorkspace(config) {
  if (config.needsInit) return [];
  const root = config.workspaceRoot;
  const roots = workspaceRoots(config);
  const hiddenSet = new Set(config.layout?.ignoreDirs ?? DEFAULT_LAYOUT.ignoreDirs);
  const projects = [];
  const seenNames = new Set();

  for (const entry of entries(roots, root, hiddenSet).filter(e => e.isDirectory())) {
    const dir = path.join(root, entry.name);
    const project = scanProjectDir(config, roots, entry.name, dir, hiddenSet, false);
    if (project) {
      projects.push(project);
      seenNames.add(project.name.toLowerCase());
    }
  }

  for (const [name, dir] of Object.entries(config.extraProjects ?? {})) {
    if (seenNames.has(name.toLowerCase()) || !existsSync(dir)) continue;
    const project = scanProjectDir(config, roots, name, dir, hiddenSet, true);
    if (project) {
      projects.push(project);
      seenNames.add(project.name.toLowerCase());
    }
  }

  return projects;
}

export function taskBriefFile(config, names) {
  return matchLayoutFile(config, 'brief', names)
    ?? names.find(name=>/^(任务书|brief)\.md$/i.test(name))
    ?? names.find(name=>/^(任务书[-_]当前|brief[-_]current)\.md$/i.test(name));
}

export function findWorkspaceItem(config, keyword) {
  const query = String(keyword ?? '').trim().replace(/^(?:接班|接手)\s*/, '').toLowerCase();
  if (!query) throw new Error('A project or task name is required.');
  const items = discoverWorkspace(config).flatMap(p => [
    { name: p.name, project: p },
    ...p.tasks.map(task => ({ name: task.name, project: p, task })),
  ]);
  const exact = items.filter(i => i.name.toLowerCase() === query || i.task?.scope === query || (!i.task && i.project.projectId === query));
  const found = exact.length ? exact : items.filter(i => i.name.toLowerCase().includes(query));
  if (found.length !== 1) return { matches: found.map(i => ({ project: i.project.name, name: i.name, scope: i.task?.scope })) };
  const { project, task } = found[0];
  if (!task) return { project: project.name, project_id: project.projectId, dir: project.dir, readme: project.readme, tasks: project.tasks };
  return discoveredTask(config, project, task);
}

// For host callers that already hold a fresh discovery result.
export function discoveredTask(config, project, task) {
  const roots = workspaceRoots(config);
  const hiddenSet = new Set(config.layout?.ignoreDirs ?? DEFAULT_LAYOUT.ignoreDirs);
  const docs = entries(roots, task.dir, hiddenSet).filter(e => e.isFile() && /\.md$/i.test(e.name)).map(e => e.name);
  const files = Object.fromEntries(docs.map(n => [n, path.join(task.dir, n)]));
  const board = matchLayoutFile(config, 'board', docs);
  const processDoc = matchLayoutFile(config, 'process', docs);
  const briefDoc = taskBriefFile(config, docs);
  const tail = name => name ? fileText(securePath(roots, files[name]), 16384, 'tail').slice(-4000) : null;
  return {
    project: project.name,
    project_id: project.projectId,
    project_dir: project.dir,
    readme: project.readme,
    task: task.name,
    scope: task.scope,
    directory: task.dir,
    files,
    board_file: board ?? preferredLayoutFile(config, 'board'),
    process_file: processDoc ?? preferredLayoutFile(config, 'process'),
    brief_file: briefDoc ?? null,
    board: tail(board),
    process: tail(processDoc),
  };
}

export function bindBoardTask(config, item) {
  refreshBoardConfig(config);
  const granted = item.directory && config.boardRoutes.some(route =>
    path.resolve(config.workspaceRoot, route.taskDirectory) === item.directory);
  if (!granted) throw new Error('Task is outside authorized board routes.');
  const id = item.scope.split('/')[0];
  const project = config.projects[id] ??= { id, root: item.directory, allowedCwds: [] };
  if (!project.allowedCwds.includes(item.directory)) project.allowedCwds.push(item.directory);
  return project;
}

export function resolveScopeTarget(config, scope, { requireAuthorized = false } = {}) {
  validateScope(scope);
  if (diskScope(scope)) {
    const item = findWorkspaceItem(config, scope);
    if (!item?.directory || item.scope !== scope) {
      throw new Error(`Unknown disk task "${scope}".`);
    }
    const project = requireAuthorized
      ? bindBoardTask(config, item)
      : (config.projects[item.project_id] ?? {
          id: item.project_id,
          name: item.project,
          root: item.project_dir ?? item.directory,
          allowedCwds: [item.directory],
        });
    return {
      isDisk: true,
      scope,
      projectId: item.project_id,
      projectName: item.project,
      taskName: item.task,
      directory: item.directory,
      projectDir: item.project_dir ?? item.directory,
      project,
      item,
    };
  }
  const project = resolveProject(config, scope);
  return {
    isDisk: false,
    scope,
    projectId: projectFromScope(scope),
    projectName: project.id,
    taskName: scope.includes('/') ? scope.split('/')[1] : project.id,
    directory: project.root,
    projectDir: project.root,
    project,
    item: null,
  };
}

export function resolveProjectNameMap(config) {
  const map = new Map();
  for (const id of Object.keys(config.projects ?? {})) map.set(id, id);
  for (const p of discoverWorkspace(config)) map.set(p.projectId, p.name);
  return map;
}
