// Local evidence log. Chronology inside this store cannot prove what a person
// or model previously saw. No event updates instructions or grants approval.
const present=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_events'").get();
const string=(s,max=1200)=>{
  if (typeof s!=='string'||!s.trim()||s.length>max) throw Error('Missing or oversized experiment field');
  return s.trim();
};
function one(s,list) {
  if(!list.includes(s)) throw Error('Invalid experiment field');
  return s;
}
// A review records a past decision. Derive current applicability from the
// originals and explicitly declared dependencies, never from title similarity.
export function experimentState(db,scope,verify) {
  const states=new Map();
  if(!present(db)) return states;
  const entries=db.prepare('SELECT rowid AS cursor,body FROM experiment_events WHERE scope=? ORDER BY rowid').all(scope);
  for(const {cursor,body} of entries) {
    const e=JSON.parse(body);
    if(e.phase==='plan') states.set(e.id,{id:e.id,stale:false,events:[],cursor});
    const s=states.get(e.id);
    s[e.phase]=e;
    s.events.push(e);
    s.cursor=cursor;
  }
  // A completed retry replaces the old attempt, never silently retargets
  // consumers of its predecessor. Withdrawing a retry reopens that predecessor.
  for(const s of states.values()) {
    const prior=states.get(s.plan.retest_of);
    if(prior && !s.withdraw) prior.successor=s.id;
  }
  // References can only point to older plans. Evaluate parents first.
  for(const s of states.values()) {
    const deps=s.plan.depends_on??[];
    s.invalid=deps.filter(id=>states.get(id)?.status!=='retained');
    const decision=s.review?.decision;
    if(s.withdraw) s.status='withdrawn';
    else if(s.successor) s.status='superseded';
    else if(decision==='retire') s.status='retired';
    else {
      s.stale=s.events.some(e=>e.evidence.some(c=>{try{verify(c);return false;}catch{return true;}}));
      s.status=s.invalid.length?'dependency':s.stale?'stale':decision==='retest'?'retest':
        decision==='retain'?'retained':s.result?'awaiting_review':'awaiting_result';
    }
  }
  return states;
}

const open=new Set(['retest','stale','dependency','awaiting_result','awaiting_review']);
export function experimentCounts(db,scope,verify,states=experimentState(db,scope,verify)) {
  const all=[...states.values()];
  if(!all.length) return {};
  const waiting=all.filter(s=>open.has(s.status)).sort((a,b)=>a.cursor-b.cursor);
  const count=status=>waiting.filter(s=>s.status===status).length;
  return {experiments:{attempts:all.length,pending_results:waiting.filter(s=>!s.result).length,awaiting_result:count('awaiting_result'),
    pending_reviews:waiting.filter(s=>s.result&&!s.review).length,awaiting_review:count('awaiting_review'),retests:count('retest'),stale:count('stale'),
    dependencies:count('dependency'),open:waiting.length,
    items:waiting.slice(0,3).map(s=>({id:s.id,status:s.status})),
    withdrawn:all.filter(s=>s.status==='withdrawn').length,
    refuted:all.filter(s=>s.result?.verdict==='refuted').length,more:'experiment_read'}};
}

