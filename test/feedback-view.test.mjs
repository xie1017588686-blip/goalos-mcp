import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { readSource, recordDecision, recordFeedback } from '../src/navigation.mjs';
import { createUiServer } from '../src/ui.mjs';
import { panelSnapshot } from '../src/ui/collaboration-data.mjs';
import { appendNavigation } from '../src/ui/navigation-view.js';
import { findWorkspaceItem } from '../src/workspace.mjs';
import { createFixture } from './fixtures.mjs';

function entry(verdict, observation, reason = '', stale = false) {
  return { id:randomUUID(), revision:verdict === 'open' ? 1 : 2, verdict, observation, reason, stale };
}
function task(feedback) {
  const scope = 'sample/quotes';
  return {
    scope, files:{ 'brief.md':true },
    snapshot:{ scope, feedback, current:{status:'none'}, statement:{
      state:'working', goal:'Compare quotes', acceptance:'Use USD', remaining:'Missing receipt', next_action:'Call vendor',
    } },
    activity:{members:[],outputs:[]},
    collaboration:{actors:[], events:[], panel:{transfers:[]}, overview:{active:[],issues:[]}},
  };
}

test('only the same-task overview gets the bounded feedback preview, without paths or extra fields', () => {
  const latest = entry('adopted','Check /private/A.md and "../private/B.md". Keep A/B and 1/2.',
    'Review "C:\\Program Files\\private\\C.txt", ~/private/D and logs/private.csv');
  const item = task({total:8,open:6,stale:2,items:[
    {...latest,worker_id:'hidden',evidence:[{source:'private.md'}]},
    {...entry('open','<b>literal</b>'),id:'/private/id',revision:'private',verdict:'constructor'},
    entry('deferred','Later'),entry('dismissed','Out of preview'),
  ]});
  const result = panelSnapshot(item,'overview');
  const {items, ...counts} = result.snapshot.feedback;
  assert.deepEqual(counts,{total:8,open:6,deferred:0,stale:2});
  assert.equal(items.length,3);
  assert.equal(items[0].id,latest.id);
  assert.equal(items[0].revision,2);
  assert.match(items[0].observation,/Keep A\/B and 1\/2/);
  assert.equal(items[1].observation,'<b>literal</b>');
  assert.equal(items[1].verdict,'open');
  assert.doesNotMatch(JSON.stringify(result),/private|hidden|Out of preview|constructor/);
  assert.equal(item.snapshot.feedback.items[0].observation,latest.observation);
  for (const view of ['graph','detail',null]) assert.equal(panelSnapshot(item,view).snapshot,undefined);
  item.snapshot.scope='sample/other';
  assert.equal(panelSnapshot(item,'overview').snapshot,null);
});

class Element {
  constructor(tag) { this.tag=tag; this.children=[]; }
  append(...children) { this.children.push(...children); }
  nodes(visible=false) {
    const children=visible && this.tag==='details' && !this.open ? this.children.slice(0,1) : this.children;
    return [this,...children.flatMap(n=>n.nodes(visible))];
  }
  text(visible=false) { return this.nodes(visible).map(n=>n.textContent).filter(Boolean).join(' '); }
}

test('the bilingual overview keeps trial observations, controller verdicts and formal delivery distinct', t => {
  globalThis.document={createElement:tag=>new Element(tag)};
  t.after(()=>{delete globalThis.document;});
  const draw=(feedback,en=false)=>{
    const root = new Element('section');
    const fold=(_key,className,open)=>Object.assign(new Element('details'),{className,open});
    appendNavigation(root,panelSnapshot(task(feedback),'overview'),{t:(zh,english)=>en?english:zh,fold});
    return root;
  };
  const pending={total:7,open:5,stale:1,items:[
    entry('resolved','Prior problem','Old check',true),
    entry('adopted','<button>Reopen</button>','Receipt confirmed'),
    entry('deferred','Later'),
  ]};
  const zh=draw(pending);
  assert.match(zh.text(true),/正式交付 尚未登记正式版本.*目标 Compare quotes.*验收依据 Use USD.*待解事项 Missing receipt/);
  assert.match(zh.text(true),/试用反馈 待处理 5 条 · 共 7 条.*其中 1 条需重核.*依据已变.*Prior problem.*已采纳 · 未复验.*暂缓处理/);
  assert.doesNotMatch(zh.text(true),/已复验|Old check/);
  assert.match(zh.text(),/主控原判 已复验通过 · Old check.*试用意见 <button>Reopen<\/button> 主控判定 已采纳 · 未复验 · Receipt confirmed/);
  assert.ok(!zh.nodes().some(n=>n.onclick || n.tag==='button' || n.tag==='a'));
  const reviewed={total:3,open:1,stale:0,items:[
    entry('open','New question'),entry('resolved','Fixed'),entry('dismissed','Unrelated'),
  ]};
  assert.match(draw(reviewed).text(true),/主控记录 · 已复验通过 Fixed/);
  const en=draw(reviewed,true);
  assert.match(en.text(true),/Current delivery No version registered.*Trial feedback 1 open · 3 total.*does not grant access or approve a delivery.*Awaiting controller review New question.*Controller reports retest passed Fixed.*Dismissed Unrelated/);
  assert.match(draw({total:0,open:0,stale:0,items:[]},true).text(true),/Trial feedback None recorded/);
  assert.match(draw(null).text(true),/试用反馈 尚无记录/);
  assert.doesNotMatch(draw(undefined,true).text(),/Trial feedback/);
});

