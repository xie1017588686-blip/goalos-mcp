// A lease reserves one due round. It never starts research or changes the six-hour clock.
// Only explicit writes install this table. Legacy reads and manual completions need no migration.
import {check,digest,iso,readPlan,tx,uid} from './store.mjs'
import {lastSeq} from './journal.mjs'
import {takeSnapshot} from './brief.mjs'

export const roundInterval=6*3600000
const duration=30*60000
const positive={type:'integer',minimum:1}
export const roundRunArgs={
  work:{type:'string',description:'已经完成过例行研究的工作编号'},
  expected:{type:'integer',minimum:0},generation:positive,phase:positive,round:positive,
  action:{type:'string',enum:['start','renew','release']},
  request:{type:'string',description:'每次操作用不同的英文短编号，重试沿用原编号和参数'},
  lease:{type:'string',description:'续期和放回时须给出开工返回的 lease，期限为三十分钟'}
}
export const roundRunRequired=Object.keys(roundRunArgs).filter(k=>k!=='lease')
const installed=(db,name)=>!!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
const validThread=ctx=>!ctx.child&&typeof ctx.thread==='string'&&/^[a-f0-9]{24}$/.test(ctx.thread)
const principal=ctx=>ctx?.origin==='mcp'&&validThread(ctx)
const clockQuery=`SELECT w.id AS work,s.generation,s.phase,r.n+1 AS round,r.finished FROM works w
  JOIN continuity_state s ON s.work=w.id JOIN glow_research_rounds r ON r.work=w.id
  WHERE w.present=1 AND w.id!='inbox' AND s.owner=?
    AND (w.parent IS NULL OR EXISTS(SELECT 1 FROM works p WHERE p.id=w.parent AND p.present=1 AND p.category='project'))`
function scopeFor(db,work,ctx){
  if(!principal(ctx)||typeof work!=='string'||!work||work==='inbox'||
      !installed(db,'glow_research_rounds')||!installed(db,'continuity_state'))return null
  return readPlan(db,clockQuery+' AND w.id=? ORDER BY r.n DESC LIMIT 1').get(ctx.thread,work)
}
// An older process can still share the journal after switching versions. Its
// INSERT must roll back the preceding evidence and clues too. A deferred FK
// prevents committing a permit without the corresponding completed round.
const latestUnreleased=`x.seq=(SELECT max(y.seq) FROM glow_round_runs y WHERE y.work=x.work AND y.round=x.round)
  AND x.action<>'release'`
