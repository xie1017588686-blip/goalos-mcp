import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LAYOUT, loadConfig, preferredLayoutFile, resolveConfigPath, updateConfigFile,
} from './config.mjs';
import { blockedName } from './ui/fs-api.mjs';
import { discoverWorkspace, findWorkspaceItem } from './workspace.mjs';

function commandExists(cmd) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const res = spawnSync(probe, [cmd], { encoding: 'utf8', timeout: 1500, windowsHide: true });
    return res.status === 0 && Boolean(res.stdout?.trim());
  } catch {
    return false;
  }
}

export function detectLocalEngines() {
  const detected = Object.create(null);
  if (commandExists('codex')) {
    detected.codex = { command: 'codex', argsPrefix: [], mode: 'codex', env: {} };
  }
  if (commandExists('claude')) {
    detected.claude = { command: 'claude', argsPrefix: ['-p'], mode: 'generic', env: {} };
  }
  return detected;
}

function safeSegment(value, label) {
  const text = String(value ?? '').trim();
  if (!text || text === '.' || text === '..' || /[\\/\0]/.test(text) || blockedName(text)) {
    throw new Error(`Invalid ${label} name "${value}".`);
  }
  return text;
}

function writeAtomic(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, filePath);
  } finally {
    if (existsSync(tmp)) {
      try { unlinkSync(tmp); } catch {}
    }
  }
}

function starterDocs({ lang, projectName, taskName, goal, briefFile, processFile, boardFile }) {
  const en = lang === 'en';
  const cleanGoal = String(goal ?? '').trim();
  return {
    readme: en
      ? `# ${projectName}\n\nGoalOS project workspace.\n\n## Rules\n\n- Keep task briefs, progress notes, and board records in this project's task folder.\n- Deliver verifiable originals before claiming completion.\n`
      : `# ${projectName}\n\nGoalOS 项目工作区。\n\n## 项目约定\n\n- 每个任务的原单、过程记录和留言板统一保存在本项目的任务目录中。\n- 交付前先打开真实产物核验，不凭感觉宣称完成。\n`,
    [briefFile]: en
      ? `# ${taskName}\n\n## Goal\n\n${cleanGoal || 'Describe the concrete user-verifiable outcome for this task.'}\n\n## Done When\n\n- [ ] The intended user can achieve the agreed outcome in the actual use case. Specify the observable result and evidence here.\n- [ ] Open the current deliverable and check the required constraints. Mark unsupported claims as pending.\n- [ ] Progress and review result are recorded in \`${processFile}\` and \`${boardFile}\`.\n`
      : `# ${taskName}\n\n## 目标\n\n${cleanGoal || '写清本任务最终要交付、且使用者能当场检验的结果。'}\n\n## 验收条件\n\n- [ ] 在约定场景下，使用者能完成目标。请在此写明可观察的结果和验证依据。\n- [ ] 已打开当版原件，逐项核对必需条件。证据不足的结论标为待验。\n- [ ] 推进经过与验收结论已记录到 \`${processFile}\` 与 \`${boardFile}\`。\n`,
    [processFile]: en
      ? `# Process Log · ${taskName}\n\n<!-- Record meaningful steps, blockers, decisions, and evidence here. -->\n`
      : `# 过程记录 · ${taskName}\n\n<!-- 在此记录关键步骤、卡点、选路依据与核验证据。 -->\n`,
    [boardFile]: en
      ? `# Board · ${taskName}\n\n<!-- Use @seat <message> on a new line to dispatch or follow up with authorized workers. -->\n`
      : `# 留言板 · ${taskName}\n\n<!-- 在已授权路由的任务中，另起一行写 @工位 派单或追问内容，末尾换行。 -->\n`,
  };
}

export function uninitializedGuidance(config) {
  const en = config.lang === 'en';
  return {
    status: 'needs_init',
    needs_init: true,
    config_path: config.configPath,
    workspace_root: config.workspaceRoot,
    message: en
      ? 'GoalOS workspace is not initialized yet. Choose either default scaffolding or bind an existing folder into config.json before starting work.'
      : '本机尚未初始化 GoalOS 工作区。请先选择「按默认规范初始化」或「绑定已有文件夹写入 JSON 配置」，确认前不会改动你的磁盘。',
    options: [
      {
        mode: 'scaffold',
        cli: 'goalos-mcp init --dir <path>',
        description: en
          ? 'Create default workspace folders, a starter task, auto-detect local engines, and write config.json.'
          : '按默认规范创建工作区目录与示例任务、自动探测本机引擎并写入 config.json。',
      },
      {
        mode: 'bind',
        cli: 'goalos-mcp init --bind <existing-dir>',
        description: en
          ? 'Bind your existing directory layout into config.json without creating starter folders.'
          : '直接绑定已有工作文件夹并写入 config.json，不新建任何示例目录。',
      },
    ],
  };
}

