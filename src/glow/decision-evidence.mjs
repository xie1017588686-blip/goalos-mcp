// Optional, source-linked checks for consequential choices. The model supplies
// the interpretation. Shared locators, literal matches and times are cues, not
// an estimate of truth, independence, permission, or success.
import {check,readPlan} from './store.mjs'
const text=(description,maxLength=180)=>({type:'string',description,maxLength})
const one=(description,...values)=>({type:'string',description,enum:values})
const fields=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
export const contrastSchema=fields({
  rival:text('另一种能解释同一现象的原因，区别于备选行动'),
  ifAssumption:text('同一次查证中，原前提成立时应看到什么'),
  ifRival:text('另一解释成立时会看到什么不同的结果')
})
export const assessmentSchema=fields({
  signal:one('这项观察能区分两种解释吗？','assumption','rival','mixed','unclear'),
  extent:one('只看到现象、只做到一部分、已在接收端实际使用。由记录人核实。','observed','partial','used'),
  freshness:one('相对原提议，事实是新发生、已存在还是不明。不能拿查阅时间替代。','new','existing','unknown'),
  origin:one('直接核到原件、同一事实的转述或来源未明','original','repeat','unknown'),
  gap:text('部分结果还缺什么？'),
  applicable:text('采用已有事实时，什么条件仍然适用？'),
  sameAs:{type:'string',pattern:'^e_[0-9a-f]{32}$',description:'转述已知事实时可指向同工作的原始证据，仅定位，不重复计证'}
},['signal','extent','freshness','origin'])
export const resultsSchema={type:'array',minItems:1,maxItems:3,description:'用判断之后的新实测，分别复核确有依据的部分。略过的部分不改。',
  items:fields({
    part:one('核对前提、所选行动或使用效果','assumption','choice','use'),
    result:one('实际结果对这一项的支持情况','supported','contradicted','partial','unknown'),
    quote:text('本次实际观察正文中的连续短引'),
    correction:text('这一项应保留、修正或留待验证的内容')
  })}

const shape=(v,schema)=>v&&typeof v==='object'&&!Array.isArray(v)&&
  schema.required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>Object.hasOwn(schema.properties,k))
const valid=(schema,key,value)=>schema.properties[key].enum.includes(value)
const comparable=value=>value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
export function contrastOf(v,assumption,line){
  check(shape(v,contrastSchema),'contrast 需给出另一解释和同一次查证下两种不同的预期')
  const rival=line(v.rival,180),ifAssumption=line(v.ifAssumption,180),ifRival=line(v.ifRival,180)
  check(comparable(rival)!==comparable(assumption),'请给出不同于原前提的另一解释')
  check(comparable(ifAssumption)!==comparable(ifRival),'两种预期相同，无法区分解释。换一个可观察的区别')
  return {rival,ifAssumption,ifRival}
}

export function assessmentOf(v,line){
  check(shape(v,assessmentSchema)&&assessmentSchema.required.every(k=>valid(assessmentSchema,k,v[k])),
    'assessment 需区分观察支持哪种解释、做到哪一步、事实新旧和是否转述')
  const {signal,extent,freshness,origin}=v
  const out={signal,extent,freshness,origin}
  for(const key of ['gap','applicable'])if(v[key]!==undefined)out[key]=line(v[key],180)
  check(extent!=='partial'||out.gap,'只做到一部分时用 gap 写明尚未验证的结果')
  if(v.sameAs!==undefined){
    check(origin==='repeat'&&typeof v.sameAs==='string'&&/^e_[0-9a-f]{32}$/.test(v.sameAs),'sameAs 只用来标出转述对应的证据编号')
    out.sameAs=v.sameAs
  }
  return out
}
export function resultsOf(items,line){
  const spec=resultsSchema.items
  check(Array.isArray(items)&&items.length>=1&&items.length<=3,'事后核对一至三项有实测的结果')
  const seen=new Set()
  return items.map(v=>{
    check(shape(v,spec)&&valid(spec,'part',v.part)&&valid(spec,'result',v.result)&&!seen.has(v.part),
      '请分别核对前提、行动或使用结果，同一项本次仅核对一次')
    seen.add(v.part)
    return {part:v.part,result:v.result,quote:line(v.quote,180),correction:line(v.correction,180)}
  })
}

