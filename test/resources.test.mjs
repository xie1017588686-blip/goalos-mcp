import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { resourceRead, resourceUpdate } from '../src/resources.mjs';
import { dispatchWorker } from '../src/runner.mjs';
import { createUiServer } from '../src/ui.mjs';
import { createFixture } from './fixtures.mjs';

function fixture(t, code = '') {
  const f = createFixture(t,{engines:{
    demo:{command:process.execPath,argsPrefix:['-e',code]},
    hidden:{command:'private-command',argsPrefix:['private-argument']},
  }});
  const config = JSON.parse(readFileSync(f.configPath,'utf8'));
  config.workspaceView = true;
  config.autoLearn = {enabled:false};
  config.boardRoutes = ['market','followup'].map(name => {
    const taskDirectory = path.join(f.projectRoot,'docs/tasks',name);
    mkdirSync(taskDirectory,{recursive:true});
    writeFileSync(path.join(taskDirectory,'board.md'),'# Board\n');
    return {taskDirectory};
  });
  writeFileSync(f.configPath,JSON.stringify(config));
  const ctx = f.openContext();
  const scope = readHandoff(ctx,{keyword:'market'}).scope;
  const sibling = readHandoff(ctx,{keyword:'followup'}).scope;
  const lead = {scope,controller_id:'lead'};
  claimController(ctx,{...lead,engine:'demo'});
  return {ctx,scope,lead,sibling,f,dir:config.boardRoutes[0].taskDirectory};
}

const source = {action:'register',category:'search',name:'Market sample',operation:'Read public listings',
  method:'Open a listing directly',cost:'Unknown',access:'Public pages only'};

test('no configuration leakage or automatic expansion, scoped reuse and retirement', t => {
  const {ctx,lead,scope,sibling} = fixture(t);
  const automatic = resourceRead(ctx,{scope});
  assert.ok(automatic.items.some(item=>item.category==='compute'));
  assert.ok(automatic.items.every(item=>item.reports.length===0));
  assert.doesNotMatch(JSON.stringify(automatic),/private-argument|private-command|Market sample/);
  assert.throws(()=>resourceUpdate(ctx,{...lead,...source,method:'token=abc'}),/credentials/);
  assert.throws(()=>resourceUpdate(ctx,{...lead,...source,visibility:'global'}),/visibility/);
  const local = resourceUpdate(ctx,{...lead,...source});
  const {id} = resourceUpdate(ctx,{...lead,...source,visibility:'project'});
  assert.throws(()=>resourceRead(ctx,{scope:sibling,id:local.id}),/Unknown/);
  const list = resourceRead(ctx,{scope:sibling,query:'market listings'});
  assert.equal(list.total,1);
  assert.equal(list.items[0].method,undefined);
  assert.equal(resourceRead(ctx,{scope:sibling,id}).item.method,source.method);
  assert.doesNotMatch(JSON.stringify(readHandoff(ctx,{keyword:scope,view:'focus'})),/Market sample/);
  claimController(ctx,{scope:sibling,controller_id:'next',engine:'demo'});
  assert.throws(()=>resourceUpdate(ctx,{scope:sibling,controller_id:'next',action:'retire',id}),/originating/);
  resourceUpdate(ctx,{...lead,action:'retire',id});
  assert.throws(()=>resourceRead(ctx,{scope:sibling,id}),/retired/);
  assert.equal(resourceRead(ctx,{scope,query:'market'}).total,1);
});

test('reports survive failure, restart and controller change without crossing environments or tasks', t => {
  const {ctx,lead,scope,sibling,f} = fixture(t);
  const old = process.env.GOALOS_RESOURCE_ENV;
  t.after(()=>{ if (old === undefined) delete process.env.GOALOS_RESOURCE_ENV; else process.env.GOALOS_RESOURCE_ENV=old; });
  process.env.GOALOS_RESOURCE_ENV='local';
  const {id} = resourceUpdate(ctx,{...lead,...source,visibility:'project'});
  const report = {...lead,id,action:'report',outcome:'worked',evidence:'Opened listing 7'};
  const success = resourceUpdate(ctx,report);
  resourceUpdate(ctx,{...report,outcome:'failed',evidence:'Timeout'});
  process.env.GOALOS_RESOURCE_ENV='cloud';
  resourceUpdate(ctx,{...report,outcome:'partial',evidence:'Titles only'});
  assert.equal(resourceRead(ctx,{scope:sibling,id}).item.recent.length,0);
  f.closeContext();
  const next = f.openContext();
  claimController(next,{scope,controller_id:'other',engine:'demo'});
  assert.throws(()=>resourceUpdate(next,report),/controller/);
  const {item} = resourceRead(next,{scope,id});
  assert.equal(item.recent.length,3);
  assert.equal(item.reports.length,2);
  const local = item.reports.find(r=>r.environment==='local');
  assert.equal(local.last_worked,success.observed_at);
  assert.equal(local.outcome,'failed');
  assert.equal(item.reports.find(r=>r.environment==='cloud').last_worked,null);
});

