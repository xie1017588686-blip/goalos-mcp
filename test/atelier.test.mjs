import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, linkSync } from 'node:fs';
import path from 'node:path';
import { createFixture } from './fixtures.mjs';
import { atelierData } from '../src/ui/atelier/data.mjs';
import { createUiServer } from '../src/ui.mjs';

function fixture(t) {
  const f = createFixture(t,{lang:'zh'});
  const config = JSON.parse(readFileSync(f.configPath));
  writeFileSync(f.configPath,JSON.stringify({...config,workspaceView:true}));
  const task = path.join(f.projectRoot,'docs','tasks','Review');
  mkdirSync(task,{recursive:true});
  writeFileSync(path.join(task,'brief.md'),'状态：待验收\nDo not show this private brief.');
  return {...f,task,ctx:f.openContext()};
}

test('studio index shares work across reads but verifies worker state on every request', t=>{
  const f=fixture(t);
  let time=0;
  const studio=atelierData(f.ctx,true,()=>time);
  const a=studio.snapshot();
  const {scope,state}=a.projects[0].tasks[0];
  assert.equal(state,'review');
  assert.equal(a.readOnly,true);
  assert.ok(!JSON.stringify(a).includes(f.root));
  assert.ok(!JSON.stringify(a).includes('private brief'));
  const add=f.ctx.db.prepare("INSERT INTO workers(worker_id,scope,name,engine,cwd,status,pid,log_path,started_at,gpu_lock) VALUES (?,?,?,'test',?,?,?,'','2026-01-01','shared')");
  add.run('a',scope,'working',f.root,'running',process.pid);
  add.run('b',scope,'stale',f.root,'running',null);
  add.run('c',scope,'next',f.root,'queued',null);
  add.run('d','unrelated','hidden',f.root,'running',process.pid);
  const next=studio.snapshot();
  assert.equal(a.projects,next.projects);
  assert.deepEqual(next.workers.map(w=>w.state).sort(),['queued','running','unconfirmed']);
  assert.equal(next.workers.every(w=>w.gpu&&!('pid' in w)),true);
  f.ctx.db.exec("UPDATE workers SET status='completed'");
  assert.equal(studio.snapshot().workers.length,0);
  writeFileSync(path.join(f.task,'brief.md'),'状态：阻塞');
  time=30001;
  assert.equal(studio.snapshot().projects[0].tasks[0].state,'blocked');
});

test('explicit project poster pins the image, unknown files, hard links and oversized covers are ignored', t=>{
  const f=fixture(t);
  writeFileSync(path.join(f.task,'other.png'),'ignore');
  const task=path.join(f.task,'cover.webp'), root=path.join(f.projectRoot,'封面.png');
  const studio=atelierData(f.ctx,true);
  function key(){studio.invalidate();return studio.snapshot().projects[0].cover;}
  assert.equal(key(),undefined);
  writeFileSync(task,'test poster');
  const initial=key();
  assert.match(initial,/^[0-9a-f]{64}$/);
  writeFileSync(root,'root');
  assert.notEqual(key(),initial);
  unlinkSync(root);
  assert.equal(key(),initial);
  writeFileSync(task,'different content');
  assert.notEqual(key(),initial);
  assert.throws(()=>studio.cover(initial,null),/unavailable/);
  writeFileSync(task,Buffer.alloc(2100000));
  assert.equal(key(),undefined);
  unlinkSync(task);linkSync(path.join(f.task,'brief.md'),task);
  assert.equal(key(),undefined);
});

test('studio UI shares the workbench access policy and only serves indexed posters by key', async t=>{
  const f=fixture(t);
  const image=readFileSync(new URL('../src/ui/atelier/day.webp',import.meta.url));
  const file=path.join(f.task,'cover.webp');
  writeFileSync(file,image);
  const {url,server}=await createUiServer(f.ctx,{port:0,readOnly:true});
  t.after(()=>{server.closeAllConnections();server.close();});
  const html=await fetch(url+'/studio');
  assert.equal(html.status,200);
  assert.match(html.headers.get('content-security-policy'),/img-src 'self'/);
  const token=(await html.text()).match(/name="goalos-token" content="([^"]+)"/)[1];
  const data=await (await fetch(url+'/api/atelier')).json();
  assert.ok(data.readOnly);
  const src=url+'/api/atelier/cover?id='+data.projects[0].cover;
  const cover=await fetch(src);
  assert.deepEqual(Buffer.from(await cover.arrayBuffer()),image);
  assert.equal((await fetch(url+'/api/atelier/cover?id=other.png')).status,404);
  unlinkSync(file);
  assert.equal((await fetch(src)).status,404);
  assert.equal((await fetch(url+'/api/workspace/init',{method:'POST',headers:{'x-goalos-token':token},body:'{}'})).status,405);
});

test('studio creation refreshes the index without granting permission or reusing existing directories', async t=>{
  const f=fixture(t);
  const {url,server}=await createUiServer(f.ctx,{port:0,readOnly:false});
  t.after(()=>{server.closeAllConnections();server.close();});
  const html=await (await fetch(url+'/studio')).text();
  const token=html.match(/name="goalos-token" content="([^"]+)"/)[1];
  const index=()=>fetch(url+'/api/atelier').then(r=>r.json());
  assert.equal((await index()).projects.length,1);
  const create=()=>fetch(url+'/api/workspace/init',{method:'POST',headers:{'x-goalos-token':token},
    body:JSON.stringify({mode:'new_task',project:'声景',task:'Review',goal:'试听',newProject:true,authorize:true})});
  const response=await create();
  assert.equal(response.status,200);
  assert.equal((await response.json()).authorized,false);
  const result=await index();
  assert.equal(result.projects.length,2);
  assert.equal(result.projects.find(p=>p.name==='声景').tasks[0].state,'active');
  assert.equal(result.workers.length,0);
  assert.equal((await create()).ok,false);
});
