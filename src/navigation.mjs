import { afterCommit } from './recovery.mjs';
import { experimentState, checkDependencies, experimentCounts, experimentLog, appendExperiment } from './experiments.mjs';
import { verifyTrialMaterial } from './trial.mjs';
import { appendFeedback, feedbackSummary, readThreads } from './feedback.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverWorkspace, diskScope, findWorkspaceItem, bindBoardTask } from './workspace.mjs';
import { enrichWorkspaceProjects } from './task-lifecycle.mjs';
import { controllerClaims, taskContinuity } from './continuity.mjs';
import { blockedName, fileText, securePath } from './ui/fs-api.mjs';
import { requireCurrentChat } from './worker-returns.mjs';
import { listVersions, onHold, readCurrent } from './deliverables.mjs';

const hash = s => createHash('sha256').update(s).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).version;
let build;
export function buildInfo() {
  if (build) return build;
  let commit = null;
  // Never report a surrounding user's repository as the running package.
  if (existsSync(path.join(root,'.git'))) {
    const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:1500,stdio:['ignore','pipe','ignore']}).trim();
    try {
      const head = git('rev-parse','--short=12','HEAD');
      const dirty = git('status','--porcelain','--untracked-files=normal','--','src','bin','skills','package.json');
      if (/^[0-9a-f]{12,}$/.test(head)) commit = head + (dirty ? '+local' : '');
    } catch { /* A published archive may have no usable Git metadata. */ }
  }
  return build = Object.freeze({ version, commit });
}

function integer(n,min,max) {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('Invalid page bounds.');
  return n;
}
function task(ctx,scope) {
  if (!diskScope(scope)) throw new Error('A disk task scope is required.');
  const item=findWorkspaceItem(ctx.config,scope);
  if (item.scope !== scope) throw new Error('Unknown task scope.');
  return item;
}
function regular(base,filename) {
  const file=securePath([base],filename);
  const info=lstatSync(file);
  if (!info.isFile() || info.nlink !== 1) throw new Error('Expected a single regular document.');
  return file;
}
function preview(base,file) {
  if (!file) return null;
  try {
    return fileText(regular(base,file),2048,'head').replace(/\s+/gu,' ').trim().slice(0,220);
  } catch { return null; }
}
const exists = db => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_decisions'").get();
function latest(ctx,scope) {
  if (!exists(ctx.db)) return null;
  const row=ctx.db.prepare('SELECT body FROM task_decisions WHERE scope=? ORDER BY revision DESC LIMIT 1').get(scope);
  return row ? JSON.parse(row.body) : null;
}

// This is a directory, not a search result. It must work without a project name.
export function workspaceMap(ctx,{project_id,offset=0,limit=30}={}) {
  integer(offset,0,Number.MAX_SAFE_INTEGER); integer(limit,1,80);
  const projects=discoverWorkspace(ctx.config).sort((a,b)=>a.projectId.localeCompare(b.projectId));
  const paging=count=>({build:buildInfo(),total:count,offset,next_offset:offset+limit<count?offset+limit:null});
  if (project_id===undefined) return {
    ...paging(projects.length),needs_init:!!ctx.config.needsInit,
    projects:projects.slice(offset,offset+limit).map(p=>({
      project_id:p.projectId,name:p.name,description:preview(p.dir,p.readme),tasks:p.tasks.length,
    })),
    next:'workspace_map(project_id) lists tasks. source_read(project_id) opens the project overview. Use handoff(scope) for task evidence.',
  };
  const project=projects.find(p=>p.projectId===project_id);
  if (!project) throw new Error('Unknown project ID.');
  const tasks=enrichWorkspaceProjects(ctx,projects).find(p=>p.projectId===project_id).tasks;
  const sorted=tasks.toSorted((a,b)=>Number(b.active)-Number(a.active)||a.scope.localeCompare(b.scope));
  return { ...paging(tasks.length),project_id,project:project.name,overview:project.readme?path.basename(project.readme):null,
    tasks:sorted.slice(offset,offset+limit).map(t=>({
      scope:t.scope,name:t.name,state:t.state,state_source:t.state_source,authorized:t.authorized,waiting_on:t.waiting_on,
      note:t.note||null,has_assessment:!!latest(ctx,t.scope),
    })),
    next:'A task label is not proof of delivery. Check handoff(scope), originals and current files before acting.',
  };
}

