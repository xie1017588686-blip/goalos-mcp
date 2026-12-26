import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { recordLearning } from '../src/learning.mjs';
import { collectLearningOverview } from '../src/ui/learning-api.mjs';
import { filteredLessons } from '../src/ui/learning-view.js';
import { findWorkspaceItem } from '../src/workspace.mjs';
import { overviewView } from '../src/ui/overview.js';
import { bindWorkerReturn } from '../src/worker-returns.mjs';
import { postMessage, postWorkerMessage, recordProgress } from '../src/board.mjs';
import { claimController } from '../src/handoff.mjs';
import { publishCurrent } from '../src/deliverables.mjs';
import { recordWorkerSkills } from '../src/skills.mjs';
import { buildInfo, readSource, recordDecision } from '../src/navigation.mjs';
import { createUiServer } from '../src/ui.mjs';
import { createFixture, lesson } from './fixtures.mjs';

test('lessons resolve only proven task originals and project/task filters match identity', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  function task(project, name) {
    const dir = path.join(fixture.root, project, 'docs', 'tasks', name);
    mkdirSync(dir, { recursive:true });
    writeFileSync(path.join(dir, 'process.md'), name);
    return findWorkspaceItem(ctx.config, name);
  }
  const a = task('sample','first'), b = task('sample','second'), c = task('elsewhere','third');
  function add(task, pattern, scope_level, evidence_path = 'process.md') {
    recordLearning(ctx, { ...lesson, pattern, scope:task.scope, scope_level, evidence_path, verified_status:'verified' });
  }
  add(a,'A local','task');
  add(b,'B local','task');
  add(c,'C local','task');
  add(a,'wrong file','task',b.files['process.md']);
  add(a,'project relative','project');
  add(a,'project absolute','project',a.files['process.md']);
  add(c,'unrelated','project');
  add(b,'shared','common');
  const pending = ctx.db.prepare(`INSERT INTO learning_candidates (candidate_id, run_id, scope, project,
    pattern, when_it_happens, bad_example, good_example, check_how, scope_limit, evidence_path, created_at)
    VALUES (?, 'run', ?, ?, 'example', '', '', '', '', '', 'process.md', '2026-06-01')`);
  for (const item of [a,b]) pending.run(item.task, item.scope, item.project_id);
  const view = collectLearningOverview(ctx, { scope:a.scope });
  const names = key => filteredLessons(view,key).map(i=>i.pattern).sort();
  assert.deepEqual(names('task'),['A local','wrong file']);
  assert.deepEqual(names('project'),['project absolute','project relative']);
  assert.deepEqual(names('relevant'),['A local','project absolute','project relative','shared','wrong file']);
  assert.deepEqual(view.verified.filter(i=>i.evidence_file).map(i=>i.pattern).sort(),['A local','project absolute','project relative']);
  assert.deepEqual(view.pending.map(i=>i.evidence_file),['process.md',null]);
  assert.ok(!JSON.stringify([view.verified,view.pending]).includes(fixture.root));
  const other = collectLearningOverview(ctx, { scope:b.scope });
  assert.deepEqual(other.verified.filter(i=>i.evidence_file).map(i=>i.pattern).sort(),['B local','shared']);
});

