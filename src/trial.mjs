// Local, model-neutral trial receipts. No controller, chat history or workspace scanning.
// The host supplies a curated input, starts fresh sessions and controls permissions.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const hash = buf => createHash('sha256').update(buf).digest('hex');
const encode = data => Buffer.from(JSON.stringify(data));
const read = file => {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Use ordinary unlinked files.');
  return readFileSync(file);
};
function root(path) {
  if (!lstatSync(path).isDirectory()) throw Error('Expected an ordinary directory.');
  return realpathSync(path);
}
function separate(a,b) {
  for (const [from,to] of [[a,b],[b,a]]) {
    const r=relative(from,to);
    if (!isAbsolute(r) && r!=='..' && !r.startsWith('..'+sep)) throw Error('Use separate locations.');
  }
}
function child(parent,name) {
  if (!name || /[\\/:\x00-\x1f]/u.test(name) || name==='.' || name==='..' || /[ .]$/u.test(name)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) throw Error('Unsafe entry name.');
  return join(parent,name);
}
function fileAt(dir,path) {
  return path.split('/').reduce(child,dir);
}
function needId(value) {
  if (typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)) throw Error('Expected a complete receipt ID.');
  return value;
}
function fresh(path,fn) {
  const target=child(root(dirname(resolve(path))),basename(resolve(path)));
  mkdirSync(target,{mode:0o700});
  try { return fn(target); }
  catch (e) { rmSync(target,{recursive:true,force:true}); throw e; }
}
function save(store,data) {
  const id=hash(data), dest=join(store,id);
  try { writeFileSync(dest,data,{flag:'wx',mode:0o600}); }
  catch (e) {
    if (e.code!=='EEXIST') throw e;
    load(store,id);
  }
  return id;
}
function load(store,id) {
  const data=read(join(store,needId(id)));
  if (hash(data)!==id) throw Error('Content has changed. Stop and recheck the original.');
  return data;
}
function record(store,id,type) {
  const value=JSON.parse(load(store,id));
  if(value.type!==type) throw Error('Wrong receipt type.');
  return value;
}
function snapshot(store,source,check=false) {
  const dir=root(source);
  separate(store,dir);
  if(existsSync(join(dir,'GOAL.md')) && existsSync(join(dir,'work'))) {
    throw Error('Submit only the work/ folder, not the session envelope.');
  }
  const files=[];
  function scan(abs,prefix) {
    const names=readdirSync(abs).sort();
    if(prefix && !names.length) files.push({path:prefix.slice(0,-1),empty:true});
    for (const name of names) {
      if (/^(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc)$/i.test(name)) throw Error('Prepare a clean export without credentials or Git metadata.');
      const full=child(abs,name), path=prefix+name;
      const stat=lstatSync(full);
      if(stat.isDirectory()) scan(full,path+'/');
      else files.push({path,id:check?hash(read(full)):save(store,read(full)),run:!!(stat.mode&0o111)});
    }
  }
  scan(dir,'');
  return files;
}
function changes(before,after) {
  const original=new Map(before.map(f=>[f.path,f]));
  const changed=[];
  for (const f of after) {
    const prior=original.get(f.path);
    if (!prior || prior.id!==f.id || prior.run!==f.run) changed.push(f.path);
    original.delete(f.path);
  }
  return [...changed,...original.keys()];
}

// Only exported files are inputs. No prescribed reasoning or target answer.
export function startTrial({store,goal,source,plan}) {
  const input=root(source);
  separate(input,child(root(dirname(resolve(store))),basename(resolve(store))));
  return fresh(store,dir=>{
    const request=read(goal);
    if(!request.toString().trim()) throw Error('Missing user goal.');
    const files=snapshot(dir,input);
    const meta={started_at:new Date().toISOString()};
    if(plan!==undefined) {
      const bytes=read(plan);
      if(!bytes.length||bytes.length>32768) throw Error('Supply a short private trial plan');
      meta.plan=save(dir,bytes);
    }
    return {id:save(dir,encode({type:'input',goal:save(dir,request),files,...meta})),files:files.length};
  });
}

export function submitTrial({store,input,source,parent}) {
  const dir=root(store), base=record(dir,input,'input');
  const prior=parent ? record(dir,parent,'submission') : base;
  if (parent && prior.input!==input) throw Error('Unrelated trial.');
  const files=snapshot(dir,source);
  const delta=changes(prior.files,files);
  const id=save(dir,encode({type:'submission',input,parent:parent??null,files,submitted_at:new Date().toISOString()}));
  const index=join(dir,'submitted-'+id);
  try {writeFileSync(index,id,{flag:'wx',mode:0o600});}
  catch(error){if(error.code!=='EEXIST'||read(index).toString()!==id) throw error;}
  return {id,input,files:files.length,changed:delta};
}

// The host retains token; the recipient sees only the goal and project.
export function openTrial({store,id,to}) {
  const dir=root(store), data=JSON.parse(load(dir,id));
  const base=data.type==='input'?data:record(dir,record(dir,id,'submission').input,'input');
  separate(dir,child(root(dirname(resolve(to))),basename(resolve(to))));
  return fresh(to,dest=>{
    writeFileSync(join(dest,'GOAL.md'),load(dir,base.goal),{flag:'wx',mode:0o600});
    for (const {path,id:file,run,empty} of data.files) {
      const target=fileAt(join(dest,'work'),path);
      if(empty) { mkdirSync(target,{recursive:true}); continue; }
      mkdirSync(dirname(target),{recursive:true});
      writeFileSync(target,load(dir,file),{flag:'wx',mode:run?0o700:0o600});
    }
    return {token:save(dir,encode({type:'session',id,nonce:randomUUID()})),files:data.files.length};
  });
}

