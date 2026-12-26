import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { refreshBoardConfig } from './config.mjs';
import { discoverWorkspace, diskScope } from './workspace.mjs';
import { feedId, noticeChannel, noticeCredential, noticeId, noticePageSize, readNoticeBytes } from './notice-protocol.mjs';

function validateScopeGrant(ctx, scope) {
  refreshBoardConfig(ctx.config);
  const task = discoverWorkspace(ctx.config).flatMap(project => project.tasks).find(item => item.scope === scope);
  if (!task || !ctx.config.boardRoutes.some(route => path.resolve(ctx.config.workspaceRoot, route.taskDirectory) === task.dir)) {
    throw new Error('status_notice_scope_unavailable');
  }
}

export function statusNoticeBindings(config, env = process.env) {
  if (!Array.isArray(config.bindings) || !config.bindings.length) throw new Error('A status notice binding is required.');
  const channels = new Set();
  const scopes = new Set();
  return config.bindings.map(({ channel, scope, url, tokenEnv, transport }) => {
    const relay = new URL(url);
    if (typeof channel !== 'string' || !noticeChannel.test(channel) || !diskScope(scope)
        || channels.has(channel) || scopes.has(scope)
        || (transport !== undefined && transport !== 'sse')
        || relay.username || relay.password || relay.pathname !== '/' || relay.search || relay.hash
        || (relay.protocol !== 'https:' && !(relay.protocol === 'http:' && relay.hostname === '127.0.0.1'))) {
      throw new Error('Invalid status notice binding.');
    }
    channels.add(channel);
    scopes.add(scope);
    return { channel, scope, origin: relay.origin, token: noticeCredential(env, tokenEnv), ...(transport && {transport}) };
  });
}

function cursorFor(ctx, channel) {
  return ctx.db.prepare('SELECT scope,origin,feed_id,cursor FROM status_notice_feeds WHERE channel=?').get(channel);
}

function sameBinding(stored, binding) {
  return !stored || (stored.scope === binding.scope && stored.origin === binding.origin);
}

function saveNotices(ctx, binding, old, page) {
  const db = ctx.db;
  db.exec('BEGIN IMMEDIATE');
  try {
    const latest = cursorFor(ctx, binding.channel);
    if (!sameBinding(latest, binding) || (latest && latest.feed_id !== page.feed_id)) {
      throw new Error('status_notice_feed_changed');
    }
    if ((latest?.cursor ?? 0) !== (old?.cursor ?? 0)) {
      db.exec('COMMIT');
      return 0;
    }
    if (!latest) {
      db.prepare('INSERT INTO status_notice_feeds VALUES (?,?,?,?,0)')
        .run(binding.channel, binding.scope, binding.origin, page.feed_id);
    }
    const insert = db.prepare('INSERT INTO status_notices VALUES (?,?,?,?)');
    const now = new Date().toISOString();
    for (const [index, event] of page.events.entries()) {
      insert.run(binding.channel, event, (old?.cursor ?? 0) + index + 1, now);
    }
    db.prepare('UPDATE status_notice_feeds SET cursor=? WHERE channel=?').run(page.next_cursor, binding.channel);
    db.exec('COMMIT');
    return page.events.length;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function pullStatusNotices(ctx, binding, {
  fetchPage = fetch,
  owns = () => true,
  signal,
  wait = false,
} = {}) {
  if (!ctx.db.isOpen || !owns()) return 0;
  validateScopeGrant(ctx, binding.scope);
  const current = cursorFor(ctx, binding.channel);
  if (!sameBinding(current, binding)) throw new Error('status_notice_feed_changed');

  const after = current?.cursor ?? 0;
  const url = new URL('/notices/' + binding.channel, binding.origin);
  url.searchParams.set('after', String(after));
  if (wait) url.searchParams.set('wait', '1');
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetchPage(url, {
    headers: { Authorization: 'Bearer ' + binding.token },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(response.status === 409 ? 'status_notice_cursor_conflict' : 'status_notice_relay_unavailable');
  }

  const bytes = response.body && await readNoticeBytes(response.body, 16 * 1024);
  if (!bytes) throw new Error('status_notice_invalid_page');
  const page = parseNoticePage(bytes.toString('utf8'), after);
  if (!ctx.db.isOpen || !owns()) return 0;
  validateScopeGrant(ctx, binding.scope);
  return saveNotices(ctx, binding, current, page);
}

function parseNoticePage(raw, after) {
  const page = JSON.parse(raw);
  if (typeof page?.feed_id !== 'string' || !feedId.test(page.feed_id) || !Array.isArray(page.events)
      || page.events.length > noticePageSize || page.next_cursor !== after + page.events.length
      || page.events.some(id => typeof id !== 'string' || !noticeId.test(id))
      || new Set(page.events).size !== page.events.length) throw new Error('status_notice_invalid_page');
  return page;
}

async function subscribeStatusNotices(ctx, binding, owns, stopped, onConnected) {
  if (!owns()) return;
  validateScopeGrant(ctx, binding.scope);
  let current = cursorFor(ctx, binding.channel);
  if (!sameBinding(current, binding)) throw new Error('status_notice_feed_changed');
  let cursor = current?.cursor ?? 0;
  const url = new URL('/notices/' + binding.channel, binding.origin);
  const stream = new AbortController();
  const signal = AbortSignal.any([stopped, stream.signal]);
  let watchdog;
  function expectBytes(delayMs) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => stream.abort(), delayMs);
  }
  expectBytes(20_000);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: 'Bearer ' + binding.token,
        Accept: 'text/event-stream',
        'Last-Event-ID': String(cursor),
      },
      redirect: 'error',
      signal,
    });
    if (!response.ok || !response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new Error(response.status === 409 ? 'status_notice_cursor_conflict' : 'status_notice_relay_unavailable');
    }

    const decoder = new TextDecoder('utf-8', { fatal: true });
    let pending = '';
    let connected = false;
    const frameLimit = 16 * 1024;
    for await (const bytes of response.body) {
      if (!owns()) return;
      expectBytes(35_000);
      pending += decoder.decode(bytes, { stream: true });
      for (let end; (end = pending.indexOf('\n\n')) !== -1;) {
        if (end > frameLimit) throw new Error('status_notice_invalid_page');
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (frame === ': keepalive') continue;
        const match = /^id: (0|[1-9]\d*)\ndata: ([^\n]+)$/.exec(frame);
        if (!match) throw new Error('status_notice_invalid_page');
        const page = parseNoticePage(match[2], cursor);
        if (String(page.next_cursor) !== match[1] || (!connected && page.events.length)) {
          throw new Error('status_notice_invalid_page');
        }
        if (!owns()) return;
        validateScopeGrant(ctx, binding.scope);
        saveNotices(ctx, binding, current, page);
        current = cursorFor(ctx, binding.channel);
        if (current.cursor !== page.next_cursor) throw new Error('status_notice_cursor_conflict');
        cursor = current.cursor;
        if (!connected) {
          connected = true;
          onConnected();
        }
      }
      if (pending.length > frameLimit) throw new Error('status_notice_invalid_page');
    }
  } finally {
    clearTimeout(watchdog);
    stream.abort();
  }
  if (owns()) throw new Error('status_notice_relay_unavailable');
}

