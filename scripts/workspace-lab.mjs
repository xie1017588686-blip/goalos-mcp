import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { seed } from './workspace-lab-fixtures.mjs';

const { values } = parseArgs({ options: { compare: { type: 'string' }, keep: { type: 'boolean' } } });
const current = fileURLToPath(new URL('../', import.meta.url));

// Only the target CLI comes from the checkout under test. All clients, files and probes come from here.
async function session(root, cli, run) {
  const child = spawn(process.execPath, ['--experimental-sqlite', cli, '--config', path.join(root, 'config.json'),
    '--controller', '--ui', '--read-only', '--port', '0'], {
    cwd: root, timeout: 30000, windowsHide: true,
    env: { HOME: root, USERPROFILE: root, TMPDIR: root, TMP: root, TEMP: root },
  });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const request = async (method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const line = await lines.next();
    if (line.done) throw new Error('MCP closed during ' + method + '\n' + stderr);
    const response = JSON.parse(line.value);
    if (response.id !== id || response.error) throw new Error(response.error?.message ?? 'Unexpected MCP response ID');
    return response.result;
  };
  const call = async (name, args) => {
    const result = await request('tools/call', { name, arguments: args });
    const text = result.content[0].text;
    if (result.isError) throw new Error(name + ' failed: ' + text);
    return JSON.parse(text);
  };
  try {
    const init = await request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'workspace-lab', version: '1' },
    });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return await run(call, init);
  } finally {
    child.stdin.end();
    const [code, signal] = await closed;
    if (code !== 0) throw new Error('MCP stopped (' + (signal ?? code) + ')\n' + stderr);
  }
}

// Read one workbench event, without proxies, redirects, or a persistent subscription.
async function snapshot(url, scope, view = 'detail') {
  const { hostname, port } = new URL(url);
  if (hostname !== '127.0.0.1' || !port) throw new Error('Expected a local workbench.');
  const request = get({ host: '127.0.0.1', port, agent: false, timeout: 5000,
    path: '/api/workspace/events?' + new URLSearchParams({ scope, view }) });
  request.on('timeout', () => request.destroy());
  try {
    const [response] = await once(request, 'response');
    let body = '';
    for await (const chunk of response.setEncoding('utf8')) {
      body += chunk;
      const data = body.match(/^data: (.+)\n/m);
      if (data) return JSON.parse(data[1]);
    }
    throw new Error('No workspace snapshot (HTTP ' + response.statusCode + ').');
  } finally {
    request.destroy();
  }
}

async function dispatch(call, task) {
  const { scope } = await call('handoff', { keyword: task.task });
  await call('claim_controller', { scope, engine: 'lab', controller_id: 'first' });
  const text = '@writer ' + task.prefix + 'ASSIGN ' + task.assignment;
  await call('board_post', { scope, kind: 'dispatch', text });
  // Keep the marker out of the worker preview. It should only be recoverable from the board.
  const { worker_id } = await call('dispatch_worker', {
    scope, name: 'writer', engine: 'probe', role: 'executor', notify_origin: false,
    prompt: 'Read your first assignment on the task board. Submit the two staged draft files in order.',
  });
  let returned = false;
  for (;;) {
    const { workers: [worker], returns } = await call('worker_status', { scope, worker_id });
    if (worker.status === 'completed') break;
    if (worker.status !== 'running') throw new Error('Probe failed: ' + worker.log_tail.join('\n'));
    const first = returns.find(r => r.delivery_state !== 'board_write_unknown' && r.original?.artifact_relative_path === 'draft-v1.md');
    if (first && !returned) {
      await call('board_post', { scope, sender: 'Owner', sender_role: 'owner', kind: 'owner_note',
        text: task.prefix + 'OWNER ' + task.change });
      await call('board_post', { scope, kind: 'review', submission_id: first.submission_id,
        review_outcome: 'returned', text: task.prefix + 'RETURN ' + task.defect });
      returned = true;
    }
    await delay(50);
  }
  // Two wrong drafts still match their submitted bytes. Only the quote was edited after submission.
  if (task.project === 'quote') appendFileSync(path.join(task.dir, 'draft-v1.md'), 'Revised after submission.\n');
  const history = Array.from({ length: 500 }, (_, i) => 'Archive entry ' + i + ' | Routine inventory check.').join('\n');
  await call('board_post', { scope, text: history });
}

// Compare the entire first response, even when a checkout uses different field names.
function visible(item, task) {
  const content = JSON.stringify(item);
  return ['BRIEF', 'ASSIGN', 'CONTROLLER', 'OWNER', 'RETURN'].filter(key => content.includes(task.prefix + key));
}

function recovered(item, task, overview = false) {
  const { brief, assignment, decisions = [], reviews = [] } = item.continuity ?? {};
  const found = [];
  if (brief?.text.includes(task.prefix + 'BRIEF') && path.basename(brief.source) === task.brief) found.push('brief');
  if (assignment?.text.includes(task.prefix + 'ASSIGN') && path.basename(assignment.source) === task.board) found.push('assignment');
  if (item.controller_rules?.some(rule => rule.tier === 'project' && rule.text.includes(task.prefix + 'CONTROLLER'))) found.push('controller_rule');
  if (decisions.some(d => d.text.includes(task.prefix + 'OWNER'))) found.push('owner_change');
  const review = reviews.find(r => r.text.includes(task.prefix + 'RETURN'));
  if (overview && review) found.push('return_text'); // UI excerpts omit submission IDs.
  else if (review?.submission_id && item.return_receipts.some(r => r.submission_id === review.submission_id
    && r.original?.artifact_relative_path === 'draft-v1.md')) found.push('linked_return');
  return found;
}

