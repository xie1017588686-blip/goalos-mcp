import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync,readFileSync,writeFileSync,appendFileSync,renameSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createFixture } from './fixtures.mjs';
import { taskActivity,readActivity } from '../src/task-activity.mjs';
import { claimController,readHandoff } from '../src/handoff.mjs';
import { createUiServer } from '../src/ui.mjs';
import { findWorkspaceItem } from '../src/workspace.mjs';
import { watchHealth } from '../src/watch-service.mjs';
import { recordProgress } from '../src/board.mjs';

test('numbered work note is the original Markdown, and creating it never posts a work order',t=>{
  const fixture=createFixture(t),ctx=fixture.openContext();
  const dir=path.join(fixture.projectRoot,'docs','tasks','numbered');
  mkdirSync(dir,{recursive:true});
  const scope=findWorkspaceItem(ctx.config,'numbered').scope;
  const note={scope,sender:'editor',text:'## Plan\n1. [x] Read draft\n2. Check sources\n3. [ ] Send review'};
  assert.throws(()=>recordProgress(ctx,note),/authorized/);
  ctx.config.boardRoutes=[{taskDirectory:dir}];
  const {file}=recordProgress(ctx,note);
  assert.ok(readFileSync(file,'utf8').includes(note.text));
  const item=readHandoff(ctx,{scope});
  assert.equal(item.board,null);
  assert.deepEqual(readActivity(ctx,item).steps.map(s=>[s.number,s.checked,s.title]),
    [['1',true,'Read draft'],['2',null,'Check sources'],['3',false,'Send review']]);
});

test('disk originals follow a rename and edits; roster uses only the current session metadata',t=>{
  const fixture=createFixture(t);
  const ctx=fixture.openContext();
  const dir=path.join(fixture.projectRoot,'docs','tasks','roster');
  mkdirSync(dir,{recursive:true});ctx.config.boardRoutes=[{taskDirectory:dir}];
  const key=findWorkspaceItem(ctx.config,'roster').scope;
  const info=()=>readHandoff(ctx,{keyword:key});
  assert.deepEqual(Object.keys(info().files),[]);
  writeFileSync(path.join(dir,'first.md'),'old');
  assert.equal(readHandoff(ctx,{scope:key,document:'first.md'}).text,'old');
  renameSync(path.join(dir,'first.md'),path.join(dir,'second.md'));
  writeFileSync(path.join(dir,'second.md'),'new');
  assert.deepEqual(Object.keys(info().files),['second.md']);
  assert.equal(readHandoff(ctx,{scope:key,document:'second.md'}).text,'new');
  claimController(ctx,{scope:key,engine:'example',model:'example-model',reasoning_effort:'high',assignment:'Verify the report.'});
  let member=readActivity(ctx,info()).members[0];
  assert.equal(member.effort,'high');assert.equal(member.model,'example-model');assert.equal(member.assignment,'Verify the report.');
  claimController(ctx,{scope:key,engine:'example'});
  member=readActivity(ctx,info()).members[0];
  assert.equal(member.model,null);assert.equal(member.effort,null);
});

test('one output across reviews: submit, reject, resubmit, accept and missing artifact',()=>{
  const item={files:{'draft.md':'draft.md'},controller:{engine:'chief'},workers:[],board:'@writer 写一份短稿《draft.md》\nwriter接单｜received'};
  const inspect=()=>taskActivity(item).outputs;
  item.board+='\nwriter交稿｜draft.md\n主控验收｜退回｜《draft.md》\nwriter交稿｜draft.md';
  assert.equal(inspect().length,1);assert.equal(inspect()[0].state,'submitted');
  item.board+='\n2026-01-02T00:00:00Z · writer\n验收｜通过｜《draft.md》';
  assert.equal(inspect()[0].state,'submitted');
  item.board+='\n2026-01-02T00:01:00Z · chief\n验收｜通过｜《draft.md》';
  assert.equal(inspect()[0].state,'accepted');
  delete item.files['draft.md'];assert.equal(inspect()[0].state,'missing');
});

