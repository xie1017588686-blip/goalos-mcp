// Derived, task-local recovery copy. Never restore permissions or execute a
// previous instruction. All paths come from host configuration, never MCP.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,lstatSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function regular(file) {
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1) throw Error('Expected an ordinary private file');
  return readFileSync(file);
}
function dir(path) {
  if(!lstatSync(path).isDirectory()) throw Error('Not a private directory');
}
function location(config,scope) {
  return join(config.runtimeRoot,'continuity',digest(scope)+'.json');
}
function collect(db,scope) {
  const rows=table=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return [];
    return db.prepare('SELECT body FROM '+table+' WHERE scope=? ORDER BY rowid').all(scope).map(r=>JSON.parse(r.body));
  };
  const workers=db.prepare('SELECT worker_id,name,status,started_at,ended_at,exit_code FROM workers WHERE scope=? ORDER BY started_at,worker_id').all(scope);
  const receipts=db.prepare(`SELECT submission_id,r.worker_id,r.created_at,delivery_state,received_at
    FROM worker_returns r JOIN workers w ON w.worker_id=r.worker_id WHERE w.scope=? ORDER BY r.created_at,submission_id`).all(scope);
  return {format:1,scope,as_of:new Date().toISOString(),historical_only:true,
    decisions:rows('task_decisions'),experiments:rows('experiment_events'),feedback:rows('task_feedback'),workers,receipts};
}
export function checkpoint({db,config},scope) {
  const root=join(config.runtimeRoot,'continuity');
  dir(config.runtimeRoot);
  mkdirSync(root,{recursive:true,mode:0o700});
  dir(root);
  const target=location(config,scope),tmp=join(root,randomUUID()+'.tmp');
  // Serialize projections from different processes. A late writer always
  // exports the current database, not the event that woke it.
  db.exec('BEGIN IMMEDIATE');
  try {
    const data=collect(db,scope);
    const sha256=digest(JSON.stringify(data));
    writeFileSync(tmp,JSON.stringify({data,sha256},null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    renameSync(tmp,target);
    db.exec('COMMIT');
    return {scope,sha256};
  } catch(e) {db.exec('ROLLBACK');throw e;}
  finally {rmSync(tmp,{force:true});}
}
export function afterCommit(ctx,scope,result) {
  try {checkpoint(ctx,scope);}
  catch {
    // Never advise resubmitting an already committed event.
    return {...result,recovery_warning:'Committed. Recovery copy not refreshed. Retry checkpoint only.'};
  }
  return result;
}
export function offlineRead(config,scope) {
  dir(join(config.runtimeRoot,'continuity'));
  const {data,sha256}=JSON.parse(regular(location(config,scope)));
  if(data?.scope!==scope||data.format!==1||digest(JSON.stringify(data))!==sha256)
    throw Error('Recovery copy changed or wrong scope');
  return data;
}
function verifyDb(file) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())
      throw Error('Database consistency check failed');
    db.prepare('SELECT scope FROM controllers LIMIT 1').get();
  } finally {db.close();}
}
// Host-only, opt-in full backup. No live replacement or worker resumption.
export function backup(config,to) {
  const source=join(config.runtimeRoot,'state','workbench.sqlite');
  if(!lstatSync(source).isFile()) throw Error('Missing database');
  const db=new DatabaseSync(source,{readOnly:true});
  try {
    mkdirSync(to,{mode:0o700});
    const file=join(to,'snapshot.sqlite');
    db.prepare('VACUUM INTO ?').run(file);
    verifyDb(file);
    const sha256=digest(regular(file));
    writeFileSync(join(to,'SHA256'),sha256,{mode:0o600,flag:'wx'});
    return {sha256};
  } finally {db.close();}
}
export function recover(from,to,expected) {
  dir(from);
  const bytes=regular(join(from,'snapshot.sqlite'));
  if(!expected||digest(bytes)!==expected||regular(join(from,'SHA256')).toString()!==expected)
    throw Error('Backup digest mismatch');
  mkdirSync(to,{mode:0o700});
  const file=join(to,'recovered.sqlite');
  writeFileSync(file,bytes,{mode:0o600,flag:'wx'});
  verifyDb(file);
  return {sha256:expected,offline_only:true};
}
