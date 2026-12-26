import {check, readPlan, tx} from './store.mjs'
import {getWork, lastSeq, windows, judgmentEvent, clip} from './journal.mjs'
import {inputScope} from './objective.mjs'
import {annotate} from './points.mjs'
import {referenceCues} from './reliance.mjs'
import {continuity} from './continuity.mjs'
import {takeSnapshot} from './brief.mjs'
import {lapsedSQL, limitClock, localOverrides} from './validity.mjs'
import {closedRequests,linkedMilestones} from './milestone.mjs'
import {briefPage,briefPageSchema} from './brief-pages.mjs'

const event={type:'string',pattern:'^e_[0-9a-f]{32}$'}
const ids=description=>({type:'array',items:event,uniqueItems:true,maxItems:24,description:description+' 长工作用 page 分批。'})
const integer={type:'integer',minimum:0}
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const fields={
  work:{type:'string'},role:{type:'string',enum:['executor','challenger']},
  generation:integer,phase:integer,expected:integer,
  scope:ids('从 brief 选本项所需的现行目的、限制和选择。例子只供执行者参考。'),
  materials:ids('已定位的原始材料编号，按需单独提供脱敏原料。'),
  advice:ids('有出处的建议编号，不当作用户决定。'),
  counter:ids('实际查到的反证编号，不当作已定结论。')
}
const groups=['scope','materials','advice','counter']
export const workBriefSchema=object({
  ...fields,page:briefPageSchema,
  previous:{...object(fields,['work','role','generation','phase','expected','scope']),description:'上次 receipt。只作选项与版本索引，逐项重查。'},
  replace:{type:'array',maxItems:8,items:object({before:event,after:event}),description:'单项更正只填旧、新编号和当前 expected。'},
  neutral:ids('限独审。由现任逐项核准整段原话和原料均可公开，不含倾向、私密、答案、范例或权限。每次生成前重新核对。'),
  outside:ids('仅列现任逐条核实属于其他对象的当前约定，不可与 scope 重复。不能解除限制或跳过待核边界。'),
  budget:{type:'integer',minimum:256,maximum:24000}
},['work','role'])

const validID=id=>typeof id==='string'&&/^e_[a-f0-9]{32}$/.test(id)
function validKeys(value,schema){
  return value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(value,k))
}
function selection(args){
  const {work,role,previous,replace=[],budget=6000}=args
  check(validKeys(args,workBriefSchema)&&workBriefSchema.properties.role.enum.includes(role),'请明确工作和接收角色')
  check(Number.isSafeInteger(budget)&&budget>=256&&budget<=24000,'预算范围 256 至 24000')
  if(previous!==undefined)check(validKeys(previous,workBriefSchema.properties.previous)&&previous.work===work&&previous.role===role,'回执与本次工作或角色不符')
  for(const input of [args,previous].filter(Boolean)){
    for(const key of ['expected','phase','generation'])if(Object.hasOwn(input,key))
      check(Number.isSafeInteger(input[key])&&input[key]>=0,'版本有误')
    for(const key of [...groups,'neutral','outside'])if(Object.hasOwn(input,key)){
      const a=input[key]
      check(Array.isArray(a)&&a.length<=24&&a.every(validID)&&new Set(a).size===a.length,'请核对记录编号。每组最多 24 项，长工作请用 page 分批')
    }
  }
  if(args.page!==undefined){
    check(validKeys(args.page,briefPageSchema)&&previous===undefined&&args.replace===undefined,'分页不接受旧版回执或替换参数')
    return {budget}
  }
  const lists={}
  for(const key of groups){
    const list=args[key]??previous?.[key]??[]
    if(list.length)lists[key]=[...list]
  }
  check(lists.scope?.length,'先从 brief 选本次要处理的要点')
  check(Array.isArray(replace)&&replace.length<=8,'最多单独更新八项')
  const used=new Set()
  for(const pair of replace){
    check(previous&&validKeys(pair,workBriefSchema.properties.replace.items)&&validID(pair.before)&&validID(pair.after)&&
      !used.has(pair.before)&&pair.before!==pair.after,'请核对本次修订的旧、新编号')
    const key=groups.find(k=>previous[k]?.includes(pair.before))
    check(key&&lists[key]?.includes(pair.before),'只替换原回执里的一项')
    lists[key][lists[key].indexOf(pair.before)]=pair.after
    used.add(pair.before)
  }
  const keys=Object.values(lists).flat()
  check(keys.length<=32&&new Set(keys).size===keys.length,'一次最多 32 项，长工作请用 page 分批。不能混用角色')
  return {keys,lists,budget}
}

