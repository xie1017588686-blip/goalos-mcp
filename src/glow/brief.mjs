import {readPlan} from './store.mjs'
import {impacted} from './impacts.mjs'
import {contextFor} from './context.mjs'
import {check} from './store.mjs'
import {carried,recentChecks} from './accounting.mjs'
import {localOverrides} from './validity.mjs'
import {getWork, timeline, clip, lastSeq, findEvents, windows} from './journal.mjs'
import {practiceCheckpoint,pendingPractice} from './practice.mjs'
import {pointsFor, annotate} from './points.mjs'
import {currentPortion} from './fragments.mjs'
import {continuity} from './continuity.mjs'

const trimItem=r=>({
  id:r.id,kind:r.kind,title:r.title,origin:r.origin,time:r.occurred,
  ...(r.author&&{author:r.author}),...(r.body&&{body:clip(r.body,190)}),
  ...(r.reason&&{reason:clip(r.reason,135)}),...(r.keep&&{keep:clip(r.keep,122)}),
  ...(r.next&&{next:clip(r.next,145)}),...(r.source&&{source:clip(r.source,230)}),
  ...(r.refs?.length&&{refs:r.refs.slice(0,4)}),...(r.replaces&&{replaces:r.replaces}),
  ...(r.needsReview&&{needsReview:true,changedBasis:r.changedBasis})
})
const shapeArrival=row=>({id:row.id,category:row.category,title:row.title,
  ...(row.impact&&{impact:clip(row.impact,110)}),...(row.summary&&{summary:clip(row.summary,140)}),
  ...(row.evidence&&{evidence:clip(row.evidence,140)}),resolutionVersion:row.resolutionVersion})
