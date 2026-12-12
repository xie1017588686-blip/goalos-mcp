import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { ensureRuntimeLayout, matchLayoutFile, refreshBoardConfig, workspaceRoots } from './config.mjs';
import { queryLearning, recordLearning } from './learning.mjs';
import { blockedName, fileText, securePath } from './ui/fs-api.mjs';
import { resolveScopeTarget } from './workspace.mjs';

const VALID_ROLES = new Set(['controller', 'executor', 'verifier', 'research', 'all']);
const VALID_SCOPES = new Set(['task', 'project', 'common']);
const ACCEPTANCE_RE = /(?:主控验收|验收\s*[｜|：:]\s*(?:通过|退回|合格|不通过)|复核\s*[｜|：:]?\s*(?:通过|退回)|acceptance\s*[:|]\s*(?:pass|passed|accept|accepted|reject|rejected|return|returned)|verdict\s*[:|]\s*(?:pass|accept|reject|return))/i;

function withOpenDb(ctx, run) {
  if (!ctx.db || ctx.db.isOpen === false) return undefined;
  try {
    return run(ctx.db);
  } catch (error) {
    if (error.code !== 'ERR_INVALID_STATE' || !/database is not open/i.test(error.message)) throw error;
    return undefined;
  }
}

export function isAcceptanceMessage(kind, text) {
  if (['review', 'verdict', 'acceptance'].includes(String(kind ?? '').toLowerCase())) return true;
  return typeof text === 'string' && ACCEPTANCE_RE.test(text);
}

export function resolveLearningEngine(config) {
  const configured = config.autoLearn?.engine || 'auto';
  const engines = config.engines ?? {};
  if (configured !== 'auto') {
    return engines[configured] ?? null;
  }
  return engines.codex ?? engines.claude ?? Object.values(engines)[0] ?? null;
}

