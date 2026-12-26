import assert from 'node:assert/strict';
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startBoardWatch } from '../src/board-watch.mjs';
import { readHandoff } from '../src/handoff.mjs';
import { recordLearning } from '../src/learning.mjs';
import { dispatchWorker } from '../src/runner.mjs';
import { readSkill, resolveRoleSkills, workerSkillAudit } from '../src/skills.mjs';
import { createFixture, lesson, scope } from './fixtures.mjs';

const skill = (name, text) => `---\nname: ${name}\ndescription: use to check ${name}\n---\n${text}`;
const echo = `
  const fs = require('node:fs');
  const id = process.env.GOALOS_WORKER_ID;
  fs.writeFileSync(id + '.tmp', fs.readFileSync(0, 'utf8'));
  fs.renameSync(id + '.tmp', id);
  console.log('session id: sample_1234');
  const end = Date.now() + 8000;
  const interval = setInterval(() => {
    if (Date.now() > end || fs.existsSync('released')) clearInterval(interval);
  }, 30);
`;

function put(root, relative, value) {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, value);
  return file;
}

async function until(read) {
  for (let index = 0; index < 160; index++) {
    const value = read();
    if (value) return value;
    await delay(40);
  }
  assert.fail('Expected worker state not observed');
}

test('long required sources share the budget with late project rules, optional text stays on demand', t => {
  const { root, projectRoot } = createFixture(t);
  const external = put(root, 'long.md', '界'.repeat(8000));
  put(projectRoot, '.goalos/skills/executor.md', 'CURRENT_ONLY');
  put(projectRoot, 'skills/executor/export/SKILL.md', skill('export', 'OPTIONAL_BODY'));
  put(projectRoot, 'skills/verifier/check/SKILL.md', skill('review', 'VERIFIER_BODY'));
  const bundle = resolveRoleSkills({ workspaceRoot: root, skills: { extraPaths: [external] } }, { projectDir: projectRoot });
  assert.match(bundle.text, /CURRENT_ONLY/);
  assert.doesNotMatch(bundle.text, /OPTIONAL_BODY|VERIFIER_BODY/);
  assert.ok(Buffer.byteLength(bundle.text) <= 6144);
  assert.deepEqual(bundle.catalog.map(item => item.name), ['long.md', 'export', 'delivery-check']);
  assert.equal(bundle.catalog[0].truncated, true);
  assert.deepEqual(bundle.audit.map(item => item.mode), ['required', 'required', 'required', 'catalog', 'catalog']);
  assert.equal(bundle.audit[1].truncated, true);
  assert.equal(bundle.audit[3].included_bytes, 0);
  assert.equal(bundle.audit[4].included_bytes, 0);
  assert.match(bundle.text, /主动检查照单完成/);
});

test('every role has a usable default even without a catalog, while detailed methods stay scoped', () => {
  const expected = {
    executor: /从使用者入口.*修复并复验/,
    verifier: /先写独立观察.*不代改被审件/,
    research: /反证.*自行补证.*复核/,
    controller: /主控负责跨岗依赖和最终试用/,
  };
  for (const [role, rule] of Object.entries(expected)) {
    const noTask = resolveRoleSkills({}, {role, includeCatalog: false});
    assert.match(noTask.text, rule);
    assert.deepEqual(noTask.catalog, []);
    const task = resolveRoleSkills({}, {role});
    assert.equal(task.text, noTask.text);
    const names = task.catalog.map(item => item.name);
    assert.equal(names.filter(name => name === 'delivery-check').length, 1);
    assert.equal(names.includes('outcome-review'), role === 'controller');
    assert.equal(names.includes('research-options'), ['controller', 'research'].includes(role));
    assert.doesNotMatch(task.text, /不要为简单任务增加固定表单/);
    assert.ok(Buffer.byteLength(task.text) <= 6144);
    const off = resolveRoleSkills({skills: {useBuiltin:false}}, {role});
    assert.equal(off.text, '');
    assert.deepEqual(off.catalog, []);
  }
});

