import { createHash, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { findWorkspaceItem } from './workspace.mjs';

export const digest = s => createHash('sha256').update(s).digest('hex');
const ident = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const hex = /^[0-9a-f]{64}$/;
const now = () => new Date().toISOString();
const schema = `
CREATE TABLE IF NOT EXISTS gh_transport_events (
 channel TEXT, event TEXT, message_id TEXT, disposition TEXT, commit_sha TEXT, received_at TEXT,
 PRIMARY KEY(channel,event));
CREATE TABLE IF NOT EXISTS gh_transport_messages (
 message_id TEXT PRIMARY KEY, channel TEXT, scope TEXT, task_id TEXT, fingerprint TEXT,
 original TEXT, state TEXT, received_at TEXT, source_commit TEXT);
CREATE TABLE IF NOT EXISTS gh_transport_outbox (
 channel TEXT, receipt_id TEXT, body TEXT, state TEXT, remote_commit TEXT,
 PRIMARY KEY(channel,receipt_id));
CREATE TABLE IF NOT EXISTS gh_transport_cursor (channel TEXT PRIMARY KEY, last_commit TEXT);
CREATE TABLE IF NOT EXISTS gh_transport_health (channel TEXT PRIMARY KEY, updated_at TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS gh_transport_reviews (
 channel TEXT, review_id TEXT, event_id TEXT, message_id TEXT UNIQUE, artifact_hash TEXT,
 PRIMARY KEY(channel,review_id,event_id));`;

export function transaction(db, f) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = f(); db.exec('COMMIT'); return result; }
  catch (err) { db.exec('ROLLBACK'); throw err; }
}
export function init(db) { db.exec(schema); }
export function channel(p) { return [p.repo,p.branch,p.inbox].join(':'); }
export function validatePolicy(p) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(p.repo) || !/^[\w-]+$/.test(p.branch)
    || !/^messaging\/inbox\/goalos\/[A-Za-z0-9_-]+$/.test(p.inbox)
    || !/^messaging\/outbox\/goalos\/[A-Za-z0-9_-]+$/.test(p.outbox)
    || !ident.test(p.task) || !ident.test(p.sender) || !ident.test(p.recipient)
    || !p.scope || !Array.isArray(p.grants) || p.grants.some(x=>!hex.test(x))
    || !Number.isInteger(p.intervalSeconds) || p.intervalSeconds < 10)
    throw Error('invalid local GitHub transport binding');
  return p;
}

// Local grants are SHA-256 of the complete UTF-8 envelope. A name in remote JSON
// never authenticates a reviewer. Register grants locally through the controller.
function classify(p, raw, prior) {
  if (Buffer.byteLength(raw)>65536) return {error:'oversize'};
  let m;
  try { m=JSON.parse(raw); } catch { return {error:'invalid_json'}; }
  if (!m || typeof m !== 'object' || !ident.test(String(m.message_id??'')) || typeof m.message_id!=='string')
    return {error:'invalid_id'};
  if (m.task_id!==p.task || m.to!==p.recipient || m.from!==p.sender) return {m,error:'scope_or_identity'};
  if (m.schema_version!==1 || !['task','reply','review_increment','acknowledgement','error'].includes(m.type)
    || typeof m.payload!=='string' || !hex.test(m.payload_hash) || digest(m.payload)!==m.payload_hash
    || typeof m.created_at!=='string' || !Number.isFinite(Date.parse(m.created_at))
    || ['correlation_id','in_reply_to'].some(k=>k in m && (typeof m[k]!=='string'||!ident.test(m[k]))))
    return {m,error:'invalid_envelope'};
  const fingerprint=digest(raw);
  if (prior && prior.fingerprint!==fingerprint) return {m,error:'identity_payload_conflict'};
  let authorized=p.grants.includes(fingerprint);
  if (!authorized && p.reviewerPublicKey && m.type==='review_increment' && typeof m.signature==='string') {
    // The detached signature covers every field except signature, serialized
    // in sorted top-level key order. Nested review content is a hashed string.
    const unsigned=Object.fromEntries(Object.keys(m).filter(k=>k!=='signature').sort().map(k=>[k,m[k]]));
    try { authorized=verify(null,Buffer.from(JSON.stringify(unsigned)),p.reviewerPublicKey,Buffer.from(m.signature,'base64')); }
    catch { authorized=false; }
  }
  if (!authorized) return {m,error:'unregistered_envelope'};
  if (m.type==='task' && m.payload!=='transport-echo-v1') return {m,error:'unsupported_operation'};
  if (m.type==='review_increment') {
    let v; try { v=JSON.parse(m.payload); } catch { return {m,error:'invalid_review'}; }
    if (!v || v.project_id!==p.project || v.reviewer!==p.sender || v.task_id!==p.task ||
      v.source_thread!==p.sourceThread || typeof v.source_thread!=='string' ||
      ![v.review_id,v.event_id].every(x=>typeof x==='string'&&ident.test(x)) ||
      ![v.artifact_version,v.finding,v.decision].every(x=>typeof x==='string'&&x.trim()) ||
      !Number.isFinite(Date.parse(v.created_at)) || !Array.isArray(v.evidence_refs) || !v.evidence_refs.length ||
      !v.evidence_refs.every(x=>typeof x==='string'&&x.trim()) || !hex.test(v.artifact_hash))
      return {m,error:'invalid_review'};
    if(!p.reviews?.some(r=>r.id===v.review_id && r.version===v.artifact_version && r.sha256===v.artifact_hash))
      return {m,error:'unbound_review_version'};
    return {m,fingerprint,review:v};
  }
  return {m,fingerprint};
}

