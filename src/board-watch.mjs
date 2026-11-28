import { createHash } from 'node:crypto';
import { lstatSync, watch } from 'node:fs';
import path from 'node:path';
import { bindBoardTask, discoverWorkspace } from './workspace.mjs';
import { fileText, securePath } from './ui/fs-api.mjs';
import { dispatchWorker } from './runner.mjs';

// Routes grant delivery rights. Discovering a project never grants those rights.
export function startBoardWatch(ctx, report = console.log, heartbeat = () => {}, ownsLease = () => true) {
  const { config, db } = ctx;
  const tasks = discoverWorkspace(config).flatMap(p => p.tasks);
  const routes = config.boardRoutes.map(route => {
    const dir = securePath([config.workspaceRoot], path.resolve(config.workspaceRoot, route.taskDirectory));
    const task = tasks.find(t => t.dir === dir);
    const passive = !route.engine && !route.seat;
    if (!task || (!passive && (!config.engines[route.engine] || typeof route.seat !== 'string' || !/^[\p{L}\p{N}_-]+$/u.test(route.seat)))) {
      throw new Error('Invalid board route, engine or seat.');
    }
    bindBoardTask(config, { scope: task.scope, directory: dir });
    return { ...route, ...task, board: path.join(dir, config.lang === 'en' ? 'board.md' : '留言板.md') };
  });
  db.exec(`CREATE TABLE IF NOT EXISTS board_route_init (scope TEXT, seat TEXT, PRIMARY KEY(scope,seat));
    CREATE TABLE IF NOT EXISTS board_delivery (scope TEXT, seat TEXT, hash TEXT, state TEXT, worker_id TEXT,
    PRIMARY KEY(scope,seat,hash))`);
  const insert = db.prepare('INSERT OR IGNORE INTO board_delivery VALUES(?,?,?,?,NULL)');
  const update = db.prepare('UPDATE board_delivery SET state=?, worker_id=? WHERE scope=? AND seat=? AND hash=?');
  function scan(route) {
    const { scope, seat, board } = route;
    const stat=lstatSync(board,{bigint:true,throwIfNoEntry:false});
    const revision=stat ? [stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':') : 'absent';
    if(route.revision===revision && !route.pending)return;
    const body = stat ? fileText(securePath([config.workspaceRoot], board)) : '';
    if (!seat) {route.revision=revision;return;}
    const messages = body.split(/\r?\n/).slice(0, -1)
      .map(line => line.match(/^\s*(?:-\s+)?@([\p{L}\p{N}_-]+)[\s：:]+(.+)$/u))
      .filter(m => m && m[1] === seat).map(m => ({
        text: m[2].trim(), hash: createHash('sha256').update(m[2].trim()).digest('hex'),
      }));
    db.exec('BEGIN IMMEDIATE');
    try {
      const first = db.prepare('INSERT OR IGNORE INTO board_route_init VALUES(?,?)').run(scope, seat).changes;
      for (const msg of messages) insert.run(scope, seat, msg.hash, first ? 'baseline' : 'pending');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    for (const { hash, text } of messages) {
      // Reserve before spawn. An interrupted/uncertain submission needs inspection, never automatic replay.
      const claim = db.prepare(`UPDATE board_delivery SET state='reserved' WHERE scope=? AND seat=? AND hash=? AND state='pending'
        AND NOT EXISTS (SELECT 1 FROM board_delivery d LEFT JOIN workers w ON w.worker_id=d.worker_id
          WHERE d.scope=? AND d.seat=? AND (d.state IN ('reserved','uncertain') OR w.status IN ('queued','running')))`)
        .run(scope, seat, hash, scope, seat);
      if (!claim.changes) continue;
      try {
        const previous = db.prepare(`SELECT w.worker_id FROM board_delivery d JOIN workers w ON w.worker_id=d.worker_id
          WHERE d.scope=? AND d.seat=? AND w.engine=? AND w.session_id IS NOT NULL ORDER BY w.started_at DESC LIMIT 1`)
          .get(scope, seat, route.engine);
        const worker = dispatchWorker(ctx, { scope, name: seat, cwd: route.dir, engine: route.engine, prompt: text,
          resume_worker_id: config.engines[route.engine].mode === 'codex' ? previous?.worker_id : undefined });
        update.run('submitted', worker.worker_id, scope, seat, hash);
        report({ scope, seat, state: 'submitted', worker_id: worker.worker_id });
      } catch (error) {
        update.run('uncertain', null, scope, seat, hash);
        report({ scope, seat, state: 'uncertain', error: error.message });
      }
    }
    route.pending=!!db.prepare("SELECT 1 FROM board_delivery WHERE scope=? AND seat=? AND state='pending' LIMIT 1").get(scope,seat);
    route.revision=revision;
  }
  const poll = () => {
    if (!ownsLease()) return;
    let failure = '';
    for (const route of routes) {
      try { scan(route); } catch (error) { failure = error.message; report({ scope: route.scope, error: failure }); }
    }
    heartbeat(failure);
  };
  for (const route of routes) scan(route);
  const watchers = routes.map(route => watch(route.dir, (_event, name) => {
    if (!name || String(name) === path.basename(route.board)) poll();
  }));
  for (const w of watchers) w.on('error', error => report({ error: error.message }));
  const timer = setInterval(poll, 1000);
  heartbeat('');
  return () => { clearInterval(timer); for (const w of watchers) w.close(); };
}