async function panelFixture(t) {
  const fixture = createFixture(t, {lang:'zh'});
  const dir = path.join(fixture.projectRoot, 'docs', 'tasks', '对账');
  mkdirSync(dir,{recursive:true});
  const board = path.join(dir,'board.md');
  writeFileSync(board,'# 留言板\n');
  writeFileSync(path.join(dir,'brief.md'),'# 核对报价\n## 执行步骤\n1. [x] 交付《A.md》\n2. [ ] 核对夜班单据 B\n');
  const config = JSON.parse(readFileSync(fixture.configPath));
  Object.assign(config,{workspaceView:true,boardRoutes:[{taskDirectory:dir}],autoLearn:{enabled:false}});
  writeFileSync(fixture.configPath, JSON.stringify(config));
  const ctx = fixture.openContext();
  const { scope } = findWorkspaceItem(ctx.config, '对账');
  claimController(ctx, {scope, engine:'test', controller_id:'lead'});
  const learned = recordLearning(ctx, { ...lesson, pattern:'核实币种', scope, scope_level:'task',
    evidence_path:'brief.md', verified_status:'verified' }).item;
  const ref = {id:learned.id,updated_at:learned.updated_at};
  const startedAt = new Date().toISOString();
  const workerId = 'wrk_test';
  ctx.db.prepare(`INSERT INTO workers(worker_id,scope,name,engine,cwd,status,log_path,started_at,ended_at,prompt_lessons)
    VALUES (?,?,'核算','test',?,'completed','',?,?,?)`).run(workerId,scope,dir,startedAt,startedAt,JSON.stringify([ref]));
  recordWorkerSkills(ctx.db,{workerId,role:'research',source:'route',startedAt,skills:[
    {id:'hidden',tier:'external',label:'private skill',path:'/home/secret/rule.md',text:'SECRET',mode:'required',included_bytes:70,truncated:true},
    {id:'catalog',tier:'project',label:'核对金额',mode:'catalog',included_bytes:0},
  ]});
  ctx.db.prepare("INSERT INTO worker_skill_reads VALUES(?, 'catalog', NULL, ?, ?)").run(workerId,'a'.repeat(64),startedAt);
  const proof = bindWorkerReturn(ctx,{scope,workerId,sourceBoard:board,notifyOrigin:false});
  writeFileSync(path.join(dir,'A.md'),'<b>6 月 20 日</b>\n'+'账'.repeat(16010)+'页尾');
  const { submission_id } = postWorkerMessage(ctx,proof,{ scope,kind:'submission',text:'A 已核对',artifact_path:'A.md' });
  postMessage(ctx,{scope,kind:'review',submission_id,review_outcome:'accepted',text:'已验 A'});
  const {version,files} = publishCurrent(ctx,{scope,submission_ids:[submission_id],expected_version:null});
  const anchor = '当前目标：核对两笔报价';
  postMessage(ctx,{scope,kind:'note',text:anchor});
  postMessage(ctx,{scope,kind:'note',text:'验收变更：\n两表必须同一币种'});
  recordProgress(ctx,{scope,sender:'lead',phase:'waiting',text:'等夜班交接单，暂不派工。'});
  const {sha256} = readSource(ctx,{scope,document:'board.md'});
  recordDecision(ctx,{scope,controller_id:'lead',state:'waiting',expected_revision:0,goal:'查两笔报价',
    acceptance:'币种一致',remaining:'还缺 B',next_action:'收到交接单后再核算',evidence:[{document:'board.md',anchor,sha256}]});
  const {server,url} = await createUiServer(ctx,{port:0,readOnly:true});
  t.after(()=>{server.closeAllConnections();server.close();});
  return {url,scope,version,files,dir,board,fixture,ctx};
}

async function overview(url, scope) {
  const res = await fetch(url+'/api/workspace/events?'+new URLSearchParams({scope,view:'overview'}),
    {signal:AbortSignal.timeout(6000)});
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let event = '';
  try {
    while (!event.includes('\n\n')) {
      const {value,done} = await reader.read();
      assert.ok(!done);
      event += decoder.decode(value, {stream:true});
    }
  } finally { await reader.cancel(); }
  return JSON.parse(event.split('\ndata: ')[1]);
}

test('overview shows signed assessments, worker evidence and checked delivery text without leaking skill sources', async t => {
  const { url,scope,version,files,dir,fixture } = await panelFixture(t);
  const initial = await overview(url,scope);
  assert.deepEqual(initial.build,buildInfo());
  assert.ok(!JSON.stringify(initial).includes(fixture.root));
  assert.doesNotMatch(JSON.stringify(initial), /private skill|SECRET|home\/secret/);
  const nav = initial.item.snapshot;
  assert.ok(nav.current.files[0].previewable);
  assert.match(nav.goal.text,/核对两笔报价/);
  assert.match(nav.criteria.text,/同一币种/);
  assert.match(nav.pending[0].text,/夜班单据/);
  assert.equal(nav.checkpoint.phase,'waiting');
  assert.equal(nav.statement.stale,false);
  assert.equal(nav.statement.evidence[0].source,'board.md');
  const [run] = nav.worker_inputs;
  assert.equal(run.role,'research');
  assert.equal(run.skills[0].label,'');
  assert.equal(run.skills[1].mode,'catalog');
  assert.equal(run.reads[0].skill_id,run.skills[1].id);
  assert.equal(run.lessons[0].title,'核实币种');
  const read = (path,offset=0) => fetch(url+'/api/workspace/published?'+new URLSearchParams({scope,version,path,offset}));
  const first = await (await read(files[0].path)).json();
  assert.ok(first.text.startsWith('<b>6 月 20 日</b>'));
  assert.equal(first.next_offset,16000);
  assert.match((await (await read(files[0].path,first.next_offset)).json()).text,/页尾$/);
  assert.equal((await read('../other/A.md')).ok,false);
  appendFileSync(path.join(dir,'A.md'),'unexpected edit');
  const changed = (await overview(url,scope)).item.snapshot;
  assert.equal(changed.statement.stale,true);
  assert.equal(changed.current.status,'needs_review');
  assert.deepEqual(changed.current.files,[]);
  assert.equal((await read(files[0].path)).ok,false);
});