export function evidenceIds(entry){
  return [...new Set([...entry.basedOn,entry.decisionProof,entry.proof,
    ...(entry.results??[]).map(item=>item.proof)].filter(Boolean))]
}
// A report uploaded after the proposal can still report an old event. Do not
// infer occurrence from the capture clock or merge two trials at one locator.
function evidenceContext(db,work,proof){
  const row=readPlan(db,`SELECT e.seq,e.occurred,e.recorded,e.body,
      (SELECT p.id FROM events p WHERE p.work=e.work AND p.kind IN ('evidence','done')
        AND p.seq<e.seq AND p.source=e.source AND e.source<>'' AND p.body=e.body AND e.body<>''
        ORDER BY p.seq LIMIT 1) AS duplicate
    FROM events e WHERE e.work=? AND e.id=?`).get(work,proof)
  check(row&&row.body,'需要有实际观察正文的证据')
  return row
}
export function assess(db,work,proposal,resolution,previous){
  const a=resolution.assessment
  if(!a){
    check(!previous.contrast||resolution.verdict==='open'&&!resolution.proof,
      '已预先区分解释，核实后请填 assessment。还没有材料时用 open 留待查动作')
    return
  }
  check(resolution.proof,'请用 proof 或 observation 指出 assessment 所据的观察')
  const row=evidenceContext(db,work,resolution.proof)
  const earlier=row.seq<=proposal.seq||row.occurred<proposal.recorded
  check(!earlier||a.freshness!=='new','提议前的事实不能按新发生登记')
  // A second reading of an earlier receipt is not a second original.
  // A correction or newly located primary source needs its own observation.
  const priorUse=readPlan(db,`SELECT
      max(json_extract(payload,'$.assessment.origin')='repeat') AS relay,
      max(json_extract(payload,'$.assessment.freshness')='existing') AS existing
    FROM glow_judgments WHERE work=? AND json_extract(payload,'$.proof')=?`).get(work,resolution.proof)
  check(!priorUse.relay||a.origin!=='original','已标为转述，找到原件请另记实际观察')
  check(!priorUse.existing||a.freshness!=='new','已知旧事实不能改作新发生，另有发现请记新观察')
  if(a.sameAs){
    const prior=readPlan(db,`SELECT seq FROM events WHERE id=? AND work=? AND kind IN ('evidence','done')`).get(a.sameAs,work)
    check(prior&&prior.seq<row.seq,'转述须指向同工作中更早的证据')
  }
  if(row.duplicate)resolution.sameSourceAndText=row.duplicate
  if(resolution.verdict==='open')return
  check(!row.duplicate&&a.origin==='original'&&a.freshness!=='unknown'&&
    (a.signal==='assumption'||a.signal==='rival'),
    '同源同文、转述、新旧未明或不能区分解释时，用 open 指明还需核对的原件或独立实测')
  check(a.freshness!=='existing'||a.applicable||resolution.reuse,'已有事实需要说明当前适用条件')
  check(resolution.verdict!=='keep'||a.signal!=='rival','关键前提不成立时，请核对改道、停止或继续查证')
}

export function reviewResult(db,work,head,previous,resolution){
  const observed=evidenceContext(db,work,resolution.proof)
  // Independent outcomes can arrive in one batch. Each must follow the
  // decision, not necessarily a review of some other part filed afterwards.
  const decision=readPlan(db,'SELECT seq,recorded FROM events WHERE work=? AND id=?').get(work,previous.reviewOf??head.event)
  check(decision&&observed.seq>decision.seq&&observed.occurred>=decision.recorded&&!observed.duplicate,
    '事后复核需要判断之后独立观察到的结果，不能复用原观察或同源同文',409)
  const results=new Map((previous.results??[]).map(x=>[x.part,x]))
  for(const item of resolution.results){
    if(results.has(item.part)){
      const old=readPlan(db,'SELECT seq,occurred FROM events WHERE work=? AND id=?').get(work,results.get(item.part).proof)
      check(old&&observed.seq>old.seq&&observed.occurred>=old.occurred,'事后复核这一项已有结果，不能用同一份或更早的材料覆盖',409)
    }
    check(observed.body.includes(item.quote),'复核短引不在这次证据正文中，请按原件逐项核对')
    results.set(item.part,{...item,proof:resolution.proof})
  }
  const {stage,aim,assumption,candidate,alternative,probe,switchWhen,basedOn,contrast,purposeReview}=previous
  const payload={stage,aim,assumption,candidate,alternative,probe,switchWhen,basedOn,contrast,purposeReview,
    verdict:'reviewed',reviewOf:previous.reviewOf??head.event,decisionProof:previous.decisionProof??previous.proof,
    proof:resolution.proof,proofRecorded:observed.recorded,...(observed.occurred!==observed.recorded&&{proofOccurred:observed.occurred}),
    results:[...results.values()]}
  check(evidenceIds(payload).length<=8,'当前有效依据超过八项，请把仍需核对的各项用本次共同实测逐一复核')
  return payload
}