function queue(db,p,id,messageId,validation,processing,extra={}) {
  const receipt={schema_version:1,receipt_id:id,message_id:messageId,task_id:p.task,recipient:p.recipient,
    received_at:now(),validation_status:validation,processing_status:processing,
    local_record_ref:'goalos:github/'+messageId,...extra};
  db.prepare("INSERT OR IGNORE INTO gh_transport_outbox VALUES(?,?,?,'pending',NULL)")
    .run(channel(p),id,JSON.stringify(receipt,null,2)+'\n');
}

export function receive(db,p,{event,commit,raw}) {
  const key=channel(p);
  return transaction(db,()=>{
    if(db.prepare('SELECT 1 FROM gh_transport_events WHERE channel=? AND event=?').get(key,event)) return 'replay';
    let id; try { id=JSON.parse(raw)?.message_id; } catch {}
    const prior=typeof id==='string'?db.prepare('SELECT * FROM gh_transport_messages WHERE message_id=?').get(id):null;
    const result=classify(p,raw,prior);
    const msg=result.m?.message_id || 'invalid-'+digest(event).slice(0,24);
    let reason=result.error;
    if(!reason && prior && prior.channel!==key) reason='identity_channel_conflict';
    if(!reason && !prior && result.review){
      const v=result.review;
      if(db.prepare('SELECT 1 FROM gh_transport_reviews WHERE channel=? AND review_id=? AND event_id=?').get(key,v.review_id,v.event_id))
        reason='review_event_conflict';
      else db.prepare('INSERT INTO gh_transport_reviews VALUES(?,?,?,?,?)').run(key,v.review_id,v.event_id,msg,v.artifact_hash);
    }
    const state=reason?'rejected':prior?'duplicate':'validated';
    db.prepare('INSERT INTO gh_transport_events VALUES(?,?,?,?,?,?)').run(key,event,msg,state,commit,now());
    if(state==='validated')db.prepare("INSERT INTO gh_transport_messages VALUES(?,?,?,?,?,?,'validated',?,?)")
      .run(msg,key,p.scope,p.task,result.fingerprint,raw,now(),commit);
    const rid=state==='validated'?msg+'-received':state+'-'+digest(event).slice(0,32);
    queue(db,p,rid,msg,reason?'rejected':'valid',state,{source_commit:commit,...(reason?{error_code:reason}:{})});
    return state;
  });
}

export function processPending(db,p) {
  // The only actions are local indexing and a test echo. Claim and effect commit
  // together in the existing GoalOS DB. No remote payload becomes a worker prompt.
  return transaction(db,()=>{
    const rows=db.prepare("SELECT * FROM gh_transport_messages WHERE channel=? AND scope=? AND task_id=? AND state='validated'").all(channel(p),p.scope,p.task);
    for(const r of rows){
      db.prepare("UPDATE gh_transport_messages SET state='claimed' WHERE message_id=? AND state='validated'").run(r.message_id);
      const m=JSON.parse(r.original);
      queue(db,p,m.message_id+'-completed',m.message_id,'valid','completed',
        {source_commit:r.source_commit,received_at:r.received_at,in_reply_to:m.message_id,
         result:m.type==='task'?'transport_echo_received':'indexed_for_controller',payload_hash:m.payload_hash});
      db.prepare("UPDATE gh_transport_messages SET state='completed' WHERE message_id=?").run(r.message_id);
    }
    return rows.length;
  });
}

export async function poll(db,p,remote,owns=()=>true) {
  const key=channel(p);
  const last=db.prepare('SELECT last_commit FROM gh_transport_cursor WHERE channel=?').get(key)?.last_commit;
  const commits=await remote.changes(last);
  for(const commit of commits){
    if(!owns())return;
    for await(const entry of remote.entries(commit)){
      if(!owns())return;
      receive(db,p,entry);
    }
  }
  if(commits.length && owns())transaction(db,()=>{
    const current=db.prepare('SELECT last_commit FROM gh_transport_cursor WHERE channel=?').get(key)?.last_commit;
    if(current===last)db.prepare('INSERT OR REPLACE INTO gh_transport_cursor VALUES(?,?)').run(key,commits.at(-1));
  });
  if(!owns())return;
  processPending(db,p);
  for(const row of db.prepare("SELECT * FROM gh_transport_outbox WHERE channel=? AND state='pending' ORDER BY rowid").all(key)){
    if(!owns())return;
    const result=await remote.publish(row.receipt_id,row.body);
    db.prepare("UPDATE gh_transport_outbox SET state=?,remote_commit=? WHERE channel=? AND receipt_id=? AND state='pending'")
      .run(result.conflict?'uncertain':'published',result.commit??null,key,row.receipt_id);
  }
}

