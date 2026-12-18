import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createNoticeRelay } from '../src/github-notice-relay.mjs';
import { readHandoff } from '../src/handoff.mjs';
import { pullStatusNotices, readStatusNotices, statusNoticeBindings } from '../src/status-notices.mjs';
import { discoverWorkspace } from '../src/workspace.mjs';
import { createFixture } from './fixtures.mjs';

const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs', import.meta.url));
const env = {
  GOALOS_NOTICE_HOOK: 'synthetic-hook-value-for-local-test-only',
  GOALOS_NOTICE_ALPHA: 'synthetic-alpha-reader-value-local-only',
  GOALOS_NOTICE_BETA: 'synthetic-beta-reader-value-local-only',
};
const config = {
  webhookSecretEnv: 'GOALOS_NOTICE_HOOK',
  channels: [
    { channel: 'alpha', repositoryId: 123, pullRequest: 11, headRef: 'alpha-status', tokenEnv: 'GOALOS_NOTICE_ALPHA' },
    { channel: 'beta', repositoryId: 123, pullRequest: 12, headRef: 'beta-status', tokenEnv: 'GOALOS_NOTICE_BETA' },
  ],
};

function payload(index, { route = 0, repository = 123, headRepo = repository, headRef, action = 'synchronize' } = {}) {
  const channel = config.channels[route];
  const before = (index - 1).toString(16).padStart(40, '0');
  const after = index.toString(16).padStart(40, '0');
  return {
    action, before, after, number: channel.pullRequest, repository: { id: repository },
    pull_request: {
      number: channel.pullRequest,
      head: { ref: headRef ?? channel.headRef, sha: after, repo: { id: headRepo } },
      base: { repo: { id: repository } },
      body: 'Canary this PR text must not be persisted or forwarded',
    },
  };
}

function post(origin, event, { key = env.GOALOS_NOTICE_HOOK, delivery = randomUUID() } = {}) {
  const body = JSON.stringify(event);
  const signature = createHmac('sha256', key).update(body).digest('hex');
  return fetch(origin + '/github', {
    method: 'POST', body, headers: {
      'X-Hub-Signature-256': 'sha256=' + signature,
      'X-GitHub-Delivery': delivery,
      'X-GitHub-Event': 'pull_request',
      Connection: 'close',
    },
  });
}

function get(origin, channel, token, after = 0) {
  return fetch(origin + '/notices/' + channel + '?after=' + after, {
    headers: { Authorization: 'Bearer ' + token },
  });
}