export function checkDependencies(refs,states) {
  if(!Array.isArray(refs)||refs.length>12||new Set(refs).size!==refs.length)
    throw Error('Expected up to 12 distinct experiment references');
  for(const id of refs) if(states.get(id)?.status!=='retained')
    throw Error('Experiment missing or needs rechecking');
  return refs;
}
export function experimentLog(db,{scope,id,before},verify) {
  if(!present(db)) return {items:[]};
  if(before!==undefined && (!Number.isSafeInteger(before)||before<1)) throw Error('Invalid cursor');
  const states=experimentState(db,scope,verify);
  const rows=db.prepare(`SELECT rowid AS cursor,body FROM experiment_events
    WHERE scope=? AND (? IS NULL OR id=?) AND rowid<? ORDER BY rowid DESC LIMIT 11`)
    .all(scope,id??null,id??null,before??Number.MAX_SAFE_INTEGER);
  const items=rows.slice(0,10).map(({cursor,body})=>{
    const event=JSON.parse(body);
    const stale=event.evidence.some(c=>{try{verify(c);return false;}catch{return true;}});
    const state=states.get(event.id);
    return {cursor,...event,stale,current_status:state.status,invalid_dependencies:state.invalid,successor:state.successor};
  });
  return {...experimentCounts(db,scope,verify,states),items,...(rows.length>10 && {before:items.at(-1).cursor})};
}
export function appendExperiment(db,args,authorize) {
  const {scope,controller_id,phase,id,evidence}=args;
  string(id,100);string(scope);string(controller_id);
  if(id!==id.trim()) throw Error('Use exact id');
  one(phase,['plan','result','review','withdraw']);
  if(!Array.isArray(evidence)||!evidence.length||evidence.length>4) throw Error('Cite 1 to 4 originals');
  db.exec('BEGIN IMMEDIATE');
  try {
    const verify=authorize();
    const cited=evidence.map(verify);
    db.exec(`CREATE TABLE IF NOT EXISTS experiment_events(
      scope TEXT NOT NULL,id TEXT NOT NULL,phase TEXT NOT NULL,body TEXT NOT NULL,
      UNIQUE(scope,id,phase))`);
    const past=db.prepare('SELECT body FROM experiment_events WHERE scope=? AND id=? ORDER BY rowid').all(scope,id).map(x=>JSON.parse(x.body));
    if(phase==='withdraw' ? !past.length || past.some(e=>e.phase==='withdraw') :
        past.some(e=>e.phase==='withdraw') || phase!==['plan','result','review'][past.length]) throw Error('Expected next phase or a new attempt id');
    const event={id,phase,controller_id,at:new Date().toISOString(),evidence:cited};
    const states=experimentState(db,scope,verify);
    if(phase==='withdraw') {
      event.why=string(args.why);
    } else if(phase==='plan') {
      const {depends_on=[],retest_of}=args;
      if(retest_of!==undefined) {
        if(!['retest','stale','dependency'].includes(states.get(retest_of)?.status)) throw Error('No open recheck to replace');
        event.retest_of=retest_of;
      }
      if(checkDependencies(depends_on,states).length) event.depends_on=depends_on;
      const alternatives=args.alternatives??[];
      if(!Array.isArray(alternatives)||alternatives.length>4) throw Error('Expected up to four alternatives');
      const reused=!!db.prepare(`SELECT 1 FROM experiment_events e,json_each(e.body,'$.evidence') c
        WHERE e.scope=? AND json_extract(c.value,'$.sha256')=? LIMIT 1`).get(scope,cited[0].sha256);
      Object.assign(event,{question:string(args.question),choice:string(args.choice),why:string(args.why),
        expected:string(args.expected),disprove:string(args.disprove),reused,
        exposure:one(args.exposure,['exploration','replay','holdout']),
        alternatives:alternatives.map(a=>({option:string(a.option),reason:string(a.reason),revisit:string(a.revisit)}))});
    } else {
      const stale=past.some(e=>e.evidence.some(c=>{try{verify(c);return false;}catch{return true;}}));
      if(phase==='result'){
        Object.assign(event,{actual:string(args.actual),verdict:one(args.verdict,['supported','refuted','uncertain']),
          why:string(args.why),stale_at_result:stale});
      }else{
        const [plan,result]=past;
        const decision=one(args.decision,['retain','retest','retire']);
        if(decision==='retain' && (states.get(id).invalid.length||stale||result.stale_at_result||plan.reused||plan.exposure!=='holdout'||
          result.verdict!=='supported'||result.evidence.every(c=>plan.evidence.some(p=>p.sha256===c.sha256))))
          throw Error('Retain requires current evidence, a new declared holdout and distinct supporting output');
        Object.assign(event,{decision,limits:string(args.limits),counterexample:string(args.counterexample),why:string(args.why)});
      }
    }
    db.prepare('INSERT INTO experiment_events VALUES(?,?,?,?)').run(scope,id,phase,JSON.stringify(event));
    db.exec('COMMIT');
    return event;
  } catch(error){db.exec('ROLLBACK');throw error;}
}
