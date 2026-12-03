import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { init, receive, poll, processPending, apiRemote, digest } from '../src/github-messaging.mjs';
const raw=JSON.stringify({schema_version:1,message_id:'TEST-A',task_id:'T',from:'reviewer',to:'goalos',type:'task',created_at:'2026-12-03T00:00:00Z',payload:'transport-echo-v1',payload_hash:digest('transport-echo-v1')});
const p={repo:'a/b',branch:'main',scope:'s/t',task:'T',sender:'reviewer',recipient:'goalos',inbox:'messaging/inbox/goalos/TEST',outbox:'messaging/outbox/goalos/TEST',grants:[digest(raw)]};
const entry=(event,body=raw)=>({event,commit:'abc',raw:body});
const open=()=>{const db=new DatabaseSync(':memory:');init(db);return db;};
test('scoped signed review indexed, repeated event and different artifact rejected',()=>{
 const db=open(), pair=generateKeyPairSync('ed25519');
 const review={project_id:'project',review_id:'r',reviewer:'reviewer',task_id:'T',source_thread:'chat',event_id:'e',created_at:'2026-12-03T00:00:00Z',artifact_version:'v1',artifact_hash:digest('asset'),finding:'read',decision:'comment',evidence_refs:['sample']};
 const policy={...p,project:'project',sourceThread:'chat',reviewerPublicKey:pair.publicKey,reviews:[{id:'r',version:'v1',sha256:digest('asset')}]};
 function signed(id,details){const m={...JSON.parse(raw),message_id:id,type:'review_increment',payload:JSON.stringify(details)};m.payload_hash=digest(m.payload);
 const bytes=JSON.stringify(Object.fromEntries(Object.keys(m).sort().map(k=>[k,m[k]])));m.signature=sign(null,Buffer.from(bytes),pair.privateKey).toString('base64');return JSON.stringify(m);}
 assert.equal(receive(db,policy,entry('1',signed('R1',review))),'validated');
 assert.equal(receive(db,policy,entry('2',signed('R2',review))),'rejected');
 assert.equal(receive(db,policy,entry('3',signed('R3',{...review,artifact_version:'other'}))),'rejected');
 assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_reviews').get().n,1);db.close();
});
test('distinct duplicate, conflict, wrong sender and unregistered content',()=>{
 const db=open();assert.equal(receive(db,p,entry('1')),'validated');
 assert.equal(receive(db,p,entry('1')),'replay');assert.equal(receive(db,p,entry('2')),'duplicate');
 assert.equal(receive(db,p,entry('3',raw.replace('00:00:00','00:00:01'))),'rejected');
 assert.equal(receive(db,p,entry('4',raw.replace('reviewer','other'))),'rejected');
 assert.equal(receive(db,p,entry('5',raw.replace('TEST-A','TEST-B'))),'rejected');
 assert.equal(processPending(db,p),1);assert.equal(processPending(db,p),0);
 assert.equal(db.prepare("SELECT count(*) n FROM gh_transport_messages").get().n,1);
 assert.ok(db.prepare("SELECT body FROM gh_transport_outbox WHERE body LIKE '%identity_payload_conflict%'").get()); db.close();
});
test('interrupted page and lost publication response recover from durable state',async()=>{
 const db=open(),sent=new Map(); let interrupted=true,lost=true;
 const remote={changes:async()=>['abc'],async *entries(){yield entry('a'); if(interrupted) throw Error('page lost'); yield entry('b');},
 async publish(id,body){if(sent.has(id))assert.equal(sent.get(id),body);sent.set(id,body);if(lost)throw Error('ack lost');return {commit:'xyz'};}};
 await assert.rejects(poll(db,p,remote),/page lost/);assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_cursor').get().n,0);
 interrupted=false;await assert.rejects(poll(db,p,remote),/ack lost/);lost=false;await poll(db,p,remote);
 assert.equal(sent.size,3);assert.equal(db.prepare("SELECT count(*) n FROM gh_transport_outbox WHERE state='published'").get().n,3);db.close();
});
test('pinned pagination crosses page boundary and replays last durable commit',async()=>{
 const hashes=Array.from({length:65},(_,i)=>String(i).padStart(40,'0'));
 const seen=[],remote=apiRemote(p,async([url])=>{seen.push(url);return (url.endsWith('page=1')?hashes.slice(0,50):hashes.slice(50)).map(sha=>({sha}));});
 assert.deepEqual(await remote.changes(hashes[55]),hashes.slice(0,56).reverse());
 assert.ok(seen[1].includes(hashes[0]));
});
test('immutable outbox verifies remote bytes before retry or uncertain state',async()=>{
 let file=null,puts=0;
 const remote=apiRemote(p,async(args,input)=>{
 if(args[0]==='--method'){puts++;file=JSON.parse(input).content;throw Error('lost response');}
 if(args[0].includes('/commits?'))return [{sha:'ok'}];
 if(!file)throw Object.assign(Error('missing'),{status:404});return {content:file};});
 assert.deepEqual(await remote.publish('r','exact'),{commit:'ok'});
 assert.deepEqual(await remote.publish('r','other'),{conflict:true});assert.equal(puts,1);
});
test('two fresh OS processes claim once after receiver exits',async()=>{
 const tmp=mkdtempSync(path.join(tmpdir(),'goalos-hub-test-')),file=path.join(tmp,'state.db');
 try{
 const db=new DatabaseSync(file);init(db);receive(db,p,entry('saved'));db.close();
 const lib=new URL('../src/github-messaging.mjs',import.meta.url).href;
 const code="import {DatabaseSync} from 'node:sqlite';import {processPending} from "+JSON.stringify(lib)+";const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA busy_timeout=10000');console.log(processPending(db,JSON.parse(process.argv[2])));db.close()";
 const worker=()=>new Promise((res,rej)=>{const c=spawn(process.execPath,['--input-type=module','-e',code,file,JSON.stringify(p)],{windowsHide:true});let out='';c.stdout.on('data',b=>out+=b);c.on('error',rej);c.on('exit',v=>v?rej(Error('worker exit '+v)):res(Number(out.trim())));});
 assert.deepEqual((await Promise.all([worker(),worker()])).sort(),[0,1]);const checked=new DatabaseSync(file);
 assert.equal(checked.prepare("SELECT count(*) n FROM gh_transport_outbox WHERE receipt_id='TEST-A-completed'").get().n,1);checked.close();
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
