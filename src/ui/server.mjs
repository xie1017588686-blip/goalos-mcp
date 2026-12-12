import { randomBytes } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, watch } from 'node:fs';
import { primeSeat } from '../seat-routes.mjs';
import http from 'node:http';
import path from 'node:path';
import { postMessage } from '../board.mjs';
import { scanCleanup } from '../cleanup.mjs';
import { isPathInside, resolveProject, workspaceRoots } from '../config.mjs';
import { stopWorker } from '../runner.mjs';
import { claimController, readHandoff } from '../handoff.mjs';
import { discoverWorkspace } from '../workspace.mjs';
import { buildInfo, openDecisionEvidence } from '../navigation.mjs';
import { readPublished } from '../deliverables.mjs';
import { workerSkillAudit } from '../skills.mjs';
import { lessonTitles } from './navigation-data.mjs';
import { launchWatcher, watchHealth } from '../watch-service.mjs';
import { readActivity } from '../task-activity.mjs';
import { enrichWorkspaceProjects } from '../task-lifecycle.mjs';
import { EVIDENCE_TEXT_LIMIT, panelSnapshot, readCollaboration } from './collaboration-data.mjs';
import { collectLearningOverview, handleLearningWrite, LEARNING_WRITE_ROUTES, learningBadge } from './learning-api.mjs';
import {
  blockedName, fail, files, fileText, invalidateProgress, projectProgress, securePath, streamFile,
  toggleCheckbox, updateSections, workerProgress, writeDocument, TEXT_LIMIT,
} from './fs-api.mjs';

const HOST = '127.0.0.1';
const STATIC = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/workspace.js': ['workspace.js', 'text/javascript'],
  '/workspace.css': ['workspace.css', 'text/css'], '/portraits.webp': ['portraits.webp', 'image/webp'],
  '/portraits-team.webp': ['portraits-team.webp', 'image/webp'],
  '/board-events.mjs': ['board-events.mjs', 'text/javascript'],
  '/overview.js':['overview.js','text/javascript'],
  '/navigation-view.js':['navigation-view.js','text/javascript'],
  '/activity.js': ['activity.js','text/javascript'],
  '/collaboration-view.js': ['collaboration-view.js', 'text/javascript'],
  '/relationship-graph.js': ['relationship-graph.js', 'text/javascript'],
  '/collaboration.css': ['collaboration.css', 'text/css'],
  '/dialogue-view.js': ['dialogue-view.js', 'text/javascript'],
  '/learning-view.js': ['learning-view.js', 'text/javascript'],
  '/project-view.js': ['project-view.js', 'text/javascript'],
  '/task-overview.css': ['task-overview.css', 'text/css'],
};
const FILE_MUTATIONS = {
  '/api/fs/write': writeDocument,
  '/api/fs/toggle-checkbox': toggleCheckbox,
  '/api/project/sections': updateSections,
};

export function collectSnapshot(ctx, { readOnly = ctx.config.ui?.readOnly === true, fileRevisions = new Map() } = {}) {
  const read = sql => ctx.db.prepare(sql).all();
  const now = Date.now();
  return {
    generated_at: new Date(now).toISOString(),
    lang: ctx.config.lang ?? 'zh',
    read_only: readOnly,
    head_seq: ctx.db.prepare('SELECT COALESCE(MAX(seq), 0) AS head_seq FROM board_messages').get().head_seq,
    projects: Object.values(ctx.config.projects).map(p => ({
      id: p.id, root: p.root, overview: p.overview ?? p.docs ?? null,
      sections: p.sections ?? [], allowed_cwds: p.allowedCwds,
      progress: projectProgress(p), files_revision: fileRevisions.get(p.id) ?? 0,
    })),
    controllers: read('SELECT * FROM controllers ORDER BY claimed_at DESC'),
    park_notes: read('SELECT * FROM park_notes ORDER BY created_at DESC'),
    workers: read(`SELECT worker_id, scope, name, engine, status, gpu_lock, exit_code, session_id, log_path,
      started_at, ended_at, error_message FROM workers ORDER BY (status IN ('running', 'queued')) DESC, started_at DESC LIMIT 80`)
      .map(w => ({ ...w, ...workerProgress(ctx.config, w, now), stoppable: ctx.activeProcesses.has(w.worker_id) ||
        Boolean(ctx.gpuQueues.get(w.gpu_lock)?.some(job => job.workerId === w.worker_id)) })),
    messages: read(`SELECT m.*, a.path AS artifact_path, a.caption AS artifact_caption
      FROM board_messages m LEFT JOIN artifacts a USING (artifact_id) ORDER BY m.seq DESC LIMIT 120`).reverse(),
    artifacts: read('SELECT * FROM artifacts ORDER BY created_at DESC LIMIT 48'),
    learnings: read('SELECT * FROM learnings ORDER BY updated_at DESC LIMIT 80'),
  };
}

