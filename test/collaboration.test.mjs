import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { recordProgress } from '../src/board.mjs';
import { readHandoff } from '../src/handoff.mjs';
import { createUiServer } from '../src/ui.mjs';
import { createFixture } from './fixtures.mjs';

async function firstSnapshot(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    let event = '';
    while (!event.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'a workspace snapshot should arrive');
      event += decoder.decode(value, { stream: true });
    }
    return JSON.parse(event.split('\n').find(line => line.startsWith('data: ')).slice(6));
  } finally {
    await reader.cancel();
  }
}

test('a duty outside the board preview opens its original line in the same task', async t => {
  const ctx = createFixture(t).openContext();
  ctx.config.workspaceView = true;
  const dir = path.join(ctx.config.workspaceRoot, 'sample', 'docs', 'tasks', 'duty');
  mkdirSync(dir, { recursive: true });
  const anchor = '签收。制作前台、两排工位和玻璃会议室。';
  const board = [
    '2026-01-02T08:00:01Z · controller', '已通过 sample 派发工位“办公室” (wrk_office)。',
    '2026-01-02T08:00:02Z · Codex（办公室，wrk_office）', anchor, '初次派发的补充说明',
    'Unrelated background material.\n'.repeat(19000),
  ].join('\n');
  const file = path.join(dir, 'board.md');
  writeFileSync(file, board);
  const { server, url } = await createUiServer(ctx, { port: 0, readOnly: true });
  t.after(() => server.close());

  const endpoint = url + '/api/workspace/events?';
  const overview = await firstSnapshot(endpoint + 'view=overview');
  assert.equal(overview.item.activity.partial, true);
  const duty = overview.item.collaboration.actors.find(actor => actor.name === '办公室')?.duty;
  assert.deepEqual(duty, { text: '制作前台、两排工位和玻璃会议室', source: 'board.md', anchor });
  const document = await firstSnapshot(endpoint + new URLSearchParams({
    scope: overview.item.scope, document: duty.source, anchor: duty.anchor,
  }));
  assert.ok(document.text.includes(anchor));
  assert.ok(document.text.includes('初次派发的补充说明'));
  assert.ok(document.text.length < 13000);
  assert.equal(readFileSync(file, 'utf8'), board);
});

