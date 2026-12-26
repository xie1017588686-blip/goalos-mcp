import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { feedId, noticeChannel, noticeCredential, noticePageSize, readNoticeBytes } from './notice-protocol.mjs';

const bodyLimit = 512 * 1024;
const maxPerFeed = 10_000;
const relayApplicationId = 0x474e524c;
const sha = /^[a-f0-9]{40}$/;
const digest = text => createHash('sha256').update(text).digest();

function selectChannels(config, env, secret) {
  if (!Array.isArray(config.channels) || !config.channels.length) throw new Error('A notice channel is required.');
  const channels = new Map();
  const routes = new Map();
  const usedCredentials = new Set([secret]);
  for (const entry of config.channels) {
    const { channel, repositoryId, pullRequest, headRef, tokenEnv } = entry;
    if (typeof channel !== 'string' || !noticeChannel.test(channel) || !Number.isSafeInteger(repositoryId)
        || repositoryId < 1 || !Number.isSafeInteger(pullRequest) || pullRequest < 1
        || typeof headRef !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,95}$/.test(headRef)) {
      throw new Error('Invalid notice channel.');
    }
    const key = JSON.stringify([repositoryId, pullRequest, headRef]);
    const token = noticeCredential(env, tokenEnv);
    if (channels.has(channel) || routes.has(key) || usedCredentials.has(token)) {
      throw new Error('Each notice channel requires a distinct route and credential.');
    }
    usedCredentials.add(token);
    const binding = { channel, key, tokenHash: digest(token) };
    channels.set(channel, binding);
    routes.set(key, binding);
  }
  return { channels, routes };
}

function send(res, status, data) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
  res.end(data === undefined ? undefined : JSON.stringify(data));
}

function verifiedEvent(req, body, secret, routes) {
  const signature = req.headers['x-hub-signature-256'];
  if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature)) return null;
  const expected = createHmac('sha256', secret).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) return null;
  if (req.headers['x-github-event'] !== 'pull_request' || !feedId.test(req.headers['x-github-delivery'] ?? '')) return {};
  let event;
  try { event = JSON.parse(body.toString('utf8')); } catch { return {}; }
  const repo = event?.repository?.id;
  const pr = event?.pull_request;
  const head = pr?.head;
  if (event?.action !== 'synchronize' || pr?.number !== event?.number || head?.repo?.id !== repo
      || pr?.base?.repo?.id !== repo || head?.sha !== event.after || typeof event.before !== 'string'
      || typeof event.after !== 'string' || !sha.test(event.before) || !sha.test(event.after) || event.before === event.after) return {};
  const channel = routes.get(JSON.stringify([repo, event.number, head?.ref]))?.channel;
  if (!channel) return {};
  // Retries of the same PR transition share one ID, even if the delivery header changes.
  return { channel, eventId: digest(JSON.stringify([channel, event.before, event.after])).toString('hex') };
}