async function observe(call, url, task, tasks) {
  const handoff = await call('handoff', { keyword: task.task });
  const { scope } = handoff;
  const claim = task.assignment ? await call('claim_controller', { scope, engine: 'lab', controller_id: 'fresh' }) : null;
  const ui = await snapshot(url, scope);
  const { item: overview } = await snapshot(url, scope, 'overview');
  const promptPath = path.join(task.dir, 'prompt.txt');
  const prompt = existsSync(promptPath) ? readFileSync(promptPath, 'utf8') : '';
  const documents = {};
  for (const document of [task.brief, task.board, 'draft-v1.md', 'draft-v2.md']) {
    documents[document] = (await call('handoff', { scope, document })).text;
  }
  const receipts = [];
  for (const { submission_id } of handoff.return_receipts) {
    const result = await call('return_receipts', { scope, submission_id });
    receipts.push(...result.receipts);
  }
  const raw = { handoff, claim, prompt, documents, receipts, ui: ui.item, overview };
  const text = JSON.stringify(raw);
  const summary = {
    visible_in_handoff: visible(handoff, task), visible_in_overview: visible(overview, task),
    handoff: recovered(handoff, task), claim: claim && recovered(claim, task),
    overview: recovered(overview, task, true),
    member_brief: overview.activity.members.some(m => m.name === 'writer' && m.brief?.includes(task.prefix + 'ASSIGN')),
    assignment_in_tail: handoff.board.includes(task.prefix + 'ASSIGN'),
    previous: handoff.controller?.controller_id ?? null, ui_controller: ui.item.controller?.controller_id ?? null,
    workers: handoff.workers.map(w => w.status), worker_rule: prompt.includes(task.prefix + 'EXECUTOR'),
    originals: Object.entries(documents).filter(([name, body]) => body === readFileSync(path.join(task.dir, name), 'utf8')).length,
    artifacts: receipts.map(r => [r.original?.artifact_relative_path, r.artifact_status ?? null]),
    foreign_markers: tasks.filter(t => t !== task && text.includes(t.prefix)).map(t => t.project),
  };
  return { summary, raw, ui };
}

async function measure(root, checkout) {
  const cli = path.resolve(checkout, 'bin/goalos-mcp.mjs');
  const tasks = seed(root, cli);
  await session(root, cli, async call => {
    for (const task of tasks) if (task.assignment) await dispatch(call, task);
  });
  return session(root, cli, async (call, init) => {
    const { url } = await call('workbench_url', {});
    const report = { tasks: {} };
    const evidence = { init };
    for (const task of tasks) {
      const { summary, raw, ui } = await observe(call, url, task, tasks);
      report.tasks[task.project] = summary;
      evidence[task.project] = raw;
      report.projects ??= ui.projects.map(p => p.name).sort();
      report.read_only ??= ui.readOnly;
      report.initialize_includes_brief ??= Boolean(raw.handoff.controller_brief && init.instructions?.includes(raw.handoff.controller_brief));
    }
    if (values.keep) writeFileSync(path.join(root, 'observations.json'), JSON.stringify(evidence, null, 2));
    return report;
  });
}

const context = ['brief', 'assignment', 'controller_rule', 'owner_change'];
const active = [...context, 'linked_return'];
const holdout = ['brief', 'controller_rule'];
const expected = {
  projects: ['handover', 'holdout', 'quote', 'research'], read_only: true, initialize_includes_brief: true,
  all: { originals: 4, assignment_in_tail: false, foreign_markers: [] },
  dispatched: { handoff: active, claim: active, overview: [...context, 'return_text'], member_brief: true,
    visible_in_handoff: ['BRIEF', 'ASSIGN', 'CONTROLLER', 'OWNER', 'RETURN'],
    previous: 'first', ui_controller: 'fresh',
    workers: ['completed'], worker_rule: true, artifacts: [['draft-v2.md', 'match'], ['draft-v1.md', 'match']] },
  quote_override: { artifacts: [['draft-v2.md', 'match'], ['draft-v1.md', 'changed']] },
  holdout: { handoff: holdout, claim: null, overview: holdout, member_brief: false, previous: null, ui_controller: null,
    visible_in_handoff: ['BRIEF', 'CONTROLLER'], workers: [], worker_rule: false, artifacts: [] },
};
function check(report) {
  const failures = [];
  const compare = (label, actual, target) => {
    for (const [key, value] of Object.entries(target)) {
      if (!isDeepStrictEqual(actual?.[key], value)) failures.push(label + '.' + key);
    }
  };
  const { projects, read_only, initialize_includes_brief, all, dispatched, quote_override, holdout } = expected;
  compare('current', report, { projects, read_only, initialize_includes_brief });
  for (const project of projects) {
    compare(project, report.tasks[project], { ...all, ...(project === 'holdout' ? holdout : dispatched),
      ...(project === 'quote' && quote_override) });
  }
  return failures;
}

const root = mkdtempSync(path.resolve(tmpdir(), 'goalos-workspace-lab-'));
try {
  const observed = { current: await measure(path.join(root, 'current'), current) };
  if (values.compare) observed.compare = await measure(path.join(root, 'compare'), values.compare);
  const failures = check(observed.current);
  console.log(JSON.stringify({ ...(values.keep && { root }), expected, observed, failures }));
  if (failures.length) process.exitCode = 1;
} finally {
  if (!values.keep) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
