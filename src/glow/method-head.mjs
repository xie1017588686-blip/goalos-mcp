import {takeSnapshot} from './brief.mjs'
import {sensitiveInput} from './host.mjs'
import {clip} from './journal.mjs'
import {lessonDirectory,lessonHints} from './lessons.mjs'
import {decisionStages} from './stages.mjs'
import {digest} from './store.mjs'

const size=value=>JSON.stringify(value).length
const priority=new Set(['stepCheck','stepDelivery','work','ambiguous','expected','handoff','threadWork',
  'judgment','crossLearning','roundDue','observationLookup','lessonHints'])

// Try a complete pointer, never a fragment of a qualification. Do not
// displace the selected work, competing candidates, decisions or receipts.
function insert(page,extra,limit,compact){
  const head={},tail={}
  for(const [key,value] of Object.entries(page)){
    if(priority.has(key))head[key]=value
    else tail[key]=value
  }
  const out={...head,...extra,...tail}
  if(size(out)<=limit)return out
  if(!compact)return
  out.partial=true
  for(const key of ['preferences','note','location']){
    if(key==='note'&&(page.ambiguous||page.threadWork))continue
    delete out[key]
    if(size(out)<=limit)return out
  }
  // Keep the first result and all evidence in the small menu. A secondary
  // unsourced reference note can remain accessible by its open_record id.
  if((extra.lessonHints||extra.lessonLookup?.id)&&!page.ambiguous&&!page.threadWork){
    for(let i=(page.items?.length??0)-1;i>0;i--){
      const r=page.items[i]
      if(r.interpretation||r.reviewRefs||r.needsReview||r.pointer||!r.id)continue
      if(extra.lessonIndex){
        if(r.kind!=='note'||r.applicability!=='reference'||r.origin!=='mcp'||r.source||r.refs||r.keep)continue
      }else if(r.applicability!=='observation'||!['progress','done','evidence'].includes(r.kind))continue
      out.items=page.items.with(i,{id:r.id,kind:r.kind,pointer:true})
      if(size(out)<=limit)return out
    }
  }
}

// A small title menu is not the expanded directory. Seeing a title must not
// suppress a later lookup of the revision or the applicability excerpt.
function shortMenu(page,{hints,directory,work,stage,ctx,limit,directories}){
  const now=Date.now()
  const key=row=>digest(JSON.stringify(['titles',ctx.thread,work,stage,row]))
  const rows=[],titles=new Set()
  for(const row of [...hints,...directory]){
    const hit=hints.some(x=>x.id===row.id)
    if(!hit&&directories.get(key(row))>now)continue
    const title=clip(row.title,44)
    if(titles.has(title))continue
    titles.add(title)
    rows.push({title:title+(row.partReview?'（核批注）':''),key:hit?null:key(row)})
    if(rows.length===3)break
  }
  if(!rows.length)return page
  const first=hints[0]
  const target={next:'lessons',...(work&&{work})}
  const browse={...target,compact:true,stage}
  const direct=first&&{...target,id:first.id,revision:first.revision,...(first.partReview&&{partReview:true})}
  const use=first?'首项按编号版本，其余用标题作 query 查 lessons。影响做法时先核条件和反例。':
    '仅供选择。影响做法时用 lessons 核条件、反例和批注。'
  for(let n=rows.length;n>0;n--){
    const lessonIndex=rows.slice(0,n).map(row=>row.title)
    const variants=[
      {lessonIndex,lessonLookup:direct??browse,lessonUse:use},
      {lessonIndex,lessonLookup:direct??browse},
      ...(direct?[{lessonIndex,lessonLookup:browse}]:[]),
      {lessonIndex,lessonUse:'影响做法时按标题查 lessons'},
      ...(n===1?[{lessonIndex}]:[])
    ]
    for(const extra of variants){
      const result=insert(page,extra,limit,true)
      if(!result)continue
      for(const row of rows.slice(0,n)){
        if(!row.key)continue
        if(directories.size>=64)directories.delete(directories.keys().next().value)
        directories.set(row.key,now+300000)
      }
      return result
    }
  }
  // No room for a title. Keep a short route to the stage and leave the
  // unseen directory eligible for a retry, without dropping evidence.
  return insert(page,{lessonLookup:browse},limit,true)??page
}

