import {sensitiveInput} from './host.mjs'
import {tokens} from './journal.mjs'
import {decisionStages} from './stages.mjs'
import {readPlan} from './store.mjs'
import {termsFor} from './vocabulary.mjs'

// Only the original in-process page carries this route. It is never part
// of a hook, serialized recall, snapshot, receipt, or subsequent turn.
const candidate=Symbol('observation')
const tentative=/(?:假设|假如|假定|如果|要是|举例|比如|比方说|设想|推测|未经?核实|待核实|未验证|待验证|尚未确认|未经证实|模拟数据|虚构|\b(?:hypothetical|suppose|if|assuming|unverified|fictional)\b)/iu
const fold=s=>s.normalize('NFKC').toLowerCase()

// Require literal subject matter from the question itself. A high index
// score can also come from synonyms, a prior revision, or the work name.
function subjectMatch(input,work){
  let q=fold(input)
  for(const name of [work.title,work.project])if(name)q=q.replaceAll(fold(name),' ')
  q=q.replace(/核对|确认|复核|检查|查看|结果|情况|进度|进展|记录|证据|原件|最近|目前|相关|之前|最新/gu,' ')
  // The history search is bounded, but every literal token of an already
  // returned record may be checked against the complete spoken request.
  // Limit each tokenization separately, so a long preamble cannot exhaust
  // the 40-term cap before the subject at the end of the question.
  const terms=new Set(termsFor(q,tokens).direct)
  for(let i=32;i<q.length;i+=32)
    for(const t of tokens(q.slice(i-2,i+32),true))terms.add(t)
  const passages=new Set(),details=new Set()
  for(const span of q.match(/\p{Script=Han}{4,}/gu)??[]){
    const chars=Array.from(span)
    for(let i=3;i<chars.length;i++){
      const a=chars[i-3]+chars[i-2],b=chars[i-2]+chars[i-1],c=chars[i-1]+chars[i]
      if(a===b||b===c||a===c||!terms.has(a)||!terms.has(b)||!terms.has(c))continue
      if(/^(?:现场|实际|执行|测试|验证|使用|操作|测量|功能|评估|分析|完成|效果|反馈|如何|怎么样)+$/.test(a+c))continue
      passages.add(a+c)
      if(i+2<chars.length)details.add(a+c+chars[i+1]+chars[i+2])
    }
  }
  const latin=[...terms].filter(w=>/^[a-z][a-z0-9_]{3,}$/.test(w)&&
    !/^(?:what|when|where|which|that|this|about|have|does|could|would|with|from|latest|please|check|status|update|results|current|progress|evidence|report|review)$/.test(w))
  return row=>{
    const title=fold(row.title),body=fold(row.body)
    for(const text of passages)if(title.includes(text))return true
    for(const text of details)if(body.includes(text))return true
    if(latin.length<2)return false
    const words=new Set(tokens(title+' '+body))
    return latin.some(w=>title.includes(w))&&latin.filter(w=>words.has(w)).length>=2
  }
}