test('signed research MCP can discover and report but cannot retire resources or impersonate the lead', async t => {
  const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs',import.meta.url));
  const code = `
    const {execFileSync} = require('node:child_process');
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0,'utf8');
    const call = (name,args={}) => {
      const req={jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{scope:process.env.GOALOS_SCOPE,...args}}};
      const result=JSON.parse(execFileSync(process.execPath,['--experimental-sqlite',${JSON.stringify(cli)},'--controller'],
        {input:JSON.stringify(req)+'\\n',encoding:'utf8'})).result;
      return result.isError ? {error:result.content[0].text} : JSON.parse(result.content[0].text);
    };
    const list=call('resource_read');
    const id=list.items.find(i=>i.name==='Market sample').id;
    const detail=call('resource_read',{id});
    const guide=list.items.find(i=>i.name==='research-options');
    const skill_id=call('resource_read',{id:guide.id}).item.skill_id;
    const method=call('skill_read',{skill_id});
    const denied=call('resource_update',{action:'retire',id,controller_id:'lead'});
    const written=call('resource_update',{action:'report',id,controller_id:'lead',role:'controller',outcome:'failed',evidence:'No web tool in this run'});
    fs.writeFileSync('results.json',JSON.stringify({list,detail,denied,written,method,loaded:prompt.includes('先分清问题')}));
  `;
  const {ctx,lead,scope,dir,f} = fixture(t,code);
  const privateDir = path.join(f.projectRoot,'skills/controller/private');
  mkdirSync(privateDir,{recursive:true});
  writeFileSync(path.join(privateDir,'SKILL.md'),'---\nname: PRIVATE\ndescription: hidden\n---\nprivate');
  const {id} = resourceUpdate(ctx,{...lead,...source});
  resourceUpdate(ctx,{...lead,id,action:'report',outcome:'worked',evidence:'LEAD ONLY'});
  const run = dispatchWorker(ctx,{scope,name:'research',engine:'demo',prompt:'Check available tools.'});
  for(let i=0;ctx.activeProcesses.size && i<200;i++) await delay(50);
  assert.equal(ctx.activeProcesses.size,0);
  const log = readFileSync(run.log_path,'utf8');
  let data;
  try { data = JSON.parse(readFileSync(path.join(dir,'results.json'),'utf8')); }
  catch { assert.fail(log); }
  assert.doesNotMatch(JSON.stringify(data),/LEAD ONLY|hidden|PRIVATE|private-command/);
  assert.match(data.denied.error,/only report/);
  assert.equal(data.loaded,false);
  assert.match(data.method.text,/先分清问题/);
  assert.equal(data.written.outcome,'failed');
  const {item} = resourceRead(ctx,{scope,id});
  assert.equal(item.reports.length,2);
  const guide = resourceRead(ctx,{scope,query:'research-options'}).items[0];
  const observed = resourceRead(ctx,{scope,id:guide.id}).item;
  assert.equal(observed.trace.event,'skill_opened');
  assert.equal(observed.reports.length,0);
  const engine = resourceRead(ctx,{scope,query:'引擎 demo'}).items[0];
  assert.equal(resourceRead(ctx,{scope,id:engine.id}).item.trace.event,'input_sent');
  assert.equal(item.recent[0].role,'research');
  assert.equal(item.recent[0].run_id,run.worker_id);
  assert.throws(()=>resourceRead(ctx,{scope},{worker:{scope,worker_id:run.worker_id}}),/Active/);
});

test('read-only panel pages and opens reports without a mutation endpoint',async t=>{
  const {ctx,scope,lead}=fixture(t);
  for(let i=0;i<21;i++) resourceUpdate(ctx,{...lead,...source,name:'Sample '+i});
  const {server,url}=await createUiServer(ctx,{port:0,readOnly:true});
  t.after(()=>server.close());
  const endpoint=url+'/api/workspace/resources?'+new URLSearchParams({scope,query:'sample'});
  const page=await (await fetch(endpoint)).json();
  assert.equal(page.next_offset,20);
  const next=await (await fetch(endpoint+'&offset=20')).json();
  assert.equal(next.items.length,1);
  const result=await (await fetch(endpoint+'&id='+next.items[0].id)).json();
  assert.equal(result.item.access,source.access);
  assert.equal((await fetch(endpoint,{method:'POST'})).status,405);
});

test('resource panel ignores stale responses and opens evidence only on demand', async t => {
  const {resourceView} = await import('../src/ui/resource-view.js');
  const element = tag => ({
    tag,children:[],setAttribute(){},
    append(...nodes){this.children.push(...nodes);},
    replaceChildren(...nodes){this.children=nodes;},
  });
  const previous = globalThis.document;
  globalThis.document = {createElement:element};
  t.after(()=>{ if (previous) globalThis.document=previous; else delete globalThis.document; });
  const requests=[];
  t.mock.method(globalThis,'fetch',url=>new Promise(resolve=>{
    requests.push({url,reply:data=>resolve({ok:true,json:async()=>data})});
  }));
  const root=element('section');
  const panel=resourceView(root);
  panel.show(null,'zh');
  assert.equal(requests.length,0);
  panel.show('old','zh');
  panel.show('current','zh');
  panel.show('current','zh');
  assert.equal(requests.length,2);
  const item={id:'one',category:'search',source:'task',name:'样例',operation:'查找',reports:[]};
  requests[1].reply({environment:'new',total:1,items:[item],next_offset:null});
  requests[0].reply({environment:'old',total:0,items:[],next_offset:null});
  await delay(0);
  const list=root.children.at(-1);
  assert.match(list.children[0].textContent,/new/);
  assert.equal(requests.length,2);
  const card=list.children[1];
  card.open=true;
  const pending=card.ontoggle();
  assert.match(requests[2].url,/scope=current&id=one/);
  requests[2].reply({item:{...item,method:'本地',recent:[{role:'controller',outcome:'failed',evidence:'超时'}]}});
  await pending;
  assert.equal(card.children[1].children.at(-1).textContent,'超时');
  panel.show(null,'zh');
  assert.equal(root.children.length,0);
});