export function roundBlockers(db){
  return takeSnapshot(db,()=>{
    if(!installed(db,'glow_round_runs'))return []
    return readPlan(db,`SELECT x.work,x.round,x.expires FROM glow_round_runs x WHERE ${latestUnreleased}
      AND NOT EXISTS(SELECT 1 FROM glow_research_rounds r WHERE r.work=x.work AND r.n=x.round)
      ORDER BY x.work,x.round`).all().map(({work,round,expires})=>({work,round,expiresAt:iso(expires)}))
  })
}
function setup(db){
  db.exec(`CREATE TABLE IF NOT EXISTS glow_round_runs(
    seq INTEGER PRIMARY KEY,work TEXT NOT NULL REFERENCES works(id),generation INTEGER NOT NULL,
    phase INTEGER NOT NULL,round INTEGER NOT NULL,request TEXT NOT NULL,fingerprint TEXT NOT NULL,
    action TEXT NOT NULL,lease TEXT NOT NULL,expires INTEGER NOT NULL,UNIQUE(work,request)
  );
  CREATE INDEX IF NOT EXISTS glow_round_runs_latest ON glow_round_runs(work,round,seq DESC);
  CREATE TABLE IF NOT EXISTS glow_round_closures(
    work TEXT NOT NULL,round INTEGER NOT NULL,run INTEGER NOT NULL REFERENCES glow_round_runs(seq),
    event TEXT NOT NULL REFERENCES events(id),PRIMARY KEY(work,round),
    FOREIGN KEY(work,round) REFERENCES glow_research_rounds(work,n) DEFERRABLE INITIALLY DEFERRED
  );
  CREATE TRIGGER IF NOT EXISTS glow_guard_reserved_round BEFORE INSERT ON glow_research_rounds
  WHEN EXISTS(SELECT 1 FROM glow_round_runs x
    WHERE x.work=NEW.work AND x.round=NEW.n AND ${latestUnreleased}
      AND NOT EXISTS(SELECT 1 FROM glow_round_closures c
        WHERE c.work=x.work AND c.round=x.round AND c.run=x.seq AND c.event=NEW.event))
  BEGIN
    SELECT RAISE(ROLLBACK,'本轮已保留，请用当前版本核对开工凭据后结轮');
  END;`)
}
// Look up the round before checking who held it. A timeout or a change of owner
// invalidates the ticket, but only an explicit release restores manual closing.
function reservation(db,{work,generation,phase,round},now){
  if(!installed(db,'glow_round_runs'))return {}
  const last=readPlan(db,`SELECT seq,generation,phase,action,lease,expires FROM glow_round_runs
    WHERE work=? AND round=? ORDER BY seq DESC LIMIT 1`).get(work,round)
  if(!last||last.action==='release')return {}
  if(last.generation!==generation||last.phase!==phase||last.expires<=now)return {restartRequired:true}
  return {held:last}
}
function summary(scope,next,held){
  return {work:scope.work,round:scope.round,nextAt:iso(next),trigger:'manual',
    ...(held?{state:'running',expiresAt:iso(held.expires)}:{state:'due'})}
}
function clockView(db,scope,now){
  const next=Date.parse(scope.finished)+roundInterval
  if(!Number.isFinite(next))return null
  if(now<next)return {work:scope.work,round:scope.round,nextAt:iso(next),state:'waiting'}
  const {held,restartRequired}=reservation(db,scope,now)
  const {trigger,...tick}=summary(scope,next,held)
  if(restartRequired)tick.restartRequired=true
  return tick
}
export function roundSchedules(db,ctx,now=Date.now()){
  if(!['hook','mcp'].includes(ctx?.origin)||!validThread(ctx))return []
  return takeSnapshot(db,()=>{
    if(!installed(db,'glow_research_rounds')||!installed(db,'continuity_state'))return []
    const rows=readPlan(db,clockQuery+` AND r.n=(SELECT max(h.n) FROM glow_research_rounds h WHERE h.work=r.work)
      ORDER BY r.finished,r.work`).all(ctx.thread)
    return rows.map(scope=>clockView(db,scope,now)).filter(Boolean)
  })
}
export function roundDue(db,work,ctx,now=Date.now()){
  return takeSnapshot(db,()=>{
    const scope=scopeFor(db,work,ctx)
    const tick=scope&&clockView(db,scope,now)
    return tick&&tick.state!=='waiting'?{...tick,trigger:'manual'}:null
  })
}
export function checkRoundLease(db,scope,args,now){
  const {held,restartRequired}=reservation(db,scope,now)
  check(!restartRequired,'原开工凭据已失效，请重新开工后再结轮',409)
  if(held||Object.hasOwn(args,'lease'))
    check(held&&held.lease===args.lease,'开工凭据缺失、失效或不匹配，请重新核对本轮',409)
  return held?.seq
}
export function roundRun(db,args,ctx,clock){
  check(principal(ctx),'仅当前会话负责人可安排本轮',403)
  check(args&&typeof args==='object'&&!Array.isArray(args)&&
    Object.keys(args).every(k=>Object.hasOwn(roundRunArgs,k))&&roundRunRequired.every(k=>Object.hasOwn(args,k))&&
    roundRunArgs.action.enum.includes(args.action)&&typeof args.request==='string'&&/^[a-z0-9][a-z0-9._-]{0,70}$/i.test(args.request)&&
    ['expected','generation','phase','round'].every(k=>Number.isSafeInteger(args[k])&&args[k]>=roundRunArgs[k].minimum),
    '请提供本轮版本、操作及稳定的英文短编号')
  const {work,action,request,generation,phase,round}=args
  check(action==='start'?!Object.hasOwn(args,'lease'):typeof args.lease==='string'&&/^run_[0-9a-f]{32}$/.test(args.lease),
    '仅续期和放回需要原开工凭据')
  const hash=digest(JSON.stringify([generation,phase,round,args.expected,action,args.lease??null]))
  return tx(db,()=>{
    const now=clock??Date.now(),scope=scopeFor(db,work,ctx)
    check(scope&&scope.generation===generation&&scope.phase===phase&&scope.round===round,
      '请确认原工作已有研究记录，且负责人、阶段和轮次仍然有效',409)
    const next=Date.parse(scope.finished)+roundInterval
    check(now>=next,'距上次结束不足六小时',409)
    setup(db)
    const {held}=reservation(db,scope,now)
    const old=readPlan(db,'SELECT fingerprint,lease FROM glow_round_runs WHERE work=? AND request=?').get(work,request)
    if(old){
      check(old.fingerprint===hash,'同一编号的数据发生变化',409)
      if(action==='release')return {...summary(scope,next,null),state:'released',repeated:true,
        ...(held&&{current:summary(scope,next,held)})}
      check(held&&held.lease===old.lease,'这次开工已失效，请用新编号重新核对',409)
      return {...summary(scope,next,held),lease:held.lease,repeated:true}
    }
    check(lastSeq(db,work)===args.expected,'工作进展已变化，请重新读取',409)
    if(action==='start')check(!held,'本轮已经开工，请勿重复开始',409)
    else check(held&&held.lease===args.lease,'开工凭据失效或不匹配，请重新核对本轮',409)
    const lease=held?.lease??uid('run'),expires=action==='release'?now:now+duration
    db.prepare(`INSERT INTO glow_round_runs(work,generation,phase,round,request,fingerprint,action,lease,expires)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(work,generation,phase,round,request,hash,action,lease,expires)
    if(action==='release')return {...summary(scope,next,null),state:'released'}
    return {...summary(scope,next,{expires}),lease}
  })
}
