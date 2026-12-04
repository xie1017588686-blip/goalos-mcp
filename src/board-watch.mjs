import { boardMentions } from './seat-routes.mjs';
import { lstatSync, watch } from 'node:fs';
import path from 'node:path';
import { triggerAutoLearning } from './auto-learn.mjs';
import { discoverWorkspace } from './workspace.mjs';
import { fileText, securePath } from './ui/fs-api.mjs';
import { DEFAULT_LAYOUT, preferredLayoutFile, refreshBoardConfig, workspaceRoots } from './config.mjs';
import { taskRoutes } from './seat-routes.mjs';
import { dispatchWorker } from './runner.mjs';
import { deliverLearningNotices } from './worker-returns.mjs';

// Routes grant delivery rights. Discovering a project never grants those rights.
export function startBoardWatch(ctx, report = console.log, heartbeat = () => {}, ownsLease = () => true, { invoke } = {}) {
  const { config, db } = ctx;
  const observers = new Map();
  const lastActivity = new Map();
  let grants, tasks = [], states = new Map();
  const boardNames = () => new Set((config.layout?.files?.board ?? DEFAULT_LAYOUT.files.board).map(n => n.toLowerCase()));
  function currentRoutes() {
    refreshBoardConfig(config);
    if (grants !== config.boardRoutes) {
      const roots = workspaceRoots(config);
      const found = discoverWorkspace(config).flatMap(p => p.tasks);
      const directories = new Set(config.boardRoutes.map(r => securePath(roots, path.resolve(config.workspaceRoot, r.taskDirectory))));
      const next = [];
      for (const dir of directories) {
        const task = found.find(t => t.dir === dir);
        if (!task) throw new Error('Invalid board task directory.');
        next.push(task);
      }
      for (const [dir, observer] of observers) {
        if (!directories.has(dir)) { observer.close(); observers.delete(dir); lastActivity.delete(dir); }
      }
      for (const { dir } of next) {
        if (observers.has(dir)) continue;
        const observer = watch(dir, (_event, name) => {
          lastActivity.set(dir, Date.now());
          if (!name || boardNames().has(String(name).toLowerCase())) poll();
        });
        observer.on('error', error => report({error:error.message}));
        observers.set(dir, observer);
      }
      tasks = next;
      grants = config.boardRoutes;
    }
    const active = new Map();
    const defaultBoard = preferredLayoutFile(config, 'board');
    for (const task of tasks) {
      for (const route of taskRoutes(ctx, task.scope, task.dir)) {
        if (!route.seat && !route.engine) continue;
        if (!config.engines[route.engine] || typeof route.seat !== 'string' || !/^[\p{L}\p{N}_-]+$/u.test(route.seat))
          throw new Error('Invalid board route, engine or seat.');
        const key = JSON.stringify([task.scope, route.seat, route.engine]);
        active.set(key, states.get(key) ?? { ...route, ...task, board: path.join(task.dir, defaultBoard) });
      }
    }
    states = active;
    return active.values();
  }
  const insert = db.prepare('INSERT OR IGNORE INTO board_delivery VALUES(?,?,?,?,NULL)');
  const update = db.prepare('UPDATE board_delivery SET state=?, worker_id=? WHERE scope=? AND seat=? AND hash=?');
  function scan(route) {
    const { scope, seat, board } = route;
    const stat=lstatSync(board,{bigint:true,throwIfNoEntry:false});
    const revision=stat ? [stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':') : 'absent';
    if(route.revision===revision && !route.pending)return;
    const body = stat ? fileText(securePath(workspaceRoots(config), board)) : '';
    const messages = boardMentions(body, seat);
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
          WHERE d.scope=? AND d.seat=? AND (d.state IN ('reserved','uncertain') OR w.status IN ('queued','running')))
        AND NOT EXISTS (SELECT 1 FROM workers WHERE scope=? AND name=? AND status IN ('queued','running'))`)
        .run(scope, seat, hash, scope, seat, scope, seat);
      if (!claim.changes) continue;
      try {
        const previous = db.prepare(`SELECT worker_id,session_id,gpu_lock,cwd FROM workers
          WHERE scope=? AND name=? AND engine=? ORDER BY started_at DESC,rowid DESC LIMIT 1`)
          .get(scope, seat, route.engine);
        const worker = dispatchWorker(ctx, { scope, name: seat, cwd: previous?.cwd ?? route.dir, engine: route.engine, prompt: text, boardReply: true,
          gpu_lock: previous?.gpu_lock,
          resume_worker_id: config.engines[route.engine].mode === 'codex' && previous?.session_id ? previous.worker_id : undefined }, {fromBoardWatcher:true});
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
  function checkIdleLearning() {
    if (!config.autoLearn?.enabled || !config.autoLearn?.idleObserver) return;
    const idleMs = Math.max(1, config.autoLearn.idleMinutes ?? 10) * 60_000;
    const now = Date.now();
    for (const task of tasks) {
      const touched = lastActivity.get(task.dir);
      if (!touched || now - touched < idleMs) continue;
      const busy = db.prepare("SELECT 1 FROM workers WHERE scope = ? AND status IN ('running', 'queued') LIMIT 1").get(task.scope);
      if (busy) continue;
      lastActivity.delete(task.dir);
      const res = triggerAutoLearning(ctx, { scope: task.scope, trigger_source: 'idle_observer' });
      if (res.status === 'started') report({ scope: task.scope, state: 'learning_started', run_id: res.run_id });
    }
  }
  let stopped = false;
  let sendingLearningNotices = false;
  function sendLearningNotices() {
    if (sendingLearningNotices) return;
    sendingLearningNotices = true;
    void deliverLearningNotices(ctx, tasks.map(task => task.scope), { invoke, ownsLease: () => !stopped && ownsLease() })
      .catch(error => report({ error: error.message }))
      .finally(() => { sendingLearningNotices = false; });
  }

  const poll = () => {
    if (!ownsLease()) return;
    let failure = '';
    try {
      for (const route of currentRoutes()) {
        try { scan(route); } catch (error) { failure = error.message; report({ scope: route.scope, error: failure }); }
      }
      checkIdleLearning();
      sendLearningNotices();
    } catch (error) { failure = error.message; report({ error: failure }); }
    heartbeat(failure);
  };
  for (const route of currentRoutes()) scan(route);
  sendLearningNotices();
  const timer = setInterval(poll, 1000);
  heartbeat('');
  return () => {
    stopped = true;
    clearInterval(timer);
    for (const observer of observers.values()) observer.close();
  };
}