test('local controller catalogs, configured controller catalogs and versioned references are distinct', t => {
  const { root, projectRoot, openContext } = createFixture(t);
  const fullPath = put(projectRoot, 'skills/controller/check/SKILL.md', skill('check', 'Read a redacted sample.'));
  const example = put(projectRoot, 'skills/controller/check/references/good.md', 'Illustration A');
  put(projectRoot, 'skills/controller/check/references/credentials.md', 'private');
  put(projectRoot, 'skills/controller/check/references/raw.bin', 'raw');
  const outside = put(root, 'private.md', 'unrelated');
  linkSync(outside, path.join(path.dirname(example), 'alias.md'));
  symlinkSync(path.dirname(outside), path.join(projectRoot, 'skills/controller/linked'), 'junction');
  put(projectRoot, 'skills/verifier/check/SKILL.md', skill('verifier', 'private verifier'));
  put(projectRoot, 'skills/controller/old/SKILL.md', '---\nname: old\ndescription: retired\nenabled: false\n---\nOld');
  put(root, 'personal/controller/check/SKILL.md', skill('personal', 'personal content'));
  const ctx = openContext();
  ctx.config.skills.extraPaths = [path.join(root, 'personal')];
  const local = readSkill(ctx, { scope });
  assert.deepEqual(local.catalog.filter(r => r.mode === 'catalog' && r.tier !== 'builtin').map(r => r.name), ['check']);
  const full = readSkill(ctx, { scope }, { controller: true });
  const privateId = full.catalog.find(r => r.name === 'personal').id;
  assert.throws(() => readSkill(ctx, { scope, skill_id: privateId, controller: true }), /Unknown/);
  const id = local.catalog.find(r => r.name === 'check').id;
  const args = { scope, skill_id: id };
  const first = readSkill(ctx, args);
  assert.equal(first.text, 'Read a redacted sample.');
  assert.deepEqual(first.references.map(r => r.name), ['good.md']);
  assert.ok(!JSON.stringify(first).includes(root));
  const nested = { ...args, reference_id: first.references[0].id };
  assert.equal(readSkill(ctx, nested).text, 'Illustration A');
  for (const reference_id of ['../../private.md', outside, 'alias.md', null]) {
    assert.throws(() => readSkill(ctx, { ...args, reference_id }), /Unknown/);
  }
  writeFileSync(example, 'Different illustration');
  assert.throws(() => readSkill(ctx, nested), /Unknown or changed/);
  writeFileSync(fullPath, skill('check', 'Replaced'));
  assert.throws(() => readSkill(ctx, args), /Unknown or changed/);
});