test('workspace snapshot joins signed progress, follow-ups, artifacts and reviews without writing to the task', async t => {
  const ctx = createFixture(t).openContext();
  ctx.config.workspaceView = true;
  const dir = path.join(ctx.config.workspaceRoot, 'sample', 'docs', 'tasks', 'example');
  mkdirSync(path.join(dir, 'deliveries'), { recursive: true });
  const board = [
    '[2026-01-02 08:00] `@all`（Controller / Commander）：开始执行。',
    '2026-01-02T08:00:01Z · controller', '已通过 sample 派发工位“writer” (wrk_first)。',
    '2026-01-02T08:01:01Z · Owner', '@writer 现在做到哪一步了',
    '2026-01-02T08:01:02Z · controller', '已通过 sample 派发工位“writer” (wrk_followup)。',
    '2026-01-02T08:01:03Z · @writer', '正在核对第 2 项。',
    '2026-01-02T08:02:00Z · writer（Codex）', '签收《分工》。',
    '2026-01-02T08:03:00Z · writer（Codex）', '交稿 [图注](deliveries/detail.md)，附 [越界](../outside.md)。',
    '2026-01-02T08:04:00Z · writer', 'writer交稿｜《report.md》',
    '2026-01-02T08:05:00Z · Commander（接任主控）', '主控验收｜通过｜《report.md》',
    '2026-01-02T08:06:00Z · writer', '工位“writer” (wrk_followup) 已完成，退出码 0。',
    '2026-01-02T08:06:10Z · @writer', '另外补记一条。',
  ].join('\n');
  const process = [
    '# 过程', '2026-01-02T08:00:26Z · @writer', '原单第 2 项遇阻，等待条件。',
    '2026-01-02T08:00:45Z · @writer', '原单第 2 项完成实测。继续下个步骤。',
  ].join('\n');
  writeFileSync(path.join(dir, 'board.md'), board);
  writeFileSync(path.join(dir, 'process.md'), process);
  writeFileSync(path.join(dir, 'brief.md'), '交付项｜writer｜report.md｜review｜原稿\n');
  writeFileSync(path.join(dir, 'report.md'), '# 原稿\n');
  writeFileSync(path.join(dir, 'deliveries', 'detail.md'), '# 图注原件\n');
  writeFileSync(path.join(dir, '..', 'outside.md'), '# 另一张任务\n');
  const { scope } = readHandoff(ctx, { keyword: 'example' });
  const questionHash = createHash('sha256').update('现在做到哪一步了').digest('hex');
  ctx.db.prepare('INSERT INTO board_delivery VALUES(?,?,?,?,?)').run(scope, 'writer', questionHash, 'submitted', 'wrk_followup');
  const { server, url } = await createUiServer(ctx, { port: 0, readOnly: true });
  try {
    const base = new URL('/api/workspace/events', url);
    base.searchParams.set('scope', scope);
    const snapshot = await firstSnapshot(base);
    const { events, actors } = snapshot.item.collaboration;
    assert.ok(!Object.hasOwn(snapshot.item.files, '../outside.md'));
    assert.equal(events.find(event => event.localTime).author, 'Commander');
    assert.equal(events.find(event => event.workerId === 'wrk_first').kind, 'dispatch');
    assert.equal(events.find(event => event.workerId === 'wrk_followup').kind, 'reply_run');
    const reply = events.find(event => event.kind === 'reply');
    const question = events.find(event => event.author === 'Owner');
    assert.deepEqual(reply.recipients, ['Owner']);
    assert.equal(reply.replyTo, question.id);
    assert.equal(events.find(event => event.text === '另外补记一条。').kind, 'message');
    assert.equal(events.find(event => event.kind === 'run_end').author, 'writer');
    assert.deepEqual(events.filter(event => event.step).map(event => event.kind), ['blocked', 'recovered']);
    assert.ok(actors.some(member => member.id === 'writer'));
    assert.ok(!actors.some(member => member.id === 'writer（Codex）'));
    assert.deepEqual(events.find(event => event.text.startsWith('交稿')).files, ['deliveries/detail.md']);
    assert.deepEqual(events.find(event => event.kind === 'accepted').recipients, ['writer']);
    const detail = new URL(base);
    detail.searchParams.set('document', 'deliveries/detail.md');
    assert.equal((await firstSnapshot(detail)).text, '# 图注原件\n');
    detail.searchParams.set('document', '../outside.md');
    assert.equal((await firstSnapshot(detail)).text, null);

    appendFileSync(path.join(dir, 'process.md'), '\n2026-01-02T08:07:00Z · @writer\n原单第 3 项进展。\n');
    const current = (await firstSnapshot(base)).item.collaboration.events;
    assert.deepEqual(current.slice(0, -1).map(event => event.id), events.map(event => event.id));
    assert.equal(current.at(-1).step, '3');
    assert.equal(readFileSync(path.join(dir, 'board.md'), 'utf8'), board);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS count FROM workers').get().count, 0);
  } finally {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
});

test('same live panel observes phase changes on one signed note stream without sending process prose to the graph', async t => {
  const ctx = createFixture(t).openContext();
  ctx.config.workspaceView = true;
  const dir = path.join(ctx.config.workspaceRoot, 'sample', 'docs', 'tasks', 'phase');
  mkdirSync(dir, { recursive: true });
  const board = '2026-01-01T00:00:00Z · Owner\n@writer Check the captions.\n';
  writeFileSync(path.join(dir, 'board.md'), board);
  ctx.config.boardRoutes = [{taskDirectory:dir}];
  const { scope } = readHandoff(ctx, {keyword:'phase'});
  const { server, url } = await createUiServer(ctx, {port:0, readOnly:true});
  const base = url + '/api/workspace/events?scope=' + encodeURIComponent(scope);
  const response = await fetch(base + '&view=overview', {signal:AbortSignal.timeout(8000)});
  const reader = response.body.getReader();
  let buffered = '';
  const decoder = new TextDecoder();
  async function nextItem() {
    while (!buffered.includes('\n\n')) {
      const {value,done} = await reader.read();
      assert.ok(!done);
      buffered += decoder.decode(value,{stream:true});
    }
    const end = buffered.indexOf('\n\n');
    const data = buffered.slice(0,end).split('\n').find(line => line.startsWith('data: '));
    buffered = buffered.slice(end+2);
    return JSON.parse(data.slice(6)).item;
  }
  try {
    await nextItem();
    for (const phase of ['waiting','recovered','review']) {
      const body = 'Report ' + phase + '.\n' + 'Detailed process evidence. '.repeat(30).trimEnd();
      const { file } = recordProgress(ctx,{scope,sender:'writer',text:body,phase});
      const item = await nextItem();
      const report = item.collaboration.events.find(event => event.id === item.collaboration.panel.lastReport);
      assert.equal(report.phase,phase);
      assert.ok(!report.text.includes('goalos:phase'));
      assert.equal(item.board,undefined);
      assert.equal(item.process,undefined);
      assert.equal(item.collaboration.actors.find(actor=>actor.id==='writer').reportedPhase.phase,phase);
      assert.ok(readFileSync(file,'utf8').includes(body));
    }
    const graph = (await firstSnapshot(base + '&view=graph')).item.collaboration;
    assert.equal(graph.events.length,1);
    assert.deepEqual(graph.events[0].recipients,['writer']);
    assert.equal(readFileSync(path.join(dir,'board.md'),'utf8'), board);
  } finally {
    await reader.cancel();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});
test('designating a member changes one task lease and preserves the original sender and worker metadata', async t => {
  const ctx = createFixture(t).openContext();
  const dir = path.join(ctx.config.workspaceRoot,'sample','docs','tasks','transfer');
  mkdirSync(dir,{recursive:true});
  const file = path.join(dir,'board.md');
  writeFileSync(file,'');
  ctx.config.boardRoutes = [{taskDirectory:dir}];
  ctx.config.workspaceView = true;
  const {scope} = readHandoff(ctx,{keyword:'transfer'});
  const {getToolCatalog} = await import('../src/mcp.mjs');
  const claim = getToolCatalog(true).find(tool => tool.name === 'claim_controller');
  const initial = claim.run(ctx,{scope,engine:'coordinator'});
  const time = initial.controller.claimed_at;
  writeFileSync(file,time+' · controller\nDispatched editor (wrk_edit).\n');
  ctx.db.prepare('INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,prompt_preview,started_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('wrk_edit',scope,'editor','test-engine',dir,'completed','','Review caption timing.',time);
  ctx.db.prepare('INSERT INTO member_runtime(scope,actor_id,model) VALUES(?,?,?)').run(scope,'wrk_edit','sample-model');
  await new Promise(resolve=>setTimeout(resolve,5));
  const assigned = claim.run(ctx,{scope,member_worker_id:'wrk_edit'});
  assert.equal(assigned.controller.engine,'test-engine');
  assert.equal(assigned.controller.seat,'editor');
  assert.throws(()=>claim.run(ctx,{scope,member_worker_id:'wrk_missing'}));
  const {server,url} = await createUiServer(ctx,{port:0,readOnly:true});
  try {
    const {item} = await firstSnapshot(url+'/api/workspace/events?scope='+scope);
    assert.deepEqual(item.collaboration.actors.filter(a=>a.role==='controller').map(a=>a.id),['editor']);
    const sent = item.collaboration.events.find(e=>e.kind==='dispatch');
    assert.equal(sent.author,'coordinator');
    assert.equal(sent.brief,'Review caption timing.');
    assert.equal(item.activity.members.find(m=>m.name==='editor').model,'sample-model');
    assert.equal((await fetch(url+'/api/controller/member',{method:'POST'})).status,405);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});