export function retainObservation(db,page,rows,args,input){
  if(!decisionStages.includes(args.stage)||args.known||args.at||args.offset||
    page.threadWork||page.ambiguous||page.work.id==='inbox'||sensitiveInput(input)||input.length>16000||
    args.lessonQueries!==undefined&&
    (!Array.isArray(args.lessonQueries)||args.lessonQueries.some(sensitiveInput)))return
  // A hypothetical in the question is not a reason to hide evidence in
  // an explicitly chosen work. Nothing below interprets or authorizes an
  // action. Avoid routing an optional excerpt across a sampled selection.
  if(input.length>2000&&args.work!==page.work.id)return
  const matches=subjectMatch(input,page.work)
  const hits=rows.filter(r=>r.kind==='evidence'&&r.work===page.work.id&&r.state==='current'&&
    r.score>0&&r.source?.trim()&&r.body?.trim()&&!r.interpretation&&!r.frame&&!r.sourceCheck&&
    !r.expired&&!r.overriddenBy&&!r.partialEdit&&!r.partialOf&&!r.needsReview&&!r.reviewRefs&&
    !r.predatesDecision&&!r.replacedBy&&matches(r))
  if(!hits.length)return
  // Only the bounded search hits, by primary key. The complete text can
  // contain a qualification outside the preview. An earlier phase or a
  // backfill cannot hide a newer, qualifying hit on the same subject.
  const live=readPlan(db,`WITH current AS MATERIALIZED (
    SELECT w.id,coalesce(s.phase,1) AS phase,
      CASE WHEN s.phase>1 THEN (SELECT occurred FROM continuity_actions a
        WHERE a.work=w.id AND a.phase=s.phase AND a.kind='phase' ORDER BY a.seq DESC LIMIT 1)
        ELSE w.created END AS since
    FROM works w LEFT JOIN continuity_state s ON w.id=s.work WHERE w.id=? AND w.present=1)
    SELECT j.key,e.body,e.reason,e.keep,e.next,p.phase FROM current p
    CROSS JOIN json_each(?) j CROSS JOIN events e ON e.id=j.value AND e.work=p.id
    WHERE e.occurred>=p.since AND e.recorded>=p.since ORDER BY j.key`)
  for(const full of live.iterate(page.work.id,JSON.stringify(hits.map(r=>r.id)))){
    const row=hits[full.key]
    if(row.output&&row.output.phase!==full.phase)continue
    const text=[row.title,row.source,full.body,full.reason,full.keep,full.next].join('\n')
    if(sensitiveInput(text)||tentative.test(text)||/^(?:未知|无|暂无|待补|待查|unknown|none|n\/?a)$/i.test(row.source.trim()))continue
    Object.defineProperty(page,candidate,{value:{id:row.id,title:row.title,phase:full.phase}})
    return
  }
}

// Attach only after final decision packing. Never quote evidence as a rule,
// remove an instruction, alter a receipt or substitute a different work.
export function observationHead(page,packed,{ctx,limit,args,input}){
  const pick=page[candidate]
  if(!pick||ctx.origin!=='mcp'||(!ctx.thread&&!ctx.child)||args.at||args.known||args.offset||
    !decisionStages.includes(args.stage)||sensitiveInput(input)||packed.work?.id!==page.work.id||
    packed.ambiguous||packed.threadWork||packed.stepDelivery?.state==='stale'||
    packed.handoff&&packed.handoff.phase!==pick.phase||
    packed.items?.some(r=>r.id===pick.id))return packed
  const lookup={next:'open_record',id:pick.id}
  const out={...packed,observationLookup:lookup}
  let fallback
  function fit(){
    const titled={...out,observationLookup:{...lookup,title:pick.title}}
    if(JSON.stringify(titled).length<=limit)return titled
    if(!fallback&&JSON.stringify(out).length<=limit)fallback={...out}
  }
  let result=fit()
  if(result)return result
  if(args.work===packed.work.id&&out.matches?.length){
    out.matches=out.matches.map(({id})=>({id}))
    out.partial=true
    result=fit()
    if(result)return result
  }
  for(const key of ['location','preferences','note']){
    if(!out[key])continue
    delete out[key]
    out.partial=true
    result=fit()
    if(result)return result
  }
  // A stable goal id still reopens its own turn locator. Keep the entire
  // quote, all dates, boundaries and external sources in the packet.
  for(let i=(out.items?.length??0)-1;i>=0;i--){
    const row=out.items[i]
    if(row.kind!=='goal'||!/^e_[a-f0-9]{32}$/.test(row.id)||!row.body||
      !/^codex:\/\/threads\/[a-f0-9-]{36}(?:#turn-[a-f0-9-]{36})?$/i.test(row.source))continue
    const {source,...item}=row
    out.items=out.items.with(i,item)
    out.partial=true
    result=fit()
    if(result)return result
  }
  return fallback??packed
}
