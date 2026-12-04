import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from './fixtures.mjs';
import { startBoardWatch } from '../src/board-watch.mjs';
import { postMessage, readBoard } from '../src/board.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';

test('disk task: baseline, one delivery across restart, fresh handoff, durable verdict, scoped writes', async t => {
  const fixture = createFixture(t, { lang: 'en', engines: { probe: { command: process.execPath,
    argsPrefix: ['-e', "require('node:fs').writeFileSync('draft.md','independent draft')"] } } });
  const ctx = fixture.openContext();
  const dir = path.join(fixture.projectRoot, 'docs', 'tasks', 'active');
  const other = path.join(path.dirname(dir), 'other');
  mkdirSync(dir, { recursive: true });
  mkdirSync(other);
  const board = path.join(dir, 'board.md');
  writeFileSync(board, '@writer historical message\n' + 'Long history entry.\n'.repeat(28_000));
  ctx.config.boardRoutes = [{ taskDirectory: dir, seat: 'writer', engine: 'probe' }];
  const events = [];
  let stop = startBoardWatch(ctx, evt => events.push(evt));
  t.after(() => stop());
  appendFileSync(board, '@writer new assignment\n');
  for (let i = 0; i < 100; i++) {
    if (events.length && ctx.activeProcesses.size === 0) break;
    await delay(50);
  }
  assert.equal(events.filter(e => e.state === 'submitted').length, 1);
  stop();
  stop = startBoardWatch(ctx, evt => events.push(evt));
  const item = readHandoff(ctx, { keyword: 'active' });
  assert.equal(item.workers.length, 1);
  assert.equal(item.workers[0].status, 'completed');
  assert.equal(readHandoff(ctx, { keyword: 'active', document: 'draft.md' }).text, 'independent draft');
  assert.equal(claimController(ctx, { scope: item.scope, engine: 'new' }).claimed, true);
  const { head_seq } = readBoard(ctx, { scope: item.scope });
  postMessage(ctx, { scope: item.scope, text: 'Reviewed the draft' });
  assert.match(readFileSync(board, 'utf8'), /Reviewed the draft/);
  assert.ok(readBoard(ctx, { scope: item.scope, since: head_seq }).messages.some(m => m.text === 'Reviewed the draft'));
  const outsider = readHandoff(ctx, { keyword: 'other' });
  assert.throws(() => postMessage(ctx, { scope: outsider.scope, text: 'unauthorized' }), /outside authorized/);
  assert.equal(events.filter(e => e.state === 'submitted').length, 1);
});

test('task grant added after startup: web follow-up waits for the directly dispatched seat and never replays its brief', async t => {
  const { createUiServer } = await import('../src/ui.mjs');
  const { dispatchWorker } = await import('../src/runner.mjs');
  const fixture = createFixture(t,{lang:'en',engines:{probe:{command:process.execPath,argsPrefix:['-e',
    "const fs=require('node:fs');setTimeout(()=>fs.appendFileSync('seen.txt','done\\n'),800)"]}}});
  const ctx = fixture.openContext();
  const dir = path.join(fixture.projectRoot,'docs','tasks','new-grant');
  mkdirSync(dir,{recursive:true});
  writeFileSync(path.join(dir,'board.md'),'@operator historical brief\n@phantom mentioned only\n' + 'Long history entry.\n'.repeat(28_000));
  ctx.config.workspaceView=true;
  const stop = startBoardWatch(ctx);
  const {server,url}=await createUiServer(ctx,{port:0});
  try {
    const cfg=JSON.parse(readFileSync(fixture.configPath,'utf8'));
    cfg.boardRoutes=[{taskDirectory:dir}];
    writeFileSync(fixture.configPath,JSON.stringify(cfg));
    const {scope}=readHandoff(ctx,{keyword:'new-grant'});
    const health=ctx.db.prepare("INSERT OR REPLACE INTO watch_service VALUES(1,'fixture',?,'online',?,'')");
    health.run(process.pid,Date.now());
    const first=dispatchWorker(ctx,{scope,name:'operator',engine:'probe',cwd:dir,prompt:'original brief',gpu_lock:'shared'});
    const token=(await (await fetch(url)).text()).match(/name="goalos-token" content="([^"]+)"/)[1];
    const send=recipient=>fetch(url+'/api/board/post',{method:'POST',headers:{'x-goalos-token':token,'content-type':'application/json'},
      body:JSON.stringify({scope,recipient,text:'follow-up'})});
    assert.equal((await send('phantom')).status,409);
    assert.equal((await send('operator')).status,200);
    const jobs=()=>ctx.db.prepare('SELECT * FROM workers WHERE scope=? ORDER BY rowid').all(scope);
    assert.equal(jobs().length,1);
    for(let i=0;i<120 && !(jobs().length===2 && jobs()[1].status==='completed');i++) await delay(50);
    const rows=jobs();assert.deepEqual(rows.map(r=>r.status),['completed','completed']);
    assert.equal(rows[0].worker_id,first.worker_id);assert.equal(rows[1].prompt_preview,'follow-up');
    assert.equal(rows[1].gpu_lock,'shared');assert.ok(rows[1].started_at>=rows[0].ended_at);
    cfg.boardRoutes=[];writeFileSync(fixture.configPath,JSON.stringify(cfg));assert.equal((await send('operator')).status,409);
  } finally {
    stop();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
});