async function overview(url,scope) {
  const query=new URLSearchParams({scope,view:'overview'});
  const res=await fetch(url+'/api/workspace/events?'+query,{signal:AbortSignal.timeout(6000)});
  const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();
  let event='';
  try {
    while (!event.includes('\n\n')) {
      const {done,value}=await reader.read();
      assert.ok(!done);
      event+=value;
    }
    return JSON.parse(event.split('\ndata: ')[1]).item.snapshot;
  } finally { await reader.cancel(); }
}

test('handoff and read-only overview prioritize open feedback without granting access to its sources', async t => {
  const fixture=createFixture(t);
  const dir=path.join(fixture.projectRoot,'docs/tasks/Quotes');
  mkdirSync(path.join(dir,'drafts'),{recursive:true});
  writeFileSync(path.join(dir,'brief.md'),'Compare quotes');
  writeFileSync(path.join(dir,'board.md'),'');
  const draft='drafts/check.txt', sibling='drafts/unrelated.txt';
  writeFileSync(path.join(dir,draft),'Check USD');
  writeFileSync(path.join(dir,sibling),'Private');
  const ctx=fixture.openContext();
  Object.assign(ctx.config,{workspaceView:true,boardRoutes:[{taskDirectory:dir}],autoLearn:{enabled:false}});
  const {scope}=findWorkspaceItem(ctx.config,'Quotes');
  claimController(ctx,{scope,controller_id:'lead',engine:'test'});
  const read=document=>readSource(ctx,{scope,document},{controller:true});
  const {sha256}=read(draft);
  recordDecision(ctx,{scope,controller_id:'lead',state:'review',expected_revision:0,goal:'Check quotes',
    acceptance:'Use USD',remaining:'Check receipt',next_action:'Read the draft',
    evidence:[{document:draft,anchor:'USD',sha256}]});
  const siblingHash=read(sibling).sha256;
  const add=(observation,verdict,reason)=>recordFeedback(ctx,{scope,controller_id:'lead',
    expected_revision:0,observation,verdict,reason,evidence:[{document:sibling,anchor:'Private',sha256:siblingHash}]});
  add('Need totals','adopted','Missing');
  add('Missing header');
  add('Unrelated','dismissed','Outside scope');
  add('Old format','resolved','Retested');
  const {server,url}=await createUiServer(ctx,{port:0,readOnly:true});
  t.after(()=>{server.closeAllConnections();server.close();});
  const nav=await overview(url,scope);
  assert.deepEqual(nav.feedback,readHandoff(ctx,{scope,view:'focus'}).feedback);
  assert.deepEqual(nav.feedback,readHandoff(ctx,{scope,view:'full'}).snapshot.feedback);
  assert.equal(nav.feedback.total,4);
  assert.equal(nav.feedback.open,2);
  assert.deepEqual(nav.feedback.items.map(item=>item.verdict),['open','adopted','resolved']);
  assert.equal(nav.current.status,'none');
  assert.doesNotMatch(JSON.stringify(nav),/unrelated\.txt|Private/);
  const open=(path,digest)=>fetch(url+'/api/workspace/citation?'+new URLSearchParams({scope,path,sha256:digest,offset:0}));
  const preview=await (await open(draft,sha256)).json();
  assert.equal(preview.version,'source');
  assert.equal(preview.text,'Check USD');
  assert.equal((await open(sibling,siblingHash)).ok,false);
  writeFileSync(path.join(dir,sibling),'Changed');
  const changed=await overview(url,scope);
  assert.equal(changed.feedback.stale,4);
  assert.equal(changed.feedback.open,4);
  assert.ok(changed.feedback.items.every(item=>item.stale));
  writeFileSync(path.join(dir,draft),'Check EUR');
  assert.equal((await open(draft,sha256)).ok,false);
});
