import {readPlan} from './store.mjs'
// Local phase and civil-day boundaries for an explicit pause. These only
// restrict work. Expiry never grants permission to do anything.
const fixedDate=8*60*60*1000
export const localDay=when=>new Date(Date.parse(when)+fixedDate).toISOString().slice(0,10)
export function rememberLimit(db,id,work,when,scope){
  const phase=db.prepare('SELECT phase FROM continuity_state WHERE work=?').get(work)?.phase||1
  const until=scope==='day'?new Date(Date.parse(localDay(when)+'T00:00:00+08:00')+86400000).toISOString():''
  db.prepare('INSERT INTO glow_limits(event,work,phase,until) VALUES(?,?,?,?)').run(id,work,phase,until)
}
export function labelLimit(r){
  if(!r.phase)return
  return r.until?{phase:r.phase,until:r.until,label:localDay(new Date(Date.parse(r.until)-1).toISOString())+' 当天有效'}:
    {phase:r.phase,label:'仅当前阶段有效'}
}
// The latest visible phase change is an event too. Do not discard a caution
// for a prior historical reading just because the physical clock advanced.
export const lapsedSQL=(alias='l')=>'('+alias+".until<>'' AND "+alias+'.until<=? OR EXISTS(SELECT 1 FROM continuity_actions pca WHERE pca.work='+alias+
  ".work AND pca.kind='phase' AND pca.phase>"+alias+'.phase AND pca.occurred<=?))'
export const limitClock=(at,known)=>[at,at<known?at:known]

// A temporary exception has a lifetime and an explicit baseline. It never
// destroys the baseline's revision chain. The same clock is used for a
// historical replay and for current reads after the day/phase has ended.
export function ensureOverrides(db){
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_overrides' AND type='table'").get())return
  db.exec('CREATE TABLE IF NOT EXISTS glow_overrides(event TEXT PRIMARY KEY REFERENCES glow_limits(event),work TEXT NOT NULL REFERENCES works(id),base TEXT NOT NULL REFERENCES events(id));'+
    'CREATE INDEX IF NOT EXISTS glow_overrides_base ON glow_overrides(base);'+
    'CREATE INDEX IF NOT EXISTS glow_overrides_work ON glow_overrides(work);')
}
export const overrideLive=()=> 'v.effective<=? AND v.occurred<=? AND v.recorded<=? AND NOT '+lapsedSQL('vl')+
  ' AND NOT EXISTS(SELECT 1 FROM events vr WHERE vr.replaces IN (o.event,o.base) AND vr.effective<=? AND vr.occurred<=? AND vr.recorded<=?)'
export const overrideClock=(at,known)=>[at,at,known,...limitClock(at,known),at,at,known]
export function localOverrides(db,work,at,known){
  const row=readPlan(db,'SELECT o.base,o.event FROM glow_overrides o JOIN events v ON v.id=o.event JOIN glow_limits vl ON vl.event=o.event WHERE o.work=? AND '+overrideLive())
  return new Map(row.all(work,...overrideClock(at,known)).map(r=>[r.base,r.event]))
}
export function scopeEdge(db,prior,p){
  // A day inside a phase is an exception to that phase. A durable change
  // made while either is showing must retire only the overlays it crosses.
  const depth={standing:0,phase:1,day:2}[p.validFor]
  const read=db.prepare('SELECT l.until,o.base FROM glow_limits l LEFT JOIN glow_overrides o ON o.event=l.event WHERE l.event=?')
  let id=prior.id
  const retired=[]
  for(let level=2;level>=0;level--){
    const row=read.get(id)
    const rank=!row?0:row.until?2:1
    if(rank<depth)return {temporaryFor:id,retired}
    if(rank===depth||!row?.base)return {replaces:id,...(row?.base&&{temporaryFor:row.base}),retired}
    retired.push(id)
    id=row.base
  }
  return {issue:'期限关系有冲突，请重新核对现行版本'}
}
