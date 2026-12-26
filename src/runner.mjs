import { afterCommit } from './recovery.mjs';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { postMessage, readReturnReceipts, sendBoardReturns } from './board.mjs';
import { assertAllowedCwd, ensureRuntimeLayout, preferredLayoutFile, resolveProject, validateScope } from './config.mjs';
import { selectInjectedLearnings } from './learning.mjs';
import { primeSeat, resolveWorkerRole } from './seat-routes.mjs';
import { fileText, securePath } from './ui/fs-api.mjs';
import { recordWorkerSkills, resolveRoleSkills, workerRole } from './skills.mjs';
import { bindBoardTask, diskScope, findWorkspaceItem } from './workspace.mjs';
import { bindWorkerReturn, boardControllerTransport, chatForScope } from './worker-returns.mjs';

const stopProcesses = new WeakMap();
const taskkill = promisify(execFile);
const SESSION_ID = /^\s*(?:session\s*id|会话\s*(?:id|编号))\s*[:=：]\s*([A-Za-z0-9_-]{6,})\s*$/i;

function withOpenDb(ctx, run) {
  if (!ctx.db || ctx.db.isOpen === false) return;
  try {
    return run(ctx.db);
  } catch (error) {
    // SQLite in older Node 22 releases does not expose isOpen.
    if (error.code !== 'ERR_INVALID_STATE' || !/database is not open/i.test(error.message)) throw error;
  }
}

function waitForExit(child, timeout) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = exited => {
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeout);
    child.once('exit', onExit);
  });
}

async function terminateChild(child, wrapped) {
  const exited = () => child.exitCode !== null || child.signalCode !== null || !child.pid;
  if (exited()) return;
  try {
    // Kill a command wrapper's tree while the wrapper still has a PID.
    if (!wrapped && child.kill() && await waitForExit(child, 800)) return;
    if (exited()) return;
    if (process.platform === 'win32') {
      await taskkill('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 });
    } else {
      child.kill('SIGKILL');
    }
    if (!await waitForExit(child, 2000)) throw new Error('Worker process did not exit.');
  } catch (cause) {
    if (!exited()) throw Object.assign(new Error('Could not terminate the worker process.', { cause }), { status: 503 });
  }
}

function formatInjectedLessons(lessons, en, task) {
  const scopeLabel = item => {
    const level = item.scope_level || (item.project === 'common' ? 'common' : 'project');
    if (en) return level === 'common' ? 'Common' : level === 'task' ? 'This task' : 'Project';
    return level === 'common' ? '通用' : level === 'task' ? '本任务' : '本项目';
  };
  const prefix = item => task ? '#' + item.id + ' ' : '';
  return lessons.map(item => en
    ? `- [${scopeLabel(item)}] ${prefix(item)}${item.pattern}: When: ${item.when_it_happens} | Limits: ${item.scope_limit} | Consider: ${item.good_example} | Avoid: ${item.bad_example} | Check: ${item.check_how}`
    : `- 【${scopeLabel(item)}】${prefix(item)}${item.pattern}｜触发：${item.when_it_happens}｜限制：${item.scope_limit}｜建议：${item.good_example}｜避免：${item.bad_example}｜自检：${item.check_how}`
  ).join('\n');
}

function buildWorkerPrompt(ctx, project, role, taskPrompt, allowedCwd, en, { task, lessons, skillBundle, scope }) {
  const sections = en ? [
    '[GoalOS Isolated Worker Assignment]',
    `Project: ${task?.project ?? project.id} | Role: ${role} | Allowed Working Directory: ${allowedCwd}`,
    `Work only inside "${allowedCwd}". Leave unrelated projects and credentials untouched, and do not dispatch other workers.`,
  ] : [
    '【GoalOS 隔离工位任务书】',
    `项目：${task?.project ?? project.id} ｜ 角色：${({ executor: '执行', verifier: '核验' })[role] ?? role} ｜ 允许工作的目录：${allowedCwd}`,
    `请仅在“${allowedCwd}”内工作。请勿修改无关项目或凭据，也不要派发其他工位。`,
  ];

  if (skillBundle.text) {
    sections.push(en
      ? `--- Role Skill ---\n${skillBundle.text}\n--- End Role Skill ---`
      : `--- 角色规范 ---\n${skillBundle.text}\n--- 角色规范结束 ---`);
  }

  if (task && skillBundle.catalog.length) {
    const outline = skillBundle.catalog.map(({ id, name, description, truncated }) =>
      JSON.stringify({ skill_id: id, name, description, truncated })).join('\n');
    sections.push(en
      ? `Skill directory (${skillBundle.catalog.length}/${skillBundle.catalog_size}). Use skill_read with scope "${scope}" to list more. Add skill_id to expand an applicable skill or clipped rule. Add reference_id for an example.\n${outline}`
      : `技能目录（${skillBundle.catalog.length}/${skillBundle.catalog_size}）。用 skill_read 传 scope "${scope}" 查更多，按需加 skill_id 查看正文或截断的规则，再传 reference_id 查看案例。\n${outline}`);
  }
  if (project.workerRules) {
    sections.push(en ? `Project Worker Rules Path: ${project.workerRules}` : `项目工位规则文件：${project.workerRules}`);
    if (existsSync(project.workerRules)) {
      const content = readFileSync(project.workerRules, 'utf8');
      if (Buffer.byteLength(content, 'utf8') <= 8192) {
        sections.push(en ? `--- Project Rules ---\n${content.trim()}\n--- End Project Rules ---`
          : `--- 项目规则 ---\n${content.trim()}\n--- 项目规则结束 ---`);
      }
    }
  }

  if (lessons.length > 0) {
    if (task) sections.push(en
      ? `For an assigned lesson's details use learning_history with scope "${scope}" and the numeric id after #.`
      : `如需查看本单经验详情，可用 learning_history 传 scope "${scope}" 和 # 后的数字 id。`);
    sections.push(en
      ? `--- Verified Lessons ---\nUse only if applicable. Current requirements take priority.\n${formatInjectedLessons(lessons, true, task)}\n--- End Verified Lessons ---`
      : `--- 已确认经验 ---\n仅在条件符合时参考，以本轮要求为准。\n${formatInjectedLessons(lessons, false, task)}\n--- 已确认经验结束 ---`);
  }

  sections.push(`--- ${en ? 'Task' : '任务'} ---\n${taskPrompt.trim()}`);
  return sections.join('\n\n');
}

function readTailLines(filePath, count = 25) {
  if (!existsSync(filePath)) return [];
  const text = readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-Math.max(1, count));
}