// Exercise the same event handlers used by the browser, without a DOM dependency.
class Element {
  constructor(tag) {
    Object.assign(this,{ tag, children:[], parentElement:{}, style:{ setProperty(){} }, dataset:{} });
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key,value) { this[key] = value; }
  nodes() { return [this,...this.children.flatMap(node=>node.nodes())]; }
}

test('the overview opens task evidence and the checked version, labels skill opens and folds superseded advice', async t => {
  const {url,scope,version,dir} = await panelFixture(t);
  const {item} = await overview(url,scope);
  const root = new Element('root');
  globalThis.document = { createElement:tag=>new Element(tag), getElementById:()=>root };
  t.after(()=>{delete globalThis.document;});
  const opened = [];
  const draw = overviewView({
    t:(zh,en)=>en, label:key=>key, showDocument:(...args)=>opened.push(args),
    preview:(task,rev,file)=>opened.push([task,rev,file.source]),
  });
  draw(item,new Map());
  const visible = root.nodes().map(n=>n.textContent).join(' ');
  assert.match(visible,/Current delivery.*Acceptance change.*同一币种.*Waiting.*暂不派工.*Unchecked on plan.*夜班单据/s);
  assert.match(visible,/Research.*Route setting.*Input delivery unconfirmed.*Assembled 70 B.*Truncated.*Catalog only.*Skill opened.*核实币种/);
  assert.doesNotMatch(visible,/private skill|SECRET/);
  const statement = root.nodes().find(n=>n.className==='sw-reference sw-statement');
  assert.equal(statement.open,true);
  statement.nodes().find(n=>n.tag==='button').onclick();
  root.nodes().find(n=>n.tag==='button' && n.textContent==='A.md').onclick();
  assert.deepEqual(opened,[['board.md','当前目标：核对两笔报价'],[scope,version,'A.md']]);
  appendFileSync(path.join(dir,'A.md'),'unexpected edit');
  draw((await overview(url,scope)).item,new Map());
  assert.equal(root.nodes().find(n=>n.className?.includes('sw-stale')).open,false);
  assert.ok(root.nodes().some(n=>n.textContent==='Recheck required · Submitted original changed'));
});

test('the review shortcut opens only the cited material and keeps the plan and official state intact', async t=>{
  const {appendNavigation}=await import('../src/ui/navigation-view.js');
  globalThis.document={createElement:tag=>new Element(tag)};
  t.after(()=>{delete globalThis.document;});
  const opened=[];
  const e={source:'inspect/notes.md',sha256:'a'.repeat(64)};
  const item={scope:'task',snapshot:{current:{status:'none'},statement:{state:'review',evidence:[e,e]},
    pending:[{text:'Inspect again'}],gaps:[]}};
  const draw=()=>{
    const root=new Element('main');
    appendNavigation(root,item,{t:(_zh,en)=>en,fold:()=>new Element('details'),preview:(...args)=>opened.push(args)});
    return root.nodes();
  };
  const controls=draw();
  assert.match(controls.map(n=>n.textContent).join(' '),/No version registered.*Review materials.*no approval granted.*Unchecked on plan.*Inspect again/s);
  const matches=controls.filter(n=>n.textContent===e.source);
  assert.equal(matches.length,1);
  matches[0].onclick();
  assert.deepEqual(opened,[['task','source',e]]);
  item.snapshot.statement.stale=true;
  assert.ok(!draw().some(n=>n.textContent==='Review materials'));
});

test('workspace shell loads its icons and illustrations under the existing same-origin policy', async t => {
  const {url} = await panelFixture(t);
  const root = await fetch(url+'/');
  assert.match(root.headers.get('content-security-policy'),/img-src 'self';/);
  assert.match(await root.text(),/href="\/studio.css"/);
  const sheet = await fetch(url+'/studio.css');
  assert.match(sheet.headers.get('content-type'),/^text\/css/);
  const css = await sheet.text();
  const assets = new Set(Array.from(css.matchAll(/url\(['"]?([^'")]+)/g),m=>m[1]));
  assert.deepEqual(assets,new Set(['/agents.svg','/goal-art.svg','/symbols.svg']));
  for (const path of assets) {
    const response = await fetch(url+path);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^image\/svg\+xml/);
    assert.match(await response.text(),/^<svg/);
  }
});
