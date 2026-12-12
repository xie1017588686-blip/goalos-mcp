import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { getPendingLearningPayload, reviewLearningCandidate, triggerAutoLearning } from '../src/auto-learn.mjs';
import { postMessage, recordProgress, waitBoard } from '../src/board.mjs';
import { scanCleanup, stageCleanup } from '../src/cleanup.mjs';
import { ensureRuntimeLayout, loadConfig } from '../src/config.mjs';
import { createContext } from '../src/db.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { queryLearning, recordLearning } from '../src/learning.mjs';
import { dispatchWorker } from '../src/runner.mjs';
import { resolveRoleSkills } from '../src/skills.mjs';
import { enrichWorkspaceProjects, parseBriefLifecycle, setTaskLifecycle } from '../src/task-lifecycle.mjs';
import { createUiServer } from '../src/ui.mjs';
import { createTaskScaffold, initWorkspace } from '../src/workspace-init.mjs';
import { discoverWorkspace } from '../src/workspace.mjs';
import { fixturePrefix } from './fixtures.mjs';

const cliPath = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), fixturePrefix));
  const cleanups = [];
  t.after(async () => {
    for (const fn of cleanups.reverse()) {
      try { await fn(); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, defer: fn => cleanups.push(fn) };
}

test('workspace init supports dry-run, scaffold, custom JSON layout bind, extraProjects, and needs_init guard', t => {
  const { dir: root, defer } = makeTempDir(t);
  const wsDir = path.join(root, 'my-ws');
  const cfgPath = path.join(root, 'cfg', 'config.json');

  // 1. dry-run previews without creating files
  const preview = initWorkspace({
    configPath: cfgPath,
    workspaceRoot: wsDir,
    lang: 'zh',
    mode: 'scaffold',
    detectEngines: false,
    dryRun: true,
  });
  assert.equal(preview.status, 'dry_run');
  assert.equal(preview.planned_files.length, 4);
  assert.equal(existsSync(cfgPath), false);
  assert.equal(existsSync(wsDir), false);

  // 2. scaffold creates default structure, starter task, and authorizes route
  const created = initWorkspace({
    configPath: cfgPath,
    workspaceRoot: wsDir,
    lang: 'zh',
    mode: 'scaffold',
    detectEngines: false,
  });
  assert.equal(created.status, 'initialized');
  assert.equal(created.created_files.length, 4);
  assert.ok(created.starter_scope);
  const zhBrief = readFileSync(created.created_files.find(file => file.endsWith('需求说明.md')), 'utf8');
  assert.match(zhBrief, /约定场景.*可观察的结果和验证依据/);
  assert.match(zhBrief, /当版原件.*待验/);
  assert.equal(existsSync(cfgPath), true);

  const loaded = loadConfig(cfgPath);
  assert.equal(loaded.needsInit, false);
  assert.equal(loaded.autoLearn.enabled, true);
  assert.equal(loaded.autoLearn.idleObserver, false);
  assert.equal(loaded.boardRoutes.length, 1);

  // 3. bind mode binds an existing custom layout without creating any starter files
  const customWs = path.join(root, 'existing-ws');
  const customTaskDir = path.join(customWs, 'alpha', 'my-tasks', 'sprint-1');
  mkdirSync(customTaskDir, { recursive: true });
  writeFileSync(path.join(customTaskDir, 'chat.md'), '# Chat\n');
  writeFileSync(path.join(customTaskDir, 'log.md'), '# Log\n');
  const extraRepo = path.join(root, 'external-drive-repo');
  const extraTaskDir = path.join(extraRepo, 'my-tasks', 'hotfix');
  mkdirSync(extraTaskDir, { recursive: true });
  writeFileSync(path.join(extraTaskDir, 'chat.md'), '# External chat\n');
  writeFileSync(path.join(extraTaskDir, 'log.md'), '# External log\n');

  const bindCfgPath = path.join(root, 'bind-config.json');
  const bound = initWorkspace({
    configPath: bindCfgPath,
    workspaceRoot: customWs,
    lang: 'en',
    mode: 'bind',
    taskDirs: ['my-tasks'],
    boardFile: 'chat.md',
    processFile: 'log.md',
    detectEngines: false,
  });
  assert.equal(bound.status, 'initialized');
  assert.deepEqual(bound.created_files, []);
  assert.equal(bound.discovered_projects.length, 1);
  assert.equal(bound.discovered_projects[0].tasks[0].name, 'sprint-1');

  // Add extraProjects via JSON and authorize both tasks
  const rawBind = JSON.parse(readFileSync(bindCfgPath, 'utf8'));
  rawBind.extraProjects = { external: extraRepo };
  rawBind.boardRoutes = [
    { taskDirectory: 'alpha/my-tasks/sprint-1' },
    { taskDirectory: extraTaskDir },
  ];
  writeFileSync(bindCfgPath, JSON.stringify(rawBind, null, 2));

  const ctx = createContext(bindCfgPath);
  defer(() => ctx.close());
  const projects = discoverWorkspace(ctx.config);
  assert.deepEqual(projects.map(p => p.name).sort(), ['alpha', 'external']);

  const extTask = readHandoff(ctx, { keyword: 'hotfix' });
  assert.equal(extTask.project, 'external');
  assert.equal(extTask.board_file, 'chat.md');
  assert.equal(extTask.process_file, 'log.md');
  postMessage(ctx, { scope: extTask.scope, text: 'Posted to custom board file' });
  recordProgress(ctx, { scope: extTask.scope, sender: 'lead', text: 'Logged to custom process file', phase: 'working' });
  assert.match(readFileSync(path.join(extraTaskDir, 'chat.md'), 'utf8'), /Posted to custom board file/);
  assert.match(readFileSync(path.join(extraTaskDir, 'log.md'), 'utf8'), /Logged to custom process file/);

  // 4. new-task scaffold follows custom layout
  const scaffolded = createTaskScaffold(ctx.config, { project: 'alpha', task: 'sprint-2', goal: 'Ship v2', authorize: true });
  assert.equal(scaffolded.status, 'created');
  assert.equal(scaffolded.authorized, true);
  const enBrief = readFileSync(path.join(customWs, 'alpha', 'my-tasks', 'sprint-2', 'brief.md'), 'utf8');
  assert.match(enBrief, /Ship v2[\s\S]*actual use case.*observable result and evidence/);
  assert.match(enBrief, /current deliverable.*pending/);
  assert.ok(enBrief.includes('log.md') && enBrief.includes('chat.md'));
  assert.equal(existsSync(path.join(customWs, 'alpha', 'my-tasks', 'sprint-2', 'chat.md')), true);
  assert.equal(existsSync(path.join(customWs, 'alpha', 'my-tasks', 'sprint-2', 'log.md')), true);

  // 5. needs_init guard returns structured options when config is absent
  const fakeUninitialized = { ...ctx, config: { ...ctx.config, needsInit: true, projects: {} } };
  const guided = readHandoff(fakeUninitialized, { keyword: 'anything' });
  assert.equal(guided.status, 'needs_init');
  assert.equal(guided.needs_init, true);
  assert.equal(guided.options.length, 2);
});

test('three-tier skills and scoped verified learnings inject into workers while isolating tasks and diskScope cleanup works', async t => {
  const { dir: root, defer } = makeTempDir(t);
  const wsDir = path.join(root, 'ws');
  const extSkillDir = path.join(root, 'ext-skills');
  const cfgPath = path.join(root, 'config.json');
  const workerScript = path.join(root, 'echo-worker.mjs');

  mkdirSync(path.join(wsDir, 'proj', 'docs', 'tasks', 'task-a'), { recursive: true });
  mkdirSync(path.join(wsDir, 'proj', 'docs', 'tasks', 'task-b'), { recursive: true });
  mkdirSync(path.join(wsDir, 'proj', '.goalos', 'skills'), { recursive: true });
  mkdirSync(path.join(extSkillDir, 'goalos-executor'), { recursive: true });

  writeFileSync(path.join(wsDir, 'proj', 'docs', 'tasks', 'task-a', 'board.md'), '# A\n');
  writeFileSync(path.join(wsDir, 'proj', 'docs', 'tasks', 'task-b', 'board.md'), '# B\n');
  writeFileSync(path.join(extSkillDir, 'goalos-executor', 'SKILL.md'), '---\nname: ext\n---\nEXTERNAL_SKILL_MARKER');
  writeFileSync(path.join(wsDir, 'proj', '.goalos', 'skills', 'executor.md'), 'PROJECT_LOCAL_SKILL_MARKER');
  writeFileSync(workerScript, "import { readFileSync } from 'node:fs'; console.log(readFileSync(0, 'utf8'));");

  writeFileSync(cfgPath, JSON.stringify({
    lang: 'en',
    workspaceRoot: wsDir,
    runtimeRoot: path.join(root, 'runtime'),
    skills: { useBuiltin: true, extraPaths: [extSkillDir], byProject: {} },
    autoLearn: { enabled: false },
    engines: { echo: { command: process.execPath, argsPrefix: [workerScript], mode: 'generic' } },
    boardRoutes: [
      { taskDirectory: 'proj/docs/tasks/task-a' },
      { taskDirectory: 'proj/docs/tasks/task-b' },
    ],
  }));

  const ctx = createContext(cfgPath);
  defer(() => ctx.close());

  const taskA = readHandoff(ctx, { keyword: 'task-a' });
  const taskB = readHandoff(ctx, { keyword: 'task-b' });

  // Verify 3-tier skill resolution order
  const resolved = resolveRoleSkills(ctx.config, {
    role: 'executor',
    projectName: taskA.project,
    projectId: taskA.project_id,
    projectDir: taskA.project_dir,
  });
  assert.deepEqual(resolved.sources.map(s => s.tier), ['builtin', 'external', 'project']);
  assert.match(resolved.text, /EXTERNAL_SKILL_MARKER/);
  assert.match(resolved.text, /PROJECT_LOCAL_SKILL_MARKER/);

  // Record 4 lessons: common (verified), project (verified), task-a only (verified), task-b only (verified), plus unverified
  const baseLesson = {
    when_it_happens: 'During verification',
    bad_example: 'Skip reading file',
    good_example: 'Open file directly',
    check_how: 'Inspect real output',
    scope_limit: 'Always',
    evidence_path: 'board.md',
  };
  recordLearning(ctx, { ...baseLesson, scope_level: 'common', role: 'all', pattern: 'COMMON_VERIFIED', verified_status: 'verified' });
  recordLearning(ctx, { ...baseLesson, scope: taskA.scope, scope_level: 'project', role: 'executor', pattern: 'PROJECT_VERIFIED', verified_status: 'verified' });
  recordLearning(ctx, { ...baseLesson, scope: taskA.scope, scope_level: 'task', role: 'executor', pattern: 'TASK_A_ONLY', verified_status: 'verified' });
  recordLearning(ctx, { ...baseLesson, scope: taskB.scope, scope_level: 'task', role: 'executor', pattern: 'TASK_B_PRIVATE', verified_status: 'verified' });
  recordLearning(ctx, { ...baseLesson, scope: taskA.scope, scope_level: 'project', role: 'executor', pattern: 'STILL_UNVERIFIED', verified_status: 'unverified' });

  assert.deepEqual(readHandoff(ctx, { scope: taskA.scope }).learnings, []);
  writeFileSync(path.join(wsDir, 'proj', 'docs', 'tasks', 'task-a', 'brief.md'), 'During verification, inspect outputs.');
  // Handoff on task-a exposes verified lessons scoped properly
  const handoffA = readHandoff(ctx, { scope: taskA.scope });
  const handoffPatterns = handoffA.learnings.map(l => l.pattern);
  assert.ok(handoffPatterns.includes('COMMON_VERIFIED'));
  assert.ok(handoffPatterns.includes('PROJECT_VERIFIED'));
  assert.ok(handoffPatterns.includes('TASK_A_ONLY'));
  assert.equal(handoffPatterns.includes('TASK_B_PRIVATE'), false);
  assert.equal(handoffPatterns.includes('STILL_UNVERIFIED'), false);

  // Dispatch worker on task-a and check prompt log contains skills + scoped verified lessons only
  const worker = dispatchWorker(ctx, { scope: taskA.scope, name: 'dev', engine: 'echo', prompt: 'Do task A during verification' });
  for (let i = 0; i < 80 && ctx.activeProcesses.size > 0; i++) await delay(25);
  const log = readFileSync(worker.log_path, 'utf8');
  assert.match(log, /--- Role Skill ---/);
  assert.match(log, /EXTERNAL_SKILL_MARKER/);
  assert.match(log, /PROJECT_LOCAL_SKILL_MARKER/);
  assert.match(log, /--- Verified Lessons ---/);
  assert.match(log, /COMMON_VERIFIED/);
  assert.match(log, /PROJECT_VERIFIED/);
  assert.match(log, /TASK_A_ONLY/);
  assert.doesNotMatch(log, /TASK_B_PRIVATE/);
  assert.doesNotMatch(log, /STILL_UNVERIFIED/);

  assert.match(log, /When: During verification .*Limits: Always/);
  const references = id => JSON.parse(ctx.db.prepare('SELECT prompt_lessons FROM workers WHERE worker_id=?').get(id).prompt_lessons);
  assert.deepEqual(references(worker.worker_id), handoffA.learnings.map(({id, updated_at}) => ({id, updated_at})));
  ctx.config.autoLearn.maxInject = 0;
  assert.deepEqual(readHandoff(ctx, { scope: taskA.scope }).learnings, []);
  ctx.config.autoLearn.maxInject = 8;
  recordLearning(ctx, { ...baseLesson, scope: taskA.scope, pattern: 'board_post submission',
    when_it_happens: 'artifact_path submission', verified_status: 'verified' });
  const unrelated = dispatchWorker(ctx, { scope: taskA.scope, name: 'dev', engine: 'echo', prompt: 'Do task A' });
  for (let i = 0; i < 80 && ctx.activeProcesses.size > 0; i++) await delay(25);
  assert.deepEqual(references(unrelated.worker_id), []);
  assert.doesNotMatch(readFileSync(unrelated.log_path, 'utf8'), /--- Verified Lessons ---/);

  // diskScope cleanup_scan & cleanup_stage work identically to registered projects
  ensureRuntimeLayout(ctx.config, taskA.project_id);
  const staleLog = path.join(ctx.config.runtimeRoot, 'projects', taskA.project_id, 'logs', 'stale-old.log');
  writeFileSync(staleLog, 'old run log');
  const scanned = scanCleanup(ctx, { scope: taskA.scope });
  assert.ok(scanned.candidates.some(c => c.path === staleLog));
  const staged = stageCleanup(ctx, { scope: taskA.scope, batch_name: 'disk-clean-1', paths: [staleLog], reason: 'Old log cleanup' });
  assert.equal(staged.status, 'staged_to_trash');
  assert.equal(existsSync(staleLog), false);
  assert.equal(existsSync(staged.manifest_path), true);
});

test('async auto-learning loop extracts candidates on acceptance & trigger, wakes waitBoard, injects non-interrupting MCP review prompt, and updates UI toggles', async t => {
  const { dir: root, defer } = makeTempDir(t);
  const wsDir = path.join(root, 'ws');
  const taskDir = path.join(wsDir, 'demo', '文档', '任务记录', '首轮联调');
  const cfgPath = path.join(root, 'config.json');
  const mockLearner = path.join(root, 'mock-learner.mjs');
  const modeFile = path.join(root, 'learner-mode.txt');

  mkdirSync(taskDir, { recursive: true });
  writeFileSync(path.join(taskDir, '需求说明.md'), '# 首轮联调\n交付前必须打开真实结果核验。\n');
  writeFileSync(path.join(taskDir, '过程.md'), '# 过程\n初版未核对完整字段即宣称完成。\n');
  writeFileSync(path.join(taskDir, '留言板.md'), '# 留言板\n');
  writeFileSync(modeFile, 'candidate');

  writeFileSync(mockLearner, `import { readFileSync } from 'node:fs';
const prompt = readFileSync(0, 'utf8');
const mode = readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim();
if (mode === 'none') {
  console.log(JSON.stringify({ outcome: 'no_new_lesson', summary: 'All checks passed cleanly.', candidates: [] }));
} else {
  console.log(JSON.stringify({
    outcome: 'candidates',
    summary: 'Detected premature completion without opening output.',
    candidates: [{
      suggested_scope: 'project',
      role: 'executor',
      pattern: '交付前打开真实产物核对全部字段',
      rationale: '防止执行工位自以为做完但漏掉关键字段',
      when_it_happens: '工位准备在留言板交稿时',
      bad_example: '只看脚本退出码为 0 就直接交稿',
      good_example: '打开产物原件逐项对照验收条件后再交稿',
      check_how: '在交稿留言附上已核对原件路径与实测项',
      scope_limit: '适用于所有产出文件的任务',
      evidence_path: '过程.md'
    }]
  }));
}
`);

  writeFileSync(cfgPath, JSON.stringify({
    lang: 'zh',
    workspaceRoot: wsDir,
    runtimeRoot: path.join(root, 'runtime'),
    autoLearn: { enabled: true, engine: 'learner', idleObserver: false, idleMinutes: 10 },
    engines: { learner: { command: process.execPath, argsPrefix: [mockLearner], mode: 'generic' } },
    boardRoutes: [{ taskDirectory: 'demo/文档/任务记录/首轮联调' }],
  }));

  const ctx = createContext(cfgPath);
  defer(() => ctx.close());
  const task = readHandoff(ctx, { keyword: '首轮联调' });

  // 1. Post acceptance verdict -> automatically launches async background learning!
  const posted = postMessage(ctx, { scope: task.scope, text: '主控验收｜退回｜产物漏了关键字段，请先核验再交稿' });

  // waitBoard immediately wakes up when the async background learner finishes!
  const woken = await waitBoard(ctx, { scope: task.scope, since: posted.head_seq, timeout_sec: 5, poll_ms: 50 });
  assert.equal(woken.status, 'learning_review_ready');
  assert.equal(woken.pending_learning_reviews.count, 1);
  assert.match(woken.pending_learning_reviews.instruction, /留到验收或复盘/);
  assert.match(woken.pending_learning_reviews.instruction, /明确决定后调用 learning_review/);
  const cand = woken.pending_learning_reviews.items[0];
  assert.equal(cand.pattern, '交付前打开真实产物核对全部字段');
  assert.equal(cand.suggested_scope, 'project');

  // Verify candidate is NOT silently inserted into verified learnings before human approval!
  assert.equal(queryLearning(ctx, { scope: task.scope }).count, 0);

  // 2. A new controller can still recover the draft. Routine reads don't replay it.
  const request = (id, name, args = {}) => ({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { scope: task.scope, ...args } },
  });
  const mcpReq = [
    request(1, 'handoff'),
    request(2, 'claim_controller', { engine: 'test' }),
    request(3, 'board_read'),
    request(4, 'handoff', { document: task.board_file }),
    request(5, 'return_receipts'),
    request(6, 'handoff'),
  ];
  const cli = spawnSync(process.execPath, [...process.execArgv, cliPath, '--config', cfgPath, '--controller'], {
    input: mcpReq.map(r => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
  assert.equal(cli.status, 0, cli.stderr);
  const [received, takeover, boardRead, document, receipts, reopened] = cli.stdout.trim().split(/\r?\n/).map(line => {
    const { result } = JSON.parse(line);
    assert.equal(result.isError, undefined, line);
    return JSON.parse(result.content[0].text);
  });
  for (const view of [received, takeover, reopened]) {
    assert.equal(view.pending_learning_reviews.items[0].candidate_id, cand.candidate_id);
    assert.equal(view.pending_learning_reviews.instruction, woken.pending_learning_reviews.instruction);
  }
  for (const view of [boardRead, document, receipts]) assert.equal(view.pending_learning_reviews, undefined);
  assert.equal(queryLearning(ctx, { scope: task.scope }).count, 0);

  // 3. Workbench UI Learning API + visual toggles (idleObserver + enabled) + review action
  const { server, url } = await createUiServer(ctx, { port: 0 });
  defer(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const html = await (await fetch(url)).text();
  assert.match(html, /data-view="learning"/);
  assert.match(html, /id="learning-status"/);
  const token = html.match(/<meta name="goalos-token" content="([0-9a-f]{64})">/)[1];
  const asset = await fetch(url + '/learning-view.js');
  assert.equal(asset.status, 200);

  const overviewBefore = await (await fetch(`${url}/api/learning/overview?scope=${encodeURIComponent(task.scope)}`)).json();
  assert.equal(overviewBefore.auto_learn.enabled, true);
  assert.equal(overviewBefore.auto_learn.idleObserver, false);
  assert.equal(overviewBefore.pending.length, 1);

  // Toggle idleObserver ON via UI API (requires CSRF token)
  const denied = await fetch(url + '/api/learning/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idleObserver: true }),
  });
  assert.equal(denied.status, 403);

  const toggled = await fetch(url + '/api/learning/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goalos-token': token },
    body: JSON.stringify({ idleObserver: true, idleMinutes: 15 }),
  });
  assert.equal(toggled.status, 200);
  assert.equal((await toggled.json()).auto_learn.idleObserver, true);
  assert.equal(loadConfig(cfgPath).autoLearn.idleObserver, true);
  assert.equal(loadConfig(cfgPath).autoLearn.idleMinutes, 15);

  // Approve candidate with user-chosen target_scope='common' via UI review endpoint
  const approvedRes = await fetch(url + '/api/learning/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goalos-token': token },
    body: JSON.stringify({ candidate_id: cand.candidate_id, action: 'approve', target_scope: 'common' }),
  });
  assert.equal(approvedRes.status, 200);
  const approved = await approvedRes.json();
  assert.equal(approved.status, 'approved');
  assert.equal(approved.decided_scope, 'common');
  assert.equal(getPendingLearningPayload(ctx, task.scope), null);

  const lessons = queryLearning(ctx, { scope: task.scope, verified_only: true });
  assert.equal(lessons.count, 1);
  assert.equal(lessons.items[0].project, 'common');

  // 4. Watermark skips duplicate trigger with no delta; no_new_lesson works cleanly when forced
  const skipped = triggerAutoLearning(ctx, { scope: task.scope, trigger_source: 'manual' });
  assert.equal(skipped.status, 'skipped');

  writeFileSync(modeFile, 'none');
  const forced = triggerAutoLearning(ctx, {
    scope: task.scope,
    trigger_source: 'chat_correction',
    context_note: 'Check if anything new happened',
    force: true,
  });
  assert.equal(forced.status, 'started');
  const done = await forced._promise;
  assert.equal(done.status, 'no_new_lesson');
  assert.equal(done.candidate_count, 0);
  assert.equal(getPendingLearningPayload(ctx, task.scope), null);

  // Reject path verification
  writeFileSync(modeFile, 'candidate');
  const second = triggerAutoLearning(ctx, { scope: task.scope, trigger_source: 'chat_correction', context_note: 'Retry', force: true });
  await second._promise;
  const secondCand = getPendingLearningPayload(ctx, task.scope).items[0];
  const rejected = reviewLearningCandidate(ctx, { candidate_id: secondCand.candidate_id, action: 'reject', note: 'Already covered' });
  assert.equal(rejected.status, 'rejected');
  assert.equal(getPendingLearningPayload(ctx, task.scope), null);
});

