import {readPlan} from './store.mjs'
import {check,tx,iso} from './store.mjs'
import {remember,windows,clip} from './journal.mjs'
import {limitClock,lapsedSQL} from './validity.mjs'

// The reason for suspending an earlier instruction is evaluated as of the
// same two clocks as the instruction. Keep uncertain corrections for review.
// Only expiry or an explicit withdrawal releases this particular reason.
export const liveImpact='a.effective<=? AND a.occurred<=? AND a.recorded<=? '+
  'AND NOT EXISTS(SELECT 1 FROM glow_limits il WHERE il.event=a.id AND '+lapsedSQL('il')+') '+
  "AND NOT EXISTS(SELECT 1 FROM events iw WHERE iw.replaces=a.id AND iw.kind='withdraw' AND iw.effective<=? AND iw.occurred<=? AND iw.recorded<=?)"
export const impactClock=(at,known)=>[at,at,known,...limitClock(at,known),at,at,known]

// A new fact can invalidate several instructions without editing any of them.
// Conversely, several tentative alternatives can close against one decision.
export function ensureImpacts(db){
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_impacts' AND type='table'").get())return
  tx(db,()=>db.exec('CREATE TABLE IF NOT EXISTS glow_impacts(prior TEXT NOT NULL REFERENCES events(id),cause TEXT NOT NULL REFERENCES events(id),work TEXT NOT NULL REFERENCES works(id),PRIMARY KEY(prior,cause));'+
    'CREATE INDEX IF NOT EXISTS glow_impact_work ON glow_impacts(work);'))
}
export function relations(args){
  const read=k=>{
    const values=args[k]??[]
    check(Array.isArray(values)&&values.length<=8&&values.every(x=>typeof x==='string'&&/^e_[a-f0-9]{32}$/.test(x)),'请指定同一工作下最多八个相关记录')
    return [...new Set(values)]
  }
  const settles=read('settles'),affects=read('affects')
  check(!affects.some(id=>settles.includes(id)),'同一项不能同时标为已解决和待复核')
  return {settles,affects}
}
export function includesBasis(db,items,id){
  return !!readPlan(db,'WITH RECURSIVE deps(id) AS (SELECT value FROM json_each(?) '+
    'UNION SELECT b.basis FROM glow_basis b JOIN deps d ON d.id=b.event) SELECT 1 FROM deps WHERE id=?')
    .get(JSON.stringify(items),id)
}
export function relate(db,args,change,ctx){
  if(!args.affects?.length&&!args.settles?.length)return
  const {settles,affects}=relations(args)
  const event=db.prepare('SELECT * FROM events WHERE id=?').get(change)
  check(!ctx.child&&['local','mcp','ui'].includes(ctx.origin)&&
    ['decision','change','reject','evidence','done','goal','hold','progress'].includes(event.kind),'只有本轮有效判断或实质进展能调整旧项的适用性')
  check(event.effective<=iso(),'未来安排不能提前结清现有事项')
  const lookup=db.prepare('SELECT e.*,p.topic,p.lane FROM events e LEFT JOIN glow_points p ON p.event=e.id WHERE e.work=? AND e.id=?')
  for(const id of [...settles,...affects]){
    if(id===event.replaces)continue
    const old=lookup.get(event.work,id)
    check(old&&old.seq<event.seq&&old.kind!=='withdraw'&&old.effective<=event.effective&&old.occurred<=event.occurred,
      '影响范围只限本工作中已经存在的有效旧项',409)
    const newer=db.prepare('SELECT id,kind,refs FROM events WHERE replaces=?').get(id)
    if(newer?.kind==='withdraw'&&JSON.parse(newer.refs).includes(change)&&settles.includes(id))continue
    check(!newer,'有新的判断，先核对再处理旧项',409)
    if(settles.includes(id)){
      check(old.origin!=='ui'&&(old.lane==='reference'||old.lane==='request'||(!old.lane&&['idea','review'].includes(old.kind))),
        '只能结清先前的备选、提问或等待。既定判断改一项用 target，事实变化用 affects。',409)
      remember(db,{work:event.work,kind:'withdraw',title:clip('已有后续 · '+(old.topic||old.title),135),
        reason:'先前问题、备选或等待已由后续记录处理。',replaces:id,source:event.source,
        occurred:event.occurred,refs:[change],request:'closed-'+change+'-'+id},ctx.origin)
    }else{
      check(!includesBasis(db,[change],id),'同一个结论不能一边依赖该项，一边标记它失效')
      db.prepare('INSERT OR IGNORE INTO glow_impacts VALUES(?,?,?)').run(id,change,event.work)
    }
  }
}
export function impacted(db,work,args){
  const {at,known}=windows(args)
  const rows=readPlan(db,'SELECT i.prior AS id,i.cause,p.title,p.kind,p.body,a.title AS why FROM glow_impacts i JOIN events a ON a.id=i.cause JOIN events p ON p.id=i.prior '+
    'WHERE i.work=? AND '+liveImpact+' '+
    'AND NOT EXISTS(SELECT 1 FROM events s WHERE s.replaces=p.id AND s.effective<=? AND s.occurred<=? AND s.recorded<=?) '+
    'ORDER BY a.seq DESC').all(work,...impactClock(at,known),at,at,known)
  const affected=new Map()
  for(const r of rows){
    const first=affected.get(r.id)
    if(!first)affected.set(r.id,r)
    else (first.also||=[]).push({cause:r.cause,why:r.why})
  }
  return [...affected.values()]
}
