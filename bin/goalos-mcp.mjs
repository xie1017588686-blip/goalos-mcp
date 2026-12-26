#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewLearningCandidate, triggerAutoLearning } from '../src/auto-learn.mjs';
import { postMessage, postWorkerMessage, readBoard, waitBoard } from '../src/board.mjs';
import { scanCleanup } from '../src/cleanup.mjs';
import { previewTempRecoveryOnDisk, restoreTempRecovery } from '../src/temp-recovery.mjs';
import { resolveConfigPath } from '../src/config.mjs';
import { createContext } from '../src/db.mjs';
import { serveWatcher, launchWatcher } from '../src/watch-service.mjs';
import { claimController, parkHandoff, readHandoff } from '../src/handoff.mjs';
import { queryLearning } from '../src/learning.mjs';
import { runMcpServer } from '../src/mcp.mjs';
import { getWorkerStatus } from '../src/runner.mjs';
import { createUiServer } from '../src/ui.mjs';
import { createTaskScaffold, initWorkspace } from '../src/workspace-init.mjs';
import { attachChat, codexQueueHost, workerReturnIdentity } from '../src/worker-returns.mjs';

function parseFlags(argv) {
  let configPath;
  let controllerMode = process.env.GOALOS_MODE === 'controller';
  let uiMode = false;
  let focusMode = false;
  let uiReadOnly = false;
  let port;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--config') {
      configPath = argv[++i];
    } else if (arg === '--controller') {
      controllerMode = true;
    } else if (arg === '--focus') {
      focusMode = true;
    } else if (arg === '--ui') {
      uiMode = true;
    } else if (arg === '--read-only') {
      uiReadOnly = true;
    } else if (arg === '--port') {
      port = Number(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      positional.push('help');
    } else {
      positional.push(arg);
    }
  }
  return { configPath, controllerMode, focusMode, uiMode, uiReadOnly, port, positional };
}

function parseJsonArg(value) {
  if (!value) return {};
  return JSON.parse(value.replace(/^\uFEFF/, ''));
}

function printHelp() {
  console.log(`goalos-mcp v${JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version}

Usage:
  goalos-mcp [--config <path>] [--controller [--focus]]     Start MCP with an optional short controller entry
  goalos-mcp --ui [--read-only] [--port <n>]               Start local workbench (127.0.0.1)
  goalos-mcp --controller --ui [--port <n>]               Start controller MCP and its workbench together
  goalos-mcp init [--dir <path> | --bind <path>] [--lang zh|en] [--task-dir <rel>] [--dry-run] [--force]
                                                           Initialize default workspace or bind existing directory
  goalos-mcp new-task <project> <task> [--goal <text>] [--authorize]
                                                           Scaffold a new task folder following config.layout
  goalos-mcp init-config [--out <path>]                    Write example config.json
  goalos-mcp handoff <json|scope>                          Read handoff status
  goalos-mcp watch-board                                   Follow authorized Markdown board routes
  goalos-mcp claim '{"scope":"...","engine":"..."}'        Claim controller lease
  goalos-mcp park '{"scope":"...","reason":"..."}'         Park handoff note
  goalos-mcp board-read <json|scope>                       Read board messages
  goalos-mcp board-post '{"scope":"...","text":"..."}'     Post message to board
  goalos-mcp board-wait '{"scope":"...","since":0}'        Wait for board events
  goalos-mcp worker-status <json|scope>                    Inspect workers
  goalos-mcp learning-query ['{"project":"..."}']          Query lessons learned
  goalos-mcp learning-run <scope> [--note <text>] [--force] Run read-only learning extraction
  goalos-mcp learning-review '{"candidate_id":"...","action":"approve","target_scope":"project"}'
                                                           Approve or reject a pending learning candidate
  goalos-mcp cleanup-temp-preview [scope]                 Preview registered temporary directories
  goalos-mcp cleanup-temp-restore <id>                      Restore one staged temporary directory
  goalos-mcp cleanup-scan <json|scope>                     Scan cleanup candidates`);
}

function readSubFlags(args) {
  const opts = { rest: [], taskDirs: [] };
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--dir') opts.dir = args[++i];
    else if (token === '--bind') opts.bind = args[++i];
    else if (token === '--lang') opts.lang = args[++i];
    else if (token === '--task-dir') opts.taskDirs.push(args[++i]);
    else if (token === '--project') opts.project = args[++i];
    else if (token === '--task') opts.task = args[++i];
    else if (token === '--goal') opts.goal = args[++i];
    else if (token === '--note') opts.note = args[++i];
    else if (token === '--out') opts.out = args[++i];
    else if (token === '--dry-run') opts.dryRun = true;
    else if (token === '--force') opts.force = true;
    else if (token === '--authorize') opts.authorize = true;
    else if (token === '--no-grant') opts.noGrant = true;
    else opts.rest.push(token);
  }
  return opts;
}