test('five promised outputs with two working seats and three accepted originals',()=>{
  const files={'a.md':'a','b.md':'b','c.md':'c'};
  const workers=['writer','editor'].map(name=>({name,status:'running'}));
  const brief=Object.keys(files).map(f=>'交付项｜alpha｜'+f+'｜核验｜'+f).concat(
    '交付项｜writer｜d.md｜核验｜D','交付项｜editor｜e.md｜核验｜E').join('\n');
  const board=Object.keys(files).map(f=>'主控验收｜通过｜《'+f+'》').join('\n');
  const a=taskActivity({files,board,workers},brief);
  assert.equal(a.members.filter(m=>m.state==='running').length,2);
  assert.equal(a.outputs.length,5);
  assert.equal(a.outputs.filter(o=>o.state==='accepted').length,3);
});

test('same seat with two outputs: a bound run joins its receipt, a later ambiguous reply cannot complete its neighbour',()=>{
  const brief='交付项｜编审｜初稿.md｜核验｜初稿\n交付项｜编审｜复稿.md｜核验｜复稿';
  const item={files:{'初稿.md':'a','复稿.md':'b'},workers:[],board:[
    '2026-01-02T00:00:00Z · controller','已通过 local 派发工位“编审” (wrk_123)。 《复稿.md》',
    '2026-01-02T00:00:01Z · 编审','编审交稿｜已完成',
    '2026-01-02T00:00:02Z · controller','工位“编审” (wrk_123) 已完成，退出码 0。',
    '2026-01-02T00:00:03Z · 编审','编审交稿｜再次完成',
    '2026-01-02T00:00:04Z · 主控','验收｜通过｜《复稿.md》'].join('\n')};
  const [first,second]=taskActivity(item,brief).outputs;
  assert.equal(first.state,'pending');assert.equal(second.state,'accepted');
  assert.deepEqual(second.history.map(e=>e.kind),['dispatch','submitted','accepted']);
  assert.equal(second.history.at(-1).who,'主控');
});

test('acknowledgment animates a return only when the worker addressed it',()=>{
  const item={controller:{engine:'主控'},files:{},board:'@校对 请处理\n校对接单｜开始工作'};
  assert.equal(taskActivity(item).edges.length,1);
  item.board+='\n校对接单｜已签收｜@主控';
  const edge=taskActivity(item).edges.at(-1);
  assert.deepEqual([edge.from,edge.to],['校对','主控']);
});

test('errors have evidence: failed exit after ack, no delivery after successful exit, missing submission and recovery',()=>{
  const brief='交付项｜作者｜稿.md｜核验｜首稿';
  const item={files:{},workers:[{name:'作者',worker_id:'wrk_probe',status:'failed',error_message:'exit 23'}],
    board:'作者接单｜《稿.md》\n工位“作者” (wrk_probe) 执行失败，退出码 23。'};
  const act=()=>taskActivity(item,brief);
  assert.equal(act().outputs[0].state,'failed');
  assert.match(act().outputs[0].last,/退出码 23/);
  assert.equal(act().members[0].reason,'exit 23');
  item.workers[0]={name:'作者',worker_id:'wrk_again',status:'completed'};
  item.board+='\n作者接单｜《稿.md》\n工位“作者” (wrk_again) 已完成，退出码 0。';
  assert.equal(act().outputs[0].state,'no_receipt');
  item.board+='\n作者交稿｜稿.md';
  assert.equal(act().outputs[0].state,'missing');
  item.files['稿.md']='稿.md';
  assert.equal(act().outputs[0].state,'submitted');
  item.board+='\n主控验收｜通过｜《稿.md》';
  assert.equal(act().outputs[0].state,'accepted');
});