// Restrict the lookup before expanding any dependencies. No title, source path,
// author, advice or free-form metadata can pass through to a blind packet.
function inspect(db,work,keys,clock,paged=false){
  const {at,known}=clock
  const rows=readPlan(db,`SELECT e.id,e.seq,e.kind,e.origin,e.source,e.refs,e.replaces,e.effective,e.occurred,
    ${paged?'e.body,e.keep,e.reason':'substr(e.body,1,601) AS body'},c.info,n.id AS replacedBy,
    EXISTS(SELECT 1 FROM glow_basis b WHERE b.event=e.id) AS derived
    FROM events e LEFT JOIN glow_context c ON e.id=c.event
    LEFT JOIN events n ON n.replaces=e.id AND n.occurred<=? AND n.effective<=? AND n.recorded<=?
    WHERE e.work=? AND e.id IN (SELECT value FROM json_each(?)) AND e.recorded<=?`)
    .all(at,at,known,work,JSON.stringify(keys),known)
  return new Map(referenceCues(db,annotate(db,rows,clock),clock).map(r=>[r.id,r]))
}
function problem(r,clock,phase){
  if(r.replacedBy||r.overriddenBy)return {reason:'superseded',after:r.overriddenBy||r.replacedBy}
  if(r.expired||r.kind==='withdraw'||r.effective>clock.at||r.occurred>clock.at)return {reason:'inactive'}
  if(r.partialEdit)return {reason:'fragment',changes:r.partialEdit.changes.map(x=>x.by)}
  if(r.needsReview)return {reason:'basis',changes:r.changedBasis}
  if(r.reviewRefs)return {reason:'citation',refs:r.reviewRefs}
  if(r.sourceCheck)return {reason:'source'}
  if(r.frame&&r.frame.phase!==phase||r.output&&r.output.phase!==phase)return {reason:'phase'}
  if(r.info&&JSON.parse(r.info).aspect==='open'||r.interpretation?.kind==='uncertain')return {reason:'uncertain'}
}

// Only explicit basedOn edges propagate change. A citation does not invalidate
// a derived result. The bounded list is for the controller, never an order.
function dependents(db,work,roots,{at,known}){
  if(!roots.length)return {}
  const rows=readPlan(db,`WITH RECURSIVE affected(id) AS (
    SELECT value FROM json_each(?) UNION
    SELECT b.event FROM glow_basis b JOIN affected a ON a.id=b.basis
  ) SELECT e.id FROM affected a JOIN events e ON e.id=a.id WHERE e.work=?
    AND e.id NOT IN (SELECT value FROM json_each(?)) AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
    AND NOT EXISTS(SELECT 1 FROM events n WHERE n.replaces=e.id AND n.effective<=? AND n.occurred<=? AND n.recorded<=?)
    ORDER BY e.seq DESC LIMIT 17`).all(JSON.stringify(roots),work,JSON.stringify(roots),at,at,known,at,at,known)
  return rows.length?{affected:rows.slice(0,16).map(r=>r.id),...(rows.length>16&&{moreAffected:true})}:{}
}

// Match brief.goalFocus.checks across turns, not just the utterance containing
// the chosen goal. A sequence number only confirms freshness, never coverage.
// A disputed restriction remains a boundary until it is resolved.
function outsideLimits(db,work,scope,outside,clock,since){
  const {at,known}=clock
  const skip=[...scope,...localOverrides(db,work,at,known).keys(),...closedRequests(db,work,clock)]
  const rows=readPlan(db,`SELECT e.id, e.id IN (SELECT value FROM json_each(?)) AS excluded
    FROM events e LEFT JOIN glow_points p ON p.event=e.id
    LEFT JOIN glow_limits l ON l.event=e.id LEFT JOIN glow_context c ON c.event=e.id
    LEFT JOIN glow_carry k ON k.event=e.id
    WHERE e.work=? AND e.occurred<=? AND e.effective<=? AND e.recorded<=?
    AND (p.lane IN ('position','pause','keep','request')
      OR (p.event IS NULL AND e.origin='ui' AND e.kind IN ('hold','reject','decision','change'))
      OR ((p.lane='goal' OR (p.event IS NULL AND e.origin='ui' AND e.kind='goal'))
        AND (k.event IS NOT NULL OR c.aspect IN ('scope','time','delivery','quality') OR e.seq>?)))
    AND e.id NOT IN (SELECT value FROM json_each(?)) AND (l.event IS NULL OR NOT ${lapsedSQL()})
    AND NOT EXISTS(SELECT 1 FROM events n WHERE n.replaces=e.id AND n.occurred<=? AND n.effective<=? AND n.recorded<=?)
    ORDER BY excluded DESC,e.seq DESC LIMIT ?`).all(JSON.stringify(outside),work,at,at,known,since,
      JSON.stringify(skip),...limitClock(at,known),at,at,known,12+outside.length)
  return {invalid:rows.filter(r=>r.excluded).length!==outside.length,missing:rows.filter(r=>!r.excluded).map(r=>r.id)}
}

