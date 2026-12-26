// Reuse the work journal, its phase boundary and its dependency graph. No
// transcript scanning, automatic lesson promotion, or second store.
import {readPlan} from './store.mjs'
import {annotate} from './points.mjs'
import {clip} from './journal.mjs'

// Use only decisions that have already been interpreted in context. A phrase
// in a quotation, a suggestion or a scheduled round is not feedback. A
// practice note can acknowledge a check, never undo a veto or grant consent.
export function pendingPractice(db,work,phase,{at,known}){
  const since=readPlan(db,"SELECT occurred FROM continuity_actions WHERE work=? AND kind='phase' AND phase=? ORDER BY seq DESC LIMIT 1")
    .get(work,phase)?.occurred??''
  const active=" AND e.effective<=? AND e.occurred<=? AND e.recorded<=? AND NOT EXISTS "+
    '(SELECT 1 FROM events s WHERE s.replaces=e.id AND s.effective<=? AND s.occurred<=? AND s.recorded<=?) '
  const when=[at,at,known,at,at,known]
  const points=readPlan(db,"SELECT e.id,e.seq,p.topic,p.intent FROM glow_points p JOIN events e ON e.id=p.event "+
    "WHERE p.work=? AND p.lane='position' AND p.intent IN ('correction','reject') AND e.recorded>=? AND e.seq<? "+
    active+'ORDER BY e.seq DESC LIMIT 32')
  // Use the recorded verdict. The latest-study cursor also covers older records
  // written before each comparison had its own proof entry.
  const evidence=readPlan(db,'SELECT e.id,e.seq FROM glow_basis b JOIN events e ON e.id=b.event JOIN glow_outputs o ON o.event=e.id '+
    "LEFT JOIN meta proof ON proof.k='study-proof:'||e.id "+
    "LEFT JOIN meta latest ON latest.k='study:'||e.work AND json_extract(latest.v,'$.event')=e.id "+
    "WHERE b.basis=? AND e.work=? AND o.phase=? AND o.audience='background' AND e.kind='evidence' "+
    "AND e.reason<>'' AND e.keep<>'' AND e.source<>'' AND e.next<>'' "+
    "AND COALESCE(json_extract(proof.v,'$.verdict'),json_extract(latest.v,'$.verdict'),'') NOT IN ('reject','unchanged') "+
    active+'ORDER BY e.seq DESC LIMIT 1')
  const usable=r=>!r.expired&&!r.overriddenBy&&!r.partialEdit&&!r.needsReview
  const items=[]
  let cursor=Number.MAX_SAFE_INTEGER
  while(items.length<5){
    const rows=points.all(work,since,cursor,...when)
    if(!rows.length)break
    for(const row of annotate(db,rows,{at,known})){
      if(!usable(row))continue
      const seen=evidence.get(row.id,work,phase,...when)
      if(seen&&usable(annotate(db,[seen],{at,known})[0]))continue
      items.push({id:row.id,topic:clip(row.topic,55),kind:row.intent})
      if(items.length>=5)break
    }
    if(rows.length<32)break
    cursor=rows.at(-1).seq
  }
  if(!items.length)return
  return {action:'review-now',items:items.slice(0,4),...(items.length>4&&{more:true}),
    note:'先回原件核对哪里出了错。事实错就纠正。方法不熟先看同行实作和反例，再回原题验证。无需等轮次。已有证据按实际关联记录，复验不解除原决定。'}
}

// A model may attach an observation to its current plan, not to an arbitrary
// nearby message. A changed premise voids the observation, not the user's scope.
export function practiceCheckpoint(db,work,phase,plan,clock){
  const base={plan:plan.id,method:'research-options'}
  const recheck=tag=>({...base,status:'recheck',id:tag.id,
    changedBasis:tag.changedBasis??[],note:'依据有变。先重读有效目标和限制，旧试法不可直接沿用。'})
  if(plan.status==='recheck')return recheck(plan)
  const {at,known}=clock
  const row=readPlan(db,
    'SELECT e.id,e.title,e.body,e.reason,e.keep,e.next,e.refs,e.source,e.recorded FROM glow_basis b '+
    'JOIN events e ON e.id=b.event JOIN glow_outputs o ON o.event=e.id '+
    "WHERE b.basis=? AND e.work=? AND o.phase=? AND o.audience='background' AND e.kind='evidence' "+
    'AND e.occurred<=? AND e.effective<=? AND e.recorded<=? '+
    'AND NOT EXISTS(SELECT 1 FROM events x WHERE x.replaces=e.id AND x.occurred<=? AND x.effective<=? AND x.recorded<=?) '+
    'ORDER BY e.seq DESC LIMIT 1').get(plan.id,work,phase,at,at,known,at,at,known)
  if(!row)return {...base,status:'planned',
    note:'先看 reading.purpose 和 checks。执行前找同阶段实践和反例，比较预期与结果。缺观察不推断任务没做。'}
  const [item]=annotate(db,[row],clock)
  if(item.needsReview||item.expired||item.overriddenBy||item.partialEdit)return recheck(item)
  const out={...base,id:row.id,recorded:row.recorded,question:row.title,
    status:row.reason&&row.source&&row.next&&row.keep?'observed':'partial',
    observed:clip(row.body,210)}
  for(const [field,value] of [['expected',row.reason],['scope',row.keep],['nextTest',row.next],['source',row.source]]){
    if(value)out[field]=clip(value,field==='source'?230:160)
  }
  // Use only explicit citations as bridges. Never import decisions, ownership
  // or text from the related work, even if its title matches this request.
  const lookup=readPlan(db,'SELECT work FROM events WHERE id=? AND work<>? AND occurred<=? AND effective<=? AND recorded<=?')
  const links=new Map()
  for(const via of JSON.parse(row.refs)){
    const peer=lookup.get(via,work,at,at,known)?.work
    if(peer&&peer!=='inbox'&&!links.has(peer))links.set(peer,{work:peer,via})
  }
  if(links.size)out.related=[...links.values()].slice(0,3)
  out.note='这是当时的观察，非决定。对照现行条件与原件，再换例验证。关联工作只作线索。'
  return out
}