export function initWorkspace({
  configPath,
  workspaceRoot,
  runtimeRoot,
  tempRoot,
  trashRoot,
  lang = 'zh',
  mode = 'scaffold',
  projectName,
  taskName,
  taskDirs,
  boardFile,
  processFile,
  briefFile,
  readmeFile,
  autoGrantStarter = true,
  detectEngines = true,
  dryRun = false,
  force = false,
} = {}) {
  if (!['scaffold', 'bind'].includes(mode)) {
    throw new Error(`Invalid init mode "${mode}". Expected "scaffold" or "bind".`);
  }
  const resolvedConfig = resolveConfigPath(configPath);
  const en = lang === 'en';
  const defaultWorkspace = path.join(homedir(), 'GoalOS-Workspace');
  const resolvedWorkspace = path.resolve(workspaceRoot || defaultWorkspace);
  const resolvedRuntime = path.resolve(runtimeRoot || path.join(path.dirname(resolvedConfig), 'runtime'));
  const resolvedTemp = path.resolve(tempRoot || path.join(resolvedRuntime, 'temp'));
  const resolvedTrash = path.resolve(trashRoot || path.join(resolvedRuntime, 'trash'));

  if (mode === 'bind' && !existsSync(resolvedWorkspace)) {
    throw new Error(`Target workspace directory does not exist: ${resolvedWorkspace}`);
  }
  if (!dryRun && existsSync(resolvedConfig) && !force) {
    throw new Error(`Config already exists at ${resolvedConfig}. Pass force=true (--force) to overwrite.`);
  }

  const normalizedTaskDirs = Array.isArray(taskDirs) && taskDirs.length
    ? taskDirs.map(d => String(d).trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')).filter(Boolean)
    : (en ? ['docs/tasks', '文档/任务记录'] : [...DEFAULT_LAYOUT.taskDirs]);

  const layout = {
    taskDirs: normalizedTaskDirs.length ? normalizedTaskDirs : [...DEFAULT_LAYOUT.taskDirs],
    files: {
      readme: readmeFile ? [String(readmeFile).trim(), ...DEFAULT_LAYOUT.files.readme] : [...DEFAULT_LAYOUT.files.readme],
      brief: briefFile ? [String(briefFile).trim(), ...DEFAULT_LAYOUT.files.brief] : [...DEFAULT_LAYOUT.files.brief],
      process: processFile ? [String(processFile).trim(), ...DEFAULT_LAYOUT.files.process] : [...DEFAULT_LAYOUT.files.process],
      board: boardFile ? [String(boardFile).trim(), ...DEFAULT_LAYOUT.files.board] : [...DEFAULT_LAYOUT.files.board],
    },
    ignoreDirs: [...DEFAULT_LAYOUT.ignoreDirs],
  };

  const detectedEngines = detectEngines ? detectLocalEngines() : {};
  const starterProject = safeSegment(projectName || (en ? 'starter-project' : '示例项目'), 'project');
  const starterTask = safeSegment(taskName || (en ? 'first-task' : '首个任务'), 'task');
  const primaryTaskDir = layout.taskDirs[0];
  const tempCfg = { lang: en ? 'en' : 'zh', layout };
  const chosenBrief = briefFile || preferredLayoutFile(tempCfg, 'brief');
  const chosenProcess = processFile || preferredLayoutFile(tempCfg, 'process');
  const chosenBoard = boardFile || preferredLayoutFile(tempCfg, 'board');
  const chosenReadme = readmeFile || layout.files.readme[0];

  const plannedFiles = [];
  let starterDir = null;
  if (mode === 'scaffold') {
    const projectDir = path.join(resolvedWorkspace, starterProject);
    starterDir = path.join(projectDir, primaryTaskDir, starterTask);
    const docs = starterDocs({
      lang: en ? 'en' : 'zh',
      projectName: starterProject,
      taskName: starterTask,
      briefFile: chosenBrief,
      processFile: chosenProcess,
      boardFile: chosenBoard,
    });
    plannedFiles.push(
      { path: path.join(projectDir, chosenReadme), content: docs.readme },
      { path: path.join(starterDir, chosenBrief), content: docs[chosenBrief] },
      { path: path.join(starterDir, chosenProcess), content: docs[chosenProcess] },
      { path: path.join(starterDir, chosenBoard), content: docs[chosenBoard] },
    );
  }

  const starterRel = starterDir
    ? path.relative(resolvedWorkspace, starterDir).split(path.sep).join('/')
    : null;

  const configObject = {
    lang: en ? 'en' : 'zh',
    workspaceRoot: resolvedWorkspace.split(path.sep).join('/'),
    runtimeRoot: resolvedRuntime.split(path.sep).join('/'),
    tempRoot: resolvedTemp.split(path.sep).join('/'),
    trashRoot: resolvedTrash.split(path.sep).join('/'),
    layout,
    extraProjects: {},
    skills: {
      useBuiltin: true,
      extraPaths: [],
      byProject: {},
    },
    autoLearn: {
      enabled: true,
      engine: 'auto',
      idleObserver: false,
      idleMinutes: 10,
    },
    ui: {
      host: '127.0.0.1',
      port: 3847,
      readOnly: false,
    },
    gpuLocks: [],
    projects: {},
    engines: detectedEngines,
    workspaceView: true,
    boardRoutes: starterRel && autoGrantStarter ? [{ taskDirectory: starterRel }] : [],
  };

  if (dryRun) {
    return {
      status: 'dry_run',
      mode,
      config_path: resolvedConfig,
      workspace_root: resolvedWorkspace,
      detected_engines: Object.keys(detectedEngines),
      planned_files: plannedFiles.map(item => item.path),
      config_preview: configObject,
    };
  }

  mkdirSync(resolvedWorkspace, { recursive: true });
  const createdFiles = [];
  for (const item of plannedFiles) {
    if (!existsSync(item.path) || force) {
      mkdirSync(path.dirname(item.path), { recursive: true });
      writeFileSync(item.path, item.content, 'utf8');
      createdFiles.push(item.path);
    }
  }

  writeAtomic(resolvedConfig, JSON.stringify(configObject, null, 2) + '\n');
  const loaded = loadConfig(resolvedConfig);
  const discovered = discoverWorkspace(loaded).map(p => ({
    name: p.name,
    project_id: p.projectId,
    tasks: p.tasks.map(t => ({ name: t.name, scope: t.scope, dir: t.dir })),
  }));
  const starterItem = mode === 'scaffold' ? findWorkspaceItem(loaded, starterTask) : null;

  return {
    status: 'initialized',
    mode,
    config_path: resolvedConfig,
    workspace_root: resolvedWorkspace,
    created_files: createdFiles,
    detected_engines: Object.keys(detectedEngines),
    discovered_projects: discovered,
    starter_scope: starterItem?.scope ?? null,
  };
}

export function createTaskScaffold(config, { project, task, goal = '', authorize = false, newProject = false } = {}) {
  const cleanProject = safeSegment(project, 'project');
  const cleanTask = safeSegment(task, 'task');
  const projectDir = config.extraProjects?.[cleanProject]
    ? path.resolve(config.extraProjects[cleanProject])
    : path.join(config.workspaceRoot, cleanProject);
  const primaryTaskDir = (config.layout?.taskDirs ?? DEFAULT_LAYOUT.taskDirs)[0];
  const taskDir = path.join(projectDir, primaryTaskDir, cleanTask);

  const briefFile = preferredLayoutFile(config, 'brief');
  const processFile = preferredLayoutFile(config, 'process');
  const boardFile = preferredLayoutFile(config, 'board');
  const readmeFile = (config.layout?.files?.readme ?? DEFAULT_LAYOUT.files.readme)[0];

  const docs = starterDocs({
    lang: config.lang,
    projectName: cleanProject,
    taskName: cleanTask,
    goal,
    briefFile,
    processFile,
    boardFile,
  });

  if (newProject) {
    if (cleanProject.startsWith('.') || cleanTask.startsWith('.') || config.extraProjects?.[cleanProject]) {
      throw new Error('Choose a new workspace project.');
    }
    // Reserve a fresh directory before writing. An unassigned task is otherwise treated as history.
    mkdirSync(projectDir);
    const status = config.lang === 'en' ? 'Status: active' : '状态：进行中';
    docs[briefFile] = docs[briefFile].replace('\n', '\n\n' + status + '\n');
  }
  mkdirSync(taskDir, { recursive: true });
  const createdFiles = [];
  const targets = [
    [path.join(projectDir, readmeFile), docs.readme],
    [path.join(taskDir, briefFile), docs[briefFile]],
    [path.join(taskDir, processFile), docs[processFile]],
    [path.join(taskDir, boardFile), docs[boardFile]],
  ];
  for (const [filePath, content] of targets) {
    if (!existsSync(filePath)) {
      writeFileSync(filePath, content, 'utf8');
      createdFiles.push(filePath);
    }
  }

  let authorized = false;
  if (authorize && config.configExists) {
    const relOrAbs = config.extraProjects?.[cleanProject]
      ? taskDir.split(path.sep).join('/')
      : path.relative(config.workspaceRoot, taskDir).split(path.sep).join('/');
    updateConfigFile(config, raw => {
      const routes = Array.isArray(raw.boardRoutes) ? raw.boardRoutes : [];
      if (!routes.some(r => path.resolve(config.workspaceRoot, r.taskDirectory) === taskDir)) {
        routes.push({ taskDirectory: relOrAbs });
      }
      raw.boardRoutes = routes;
      return raw;
    });
    authorized = true;
  }

  const found = findWorkspaceItem(config, cleanTask);
  return {
    status: 'created',
    project: cleanProject,
    task: cleanTask,
    directory: taskDir,
    scope: found?.scope ?? null,
    created_files: createdFiles,
    authorized,
  };
}