async function startRelay(root, name = 'relay', port = 0, record) {
  const database = path.join(root, name + '.sqlite');
  const server = createNoticeRelay({ config, databasePath: database, env });
  if (record) server.on('request', record);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return {
    origin: 'http://127.0.0.1:' + address.port, port: address.port, database,
    async stop() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function setup(t) {
  const fixture = createFixture(t, { lang: 'en' });
  const routes = ['sample/docs/tasks/status', 'beta/docs/tasks/status'];
  for (const directory of routes) {
    mkdirSync(path.join(fixture.root, directory), { recursive: true });
    writeFileSync(path.join(fixture.root, directory, 'board.md'), '# Status board\n');
  }
  const localConfig = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  localConfig.boardRoutes = routes.map(taskDirectory => ({ taskDirectory }));
  writeFileSync(fixture.configPath, JSON.stringify(localConfig));
  const ctx = fixture.openContext();
  const tasks = discoverWorkspace(ctx.config).flatMap(project => project.tasks);
  const scopeA = tasks.find(task => task.projectName === 'sample').scope;
  const scopeB = tasks.find(task => task.projectName === 'beta').scope;
  const rawBindings = url => ({ bindings: [
    { channel: 'alpha', scope: scopeA, url, tokenEnv: 'GOALOS_NOTICE_ALPHA' },
    { channel: 'beta', scope: scopeB, url, tokenEnv: 'GOALOS_NOTICE_BETA' },
  ] });
  return { ctx, fixture, scopeA, scopeB, rawBindings, routes };
}

function localMcp(configPath, scope) {
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'handoff', arguments: { scope } } };
  const child = spawnSync(process.execPath, ['--experimental-sqlite', cli, '--config', configPath, '--controller'], {
    input: JSON.stringify(request) + '\n', encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout).result;
  assert.equal(result.isError, undefined, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

test('signed PR updates accept the exact route and authenticated readers get only their event IDs', async t => {
  const fixture = createFixture(t);
  const relay = await startRelay(fixture.root);
  try {
    assert.equal((await post(relay.origin, payload(1), { key: 'invalid' })).status, 401);
    for (const wrong of [{ repository: 124 }, { headRepo: 124 }, { headRef: 'other' }, { action: 'opened' }]) {
      assert.equal((await post(relay.origin, payload(1, wrong))).status, 204);
    }
    const wrongPr = payload(1);
    wrongPr.number = wrongPr.pull_request.number = 999;
    assert.equal((await post(relay.origin, wrongPr)).status, 204);
    assert.equal((await post(relay.origin, payload(1))).status, 202);
    assert.equal((await post(relay.origin, payload(1))).status, 202);
    assert.equal((await post(relay.origin, payload(1, { route: 1 }))).status, 202);
    assert.equal((await get(relay.origin, 'beta', env.GOALOS_NOTICE_ALPHA)).status, 401);
    assert.equal((await get(relay.origin, 'alpha', env.GOALOS_NOTICE_HOOK)).status, 401);

    const alpha = await (await get(relay.origin, 'alpha', env.GOALOS_NOTICE_ALPHA)).json();
    const beta = await (await get(relay.origin, 'beta', env.GOALOS_NOTICE_BETA)).json();
    assert.deepEqual(Object.keys(alpha).sort(), ['events', 'feed_id', 'next_cursor']);
    assert.equal(alpha.next_cursor, 1);
    assert.equal(beta.next_cursor, 1);
    assert.match(alpha.events[0], /^[a-f0-9]{64}$/);
    assert.notEqual(alpha.events[0], beta.events[0]);
    assert.equal((await get(relay.origin, 'alpha', env.GOALOS_NOTICE_ALPHA, 99)).status, 409);
  } finally {
    await relay.stop();
  }
  const contents = readFileSync(relay.database);
  assert.equal(contents.includes('Canary'), false);
  assert.equal(contents.includes(env.GOALOS_NOTICE_HOOK), false);
  assert.equal(contents.includes(env.GOALOS_NOTICE_BETA), false);
});

test('lost responses, redelivery and reconnect preserve both relay and local cursors', async t => {
  const { ctx, fixture, scopeA, scopeB, rawBindings } = setup(t);
  let relay = await startRelay(fixture.root);
  let bindings = statusNoticeBindings(rawBindings(relay.origin), env);
  try {
    // The sender loses the first success response and delivers the same PR transition again.
    await (await post(relay.origin, payload(10))).body.cancel();
    assert.equal((await post(relay.origin, payload(10))).status, 202);
    assert.equal(await pullStatusNotices(ctx, bindings[0]), 1);
    assert.equal(await pullStatusNotices(ctx, bindings[0]), 0);
    assert.equal(await pullStatusNotices(ctx, bindings[1]), 0);

    const { port, origin } = relay;
    await relay.stop();
    relay = null;
    await assert.rejects(post(origin, payload(11)));
    relay = await startRelay(fixture.root, 'relay', port);
    bindings = statusNoticeBindings(rawBindings(relay.origin), env);
    // GitHub redelivery or reconciliation must supply an event that never reached the relay.
    assert.equal((await post(relay.origin, payload(11))).status, 202);
    assert.equal((await post(relay.origin, payload(12))).status, 202);
    await assert.rejects(pullStatusNotices(ctx, bindings[0], { fetchPage: async (...args) => {
      const response = await fetch(...args);
      await response.body.cancel();
      throw Error('Response lost before local commit');
    } }), /Response lost/);
    assert.equal(readStatusNotices(ctx, scopeA).length, 1);

    fixture.closeContext();
    const reopened = fixture.openContext();
    const fetched = await Promise.all([pullStatusNotices(reopened, bindings[0]), pullStatusNotices(reopened, bindings[0])]);
    assert.deepEqual([...fetched].sort(), [0, 2]);
    assert.equal(readStatusNotices(reopened, scopeA).length, 3);
    assert.deepEqual(readStatusNotices(reopened, scopeB), []);
  } finally {
    await relay?.stop();
  }
});

test('a normal watcher and MCP handoff expose pending checks without board changes or worker dispatch', async t => {
  const { ctx, fixture, scopeA, scopeB, rawBindings, routes } = setup(t);
  assert.throws(() => createNoticeRelay({
    config, databasePath: path.join(fixture.root, 'runtime', 'state', 'workbench.sqlite'), env,
  }), /dedicated notice relay database/);
  const relay = await startRelay(fixture.root);
  const initialBoards = routes.map(dir => readFileSync(path.join(fixture.root, dir, 'board.md'), 'utf8'));
  writeFileSync(path.join(fixture.root, 'status-notices.json'), JSON.stringify(rawBindings(relay.origin)));
  const watcher = spawn(process.execPath, ['--experimental-sqlite', cli, '--config', fixture.configPath, 'watch-board'], {
    env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let watcherStatus = '';
  watcher.stdout.resume();
  watcher.stderr.setEncoding('utf8').on('data', data => { watcherStatus += data; });
  async function until(predicate) {
    for (let i = 0; i < 150; i++) {
      if (predicate()) return;
      if (watcher.exitCode !== null) break;
      await delay(40);
    }
    throw new Error('Watcher did not consume the test notice. ' + watcherStatus);
  }
  try {
    await until(() => ctx.db.prepare('SELECT state FROM watch_service WHERE id=1').get()?.state === 'online');
    await post(relay.origin, payload(20));
    await post(relay.origin, payload(21, { route: 1 }));
    await until(() => readStatusNotices(ctx, scopeA).length === 1 && readStatusNotices(ctx, scopeB).length === 1);
    const a = localMcp(fixture.configPath, scopeA);
    const b = localMcp(fixture.configPath, scopeB);
    assert.equal(a.status_notices[0].state, 'pending_check');
    assert.equal(b.status_notices[0].state, 'pending_check');
    assert.notEqual(a.status_notices[0].event_id, b.status_notices[0].event_id);
    const [channelA] = statusNoticeBindings(rawBindings(relay.origin), env);
    await assert.rejects(pullStatusNotices(ctx, { ...channelA, scope: scopeB }), /feed_changed/);
    assert.equal(readHandoff(ctx, { scope: scopeA }).return_receipts.length, 0);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM workers').get().n, 0);
    assert.deepEqual(routes.map(dir => readFileSync(path.join(fixture.root, dir, 'board.md'), 'utf8')), initialBoards);
  } finally {
    if (watcher.exitCode === null && watcher.signalCode === null) {
      const closed = once(watcher, 'close');
      watcher.kill();
      await closed;
    }
    await relay.stop();
  }
});

test('a changed relay database cannot silently advance an existing local cursor', async t => {
  const { ctx, fixture, rawBindings, scopeA } = setup(t);
  let relay = await startRelay(fixture.root);
  const [binding] = statusNoticeBindings(rawBindings(relay.origin), env);
  try {
    await post(relay.origin, payload(10));
    await pullStatusNotices(ctx, binding);
    const { port } = relay;
    await relay.stop();
    relay = null;
    relay = await startRelay(fixture.root, 'different-relay', port);
    await post(relay.origin, payload(11));
    await post(relay.origin, payload(12));
    await assert.rejects(pullStatusNotices(ctx, binding), /feed_changed/);
    assert.equal(readStatusNotices(ctx, scopeA).length, 1);
  } finally {
    await relay?.stop();
  }
});

test('SSE keeps one reader connection open, then resumes the same feed after disconnect', async t => {
  const { ctx, fixture, scopeA, scopeB, rawBindings } = setup(t);
  const requests = [];
  const record = req => {
    if (req.url.startsWith('/notices/alpha')) requests.push({
      accept: req.headers.accept,
      cursor: req.headers['last-event-id'],
    });
  };
  let relay = await startRelay(fixture.root, 'sse', 0, record);
  const bind = rawBindings(relay.origin);
  bind.bindings = [{ ...bind.bindings[0], transport: 'sse' }];
  writeFileSync(path.join(fixture.root, 'status-notices.json'), JSON.stringify(bind));
  const watcher = spawn(process.execPath, ['--experimental-sqlite', cli, '--config', fixture.configPath, 'watch-board'], {
    env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let notices = '';
  watcher.stdout.resume();
  watcher.stderr.setEncoding('utf8').on('data', data => { notices += data; });

  async function until(predicate) {
    for (let i = 0; i < 190; i++) {
      if (predicate()) return;
      if (watcher.exitCode !== null) break;
      await delay(40);
    }
    throw new Error('The SSE watcher did not make progress. ' + notices);
  }

  try {
    await until(() => notices.includes('"connection":"sse"'));
    assert.deepEqual(requests, [{accept: 'text/event-stream', cursor: '0'}]);
    assert.equal((await post(relay.origin, payload(30))).status, 202);
    assert.equal((await post(relay.origin, payload(30))).status, 202);
    await until(() => readStatusNotices(ctx, scopeA).length === 1);
    assert.equal((await post(relay.origin, payload(31))).status, 202);
    await until(() => readStatusNotices(ctx, scopeA).length === 2);
    assert.equal(requests.length, 1);

    const { port } = relay;
    await relay.stop();
    relay = null;
    await until(() => notices.includes('unavailable'));
    relay = await startRelay(fixture.root, 'sse', port, record);
    assert.equal((await post(relay.origin, payload(32))).status, 202);
    await until(() => readStatusNotices(ctx, scopeA).length === 3);
    assert.deepEqual(requests[1], {accept: 'text/event-stream', cursor: '2'});
    assert.deepEqual(readStatusNotices(ctx, scopeB), []);
    assert.equal(localMcp(fixture.configPath, scopeA).status_notices[0].state, 'pending_check');
  } finally {
    if (watcher.exitCode === null && watcher.signalCode === null) {
      const closed = once(watcher, 'close');
      watcher.kill();
      await closed;
    }
    await relay?.stop();
  }
});
