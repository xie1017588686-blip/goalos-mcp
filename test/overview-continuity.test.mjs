import assert from 'node:assert/strict';
import { test } from 'node:test';
import { panelSnapshot } from '../src/ui/collaboration-data.mjs';
import { overviewView } from '../src/ui/overview.js';

function task() {
  const note = text => ({ source:'board.md', text, anchor:text });
  return {
    scope:'sample/brief', task:'Draft', files:{ 'brief.md':true, 'board.md':true, 'process.md':true },
    activity:{ members:[], outputs:[] },
    collaboration:{ actors:[], events:[], panel:{ transfers:[] }, overview:{
      goal:{ title:'Compare dates', source:'process.md' }, active:[], issues:[], uncertain:[],
    } },
    continuity:{
      brief:{ source:'brief.md', text:'Full instructions' },
      assignment:note('@editor Cite the field log.'),
      decisions:[note('当前目标：**Compare dates**。'),note('Keep the digest separate.'),note('Use two dates.')],
      reviews:[note('Check the year.'),note('Check the month.')], partial:true,
    },
    skills_loaded:[{ tier:'external', path:'/private/rules.md' }],
    controller_rules:[
      { tier:'external', label:'Secret', text:'External instructions' },
      { tier:'project', label:'editor.md', text:'Keep <strong>literal</strong> markup.', path:'/private/editor.md' },
    ],
  };
}

test('only the overview receives task excerpts and project rule summaries, without skill paths', () => {
  const item = task();
  item.continuity.reviews.push({ source:'../outside.md', text:'Hidden' });
  item.continuity.assignment.anchor = 'See C:\\private\\notes.md';
  item.controller_rules.push({ tier:'project', label:'/private/config.md', text:'Consult /private/file.md ' + '文'.repeat(700) });
  const view = panelSnapshot(item,'overview');
  assert.equal(view.continuity.reviews.length,2);
  assert.equal(view.continuity.assignment.anchor,undefined);
  assert.equal(view.controller_rules.length,2);
  assert.equal(view.controller_rules[1].truncated,true);
  for (const mode of ['overview','graph','detail',null]) {
    const result = panelSnapshot(item,mode);
    assert.doesNotMatch(JSON.stringify(result),/private|External instructions|outside/);
    if (mode !== 'overview') {
      assert.equal(result.continuity,undefined);
      assert.equal(result.controller_rules,undefined);
    }
  }
  assert.equal(item.controller_rules[0].text,'External instructions');
});

class Element {
  constructor(tag) {
    Object.assign(this,{ tag, children:[], parentElement:{}, style:{ setProperty(){} }, dataset:{} });
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name,value) { this[name] = value; }
  nodes() { return [this,...this.children.flatMap(child=>child.nodes())]; }
}

test('the goal links to both originals and shows recent evidence without duplicating the goal or reopening work', t => {
  const pane = new Element('root');
  globalThis.document = { createElement:tag=>new Element(tag), getElementById:()=>pane };
  t.after(()=>{ delete globalThis.document; });
  const opened = [];
  const draw = overviewView({ t:(_,en)=>en, label:key=>key, showDocument:(...args)=>opened.push(args) });
  const item = panelSnapshot(task(),'overview');
  draw(item,new Map());
  const goal = pane.nodes().find(n=>n.className==='sw-box sw-goal');
  const visible = goal.children.filter(n=>n.tag!=='details').flatMap(n=>n.nodes());
  const text = visible.map(n=>n.textContent).join(' ');
  assert.equal(text.match(/Compare dates/g).length,1);
  assert.match(text,/Partial history.*@editor Cite the field log.*Keep the digest separate.*May be resolved.*Check the year/);
  assert.doesNotMatch(text,/Full instructions|Use two dates|Check the month|literal/);
  for (const file of ['process.md','brief.md']) visible.find(n=>n.textContent===file).onclick();
  visible.filter(n=>n.className==='sw-note').forEach(n=>n.onclick());
  assert.deepEqual(opened,[
    ['process.md',undefined],['brief.md',undefined],['board.md','@editor Cite the field log.'],
    ['board.md','Keep the digest separate.'],['board.md','Check the year.'],
  ]);
  const [history,rules] = goal.children.filter(n=>n.tag==='details');
  assert.equal(history.open,false);
  assert.ok(history.nodes().some(n=>n.textContent==='Check the month.'));
  assert.equal(rules.open,false);
  assert.ok(rules.nodes().some(n=>n.textContent==='Keep <strong>literal</strong> markup.'));
  rules.open = rules.isConnected = true;
  rules.ontoggle();
  draw(item,new Map());
  assert.ok(pane.nodes().some(n=>n.open && n.className==='sw-reference'));
  draw({ ...item, scope:'different/task' },new Map());
  assert.ok(!pane.nodes().some(n=>n.open && n.className==='sw-reference'));
});