test('task lifecycle separates active work orders from history, resolves dependencies, and exposes UI state API', async t => {
  const { dir: root, defer } = makeTempDir(t);
  const wsDir = path.join(root, 'ws');
  const cfgPath = path.join(root, 'config.json');

  // Active project with 1 upstream active task, 1 downstream dependent task, and 2 historical folders
  const base = path.join(wsDir, 'alpha', '文档', '任务记录');
  mkdirSync(path.join(base, '前置建模'), { recursive: true });
  mkdirSync(path.join(base, '开篇装配'), { recursive: true });
  mkdirSync(path.join(base, '旧记录-01'), { recursive: true });
  mkdirSync(path.join(base, '旧记录-02'), { recursive: true });
  // Quiet project with only historical folder
  mkdirSync(path.join(wsDir, 'quiet', '文档', '任务记录', '历史归档'), { recursive: true });

  writeFileSync(path.join(base, '前置建模', '需求说明.md'), '# 前置建模\n状态：进行中\n');
  writeFileSync(path.join(base, '开篇装配', '需求说明.md'), '# 开篇装配\n状态：进行中\n依赖：前置建模, 旧记录-01\n');
  writeFileSync(path.join(base, '旧记录-01', '需求说明.md'), '# 旧记录-01\n');
  writeFileSync(path.join(base, '旧记录-02', '需求说明.md'), '# 旧记录-02\n');
  writeFileSync(path.join(wsDir, 'quiet', '文档', '任务记录', '历史归档', '需求说明.md'), '# 历史\n');

  assert.deepEqual(parseBriefLifecycle('状态：待验收\n依赖：A, B'), { state: 'review', depends_on: ['A', 'B'] });

  writeFileSync(cfgPath, JSON.stringify({
    lang: 'zh',
    workspaceRoot: wsDir,
    runtimeRoot: path.join(root, 'runtime'),
    autoLearn: { enabled: false },
    engines: {},
    boardRoutes: [{ taskDirectory: 'alpha/文档/任务记录/开篇装配' }],
  }));

  const ctx = createContext(cfgPath);
  defer(() => ctx.close());

  const initial = enrichWorkspaceProjects(ctx, discoverWorkspace(ctx.config));
  assert.equal(initial[0].name, 'alpha');
  assert.equal(initial[0].has_active, true);
  assert.equal(initial[0].active_count, 2);
  assert.equal(initial[0].history_count, 2);
  assert.equal(initial[1].name, 'quiet');
  assert.equal(initial[1].has_active, false);

  const upstream = initial[0].tasks.find(item => item.name === '前置建模');
  const downstream = initial[0].tasks.find(item => item.name === '开篇装配');
  const oldTask = initial[0].tasks.find(item => item.name === '旧记录-01');
  assert.equal(upstream.active, true);
  assert.equal(oldTask.active, false);
  assert.equal(downstream.waiting, true);
  assert.deepEqual(downstream.waiting_on, ['前置建模']);
  assert.equal(downstream.dependencies.find(d => d.name === '旧记录-01').satisfied, true);
  assert.equal(downstream.dependencies.find(d => d.name === '前置建模').satisfied, false);

  // Closing upstream task automatically folds it into history AND unblocks downstream!
  setTaskLifecycle(ctx, { scope: upstream.scope, state: 'done' });
  const afterClose = enrichWorkspaceProjects(ctx, discoverWorkspace(ctx.config));
  const upstreamAfter = afterClose[0].tasks.find(item => item.name === '前置建模');
  const downstreamAfter = afterClose[0].tasks.find(item => item.name === '开篇装配');
  assert.equal(upstreamAfter.active, false);
  assert.equal(upstreamAfter.state, 'done');
  assert.equal(downstreamAfter.waiting, false);
  assert.deepEqual(downstreamAfter.waiting_on, []);
  assert.equal(afterClose[0].active_count, 1);
  assert.equal(afterClose[0].history_count, 3);

  // Claiming a closed/archived task as controller automatically reactivates it
  const rawCfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  rawCfg.boardRoutes.push({ taskDirectory: 'alpha/文档/任务记录/前置建模' });
  writeFileSync(cfgPath, JSON.stringify(rawCfg));
  claimController(ctx, { scope: upstream.scope, engine: 'codex' });
  const handoffReopened = readHandoff(ctx, { scope: upstream.scope });
  assert.equal(handoffReopened.lifecycle.active, true);
  assert.equal(handoffReopened.lifecycle.state, 'active');

  // UI exposes /project-view.js, sidebar search, and CSRF-protected /api/task/state
  const { server, url } = await createUiServer(ctx, { port: 0 });
  defer(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const html = await (await fetch(url)).text();
  assert.match(html, /id="nav-search"/);
  assert.match(html, /id="project-view"/);
  assert.match(html, /id="task-state-btn"/);
  assert.equal((await fetch(url + '/project-view.js')).status, 200);
  const token = html.match(/<meta name="goalos-token" content="([0-9a-f]{64})">/)[1];
  assert.equal((await fetch(url + '/api/task/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: upstream.scope, state: 'done' }),
  })).status, 403);
  const updatedRes = await fetch(url + '/api/task/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goalos-token': token },
    body: JSON.stringify({ scope: upstream.scope, state: 'done' }),
  });
  assert.equal(updatedRes.status, 200);
  assert.equal((await updatedRes.json()).lifecycle.state, 'done');
});