const sourceLimit=32*1024*1024;
// Only the controller of a writable route gets a file browser. Never expose
// the surrounding project, historical versions, hidden files or arbitrary paths.
const textSource = /\.(md|txt|jsonl?|csv|tsv|ya?ml|py|m?js|html?)$/i;
function allowed(config,name) {
  return name && !name.startsWith('.') && !/[\\/]/.test(name) && !blockedName(name) &&
    !(config.layout?.ignoreDirs??[]).includes(name) &&
    !/(?:凭据|密钥|私钥|令牌|密码|passwd|password|token|cookie|auth\.json|^deliveries$|^config\.local\.json$)/iu.test(name);
}
function under(ctx,item,relative) {
  if(typeof relative!=='string' || !relative.split('/').every(n=>allowed(ctx.config,n)))
    throw new Error('Unknown task document.');
  return securePath([item.directory],path.join(item.directory,relative));
}
export function taskFiles(ctx,{scope,folder='',offset=0,limit=40}) {
  const item=task(ctx,scope);
  bindBoardTask(ctx.config,item);
  integer(offset,0,Number.MAX_SAFE_INTEGER);integer(limit,1,100);
  const dir=folder===''?item.directory:under(ctx,item,folder);
  if(!lstatSync(dir).isDirectory()) throw new Error('Unknown task folder.');
  const list=[];
  for(const entry of readdirSync(dir,{withFileTypes:true})) {
    if(!allowed(ctx.config,entry.name)) continue;
    const name=folder?folder+'/'+entry.name:entry.name;
    if(entry.isDirectory()) list.push({folder:name});
    else if(entry.isFile() && textSource.test(entry.name)) {
      try {
        const file=regular(item.directory,path.join(dir,entry.name));
        const bytes=lstatSync(file).size;
        if(bytes<=sourceLimit) list.push({document:name,bytes});
      } catch { /* Never follow a changed directory entry. */ }
    }
  }
  list.sort((a,b)=>(a.folder??a.document).localeCompare(b.folder??b.document));
  return {scope,folder,entries:list.slice(offset,offset+limit),total:list.length,
    next_offset:offset+limit<list.length?offset+limit:null,
    note:'Working files have no delivery status. Check delivery_read for a signed set.'};
}
function original(ctx,item,document,controller) {
  if (typeof document!=='string') throw new Error('Unknown task document.');
  let file=item.files[document];
  if (!Object.hasOwn(item.files,document)) {
    if (!controller || !textSource.test(document)) throw new Error('Unknown task document.');
    bindBoardTask(ctx.config,item);
    file=under(ctx,item,document);
  }
  return fileText(regular(item.directory,file),sourceLimit);
}
function bounded(t,max) {
  if (typeof t!=='string' || !t.trim() || t.length>max) throw new Error('Expected non-empty text within length limit.');
  return t.trim();
}
// Explicit pages with a digest allow full inspection past the normal preview window.
// Character offsets are UTF-16 indices; never split a surrogate pair at page end.
export function readSource(ctx,{scope,project_id,document,offset=0,limit=6000,find,sha256}={},{controller=false}={}) {
  integer(offset,0,Number.MAX_SAFE_INTEGER); integer(limit,1,Number.MAX_SAFE_INTEGER);
  limit=Math.min(limit,32000);
  let text;
  if (scope!==undefined) {
    if (project_id!==undefined) throw new Error('Choose one source.');
    text=original(ctx,task(ctx,scope),document,controller);
  } else {
    const p=discoverWorkspace(ctx.config).find(p=>p.projectId===project_id);
    if (!p?.readme || document!==undefined) throw new Error('No accessible overview for this project.');
    document=path.basename(p.readme);
    text=fileText(regular(p.dir,p.readme),sourceLimit);
  }
  const digest=hash(text);
  if (sha256!==undefined && sha256!==digest) throw new Error('Source changed. Restart from the current original.');
  if (offset>text.length || /[\udc00-\udfff]/u.test(text.charAt(offset))) throw new Error('Invalid source offset.');
  if (find!==undefined) {
    const at=text.indexOf(bounded(find,512),offset);
    if (at<0) return {scope,project_id,document,sha256:digest,found:false};
    offset=at;
  }
  let end=Math.min(offset+limit,text.length);
  if (/[\ud800-\udbff]/u.test(text.charAt(end-1))) {
    // A one-unit page beginning at a non-BMP character must still advance.
    end += end===offset+1 ? 1 : -1;
  }
  return {scope,project_id,document,sha256:digest,offset,next_offset:end<text.length?end:null,
    length:text.length,text:text.slice(offset,end)};
}