// Recheck the clean copy at receipt time. Recipients run code in a scratch
// copy. This detects drift, not what a human actually read or executed.
export function checkTrial({store,token,session}) {
  const dir=root(store), {id}=record(dir,token,'session');
  const copy=root(session);
  separate(dir,copy);
  const data=JSON.parse(load(dir,id));
  const base=data.type==='input'?data:record(dir,record(dir,id,'submission').input,'input');
  const current=snapshot(dir,join(copy,'work'),true);
  if (hash(read(join(copy,'GOAL.md')))!==base.goal || changes(data.files,current).length)
    throw Error('Receipt copy has changed. Open a fresh session.');
  return {id,unchanged:true};
}

// Pin just one conclusion per trial. Keep private raw proof out of the response.
export function observeTrial({store,token,session,status,proof,message}) {
  const dir=root(store), {id}=checkTrial({store,token,session});
  record(dir,id,'submission');
  if(!['blocked','usable','unknown'].includes(status)) throw Error('Use blocked, usable or unknown.');
  const data=read(proof);
  if (!data.length) throw Error('Missing observation.');
  const evidence=save(dir,data);
  let observation;
  if (status==='blocked') {
    if (!message) throw Error('Supply a shareable failure report with --message.');
    const detail=read(message);
    if (detail.length>8192 || detail.includes(0)) throw Error('Supply a short text excerpt.');
    observation=new TextDecoder('utf-8',{fatal:true}).decode(detail).trim();
    if(!observation) throw Error('Missing failure report.');
  }
  const receipt=save(dir,encode({type:'observation',id,token,status,evidence,observation}));
  const lock=join(dir,'result-'+token);
  try {writeFileSync(lock,receipt,{mode:0o600,flag:'wx'});}
  catch (e) {
    if(e.code!=='EEXIST') throw e;
    if(read(lock).toString()!==receipt) throw Error('Already recorded. Open another session for a new observation.');
  }
  return {receipt,id,status};
}

export function trialFeedback({store,id,receipt}) {
  const dir=root(store), note=record(dir,receipt,'observation');
  if(note.id!==id) throw Error('Observation belongs to another submission.');
  const {status,evidence,token,observation}=note;
  if(read(join(dir,'result-'+needId(token))).toString()!==receipt ||
    record(dir,token,'session').id!==id) throw Error('Unconfirmed observation.');
  load(dir,evidence);
  return {id,status,evidence,...(status==='blocked'?{observation}:{})};
}

// Headless host adapter. The host injects a local test or a new model session.
// It never receives the vault, author transcript, earlier verdicts or target answers.
// A host failure or missing report propagates to the caller; silence is not success.
export async function trialRound({store,id,to}, receive) {
  if(typeof receive!=='function') throw Error('A receiving function is required.');
  const {token}=openTrial({store,id,to});
  const result=await receive(Object.freeze({goal:resolve(to,'GOAL.md'),work:resolve(to,'work')}));
  if(!result || !Object.hasOwn(result,'status')) throw Error('No observation supplied.');
  const {status,proof,message}=result;
  const {receipt}=observeTrial({store,token,session:to,status,proof,message});
  return {receipt,...trialFeedback({store,id,receipt})};
}

// Link the trusted host's receipt to a specific export under the current task.
// This is deliberately unavailable as a tool accepting arbitrary vault paths.
export function verifyTrialMaterial({store,id,source,goal,paths}) {
  const dir=root(store);
  const submitted=record(dir,id,'submission');
  const input=record(dir,submitted.input,'input');
  if (hash(read(goal))!==input.goal || !paths?.some(p=>submitted.files.some(f=>!f.empty && f.path===p))
      || changes(submitted.files,snapshot(dir,source,true)).length)
    throw Error('Trial goal or files differ from this task. Cite a matching export.');
}


// Host-only reconstruction. No answer, file paths, plan text or feedback
// excerpts are sent to the author. A fresh receiver is a repeat, not a new input.
export function trialHistory({store,input}) {
  const dir=root(store),base=record(dir,input,'input');
  load(dir,base.goal);
  if(base.plan) load(dir,base.plan);
  const attempts=new Map(),locks=[];
  for(const file of readdirSync(dir)) {
    if(/^result-[a-f0-9]{64}$/.test(file)) locks.push(file);
    if(!/^submitted-[0-9a-f]{64}$/.test(file)) continue;
    // Arbitrary original files may also contain JSON. Only follow submissions
    // indexed by the host. Never interpret uploaded content as a receipt.
    const id=file.slice(10);
    if(read(join(dir,file)).toString()!==id) throw Error('Mismatched submission.');
    const submission=record(dir,id,'submission');
    if(submission.input!==input) continue;
    const parent=submission.parent;
    const prior=parent?record(dir,parent,'submission'):base;
    if(parent && prior.input!==input) throw Error('Unrelated trial.');
    attempts.set(id,{id,parent,at:submission.submitted_at,
      changed:changes(prior.files,submission.files).length,results:[]});
  }
  for(const file of locks.sort()) {
    const receipt=read(join(dir,file)).toString();
    const {id,token}=record(dir,receipt,'observation');
    if(file!=='result-'+token) throw Error('Mismatched result.');
    const {status,evidence}=trialFeedback({store,id,receipt});
    if(attempts.has(id)) attempts.get(id).results.push({receipt,status,evidence});
  }
  const rows=[...attempts.values()].sort((a,b)=>a.at.localeCompare(b.at));
  return {input,started_at:base.started_at??null,goal:base.goal,plan:base.plan??null,
    indexed:!!base.started_at,attempts:rows,pending:rows.filter(r=>!r.results.length).length,
    blocked:rows.flatMap(r=>r.results).filter(t=>t.status==='blocked').length};
}