export function readStatusNotices(ctx, scope) {
  return ctx.db.prepare(
    "SELECT n.event_id, n.received_at, 'pending_check' AS state FROM status_notices n " +
    "JOIN status_notice_feeds f USING(channel) WHERE f.scope=? ORDER BY n.seq DESC LIMIT 50"
  ).all(scope);
}

export function startStatusNoticeConsumer(ctx, owns, report = console.error) {
  const file = path.join(path.dirname(ctx.config.configPath), 'status-notices.json');
  if (!existsSync(file)) return () => {};
  let bindings;
  let config;
  try {
    config = readFileSync(file, 'utf8');
    bindings = statusNoticeBindings(JSON.parse(config.replace(/^\uFEFF/, '')));
  } catch {
    report({ transport: 'status_notices', state: 'invalid_configuration' });
    return () => {};
  }

  const controller = new AbortController();
  const active = () => {
    if (controller.signal.aborted || !ctx.db.isOpen || !owns()) return false;
    try { return readFileSync(file, 'utf8') === config; } catch { return false; }
  };
  async function consume(binding) {
    let previous;
    while (active()) {
      let state = 'online';
      try {
        if (binding.transport === 'sse') {
          await subscribeStatusNotices(ctx, binding, active, controller.signal, () => {
            if (previous !== 'online') report({ transport: 'status_notices', channel: binding.channel, state: 'online', connection: 'sse' });
            previous = 'online';
          });
        } else {
          await pullStatusNotices(ctx, binding, { owns: active, signal: controller.signal, wait: true });
        }
      } catch (error) {
        state = [
          'status_notice_feed_changed', 'status_notice_cursor_conflict',
          'status_notice_scope_unavailable', 'status_notice_invalid_page',
        ].includes(error.message) ? error.message : 'unavailable';
      }
      if (!active()) return;
      if (state !== previous) report({ transport: 'status_notices', channel: binding.channel, state });
      previous = state;
      await delay(state === 'online' ? 250 : 3000, undefined, { signal: controller.signal })
        .catch(() => {});
    }
  }

  for (const binding of bindings) void consume(binding);
  return () => controller.abort();
}