test('real watcher process: one start, death detection, relaunch, scoped post, running and signed delivery',async t=>{
  const fixture=createFixture(t,{lang:'zh'});
  const cfg=JSON.parse(readFileSync(fixture.configPath,'utf8'));
  const dir=path.join(fixture.projectRoot,'docs','tasks','integration');
  mkdirSync(dir,{recursive:true});
  const board=path.join(dir,'留言板.md');
  writeFileSync(board,'@writer 请写一份短稿《draft.md》\n');
  writeFileSync(path.join(dir,'任务书.md'),'目标｜验证真实投递\n交付项｜writer｜draft.md｜核验｜Probe\n交付项｜writer｜other.md｜核验｜Other\n## 执行步骤\n1. 交付《draft.md》');
  const engine=path.join(fixture.root,'fixture-worker.cjs');
  writeFileSync(engine,"const fs=require('node:fs');fs.appendFileSync('留言板.md','\\nwriter接单｜received\\n');setTimeout(()=>{fs.writeFileSync('draft.md','submitted');fs.appendFileSync('留言板.md','\\nwriter交稿｜draft.md\\n')},1100)");
  cfg.engines={probe:{command:process.execPath,argsPrefix:[engine]}};
  cfg.boardRoutes=[{taskDirectory:dir,seat:'writer',engine:'probe'}];cfg.workspaceView=true;
  writeFileSync(fixture.configPath,JSON.stringify(cfg));
  const ctx=fixture.openContext();
  const {scope}=findWorkspaceItem(ctx.config,'integration');
  const {server,url}=await createUiServer(ctx,{port:0});
  let pid;
  try {
  const token=(await (await fetch(url)).text()).match(/name="goalos-token" content="([^"]+)"/)[1];
  const post=(endpoint,body)=>fetch(url+endpoint,{method:'POST',headers:{'x-goalos-token':token,'content-type':'application/json'},body:JSON.stringify(body)});
  async function until(check){
    for(let i=0;i<140;i++){const value=await check();if(value)return value;await pause(75);}
    assert.fail('Timed out waiting for '+check);
  }
  const start=()=>post('/api/watcher/start',{}), online=()=>{const h=watchHealth(ctx);return h.state==='online'&&h.pid;};
  await Promise.all([start(),start()]);pid=await until(online);
  await start();assert.equal(online(),pid);
  process.kill(pid);await until(()=>watchHealth(ctx).state==='offline');const first=pid;pid=null;
  await start();pid=await until(online);assert.notEqual(pid,first);
  assert.equal((await post('/api/board/post',{scope,recipient:'not-assigned',text:'hi'})).status,409);
  async function activity(){
    const res=await fetch(url+'/api/workspace/events?scope='+scope);
    const reader=res.body.getReader();let text='';
    try {while(!text.includes('\n\n'))text+=new TextDecoder().decode((await reader.read()).value);}
    finally{await reader.cancel();}
    return JSON.parse(text.split('\ndata: ')[1]).item.activity;
  }
  assert.equal((await post('/api/board/post',{scope,recipient:'writer',text:'请交付《draft.md》'})).status,200);
  await until(async()=>(await activity()).members.some(m=>m.name==='writer'&&m.state==='running'));
  await until(async()=>(await activity()).outputs[0]?.state==='submitted');
  await until(()=>ctx.db.prepare("SELECT status FROM workers WHERE scope=?").get(scope)?.status==='completed');
  appendFileSync(board,'\n2026-01-02T00:01:00Z · controller\n验收｜通过｜《draft.md》\n');
  const reviewed=await activity();
  assert.equal(reviewed.outputs[0].state,'accepted');
  assert.equal(reviewed.outputs[1].state,'pending');
  assert.equal(reviewed.steps[0].deliveryState,'accepted');
  assert.match(readFileSync(board,'utf8'),/\(wrk_\w+\)。 《draft\.md》/);
  assert.equal(ctx.db.prepare('SELECT count(*) n FROM workers WHERE scope=?').get(scope).n,1);
  assert.match(readFileSync(board,'utf8'),/writer接单/);
  } finally {
    if(pid){try{process.kill(pid);}catch{}}
    server.closeAllConnections();
    await new Promise(r=>server.close(r));
    await pause(300);
  }
});