// Called only after the main response has been packed. Neither search cues
// nor a notebook hit are inputs to work selection, ownership or the receipt.
export function methodHead(db,page,{args,input,ctx,limit,directories}){
  const {stage,lessonQueries}=args
  const staged=ctx.origin==='mcp'&&decisionStages.includes(stage)
  if(ctx.origin==='hook'||args.at||args.known||args.offset||stage==='routine'||
    sensitiveInput(input)||!input.trim()||lessonQueries!==undefined&&
      (!Array.isArray(lessonQueries)||lessonQueries.some(sensitiveInput)))return page
  if(!staged&&(page.ambiguous||limit<(stage?1400:1700)))return page
  // No guessing which project a general question, or a change of subject,
  // belongs to. A child can read the shared index without its parent's inbox.
  const work=!page.ambiguous&&!page.threadWork&&page.work?.id!=='inbox'&&
    (!ctx.child||args.work===page.work?.id)?page.work?.id:undefined
  const small=staged&&limit<1400&&(ctx.thread||ctx.child)
  const {hints,directory}=takeSnapshot(db,()=>({
    hints:lessonHints(db,{work,query:input,alternatives:lessonQueries,limit:staged?5:2,menuStage:small?stage:undefined}),
    directory:staged?lessonDirectory(db,{work,stage}):[]
  }))
  // A child has no independent thread key on some hosts. Never suppress
  // another child's first read or advance a parent's browsing cursor.
  if(small)return shortMenu(page,{hints,directory,work,stage,ctx,limit,
    directories:ctx.child?new Map():directories})
  const relevant=hints.slice(0,2).map(({id,revision,scope,title,partReview})=>({
    id,revision,scope,title:clip(title,78),...(partReview&&{partReview:true})
  }))
  let out=page
  if(limit>=1400){
    for(let n=relevant.length;n>0;n--){
      const result=insert(page,{lessonHints:relevant.slice(0,n)},limit,staged&&n===1)
      if(result){out=result;break}
    }
  }
  if(!staged)return out
  const now=Date.now()
  const key=item=>ctx.thread&&digest(JSON.stringify([ctx.thread,work,stage,item]))
  const options=directory.filter(item=>!relevant.some(h=>h.id===item.id)&&
    !(directories.get(key(item))>now))
  if(limit>=1400&&options.length&&(!relevant.length||out.lessonHints)){
    const room=Math.min(950,Math.floor(limit*0.3))
    // Prefer a wider choice of titles over optional applicability excerpts.
    for(let n=options.length;n>0;n--){
      const rows=options.slice(0,n)
      const variants=[rows,rows.map(({when,...ref})=>ref)]
      const packed=variants.filter(list=>size(list)<=room)
        .map(list=>insert(out,{lessonOptions:list},limit,false)).find(Boolean)
      const result=packed??(n===1&&!out.lessonHints&&insert(out,{lessonOptions:variants[1]},limit,true))
      if(result){out=result;break}
    }
  }
  if(out===page&&(relevant.length||options.length)){
    const first=relevant[0]
    const target={next:'lessons',...(work&&{work})}
    const lookup=first?{...target,id:first.id,revision:first.revision,...(first.partReview&&{partReview:true})}:
      {...target,compact:true,stage}
    out=insert(page,{lessonLookup:lookup},limit,true)??page
  }
  // An opaque ID is not enough to choose between different interpretations.
  // Preserve a readable, optional index even when the packet is very small.
  // Do not turn a stage-only match into a specific recommendation.
  if(out.lessonLookup?.id&&hints.length>1){
    const titles=[...new Set(hints.map(h=>clip(h.title,33)))].slice(0,4)
    for(let n=titles.length;n>=2;n--){
      const small=insert(out,{lessonIndex:titles.slice(0,n)},limit,true)
      if(small){out=small;break}
    }
  }
  // Deduplicate only the entries actually emitted, never a candidate list
  // discarded under budget pressure. A revised title or caution is new.
  if(ctx.thread)for(const row of out.lessonOptions??[]){
    const item=options.find(x=>x.id===row.id)
    if(directories.size>=64)directories.delete(directories.keys().next().value)
    directories.set(key(item),now+300000)
  }
  return out
}

// A newly created work has no history of its own. A general, stage-specific
// index travels one hop on this live connection. No input text, prior work,
// private reference or result survives this transition.
export function methodTurn(now=Date.now){
  const pending=new Map(),ttl=3*60000
  return {
    observe(ctx,args,input){
      if(ctx.origin!=='mcp'||ctx.child||!ctx.thread)return
      pending.delete(ctx.thread)
      if(args.at||args.known||args.offset||!decisionStages.includes(args.stage)||
        sensitiveInput(input)||!input.trim()||args.lessonQueries!==undefined&&
        (!Array.isArray(args.lessonQueries)||args.lessonQueries.some(sensitiveInput)))return
      if(pending.size>=64)pending.delete(pending.keys().next().value)
      pending.set(ctx.thread,{turn:ctx.turn,stage:args.stage,expires:now()+(ctx.turn?ttl:45000)})
    },
    fresh(db,work,ctx){
      if(ctx.origin!=='mcp'||ctx.child||!ctx.thread)return work
      const item=pending.get(ctx.thread)
      pending.delete(ctx.thread)
      if(!item||item.turn!==ctx.turn||item.expires<=now()||sensitiveInput(work.title)||!work.present)return work
      const {stage}=item
      const menu=takeSnapshot(db,()=>{
        const direct=lessonHints(db,{query:work.title,menuStage:stage,limit:4})
        const choices=lessonDirectory(db,{stage})
        const ids=new Set(direct.map(r=>r.id))
        return [...direct,...choices.filter(c=>!ids.has(c.id))].slice(0,4)
      })
      if(!menu.length)return work
      // A short title is a route, not a substitute for the conditions.
      return {...work,methodIndex:{stage,items:menu.map(({id,revision,title,when,partReview})=>
         ({id,revision,title:clip(title,44),when:clip(when,36),...(partReview&&{partReview:true})})),
        use:'先按当前用途选适用项。若会影响选择，用 lessons 读编号和版本，核原文、条件与反例后再定做法。无关可直接跳过。'}}
    }
  }
}
