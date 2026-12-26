// One typed observation per event and source check. The caller interprets the
// original; no language or title matching and no persistence of the material.
import {check,instant} from './store.mjs'

const choices=(...values)=>({type:'string',enum:values})
const label={type:'string',maxLength:64,pattern:'^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$'}
const time={type:'string',description:'带时区的 ISO 时间。日期仅精确到日时用 YYYY-MM-DD。'}
const fields={
  id:{...label,description:'本次观察编号，唯一短标识，不放原文和个人信息'},
  event:{...label,description:'同一件事实经确认才用相同编号。新询价另编；疑似转载另编并标 suspect'},
  kind:choices('work','request','inquiry','offer','submission','payment','report','release'),
  seen:{type:'string',description:'实际查阅时刻含时区。只有日期可填 YYYY-MM-DD，切勿补造时分或当成发单日'},
  occurred:time,until:{...time,description:'报名截止；不能用交付日替代'},
  state:choices('open','unknown','selected','closed','expired'),
  access:{...choices('yes','no','unknown'),description:'已核对本账号参与条件、预算与授权后才填 yes，仍不代表成交'},
  suspect:{type:'boolean',description:'疑似重复，不能当独立买方计数'},
  mirror:{type:'boolean',description:'已确认同一事件的纯转载，使用同一 event。转载不能补齐原件发单日或刷新开放与资格核验。'}
}
export const evidenceArgs={
  asOf:{type:'string',description:'核验时点，ISO 时间含时区；默认此刻。'},
  days:{type:'integer',minimum:1,maximum:366,description:'含当日的观察期，默认 7 天'},
  zone:{type:'string',description:'IANA 时区，默认 Asia/Shanghai'},
  limit:{type:'integer',minimum:1,maximum:120,description:'仅限制明细，先合并、计数，再截取'},
  events:{type:'array',minItems:1,maxItems:120,items:{type:'object',properties:fields,
    additionalProperties:false,required:['id','event','kind','seen']}}
}

