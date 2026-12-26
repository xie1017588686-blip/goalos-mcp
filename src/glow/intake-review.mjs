import {check,clean,digest,readPlan,tx} from './store.mjs'
import {getWork,lastSeq} from './journal.mjs'
import {recordWithBasis} from './points.mjs'
import {sessionFromMeta} from './session.mjs'
import {takeSnapshot} from './brief.mjs'
import {continuity} from './continuity.mjs'
import {checkId,exclusions,omissionReasons,splitInput,validInput} from './accounting.mjs'

const int={type:'integer',minimum:0}
export const reviewInputSchema={type:'object',additionalProperties:false,required:['work'],properties:{
  work:{type:'string',description:'先按工作列出未核回执。'},
  check:{type:'string',description:'coverage 或列表中的单条回执编号。不传 check 和 event 则分页查本工作。'},
  event:{type:'string',description:'只读核对本工作缺少同源回执的旧口语记录，使用 work_brief 返回的事件 id。只可与 work、query 同用。'},
  offset:{...int,description:'上页的 nextOffset。列表和单条分别翻页。'},
  revision:{type:'string',description:'翻页或补核须传同一列表或同一回执的 revision。'},
  query:{type:'string',description:'可选。临时对比该条非敏感原件。check 只核宿主已比对过的整条，event 可只读查旧引文。不得拼接历史、传入私密内容或转述。'},
  omit:{type:'array',maxItems:30,minItems:1,description:'仅现任可补核已读的背景。须带 check、query、revision 与当版 expected、generation、phase。不得省略独立要求。',items:{
    type:'object',additionalProperties:false,required:['ids','reason'],properties:{
      ids:{type:'array',minItems:1,maxItems:180,items:{type:'integer',minimum:1}},
      reason:{type:'string',enum:omissionReasons}
    }}},
  expected:int,generation:int,phase:int
}}