// A repeated example may reuse an older point ID whose original hash and
// offset describe a different turn. Compare half-open UTF-16 spans within
// each receipt only. Identical words at another position are not an overlap.
function referenceOverlaps(db,work,scope,indexed){
  return new Set(readPlan(db,`SELECT DISTINCT json_extract(p.value,'$[2]') AS id
    FROM glow_checks c JOIN json_each(c.receipt,'$.ranges') p
    JOIN json_each(c.receipt,'$.ranges') x
    JOIN glow_points r ON r.event=json_extract(x.value,'$[2]') AND r.work=c.work AND r.lane='reference'
    WHERE c.work=? AND json_extract(p.value,'$[2]') IN (SELECT value FROM json_each(?))
    ${indexed?"AND c.id IN (SELECT receipt FROM glow_brief_links WHERE work=? AND role='challenger' AND event IN (SELECT value FROM json_each(?)))":''}
    AND json_extract(p.value,'$[0]')<json_extract(x.value,'$[1]')
    AND json_extract(x.value,'$[0]')<json_extract(p.value,'$[1]')`)
    .all(work,JSON.stringify(scope),...(indexed?[work,JSON.stringify(scope)]:[])).map(row=>row.id))
}

// An unanswered gap in some other conversation does not stop this one.
// Link coverage via the actual event spans, not a title or full input text.
function unchecked(db,work,ids,indexed){
  if(indexed)return readPlan(db,`SELECT DISTINCT b.event FROM glow_brief_links b
    JOIN glow_unchecked u ON u.id=b.receipt AND u.work=b.work
    WHERE b.work=? AND b.role=? AND b.event IN (SELECT value FROM json_each(?))`)
    .all(work,indexed,JSON.stringify(ids)).map(r=>r.event)
  return readPlan(db,`SELECT DISTINCT json_extract(a.value,'$[2]') AS id
    FROM glow_unchecked u JOIN glow_checks c ON c.id=u.id JOIN json_each(c.receipt,'$.ranges') a
    WHERE u.work=? AND c.work=u.work AND json_extract(a.value,'$[2]') IN (SELECT value FROM json_each(?))`)
    .all(work,JSON.stringify(ids)).map(r=>r.id)
}
function originOf(db,work,r,indexed){
  if(r.origin==='ui')return 'workspace'
  if(!indexed)return inputScope(db,work,r)
  if(!r.source)return 'unlinked'
  // Same source, event and priority as inputScope, using the per-run range index.
  const link=readPlan(db,`SELECT c.scope FROM glow_brief_links b JOIN glow_checks c ON c.id=b.receipt AND c.work=b.work
    WHERE b.work=? AND b.role=? AND b.event=? AND c.source=?
    ORDER BY (c.scope='host') DESC,c.recorded DESC LIMIT 1`).get(work,indexed,r.id,r.source)
  return ['submitted','host'].includes(link?.scope)?link.scope:'unlinked'
}
function currentInference(db,work,r,scope,clock,paged){
  const {at,known}=clock
  // A plan can summarize several deliverables. Never send an unrelated part
  // by accident, or reissue an old next step after new instructions.
  if(paged?readPlan(db,`SELECT 1 FROM glow_basis WHERE event=? AND basis NOT IN
    (SELECT event FROM glow_brief_members WHERE work=? AND role='executor' AND lane='scope')`).get(r.id,work):
    readPlan(db,`SELECT 1 FROM glow_basis WHERE event=? AND basis NOT IN (SELECT value FROM json_each(?))`)
      .get(r.id,JSON.stringify(scope)))return false
  return !readPlan(db,`SELECT 1 FROM events e LEFT JOIN glow_frames f ON f.event=e.id
    LEFT JOIN glow_points p ON p.event=e.id WHERE e.work=? AND e.seq>? AND e.occurred<=?
    AND e.effective<=? AND e.recorded<=? AND (f.phase=? OR p.lane<>'reference'
      OR (p.event IS NULL AND e.kind IN ('goal','decision','reject','hold','change'))) LIMIT 1`)
    .get(work,r.seq,at,at,known,r.frame.phase)
}