function quoteCmdArg(value) {
  const s = String(value);
  return /[\s"&|<>^()%]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function resolveLearnerSpawnSpec(engineDef, cwd) {
  let rawArgs;
  if (engineDef.mode === 'codex') {
    const prefix = [...(engineDef.argsPrefix ?? [])];
    const hasSandbox = prefix.some(arg => arg === '--sandbox' || arg === '-s' || arg.startsWith('--sandbox='));
    const sandboxArgs = hasSandbox ? [] : ['--sandbox', 'read-only'];
    rawArgs = ['exec', ...sandboxArgs, ...prefix, '-C', cwd, '-'];
  } else {
    rawArgs = [...(engineDef.argsPrefix ?? [])];
  }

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

function hashText(text) {
  return createHash('sha256').update(text || '').digest('hex').slice(0, 24);
}

function hashTaskFiles(roots, dir) {
  if (!dir || !existsSync(dir)) return { hash: '', summary: [] };
  try {
    const real = securePath(roots, dir);
    const items = readdirSync(real, { withFileTypes: true })
      .filter(e => !e.isSymbolicLink() && !e.name.startsWith('.') && !blockedName(e.name))
      .map(e => {
        const full = path.join(real, e.name);
        const st = lstatSync(full, { throwIfNoEntry: false });
        return st ? { name: e.name, type: e.isDirectory() ? 'dir' : 'file', size: st.size, mtime: Math.floor(st.mtimeMs) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      hash: hashText(JSON.stringify(items)),
      summary: items.slice(0, 40).map(i => `${i.name} (${i.type}, ${i.size}B)`),
    };
  } catch {
    return { hash: '', summary: [] };
  }
}

export function collectTaskDelta(ctx, scope, contextNote = '') {
  const target = resolveScopeTarget(ctx.config, scope);
  const cursor = withOpenDb(ctx, db => db.prepare('SELECT * FROM learning_cursors WHERE scope = ?').get(scope)) ?? null;
  const roots = workspaceRoots(ctx.config);

  let boardLines = 0;
  let boardDelta = '';
  let processHash = '';
  let processExcerpt = '';
  let briefExcerpt = '';
  let filesHash = '';
  let filesSummary = [];
  let defaultEvidence = target.directory;

  if (target.isDisk && target.item) {
    const { item } = target;
    const names = Object.keys(item.files ?? {});
    const briefName = matchLayoutFile(ctx.config, 'brief', names);
    const processName = matchLayoutFile(ctx.config, 'process', names);
    const boardName = matchLayoutFile(ctx.config, 'board', names);

    if (briefName) {
      briefExcerpt = fileText(securePath(roots, item.files[briefName]), 8192, 'head').slice(0, 2000);
    }
    if (processName) {
      const fullProcess = fileText(securePath(roots, item.files[processName]), 32768, 'tail');
      processHash = hashText(fullProcess);
      processExcerpt = fullProcess.slice(-3000);
      defaultEvidence = item.files[processName];
    }
    if (boardName) {
      const fullBoard = fileText(securePath(roots, item.files[boardName]), 32768, 'tail');
      const allLines = fullBoard.split(/\r?\n/);
      if (!allLines.at(-1)) allLines.pop();
      boardLines = allLines.length;
      const startIdx = cursor && cursor.board_lines <= allLines.length ? cursor.board_lines : Math.max(0, allLines.length - 40);
      boardDelta = allLines.slice(startIdx).join('\n').slice(-3000);
      if (!processName) defaultEvidence = item.files[boardName];
    }
    const filesInfo = hashTaskFiles(roots, target.directory);
    filesHash = filesInfo.hash;
    filesSummary = filesInfo.summary;
  } else {
    const sinceSeq = cursor?.board_lines ?? 0;
    const head = withOpenDb(ctx, db => db.prepare('SELECT COALESCE(MAX(seq), 0) AS head_seq FROM board_messages WHERE scope = ?').get(scope));
    boardLines = head?.head_seq ?? 0;
    const msgs = withOpenDb(ctx, db => db.prepare(
      'SELECT seq, sender, kind, text, created_at FROM board_messages WHERE scope = ? AND seq > ? ORDER BY seq ASC LIMIT 40'
    ).all(scope, sinceSeq)) ?? [];
    boardDelta = msgs.map(m => `#${m.seq} [${m.sender}/${m.kind}] ${m.text}`).join('\n').slice(-3000);
    const notes = withOpenDb(ctx, db => db.prepare(
      'SELECT reason, created_at FROM park_notes WHERE scope = ? ORDER BY created_at DESC LIMIT 5'
    ).all(scope)) ?? [];
    processExcerpt = notes.map(n => `[${n.created_at}] ${n.reason}`).join('\n');
    processHash = hashText(processExcerpt);
    const filesInfo = hashTaskFiles([target.directory], target.directory);
    filesHash = filesInfo.hash;
    filesSummary = filesInfo.summary;
    if (target.project?.docs && existsSync(target.project.docs)) {
      try {
        briefExcerpt = fileText(target.project.docs, 8192, 'head').slice(0, 1500);
        defaultEvidence = target.project.docs;
      } catch {}
    }
  }

  const workers = withOpenDb(ctx, db => db.prepare(
    'SELECT worker_id, name, status, exit_code, error_message, prompt_preview, started_at, ended_at FROM workers WHERE scope = ? ORDER BY started_at DESC LIMIT 8'
  ).all(scope)) ?? [];
  const workerDigest = hashText(JSON.stringify(workers.map(w => [w.worker_id, w.status, w.exit_code, w.ended_at])));
  const combinedFilesHash = hashText(filesHash + ':' + workerDigest);

  const hasDelta = Boolean(
    String(contextNote || '').trim()
    || !cursor
    || boardLines !== cursor.board_lines
    || processHash !== cursor.process_hash
    || combinedFilesHash !== cursor.files_hash
  );

  return {
    target,
    cursor,
    hasDelta,
    nextCursor: { board_lines: boardLines, process_hash: processHash, files_hash: combinedFilesHash },
    briefExcerpt,
    processExcerpt,
    boardDelta,
    filesSummary,
    workers,
    defaultEvidence,
    contextNote: String(contextNote || '').trim(),
  };
}

function buildLearnerPrompt(ctx, delta, triggerSource) {
  const { target, briefExcerpt, processExcerpt, boardDelta, filesSummary, workers, contextNote, defaultEvidence } = delta;
  const existing = queryLearning(ctx, {
    scope: target.scope,
    include_meta: true,
    include_common: true,
    include_deprecated: false,
    limit: 20,
  }).items;
  const existingSummary = existing.length
    ? existing.map(item => `- [${item.scope_level}/${item.role}] ${item.pattern}`).join('\n')
    : '(none)';
  const workerSummary = workers.length
    ? workers.map(w => `- ${w.name} (${w.worker_id}): ${w.status}, exit=${w.exit_code ?? '-'}, err=${w.error_message ?? 'none'}, prompt="${w.prompt_preview}"`).join('\n')
    : '(none)';

  return [
    'You are the GoalOS Read-Only Post-Round Learning Analyst.',
    'STRICT RULES:',
    '1. DO NOT modify any file, run destructive commands, or dispatch workers. Read-only analysis only.',
    '2. Focus on REAL reusable lessons: silent partial completion, wrong assumptions, human corrections, missed verification checks, regressions, or workflow pitfalls. Also consider a demonstrated improvement or an obsolete workaround. A repeated assertion is not independent evidence.',
    '3. If the round went smoothly with NO genuinely reusable lesson worth asking the human to review, you MUST return {"outcome":"no_new_lesson","summary":"...","candidates":[]}. NEVER invent filler or duplicate existing lessons.',
    '4. Output ONLY one valid JSON object matching this exact schema (max 3 candidates):',
    JSON.stringify({
      outcome: 'candidates | no_new_lesson',
      summary: 'One-sentence summary of this review round',
      candidates: [{
        suggested_scope: 'task | project | common',
        role: 'controller | executor | verifier | research | all',
        pattern: 'Short concrete pattern title',
        rationale: 'One sentence explaining what pitfall this prevents or improves',
        when_it_happens: 'Concrete triggering situation with searchable domain terms from the actual task',
        bad_example: 'What went wrong or should be avoided',
        good_example: 'Concrete recommended practice',
        check_how: 'How to verify compliance before claiming done',
        scope_limit: 'Boundary conditions, exceptions and when to ignore this advice',
        evidence_path: 'Real local file path supporting this lesson',
        evidence_quote: 'Short verbatim excerpt from the supplied correction, brief, process notes or board delta. Leave empty if none. Do not quote secrets.',
      }],
    }, null, 2),
    '',
    `Project: ${target.projectName} (${target.projectId})`,
    `Task: ${target.taskName} (${target.scope})`,
    `Trigger Source: ${triggerSource}`,
    `Default Evidence Path: ${defaultEvidence}`,
    contextNote ? `Controller / User Correction Context:\n${contextNote}` : '',
    briefExcerpt ? `Task Brief:\n${briefExcerpt}` : '',
    processExcerpt ? `Recent Process Notes:\n${processExcerpt}` : '',
    boardDelta ? `Recent Board Delta:\n${boardDelta}` : '',
    `Recent Workers:\n${workerSummary}`,
    filesSummary.length ? `Task Files:\n${filesSummary.join(', ')}` : '',
    `Existing Lessons (do NOT duplicate):\n${existingSummary}`,
  ].filter(Boolean).join('\n\n');
}

export function parseLearnerOutput(rawText, defaultEvidence) {
  const cleaned = stripVTControlCharacters(String(rawText ?? '')).trim();
  if (!cleaned) return { outcome: 'no_new_lesson', summary: 'Empty learner output.', candidates: [] };

  const tryParse = str => {
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj === 'object' && !Array.isArray(obj) && (Object.hasOwn(obj, 'outcome') || Array.isArray(obj.candidates))) {
        return obj;
      }
    } catch {}
    return null;
  };

  let parsed = tryParse(cleaned);
  if (!parsed) {
    const fences = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].reverse();
    for (const match of fences) {
      parsed = tryParse(match[1].trim());
      if (parsed) break;
    }
  }
  if (!parsed) {
    // Scan balanced JSON objects from the end of output.
    for (let end = cleaned.lastIndexOf('}'); end >= 0; end = cleaned.lastIndexOf('}', end - 1)) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let i = end; i >= 0; i--) {
        const ch = cleaned[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '}') depth++;
        else if (ch === '{') {
          depth--;
          if (depth === 0) {
            parsed = tryParse(cleaned.slice(i, end + 1));
            break;
          }
        }
      }
      if (parsed) break;
    }
  }
  if (!parsed) {
    throw new Error('Learner output did not contain a valid JSON result object.');
  }

  const rawCandidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const candidates = [];
  for (const item of rawCandidates.slice(0, 3)) {
    if (!item || typeof item !== 'object') continue;
    const text = key => (typeof item[key] === 'string' ? item[key].trim() : '');
    const pattern = text('pattern');
    const when_it_happens = text('when_it_happens');
    const bad_example = text('bad_example');
    const good_example = text('good_example');
    const check_how = text('check_how');
    const scope_limit = text('scope_limit');
    if (!pattern || !when_it_happens || !bad_example || !good_example || !check_how || !scope_limit) continue;
    const suggested = text('suggested_scope').toLowerCase();
    const role = text('role').toLowerCase();
    candidates.push({
      original: Object.fromEntries(['suggested_scope', 'role', 'pattern', 'rationale', 'when_it_happens',
        'bad_example', 'good_example', 'check_how', 'scope_limit', 'evidence_path', 'evidence_quote']
        .filter(key => typeof item[key] === 'string').map(key => [key, item[key]])),
      suggested_scope: VALID_SCOPES.has(suggested) ? suggested : 'project',
      role: VALID_ROLES.has(role) ? role : 'all',
      pattern: pattern.slice(0, 140),
      rationale: text('rationale').slice(0, 260),
      when_it_happens: when_it_happens.slice(0, 400),
      bad_example: bad_example.slice(0, 500),
      good_example: good_example.slice(0, 500),
      check_how: check_how.slice(0, 400),
      scope_limit: scope_limit.slice(0, 300),
      evidence_path: (text('evidence_path') || defaultEvidence || 'process.md').slice(0, 300),
      evidence_quote: text('evidence_quote').slice(0, 800),
    });
  }

  return {
    outcome: candidates.length > 0 ? 'candidates' : 'no_new_lesson',
    summary: typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim().slice(0, 300)
      : (candidates.length ? `Extracted ${candidates.length} candidate lesson(s).` : 'No new lesson needed.'),
    candidates,
  };
}

