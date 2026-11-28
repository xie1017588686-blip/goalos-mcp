import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { refreshBoardConfig } from './config.mjs';
import { fileText, securePath, blockedName } from './ui/fs-api.mjs';

const hidden = new Set(['运行数据', '应用数据', '本地缓存', '密钥', 'node_modules']);
const key = value => createHash('sha256').update(value).digest('hex').slice(0, 20);
export const diskScope = scope => /^p-[a-f0-9]{20}\/t-[a-f0-9]{20}$/.test(scope);

function entries(root, dir) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(securePath([root], dir), { withFileTypes: true })
    .filter(e => !e.isSymbolicLink() && !e.name.startsWith('.') && !hidden.has(e.name) && !blockedName(e.name)
        && !/(?:凭据|密钥|私钥|令牌|password|access.token)/i.test(e.name));
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code) || error.status === 403) return [];
    throw error;
  }
}

export function discoverWorkspace(config) {
  const root = config.workspaceRoot;
  const projects = [];
  for (const entry of entries(root, root).filter(e => e.isDirectory())) {
    const dir = path.join(root, entry.name);
    const top = entries(root, dir);
    const readme = top.find(e => e.isFile() && /^readme\.md$/i.test(e.name));
    const tasks = [];
    for (const layout of ['文档/任务记录', 'docs/tasks']) {
      const base = path.resolve(dir, layout);
      for (const item of entries(root, base).filter(e => e.isDirectory())) {
        const taskDir = path.join(base, item.name);
        const relative = path.relative(root, taskDir).split(path.sep).join('/');
        tasks.push({ name: item.name, dir: taskDir, scope: 'p-' + key(entry.name) + '/t-' + key(relative) });
      }
    }
    if (readme || tasks.length) projects.push({ name: entry.name, dir, readme: readme && path.join(dir, readme.name), tasks });
  }
  return projects;
}

export function findWorkspaceItem(config, keyword) {
  const query = String(keyword ?? '').trim().replace(/^(?:接班|接手)\s*/, '').toLowerCase();
  if (!query) throw new Error('A project or task name is required.');
  const items = discoverWorkspace(config).flatMap(p => [
    { name: p.name, project: p },
    ...p.tasks.map(task => ({ name: task.name, project: p, task })),
  ]);
  const exact = items.filter(i => i.name.toLowerCase() === query || i.task?.scope === query);
  const found = exact.length ? exact : items.filter(i => i.name.toLowerCase().includes(query));
  if (found.length !== 1) return { matches: found.map(i => ({ project: i.project.name, name: i.name, scope: i.task?.scope })) };
  const { project, task } = found[0];
  if (!task) return { project: project.name, readme: project.readme, tasks: project.tasks };
  const docs = entries(config.workspaceRoot, task.dir).filter(e => e.isFile() && /\.md$/i.test(e.name)).map(e => e.name);
  const files = Object.fromEntries(docs.map(n => [n, path.join(task.dir, n)]));
  const board = ['留言板.md', 'board.md'].find(n => files[n]);
  const processDoc = ['过程.md', 'process.md'].find(n => files[n]);
  const tail = name => name ? fileText(securePath([config.workspaceRoot], files[name]), 16384, 'tail').slice(-4000) : null;
  return { project: project.name, readme: project.readme, task: task.name, scope: task.scope,
    directory: task.dir, files, board: tail(board), process: tail(processDoc) };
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