function fit(result,budget){
  if(JSON.stringify(result).length<=budget)return result
  const {status,control,receipt}=result
  const pointer={status:'pointer',incomplete:true,originalStatus:status,required:JSON.stringify(result).length,
    retry:'work_brief',expected:control.expected,page:{action:'start'}}
  if(receipt&&JSON.stringify({...pointer,receipt}).length<=budget)pointer.receipt=receipt
  return pointer
}

export function workBrief(db,args,ctx={}){
  return (args.page!==undefined?tx:takeSnapshot)(db,()=>{
    const {keys,lists,budget}=selection(args)
    const {work,role,previous}=args
    const blocked=reason=>({status:'blocked',control:{reason}})
    if(ctx.child||!ctx.thread||work==='inbox'||!getWork(db,work).present)return blocked('controller')
    const {owner,generation,phase}=continuity(db,'inspect',{work,limit:1},ctx)
    if(owner!=='self')return blocked('controller')
    const expected=lastSeq(db,work)
    if((args.generation??previous?.generation)!==generation||(args.phase??previous?.phase)!==phase||
       previous&&(previous.generation!==generation||previous.phase!==phase))return blocked('refresh-brief')
    if(args.page!==undefined){
      if(args.expected!==expected)return blocked('refresh-brief')
      return briefPage(db,args,ctx,budget,(batch,clock)=>{
        const lists={scope:[],...batch.lists}
        return render(db,{work,role,expected,phase,generation,outside:batch.outside,neutral:batch.neutral},
          {keys:Object.values(lists).flat(),lists,budget},clock,{paged:true,indexed:!['start','inventory'].includes(args.page.action)&&role})
      })
    }
    return render(db,args,{keys,lists,budget},windows(),{generation,phase,expected})
  })
}

