import {annotate} from './points.mjs'
import {clip,windows} from './journal.mjs'
import {continuityOverview} from './continuity.mjs'
import {currentPortion} from './fragments.mjs'

// The human edition is a projection, never a copy of the journal. An eligible
// digest cannot be displaced by a run of machine progress messages.
const select='e.id,e.work,e.title,e.kind,e.origin,e.author,substr(e.body,1,420) AS body,substr(e.reason,1,220) AS reason,'+
  'substr(e.keep,1,180) AS keep,substr(e.next,1,220) AS next,e.source,e.refs,e.occurred,e.effective,e.replaces'
const live=' e.occurred<=? AND e.effective<=? AND e.recorded<=? AND e.kind<>\'withdraw\' AND NOT EXISTS(SELECT 1 FROM events z WHERE z.replaces=e.id AND z.occurred<=? AND z.effective<=? AND z.recorded<=?) '
const trim=r=>({id:r.id,work:r.work,title:clip(r.title,96),body:clip(r.body,240),kind:r.kind,occurred:r.occurred,origin:r.origin})
const interpret=rs=>rs.map(r=>({...r,refs:JSON.parse(r.refs)}))
function current(db,rows){return annotate(db,rows).map(currentPortion).filter(x=>!x.expired&&!x.needsReview&&x.state!=='past'&&x.output?.type!=='background')}

export function humanEdition(db,works,focus){
  const {at,known}=windows({}),times=[at,at,known,at,at,known]
  const listed=new Map(works.map(w=>[w.id,w]))
  const has=w=>listed.get(w)?.present
  const query=(table,clause,rest,n,...prefix)=>interpret(db.prepare('SELECT '+select+' FROM '+table+' WHERE '+clause+
    ' AND '+live+' ORDER BY '+rest+'e.occurred DESC,e.seq DESC LIMIT ?').all(...prefix,...times,n))
  const activeTable='glow_outputs o JOIN events e ON e.id=o.event LEFT JOIN continuity_state s ON s.work=e.work'
  const official=current(db,query(activeTable,"o.audience IN ('choice','obstacle','change','result') AND o.phase=coalesce(s.phase,1)",'CASE o.audience WHEN \'choice\' THEN 0 ELSE 1 END,',64))
    .filter(r=>has(r.work))
  const choices=official.filter(r=>r.output.type==='choice')
  const attended=continuityOverview(db,{limit:3})
  const source=db.prepare('SELECT '+select+' FROM events e WHERE e.id=? AND '+live)
  const raw=id=>source.get(id,...times)
  function quoteFor(r){
    const ids=[r.id,...r.refs].slice(0,10)
    const refs=current(db,interpret(ids.map(raw).filter(x=>x&&x.work===r.work)))
    // A reference can be an example or a preference. The label travels with
    // the excerpt so it cannot be mistaken for approval.
    const q=refs.find(x=>x.interpretation||x.kind==='quote')
    if(!q)return
    return {id:q.id,kind:q.interpretation?.kind||'quote',topic:q.interpretation?.topic,text:clip(q.interpretation?.quote||q.body,185),
      ...(q.interpretation?.reading&&{reading:q.interpretation.reading}),time:q.occurred}
  }
  function enrich(r){
    const w=listed.get(r.work)
    const doc=[r.output?.proof,r.source].filter(Boolean).map(x=>x.startsWith(w?.folder+'/')?x.slice(w.folder.length+1):x)
      .find(name=>w?.documents.includes(name))
    return {...trim(r),title:clip(r.title,80),type:r.output?.type||r.interpretation?.kind||r.kind,
      ...(r.next&&{next:r.next}),...(r.keep&&{keep:r.keep}),...(r.reason&&{reason:r.reason}),
      ...(doc&&{document:doc}),...(r.replaces&&{replaces:r.replaces}),quote:quoteFor(r)}
  }
  // Select by relevance before limiting: background progress cannot evict
  // a manual decision or another project's context, even on a fresh install.
  const sample=current(db,query('events e',"(e.origin IN ('ui','import') OR e.kind IN ('goal','decision','change')) AND NOT EXISTS(SELECT 1 FROM glow_outputs o WHERE o.event=e.id)",'',70))
  const supplement=sample.filter(r=>has(r.work)&&!r.output&&!r.frame&&
    (r.interpretation?['position','keep','goal','pause'].includes(r.interpretation.lane):
      r.origin==='ui'||['goal','change','decision'].includes(r.kind)))
  const isFocus=r=>focus&&(r.work===focus||listed.get(r.work)?.parent===focus)
  const chosen=official.filter(r=>r.output.type!=='obstacle')
  const shortList=[]
  const include=r=>{if(!shortList.some(other=>other.id===r.id)&&shortList.length<7)shortList.push(r)}
  choices.forEach(include)
  if(focus){
    chosen.filter(isFocus).forEach(include)
    if(!shortList.some(isFocus))supplement.filter(isFocus).slice(0,1).forEach(include)
  }
  chosen.forEach(include)
  if(!shortList.length){
    const movement=sample.find(r=>r.kind==='change'&&!r.output&&!r.frame&&!r.interpretation&&has(r.work))
    if(movement)include(movement)
    supplement.forEach(include)
  }
  const picked=shortList.map(enrich)
  const filled=new Set(shortList.map(r=>r.work))
  const others=[]
  const recent=sample.filter(r=>!r.frame&&!r.interpretation&&!r.output&&['ui','import'].includes(r.origin)&&!['quote','idea'].includes(r.kind))
  const inherited=recent.filter(r=>r.origin==='ui'||r.kind!=='evidence'||listed.get(r.work)?.scope)
  for(const r of [...chosen,...inherited]){
    if(filled.has(r.work)||r.work==='inbox'||!has(r.work)||others.length>=4)continue
    others.push(trim(r));filled.add(r.work)
  }
  const ref=db.prepare('SELECT '+select+' FROM events e WHERE e.id=?')
  const edits=query('events e',"e.replaces IS NOT NULL AND e.kind IN ('hold','reject','change','decision')",'',32)
  const pivots=[]
  for(const r of current(db,edits)){
    if(!has(r.work))continue
    const old=ref.get(r.replaces)
    if(!old||old.work!==r.work)continue
    pivots.push({...trim(r),before:trim(old),keep:r.keep,reason:r.reason,quote:quoteFor(r),interpretation:r.interpretation})
    if(pivots.length>=6)break
  }
  const one=listed.get(shortList[0]?.work)||listed.get(focus)
  const lenses={}
  for(const work of new Set([one?.id,...shortList.map(r=>r.work)].filter(Boolean))){
    const focusPoints=current(db,query('glow_points p JOIN events e ON e.id=p.event','p.work=?','',48,work))
    const unique=new Set(),lens=[]
    for(const r of focusPoints){
      const p=r.interpretation
      if(!p||unique.has(p.topic+'/'+p.lane))continue
      unique.add(p.topic+'/'+p.lane)
      lens.push({id:r.id,work,...p})
    }
    lenses[work]=lens
  }
  const obstacles=official.filter(r=>r.output.type==='obstacle').map(enrich)
  return {picked,others,pivots,lenses,decisions:choices.length,obstacles,
    attention:{urgent:attended.urgent.map(r=>({id:r.id,work:r.work,title:r.title,impact:r.impact})),review:attended.counts.review},
    ...(one&&{work:one.id})}
}