function verifyPage(args,revision,count){
  const offset=args.offset??0
  check(Number.isSafeInteger(offset)&&offset>=0&&(offset===0||offset<count),'沿用上一页的 nextOffset')
  if(offset||args.omit!==undefined||args.revision!==undefined)
    check(args.revision===revision,'核对记录已变或版本不符，请从本列表或本条第一页重读',409)
  return offset
}
function summary(row,r){
  return {check:row.id,time:row.recorded,source:row.source,scope:row.scope,status:r.status,
    total:r.total,unchecked:r.unchecked,quantities:r.quantities,declined:r.declined,
    ...(!r.missing.length&&r.declined>0&&{declinedOnly:true,warning:'没有待查片段，仍有 '+r.declined+' 项未采纳。须核对拒绝原因，不能按空列表放行。'}),
    ...(r.rechecked&&{rechecked:r.rechecked})}
}
// A saved quotation and an input digest can identify a piece of evidence.
// Neither says the host witnessed that message or that all clauses were read.
function legacyQuote(db,work,args){
  check(Object.keys(args).every(k=>['work','event','query'].includes(k)),'旧引文仅可只读对比，不与回执或处置参数混用')
  const event=clean(args.event,100,true)
  const row=readPlan(db,'SELECT e.source,e.origin,e.recorded,e.occurred,e.body,p.quote,p.offset,p.evidence '+
    'FROM glow_points p JOIN events e ON e.id=p.event AND e.work=p.work WHERE p.work=? AND p.event=?').get(work,event)
  check(row&&['mcp','local'].includes(row.origin)&&row.quote&&row.body===row.quote&&row.source&&
    /^[a-f0-9]{64}$/.test(row.evidence)&&Number.isSafeInteger(row.offset)&&row.offset>=0,
    '本工作找不到可对比的旧口语原引文',404)
  const linked=readPlan(db,"SELECT c.id FROM glow_checks c JOIN json_each(c.receipt,'$.ranges') x "+
    "WHERE c.work=? AND c.source=? AND json_extract(x.value,'$[2]')=? ORDER BY c.recorded DESC LIMIT 1").get(work,row.source,event)
  if(linked)check(false,'这条记录已有同源回执，请用 check '+linked.id+' 核对',409)
  validInput(row.source)
  validInput(row.quote)
  const view={work,event,scope:'unlinked',status:'review',readOnly:true,referenceOnly:true,
    source:row.source,origin:row.origin,recorded:row.recorded,occurred:row.occurred,
    quote:row.quote,start:row.offset,end:row.offset+row.quote.length}
  const caution='来源按旧记录显示。缺少同源回执，不能证明宿主核验、输入完整或当前授权。'
  if(args.query===undefined)return {...view,note:'按 source 找到单条非敏感原件后可带 query 只读比对。'+caution}
  const raw=args.query
  validInput(raw)
  check(raw.length<=16000&&raw.isWellFormed(),'请提供完整有效的非敏感文字')
  // Match literal UTF-16 positions, including overlapping occurrences. Do not
  // trim, normalize punctuation, or promote a unique substring to a full match.
  const digestMatch=digest(raw)===row.evidence
  const first=raw.indexOf(row.quote)
  let occurrences=0
  for(let i=first;i>=0;i=raw.indexOf(row.quote,i+1))occurrences++
  const atRecordedOffset=raw.startsWith(row.quote,row.offset)
  const note=digestMatch&&atRecordedOffset?'整条输入摘要和原位置引文均相符。':
    digestMatch?'输入摘要相符，但原位置引文不符，需另核。':
    occurrences?'仅当前文字中的引文片段相符，整条输入摘要不符。':'整条输入摘要不符，当前文字中没有该引文。'
  return {...view,digestMatch,occurrences,unique:occurrences===1,atRecordedOffset,
    ...(occurrences===1&&{matchStart:first}),note:note+(occurrences>1?'引文出现多次，位置不唯一。':'')+caution}
}
function pending(db,work,args){
  check(args.query===undefined&&args.omit===undefined,'先选一条回执再核对原件')
  // Use only location metadata to bind page order. A later omission is a
  // journal event, even though it deliberately leaves the old timestamp intact.
  const count=readPlan(db,'SELECT count(*) n FROM glow_unchecked WHERE work=?').get(work).n
  const checkpoint=readPlan(db,'SELECT max(rowid) n FROM glow_checks WHERE work=?').get(work).n
  const revision=digest(JSON.stringify([work,lastSeq(db,work),checkpoint,count]))
  const offset=verifyPage(args,revision,count)
  const items=readPlan(db,'SELECT r.* FROM glow_unchecked u JOIN glow_checks r ON r.id=u.id AND r.work=u.work '+
    'WHERE u.work=? ORDER BY u.recorded DESC,u.id LIMIT 8 OFFSET ?').all(work,offset).map(row=>summary(row,JSON.parse(row.receipt)))
  return {work,revision,pending:count,...(offset+items.length<count&&{nextOffset:offset+items.length}),
    items,readOnly:true,note:'带 check 单查该条。原件未找回时只保留位置，不用当轮话替代。'}
}
function fromOriginal(work,row,r,raw){
  const match=/^codex:\/\/threads\/([a-f0-9-]{36})#turn-([a-f0-9-]{36})$/.exec(row.source)
  check(row.scope==='host'&&r.scope==='host'&&match,'原回执缺少独立宿主对照或轮次，只可查位置',409)
  const original=sessionFromMeta({threadId:match[1],'x-codex-turn-metadata':{turn_id:match[2]}})
  const query=validInput(raw)
  check(query.isWellFormed()&&original.turn&&original.source===row.source&&checkId(work,original,digest(query))===row.id,
    '与该工作、原会话及轮次的回执不符，不能凭转述补核',409)
  const parts=splitInput(query)
  check(parts.length===r.total,'切分规则不同，请保留原待核项',409)
  return parts
}
function reconcile(db,args,ctx,row,r){
  const work=row.work
  check(!ctx.child&&ctx.thread&&ctx.origin==='mcp','仅本工作现任可补核',403)
  const live=continuity(db,'inspect',{work,limit:1},ctx)
  check(live.owner==='self','仅本工作现任可补核',403)
  check(live.generation===args.generation&&live.phase===args.phase&&lastSeq(db,work)===args.expected,
    '工作或接续关系已变，请重新核对 brief',409)
  const skip=exclusions(args.omit,r.total),ids=Object.keys(skip).map(Number)
  check(args.omit.every(group=>Object.keys(group).every(k=>k==='reason'||k==='ids')),'仅使用待核编号和省略原因')
  const gaps=new Set(r.missing)
  check(ids.length&&ids.length<=180&&ids.every(i=>gaps.has(i)),'仅补核该条尚未处理的编号，一次至多 180 项')
  const before=gaps.size
  Object.assign(r.skip,skip)
  r.missing=r.missing.filter(id=>!skip[id])
  r.amounts=r.amounts.filter(id=>!skip[id])
  if(r.blocked)r.blocked=r.blocked.filter(id=>!skip[id])
  if(r.positions)for(const id of ids)delete r.positions[id]
  if(r.unverified)r.unverified=r.unverified.filter(q=>!skip[q.id])
  r.omitted=Object.keys(r.skip).length
  r.unchecked=r.missing.length
  r.quantities=r.amounts.length
  // Neither an unlocated rejection nor a valid hold is resolved by this review.
  r.status=r.unchecked||r.declined?'review':'accounted'
  const event=recordWithBasis(db,{work,expected:args.expected,generation:live.generation,phase:live.phase,
    kind:'evidence',audience:'background',title:'补核原输入的省略项',source:row.source,
    body:'原核对时间 '+row.recorded+'。回执 '+row.id+'。本次核对后待查片段从 '+before+' 项减至 '+r.unchecked+
      ' 项，未采纳的要点仍有 '+r.declined+' 项。仅核对编号，不改变用户决定。'+
      omissionReasons.filter(reason=>ids.some(i=>skip[i]===reason)).map(reason=>reason+' '+ids.filter(i=>skip[i]===reason).join('、')).join('。'),
    refs:r.rechecked?[r.rechecked.event]:[]},ctx.origin,ctx)
  r.rechecked={time:event.recorded,event:event.id}
  db.prepare('UPDATE glow_checks SET receipt=? WHERE work=? AND id=?').run(JSON.stringify(r),work,row.id)
  if(r.status==='accounted')db.prepare('DELETE FROM glow_unchecked WHERE work=? AND id=?').run(work,row.id)
  return event.seq
}