function render(db,args,{keys,lists,budget},clock,{paged=false,indexed,generation=args.generation,phase=args.phase,expected=args.expected}){
  const {work,role,previous,neutral=[],outside=[],replace=[]}=args
  const blind=role==='challenger'
  const blocked=reason=>({status:'blocked',control:{reason}})
  const lookup=inspect(db,work,[...new Set([...keys,...replace.map(p=>p.before)])],clock,paged)
  if(keys.some(id=>!lookup.has(id)))return blocked('scope')
  for(const {before,after} of replace){
    const r=lookup.get(before)
    if(!r||!(r.replacedBy===after||r.overriddenBy===after||r.expired&&r.temporaryFor===after))return blocked('revision')
  }
  const receipt={work,role,generation,phase,expected,...lists}
  const control={expected,recheck:[],unchanged:[],referenceOnly:[],origins:[],
    note:'仅将完整 packet 交给对应工位。原话按提交片段核对，分组由模型判断。没有授予接管、外发或执行权限。'}
  const finish=(status,packet)=>paged?{status,control,packet}:fit({status,control,...(packet&&{receipt,packet})},budget)
  const changes=replace.map(x=>x.before)
  const version=args.expected??previous?.expected
  if(!Number.isSafeInteger(version)||version>expected||version!==expected&&(!previous||args.expected!==undefined||
      replace.length||groups.some(k=>args[k]!==undefined)))control.recheck.push({reason:'version'})
  if(!paged){
    const closed=closedRequests(db,work,clock,lists.scope)
    if(closed.size)control.recheck.push({reason:'closed-request',ids:[...closed]})
  }
  const {invalid,missing}=paged?{invalid:false,missing:[]}:outsideLimits(db,work,lists.scope,outside,clock,previous?.expected??expected)
  if(invalid||outside.some(id=>keys.includes(id)||previous?.scope.includes(id)))return blocked('outside')
  if(outside.length){
    const excluded=inspect(db,work,outside,clock,paged)
    if(paged&&(unchecked(db,work,outside,indexed).length||outside.some(id=>{
      const r=excluded.get(id)
      return !r||r.origin!=='ui'&&(!r.interpretation?.quote||r.body!==r.interpretation.quote||originOf(db,work,r,indexed)==='unlinked')
    })))return blocked('outside')
    if(outside.some(id=>!excluded.has(id)||problem(excluded.get(id),clock,phase)))return blocked('outside')
  }
  if(missing.length)control.recheck.push({reason:'limits',ids:missing,...(missing.length===12&&{page:{action:'start'}})})
  const overlaps=blind&&referenceOverlaps(db,work,lists.scope,indexed)
  const incomplete=unchecked(db,work,lists.scope,indexed)
  if(incomplete.length)control.recheck.push({reason:'coverage',ids:incomplete})
  const packet={role,purpose:[],limits:[],materials:[]}
  const add=(key,item)=>(packet[key]??=[]).push(item)
  const needNeutral=[]
  for(const id of keys){
    const r=lookup.get(id),p=r.interpretation
    const issue=problem(r,clock,phase)
    if(issue){
      control.recheck.push({id,...issue})
      if(['superseded','inactive','fragment','basis'].includes(issue.reason))changes.push(id)
      continue
    }
    if(lists.scope.includes(id)){
      if(p?.lane==='reference'){
        control.referenceOnly.push(id)
        if(!blind)add('referenceOnly',{id,kind:p.kind,quote:p.quote})
        continue
      }
      if(r.frame){
        if(blind)control.referenceOnly.push(id)
        else if(!currentInference(db,work,r,lists.scope,clock,paged))control.recheck.push({id,reason:'plan'})
        else {
          const {purpose,result,checks,avoid}=r.frame
          add('inference',{id,plan:{purpose,result,checks,avoid}})
        }
        continue
      }
      if(paged&&!blind&&r.origin==='ui'&&!p&&['goal','decision','hold','reject','change'].includes(r.kind)&&r.body){
        const item={id,kind:r.kind,quote:r.body,source:'workspace',...(r.keep&&{keep:r.keep}),...(r.reason&&{reason:r.reason}),
          ...(r.replaces&&{replaces:r.replaces})}
        packet[r.kind==='goal'?'purpose':'limits'].push(item)
        continue
      }
      // A local manual edit stores a short label and the full revised body.
      // A clipped label never authorizes releasing the rest to a blind role.
      const manual=paged&&!blind&&r.origin==='ui'&&p?.quote===clip(r.body,180)
      if(!p||!p.quote||p.quote!==r.body&&!manual){
        control.recheck.push({id,reason:'original'})
        continue
      }
      const source=originOf(db,work,r,indexed)
      if(source==='unlinked'){
        control.recheck.push({id,reason:'unlinked'})
        continue
      }
      control.origins.push({id,source})
      const purpose=p.kind==='goal'||!blind&&p.kind==='request'
      if(blind){
        if(!neutral.includes(id)||['request','reject'].includes(p.kind)||overlaps.has(id))needNeutral.push(id)
        else packet[purpose?'purpose':'limits'].push(p.quote)
      }else{
        const item={id,kind:p.kind,quote:r.body,...(r.info&&{context:JSON.parse(r.info)}),
          ...(paged&&{source,...(r.keep&&{keep:r.keep}),...(r.reason&&{reason:r.reason})}),
          ...(p.validity&&{validity:p.validity}),...(r.replaces&&{replaces:r.replaces})}
        packet[purpose?'purpose':'limits'].push(item)
        if(p.reading)add('inference',{id,reading:p.reading})
        const links=linkedMilestones(db,work,JSON.parse(r.refs))
        if(links.length)add('inference',{id,links,note:'原话由主控关联到这些阶段。方案只供回查，不增加权限。'})
      }
    }else if(lists.materials?.includes(id)){
      if(!['quote','evidence'].includes(r.kind)||!r.source||r.derived||r.output||r.refs!=='[]'||judgmentEvent(db,id)){
        control.recheck.push({id,reason:'raw-material'})
        continue
      }
      if(blind&&!neutral.includes(id))needNeutral.push(id)
      packet.materials.push(id)
    }else if(blind){
      control.referenceOnly.push(id)
    }else{
      const advice=lists.advice?.includes(id)
      if(p||r.frame||!r.source||!r.body||!(advice?['idea','note','review']:['evidence','done']).includes(r.kind)){
        control.recheck.push({id,reason:'source-or-kind'})
        continue
      }
      add(advice?'advice':'counter',{id,...(!paged&&r.body.length>600?{open:'open_record'}:{body:r.body})})
    }
  }
  if(previous)control.unchanged=keys.filter(id=>groups.some(k=>previous[k]?.includes(id))&&
    !control.recheck.some(item=>item.id===id||item.ids?.includes(id)))
  Object.assign(control,dependents(db,work,changes,clock))
  if(blind){
    control.note='只将完整 packet 和核准的脱敏原料交给全新上下文，不转交回执、记录全文或现有对话。程序不能判断语义是否中性，不能隔离时不派发。'
    const release=[...lists.scope.filter(id=>!control.referenceOnly.includes(id)),...(lists.materials??[])]
    if(needNeutral.length||neutral.some(id=>!release.includes(id))){
      control.recheck.push({reason:'neutral',ids:needNeutral})
      return finish('blocked')
    }
  }
  if(!paged&&!packet.purpose.length)control.recheck.push({reason:'purpose'})
  if(control.recheck.length)return finish('recheck')
  return finish('ready',packet)
}
