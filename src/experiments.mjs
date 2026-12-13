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
export function experimentCounts(db,scope) {
  if(!present(db)) return {};
  const {attempts,results,reviewed,refuted}=db.prepare(`SELECT count(*) attempts,
    count(r.body) results,count(v.body) reviewed,
    sum(json_extract(r.body,'$.verdict')='refuted') refuted
    FROM experiment_events p
    LEFT JOIN experiment_events r ON r.scope=p.scope AND r.id=p.id AND r.phase='result'
    LEFT JOIN experiment_events v ON v.scope=p.scope AND v.id=p.id AND v.phase='review'
    WHERE p.scope=? AND p.phase='plan'`).get(scope);
  return attempts?{experiments:{attempts,pending_results:attempts-results,pending_reviews:results-reviewed,
    refuted:refuted||0,more:'experiment_read'}}:{};
}
export function experimentLog(db,{scope,id,before},verify) {
  if(!present(db)) return {items:[]};
  if(before!==undefined && (!Number.isSafeInteger(before)||before<1)) throw Error('Invalid cursor');
  const rows=db.prepare(`SELECT rowid AS cursor,body FROM experiment_events
    WHERE scope=? AND (? IS NULL OR id=?) AND rowid<? ORDER BY rowid DESC LIMIT 11`)
    .all(scope,id??null,id??null,before??Number.MAX_SAFE_INTEGER);
  const items=rows.slice(0,10).map(({cursor,body})=>{
    const event=JSON.parse(body);
    const stale=event.evidence.some(c=>{try{verify(c);return false;}catch{return true;}});
    return {cursor,...event,stale};
  });
  return {...experimentCounts(db,scope),items,...(rows.length>10 && {before:items.at(-1).cursor})};
}
export function appendExperiment(db,args,authorize) {
  const {scope,controller_id,phase,id,evidence}=args;
  string(id,100);string(scope);string(controller_id);
  if(id!==id.trim()) throw Error('Use exact id');
  one(phase,['plan','result','review']);
  if(!Array.isArray(evidence)||!evidence.length||evidence.length>4) throw Error('Cite 1 to 4 originals');
  db.exec('BEGIN IMMEDIATE');
  try {
    const verify=authorize();
    const cited=evidence.map(verify);
    db.exec(`CREATE TABLE IF NOT EXISTS experiment_events(
      scope TEXT NOT NULL,id TEXT NOT NULL,phase TEXT NOT NULL,body TEXT NOT NULL,
      UNIQUE(scope,id,phase))`);
    const past=db.prepare('SELECT body FROM experiment_events WHERE scope=? AND id=? ORDER BY rowid').all(scope,id).map(x=>JSON.parse(x.body));
    if(phase!==['plan','result','review'][past.length]) throw Error('Expected next phase or a new attempt id');
    const event={id,phase,controller_id,at:new Date().toISOString(),evidence:cited};
    if(phase==='plan') {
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
        if(decision==='retain' && (stale||result.stale_at_result||plan.reused||plan.exposure!=='holdout'||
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