function quoteCmdArg(value) {
  const s = String(value);
  return /[\s"&|<>^()%]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function resolveSpawnSpec(engineDef, cwd, resumeSessionId) {
  const rawArgs = engineDef.mode === 'codex'
    ? (resumeSessionId
        ? ['exec', ...engineDef.argsPrefix, '-C', cwd, 'resume', resumeSessionId, '-']
        : ['exec', ...engineDef.argsPrefix, '-C', cwd, '-'])
    : [...engineDef.argsPrefix];

  const cmdLower = engineDef.command.toLowerCase();
  if (process.platform === 'win32' && (cmdLower.endsWith('.cmd') || cmdLower.endsWith('.bat'))) {
    const cmdLine = [quoteCmdArg(engineDef.command), ...rawArgs.map(quoteCmdArg)].join(' ');
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      shell: false,
      windowsVerbatimArguments: true,
    };
  }

  return { command: engineDef.command, args: rawArgs, shell: false, windowsVerbatimArguments: false };
}

function startWorkerProcess(ctx, job) {
  const {
    workerId,
    scope,
    engine,
    engineDef,
    cwd,
    role,
    fullPrompt,
    logPath,
    gpuLock,
    resumeSessionId,
    returnProof,
  } = job;

  const en = ctx.config.lang === 'en';
  const { command, args, shell, windowsVerbatimArguments } = resolveSpawnSpec(engineDef, cwd, resumeSessionId);
  const logStream = createWriteStream(logPath, { flags: 'a', encoding: 'utf8' });
  logStream.on('error', () => {});
  logStream.write(`[goalos-mcp] ${en ? 'Starting' : '启动'} ${workerId} (${engine}) · ${cwd} · ${new Date().toISOString()}\n`);

  let child;
  const env = { ...process.env, ...engineDef.env, GOALOS_SCOPE: scope, GOALOS_WORKER_ID: workerId, GOALOS_ROLE: role };
  if (returnProof) {
    delete env.CODEX_THREAD_ID;
    delete env.GOALOS_CODEX_QUEUE;
    delete env.GOALOS_CODEX_QUEUE_COMMAND;
    env.GOALOS_CONFIG = ctx.config.configPath;
    env.GOALOS_WORKER_RETURN_PROOF = returnProof;
  }
  try {
    child = spawn(command, args, {
      cwd,
      shell,
      windowsVerbatimArguments,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
  } catch (err) {
    logStream.write(`[goalos-mcp] ${en ? 'Could not start worker: ' : '无法启动工位：'}${err.message}\n`);
    logStream.end();
    finalizeWorker(ctx, job, 1, err.message);
    pumpGpuQueue(ctx, gpuLock);
    return;
  }

  ctx.activeProcesses.set(workerId, child);
  ctx.db.prepare('UPDATE workers SET status = ?, pid = ? WHERE worker_id = ?').run('running', child.pid ?? null, workerId);
  const transport = job.returnTransport;
  let delivering;
  const pollReturns = () => {
    if (delivering || !returnProof || !transport || ctx.db.isOpen === false) return;
    delivering = sendBoardReturns(ctx, { workerId, scope, transport }).catch(error => {
      if (ctx.db.isOpen !== false) console.error('[goalos-mcp] Worker return poll failed:', error.message);
    }).finally(() => { delivering = undefined; });
  };
  const returnTimer = returnProof && transport ? setInterval(pollReturns, 500) : null;
  returnTimer?.unref();

  let settled = false;
  let stopRequested = false;
  let stopping;
  let completion;
  const finishOnce = (code, errMsg) => {
    if (settled) return;
    settled = true;
    clearInterval(returnTimer);
    // The worker can post just before closing its stdout.
    if (delivering) void delivering.then(pollReturns);
    else pollReturns();
    completion = () => {
      ctx.activeProcesses.delete(workerId);
      if (!finalizeWorker(ctx, job, code, errMsg)) return;
      pumpGpuQueue(ctx, gpuLock);
    };
    logStream.end(() => { if (!stopRequested) completion(); });
  };
  stopProcesses.set(child, () => {
    if (stopping) return stopping;
    stopRequested = true;
    stopping = terminateChild(child, windowsVerbatimArguments).catch(error => {
      stopRequested = false;
      stopping = undefined;
      completion?.();
      throw error;
    });
    return stopping;
  });

  let lineBuf = '';
  let startupHeader = engineDef.mode === 'codex';
  let sessionCaptured = Boolean(resumeSessionId);
  const saveSession = line => {
    const fromHeader = startupHeader || engineDef.mode !== 'codex';
    if(startupHeader){
      const header=line.match(/^(model|reasoning effort):\s*([a-z0-9][\w./:+-]{0,95})\s*$/i);
      if(header)withOpenDb(ctx,db=>{
        const column=header[1].toLowerCase()==='model'?'model':'effort';
        db.prepare(`INSERT INTO member_runtime(scope,actor_id,${column}) VALUES(?,?,?)
          ON CONFLICT(scope,actor_id) DO UPDATE SET ${column}=excluded.${column}`).run(scope,workerId,header[2]);
      });
      if(SESSION_ID.test(line)||/^(user|assistant|codex)$/.test(line.trim()))startupHeader=false;
    }
    const match = line.match(SESSION_ID);
    if (sessionCaptured || !fromHeader || !match) return;
    sessionCaptured = true;
    withOpenDb(ctx, db => {
      db.prepare('UPDATE workers SET session_id = ? WHERE worker_id = ?').run(match[1], workerId);
    });
  };
  const handleChunk = text => {
    logStream.write(text);
    lineBuf += text;
    const lines = lineBuf.split(/\r?\n/);
    lineBuf = lines.pop() ?? '';
    for (const line of lines) saveSession(line);
  };

  child.stdout?.setEncoding('utf8').on('data', handleChunk);
  child.stderr?.setEncoding('utf8').on('data', handleChunk);
  child.stdin?.on('error', () => {});
  child.stdin?.end(fullPrompt + '\n', error => {
    // A successful pipe write does not prove the engine used its contents.
    if (!error && child.pid) withOpenDb(ctx, db => {
      db.prepare('UPDATE worker_skill_runs SET input_sent_at=? WHERE worker_id=?')
        .run(new Date().toISOString(), workerId);
    });
  });

  child.on('error', err => {
    if (settled || stopRequested) return;
    logStream.write(`\n[goalos-mcp] ${en ? 'Process error: ' : '进程异常：'}${err.message}\n`);
    finishOnce(1, err.message);
  });

  child.on('close', (code, signal) => {
    if (settled) return;
    saveSession(lineBuf);
    const exitCode = typeof code === 'number' ? code : 1;
    const errMsg = signal
      ? (en ? `Terminated by signal ${signal}` : `进程因信号 ${signal} 终止`)
      : exitCode !== 0 ? (en ? `Exited with code ${exitCode}` : `进程退出，退出码为 ${exitCode}`) : null;
    logStream.write(`\n[goalos-mcp] ${en ? 'Exit code: ' : '退出码：'}${exitCode}${signal ? ` · ${signal}` : ''} · ${new Date().toISOString()}\n`);
    finishOnce(exitCode, errMsg);
  });
}

function finalizeWorker(ctx, job, exitCode, errMsg) {
  const { workerId, scope, name, logPath } = job;
  const status = exitCode === 0 ? 'completed' : 'failed';
  const endedAt = new Date().toISOString();

  return withOpenDb(ctx, db => {
    const updated = db.prepare(
      "UPDATE workers SET status = ?, exit_code = ?, error_message = ?, ended_at = ? WHERE worker_id = ? AND status = 'running'"
    ).run(status, exitCode, errMsg, endedAt, workerId);
    if (!updated.changes) return false;

    if(diskScope(scope)) afterCommit({db,config:ctx.config},scope,{});
    const tail = diskScope(scope) ? '' : readTailLines(logPath, 6).filter(line => line.trim() && !line.startsWith('[goalos-mcp]')).join(' | ').slice(0, 260);
    const summary = ctx.config.lang === 'en'
      ? `Worker "${name}" (${workerId}) ${exitCode === 0 && diskScope(scope) ? 'process exited' : status} with exit code ${exitCode}. Log: ${logPath}${tail ? ` | Recent output: ${tail}` : ''}`
      : `工位“${name}” (${workerId}) ${exitCode === 0 ? (diskScope(scope) ? '进程已退出' : '已完成') : '执行失败'}，退出码 ${exitCode}。日志：${logPath}${tail ? ` ｜ 最近输出：${tail}` : ''}`;
    postMessage(ctx, {
      scope,
      sender: name,
      sender_role: 'worker',
      kind: exitCode === 0 ? 'worker_done' : 'worker_error',
      text: summary,
      worker_id: workerId,
    });
    return true;
  });
}

function pumpGpuQueue(ctx, gpuLock) {
  if (!gpuLock) return;
  withOpenDb(ctx, db => {
    const runningHolder = db.prepare(
      `SELECT worker_id FROM workers WHERE gpu_lock = ? AND status = 'running' LIMIT 1`
    ).get(gpuLock);
    if (runningHolder) return;
    const nextJob = ctx.gpuQueues.get(gpuLock)?.shift();
    if (nextJob) startWorkerProcess(ctx, nextJob);
  });
}

export function dispatchWorker(ctx, {
  scope,
  name = 'worker',
  engine,
  cwd,
  prompt,
  role: requestedRole,
  resume_worker_id,
  boardReply = false,
  gpu_lock = null,
  notify_origin,
}, {fromBoardWatcher = false} = {}) {
  validateScope(scope);
  const returnTransport = diskScope(scope)
    ? (fromBoardWatcher ? boardControllerTransport(ctx, scope) : chatForScope(ctx, scope)) : null;
  notify_origin ??= Boolean(returnTransport);
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new Error('dispatch_worker requires a non-empty "prompt".');
  }
  const task = diskScope(scope) ? findWorkspaceItem(ctx.config, scope) : null;
  const project = task ? bindBoardTask(ctx.config, task) : resolveProject(ctx.config, scope);
  ensureRuntimeLayout(ctx.config, project.id);

  const engineDef = ctx.config.engines[engine];
  if (!engineDef) {
    throw new Error(`Engine "${engine}" is not registered in config.engines.`);
  }
  const targetCwd = task
    ? assertAllowedCwd({ root: task.directory, allowedCwds: [task.directory] }, cwd)
    : assertAllowedCwd(project, cwd);

  let resumeSessionId = null;
  if (resume_worker_id) {
    const prev = ctx.db.prepare('SELECT session_id, scope FROM workers WHERE worker_id = ?').get(resume_worker_id);
    if (!prev || prev.scope !== scope) {
      throw new Error(`Cannot resume unknown worker "${resume_worker_id}" in scope "${scope}".`);
    }
    if (!prev.session_id) {
      throw new Error(`Worker "${resume_worker_id}" has no recorded session_id to resume.`);
    }
    resumeSessionId = prev.session_id;
  }

  const workerId = `wrk_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const outputNames=task ? [...prompt.matchAll(/(?:撰写|写一份(?:短稿|初稿)?|交付|提交|生成|补交|write|deliver|submit)\s*[《`]([^》`\r\n]+\.md)[》`]/gi)].map(m=>m[1]) : [];
  const output=new Set(outputNames).size===1 ? ' 《'+outputNames[0]+'》' : '';
  const cleanName = String(name || 'worker').replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 48);
  const { role, source } = resolveWorkerRole(ctx, { scope, directory: task?.directory, seat: cleanName,
    requested: requestedRole, resumeId: resume_worker_id });
  const boardFileName = task?.board_file ?? preferredLayoutFile(ctx.config, 'board');
  const processFileName = task?.process_file ?? preferredLayoutFile(ctx.config, 'process');
  const sourceBoard = task ? path.join(task.directory, boardFileName) : null;
  if (sourceBoard) primeSeat(ctx, scope, cleanName, sourceBoard);
  const logPath = path.join(ctx.config.runtimeRoot, 'projects', project.id, 'logs', `${workerId}_${cleanName}.log`);
  const en = ctx.config.lang === 'en';
  const recordRule=en
    ? `Use the task’s existing numbered assignment. At a meaningful step, record what finished, what remains or what failed, with evidence, in ${processFileName}. Read and reply on ${boardFileName} for handoffs. Respect the task’s write scope.`
    : `按原单的编号做。步骤完成、遇阻或失败时，在本任务已有的${processFileName} 署名记下对应步骤、实际结果和依据。派单与回传读写同一个${boardFileName}。遵守本单写入范围。`;
  const replyRule = !boardReply ? '' : en
    ? `\nThis is a board message to @${cleanName}. Answer it under your own name in the original ${boardFileName}. A status question asks for a report only.`
    : `\n这是原留言板发给 @${cleanName} 的留言。请在本任务原${boardFileName} 署本岗位名直接回答来信。询问进度只需回报当前步骤、已做和待做。`;
  const submitRule = en
    ? `\nFor the actual final submission, use GoalOS board_post with scope "${scope}", kind "submission", your signed Markdown, and artifact_path relative to the task (if any). This writes the original board. Use kind "note" for progress or replies. If unavailable, use the original board and mark the submission as a manual return.`
    : `\n实际交稿请用 GoalOS board_post，scope 为 "${scope}"，kind 为 "submission"，text 为署名 Markdown，有原件时 artifact_path 填任务内相对路径。该调用写入同一张原留言板。进度及答复用 kind "note"。工具不可用时写回原板并注明手工回传。`;
  // Never rank on boilerplate. A continuation alone has no topic, so use
  // only this work order's brief and the same seat's earlier assignment.
  const retrieval = lessonContext(ctx, { scope, task, role, seat: cleanName, prompt });
  const lessons = selectInjectedLearnings(ctx, { scope, role, text: retrieval });
  const promptLessons = JSON.stringify(lessons.map(({ id, updated_at }) => ({ id, updated_at })));
  const skillBundle = resolveRoleSkills(ctx.config, {
    role,
    projectName: task?.project ?? project.id,
    projectId: project.id,
    projectDir: task?.project_dir ?? project.root,
    includeCatalog: !!task,
  });
  const fullPrompt = buildWorkerPrompt(ctx, project, role, task ? recordRule+replyRule+submitRule+'\n\n'+prompt : prompt, targetCwd, en, { lessons, task, skillBundle, scope });
  const startedAt = new Date().toISOString();
  const lockKey = gpu_lock ? String(gpu_lock) : null;

  const lockBusy = lockKey && Boolean(
    ctx.db.prepare(`SELECT worker_id FROM workers WHERE gpu_lock = ? AND status = 'running' LIMIT 1`).get(lockKey)
  );

  const insertWorker = () => ctx.db.prepare(
    `INSERT INTO workers (worker_id, scope, name, engine, cwd, session_id, gpu_lock, status, log_path, prompt_preview, started_at, prompt_lessons)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(workerId, scope, cleanName, engine, targetCwd, resumeSessionId, lockKey, lockBusy ? 'queued' : 'running', logPath, prompt.trim().slice(0, 160), startedAt, promptLessons);
  let returnProof;
  ctx.db.prepare('BEGIN IMMEDIATE').run();
  try {
    insertWorker();
    recordWorkerSkills(ctx.db, { workerId, role, source, skills: skillBundle.audit, startedAt });
    if (sourceBoard) {
      returnProof = bindWorkerReturn(ctx, { scope, workerId, sourceBoard, notifyOrigin: notify_origin === true, transport: returnTransport });
    }
    ctx.db.prepare('COMMIT').run();
  } catch (error) {
    ctx.db.prepare('ROLLBACK').run();
    throw error;
  }

  postMessage(ctx, {
    scope,
    sender: 'controller',
    sender_role: 'controller',
    kind: 'dispatch',
    text: en
      ? `Dispatched ${cleanName} (${workerId}) via ${engine}.${output}${lockBusy ? ` Waiting for GPU lock ${lockKey}.` : ''}`
      : `已通过 ${engine} 派发工位“${cleanName}” (${workerId})。${output}${lockBusy ? `正在排队等待 GPU 锁 ${lockKey}。` : ''}`,
    worker_id: workerId,
  });

  const job = {
    workerId,
    scope,
    name: cleanName,
    engine,
    engineDef,
    cwd: targetCwd,
    role,
    fullPrompt,
    logPath,
    gpuLock: lockKey,
    resumeSessionId,
    returnProof,
    returnTransport: notify_origin ? returnTransport : null,
  };

  if (lockBusy) {
    if (!ctx.gpuQueues.has(lockKey)) ctx.gpuQueues.set(lockKey, []);
    ctx.gpuQueues.get(lockKey).push(job);
    return { worker_id: workerId, scope, name: cleanName, return_route: sourceBoard && notify_origin ? 'current_controller_chat' : 'board', status: 'queued', gpu_lock: lockKey, log_path: logPath };
  }

  startWorkerProcess(ctx, job);
  return { worker_id: workerId, scope, name: cleanName, return_route: sourceBoard && notify_origin ? 'current_controller_chat' : 'board', status: 'running', gpu_lock: lockKey, log_path: logPath };
}

export function getWorkerStatus(ctx, { scope, worker_id, tail_lines = 25 }) {
  validateScope(scope);
  if (diskScope(scope)) bindBoardTask(ctx.config, findWorkspaceItem(ctx.config, scope));
  else resolveProject(ctx.config, scope);

  const rows = worker_id
    ? ctx.db.prepare('SELECT * FROM workers WHERE scope = ? AND worker_id = ?').all(scope, worker_id)
    : ctx.db.prepare('SELECT * FROM workers WHERE scope = ? ORDER BY started_at DESC LIMIT 20').all(scope);

  const workers = rows.map(row => ({
    ...row,
    log_tail: readTailLines(row.log_path, tail_lines),
  }));

  const returns = diskScope(scope) ? readReturnReceipts(ctx, { scope, worker_id }).receipts : [];
  return { scope, workers, ...(diskScope(scope) && { returns }) };
}

export async function stopWorker(ctx, { scope, worker_id, reason }) {
  validateScope(scope);
  resolveProject(ctx.config, scope);
  const en = ctx.config.lang === 'en';
  const hasReason = reason !== undefined;
  if (!hasReason) reason = en ? 'Stopped by user.' : '用户主动停止。';
  if (typeof worker_id !== 'string' || !worker_id) throw new Error('A worker_id is required.');
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('A non-empty stop reason is required.');
  reason = reason.trim();

  const byId = ctx.db.prepare('SELECT * FROM workers WHERE scope = ? AND worker_id = ?');
  const worker = byId.get(scope, worker_id);
  if (!worker) throw Object.assign(new Error('Worker not found in this scope.'), { status: 404 });
  if (worker.status === 'stopped') return worker;
  const queue = ctx.gpuQueues.get(worker.gpu_lock);
  const queuedIndex = worker.status === 'queued' ? queue?.findIndex(job => job.workerId === worker_id) ?? -1 : -1;
  const stop = stopProcesses.get(ctx.activeProcesses.get(worker_id));
  if (worker.status === 'running' && stop) await stop();
  else if (queuedIndex === -1) {
    throw Object.assign(new Error('Worker is not active in this GoalOS process.'), { status: 409 });
  }

  const updated = withOpenDb(ctx, db => db.prepare(
    "UPDATE workers SET status = 'stopped', ended_at = ?, error_message = ? WHERE worker_id = ? AND status IN ('running', 'queued')"
  ).run(new Date().toISOString(), reason, worker_id));
  if (!updated) {
    ctx.activeProcesses.delete(worker_id);
    throw Object.assign(new Error(en ? 'GoalOS closed before saving the stop receipt.' : 'GoalOS 已关闭，未能保存停止回执。'), { status: 409 });
  }
  if (updated.changes) {
    ctx.activeProcesses.delete(worker_id);
    if (queuedIndex !== -1) queue.splice(queuedIndex, 1);
    try {
      postMessage(ctx, {
        scope, sender: 'owner', sender_role: 'owner', kind: 'worker_stopped',
        text: en
          ? `Worker "${worker.name}" (${worker_id}) was stopped by the owner.${hasReason ? ` Reason: ${reason}` : ''}`
          : `工位“${worker.name}” (${worker_id}) 已由所有者停止。${hasReason ? `原因：${reason}` : ''}`,
        worker_id,
      });
    } finally {
      pumpGpuQueue(ctx, worker.gpu_lock);
    }
  }
  return byId.get(scope, worker_id);
}

const continuation = /^(?:继续(?:吧|做|执行|上次的)?|接着做|按原计划继续|resume|continue|go (?:ahead|on)|keep going)[\s.!。！]*$/iu;

function lessonContext(ctx, { scope, task, role, seat, prompt }) {
  if (!continuation.test(prompt.trim()) || ctx.config.autoLearn.maxInject === 0) return prompt;
  const recent = ctx.db.prepare(`SELECT worker_id, prompt_preview FROM workers WHERE scope=? AND name=?
    ORDER BY started_at DESC,rowid DESC LIMIT 20`).all(scope, seat);
  const prior = recent.find(row => row.prompt_preview && !continuation.test(row.prompt_preview.trim())
    && workerRole(ctx, scope, row.worker_id) === role);
  let brief = '';
  if (task?.brief_file) {
    try {
      brief = fileText(securePath([task.directory], task.files[task.brief_file]), 8192, 'head');
    } catch { /* An optional retrieval hint must not block a dispatch. */ }
  }
  return [task?.task, brief, prior?.prompt_preview].filter(Boolean).join(' ');
}
