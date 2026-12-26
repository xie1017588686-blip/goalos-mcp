// Only compact repeated derivatives with the same proven supersession.
// No text similarity, age threshold or cross-work inference. Re-read only
// shortlisted IDs, using the full saved fingerprint, not a clipped preview.
import {readPlan} from './store.mjs'
import {localDay} from './validity.mjs'

export function reviewPointers(db,rows){
  const candidates=rows.filter(r=>r.needsReview&&!r.interpretation&&!r.frame&&!r.output&&!r.partialEdit&&!r.partialOf&&
    !r.replacedBy&&!r.replaces&&!r.expired&&!r.overriddenBy&&['evidence','progress','note','done'].includes(r.kind)&&
    r.changedBasis?.length===1&&r.changedBasis[0].after&&r.changedBasis[0].before!==r.id)
  if(candidates.length<2)return rows
  const data=candidates.map(r=>[r.id,r.changedBasis[0].before,r.changedBasis[0].after])
  const keys=new Map(readPlan(db,`SELECT e.id,e.fingerprint,e.occurred,e.effective,e.work,
      (SELECT json_group_array(basis ORDER BY basis) FROM glow_basis WHERE event=e.id) AS bases
    FROM json_each(?) j JOIN events e ON e.id=j.value->>0
    JOIN events n ON n.id=j.value->>2 AND n.replaces=j.value->>1 AND n.work=e.work
    WHERE e.seq<n.seq AND e.occurred<=n.occurred AND e.recorded<=n.recorded
      AND NOT EXISTS(SELECT 1 FROM glow_impacts WHERE work=e.work AND (prior=e.id OR cause=e.id))`)
    .all(JSON.stringify(data)).map(r=>[r.id,JSON.stringify([r.work,r.fingerprint,r.bases,localDay(r.occurred),localDay(r.effective)])]))
  const seen=new Map(),live=[]
  for(const r of rows){
    const key=keys.get(r.id)
    if(!key){live.push(r);continue}
    const group=seen.get(key)
    if(!group)seen.set(key,{...r,copies:1})
    else group.copies++
  }
  if(![...seen.values()].some(r=>r.copies>1))return rows
  return live.concat([...seen.values()].filter(r=>r.copies===1),[...seen.values()].filter(r=>r.copies>1))
}
export function reviewPointer(r){
  return {id:r.id,kind:r.kind,time:r.occurred,needsReview:true,applicability:'review',changedBasis:r.changedBasis,
    pointer:true,title:'旧结论 · '+r.copies+' 条',copies:r.copies,next:'open_record',note:'同一依据已被替换。重复旧结论仅供复盘，先核新版。'}
}

// Keep qualifications together. Omitting an incomplete clause and giving
// a stable locator avoids promoting the start of a prohibition to permission.
export const needsOriginal=(r,n,reason,keep)=>['goal','reject','hold','decision','change'].includes(r.kind)&&
  (r.body?.length>n||r.reason?.length>reason||r.keep?.length>keep)