function fileMark(item,document) {
  const file=regular(item.directory,item.files[document]);
  const stat=lstatSync(file,{bigint:true});
  return [document,String(stat.size),String(stat.mtimeNs),String(stat.ctimeNs),String(stat.ino)];
}
function changes(item) {
  return hash(JSON.stringify(Object.keys(item.files).sort().map(n=>fileMark(item,n))));
}
function checkedStatement(ctx,item,current,states) {
  const last=latest(ctx,item.scope);
  if (!last) return null;
  const {stamp,...record}=last;
  let stale=true;
  try {
    if(last.depends_on?.length) checkDependencies(last.depends_on,states??taskExperiments(ctx,item));
    stale=(last.state==='done' && onHold(ctx,item)) || last.version!==(current.version??null) || last.delivery_status!==current.status || stamp!==changes(item)
      || last.evidence.some(e=>hash(original(ctx,item,e.document,true))!==e.sha256);
  } catch { /* Missing or renamed inputs need rechecking. */ }
  const notes=new Set([item.brief_file,item.board_file,item.process_file]);
  const task_notes_only=record.evidence.every(e=>notes.has(e.document));
  return {...record,stale,task_notes_only};
}
export function requireLead(ctx,scope,controller_id) {
  const item=task(ctx,scope);
  bindBoardTask(ctx.config,item);
  requireCurrentChat(ctx,scope);
  const lead=ctx.db.prepare('SELECT controller_id FROM controllers WHERE scope=?').get(scope);
  if (!lead || lead.controller_id!==controller_id) throw new Error('Current controller identity required.');
  return item;
}

function checkCitation(ctx,item) {
  return ({document,anchor,sha256})=>{
    const text=original(ctx,item,document,true);
    const quote=bounded(anchor,512);
    const digest=hash(text);
    if (sha256!==digest || !text.includes(quote)) throw new Error('Evidence changed or anchor not found. Reopen with source_read.');
    return {document,anchor:quote,sha256:digest};
  };
}
function taskExperiments(ctx,item) {
  // Resolve each distinct original at most once per projection.
  const digests=new Map();
  return experimentState(ctx.db,item.scope,c=>{
    if(!digests.has(c.document)) {
      try { digests.set(c.document,hash(original(ctx,item,c.document,true))); }
      catch { digests.set(c.document,null); }
    }
    if(digests.get(c.document)!==c.sha256) throw Error('Original changed');
  });
}
export function scopedExperiments(ctx,scope) {
  return taskExperiments(ctx,task(ctx,scope));
}
export function experimentAttention(ctx,item) {
  const {scope}=item;
  const states=taskExperiments(ctx,item);
  const summary=experimentCounts(ctx.db,scope,null,states).experiments;
  const feedback=feedbackSummary(ctx.db,scope,()=>feedbackState(ctx,item,readCurrent(ctx,{scope},item)));
  const decision=latest(ctx,scope);
  const needsReview=decision?.depends_on?.some(id=>states.get(id)?.status!=='retained');
  const recheck=(summary?.open??0) + (needsReview?1:0) + (feedback?feedback.open-feedback.deferred:0);
  const reason=needsReview?'dependency':summary?.items[0]?.status??'feedback';
  return recheck?{recheck,recheck_reason:reason}:{recheck:0};
}