test('board, direct dispatch and resume honor the same assigned role and audit expansions separately', async t => {
  const f = createFixture(t, { lang: 'en', engines: { echo: { command: process.execPath, argsPrefix: ['-e', echo] } } });
  const board = put(f.projectRoot, 'docs/tasks/verify/board.md', '# Board\n');
  const dir = path.dirname(board);
  put(dir, 'brief.md', 'Verify signed invoices before publication.');
  put(f.projectRoot, '.goalos/skills/executor.md', 'EXECUTION_ONLY');
  put(f.projectRoot, '.goalos/skills/verifier.md', 'CHECKING_ONLY');
  put(f.projectRoot, '.goalos/skills/verifier/verify/SKILL.md', skill('verify', 'CHECK_CURRENCY'));
  put(f.projectRoot, '.goalos/skills/verifier/verify/references/example.md', 'SOURCE_EXAMPLE');
  put(f.projectRoot, '.goalos/skills/controller/special/SKILL.md', skill('private', 'SECRET_CONTROLLER'));
  const config = JSON.parse(readFileSync(f.configPath, 'utf8'));
  config.boardRoutes = [{ taskDirectory: dir, engine: 'echo', seat: 'inspector', role: 'verifier' }];
  config.autoLearn = { enabled: false };
  writeFileSync(f.configPath, JSON.stringify(config));
  const ctx = f.openContext();
  const { scope } = readHandoff(ctx, { keyword: 'verify' });
  assert.deepEqual(workerSkillAudit(ctx, scope), []);
  recordLearning(ctx, { ...lesson, scope, role: 'verifier', scope_level: 'task', verified_status: 'verified',
    pattern: 'Signed invoices', when_it_happens: 'Verify signed invoices before publication.' });
  const stop = startBoardWatch(ctx, () => {});
  try {
    appendFileSync(board, '@inspector Verify signed invoices before publication.\n');
    const row = await until(() => workerSkillAudit(ctx, scope)[0]);
    const id = row.worker_id;
    await until(() => existsSync(path.join(dir, id)));
    const prompt = readFileSync(path.join(dir, id), 'utf8');
    assert.match(prompt, /Role: verifier/);
    assert.match(prompt, /CHECKING_ONLY/);
    assert.match(prompt, /先写独立观察/);
    assert.doesNotMatch(prompt, /不要为简单任务增加固定表单/);
    assert.match(prompt, /learning_history/);
    assert.match(prompt, /#\d+ Signed invoices/);
    assert.match(prompt, /use to check verify/);
    assert.doesNotMatch(prompt, /EXECUTION_ONLY|CHECK_CURRENCY|SECRET_CONTROLLER|SOURCE_EXAMPLE/);
    assert.equal(row.role_source, 'route');
    const grant = { workerId: id };
    const catalog = readSkill(ctx, { scope }, grant).catalog;
    assert.ok(!catalog.some(s => s.name === 'private'));
    const skill_id = catalog.find(s => s.name === 'verify').id;
    const body = readSkill(ctx, { scope, skill_id }, grant);
    assert.equal(body.text, 'CHECK_CURRENCY');
    const reference_id = body.references[0].id;
    assert.equal(readSkill(ctx, { scope, skill_id, reference_id }, grant).text, 'SOURCE_EXAMPLE');
    const otherId = readSkill(ctx, { scope }).catalog.find(r => r.name === 'private').id;
    assert.throws(() => readSkill(ctx, { scope, skill_id: otherId, role: 'controller' }, grant), /Unknown/);
    assert.throws(() => readSkill(ctx, { scope: 'sample/other', skill_id }, grant), /grant/);
    put(f.projectRoot, 'skills/verifier/extra/SKILL.md', skill('unassigned', 'NO_GRANT'));
    assert.ok(!readSkill(ctx, { scope }, grant).catalog.some(r => r.name === 'unassigned'));
    const [record] = workerSkillAudit(ctx, scope);
    assert.ok(record.input_sent_at);
    assert.equal(record.reads.length, 2);
    assert.equal(record.reads[1].reference_id, reference_id);
    assert.ok(!JSON.stringify(record).includes(f.root));
    const shared = catalog.find(item => item.name === 'delivery-check' && item.tier === 'builtin');
    const privateGuide = readSkill(ctx, {scope}).catalog.find(item => item.name === 'outcome-review');
    assert.throws(() => readSkill(ctx, {scope, skill_id: privateGuide.id}, grant), /Unknown/);
    const sharedBody = readSkill(ctx, {scope, skill_id: shared.id}, grant);
    assert.match(sharedBody.text, /不要为简单任务增加固定表单/);
    assert.deepEqual(sharedBody.references, []);
    assert.equal(workerSkillAudit(ctx, scope)[0].reads.length, 3);
    writeFileSync(path.join(dir, 'released'), '');
    await until(() => ctx.activeProcesses.size === 0);
    assert.throws(() => readSkill(ctx, { scope }, grant), /grant/);
    assert.throws(() => readSkill(ctx, {scope, skill_id: shared.id}, grant), /grant/);
    const args = { scope, engine: 'echo', name: 'inspector', prompt: 'continue' };
    assert.throws(() => dispatchWorker(ctx, { ...args, role: 'executor' }), /conflicts/);
    const direct = dispatchWorker(ctx, args);
    await until(() => ctx.activeProcesses.size === 0);
    assert.match(readFileSync(path.join(dir, direct.worker_id), 'utf8'), /Signed invoices/);
    const resumed = dispatchWorker(ctx, { ...args, resume_worker_id: id });
    await until(() => ctx.activeProcesses.size === 0);
    assert.match(readFileSync(path.join(dir, resumed.worker_id), 'utf8'), /CHECKING_ONLY/);
    assert.match(readFileSync(path.join(dir, resumed.worker_id), 'utf8'), /不代改被审件/);
    assert.deepEqual(workerSkillAudit(ctx, scope).map(r => r.role), ['verifier', 'verifier', 'verifier']);
  } finally {
    stop();
    writeFileSync(path.join(dir, 'released'), '');
    await until(() => !ctx.activeProcesses.size);
  }
});

test('a large catalog stays short on dispatch while the last package remains searchable', t => {
  const { projectRoot, openContext } = createFixture(t);
  for (let index = 0; index < 60; index++) {
    const key = 'part-' + String(index).padStart(2, '0');
    put(projectRoot, 'skills/all/' + key + '/SKILL.md', skill(key, 'body-' + index));
  }
  const ctx = openContext();
  const preview = resolveRoleSkills(ctx.config, { projectDir: projectRoot });
  assert.equal(preview.catalog_size, 61);
  assert.equal(preview.audit.filter(item => item.tier === 'project' && item.mode !== 'required').length, 60);
  assert.equal(preview.audit.at(-1).label, 'delivery-check');
  assert.ok(preview.catalog.length < preview.catalog_size);
  assert.ok(Buffer.byteLength(JSON.stringify(preview.catalog)) <= 4096);
  assert.equal(preview.audit.at(-1).mode, 'available');
  const page = readSkill(ctx, { scope });
  assert.equal(page.next_offset, 40);
  assert.equal(readSkill(ctx, { scope, offset: page.next_offset }).next_offset, null);
  const result = readSkill(ctx, { scope, query: 'PART-59' });
  assert.equal(result.total, 1);
  assert.equal(readSkill(ctx, { scope, skill_id: result.catalog[0].id }).text, 'body-59');
  const shared = readSkill(ctx, {scope, query:'delivery-check'});
  assert.equal(shared.catalog.filter(item => item.name === 'delivery-check').length, 1);
});

test('a launched worker can discover, open and use a reference via its actual signed MCP connection', async t => {
  const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));
  const run = `
    const { execFileSync } = require('node:child_process');
    const fs = require('node:fs');
    const raw = fs.readFileSync(0, 'utf8');
    const tool = (args, name = 'skill_read') => {
      const call = { jsonrpc:'2.0', id:1, method:'tools/call', params:{
        name, arguments:{scope:process.env.GOALOS_SCOPE,...args}
      }};
      const result = JSON.parse(execFileSync(process.execPath,
        ['--experimental-sqlite', ${JSON.stringify(cli)}, '--controller'],
        {input: JSON.stringify(call)+'\\n', encoding:'utf8'})).result;
      if (result.isError) throw new Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const list = tool({});
    const skill_id = list.catalog.find(item => item.name === 'guide').id;
    const body = tool({skill_id});
    const reference_id = body.references[0].id;
    const example = tool({skill_id, reference_id});
    const id = Number(raw.match(/#(\\d+) Signed shipments/)[1]);
    const learning = tool({id}, 'learning_history');
    fs.writeFileSync('result.json', JSON.stringify({role:list.role, catalog:list.catalog, body:body.text,
      original:example.text, rationale:learning.rationale, firstSawDetail:raw.includes(body.text) || raw.includes(example.text) || raw.includes(learning.rationale)}));
  `;
  const f = createFixture(t, { lang: 'en', engines: { echo: { command: process.execPath, argsPrefix: ['-e', run] } } });
  const dir = path.dirname(put(f.projectRoot, 'docs/tasks/review/board.md', '# Board\n'));
  put(f.projectRoot, 'skills/verifier/guide/SKILL.md', skill('guide', 'Validate source settlement.'));
  put(f.projectRoot, 'skills/verifier/guide/references/all.md', 'Cite the matching invoice number.');
  put(f.projectRoot, 'skills/controller/lead/SKILL.md', skill('lead', 'PRIVILEGED'));
  const config = JSON.parse(readFileSync(f.configPath, 'utf8'));
  config.boardRoutes = [{ taskDirectory: dir }];
  config.autoLearn = { enabled: false };
  writeFileSync(f.configPath, JSON.stringify(config));
  const ctx = f.openContext();
  const { scope } = readHandoff(ctx, { keyword: 'review' });
  recordLearning(ctx, { ...lesson, scope, role: 'verifier', scope_level: 'task', verified_status: 'verified',
    pattern: 'Signed shipments', when_it_happens: 'Review signed shipments.', rationale: 'The dispatch note lacked a signature.' });
  const args = { scope, engine:'echo', name:'verifier', prompt:'Review signed shipments.' };
  const launched = dispatchWorker(ctx, args);
  await until(() => !ctx.activeProcesses.size);
  assert.ok(existsSync(path.join(dir, 'result.json')), readFileSync(launched.log_path, 'utf8'));
  const result = JSON.parse(readFileSync(path.join(dir,'result.json'),'utf8'));
  assert.equal(result.role, 'verifier');
  assert.equal(result.firstSawDetail, false);
  assert.ok(result.catalog.every(item => item.name !== 'lead'));
  assert.equal(result.body, 'Validate source settlement.');
  assert.equal(result.original, 'Cite the matching invoice number.');
  assert.equal(result.rationale, 'The dispatch note lacked a signature.');
  const [audit] = workerSkillAudit(ctx, scope);
  assert.equal(audit.role_source, 'standard');
  assert.equal(audit.reads.length, 2);
});