export function routeDigest(db,work,ctx,limit=3){
  const r=continuity(db,'inspect',{work,limit},ctx)
  return {owner:r.owner,phase:r.phase,phaseLabel:r.phaseLabel,generation:r.generation,
    pending:r.pending,counts:r.counts,urgent:r.urgent.map(shapeArrival),review:r.review.map(shapeArrival),
    ...(r.pending&&{jobs:r.pendingJobs.map(x=>({title:x.title,awaited:x.awaited,status:x.status}))})}
}
function currentPlan(db,work,phase){
  const now=new Date().toISOString()
  const item=readPlan(db,'SELECT f.event,e.occurred FROM glow_frames f JOIN events e ON f.event=e.id WHERE f.work=? AND f.phase=? AND e.effective<=? AND e.occurred<=? AND NOT EXISTS(SELECT 1 FROM events x WHERE x.replaces=e.id AND x.effective<=? AND x.occurred<=?) ORDER BY e.seq DESC LIMIT 1')
    .get(work,phase,now,now,now,now)
  if(!item)return
  const [tag]=annotate(db,[{id:item.event}])
  return tag.needsReview?{id:item.event,status:'recheck',changedBasis:tag.changedBasis}:
    {id:item.event,status:'assistant',time:item.occurred,...tag.frame}
}
export function brief(db,args,ctx={}){
  const w=getWork(db,args.work),work=w.id
  const asOf={work,at:args.at,known:args.known,active:true}
  const inferred=args.budget?Math.max(2,Math.min(16,Math.floor(args.budget/520))):9
  const limit=Math.min(30,Math.max(2,Number(args.limit)||inferred))
  const relevant=pointsFor(db,work,{...asOf,query:args.query,limit})
  const read=(kind,n=4)=>timeline(db,{...asOf,kind,limit:n}).items
  // A stream of machine observations must not crowd out the goal or verdict.
  const selected=new Map()
  for(const kind of ['goal','decision','change','reject','hold','done','review','progress','evidence'])
    for(const r of read(kind,kind==='goal'?2:5))selected.set(r.id,r)
  // Request-specific retrieval must search past the recent-per-kind shortlist.
  // Do not let a match from an old phase become the current plan.
  const hits=args.query?.trim()?findEvents(db,{...asOf,query:args.query.slice(0,2000),limit:Math.min(18,limit*2)}):[]
  const matched=hits.length?annotate(db,hits,args).map(currentPortion)
    .filter(r=>!r.expired&&r.state!=='past'&&!r.needsReview&&r.interpretation?.lane!=='reference')
    .slice(0,limit).map(r=>({...trimItem(r),...(r.interpretation&&{interpretation:r.interpretation})})):[]
  const rows=annotate(db,[...selected.values()],args).map(currentPortion).filter(r=>!r.expired&&r.state!=='past').sort((a,b)=>b.effective.localeCompare(a.effective)||b.seq-a.seq)
  const live=!(args.at||args.known)
  const handoff=live?routeDigest(db,work,ctx):null
  const reading=live?currentPlan(db,work,handoff.phase):null
  const plain=rows.filter(r=>!r.needsReview&&!r.interpretation&&!r.frame&&(!live||!r.output||r.output.phase===handoff.phase)&&r.output?.type!=='background')
  const verified=plain.filter(r=>['done','evidence'].includes(r.kind))
  const decided=plain.filter(r=>['decision','change','reject','hold'].includes(r.kind))
  const recent=plain.find(r=>['review','done','evidence','progress','change','reject','hold','decision','goal'].includes(r.kind))
  const clock=windows(args)
  const checkpoint=reading&&practiceCheckpoint(db,work,handoff.phase,reading,clock)
  const review=live&&pendingPractice(db,work,handoff.phase,clock)
  // A follow-up test supersedes the prediction only until a newer result.
  const candidate=checkpoint?.status==='observed'?{time:checkpoint.recorded,next:checkpoint.nextTest}:
    checkpoint?.status==='planned'?reading:null
  const plan=(candidate&&(!recent||candidate.time>recent.occurred)?candidate.next:recent?.next)||''
  const goal=plain.find(r=>r.kind==='goal')||rows.find(r=>r.kind==='goal'&&!r.needsReview)
  const pinned=carried(db,work,args,Math.max(24,limit))
  const impact=impacted(db,work,args)
  const flagged=new Set(impact.map(x=>x.id))
  const overrides=localOverrides(db,work,clock.at,clock.known)
  for(const key of overrides.keys())flagged.add(key)
  const context=contextFor(db,work,args,flagged)
  if(overrides.size){
    context.temporary=[...overrides].map(([base,current])=>({base,current,note:'临时版本到期后按原约定核对'}))
  }
  if(flagged.size){
    relevant.active=relevant.active.filter(x=>!flagged.has(x.id))
    pinned.items=pinned.items.filter(x=>!flagged.has(x.id))
    if(context.delivery)context.delivery.items=context.delivery.items.filter(x=>!flagged.has(x.id))
    if(context.draftCheck)context.draftCheck.against=context.draftCheck.against.filter(x=>!flagged.has(x.id))
    if(context.unresolved)context.unresolved=context.unresolved.filter(x=>!flagged.has(x.id))
    if(impact.length)context.recheck=impact.slice(0,20).map(x=>({...x,body:clip(x.body,125),note:'新材料影响适用性，不能直接沿用。旧说法保留以供对照。'}))
    const limits=impact.filter(x=>['reject','hold','decision','change'].includes(x.kind))
    if(limits.length)context.boundaries={items:limits.slice(0,20).map(x=>({
      id:x.id,kind:x.kind,quote:clip(x.body,180),recheckBecause:x.cause})),
      note:'仅标记影响没有撤销原有边界。保持禁止、暂缓和范围限制。先核对新增事实，不得直接沿用旧做法或扩大执行范围。'}
  }
  const savedReferences=pinned.items.filter(r=>r.referenceOnly)
  pinned.items=pinned.items.filter(r=>!r.referenceOnly)
  if(savedReferences.length){
    const references=new Map(relevant.references.map(r=>[r.id,r]))
    for(const item of savedReferences)if(!references.has(item.id))references.set(item.id,item)
    relevant.references=[...references.values()]
  }
  const checks=live?recentChecks(db,work):null
  const proofs=new Map()
  if(live&&pinned.items.length){
    const keys=pinned.items.map(x=>x.id)
    const marks=keys.map(()=>'?').join(',')
    const now=new Date().toISOString()
    const linked=readPlan(db,"SELECT e.id,e.title,b.basis FROM glow_basis b JOIN events e ON b.event=e.id WHERE b.basis IN ("+marks+") "+
      "AND e.kind IN ('done','evidence') AND e.work=? AND e.effective<=? AND e.occurred<=? "+
      'AND NOT EXISTS(SELECT 1 FROM events s WHERE s.replaces=e.id AND s.effective<=? AND s.occurred<=?) ORDER BY e.seq DESC LIMIT 80')
      .all(...keys,work,now,now,now,now)
    for(const item of annotate(db,linked))if(!item.needsReview&&!proofs.has(item.basis))proofs.set(item.basis,{id:item.id,title:item.title})
    for(const item of pinned.items)if(proofs.has(item.id))item.evidence=proofs.get(item.id)
  }
  // A factual snapshot isn't a standing instruction. Earlier results stay
  // accessible without competing with a later report or the user's own edit.
  const revision=rows.find(r=>!r.needsReview&&r.interpretation&&['position','pause'].includes(r.interpretation.lane))
  const first=verified[0]
  const revised=first&&revision&&rows.indexOf(revision)<rows.indexOf(first)
  const results=first&&!revised?[trimItem(first)]:[]
  const earlier=verified.slice(results.length,Math.min(limit,5)).map(trimItem)
  if(earlier.length)context.priorResults={items:earlier,
    ...(revised&&{laterDecision:{id:revision.id,topic:revision.interpretation.topic,quote:revision.interpretation.quote}}),
    note:revised?'上次交件之后用户又有交代。按最新原话核对版本和影响范围。':'以下是更早时点的材料。以最近进展为先，未标明关联的其他成果仍可查证。'}
  return {work:{id:work,title:w.title,project:w.project,present:!!w.present},
    ...(live?{expected:lastSeq(db,work),handoff}:{}),
    ...(reading&&{reading,checkpoint}),
    ...(review&&{practiceReview:review}),
    ...context,...(matched.length&&{matched}),...(pinned.items.length&&{carry:pinned.items}),...(pinned.partial&&{moreCarry:true,nextCarryOffset:pinned.next}),
    ...(checks&&{coverage:checks}),...(goal&&{goal:trimItem(goal)}),...relevant,
    priorDecisions:decided.slice(0,limit).map(trimItem),
    results,
    reviewAgain:rows.filter(r=>r.needsReview).slice(0,limit).map(trimItem),
    ...(recent&&!(revised&&first?.id===recent.id)&&{latest:trimItem(recent)}),...(plan&&!(revised&&first?.id===recent?.id)&&{next:plan}),
    note:'以现行目标和边界为准。只评阅不接管。carry 是接续要点，references 是参考，matched 只供查找。记录时间不证明当时已知。priorDecisions 是未拆分的旧记录。results 仅说明做过相应检查。'+(live?'先问做成后能验证什么。陌生方向先用 methods 查 research-options，遇到反常回查并复验。方案与观察都不能代替决定。':'')}
}