function feedbackState(ctx,item,current) {
  const marks=new Map();
  function digest(name) {
    if (!marks.has(name)) {
      try { marks.set(name,hash(original(ctx,item,name,true))); }
      catch { marks.set(name,null); }
    }
    return marks.get(name);
  }
  const c=item.continuity ?? taskContinuity(item,controllerClaims(ctx,item).flatMap(x=>[x.id,x.name,x.engine]));
  const extra=new Set([...(c.other_records??[]).map(r=>r.document),...c.gaps.map(g=>g.source)]);
  const sourceMarks=[...extra].sort().map(name=>{
    try { return fileMark(item,name); } catch { return [name,null]; }
  });
  const context=hash(JSON.stringify([item.brief_file && digest(item.brief_file),c.goal,c.criteria,sourceMarks,
    c.decisions.filter(d=>d.kind==='owner_note' || d.kind==='decision')]));
  return {version:current.version??null,status:current.status,digest,context,check:checkCitation(ctx,item),
    verifyTrial({store,id,folder},cited) {
      const dir=under(ctx,item,folder);
      const paths=cited.filter(e=>e.document.startsWith(folder+'/')).map(e=>e.document.slice(folder.length+1));
      verifyTrialMaterial({store,id,source:dir,goal:regular(item.directory,item.files[item.brief_file]),paths});
    }};
}

export function feedbackRead(ctx,args) {
  const item=task(ctx,args.scope);
  bindBoardTask(ctx.config,item);
  return readThreads(ctx.db,args,feedbackState(ctx,item,readCurrent(ctx,args,item)));
}
export function recordFeedback(ctx,args,trial) {
  // The third argument is reserved for a host call, never passed by the MCP adapter.
  const result=appendFeedback(ctx.db,args,()=>{
    const item=requireLead(ctx,args.scope,args.controller_id);
    return feedbackState(ctx,item,readCurrent(ctx,args,item));
  },trial);
  return afterCommit(ctx,args.scope,result);
}

// The controller's judgement is separate from the program's evidence. Recording it
// never accepts a draft, resumes a paused task or grants a worker new permissions.
export function recordDecision(ctx,args) {
  const {scope,controller_id,state,expected_revision,evidence}=args;
  const item=requireLead(ctx,scope,controller_id);
  integer(expected_revision,0,Number.MAX_SAFE_INTEGER);
  if (!['working','waiting','blocked','review','done'].includes(state)) throw new Error('Invalid assessment state.');
  if (!Array.isArray(evidence)||!evidence.length||evidence.length>8) throw new Error('Cite 1–8 task originals.');
  const stamp=changes(item);
  const cited=evidence.map(checkCitation(ctx,item));
  const current=readCurrent(ctx,{scope},item);
  if (state==='done' && (current.status!=='current' || onHold(ctx,item))) throw new Error('A checked current delivery and a cleared hold are required for done. For a tested candidate awaiting acceptance, use review.');
  const revision=expected_revision+1;
  const record={revision,controller_id,state,created_at:new Date().toISOString(),
    goal:bounded(args.goal,800),acceptance:bounded(args.acceptance,1600),remaining:bounded(args.remaining,1600),
    next_action:bounded(args.next_action,1000),evidence:cited,version:current.version??null,delivery_status:current.status};
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    ctx.db.exec('CREATE TABLE IF NOT EXISTS task_decisions(scope TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope,revision))');
    const live=requireLead(ctx,scope,controller_id);
    if(args.depends_on!==undefined) record.depends_on=checkDependencies(args.depends_on,taskExperiments(ctx,live));
    const delivery=readCurrent(ctx,{scope},live);
    if (delivery.status!==current.status || delivery.version!==current.version || (state==='done' && onHold(ctx,live))) throw new Error('Delivery changed during assessment.');
    if ((latest(ctx,scope)?.revision??0)!==expected_revision || changes(live)!==stamp) throw new Error('Assessment or evidence changed. Recheck handoff.');
    ctx.db.prepare('INSERT INTO task_decisions(scope,revision,body) VALUES(?,?,?)').run(scope,revision,JSON.stringify({...record,stamp}));
    ctx.db.exec('COMMIT');
  } catch(e) { ctx.db.exec('ROLLBACK'); throw e; }
  return afterCommit(ctx,scope,{scope,...record});
}
export function decisionHistory(ctx,{scope,before_revision=Number.MAX_SAFE_INTEGER,limit=5}) {
  task(ctx,scope); integer(before_revision,1,Number.MAX_SAFE_INTEGER); integer(limit,1,20);
  const rows=exists(ctx.db)?ctx.db.prepare('SELECT body FROM task_decisions WHERE scope=? AND revision<? ORDER BY revision DESC LIMIT ?').all(scope,before_revision,limit):[];
  const history=rows.map(row=>{const {stamp,...r}=JSON.parse(row.body);return r;});
  return {scope,history,next_before_revision:history.length===limit?history.at(-1).revision:null};
}
// A review can be useful before publication, or while a previous version
// remains current. Never derive approval from a citation or a checkbox.
export function controllerVersions(ctx,args) {
  const versions=listVersions(ctx,args);
  if (versions.offset || !diskScope(args.scope) || latest(ctx,args.scope)?.state!=='review') return versions;
  const item=task(ctx,args.scope);
  const assessment=checkedStatement(ctx,item,versions);
  if (assessment?.state!=='review') return versions;
  const {stale,revision,evidence}=assessment;
  const seen=new Set();
  const sources=[];
  if (!stale) {
    for (const {document,sha256} of evidence) {
      if (seen.has(document)) continue;
      seen.add(document);
      sources.push({document,sha256});
    }
    // Surface supporting files buried below the plan, without listing siblings.
    sources.sort((a,b)=>Number(b.document.includes('/'))-Number(a.document.includes('/')));
  }
  return {...versions,review:{revision,stale,sources,grants_approval:false,
    note:stale ? 'Evidence changed. Recheck handoff before relying on this review.'
      : 'Review evidence only. Use source_read with scope, document and sha256. Reconcile unchecked plan items with the evidence.'}};
}