function github(args,input) {
  return new Promise((resolve,reject)=>{
    const proc=execFile('gh',['api',...args],{windowsHide:true,timeout:45000,maxBuffer:16*1024*1024},(error,out,err)=>{
      if(error){const code=/HTTP (\d{3})/.exec(err)?.[1];const e=Error('github_api_'+(code??'unavailable'));e.status=Number(code);reject(e);}
      else {try{resolve(JSON.parse(out));}catch{reject(Error('github_invalid_response'));}}
    });
    proc.stdin.on('error',()=>{});proc.stdin.end(input);
  });
}
export function apiRemote(p,api=github) {
  const base='repos/'+p.repo;
  const enc=encodeURIComponent;
  return {
    async changes(last) {
      const found=[];
      let tip=p.branch;
      for(let page=1;;page++){
        const rows=await api([base+'/commits?sha='+enc(tip)+'&path='+enc(p.inbox)+'&per_page=50&page='+page]);
        if(page===1 && rows.length)tip=rows[0].sha;
        for(const row of rows){found.push(row.sha);if(row.sha===last)return found.reverse();}
        if(rows.length<50){if(last)throw Error('cursor_not_in_branch_history');return found.reverse();}
      }
    },
    async *entries(commit) {
      for(let page=1;;page++){
        const data=await api([base+'/commits/'+commit+'?per_page=100&page='+page]);
        for(const f of data.files){
          if(!f.filename.startsWith(p.inbox+'/')||f.status==='removed')continue;
          // Any file in this dedicated namespace is accounted for, including malformed input.
          const blob=await api([base+'/git/blobs/'+f.sha]);
          const raw=blob.size<=65536?Buffer.from(blob.content,'base64').toString('utf8'):' '.repeat(65537);
          yield {event:commit+'|'+f.filename+'|'+f.sha,commit,raw};
        }
        if(data.files.length<100)return;
        if(page===30)throw Error('github_commit_file_limit');
      }
    },
    async publish(id,body) {
      const file=p.outbox+'/'+id+'.json', url=base+'/contents/'+file;
      async function inspect(){
        try{const f=await api([url+'?ref='+enc(p.branch)]);
          if(Buffer.from(f.content,'base64').toString('utf8')!==body)return {conflict:true};
          const matches=await api([base+'/commits?sha='+enc(p.branch)+'&path='+enc(file)+'&per_page=1']);
          if(!matches[0]?.sha)throw Error('missing_receipt_commit');
          return {commit:matches[0].sha};
        }catch(e){if(e.status===404)return null;throw e;}
      }
      const existing=await inspect();if(existing)return existing;
      try {
        const res=await api(['--method','PUT',url,'--input','-'],JSON.stringify({branch:p.branch,
          message:'GoalOS receipt '+id,content:Buffer.from(body).toString('base64')}));
        return {commit:res.commit.sha};
      } catch(e) { const observed=await inspect(); if(observed)return observed;throw e; }
    }
  };
}
export function startHubTransport(ctx,owns,report) {
  const policyFile=path.join(path.dirname(ctx.config.configPath),'github-messaging.json');
  let stopped=false,busy=false,next=0;
  async function tick(){
    if(stopped||busy||Date.now()<next||!owns()||!existsSync(policyFile))return;
    busy=true;next=Date.now()+60000;
    let key;
    try{
      const p=validatePolicy(JSON.parse(readFileSync(policyFile,'utf8').replace(/^\uFEFF/,'')));
      init(ctx.db);key=channel(p);
      const target=findWorkspaceItem(ctx.config,p.scope);
      if(target.scope!==p.scope || target.task!==p.task || target.project!==p.project)throw Error('unbound_local_task');
      next=Date.now()+p.intervalSeconds*1000;
      await poll(ctx.db,p,apiRemote(p),()=>!stopped&&owns());
      if(!stopped && owns())ctx.db.prepare('INSERT OR REPLACE INTO gh_transport_health VALUES(?,?,?)').run(key,now(),'online');
    }catch(e){
      if(key && !stopped && ctx.db.isOpen)ctx.db.prepare('INSERT OR REPLACE INTO gh_transport_health VALUES(?,?,?)').run(key,now(),e.message.slice(0,160));
      report({transport:'github',error:e.message});
    }finally{busy=false;}
  }
  const timer=setInterval(tick,5000);void tick();
  return ()=>{stopped=true;clearInterval(timer);};
}