export function takeSnapshot(db,fn){
  if(db.isTransaction)return fn()
  db.exec('BEGIN')
  try {const r=fn();db.exec('COMMIT');return r}
  catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
}
export function addContext(db,page,args,ctx,limit){
  if(page.ambiguous||!page.work?.id||page.work.id==='inbox')return page
  const work=page.work.id
  const before=page.items
  page.items=annotate(db,before,args).filter(r=>!r.expired&&!r.overriddenBy).map(r=>{
    if(r.partialEdit)return currentPortion(r)
    if(r.needsReview){
      const rule=['reject','hold','decision','change'].includes(r.kind)
      return {id:r.id,kind:r.kind,title:r.title,needsReview:true,changedBasis:r.changedBasis,
        ...(rule&&r.interpretation&&{earlierBoundary:clip(r.interpretation.quote,120)}),
        note:rule?'有新事实。先核对，不能擅自解除原有禁止或扩大范围。':'所依赖的决定已有修改，请重查依据，勿沿用旧结论。'}
    }
    if(!r.interpretation)return r
    const {kind,lane,topic,validity}=r.interpretation
    return {...r,interpretation:{kind,lane,topic,...(validity&&{validity})}}
  })
  // A work title identifies the subject, not a reason to prefer an older
  // report which happens to repeat the title. Retain directed search order.
  const compact=s=>(s||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
  const titleOnly=!args.query||compact(page.work.title).includes(compact(args.query))
  const isReport=r=>!r.needsReview&&r.time&&['evidence','done'].includes(r.kind)
  if(titleOnly){
    const snapshots=page.items.filter(isReport).sort((a,b)=>b.time.localeCompare(a.time))
    page.items=page.items.map(x=>isReport(x)?snapshots.shift():x)
  }
  const edits=page.items.filter(r=>r.time&&r.interpretation?.lane==='position'&&!r.state)
  if(edits.length){
    const newest=edits.map(x=>x.time).sort().at(-1)
    const predates=x=>isReport(x)&&x.time<newest
    const previous=page.items.filter(predates)
    if(previous.length){
      page.items=page.items.filter(x=>!predates(x))
      const last=page.items.findLastIndex(x=>edits.includes(x)||isReport(x))
      page.items.splice(last+1,0,...previous.map(x=>({...x,predatesDecision:true})))
    }
  }
  const fits=()=>JSON.stringify(page).length<=limit-4
  const current=!(args.at||args.known)
  if(current){
    const state=routeDigest(db,work,ctx,2)
    if(limit>=1600){
      const pins=carried(db,work,args,4)
      const clock=windows(args),flags=new Set([...impacted(db,work,args).map(x=>x.id),...localOverrides(db,work,clock.at,clock.known).keys()])
      pins.items=pins.items.filter(x=>!flags.has(x.id))
      if(pins.items.some(x=>!x.referenceOnly))page.carry=pins.items.filter(x=>!x.referenceOnly).map(x=>({topic:x.topic,quote:clip(x.quote,72)}))
      if(pins.partial)page.moreCarry=true
    }
    if(state.generation||state.pending||state.counts.urgent||state.counts.review){
      page.handoff={owner:state.owner,phase:state.phase,generation:state.generation}
      if(state.counts.urgent||state.counts.review||state.pending)Object.assign(page.handoff,
        {blockedOrAwaited:state.counts.urgent,forReview:state.counts.review,waiting:state.pending})
      if(state.owner==='self'&&state.urgent.length)page.handoff.first=clip(state.urgent[0].title,55)
    }
  }
  let clipped=false
  while(!fits()&&page.items.length>1){page.items.pop();clipped=true}
  for(const name of ['matches','location','sources','pieces','carry','moreCarry','handoff']){
    if(fits())break
    if(name==='matches')page.matches=[]
    else delete page[name]
    clipped=true
  }
  if(!fits()&&page.items.length){
    const item=page.items[0]
    page.items=[{id:item.id,kind:item.kind,title:clip(item.title,60),...(item.needsReview&&{needsReview:true})}]
    clipped=true
  }
  if(clipped)page.partial=true
  return page
}
export function handleReturn(db,args,ctx){
  check(['inspect','start','report','resolve','phase','release'].includes(args.action),'接手在当前对话明确委托时随 listen 完成')
  if(ctx.child)check(['inspect','report'].includes(args.action),'受派工位只查阅或交回本项结果',403)
  return continuity(db,args.action,args,ctx)
}