test('workbench keeps five recent links, filters by member and preserves whole-task counts', t => {
  const pane = new Element('root'), opened = [];
  globalThis.document = {createElement:tag=>new Element(tag),getElementById:()=>pane};
  t.after(()=>{ delete globalThis.document; });
  const raw = task();
  const {collaboration:c} = raw;
  c.events = Array.from({length:9}, (_,i)=>({
    id:'e'+i, author:i%2 ? 'artist':'editor', source:'board.md', anchor:'line '+i,
    text:'note '+i, kind:'note',
  }));
  c.actors = [{role:'controller',id:'editor',name:'Editor',recent:'e8'},
    {role:'worker',id:'artist',name:'Artist',recent:'e7',runtime:'accepted'}];
  c.panel.lastReport = 'e0';
  raw.activity.outputs = [{file:'art.md',seat:'artist',state:'accepted',integrity:'untracked'}];
  c.overview.completion = {completed:8,total:9};
  c.overview.checklistSteps = c.events.map((e,i)=>({
    title:'step '+i, seat:e.author, state:i===8 ? 'returned':'accepted',
    integrity:i===7 ? 'untracked':'verified', complete:i<8, evidence:e,
  }));
  const item = panelSnapshot(raw,'overview');
  assert.deepEqual(item.collaboration.events.map(e=>e.id),['e0','e4','e5','e6','e7','e8']);
  const draw = overviewView({t:(_,en)=>en,label:key=>key,showDocument:(...args)=>opened.push(args)});
  const all = cls=>pane.nodes().filter(n=>n.className===cls);
  draw(item,new Map());
  assert.equal(all('update-row').length,5);
  all('update-row')[0].onclick();
  assert.deepEqual(opened.pop(),['board.md','line 8']);
  const folded = all('sw-pending').find(n=>n.children[0].textContent==='Completed · 8');
  assert.equal(folded.open,false);
  assert.equal(folded.nodes().filter(n=>n.className==='sw-row').length,8);
  assert.equal(all('seat-state')[1].textContent,'On record');
  all('team-row')[1].onclick();
  assert.equal(all('team-row')[1]['aria-pressed'],'true');
  assert.equal(all('sw-row').filter(n=>n.dataset.phase).length,4);
  assert.equal(all('step-meter')[0].value,8);
  assert.equal(all('step-meter')[0].max,9);
  assert.equal(all('update-row').length,2);
  all('update-row')[0].onclick();
  assert.deepEqual(opened.pop(),['board.md','line 7']);
  const untracked = all('sw-row').find(n=>n.nodes().some(ch=>ch.textContent==='step 7'));
  assert.equal(untracked.dataset.verified,undefined);
  assert.ok(untracked.nodes().some(n=>n.textContent==='Accepted on record · current file unchecked'));
  all('clear-seat')[0].onclick();
  assert.equal(all('update-row').length,5);
  all('team-row')[0].onclick();
  draw({...item,scope:'different/task'},new Map());
  assert.equal(all('clear-seat').length,0);
});
