import {iso,readPlan} from './store.mjs'
import {windows} from './journal.mjs'
import {annotate} from './points.mjs'
import {liveImpact} from './impacts.mjs'
import {lapsedSQL,overrideLive} from './validity.mjs'

// Preserve the observation and its date. A completed label alone cannot
// establish a source. Only inspect the short list about to be returned.
function sourceCues(db,rows){
  const ids=rows.filter(r=>['done','evidence','progress'].includes(r.kind)&&
    !r.interpretation&&!r.frame&&!r.needsReview&&Object.hasOwn(r,'source')&&
    !r.source?.trim()&&!r.output?.proof&&(!r.refs?.length||r.refs==='[]')).map(r=>r.id)
  if(!ids.length)return rows
  const pending=new Set(ids)
  for(let offset=0;offset<ids.length;offset+=64){
    const part=ids.slice(offset,offset+64)
    const links=readPlan(db,'SELECT event FROM glow_basis WHERE event IN ('+part.map(()=>'?').join(',')+')').all(...part)
    for(const {event} of links)pending.delete(event)
  }
  return rows.map(r=>pending.has(r.id)?{...r,sourceCheck:'缺少原件定位，先核实再沿用'}:r)
}

function referenceLinks(rows){
  const links=new Map()
  for(const r of rows){
    if(!r.refs?.length||r.needsReview||r.interpretation||!['note','evidence','done','progress'].includes(r.kind))continue
    const ids=typeof r.refs==='string'?JSON.parse(r.refs):r.refs
    for(const id of ids)if(id!==r.replaces){
      if(!links.has(id))links.set(id,new Set())
      links.get(id).add(r.id)
    }
  }
  return links
}

// An old ordinary citation can be entirely legitimate. It is a reason to
// check an automatic "do this next", never proof that the claim is false.
// No second, mutable truth store. Evaluate only the displayed references.
export function referenceCues(db,rows,args={}){
  rows=sourceCues(db,rows)
  const links=referenceLinks(rows)
  if(!links.size||!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE name='glow_overrides' AND type='table'").get())return rows
  const {at,known}=windows(args)
  const keys=[...links.keys()]
  const marked=new Map()
  for(let offset=0;offset<keys.length;offset+=64){
    const batch=keys.slice(offset,offset+64)
    const sources=readPlan(db,'SELECT e.id,r.id AS later,e.kind FROM events e LEFT JOIN events r ON r.replaces=e.id '+
      'AND r.effective<=? AND r.occurred<=? AND r.recorded<=? WHERE e.id IN ('+batch.map(()=>'?').join(',')+
      ') AND e.effective<=? AND e.occurred<=? AND e.recorded<=?').all(at,at,known,...batch,at,at,known)
    for(const s of annotate(db,sources,{at,known})){
      if(!(s.later||s.overriddenBy||s.expired||s.needsReview||s.partialEdit||s.kind==='withdraw'))continue
      for(const row of links.get(s.id)){
        if(!marked.has(row))marked.set(row,[])
        marked.get(row).push(s.id)
      }
    }
  }
  if(!marked.size)return rows
  return rows.map(r=>marked.has(r.id)?{...r,reviewRefs:marked.get(r.id).slice(0,4)}:r)
}

const visible=alias=>`${alias}.occurred<=s.at AND ${alias}.effective<=s.at AND ${alias}.recorded<=s.at AND ${alias}.seq<=s.seq`
// Both views use the same timestamp for effectiveness and available knowledge.
// Compare complete change identities before shaping a prompt or limiting refs.
export function changedReferencesSince(db,rows,at,seq=Number.MAX_SAFE_INTEGER){
  const links=referenceLinks(rows)
  if(!links.size)return null
  const changes=readPlan(db,`WITH RECURSIVE
    clocks(epoch,at,seq) AS (VALUES (0,?,?),(1,?,?)),
    bases(epoch,root,node) AS (
      SELECT s.epoch,e.id,e.id FROM clocks s CROSS JOIN json_each(?) j JOIN events e ON e.id=j.value
      WHERE ${visible('e')}
      UNION SELECT b.epoch,b.root,g.basis FROM bases b JOIN glow_basis g ON g.event=b.node
    ),
    fragments(epoch,root,node,event) AS (
      SELECT b.epoch,b.root,b.node,e.id FROM bases b JOIN clocks s ON s.epoch=b.epoch
      JOIN glow_parts p ON p.basis=b.node JOIN events e ON e.id=p.event WHERE ${visible('e')}
    ),
    revisions(epoch,root,base,node) AS (
      SELECT b.epoch,b.root,b.node,b.node FROM bases b
      UNION SELECT epoch,root,event,event FROM fragments
      UNION SELECT r.epoch,r.root,r.base,e.id FROM revisions r JOIN clocks s ON s.epoch=r.epoch
      JOIN events e ON e.replaces=r.node WHERE ${visible('e')}
    ),
    changes(epoch,root,node,cause,kind) AS (
      SELECT epoch,root,base,node,'replacement' FROM revisions WHERE node<>base
      UNION ALL SELECT epoch,root,node,event,'fragment' FROM fragments
      UNION ALL SELECT b.epoch,b.root,b.node,a.id,'impact' FROM bases b JOIN clocks s ON s.epoch=b.epoch
        JOIN glow_impacts i ON i.prior=b.node JOIN events a ON a.id=i.cause
        WHERE a.seq<=s.seq AND ${liveImpact.replaceAll('?','s.at')}
      UNION ALL SELECT b.epoch,b.root,b.node,v.id,'override' FROM bases b JOIN clocks s ON s.epoch=b.epoch
        JOIN glow_overrides o ON o.base=b.node JOIN events v ON v.id=o.event JOIN glow_limits vl ON vl.event=v.id
        WHERE v.seq<=s.seq AND ${overrideLive().replaceAll('?','s.at')}
      UNION ALL SELECT b.epoch,b.root,b.node,b.node,'expiry' FROM bases b JOIN clocks s ON s.epoch=b.epoch
        JOIN glow_limits l ON l.event=b.node WHERE ${lapsedSQL().replaceAll('?','s.at')}
    )
    SELECT DISTINCT root FROM (
      SELECT root,node,cause,kind FROM changes WHERE epoch=1
      EXCEPT SELECT root,node,cause,kind FROM changes WHERE epoch=0
    )`).all(at,seq,iso(),Number.MAX_SAFE_INTEGER,JSON.stringify([...links.keys()]))
  const changed=new Set(changes.map(item=>item.root))
  if(!changed.size)return null
  for(const {id:source} of rows){
    const reviewRefs=[...changed].filter(id=>links.get(id)?.has(source))
    if(reviewRefs.length)return {source,reviewRefs:reviewRefs.slice(0,4)}
  }
  return null
}
