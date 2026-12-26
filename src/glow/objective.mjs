// An utterance interpreted by the model, a project reference and an earlier
// summary are three different sources. A coverage receipt is about the
// submitted text, never evidence that the user's meaning was understood.
import {readPlan} from './store.mjs'
import {lapsedSQL,limitClock} from './validity.mjs'
import {clip} from './journal.mjs'

export function recordedGoals(db,work,{at,known},limit=4){
  if(!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_points'").get())return []
  return instructions(db,work,{at,known},limit)
}

// Scope both lists to the same effective and knowledge clocks. Filter before
// paging so a run of masked or disputed statements cannot hide an older aim.
function instructions(db,work,{at,known},limit,offset=0,exclude,checks=false){
  const target=checks?
    "e.kind IN ('hold','reject','decision','change','note') AND (p.lane IN ('position','pause','keep','request') OR (p.event IS NULL AND e.origin='ui' AND e.kind<>'note'))":
    "e.kind='goal' AND (p.lane='goal' OR (p.event IS NULL AND e.origin='ui'))"
  const sql="SELECT e.id,e.seq,e.kind,e.title,e.body,e.origin,e.occurred,e.effective,e.recorded,e.replaces,e.source,e.author,e.refs,e.keep,e.reason,"+
    "p.topic,p.intent,l.phase,l.until,'current' AS state FROM events e LEFT JOIN glow_points p ON p.event=e.id LEFT JOIN glow_limits l ON l.event=e.id "+
    (checks?"LEFT JOIN glow_context c ON c.event=e.id LEFT JOIN glow_carry k ON k.event=e.id ":"")+
    "WHERE e.work=? AND "+target+" "+
    "AND e.occurred<=? AND e.effective<=? AND e.recorded<=? "+
    "AND NOT EXISTS(SELECT 1 FROM events n WHERE n.replaces=e.id AND n.occurred<=? AND n.effective<=? AND n.recorded<=?) "+
    "AND (l.event IS NULL OR NOT "+lapsedSQL()+") "+
    (exclude?"AND e.id NOT IN (SELECT value FROM json_each(?)) ":"")+
    "ORDER BY "+(checks?"CASE WHEN e.kind IN ('hold','reject') OR c.aspect='scope' THEN 0 WHEN k.event IS NOT NULL OR p.lane='keep' THEN 1 ELSE 2 END,":"")+
    "e.effective DESC,e.seq DESC LIMIT ? OFFSET ?"
  return readPlan(db,sql).all(work,at,at,known,at,at,known,...limitClock(at,known),...(exclude?[exclude]:[]),limit,offset)
    .map(r=>({...r,refs:typeof r.refs==='string'?JSON.parse(r.refs):r.refs}))
}

export function goalIndex(db,work,clock,flagged,args){
  const exclude=flagged.size?JSON.stringify([...flagged]):null
  const offset=args.focusOffset||0
  const budget=Math.max(900,Math.min(2200,Number(args.budget)||1600))
  // One cursor advances both lists equally, even when one is exhausted.
  const size=Math.max(5,Math.floor(budget/200))
  const goals=instructions(db,work,clock,size+1,offset,exclude)
  const checks=instructions(db,work,clock,size+1,offset,exclude,true)
  const latest=offset?instructions(db,work,clock,1,0,exclude)[0]:goals[0]
  if(!latest&&!checks.length)return {}
  const more=goals.length>size||checks.length>size
  const focus={
    ...(latest&&{latest:latest.id}),
    note:'goal 仅列最新一项。合看各项目标和 checks 中的约定。按 id 用 open_record 同时点核原文。待核限制仍保留，索引不授予权限。',
    ...(more&&{nextFocusOffset:offset+size}),
    goals:goals.slice(0,size).map(({id})=>({id})),
    checks:checks.slice(0,size).map(({id,intent,kind})=>({id,kind:intent||kind}))
  }
  // Reserve every locator first. Do not show a clipped instruction that
  // could lose its condition or a negation near the end.
  let left=budget-JSON.stringify(focus).length
  const add=(item,extra)=>{
    const cost=JSON.stringify(extra).length-1
    if(cost>left)return false
    Object.assign(item,extra)
    left-=cost
    return true
  }
  const entries=focus.goals.map((item,i)=>[item,goals[i]]).concat(focus.checks.map((item,i)=>[item,checks[i]]))
  const topic=r=>({topic:clip(r.topic||r.title,24)})
  const excerpt=r=>({quote:r.body,...(r.phase&&{phase:r.phase}),...(r.until&&{until:r.until})})
  for(const [item,r] of entries)
    if(!r.body||r.body.length>60||!add(item,excerpt(r)))add(item,topic(r))
  for(const [item,r] of entries)
    if(!item.quote&&r.body&&r.body.length<=180)add(item,excerpt(r))
  for(const [item,r] of entries)if(!item.topic)add(item,topic(r))
  return {latest,focus}
}

export const unlinkedGoal=r=>r.kind==='goal'&&r.origin!=='ui'&&!r.interpretation&&!r.frame

export function inputScope(db,work,goal){
  if(!goal)return
  if(goal.origin==='ui'&&!goal.interpretation)return 'workspace'
  if(!goal.source)return 'unlinked'
  // The latest receipt may belong to an entirely different turn. Look up
  // the exact source and saved range, not the most recent success.
  const link=readPlan(db,'SELECT scope FROM glow_checks c WHERE c.work=? AND c.source=? '+
    "AND EXISTS(SELECT 1 FROM json_each(c.receipt,'$.ranges') j WHERE json_extract(j.value,'$[2]')=?) "+
    "ORDER BY (c.scope='host') DESC,c.recorded DESC LIMIT 1").get(work,goal.source,goal.id)
  return link?.scope==='host'?'host':link?.scope==='submitted'?'submitted':'unlinked'
}

export function alignment(page,canReadJudgment){
  const goal=page.goal,ref=page.projectPurpose,prior=page.priorGoals?.length
  const checked=page.coverage?.latest
  if(!goal&&!ref&&!prior&&!checked)return
  const source=goal?'recorded':ref?'project-only':prior?'prior-only':'unrecorded'
  const review=page.judgment?.purposeReview
  // Absence in a restricted view says nothing about another person's review.
  // Keep the status identical whether a private judgment exists or not.
  const project=ref?(!canReadJudgment?'not-visible':review?.revision===ref.revision?review.scope:'unreviewed'):undefined
  const unread=checked?.unchecked??0
  const open=page.coverage?.pending??0
  return {source,...(goal&&{input:goal.inputScope}),...(project&&{project}),
    ...(project==='not-visible'&&{projectNote:'本视角不显示主笔的核对状态，不能据此判断是否已核。'}),
    ...(checked&&{latest:checked.scope,...(unread&&{unread}),...(open&&{open})}),
    ...(source!=='recorded'?{next:'从当前委托核对目的。项目资料和旧目标不能代替本次要求。'}:
      !['host','workspace'].includes(goal.inputScope)?{next:'目标摘自提交材料，未与宿主整条原话核对。'}:
      open?{next:'有片段待核对，查看 coverage。'}:{})}
}