function executeLearnerProcess(ctx, engineDef, cwd, scope, prompt, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const { command, args, shell, windowsVerbatimArguments } = resolveLearnerSpawnSpec(engineDef, cwd);
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        shell,
        windowsVerbatimArguments,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...engineDef.env,
          GOALOS_SCOPE: scope,
          GOALOS_ROLE: 'learner',
          GOALOS_READ_ONLY: '1',
        },
      });
    } catch (err) {
      reject(err);
      return;
    }

    ctx.learningProcesses?.add(child);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.learningProcesses?.delete(child);
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error(`Learner timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding('utf8').on('data', chunk => { if (stdout.length < 256 * 1024) stdout += chunk; });
    child.stderr?.setEncoding('utf8').on('data', chunk => { if (stderr.length < 64 * 1024) stderr += chunk; });
    child.stdin?.on('error', () => {});
    child.stdin?.end(prompt + '\n');
    child.on('error', err => finish(err));
    child.on('close', code => {
      if (code !== 0) {
        finish(new Error(`Learner exited with code ${code}: ${(stderr || stdout).trim().slice(0, 200)}`));
      } else {
        finish(null, stdout);
      }
    });
  });
}

export function buildReviewInstruction(lang, count) {
  if (lang === 'en') {
    return `${count} pending lesson draft(s). Check any risk to the current result now. Ask only if an Owner decision changes the work. Continue independent work. Keep other drafts for review at delivery or retrospective. Avoid repeating requests. Explain the risk, recommendation and scope. Use learning_review only after an explicit Owner decision, including scope for approval.`;
  }
  return `有 ${count} 条待审经验草案。立即核实影响本次成果的风险，仅在需要 Owner 决策且答案会改变当前工作时提问。其余留到验收或复盘集中审议，不重复追问，继续独立可做的工作。说明风险、建议与范围。仅在 Owner 明确决定后调用 learning_review，采纳须确认生效范围。`;
}

export function getPendingLearningPayload(ctx, scope, { onlyUnnotified = false, markNotified = false } = {}) {
  const rows = withOpenDb(ctx, db => {
    const clauses = ["status = 'pending_review'"];
    const params = [];
    if (scope) {
      clauses.push('scope = ?');
      params.push(scope);
    }
    if (onlyUnnotified) {
      clauses.push('notified_at IS NULL');
    }
    return db.prepare(
      `SELECT candidate_id, run_id, scope, project, project_name, task_name, suggested_scope, role,
              pattern, rationale, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, created_at,
              (SELECT evidence_quote FROM learning_candidate_originals WHERE candidate_id=learning_candidates.candidate_id) AS evidence_quote
       FROM learning_candidates
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC LIMIT 10`
    ).all(...params);
  }) ?? [];

  if (!rows.length) return null;

  if (markNotified) {
    const now = new Date().toISOString();
    withOpenDb(ctx, db => {
      const stmt = db.prepare('UPDATE learning_candidates SET notified_at = ? WHERE candidate_id = ?');
      for (const row of rows) stmt.run(now, row.candidate_id);
    });
  }

  return {
    count: rows.length,
    instruction: buildReviewInstruction(ctx.config.lang, rows.length),
    items: rows,
  };
}

export function getLearningStatus(ctx, scope) {
  const running = withOpenDb(ctx, db => scope
    ? db.prepare("SELECT run_id, scope, trigger_source, engine, started_at FROM learning_runs WHERE scope = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1").get(scope)
    : db.prepare("SELECT run_id, scope, trigger_source, engine, started_at FROM learning_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1").get()
  ) ?? null;

  const latest = withOpenDb(ctx, db => scope
    ? db.prepare('SELECT run_id, scope, trigger_source, status, candidate_count, summary, started_at, finished_at FROM learning_runs WHERE scope = ? ORDER BY started_at DESC LIMIT 1').get(scope)
    : db.prepare('SELECT run_id, scope, trigger_source, status, candidate_count, summary, started_at, finished_at FROM learning_runs ORDER BY started_at DESC LIMIT 1').get()
  ) ?? null;

  const pendingRow = withOpenDb(ctx, db => scope
    ? db.prepare("SELECT COUNT(*) AS count FROM learning_candidates WHERE scope = ? AND status = 'pending_review'").get(scope)
    : db.prepare("SELECT COUNT(*) AS count FROM learning_candidates WHERE status = 'pending_review'").get()
  );

  return {
    enabled: ctx.config.autoLearn?.enabled !== false,
    idle_observer: ctx.config.autoLearn?.idleObserver === true,
    running: Boolean(running),
    active_run: running,
    latest_run: latest,
    pending_review_count: pendingRow?.count ?? 0,
  };
}

export function triggerAutoLearning(ctx, {
  scope,
  trigger_source = 'manual',
  context_note = '',
  force = false,
  timeout_ms = 90_000,
} = {}) {
  try { refreshBoardConfig(ctx.config); } catch {}
  if (!force && ctx.config.autoLearn?.enabled === false) {
    return { status: 'disabled', scope, reason: 'autoLearn.enabled is false.' };
  }
  const engineDef = resolveLearningEngine(ctx.config);
  if (!engineDef) {
    return { status: 'skipped', scope, reason: 'No learning engine configured in config.engines.' };
  }

  let delta;
  try {
    delta = collectTaskDelta(ctx, scope, context_note);
  } catch (err) {
    return { status: 'skipped', scope, reason: err.message };
  }
  if (!force && !delta.hasDelta) {
    return { status: 'skipped', scope, reason: 'No new delta since last learning cursor.' };
  }

  if (ctx.learningInFlight?.has(scope)) {
    const prev = ctx.learningPending?.get(scope);
    const mergedNote = [prev?.context_note, context_note].filter(Boolean).join('\n---\n').slice(-1200);
    ctx.learningPending?.set(scope, {
      scope,
      trigger_source,
      context_note: mergedNote,
      force: Boolean(prev?.force || force),
      timeout_ms,
    });
    return {
      status: 'queued',
      scope,
      active_run_id: ctx.learningInFlight.get(scope).runId,
      message: ctx.config.lang === 'en'
        ? 'A learning pass is already running for this scope; queued a merged follow-up pass.'
        : '本任务已有后台学习正在运行，已合并排队，本轮结束后自动补跑。',
    };
  }

  const runId = `lrn_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const startedAt = new Date().toISOString();
  const { target } = delta;
  ensureRuntimeLayout(ctx.config);

  withOpenDb(ctx, db => {
    db.prepare(
      `INSERT INTO learning_runs (run_id, scope, project, trigger_source, context_note, engine, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`
    ).run(runId, scope, target.projectId, trigger_source, delta.contextNote.slice(0, 800), engineDef.id, startedAt);
  });

  const prompt = buildLearnerPrompt(ctx, delta, trigger_source);
  const promise = executeLearnerProcess(ctx, engineDef, target.directory, scope, prompt, timeout_ms)
    .then(output => {
      const parsed = parseLearnerOutput(output, delta.defaultEvidence);
      // Keep the raw proposal for review history, but never treat a generated
      // quotation as source text unless it actually occurs in the input.
      for (const candidate of parsed.candidates) {
        const sources = [delta.contextNote, delta.briefExcerpt, delta.processExcerpt, delta.boardDelta];
        if (!sources.some(text => text.includes(candidate.evidence_quote))) candidate.evidence_quote = '';
      }
      const finishedAt = new Date().toISOString();
      let inserted = 0;

      withOpenDb(ctx, db => {
        db.exec('BEGIN IMMEDIATE');
        try {
          inserted = persistLearningResult(db, scope, target, runId, parsed, finishedAt, delta.nextCursor);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      });

      return { run_id: runId, status: inserted > 0 ? 'done' : 'no_new_lesson', candidate_count: inserted, summary: parsed.summary };
    })
    .catch(err => {
      const finishedAt = new Date().toISOString();
      withOpenDb(ctx, db => {
        db.prepare(
          `UPDATE learning_runs SET status = 'failed', error_message = ?, finished_at = ? WHERE run_id = ?`
        ).run(String(err.message || err).slice(0, 400), finishedAt, runId);
      });
      return { run_id: runId, status: 'failed', error: err.message };
    })
    .finally(() => {
      ctx.learningInFlight?.delete(scope);
      const next = ctx.learningPending?.get(scope);
      if (next && ctx.db && ctx.db.isOpen !== false) {
        ctx.learningPending.delete(scope);
        triggerAutoLearning(ctx, next);
      }
    });

  ctx.learningInFlight?.set(scope, { runId, promise });
  return {
    status: 'started',
    run_id: runId,
    scope,
    engine: engineDef.id,
    trigger_source,
    async: true,
    _promise: promise,
  };
}

function persistLearningResult(db, scope, target, runId, parsed, finishedAt, cursor) {
  let inserted = 0;
  if (parsed.candidates.length > 0) {
    const checkDup = db.prepare(`SELECT 1 FROM learning_candidates c
      JOIN learning_candidate_originals o USING(candidate_id)
      WHERE c.scope=? AND c.pattern=? AND c.role=? AND c.suggested_scope=? AND c.status='pending_review'
      AND o.original=? AND o.evidence_quote=? AND c.evidence_path=?`);
    const saveOriginal = db.prepare('INSERT INTO learning_candidate_originals(candidate_id, evidence_quote, original) VALUES (?,?,?)');
    const insertCand = db.prepare(
      `INSERT INTO learning_candidates (
         candidate_id, run_id, scope, project, project_name, task_name, suggested_scope, role,
         pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path,
         rationale, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?)`
    );
    const enqueueNotice = db.prepare('INSERT INTO learning_notice_delivery (candidate_id) VALUES (?)');
    for (const cand of parsed.candidates) {
      const original = JSON.stringify(cand.original);
      if (checkDup.get(scope, cand.pattern, cand.role, cand.suggested_scope, original, cand.evidence_quote, cand.evidence_path)) continue;
      const candId = `cand_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      insertCand.run(
        candId, runId, scope, target.projectId, target.projectName, target.taskName,
        cand.suggested_scope, cand.role, cand.pattern, cand.when_it_happens,
        cand.bad_example, cand.good_example, cand.check_how, cand.scope_limit,
        cand.evidence_path, cand.rationale, finishedAt
      );
      saveOriginal.run(candId, cand.evidence_quote, original);
      enqueueNotice.run(candId);
      inserted += 1;
    }
  }

  const finalStatus = inserted > 0 ? 'done' : 'no_new_lesson';
  db.prepare(
    `UPDATE learning_runs SET status = ?, candidate_count = ?, summary = ?, finished_at = ? WHERE run_id = ?`
  ).run(finalStatus, inserted, parsed.summary, finishedAt, runId);

  db.prepare(
    `INSERT INTO learning_cursors (scope, board_lines, process_hash, files_hash, last_run_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET
       board_lines = excluded.board_lines,
       process_hash = excluded.process_hash,
       files_hash = excluded.files_hash,
       last_run_id = excluded.last_run_id,
       updated_at = excluded.updated_at`
  ).run(scope, cursor.board_lines, cursor.process_hash, cursor.files_hash, runId, finishedAt);
  return inserted;
}

export function reviewLearningCandidate(ctx, {
  candidate_id,
  action,
  target_scope,
  edits = {},
  note = '',
}) {
  const id = String(candidate_id ?? '').trim();
  if (!id) throw new Error('learning_review requires "candidate_id".');
  if (!['approve', 'reject'].includes(action)) {
    throw new Error('learning_review "action" must be "approve" or "reject".');
  }

  const candidate = ctx.db.prepare('SELECT * FROM learning_candidates WHERE candidate_id = ?').get(id);
  if (!candidate) throw new Error(`Learning candidate "${id}" not found.`);
  if (candidate.status !== 'pending_review') {
    throw new Error(`Learning candidate "${id}" is already ${candidate.status}.`);
  }

  const decidedAt = new Date().toISOString();
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';

  if (action === 'reject') {
    const decision = ctx.db.prepare(
      `UPDATE learning_candidates SET status = 'rejected', decision_note = ?, decided_at = ? WHERE candidate_id = ? AND status='pending_review'`
    ).run(cleanNote, decidedAt, id);
    if (!decision.changes) throw new Error('This lesson draft has already been reviewed.');
    return {
      status: 'rejected',
      candidate_id: id,
      scope: candidate.scope,
      remaining_pending: getPendingLearningPayload(ctx, candidate.scope)?.count ?? 0,
    };
  }

  const finalScope = String(target_scope ?? '').trim().toLowerCase();
  if (!VALID_SCOPES.has(finalScope)) {
    throw new Error(`Invalid target_scope "${finalScope}". Expected task, project, or common.`);
  }

  const pick = (field, fallback) => (typeof edits?.[field] === 'string' && edits[field].trim() ? edits[field].trim() : fallback);
  const saved = ctx.db.prepare('SELECT * FROM learning_candidate_originals WHERE candidate_id=?').get(id);
  const original = saved ? JSON.parse(saved.original) : candidate;
  const role = pick('role', candidate.role);
  const recorded = recordLearning(ctx, {
    ...(finalScope === 'common' ? { project: 'common' } : { scope: candidate.scope }),
    scope_level: finalScope,
    role,
    pattern: pick('pattern', candidate.pattern),
    when_it_happens: pick('when_it_happens', candidate.when_it_happens),
    bad_example: pick('bad_example', candidate.bad_example),
    good_example: pick('good_example', candidate.good_example),
    check_how: pick('check_how', candidate.check_how),
    scope_limit: pick('scope_limit', candidate.scope_limit),
    evidence_path: pick('evidence_path', candidate.evidence_path),
    rationale: pick('rationale', candidate.rationale),
    evidence_quote: typeof edits?.evidence_quote === 'string' ? edits.evidence_quote : saved?.evidence_quote ?? '',
    verified_status: 'verified',
  }, { candidate, original, note: cleanNote, decidedAt });

  return {
    status: 'approved',
    candidate_id: id,
    decided_scope: finalScope,
    recorded,
    remaining_pending: getPendingLearningPayload(ctx, candidate.scope)?.count ?? 0,
  };
}