export function reviewInput(db,args,ctx={}){
  check(Object.keys(args).every(k=>Object.hasOwn(reviewInputSchema.properties,k)),'仅核对既有回执，不能接手或修改判断')
  const work=clean(args.work,120,true),write=args.omit!==undefined
  return (write?tx:takeSnapshot)(db,()=>{
    check(work!=='inbox'&&getWork(db,work).present===1,'先定位当前工作')
    if(args.event!==undefined)return legacyQuote(db,work,args)
    if(args.check===undefined)return pending(db,work,args)
    const id=clean(args.check,64,true)
    const row=readPlan(db,'SELECT * FROM glow_checks WHERE work=? AND id=?').get(work,id)
    check(row,'本工作找不到该回执',404)
    const r=JSON.parse(row.receipt)
    const version=()=>digest(JSON.stringify([work,id,row.source,row.recorded,r]))
    let offset=verifyPage(args,version(),r.missing.length)
    const parts=args.query===undefined?null:fromOriginal(work,row,r,args.query)
    let expected
    if(write){
      check(parts,'须先对回这一条非敏感宿主原件')
      expected=reconcile(db,args,ctx,row,r)
      offset=0
    }
    const quantities=new Set(r.amounts)
    const blocked=new Set(r.blocked)
    const items=r.missing.slice(offset,offset+16).map(id=>{
      const part=parts?.[id-1]
      const [start,end]=part?[part.start,part.end]:r.positions?.[id]||[]
      const evidence=start===undefined?[]:[...new Set(r.ranges.filter(([a,b,e])=>a<end&&b>start&&/^e_[0-9a-f]{32}$/.test(e)).map(range=>range[2]))]
      return {id,...(blocked.has(id)&&{overLimit:true}),...(quantities.has(id)&&{quantity:true}),
        ...(start!==undefined&&{start,end}),...(evidence.length&&{evidence}),...(part&&{text:part.text,referenceOnly:true})}
    })
    return {work,...summary(row,r),revision:version(),readOnly:!write,...(write&&{expected}),
      ...(offset+items.length<r.missing.length&&{nextOffset:offset+items.length}),
      items,...(r.unverified?.length&&{unverified:r.unverified}),
      note:(parts?'已对回原回执。这里只列原先待核的片段，不是当前委托。':'按 source 回查原件。未找回时保留待核。')+
        (row.scope==='host'?'仅已读的背景可按编号补核，独立要求留待核对。':'提交片段无独立宿主对照，只可查看定位。')+
        (r.declined?'未采纳的要点仍须独立复核。':'')}
  })
}
