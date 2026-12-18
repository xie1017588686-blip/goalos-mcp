import { resourceSignal } from './resources.mjs';
// One thread per observation. A ruling records a controller's claim, never
// permission, a publish action, an automatic fix, or a source of task policy.
import { randomUUID } from 'node:crypto';
import { trialFeedback } from './trial.mjs';

const exists = db => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_feedback'").get();
const settled = new Set(['dismissed','resolved']);
function text(value) {
  if (typeof value!=='string' || !value.trim() || value.length>1200) throw Error('Expected 1–1200 characters.');
  return value.trim();
}
function current(db, scope, id) {
  if (!exists(db)) return null;
  const row=db.prepare('SELECT body FROM task_feedback WHERE scope=? AND id=? ORDER BY revision DESC LIMIT 1').get(scope,id);
  return row ? JSON.parse(row.body) : null;
}

function materialize(record, state, db, scope) {
  const signal=record.revisit_resource && resourceSignal(db,scope,record.revisit_resource);
  const due=record.verdict==='deferred' && (Date.parse(record.revisit_at)<=Date.now() ||
    (signal?.outcome==='worked' && signal.seq>record.after_seq));
  const stale=record.version!==state.version || record.status!==state.status ||
    record.context!==state.context || record.evidence.some(e=>state.digest(e.document)!==e.sha256);
  return {...record,...(due && {revisit_due:true}),stale,open:stale || !settled.has(record.verdict)};
}

function latest(db,scope,state) {
  if (!exists(db)) return [];
  const priority=row=>!row.open?3:row.stale||row.revisit_due?0:row.verdict==='deferred'?2:1;
  return db.prepare(`SELECT body FROM task_feedback f WHERE scope=? AND NOT EXISTS
    (SELECT 1 FROM task_feedback n WHERE n.scope=f.scope AND n.id=f.id AND n.revision>f.revision)
    ORDER BY rowid DESC`).all(scope).map(row=>materialize(JSON.parse(row.body),state,db,scope))
    .sort((a,b)=>priority(a)-priority(b));
}
export function feedbackSummary(db,scope,state) {
  if (!exists(db)) return null;
  const rows=latest(db,scope,state());
  if (!rows.length) return null;
  return {total:rows.length,open:rows.filter(r=>r.open).length,
    deferred:rows.filter(r=>!r.stale && !r.revisit_due && r.verdict==='deferred').length,stale:rows.filter(r=>r.stale).length,
    items:rows.slice(0,3).map(({id,revision,observation,verdict,reason,stale,revisit_due})=>
      ({id,revision,observation,verdict,reason,stale,...(revisit_due&&{revisit_due})}))};
}

export function readThreads(db,{scope,id,offset=0,limit=10},state) {
  if (!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>30)
    throw Error('Invalid page bounds.');
  let rows;
  if (id!==undefined) {
    const top=current(db,scope,id);
    if (!top) throw Error('No such feedback in this task.');
    rows=db.prepare('SELECT body FROM task_feedback WHERE scope=? AND id=? ORDER BY revision DESC LIMIT ? OFFSET ?')
      .all(scope,id,limit+1,offset).map(r=>materialize(JSON.parse(r.body),state,db,scope));
  } else rows=latest(db,scope,state).slice(offset,offset+limit+1);
  return {scope,items:rows.slice(0,limit),next_offset:rows.length>limit?offset+limit:null};
}

// The host-only trial path can supply a verified receipt. MCP takes neither
// storage paths nor client assertions of receipt identity.
export function appendFeedback(db,args,resolveState,trial) {
  const {scope,controller_id,id=randomUUID(),expected_revision,verdict='open',evidence}=args;
  if (typeof id!=='string' || !Number.isSafeInteger(expected_revision) || expected_revision<0 ||
      (args.id===undefined)!==(expected_revision===0)) throw Error('New observations start at 0 without id. Updates need id and prior revision.');
  if (!['open','dismissed','adopted','resolved','deferred'].includes(verdict))
    throw Error('Invalid feedback verdict.');
  if (expected_revision && (args.observation!==undefined || trial)) throw Error('Original observations are immutable.');
  let report;
  if (trial) {
    const {id:submission,receipt,store}=trial;
    if (verdict!=='open' || args.observation!==undefined) throw Error('Import observations before judging them.');
    const result=trialFeedback({store,id:submission,receipt});
    if(result.status!=='blocked') throw Error('Only a recorded problem can open a trial issue.');
    report={submission,receipt,evidence:result.evidence,observation:result.observation};
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const state=resolveState();
    db.exec(`CREATE TABLE IF NOT EXISTS task_feedback(
      scope TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,receipt TEXT,
      body TEXT NOT NULL,PRIMARY KEY(scope,id,revision),UNIQUE(scope,receipt))`);
    const prior=current(db,scope,id);
    if ((prior?.revision??0)!==expected_revision) throw Error('Feedback changed or missing. Check feedback_read.');
    const observation=prior?.observation ?? report?.observation ?? text(args.observation);
    const reason=verdict==='open' && args.reason===undefined ? '' : text(args.reason);
    if (!Array.isArray(evidence)||!evidence.length||evidence.length>8) throw Error('Cite 1–8 originals.');
    const checked=evidence.map(state.check);
    if (report) state.verifyTrial(trial,checked);
    const origin=prior?.trial ?? (report && {submission:report.submission,receipt:report.receipt,evidence:report.evidence});
    const record={id,revision:expected_revision+1,controller_id,created_at:new Date().toISOString(),
      version:state.version,status:state.status,context:state.context,observation,verdict,reason,
      evidence:checked,...(origin && {trial:origin})};
    if(args.revisit_at!==undefined||args.revisit_resource!==undefined) {
      if(verdict!=='deferred') throw Error('Revisit triggers are for deferred feedback');
      if(args.revisit_at!==undefined) {
        const at=text(args.revisit_at);
        if(!/(Z|[+-]\d\d:\d\d)$/.test(at)||!Number.isFinite(Date.parse(at))) throw Error('Use a timezone-aware timestamp');
        record.revisit_at=new Date(at).toISOString();
      }
      if(args.revisit_resource!==undefined) {
        const key=text(args.revisit_resource);
        if(!db.prepare('SELECT 1 FROM resource_catalog WHERE scope=? AND id=? AND retired_at IS NULL').get(scope,key))
          throw Error('Expected a registered resource owned by the task');
        record.revisit_resource=key;
        record.after_seq=db.prepare('SELECT coalesce(max(seq),0) seq FROM resource_observations').get().seq;
      }
    }
    db.prepare('INSERT INTO task_feedback(scope,id,revision,receipt,body) VALUES(?,?,?,?,?)')
      .run(scope,id,record.revision,report?.receipt??null,JSON.stringify(record));
    db.exec('COMMIT');
    return {scope,...record};
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
