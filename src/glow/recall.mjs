import {reviewPointers,reviewPointer,needsOriginal} from './review-pointers.mjs'
import {readPlan} from './store.mjs'
import {closedRequests,archivedNodes} from './milestone.mjs'
import {check, clean} from './store.mjs'
import {termsFor} from './vocabulary.mjs'
import {inputView,validInput} from './accounting.mjs'
import {boundWork, clip, findEvents, timeline, lastSeq, tokens, windows} from './journal.mjs'
import {annotate} from './points.mjs'
import {currentPortion} from './fragments.mjs'
import {recordedGoals,unlinkedGoal} from './objective.mjs'
import {retainObservation} from './observation-head.mjs'

const compact=s=>s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,'')
const generic=/^(?:接着|继续|昨天|之前|先|再|上次|今天|那|这个|那个|最近|刚才|刚刚|帮我|我们|做|下一步|做到哪了|怎么了|看看|一下|进展|说说|做吧|的|项目|工作|事情|吧|呢|啊|呀|了|一项|往下|上次聊的|接班|接手|到哪了)+$/u
const askPast=/过去|上次|当时|原话|当初|那时|曾经|为什么|为啥|为什麽|原因|驳回|拒绝|否掉|否决|放弃|改口|退回|原来|以前|更改|转向|推翻|撤回|原先/
const label=w=>({id:w.id,title:w.title,project:w.project})
const has=(s,token)=>token.length>=2 && s.includes(token)
const heading=(s)=>compact(s.replace(/[-_ ]?\d{8}.*$/,''))
const broadProject=new Set(['工作','项目','应用','工具','工作区','随手记'])
export function matchWorks(works,query,events=[]){
  const q=compact(query), keys=tokens(query,true)
  if(!q || generic.test(q))return []
  const fromEvents=new Map()
  for(const e of events)if(!fromEvents.has(e.work))fromEvents.set(e.work,e.score)
  return works.filter(w=>w.present||fromEvents.has(w.id)).map(w=>{
    const title=compact(w.title),base=heading(w.title),proj=compact(w.project)
    const exact=title===q || base===q
    const broad=broadProject.has(proj)&&q!==proj
    const alias=(proj==='goalos'||proj==='glowos') && /glowos|goalos|glows|gloss|globals/.test(q)
    const pairs=keys.filter(k=>title.includes(k))
    const match=has(q,title) || has(q,base)
    const direct=exact ? 100 : w.category==='project'&&q!==title ? 0 : match&&base.length>=3 ? 38 : has(title,q)&&q.length>=3 ? 25 : 0
    const across=!broad&&(has(q,proj)||alias)
    const rec=fromEvents.get(w.id)??0
    const score=direct+Math.min(20,(broad&&w.category==='project'?0:pairs.length)*4)+(across?(w.category==='project'?10:7):0)+
      Math.min(44,rec*1.45)+(w.count&&across?7:0)+(alias&&w.category==='task'&&/GlowOS/i.test(w.title)?5:0)
    return {...label(w),score:Math.round(score),exact}
  }).filter(x=>x.score>=3).sort((a,b)=>b.score-a.score || a.title.localeCompare(b.title,'zh-CN'))
}

const lookupWording=/想查|想看|请查|帮我|给我|提到|记得|还适用|是不是|有没有|能不能|哪一个|哪项|为什么|怎么办|怎样|如何|那件事|这件事|哪个|那个|这个|关于|以前|之前|当时|目前|我们|进展|下一步|看看|看下|查查|查下|那条|这条|交给谁|谁负责|的|吗|呢/g
const genericClue=/^(?:工作|项目|内容|资料|结果|进度|状态|情况|要求|记录|安排|原件)+$/

