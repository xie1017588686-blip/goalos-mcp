import {reviewPointers,reviewPointer,needsOriginal} from './review-pointers.mjs'
import {readPlan} from './store.mjs'
import {closedRequests,archivedNodes} from './milestone.mjs'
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
import {applicability} from './recall.mjs'
import {referenceCues} from './reliance.mjs'
import {lapsedSQL,limitClock} from './validity.mjs'
import {goalIndex,recordedGoals,inputScope,unlinkedGoal} from './objective.mjs'

function trimItem(r){
  if(r.copies>1)return reviewPointer(r)
  const key={id:r.id,kind:r.kind,title:r.title,origin:r.origin,time:r.occurred,state:r.state,applicability:applicability(r),
    ...(r.effective!==r.occurred&&{effective:r.effective}),...(r.temporaryFor&&{temporaryFor:r.temporaryFor}),
    ...(r.recorded&&r.recorded!==r.occurred&&{recorded:r.recorded}),
    ...(r.output&&{output:{type:r.output.type,phase:r.output.phase}}),...(r.author&&{author:r.author}),
    ...(r.source&&{source:clip(r.source,230)}),...(r.refs?.length&&{refs:r.refs.slice(0,4)}),...(r.replaces&&{replaces:r.replaces})}
  if(r.needsReview)return {...key,needsReview:true,changedBasis:r.changedBasis}
  if(r.reviewRefs)key.reviewRefs=r.reviewRefs
  if(r.sourceCheck)key.sourceCheck=r.sourceCheck
  if(needsOriginal(r,190,135,122))return {...key,pointer:true,next:'open_record'}
  return {...key,...(r.body&&{body:clip(r.body,190)}),...(r.reason&&{reason:clip(r.reason,135)}),...(r.keep&&{keep:clip(r.keep,122)})}
}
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
  const item=readPlan(db,'SELECT f.event,e.occurred,e.seq FROM glow_frames f JOIN events e ON f.event=e.id WHERE f.work=? AND f.phase=? AND e.effective<=? AND e.occurred<=? AND NOT EXISTS(SELECT 1 FROM events x WHERE x.replaces=e.id AND x.effective<=? AND x.occurred<=?) ORDER BY e.seq DESC LIMIT 1')
    .get(work,phase,now,now,now,now)
  if(!item)return
  const [tag]=annotate(db,[{id:item.event}])
  return {seq:item.seq,id:item.event,time:item.occurred,...(tag.needsReview?
    {status:'recheck',changedBasis:tag.changedBasis}:{status:'assistant',...tag.frame})}
}
const after=(a,b)=>a.time>b.time||a.time===b.time&&a.seq>b.seq
const eventContext=r=>({id:r.id,time:r.occurred,kind:r.kind,seq:r.seq})
const describe=({id,time,kind})=>({id,time,kind})
function latestInstruction(db,work,{at,known},since){
  const candidates=readPlan(db,"SELECT e.id,e.kind,e.occurred,e.seq FROM events e LEFT JOIN glow_points p ON p.event=e.id "+
    "LEFT JOIN glow_limits l ON l.event=e.id WHERE e.work=? AND e.recorded<=? AND e.occurred BETWEEN ? AND ? AND e.effective<=? "+
    "AND (p.lane IN ('position','pause','request','keep','goal') OR (p.lane IS NULL AND "+
    "(e.kind IN ('decision','change','reject','hold') OR (e.kind='goal' AND e.origin='ui')))) "+
    'AND (l.event IS NULL OR NOT '+lapsedSQL()+') AND NOT EXISTS(SELECT 1 FROM events n WHERE n.replaces=e.id AND n.recorded<=? AND n.occurred<=? AND n.effective<=?) '+
    'ORDER BY e.occurred DESC,e.seq DESC LIMIT 8').all(work,known,since,at,at,...limitClock(at,known),known,at,at)
  return annotate(db,candidates,{at,known}).find(r=>!r.overriddenBy)
}
export function brief(db,args,ctx={}){
  const w=getWork(db,args.work),work=w.id
  const clock=windows(args)
  const asOf={work,...clock,active:true}
  const impact=impacted(db,work,clock)
  const start=args.reviewOffset??0
  check(Number.isSafeInteger(start)&&start>=0&&(!start||start<impact.length),'待复核范围已变化，请从首页核对',409)
  const folded=closedRequests(db,work,clock)
  const flagged=new Set([...impact.map(x=>x.id),...folded])
  const overrides=localOverrides(db,work,clock.at,clock.known)
  for(const key of overrides.keys())flagged.add(key)
  const {latest,focus}=goalIndex(db,work,clock,flagged,args)
  const inferred=args.budget?Math.max(2,Math.min(16,Math.floor(args.budget/520))):9
  const limit=Math.min(30,Math.max(2,Number(args.limit)||inferred))
  const relevant=pointsFor(db,work,{...asOf,query:args.query,limit})
  const read=(kind,n=4)=>timeline(db,{...asOf,kind,limit:n}).items
  // A stream of machine observations must not crowd out the goal or verdict.
  const selected=new Map()
  if(latest)selected.set(latest.id,latest)
  // Preserve the original shortlist for reviewAgain and prior context.
  for(const r of recordedGoals(db,work,clock))selected.set(r.id,r)
  for(const kind of ['goal','decision','change','reject','hold','done','review','progress','evidence'])
    for(const r of read(kind,kind==='goal'?2:5))selected.set(r.id,r)
  // Request-specific retrieval must search past the recent-per-kind shortlist.
  // Do not let a match from an old phase become the current plan.
  const hits=args.query?.trim()?findEvents(db,{...asOf,query:args.query.slice(0,2000),limit:Math.min(18,limit*2)}):[]
  if(!args.at&&!args.known)for(const id of archivedNodes(db,work,[...selected.keys(),...hits.map(x=>x.id)]))folded.add(id)
  const matched=hits.length?referenceCues(db,annotate(db,hits,clock),clock).map(currentPortion)
    .filter(r=>!folded.has(r.id)&&!r.expired&&r.state!=='past'&&!r.needsReview&&r.interpretation?.lane!=='reference'&&!unlinkedGoal(r))
    .slice(0,limit).map(r=>({...trimItem(r),...(r.interpretation&&{interpretation:r.interpretation})})):[]
  const rows=referenceCues(db,annotate(db,[...selected.values()],clock),clock).map(r=>r.needsReview?r:currentPortion(r)).filter(r=>!folded.has(r.id)&&!r.expired&&r.state!=='past').sort((a,b)=>b.effective.localeCompare(a.effective)||b.seq-a.seq)
  const live=!(args.at||args.known)
  const handoff=live?routeDigest(db,work,ctx):null
  const reading=live?currentPlan(db,work,handoff.phase):null
  const plain=rows.filter(r=>!r.needsReview&&!r.interpretation&&!r.frame&&(!live||!r.output||r.output.phase===handoff.phase)&&r.output?.type!=='background')
  const verified=plain.filter(r=>['done','evidence'].includes(r.kind))
  const decided=plain.filter(r=>['decision','change','reject','hold'].includes(r.kind))
  const recent=plain.find(r=>!unlinkedGoal(r)&&['review','done','evidence','progress','change','reject','hold','decision','goal'].includes(r.kind))
  let checkpoint=reading&&practiceCheckpoint(db,work,handoff.phase,reading,clock)
  const review=live&&pendingPractice(db,work,handoff.phase,clock)
  // The user's newer instructions and recorded outcomes can change what should
  // happen next. They do not erase the old proposal or prove it was rejected.
  const since=[reading?.time,recent?.next&&recent.occurred].filter(Boolean).sort()[0]
  const instruction=live&&since?latestInstruction(db,work,clock,since):null
  const observed=checkpoint?.recorded&&readPlan(db,'SELECT id,kind,occurred,seq FROM events WHERE id=?').get(checkpoint.id)
  const signals=[instruction,...verified].filter(Boolean).map(eventContext).sort((a,b)=>b.time.localeCompare(a.time)||b.seq-a.seq)
  const planChange=reading&&signals.find(r=>after(r,reading))
  let proposal=reading
  if(reading){
    const {seq,next,...frame}=reading
    proposal=planChange&&reading.status==='assistant'?
      {...frame,reviewAfter:describe(planChange)}:{...frame,...(next&&!observed&&{next})}
  }
  const followUpChange=observed&&signals.find(r=>after(r,eventContext(observed)))
  if(checkpoint?.nextTest&&(followUpChange||checkpoint.status!=='observed')){
    const {nextTest,...result}=checkpoint
    checkpoint={...result,...(followUpChange&&{reviewAfter:describe(followUpChange)})}
  }
  const candidate=checkpoint?.status==='observed'&&checkpoint.nextTest&&{...eventContext(observed),next:checkpoint.nextTest,type:'follow-up'}||
    checkpoint?.status==='planned'&&proposal.next&&{...reading,type:'proposal'}
  const recentContext=recent&&eventContext(recent)
  // Unlocated evidence cannot justify an action. A handoff or progress
  // note can still describe an outstanding wait, even before proof arrives.
  const latestNext=recent?.next&&!recent.reviewRefs&&!(recent.kind==='evidence'&&recent.sourceCheck)&&
    (!signals[0]||!after(signals[0],recentContext))&&{...recentContext,next:recent.next,type:'recorded',
      ...(recent.sourceCheck&&{sourceCheck:recent.sourceCheck})}
  const next=candidate&&(!recentContext||after(candidate,recentContext))?candidate:latestNext
  const pinned=carried(db,work,{...args,...clock},Math.max(24,limit))
  const goal=rows.find(r=>(r.interpretation?.lane==='goal'||r.origin==='ui'&&r.kind==='goal'&&!r.interpretation)&&
    !r.needsReview&&!r.reviewRefs&&!flagged.has(r.id))
  const priorGoals=plain.filter(unlinkedGoal).slice(0,2).map(r=>({
    id:r.id,time:r.occurred,kind:'goal',applicability:'reference',note:'未关联用户原话的早期目标。按编号查原件。'}))
  const context=contextFor(db,work,{...args,...clock},flagged)
  if(overrides.size){
    context.temporary=[...overrides].map(([base,current])=>({base,current,note:'临时版本到期后按原约定核对'}))
  }
  if(flagged.size){
    relevant.active=relevant.active.filter(x=>!flagged.has(x.id))
    pinned.items=pinned.items.filter(x=>!flagged.has(x.id))
    if(context.delivery)context.delivery.items=context.delivery.items.filter(x=>!flagged.has(x.id))
    if(context.draftCheck)context.draftCheck.against=context.draftCheck.against.filter(x=>!flagged.has(x.id))
    if(context.unresolved)context.unresolved=context.unresolved.filter(x=>!flagged.has(x.id))
    if(impact.length){
      context.recheck=impact.slice(start,start+20).map(({body,...x})=>({...x,
        ...(body.length<=125?{body}:{pointer:true,next:'open_record'}),note:'新材料影响适用性，不能直接沿用。'}))
      if(start+20<impact.length)context.nextReviewOffset=start+20
    }
    const limits=impact.filter(x=>['reject','hold','decision','change'].includes(x.kind))
    if(limits.length)context.boundaries={items:limits.slice(start,start+20).map(x=>({
      id:x.id,kind:x.kind,...(x.body.length<=180?{quote:x.body}:{pointer:true,next:'open_record'}),recheckBecause:x.cause})),
      ...(start+20<limits.length&&{nextReviewOffset:start+20}),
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
    ...(focus&&{goalFocus:focus}),
    ...(goal&&{goal:{...trimItem(goal),...(live&&{inputScope:inputScope(db,work,goal)})}}),
    ...(live?{expected:lastSeq(db,work),handoff}:{}),
    ...(proposal&&{reading:proposal,checkpoint}),
    ...(review&&{practiceReview:review}),
    ...context,...(matched.length&&{matched}),...(pinned.items.length&&{carry:pinned.items}),...(pinned.partial&&{moreCarry:true,nextCarryOffset:pinned.next}),
    ...(checks&&{coverage:checks}),...relevant,...(priorGoals.length&&{priorGoals}),
    priorDecisions:decided.slice(0,limit).map(trimItem),
    results,
    reviewAgain:(live?reviewPointers(db,rows.filter(r=>r.needsReview)):rows.filter(r=>r.needsReview)).slice(0,limit).map(trimItem),
    ...(recent&&!(revised&&first?.id===recent.id)&&{latest:trimItem(recent)}),
    ...(recent?.next&&recent.reviewRefs&&{reviewNext:{id:recent.id,reviewRefs:recent.reviewRefs,
      note:'普通引用发生变化。结论未判错，先核引用和当前任务再安排下一步。'}}),
    ...(recent?.next&&recent.sourceCheck&&{reviewNext:{id:recent.id,note:recent.sourceCheck}}),
    ...(next&&!(revised&&first?.id===recent?.id)&&{next:next.next,nextSource:{...describe(next),type:next.type,
      ...(next.sourceCheck&&{sourceCheck:next.sourceCheck})}}),
    note:'以现行目标和边界为准。只评阅不接管。carry 是接续要点，references 是参考，matched 只供查找。记录时间不证明当时已知。priorDecisions 是未拆分的旧记录。results 仅说明做过相应检查。'+(live?'reading、checkpoint 和 next 里的方案或观察仍须对照现行决定。reviewAfter 指出需回查的后续材料。先问做成后能验证什么。陌生方向先用 methods 查 research-options，遇到反常回查并复验。':'')}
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
  const fits=()=>JSON.stringify(page).length<=limit-4
  const current=!(args.at||args.known)
  if(current){
    const state=routeDigest(db,work,ctx,2)
    if(limit>=1600){
      const pins=carried(db,work,args,4)
      const clock=windows(args),flags=new Set([...impacted(db,work,args).map(x=>x.id),...localOverrides(db,work,clock.at,clock.known).keys()])
      const active=pins.items.filter(x=>!flags.has(x.id)&&!x.referenceOnly)
      if(active.length){
        const times=new Map(readPlan(db,'SELECT id,occurred FROM events WHERE id IN ('+active.map(()=>'?').join(',')+')')
          .all(...active.map(x=>x.id)).map(r=>[r.id,r.occurred]))
        page.carry=active.map(({id,kind,topic,quote,phase,until})=>({id,kind,topic,time:times.get(id),
          ...(phase&&{phase}),...(until&&{until}),...(quote.length<185?{quote}:{pointer:true})}))
      }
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
    page.items.pop()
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