export function createNoticeRelay({ config, databasePath, env = process.env }) {
  const secret = noticeCredential(env, config.webhookSecretEnv);
  const { channels, routes } = selectChannels(config, env, secret);
  const db = new DatabaseSync(databasePath);
  const waiters = new Map();
  const streams = new Map();
  try {
    const applicationId = db.prepare('PRAGMA application_id').get().application_id;
    const existing = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get();
    if (applicationId !== relayApplicationId && (applicationId !== 0 || existing)) {
      throw new Error('Use a dedicated notice relay database.');
    }
    db.exec('PRAGMA application_id = ' + relayApplicationId);
    db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;" +
      "CREATE TABLE IF NOT EXISTS notice_feeds (channel TEXT PRIMARY KEY, feed_id TEXT NOT NULL, route_hash TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS notice_events (channel TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL," +
      "PRIMARY KEY(channel,seq), UNIQUE(channel,event_id));"
    );
    const insert = db.prepare('INSERT OR IGNORE INTO notice_feeds VALUES (?,?,?)');
    const stored = db.prepare('SELECT feed_id,route_hash FROM notice_feeds WHERE channel=?');
    for (const binding of channels.values()) {
      const routeHash = digest(binding.key).toString('hex');
      insert.run(binding.channel, randomUUID(), routeHash);
      const row = stored.get(binding.channel);
      if (row.route_hash !== routeHash) throw new Error('A notice channel cannot be rebound to another PR.');
      binding.feedId = row.feed_id;
      waiters.set(binding.channel, new Set());
      streams.set(binding.channel, new Set());
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const tail = db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM notice_events WHERE channel=?');
  const already = db.prepare('SELECT 1 FROM notice_events WHERE channel=? AND event_id=?');
  const add = db.prepare('INSERT INTO notice_events VALUES (?,?,?)');
  const page = db.prepare('SELECT event_id FROM notice_events WHERE channel=? AND seq>? ORDER BY seq LIMIT ?');

  function append(channel, eventId) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const duplicate = already.get(channel, eventId);
      const after = tail.get(channel).n;
      if (!duplicate && after >= maxPerFeed) {
        db.exec('ROLLBACK');
        return false;
      }
      if (!duplicate) add.run(channel, after + 1, eventId);
      db.exec('COMMIT');
      if (!duplicate) {
        for (const finish of waiters.get(channel)) finish();
        for (const pump of streams.get(channel)) pump();
      }
      return true;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function serveEventStream(res, binding, after) {
    const consumers = streams.get(binding.channel);
    if (consumers.size >= 4) return send(res, 429);
    let cursor = after;
    let blocked = false;

    function writePage(events) {
      cursor += events.length;
      const frame = JSON.stringify({feed_id: binding.feedId, next_cursor: cursor, events});
      blocked = !res.write('id: ' + cursor + '\ndata: ' + frame + '\n\n');
    }

    function pump() {
      try {
        while (!blocked && !res.destroyed) {
          const rows = page.all(binding.channel, cursor, noticePageSize);
          if (!rows.length) return;
          writePage(rows.map(row => row.event_id));
        }
      } catch { res.destroy(); }
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    const keepAlive = setInterval(() => {
      if (!blocked && !res.destroyed) blocked = !res.write(': keepalive\n\n');
    }, 10_000);
    res.on('close', () => {
      clearInterval(keepAlive);
      consumers.delete(pump);
    });
    res.on('drain', () => {
      blocked = false;
      pump();
    });
    consumers.add(pump);
    writePage([]);
    pump();
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/github' && !url.search) {
      if (Number(req.headers['content-length']) > bodyLimit) return send(res, 413);
      const body = await readNoticeBytes(req, bodyLimit);
      if (!body) return send(res, 413);
      const notice = verifiedEvent(req, body, secret, routes);
      if (!notice) return send(res, 401);
      if (!notice.eventId) return send(res, 204);
      return send(res, append(notice.channel, notice.eventId) ? 202 : 503);
    }

    if (req.method !== 'GET' || !url.pathname.startsWith('/notices/')) return send(res, 404);
    const binding = channels.get(url.pathname.slice('/notices/'.length));
    const auth = /^Bearer ([\x21-\x7e]{32,256})$/.exec(req.headers.authorization ?? '');
    if (!binding || !auth || !timingSafeEqual(binding.tokenHash, digest(auth[1]))) return send(res, 401);
    const sse = req.headers.accept === 'text/event-stream';
    const rawAfter = sse ? req.headers['last-event-id'] ?? '0' : url.searchParams.get('after');
    const after = Number(rawAfter);
    if (rawAfter === null || !/^(0|[1-9]\d*)$/.test(rawAfter) || !Number.isSafeInteger(after)) return send(res, 400);
    if (after > tail.get(binding.channel).n) return send(res, 409);
    if (sse) return serveEventStream(res, binding, after);

    let rows = page.all(binding.channel, after, noticePageSize);
    if (!rows.length && url.searchParams.get('wait') === '1') {
      const pending = waiters.get(binding.channel);
      if (pending.size >= 4) return send(res, 429);
      await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          pending.delete(finish);
          res.off('close', finish);
          resolve();
        };
        const timer = setTimeout(finish, 15_000);
        pending.add(finish);
        res.on('close', finish);
      });
      if (res.destroyed || !db.isOpen) return;
      rows = page.all(binding.channel, after, noticePageSize);
    }
    send(res, 200, {
      feed_id: binding.feedId,
      next_cursor: after + rows.length,
      events: rows.map(row => row.event_id),
    });
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (req, res) => {
    void handle(req, res).catch(() => send(res, 503));
  });
  server.on('close', () => db.close());
  return server;
}