function sharedTitle(db,byId,matches,query,args) {
  const q=compact(query), groups=new Map()
  let longest=0
  for(const match of matches){
    const work=byId.get(match.id)
    if(work.id==='inbox')continue
    const quoted=compact(work.title.match(/《([^》]+)》/u)?.[1]||'')
    for(const name of new Set([heading(work.title),quoted])){
      if(!name||(q!==name&&!has(q,name)))continue
      if(!groups.has(name))groups.set(name,[])
      groups.get(name).push(work)
      longest=Math.max(longest,name.length)
    }
  }
  // A fuller title such as “秋季图录增刊” already specifies which work.
  const candidates=[...groups.entries()].filter(([name])=>name.length===longest)
  if(candidates.length!==1)return null
  const [name,peers]=candidates[0]
  if(peers.length===1){
    const shared=[...groups.values()].some(group=>group.length>1)
    return shared?{work:peers[0].id,peers}:null
  }
  const fullNames=peers.filter(w=>{
    const title=compact(w.title)
    return title!==name&&has(q,title)
  })
  if(fullNames.length)return {work:fullNames.length===1?fullNames[0].id:null,peers}
  const projects=peers.filter(w=>{
    const project=compact(w.project)
    return !broadProject.has(project)&&!name.includes(project)&&has(q,project)
  })
  if(projects.length===1)return {work:projects[0].id,peers}
  if(projects.length>1)return {peers}

  // Evidence repeating the shared name cannot distinguish it from another work.
  const clues=q.replaceAll(name,'').replace(lookupWording,' ').split(/\s+/)
    .filter(part=>part.length>=2&&!generic.test(part)&&!genericClue.test(part))
  if(!clues.length)return {peers}
  const shortProjects=peers.filter(w=>{
    const project=compact(w.project)
    return !broadProject.has(project)&&clues.some(clue=>project.includes(clue))
  })
  if(shortProjects.length===1)return {work:shortProjects[0].id,peers}
  if(shortProjects.length>1)return {peers}

  // Read each rival separately so a large journal cannot hide a pertinent clue
  // in another work. Historical evidence is eligible for historical questions.
  const historical=askPast.test(query)
  const evidenceQuery=clues.join(' ')
  let work
  for(const peer of peers){
    const evidence=findEvents(db,{
      work:peer.id,query:evidenceQuery,at:args.at,known:args.known,active:!historical,limit:8,
    }).some(row=>{
      if(row.state==='planned')return false
      const fields=[row.title,row.body,row.reason,row.keep,row.next].map(compact)
      return clues.some(clue=>fields.some(value=>value.includes(clue)))
    })
    if(!evidence)continue
    if(work)return {peers}
    work=peer.id
  }
  return {work,peers}
}

