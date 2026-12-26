import { experimentAttention } from '../../navigation.mjs';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { discoverWorkspace, discoveredTask } from '../../workspace.mjs';
import { workspaceRoots } from '../../config.mjs';
import { enrichWorkspaceProjects } from '../../task-lifecycle.mjs';
import { fail, securePath, streamFile } from '../fs-api.mjs';

// Only named, prebuilt posters are eligible. Never enumerate a media library or run a renderer here.
const POSTERS = ['cover.webp','cover.jpg','cover.png','封面.webp','封面.jpg','封面.png'];
const LIMIT = 2 * 1024 * 1024;

function poster(roots, directory) {
  for (const name of POSTERS) {
    try {
      const candidate = path.join(directory, name);
      const stat = lstatSync(candidate, { throwIfNoEntry:false });
      if (!stat?.isFile() || stat.nlink !== 1 || !stat.size || stat.size > LIMIT) continue;
      const file = securePath(roots, candidate);
      const key = createHash('sha256').update(JSON.stringify([file,stat.ctimeMs,stat.mtimeMs,stat.size])).digest('hex');
      return { key, file, directory, modified:stat.mtimeMs };
    } catch { /* Inaccessible covers fall back to the bundled artwork. */ }
  }
}

function indexWorkspace(ctx, roots) {
  const files = new Map();
  const tracked=new Set();
  for(const table of ['experiment_events','task_feedback']){
    if(ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(table))
      for(const {scope} of ctx.db.prepare('SELECT DISTINCT scope FROM '+table).all()) tracked.add(scope);
  }
  function attention(project,task) {
    const {scope}=task;
    if(!tracked.has(scope)) return {};
    try {return experimentAttention(ctx,discoveredTask(ctx.config,project,task));}
    catch {return {recheck:'unknown'};}
  }
  const projects = enrichWorkspaceProjects(ctx, discoverWorkspace(ctx.config)).map(project => {
    const tasks = project.tasks.map(task=>{
      const {scope,name,state,waiting,updated_at}=task;
      return {...attention(project,task),scope,name,state,waiting,updated:Date.parse(updated_at)||0};
    }).sort((a,b)=>b.updated-a.updated);
    // A project poster pins the artwork. Otherwise use the newest explicitly supplied task cover.
    let cover = poster(roots, project.dir);
    if (!cover) {
      for (const task of project.tasks) {
        const next = poster(roots,task.dir);
        if (next && (!cover || next.modified > cover.modified)) cover = next;
      }
    }
    if (cover) files.set(cover.key, cover);
    return { id:project.projectId, name:project.name, tasks, cover:cover?.key,
      updated:Math.max(tasks[0]?.updated || 0, cover?.modified || 0) };
  });
  projects.sort((a,b)=>b.updated-a.updated || a.name.localeCompare(b.name));
  return { projects,files,scopes:new Set(projects.flatMap(p=>p.tasks.map(t=>t.scope))) };
}

function seats(ctx, scopes) {
  const rows = ctx.db.prepare("SELECT scope,name,status,pid,gpu_lock FROM workers WHERE status IN ('running','queued') ORDER BY started_at DESC").all();
  const result = [];
  for (const row of rows) {
    if (!scopes.has(row.scope)) continue;
    let state = row.status;
    if (state==='running') {
      state='unconfirmed';
      if (Number.isInteger(row.pid) && row.pid>0) {
        try { process.kill(row.pid,0); state='running'; } catch { /* Match the workbench's liveness check. */ }
      }
    }
    result.push({scope:row.scope, name:row.name, state, gpu:!!row.gpu_lock});
  }
  return result;
}

// One cache per UI server. No background timers, subscriptions or per-window filesystem walks.
export function atelierData(ctx, readOnly, clock = Date.now) {
  let index, expires=0;
  const roots = workspaceRoots(ctx.config);
  function current() {
    if (!index || clock() >= expires) {
      index = indexWorkspace(ctx,roots);
      expires = clock()+30000;
    }
    return index;
  }
  return {
    invalidate() { expires=0; },
    snapshot() {
      const {projects,scopes} = current();
      return {projects, workers:seats(ctx,scopes), readOnly, needsInit:!!ctx.config.needsInit};
    },
    cover(key,res) {
      const found = current().files.get(key);
      if (!found || poster(roots,found.directory)?.key !== key) fail(404,'Cover unavailable.');
      return streamFile(res,found.file,LIMIT);
    },
  };
}