async function main() {
  const { configPath, controllerMode, focusMode, uiMode, uiReadOnly, port, positional } = parseFlags(process.argv.slice(2));
  const [command, rawArg] = positional;
  const workerProof = process.env.GOALOS_WORKER_RETURN_PROOF;
  if (workerProof && command && !['board-post', 'board-read', 'help'].includes(command)) {
    throw new Error('This worker launch can only use its task board.');
  }

  if (command === 'help') {
    printHelp();
    return;
  }

  if (command === 'init') {
    const opts = readSubFlags(positional.slice(1));
    const mode = opts.bind ? 'bind' : 'scaffold';
    const workspaceRoot = opts.bind || opts.dir || opts.rest[0];
    const result = initWorkspace({
      configPath: opts.out || configPath,
      workspaceRoot,
      lang: opts.lang === 'en' ? 'en' : 'zh',
      mode,
      projectName: opts.project,
      taskName: opts.task,
      taskDirs: opts.taskDirs.length ? opts.taskDirs : undefined,
      autoGrantStarter: !opts.noGrant,
      dryRun: Boolean(opts.dryRun),
      force: Boolean(opts.force),
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'init-config') {
    const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const templatePath = path.join(pkgRoot, 'templates', 'goalos.config.example.json');
    const outFlagIdx = positional.indexOf('--out');
    const dest = outFlagIdx >= 0 && positional[outFlagIdx + 1]
      ? path.resolve(positional[outFlagIdx + 1])
      : resolveConfigPath(configPath);
    if (existsSync(dest)) {
      throw new Error(`Config already exists at ${dest}. Refusing to overwrite.`);
    }
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(templatePath, dest);
    console.log(JSON.stringify({ status: 'created', config_path: dest }));
    return;
  }

  if (command === 'cleanup-temp-preview') {
    console.log(JSON.stringify(previewTempRecoveryOnDisk(configPath, rawArg), null, 2));
    return;
  }
  const ctx = createContext(configPath);
  if (workerProof) {
    try {
      const worker = workerReturnIdentity(ctx, workerProof);
      if (!command) {
        await runMcpServer(ctx, { workerProof });
      } else {
        const args = parseJsonArg(rawArg);
        if (args.scope !== worker.scope) throw new Error('Worker can access only its launched task board.');
        const result = command === 'board-post' ? postWorkerMessage(ctx, workerProof, args) : readBoard(ctx, args);
        console.log(JSON.stringify(result, null, 2));
      }
    } finally {
      ctx.close();
    }
    return;
  }

  if (command === 'attach-chat') {
    try { console.log(JSON.stringify(attachChat(ctx, rawArg))); } finally { ctx.close(); }
    return;
  }
  if (controllerMode) {
    // A nested client's MCP process may inherit the parent thread ID. Only the
    // claiming chat's shell can attest its identity for a stdio connection.
    ctx.allowShellBinding = !command && process.env.GOALOS_CODEX_QUEUE === '1';
    if (!ctx.allowShellBinding) ctx.returnHost = codexQueueHost();
  }

  if (command === 'watch-board') {
    serveWatcher(ctx);
    return;
  }

  if (uiMode) {
    const readOnly = uiReadOnly || ctx.config.ui.readOnly;
    const { server, url } = await createUiServer(ctx, {
      port: Number.isInteger(port) ? port : ctx.config.ui.port,
      readOnly,
    });
    const address = JSON.stringify({ status: 'listening', url, mode: readOnly ? 'read_only' : 'interactive' });
    ctx.workbenchUrl = url;
    if(ctx.config.workspaceView && !readOnly) launchWatcher(ctx);
    if (!controllerMode) {
      console.log(address);
      return;
    }
    console.error(address);
    try {
      await runMcpServer(ctx, { controllerMode, focusMode });
      // Keep the database open while already dispatched workers finish.
      while (ctx.activeProcesses.size) await new Promise(resolve => setTimeout(resolve, 100));
    } finally {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
      ctx.close();
    }
    return;
  }

  if (!command) {
    try {
      await runMcpServer(ctx, { controllerMode, focusMode });
    } finally {
      ctx.close();
    }
    return;
  }

  try {
    const asObj = arg => (arg && arg.trim().startsWith('{') ? parseJsonArg(arg) : arg ? { scope: arg } : {});
    let result;
    switch (command) {
      case 'handoff':
        result = readHandoff(ctx, asObj(rawArg));
        break;
      case 'claim':
        result = claimController(ctx, parseJsonArg(rawArg));
        break;
      case 'park':
        result = parkHandoff(ctx, parseJsonArg(rawArg));
        break;
      case 'board-read':
        result = readBoard(ctx, asObj(rawArg));
        break;
      case 'board-post':
        result = postMessage(ctx, parseJsonArg(rawArg));
        break;
      case 'board-wait':
        result = await waitBoard(ctx, asObj(rawArg));
        break;
      case 'worker-status':
        result = getWorkerStatus(ctx, asObj(rawArg));
        break;
      case 'new-task': {
        const opts = readSubFlags(positional.slice(1));
        const [project, task] = opts.rest;
        result = createTaskScaffold(ctx.config, {
          project: opts.project || project,
          task: opts.task || task,
          goal: opts.goal || '',
          authorize: Boolean(opts.authorize),
        });
        break;
      }
      case 'learning-query':
        result = queryLearning(ctx, rawArg ? parseJsonArg(rawArg) : {});
        break;
      case 'learning-run': {
        const opts = readSubFlags(positional.slice(1));
        const scopeArg = opts.rest[0];
        const started = triggerAutoLearning(ctx, {
          scope: scopeArg,
          trigger_source: 'cli_manual',
          context_note: opts.note || '',
          force: Boolean(opts.force),
        });
        if (started._promise) {
          const done = await started._promise;
          const { _promise, ...meta } = started;
          result = { ...meta, result: done };
        } else {
          result = started;
        }
        break;
      }
      case 'learning-review':
        result = reviewLearningCandidate(ctx, parseJsonArg(rawArg));
        break;
      case 'cleanup-temp-restore':
        result = restoreTempRecovery(ctx, rawArg);
        break;
      case 'cleanup-scan':
        result = scanCleanup(ctx, asObj(rawArg));
        break;
      default:
        throw new Error(`Unknown command "${command}". Run with --help for usage.`);
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    ctx.close();
  }
}

main().catch(err => {
  console.error(JSON.stringify({ status: 'error', reason: err.message }));
  process.exitCode = 1;
});