function byCreation(db,works,query,events,args){
  const matches=matchWorks(works,query,events)
  if(!query||args.at||args.known||!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_pieces'").get())return {matches,pieces:[]}
  const q=compact(query),pieces=[]
  for(const p of db.prepare('SELECT id,title,work FROM glow_pieces ORDER BY calendar DESC').iterate()){
    const title=compact(p.title),head=compact(p.title.match(/《([^》]+)》/u)?.[1]||'')
    if(!has(q,title)&&!has(q,head)&&!(q.length>=2&&title.includes(q)))continue
    const item=works.find(w=>w.id===p.work&&w.present)
    if(!item)continue
    let match=matches.find(x=>x.id===p.work)
    if(!match){match={...label(item),score:0};matches.push(match)}
    match.score=Math.max(match.score,has(q,title)?64:39)
    if(pieces.length<8)pieces.push(p)
  }
  return {matches:matches.sort((a,b)=>b.score-a.score),pieces}
}
export function lookup(db,works,args) {
  const query=clean(args.query,2000)
  if(query&&generic.test(compact(query))){
    const page=recall(db,works,args)
    return {matches:page.ambiguous?page.matches:[page.work],items:page.ambiguous?[]:timeline(db,{...args,work:page.work.id,active:true,limit:5}).items}
  }
  const hits=findEvents(db,{...args,query,limit:args.limit??24})
  const {matches,pieces}=byCreation(db,works,query,hits,args)
  return {matches:matches.slice(0,12),items:hits,...(pieces.length&&{pieces})}
}

// Return one compact page, not the journal. The time filters are independent:
// effective controls what held then; known controls what had actually been recorded.
function shortlist(db,work,{at,known}) {
  const perKind=readPlan(db,'SELECT e.seq,e.id,e.kind,e.title,e.origin,e.occurred,e.effective,e.recorded,e.replaces,e.source,e.author,e.refs,'+
    'substr(e.body,1,380) AS body,substr(e.reason,1,240) AS reason,substr(e.keep,1,180) AS keep,substr(e.next,1,220) AS next '+
    'FROM events e WHERE e.work=? AND e.kind=? AND e.recorded<=? AND e.occurred<=? AND e.effective<=? '+
    'AND NOT EXISTS (SELECT 1 FROM events f WHERE f.replaces=e.id AND f.effective<=? AND f.recorded<=? AND f.occurred<=?) '+
    'ORDER BY e.effective DESC,e.seq DESC LIMIT ?')
  const group=(kinds,n=1)=>kinds.flatMap(kind=>perKind.all(work,kind,known,at,at,at,known,at,n))
    .sort((a,b)=>b.effective.localeCompare(a.effective)||b.seq-a.seq).slice(0,n)
  return {
    goal:group(['goal'])[0],
    direction:group(['change','decision'],4),
    constraints:group(['reject','hold'],4),
    progress:group(['progress','review','done'],2),
    recent:group(['evidence','quote','note','idea'],4)
  }
}
import {referenceCues} from './reliance.mjs'
const observation=r=>['done','evidence','progress','review'].includes(r.kind)&&!r.interpretation&&!r.frame
const boundary=r=>['reject','hold','decision','change'].includes(r.kind)
const extendedStores=new WeakSet()
function qualify(db,rows,date){
  if(!rows.length)return rows
  // Indexed previews cut long scope text. Recover that field as a unit or
  // let packing keep only the record key when it cannot fit.
  const clipped=rows.filter(r=>r.keep?.length>=180).map(r=>r.id)
  if(clipped.length){
    const scopes=new Map(readPlan(db,'SELECT id,keep FROM events WHERE id IN ('+clipped.map(()=>'?').join(',')+')')
      .all(...clipped).map(r=>[r.id,r.keep]))
    rows=rows.map(r=>scopes.has(r.id)?{...r,keep:scopes.get(r.id)}:r)
  }
  if(!extendedStores.has(db)){
    if(!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE name='glow_overrides' AND type='table'").get())return rows
    extendedStores.add(db)
  }
  return referenceCues(db,annotate(db,rows,date),date).map(r=>r.needsReview?r:currentPortion(r))
}
export function applicability(r){
  if(r.state&&r.state!=='current'&&r.state!=='partial')return 'history'
  if(r.needsReview)return 'review'
  if(r.sourceCheck)return 'unverified'
  if(r.frame)return 'proposal'
  if(observation(r))return 'observation'
  if(r.origin==='ui'&&r.kind==='goal'||r.interpretation&&r.interpretation.lane!=='reference')return 'recorded-position'
  return 'reference'
}
function entryKey(r){
  const {kind,lane,topic,validity}=r.interpretation||{}
  return {id:r.id,kind:r.kind,origin:r.origin,time:r.occurred,state:r.state||'current',applicability:applicability(r),
    ...(r.author&&{author:r.author}),...(r.effective!==r.occurred&&{effective:r.effective}),
    ...(r.recorded&&r.recorded!==r.occurred&&{recorded:r.recorded}),
    ...(r.replacedBy&&{replacedBy:r.replacedBy}),...(r.replaces&&{replaces:r.replaces}),
    ...(r.overriddenBy&&{overriddenBy:r.overriddenBy}),...(r.temporaryFor&&{temporaryFor:r.temporaryFor}),
    ...(r.partialOf&&{partialOf:r.partialOf}),
    ...(r.output&&{output:{type:r.output.type,phase:r.output.phase}}),...(r.frame&&{phase:r.frame.phase}),
    ...(r.interpretation&&{interpretation:{kind,lane,topic,...(validity&&{validity})}}),
    ...(r.needsReview&&{needsReview:true,changedBasis:r.changedBasis}),
    ...(r.sourceCheck&&{sourceCheck:r.sourceCheck}),
    ...(r.predatesDecision&&{predatesDecision:true})}
}
function digestEntry(r,n=148){
  if(r.copies>1)return reviewPointer(r)
  const base=entryKey(r)
  if(r.reviewRefs)base.reviewRefs=r.reviewRefs
  if(r.needsReview)return {...base,title:r.title,
    ...(boundary(r)&&r.interpretation&&{earlierBoundary:r.interpretation.quote}),
    note:boundary(r)&&base.state==='current'?'有新事实。核对前保留原范围，不扩大权限。':'依据变化，回原件复核。'}
  if(!r.interpretation&&needsOriginal(r,n,120,Infinity))return {...base,pointer:true,next:'open_record'}
  const refs=typeof r.refs==='string'?JSON.parse(r.refs):r.refs||[]
  const interpreted=r.interpretation&&r.state!=='partial'
  const body=interpreted?r.interpretation.quote:clip(r.body,n)
  return {...base,title:r.title,...(body&&{body}),...(r.body.length>n&&!interpreted&&{excerpt:true}),
    ...(r.reason&&{reason:interpreted?r.reason:clip(r.reason,120)}),...(r.keep&&{keep:r.keep}),
    ...(refs.length&&{refs:refs.slice(0,3)}),...(r.source&&{source:clip(r.source,140)})}
}
export function recall(db,works,args={},settings={},whole) {
  const date=windows(args), query=clean(args.query,2000), explicit=clean(args.work,125)
  // Match known names over the whole utterance. Only the expensive history
  // query is sampled. Never treat a hit in an excerpt as a unique assignment.
  const sampled=typeof whole==='string' && whole.length>query.length && whole.length<=16000
  const subject=sampled?whole:query
  const budget=Math.max(900,Math.min(Number(args.budget)||3500,10000))
  const hint=args.at||args.known?undefined:boundWork(db,args.thread)
  const byId=new Map(works.map(w=>[w.id,w]))
  if(explicit)check(byId.has(explicit),'找不到指定工作',404)
  const bare=!subject || generic.test(compact(subject))
  const hits=bare?[]:findEvents(db,{...args,query,limit:16})
  const {matches,pieces}=byCreation(db,works,subject,hits,args)
  const best=matches[0],runner=matches[1]
  let chosen=explicit, ambiguous=false
  if(!chosen&&!bare&&best){
    const collision=sharedTitle(db,byId,matches,subject,args)
    if(collision){
      chosen=collision.work
      ambiguous=!chosen
      if(ambiguous){
        const peers=new Set(collision.peers.map(w=>w.id))
        matches.sort((a,b)=>Number(peers.has(b.id))-Number(peers.has(a.id)))
      }
    }else{
      const uncertain=best.score<10 || (runner && best.score-runner.score<4)
      if(!uncertain)chosen=best.id
      else if(hint && matches.some(x=>x.id===hint&&x.score>=best.score-3))chosen=hint
      else ambiguous=true
    }
  }
  if(sampled&&!explicit&&!bare){
    const q=compact(subject)
    const named=matches.map(m=>({m,title:compact(m.title)})).filter(({m,title})=>
      title.length>=3 && byId.get(m.id)?.category!=='project' && q.includes(title))
    const heads=[...new Set(named.map(x=>x.title))]
    const distinct=heads.filter(name=>!heads.some(other=>other!==name&&other.includes(name)))
    if(distinct.length>1){
      chosen=undefined
      ambiguous=true
      const priority=new Set(distinct.map(name=>named.find(x=>x.title===name).m.id))
      matches.sort((a,b)=>Number(priority.has(b.id))-Number(priority.has(a.id)))
    }
  }
  if(!chosen && !ambiguous && hint && bare)chosen=hint
  if(!chosen && !ambiguous && bare && settings.focus && !args.at && !args.known && byId.get(settings.focus)?.present)chosen=settings.focus
  if(!chosen && !ambiguous && bare) {
    const latest=readPlan(db,"SELECT e.work,max(e.seq) AS n FROM events e WHERE e.recorded<=? AND e.occurred<=? AND e.effective<=? AND e.kind IN ('goal','decision','reject','change','hold','progress','review','done') AND NOT EXISTS (SELECT 1 FROM events n WHERE n.replaces=e.id AND n.recorded<=? AND n.occurred<=? AND n.effective<=?) GROUP BY e.work ORDER BY n DESC LIMIT 4")
      .all(date.known,date.at,date.at,date.known,date.at,date.at)
    if(latest.length===1&&!args.thread)chosen=latest[0].work
    else if(latest.length>1)ambiguous=true
    for(const {work} of latest) if(byId.has(work))matches.push({...label(byId.get(work)),score:0})
  }
  if(!chosen)ambiguous=true
  const work=byId.get(chosen||'inbox')
  const result={
    work:label(work),ambiguous,...(sampled&&{retrieval:{names:'whole',text:'sampled'}}),...(!args.at&&!args.known&&{expected:lastSeq(db,work.id)}),
    note:'current 表示日志未替换。观察只对记录时点成立，提议和参考不构成授权。用 open_record 核对原文和适用范围。',
    matches:[],items:[],partial:false
  }
  // The subject named in a request can be a means to a different end.
  // Return routing evidence only. Never mix the two journals or change owners.
  if(!explicit && !bare && hint && hint!==chosen && hint!=='inbox' && byId.has(hint)){
    result.threadWork=hint
    result.note='本轮话题和会话上次工作可能不同。先分别查 brief，核对哪项是目的、哪项只是工具。不得合并决定、授权或接手。'
  }
  const size=()=>JSON.stringify(result).length
  const preferences={}
  for(const name of ['assistant','owner','preference']){
    if(settings[name])preferences[name]=clip(settings[name],name==='preference'?(budget<1500?90:220):42)
  }
  if(Object.keys(preferences).length)result.preferences=preferences
  if(size()>budget){result.work.title=clip(result.work.title,60);result.work.project=clip(result.work.project,48);result.partial=true}
  const add=(a,e)=>{a.push(e); if(size()>budget-10){a.pop();result.partial=true;return false}return true}
  for(const m of matches.slice(0,ambiguous?5:2)){
    if(m.id!==chosen&&size()<budget*(ambiguous?.92:.42))add(result.matches,m)
  }
  if(pieces.length&&size()+JSON.stringify(pieces).length+120<budget)result.pieces=pieces
  if(ambiguous) {
    result.note='没有唯一匹配。先查候选和原件，勿猜测归属或恢复授权。'+(result.threadWork?'另查 threadWork 的原目的。':'')
    if(!explicit && !args.thread)for(const hit of qualify(db,hits.slice(0,2),date))
      add(result.items,{...digestEntry(hit,72),work:hit.work})
    return result
  }
  if(work.folder)result.location={folder:clip(work.folder,145),present:!!work.present,documents:work.documents?.slice(0,5)}
  const {goal,direction,constraints,progress,recent}=shortlist(db,work.id,date)
  const relevant=hits.filter(h=>h.work===work.id && (askPast.test(query)||h.state==='current'))
  const facets=termsFor(query,tokens).concepts.slice(0,4)
  const distinct=facets.map(group=>relevant.find(row=>group.some(term=>row.title.toLowerCase().includes(term))) ||
    relevant.find(row=>group.some(term=>[row.body,row.reason,row.keep].join(' ').toLowerCase().includes(term))))
  if(/原话|当时怎么说|我说过/.test(query))distinct.unshift(relevant.find(r=>r.kind==='quote')||recent.find(r=>r.kind==='quote'))
  const originals=recordedGoals(db,work.id,date,2)
  const preferred=askPast.test(query)?[relevant[0],constraints[0],...distinct,direction[0],goal,progress[0]]:[...originals,goal,relevant[0],...distinct,direction[0],constraints[0],progress[0]]
  const rows=new Map()
  for(const r of [...preferred,...relevant,...progress,...direction,...constraints,...recent])if(r&&!rows.has(r.id))rows.set(r.id,r)
  const historical=askPast.test(query)
  const folded=historical?new Set():closedRequests(db,work.id,date,[...rows.keys()])
  if(!historical&&!args.at&&!args.known)for(const id of archivedNodes(db,work.id,[...rows.keys()]))folded.add(id)
  let candidates=qualify(db,[...rows.values()],date).filter(r=>{
    if(folded.has(r.id))return false
    if(r.expired||r.overriddenBy)return historical&&!args.at&&!args.known
    return historical||r.state!=='past'
  })
  const later=(a,b)=>a.occurred>b.occurred||a.occurred===b.occurred&&a.seq>b.seq
  const latestFirst=(a,b)=>b.occurred.localeCompare(a.occurred)||b.seq-a.seq
  if(!query||compact(work.title).includes(compact(query))){
    const reports=candidates.filter(observation).sort(latestFirst)
    candidates=candidates.map(r=>observation(r)?reports.shift():r)
  }
  const edits=candidates.filter(r=>!r.needsReview&&(!r.state||r.state==='current')&&['position','pause'].includes(r.interpretation?.lane))
  const latestEdit=edits.sort(latestFirst)[0]
  if(latestEdit){
    const previous=candidates.filter(r=>observation(r)&&later(latestEdit,r))
    candidates=candidates.filter(r=>!previous.includes(r))
    const last=candidates.findLastIndex(r=>edits.includes(r)||observation(r))
    candidates.splice(last+1,0,...previous.map(r=>({...r,predatesDecision:true})))
  }
  if(!historical&&!args.at&&!args.known)candidates=reviewPointers(db,candidates)
  // A tiny page may not fit both a stage receipt and a restriction. Reserve
  // a route before optional text. Never use the first few words as a rule.
  if(candidates.some(r=>boundary(r)&&(r.needsReview||needsOriginal(r,146,120,180)||budget<1600))){
    result.scopeCheck='brief'
    if(size()>budget)delete result.location
  }
  if(!historical&&work.present&&extendedStores.has(db))
    retainObservation(db,result,candidates,args,subject)
  for(const r of candidates){
    if(result.items.length>=12){result.partial=true;break}
    if(!historical&&unlinkedGoal(r)){
      if(!add(result.items,{...entryKey(r),pointer:true}))result.partial=true
      continue
    }
    const record=digestEntry(r,budget<1600?55:146)
    if(!add(result.items,record))add(result.items,{...entryKey(r),pointer:true})
    if(record.pointer)result.partial=true
  }
  if(size()>budget)delete result.location
  if(work.scope){
    result.scope=work.scope
    if(size()>budget-10){delete result.scope;result.partial=true}
  }
  return result
}

// Prepare evidence and explicit open questions. Semantic interpretation belongs
// to the current model. Never turn a transcript or a checklist into authority.
export function compose(db,works,args,settings,verification){
  const query=validInput(args.query)
  const searchText=query.length>1950?[query.slice(0,480),query.slice(-820),query.slice(Math.floor(query.length/2),Math.floor(query.length/2)+440)].map(s=>s.toWellFormed()).join(' '):query
  const view=inputView(query,verification,args.offset)
  check(args.inputDigest===undefined||args.inputDigest===view.digest,'请沿用同一份原话和 inputDigest 再翻页',409)
  const page=recall(db,works,{...args,query:searchText,budget:args.budget??4000},settings,query)
  const offset=args.offset??0
  const window={from:view.items[0]?.id??0,to:view.items.at(-1)?.id??0,complete:!offset&&!view.nextOffset,
    ...(offset>0&&{sameInput:args.inputDigest===view.digest})}
  return {mode:'interpret',inputDigest:view.digest,inputLength:view.length,source:view.source,
    ...(view.nextOffset&&{nextOffset:view.nextOffset}),count:view.count,window,clauses:view.items,evidence:page,
    checks:['先看完整上下文。是谁在什么时间对谁说的？是在引用、试探、纠正，还是要现在负责？',
      '有项目目的参考时，分清它和本轮委托。先从接收人角度独立想一种全做完仍无用的情况，核实原件再定题。只核了提交的摘录时，不能据此认定原任务没有遗漏。',
      '把本轮建议当成一种可选做法。做成后能验证原目标吗？陌生方向先看同行原件与失败条件。遇到意外，回查假设再试。',
      '把最终目的、有效决定、只影响一处的改动、限制和数字分别对回原话。例子、认可和假设不能升格。',
      '假定下一秒清空聊天，另一人能从 brief 找到哪些要求、依据、反例、未知和下一步？'],
    instruction:'这是按位置拆出的当轮文字，无自动语义结论。由当前模型结合前后文判断。明确接手才 listen(mode=take, assignment=委托原话)，带 brief 的 expected、generation。其他情况选择 record、discuss 或仅查阅。持久要求标 priority=carry。核对未覆盖片段，由你自行补齐，勿保存整段聊天。'}
}