function parseInstant(v){
  check(typeof v==='string'&&/T(?:[01]\d|2[0-3]):/.test(v),'需要真实的带时区时间')
  return instant(v)
}
function dayOf(zone){
  check(typeof zone==='string' && /^[\w/+_-]{1,56}$/.test(zone),'请核对时区')
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
  return iso=>{
    const parts=Object.fromEntries(formatter.formatToParts(new Date(iso)).map(({type,value})=>[type,value]))
    return [parts.year,parts.month,parts.day].join('-')
  }
}
function parseDate(value,day){
  if(value===undefined)return null
  if(typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)){
    instant(value+'T00:00:00Z')
    return {day:value}
  }
  const at=parseInstant(value)
  return {day:day(at),at}
}
function read(row,day){
  check(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).every(k=>Object.hasOwn(fields,k)),'请只传非敏感的证据字段')
  for(const key of ['id','event'])check(typeof row[key]==='string'&&new RegExp(label.pattern).test(row[key]),'核对观察与事件编号')
  const state=row.state===undefined?'unknown':row.state,access=row.access===undefined?'unknown':row.access
  check(fields.kind.enum.includes(row.kind)&&fields.state.enum.includes(state)&&fields.access.enum.includes(access),'请核对事件类型、状态和资格')
  check(row.suspect===undefined||typeof row.suspect==='boolean','疑似重复须为布尔值')
  check(row.mirror===undefined||typeof row.mirror==='boolean','纯转载须为布尔值')
  const observation=parseDate(row.seen,day)
  check(observation,'缺观察日期')
  const seen=observation.at||observation.day
  return {...row,seen,seenDay:observation.day,dateOnly:!observation.at,state,access,occurred:parseDate(row.occurred,day),until:parseDate(row.until,day)}
}
function deadlineStatus(until,end,asOf){
  if(until.at)return until.at<=asOf?'passed':'future'
  if(until.day<end)return 'passed'
  return until.day===end?'time_unknown':'future'
}
function assessParticipation(rows,latestDirect,end,closed,deadline){
  if(closed||deadline?.status==='passed')return {state:'closed',reason:'已截止、已选人或已结束'}
  if(rows.some(r=>r.access==='no'))return {state:'restricted',reason:'曾发现参与限制，重新核实'}
  if(deadline?.status==='time_unknown')return {state:'review',reason:'今日截止，时刻未核实'}
  if(latestDirect?.seenDay!==end||latestDirect.dateOnly||
    rows.some(r=>!r.mirror&&r.seen===latestDirect.seen&&(r.state!=='open'||r.access!=='yes')))
    return {state:'review',reason:'当日开放状态或参与条件尚未核准'}
  return {state:'open',reason:'可继续核实，不代表已下单'}
}
function classify(rows,start,end,asOf){
  rows.sort((a,b)=>a.seenDay.localeCompare(b.seenDay)||Number(b.dateOnly)-Number(a.dateOnly)||a.seen.localeCompare(b.seen)||a.id.localeCompare(b.id))
  const last=rows.at(-1),latestDirect=rows.findLast(r=>!r.mirror)
  const dates=new Set(rows.filter(r=>r.occurred).map(r=>r.occurred.day))
  const occurTimes=new Set(rows.filter(r=>r.occurred?.at).map(r=>r.occurred.at))
  const deadlineDays=new Set(rows.filter(r=>r.until).map(r=>r.until.day))
  const deadlineTimes=new Set(rows.filter(r=>r.until?.at).map(r=>r.until.at))
  const withinCutoff=r=>!r.dateOnly||r.seenDay<end
  const issueObservations=(latestDirect?rows.filter(r=>!r.mirror):rows).filter(withinCutoff)
  const uncertain=issueObservations.length===0
  const occurred=issueObservations.find(r=>r.occurred)?.occurred.day
  const occurredAt=issueObservations.find(r=>r.occurred?.at)?.occurred.at
  const until=rows.find(r=>r.until?.at)?.until??rows.find(r=>r.until)?.until
  const invalid=rows.some(r=>r.kind!==last.kind || (r.occurred?.at&&!r.dateOnly?r.occurred.at>r.seen:r.occurred?.day>r.seenDay))
  const dateConflict=invalid||dates.size>1||occurTimes.size>1
  const deadlineConflict=deadlineDays.size>1||deadlineTimes.size>1||until?.day<occurred||until?.at<occurredAt
  const closed=rows.find(r=>['selected','closed','expired'].includes(r.state))
  const reopened=closed&&rows.some(r=>!r.mirror&&r.state==='open'&&r.seenDay>=closed.seenDay&&(r.dateOnly||closed.dateOnly||r.seen>=closed.seen))
  const suspect=rows.some(r=>r.suspect)
  let conflict
  if(dateConflict||deadlineConflict)conflict='时间或事件冲突，回原件'
  else if(reopened)conflict='关闭后又显示开放，核实是否新发'

  const base={event:last.event,kind:last.kind,observations:rows.map(r=>r.id),firstSeen:rows[0].seen,lastSeen:last.seen}
  if(occurred&&dates.size===1)base.eventDay=occurred
  let participation
  if(last.kind==='request'){
    let recency='recent'
    if(dateConflict)recency='conflict'
    else if(uncertain)recency='uncertain'
    else if(!occurred)recency='undated'
    else if(occurred<start)recency='history'

    const deadline=until&&!deadlineConflict?{...until,status:deadlineStatus(until,end,asOf)}:undefined
    participation=conflict?{state:'conflict',reason:conflict}:assessParticipation(rows,latestDirect,end,closed,deadline)
    let source='unflagged'
    if(suspect)source='possible_repeat'
    else if(!latestDirect)source='mirror_only'
    base.request={recency,participation:participation.state,source}
    if(deadline)base.request.deadline=deadline
  }

  // Keep the original headline category for callers that do not use the request details.
  const tag=(category,reason)=>({...base,category,reason})
  if(conflict)return tag('conflict',conflict)
  if(uncertain)return tag('review','仅知核对当天，不能确认观察发生在指定时点前')
  if(!occurred)return tag('undated','缺事件日期，不能用查阅日填补')
  if(occurred<start)return tag('history','事件在观察期以前')
  if(suspect)return tag('possible_repeat','疑似转发，待核实独立性')
  if(last.kind!=='request')return tag(last.kind==='payment'?'payment_signal':last.kind,'仅作该事件的证据')
  return tag(participation.state==='open'?'candidate':participation.state,participation.reason)
}
export function screenEvidence({events,asOf=new Date().toISOString(),days=7,zone='Asia/Shanghai',limit=120}){
  check(Array.isArray(events)&&events.length>=1&&events.length<=120,'每次对照 1 至 120 条观察')
  check(Number.isInteger(days)&&days>0&&days<=366&&Number.isInteger(limit)&&limit>0&&limit<=120,'核对时间范围和展示数量')
  const day=dayOf(zone)
  asOf=parseInstant(asOf)
  const end=day(asOf),start=new Date(Date.parse(end+'T00:00:00Z')-(days-1)*86400000).toISOString().slice(0,10)
  const map=new Map(), ids=new Set(), excluded=[],imprecise=[]
  for(const v of events){
    const r=read(v,day)
    check(!ids.has(r.id),'重复观察编号')
    ids.add(r.id)
    if(r.dateOnly?r.seenDay>end:r.seen>asOf){excluded.push(r.id);continue}
    if(r.dateOnly)imprecise.push(r.id)
    if(!map.has(r.event))map.set(r.event,[])
    map.get(r.event).push(r)
  }
  const all=[...map.values()].map(rows=>classify(rows,start,end,asOf))
  const counts={},candidates=[]
  const requests={recent:0,possibleRepeats:0,mirrorOnly:0,participation:{open:0,closed:0,restricted:0,review:0}}
  for(const row of all){
    counts[row.category]=(counts[row.category]??0)+1
    if(row.category==='candidate')candidates.push(row.event)
    const request=row.request
    if(request?.recency!=='recent'||row.category==='conflict')continue
    if(request.source==='possible_repeat'){
      requests.possibleRepeats++
      continue
    }
    if(request.source==='mirror_only'){
      requests.mirrorOnly++
      continue
    }
    requests.recent++
    requests.participation[request.participation]++
  }
  all.sort((a,b)=>Number(b.category==='candidate')-Number(a.category==='candidate')||
    (b.eventDay||'').localeCompare(a.eventDay||'')||a.event.localeCompare(b.event))
  return {asOf,days,zone,start,end,observed:events.length,total:all.length,excluded,imprecise,counts,candidates,
    groups:all.slice(0,limit),truncated:all.length>limit,requests,
    note:'按所给事件归属归并。excluded 是当时尚未看到的观察。requests.recent 汇总日期在观察期内、无冲突、有非转载观察且未标疑似重复的委托。possibleRepeats 和 mirrorOnly 单列该期间的疑似重复及仅见转载。参与明细只汇总 recent。候选数不代表独立客户、成交或收入；回原件核对资格和风险。'}
}