function json(res, payload, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function cleanup(ctx, scope) {
  const project = resolveProject(ctx.config, scope);
  const result = scanCleanup(ctx, { scope });
  const archive = securePath([ctx.config.runtimeRoot], path.join(ctx.config.runtimeRoot, 'archive'));
  const manifests = [];
  const candidates = readdirSync(archive, { withFileTypes: true })
    .filter(item => item.isFile() && /^cleanup-.*\.json$/.test(item.name) && !blockedName(item.name))
    .map(item => ({ name: item.name, mtime: lstatSync(path.join(archive, item.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const { name } of candidates) {
    try {
      const manifest = JSON.parse(fileText(securePath([archive], path.join(archive, name))));
      if (typeof manifest?.scope === 'string' && manifest.scope.split('/')[0] === project.id) {
        manifests.push({ ...manifest, manifest_path: path.join(archive, name) });
        if (manifests.length === 12) break;
      }
    } catch { /* Skip incomplete or invalid archives. */ }
  }
  return { ...result, manifests };
}

function snapshotStream(collect, interval = 750) {
  const clients = new Map();
  let timer;
  const push = () => {
    if (!clients.size) return;
    try {
      const { generated_at, ...state } = collect();
      const key = JSON.stringify(state);
      let event;
      for (const [res, previous] of clients) {
        if (res.writableNeedDrain || key === previous) continue;
        clients.set(res, key);
        event ??= `event: snapshot\ndata: ${JSON.stringify({ generated_at, ...state })}\n\n`;
        res.write(event);
      }
    } catch (error) {
      for (const res of clients.keys()) res.destroy(error);
    }
  };
  return {
    push,
    connect(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Connection': 'keep-alive' });
      clients.set(res, '');
      if (!timer) timer = setInterval(push, interval);
      res.on('close', () => {
        clients.delete(res);
        if (!clients.size) { clearInterval(timer); timer = undefined; }
      });
      push();
    },
  };
}

async function payload(req, limit = 32 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); fail(413, 'Request body is too large.'); }
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Expected a JSON object.');
  return body;
}

export async function createUiServer(ctx, { port = 3847, readOnly = false } = {}) {
  readOnly ||= ctx.config.ui?.readOnly === true;
  const fileRevisions = new Map();
  const taskInfo=scope=>{
    const item=readHandoff(ctx,{keyword:scope});
    if(!item?.directory || item.scope!==scope)fail(404,'Unknown task.');
    const boardFile = item.board_file && Object.hasOwn(item.files, item.board_file)
      ? item.board_file
      : Object.keys(item.files).find(name=>/^(board|留言板)\.md$/i.test(name));
    if(boardFile){
      const board=securePath(workspaceRoots(ctx.config),item.files[boardFile]);
      item.board=fileText(board,TEXT_LIMIT,'tail');
      item.board_partial=lstatSync(board).size>TEXT_LIMIT;
    }
    item.activity=readActivity(ctx,item);
    return item;
  };
  const collect = () => collectSnapshot(ctx, { readOnly, fileRevisions });
  const snapshots = snapshotStream(collect);
  const csrfToken = randomBytes(32).toString('hex');
  const assets = Object.fromEntries(Object.entries(STATIC).map(([route, [file, type]]) => {
    const asset = route === '/' && ctx.config.workspaceView ? 'workspace.html' : file;
    let source = readFileSync(new URL(asset, import.meta.url), type.startsWith('image/') ? undefined : 'utf8');
    if (route === '/' && ctx.config.lang === 'en') source = source.replace('lang="zh-CN"', 'lang="en"');
    return [route, { type, source: route === '/' ? source.replace('</head>',
      `  <meta name="goalos-token" content="${csrfToken}">\n</head>`) : source }];
  }));

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const port = server.address().port;
      const hosts = [`${HOST}:${port}`, `localhost:${port}`];
      if (port === 80) hosts.push(HOST, 'localhost');
      if (!hosts.includes(req.headers.host?.toLowerCase())) fail(403, 'Invalid host.');
      const { pathname, searchParams } = new URL(req.url, `http://${HOST}`);
      const worker = pathname.match(/^\/api\/worker\/([^/]+)\/(log|stop)$/);
      const mutate = Object.hasOwn(FILE_MUTATIONS, pathname) ? FILE_MUTATIONS[pathname] : null;
      const watchStart=ctx.config.workspaceView && pathname==='/api/watcher/start';
      const designate = ctx.config.workspaceView && pathname === '/api/controller/member';
      const learningWrite = LEARNING_WRITE_ROUTES.has(pathname);
      const writeRoute = learningWrite || designate || mutate || watchStart || pathname === '/api/board/post' || worker?.[2] === 'stop';
      if (req.method === 'POST' && writeRoute) {
        if (readOnly) fail(405, 'Method Not Allowed in read-only mode.');
        if (req.headers['x-goalos-token'] !== csrfToken) fail(403, 'Invalid GoalOS token.');
        const bodyLimit = mutate === writeDocument ? 6 * TEXT_LIMIT + 32 * 1024 : undefined;
        const body = await payload(req, bodyLimit);
        if (learningWrite) {
          const out = handleLearningWrite(ctx, pathname, body);
          snapshots.push();
          return json(res, out);
        }
        if (designate) {
          if (typeof body.member_worker_id !== 'string' || !body.member_worker_id) fail(400,'Select a task member.');
          const result = claimController(ctx,{scope:body.scope,member_worker_id:body.member_worker_id});
          return json(res,{controller:result.controller});
        }
        if(watchStart)return json(res,launchWatcher(ctx));
        if (mutate) {
          const result = mutate(ctx.config, body);
          invalidateProgress(ctx.config.projects[body.project]);
          fileRevisions.set(body.project, (fileRevisions.get(body.project) ?? 0) + 1);
          snapshots.push();
          return json(res, result);
        }
        const { scope, text, reason } = body;
        if (worker) return json(res, await stopWorker(ctx, { scope, reason, worker_id: decodeURIComponent(worker[1]) }));
        if(ctx.config.workspaceView){
          const item=taskInfo(scope);
          const member=item.activity.members.find(s=>s.name===body.recipient && s.selectable);
          if(!member)fail(409,'Select a current recipient for this task.');
          if(typeof text!=='string'||!text.trim()||text.length>8000)fail(400,'Invalid message.');
          if(member.delivery==='worker' && watchHealth(ctx).state!=='online')fail(409,'Watcher is offline.');
          if(member.delivery==='worker')primeSeat(ctx,scope,member.name,path.join(item.directory,ctx.config.lang==='en'?'board.md':'留言板.md'));
          return json(res,postMessage(ctx,{scope,text:'@'+member.name+' '+text.trim().replace(/\s+/g,' '),sender:'Owner',sender_role:'owner'}));
        }
        return json(res, postMessage(ctx, { scope, text, sender: 'owner', sender_role: 'owner', kind: 'owner_note' }));
      }
      if (req.method !== 'GET' || writeRoute) fail(405, 'Method Not Allowed.');
      if (Object.hasOwn(assets, pathname)) {
        const { type, source } = assets[pathname];
        res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
        res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
        return res.end(source);
      }
      if (pathname === '/api/snapshot') return json(res, collect());
      if (pathname === '/api/learning/overview') return json(res, collectLearningOverview(ctx, { scope: searchParams.get('scope'), readOnly, filter:searchParams.get('filter'), offset:Number(searchParams.get('offset')) }));
      if(ctx.config.workspaceView && pathname==='/api/watcher')return json(res,{...watchHealth(ctx),readOnly});
      if (ctx.config.workspaceView && pathname === '/api/workspace/citation') {
        return json(res,openDecisionEvidence(ctx,{
          scope:searchParams.get('scope'), document:searchParams.get('path'),
          sha256:searchParams.get('sha256'), offset:Number(searchParams.get('offset')),
        }));
      }
      if (ctx.config.workspaceView && pathname === '/api/workspace/published') {
        return json(res,readPublished(ctx, {
          scope:searchParams.get('scope'), version:searchParams.get('version'), path:searchParams.get('path'),
          offset:Number(searchParams.get('offset')), limit:16000,
        }));
      }
      if (ctx.config.workspaceView && pathname === '/api/workspace/events') {
        const view = searchParams.get('view');
        const scope = searchParams.get('scope');
        const document = searchParams.get('document');
        const anchor = searchParams.get('anchor');
        const collectDisk = () => {
          const projects = enrichWorkspaceProjects(ctx, discoverWorkspace(ctx.config));
          const tasks = projects.flatMap(p => p.tasks);
          const task = scope ? tasks.find(t => t.scope === scope) : tasks.find(t => t.active) ?? tasks[0];
          setWatchedDirectory(task?.dir);
          const item = task ? taskInfo(task.scope) : null;
          const audits = item && view === 'overview' ? workerSkillAudit(ctx,item.scope) : [];
          const titles = item && view === 'overview' ? lessonTitles(ctx,item) : undefined;
          if (item) item.collaboration = readCollaboration(ctx, item);
          let text = null;
          if (document && item?.files && Object.hasOwn(item.files, document)) {
            const file = securePath([item.directory, ...workspaceRoots(ctx.config)], item.files[document]);
            const size = lstatSync(file).size;
            if (size <= TEXT_LIMIT) text = fileText(file);
            else if (!anchor) text = fileText(file, TEXT_LIMIT, 'head') + '\n…';
            else {
              // Handoff notes can also refer to the beginning of a long log.
              let original = fileText(file, EVIDENCE_TEXT_LIMIT, 'tail');
              let found = original.lastIndexOf(anchor);
              if (found < 0 && size > EVIDENCE_TEXT_LIMIT) {
                original = fileText(file, EVIDENCE_TEXT_LIMIT, 'head');
                found = original.lastIndexOf(anchor);
              }
              const start = Math.max(0, found - 6000);
              const end = found < 0 ? TEXT_LIMIT : found + anchor.length + 6000;
              text = (start ? '…\n' : '') + original.slice(start, end) + (end < original.length ? '\n…' : '');
            }
          }
          return {
            build:buildInfo(), projects:projects.map(({dir,readme,tasks,...project})=>({
              ...project, tasks:tasks.map(({dir,...task})=>task),
            })),
            item: panelSnapshot(item, view, audits, titles), text, lang: ctx.config.lang, readOnly,
            learning: learningBadge(ctx, task?.scope), needsInit: Boolean(ctx.config.needsInit),
          };
        };
        let observer, timer, directory;
        const stream = snapshotStream(collectDisk, 20000);
        function setWatchedDirectory(next) {
          if (next === directory) return;
          observer?.close();
          directory = next;
          if (!next) return;
          try {
            observer = watch(next, () => {
              clearTimeout(timer);
              timer = setTimeout(stream.push, 90);
            });
            observer.on('error', () => { observer.close(); directory = undefined; });
          } catch { directory = undefined; }
        }
        res.on('close', () => { observer?.close(); clearTimeout(timer); });
        return stream.connect(res);
      }
      if (pathname === '/api/events') return snapshots.connect(res);
      if (pathname === '/api/fs/list' || pathname === '/api/fs/read') {
        const result = files(ctx.config, searchParams, pathname.endsWith('/read'));
        return result.raw ? streamFile(res, result.raw) : json(res, result);
      }
      if (pathname === '/api/cleanup') return json(res, cleanup(ctx, searchParams.get('scope')));
      if (worker) {
        const row = ctx.db.prepare('SELECT scope, log_path FROM workers WHERE worker_id = ?').get(decodeURIComponent(worker[1]));
        if (!row) fail(404, 'Worker not found.');
        const project = resolveProject(ctx.config, row.scope);
        const runtime = ctx.config.runtimeRoot;
        if (!isPathInside(path.join(runtime, 'projects', project.id, 'logs'), row.log_path)) fail(403, 'Forbidden log path.');
        const tail = Math.min(1000, Math.max(1, Math.floor(Number(searchParams.get('tail')) || 120)));
        const text = fileText(securePath([runtime], path.resolve(row.log_path)), TEXT_LIMIT, 'tail');
        return json(res, { lines: text ? text.replace(/\r?\n$/, '').split(/\r?\n/).slice(-tail) : [] });
      }
      const artifact = pathname.match(/^\/api\/artifact\/([^/]+)$/);
      if (artifact) {
        const row = ctx.db.prepare('SELECT scope, path FROM artifacts WHERE artifact_id = ?').get(decodeURIComponent(artifact[1]));
        if (!row) fail(404, 'Artifact not found.');
        const config = ctx.config;
        const project = resolveProject(config, row.scope);
        const roots = [config.workspaceRoot, config.runtimeRoot, config.tempRoot, project.root, ...project.allowedCwds];
        return streamFile(res, securePath(roots, path.resolve(row.path)), Infinity);
      }
      fail(404, 'Not Found.');
    } catch (error) {
      if (res.headersSent) return res.destroy(error);
      const status = error.status ?? ({ ENOENT: 404, ENOTDIR: 404, EACCES: 403, EPERM: 403 }[error.code] || 400);
      json(res, { error: error.status ? error.message : status === 404 ? 'File not found.' : 'Request could not be completed.' }, status);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });
  return { server, url: `http://${HOST}:${server.address().port}` };
}