export function taskSnapshot(ctx,item,{compact=false}={}) {
  const {scope}=item;
  if (!diskScope(scope)) throw new Error('Expected a disk task.');
  const c=item.continuity??taskContinuity(item,controllerClaims(ctx,item).flatMap(x=>[x.id,x.name,x.engine]));
  const current=readCurrent(ctx,{scope},item);
  const states=taskExperiments(ctx,item);
  const statement=checkedStatement(ctx,item,current,states);
  const worker_inputs=compact?[]:ctx.db.prepare('SELECT worker_id,name,prompt_lessons FROM workers WHERE scope=? ORDER BY started_at DESC,rowid DESC LIMIT 30').all(scope)
    .map(({worker_id,name,prompt_lessons})=>({worker_id,name,lessons:prompt_lessons===null?null:JSON.parse(prompt_lessons)}));
  const active=ctx.db.prepare("SELECT count(*) AS n FROM workers WHERE scope=? AND status IN ('queued','running')").get(scope).n;
  const feedback=feedbackSummary(ctx.db,scope,()=>feedbackState(ctx,item,current));
  const paused=!!(c.hold || item.lifecycle?.waiting || ['blocked','archived'].includes(item.lifecycle?.state));
  return {...experimentCounts(ctx.db,scope,null,states),scope,current,statement,active,worker_inputs,feedback,paused,goal:c.goal??c.brief??null,assignment:c.dispatch??c.assignment??null,
    checkpoint:c.hold??c.checkpoint??null,pending:c.pending??[],decisions:c.decisions??[],criteria:c.criteria??null,
    gaps:c.gaps??[],partial:!!c.partial};
}

// The local panel may open only a document already cited by the active
// assessment. It cannot enumerate or request other nested files.
export function openDecisionEvidence(ctx,{scope,document,sha256,offset}) {
  const latestAssessment=latest(ctx,scope);
  if(!latestAssessment?.evidence.some(e=>e.document===document && e.sha256===sha256)) throw new Error('Unknown citation.');
  return {...readSource(ctx,{scope,document,sha256,offset,limit:16000},{controller:true}),version:'source'};
}

export function recordExperiment(ctx,args) {
  const result=appendExperiment(ctx.db,args,()=>checkCitation(ctx,requireLead(ctx,args.scope,args.controller_id)));
  return afterCommit(ctx,args.scope,result);
}
export function readExperiment(ctx,args) {
  return experimentLog(ctx.db,args,checkCitation(ctx,requireLead(ctx,args.scope,args.controller_id)));
}
