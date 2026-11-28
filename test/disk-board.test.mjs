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
  writeFileSync(board, '@writer historical message\n');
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
  postMessage(ctx, { scope: item.scope, text: 'Reviewed the draft' });
  assert.match(readFileSync(board, 'utf8'), /Reviewed the draft/);
  assert.ok(readBoard(ctx, { scope: item.scope }).messages.some(m => m.text === 'Reviewed the draft'));
  const outsider = readHandoff(ctx, { keyword: 'other' });
  assert.throws(() => postMessage(ctx, { scope: outsider.scope, text: 'unauthorized' }), /outside authorized/);
  assert.equal(events.filter(e => e.state === 'submitted').length, 1);
});
