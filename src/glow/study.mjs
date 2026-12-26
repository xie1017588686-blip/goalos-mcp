// Observation, comparison and acceptance are separate. Nothing in a source
// snapshot can run code, install a package, erase a refusal or change an owner.
import {check,digest,iso,tx} from './store.mjs'
import {getWork,lastSeq,safeText} from './journal.mjs'
import {continuity} from './continuity.mjs'
import {annotate,recordWithBasis} from './points.mjs'
import {brief} from './brief.mjs'

const namePattern=/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/
const activeSourceLimit=32
const text=description=>({type:'string',description})
const nonnegative={type:'integer',minimum:0}
const fingerprint=object=>digest(JSON.stringify(object))
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k))
const onOff={type:'boolean'}
const box=(maxItems,properties,required)=>({type:'array',maxItems,items:{type:'object',additionalProperties:false,properties,required}})
const sources=box(activeSourceLimit,{id:text('公开 owner/repo 或公开资料稳定短名'),revision:text('核对过的公开提交或内容摘要，40 或 64 位十六进制'),
  stars:nonnegative,release:text('已核对发布标签，未知不填')},['id','revision'])
const checks=box(60,{id:text('该测试的唯一英文短编号'),area:{type:'string',enum:['problem','guard','transfer']},
  before:onOff,after:onOff},['id','area','before','after'])
const trial={checks,baseline:text('旧版本或方法指纹'),candidate:text('实测的候选版本或方法指纹')}
const work=text('本地工作 ID。提供后才比对上次实际记录')
export const studyArgs={work,sources,...trial}
export const logArgs={...studyArgs,work,expected:nonnegative,generation:nonnegative,phase:nonnegative,
  basedOn:{type:'array',maxItems:8,items:text('当前方案 reading.id 和直接依据')},
  receipt:text('study 返回的比对摘要；同一内容重试保持不变'),title:text('本轮检验什么'),
  reason:text('原预期'),body:text('实际观察和调整'),source:text('公开原件或可复核的工作区路径'),keep:text('适用范围和限制'),next:text('什么会推翻这次结论')}
export const logRequired=['work','expected','generation','phase','basedOn','receipt','title','reason','body','source','keep','next','checks','baseline','candidate']

export function compareTrial(rows){
  check(Array.isArray(rows)&&rows.length>0&&rows.length<=60,'需要 1 至 60 项实际对照')
  const names=new Set(),improved=[],failed=[],regressed=[],unprovenGuards=[],areas=new Set()
  for(const c of rows){
    check(exact(c,['id','area','before','after'])&&typeof c.id==='string'&&namePattern.test(c.id)&&
      ['problem','guard','transfer'].includes(c.area)&&typeof c.before==='boolean'&&typeof c.after==='boolean','请逐项报告新旧实际结果')
    const key=c.id.toLowerCase()
    check(!names.has(key),'重复测试编号')
    names.add(key)
    if(c.area==='guard'&&!c.before)unprovenGuards.push(c.id)
    else areas.add(c.area)
    if(c.after&&!c.before)improved.push(c.id)
    if(!c.after)failed.push(c.id)
    if(c.before&&!c.after)regressed.push(c.id)
  }
  const missing=['problem','guard','transfer'].filter(a=>!areas.has(a))
  const gained=rows.some(r=>r.area==='problem'&&!r.before&&r.after)
  const verdict=failed.length?'reject':missing.length?'incomplete':gained?'candidate':'unchanged'
  return {verdict,improved,failed,regressed,missing,count:rows.length,...(unprovenGuards.length&&{unprovenGuards})}
}
function snapshots(data){
  check(Array.isArray(data)&&data.length<=activeSourceLimit,'一次最多核对 32 个公开来源')
  const map=new Map()
  for(const v of data){
    check(exact(v,['id','revision','stars','release'])&&typeof v.id==='string'&&
      /^[a-z0-9][a-z0-9_-]{0,62}(?:\/[a-z0-9][a-z0-9_.-]{0,98})?$/i.test(v.id)&&
      typeof v.revision==='string'&&/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(v.revision),'仅收公开标识和提交摘要')
    const id=safeText(v.id,164,true).toLowerCase()
    check(!map.has(id),'重复来源')
    check(v.stars===undefined||Number.isSafeInteger(v.stars)&&v.stars>=0,'Star 无效')
    check(v.release===undefined||typeof v.release==='string'&&/^[\w][\w.+/-]{0,88}$/.test(v.release),'发布标签无效')
    map.set(id,{id,revision:v.revision,...(v.stars!==undefined&&{stars:v.stars}),...(v.release&&{release:safeText(v.release,89)})})
  }
  return map
}
export function sourceChanges(previous,current){
  const prior=snapshots(previous),now=snapshots(current)
  return [...new Set([...now.keys(),...prior.keys()])].map(id=>{
    const p=prior.get(id),n=now.get(id)
    const head=p&&n&&p.revision!==n.revision,release=p&&n&&n.release&&p.release!==n.release
    const change=!n?'unseen':!p?'first':head&&release?'both':head?'head':release?'release':!n.release&&p.release?'unverified':'same'
    return {id,change,...(p&&{previous:p}),...(n&&{observed:n})}
  }).sort((a,b)=>(b.observed?.stars??-1)-(a.observed?.stars??-1)||a.id.localeCompare(b.id))
}

function sourceWindow(previous,current){
  const older=snapshots(previous)
  const updated=snapshots(current)
  // A pass with no source input preserves its starting window. A new
  // observation enters ahead of older items, whose last known fields remain
  // useful where the new observation reports less. Displaced items are kept
  // by the trial audit and can be discovered again by the source catalog.
  const ordered=[...updated.keys(),...[...older.keys()].filter(id=>!updated.has(id))]
  return {before:[...older.values()],observed:[...updated.values()],
    active:ordered.slice(0,activeSourceLimit).map(id=>({...older.get(id),...updated.get(id)})),
    outside:ordered.slice(activeSourceLimit)}
}
function readMeta(db,key){
  const row=db.prepare('SELECT v FROM meta WHERE k=?').get(key)
  return row?JSON.parse(row.v):null
}
function writeMeta(db,key,value){
  db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run(key,JSON.stringify(value))
}
function keepSnapshot(db,sources){
  const value=JSON.stringify(sources)
  const key='study-sources:'+digest(value)
  db.prepare('INSERT OR IGNORE INTO meta(k,v) VALUES(?,?)').run(key,value)
  return key
}
const trialRows=rows=>rows.map(({id,area,before,after})=>[id.toLowerCase(),area,before,after])
  .sort(([a],[b])=>a<b?-1:a>b?1:0)

function staleObservation(db,work,old,chain,version){
  const now=iso()
  const live=db.prepare('SELECT e.seq FROM events e WHERE e.work=? AND e.id=? AND e.kind=? AND e.effective<=? AND e.occurred<=? '+
    'AND NOT EXISTS(SELECT 1 FROM events x WHERE x.replaces=e.id AND x.effective<=? AND x.occurred<=?)')
    .get(work,old.event,'evidence',now,now,now,now)
  const newerReading=live&&db.prepare('SELECT 1 FROM glow_frames f JOIN events e ON e.id=f.event '+
    'WHERE f.work=? AND f.phase=? AND e.seq>? AND e.effective<=? AND e.occurred<=? '+
    'AND NOT EXISTS(SELECT 1 FROM events x WHERE x.replaces=e.id AND x.effective<=? AND x.occurred<=?) LIMIT 1')
    .get(work,chain.phase,live.seq,now,now,now,now)
  const [entry]=annotate(db,[{id:old.event}])
  return Boolean(!live||newerReading||entry.needsReview||entry.expired||entry.overriddenBy||entry.partialEdit||
    old.version!==version||old.phase!==chain.phase||old.generation!==chain.generation)
}

function previousStudy(db,work,old,chain,version){
  return {event:old.event,version:old.version,at:old.at,phase:old.phase,verdict:old.verdict,candidate:old.candidate,
    recheck:staleObservation(db,work,old,chain,version),tracked:old.sources.length}
}

// The source cursor describes the latest comparison. Individual evidence must
// remain checkable after another eligible trial advances that cursor.
export function studyProof(db,{work,event,includeSources=false},ctx,version){
  if(typeof event!=='string'||!/^e_[a-f0-9]{32}$/.test(event))return null
  const chain=continuity(db,'inspect',{work,limit:1},ctx)
  const indexed=readMeta(db,'study-proof:'+event)
  const record=indexed??readMeta(db,'study:'+work)
  if(record?.event!==event||(indexed&&indexed.work!==work))return null
  return {event,version:record.version,at:record.at,verdict:record.verdict,candidate:record.candidate,
    recheck:record.profileHash!==ctx.profileHash||staleObservation(db,work,record,chain,version),
    ...(indexed&&{checks:indexed.checks,receipt:indexed.receipt}),
    ...(indexed&&includeSources&&{sourcesBefore:indexed.before?readMeta(db,indexed.before):[],
      sourcesObserved:indexed.observed?readMeta(db,indexed.observed):[],sourcesOutside:indexed.sourcesOutside})}
}

export function study(db,args,ctx,version){
  const work=args.work&&getWork(db,args.work).id
  const old=work&&readMeta(db,'study:'+work)
  const chain=work&&continuity(db,'inspect',{work,limit:1},ctx)
  const scope=work?{work,expected:lastSeq(db,work),generation:chain.generation,phase:chain.phase}:null
  const previous=old?previousStudy(db,work,old,chain,version):null
  if(previous&&old.profileHash!==ctx.profileHash)previous.recheck=true
  const changes=sourceChanges(old?.sources??[],args.sources??[])
  const report={version,...(scope&&{...scope,previous}),changes,
    note:'对照调用方核实的公开元数据和测试。当前窗口优先保留新核来源，最多 32 项。first 指本窗口新增，移出窗口后仍保留原有试验证据。'}
  if(args.checks!==undefined){
    const baseline=safeText(args.baseline,100,true),candidate=safeText(args.candidate,100,true)
    check(baseline!==candidate,'请区分两版')
    const assessment=compareTrial(args.checks)
    const summary={scope,version,profileHash:ctx.profileHash,prior:old?.event??null,baseline,candidate,
      sources:[...snapshots(args.sources??[]).values()],checks:args.checks.map(({id,area,before,after})=>[id,area,before,after])}
    Object.assign(report,{assessment,baseline,candidate,receipt:fingerprint(summary)})
  }else check(!args.baseline&&!args.candidate,'比较版本需要检验项目')
  return report
}

function checkStudyBasis(db,work,phase,basedOn,ctx){
  const {reading}=brief(db,{work,limit:2},ctx)
  if(reading)check(reading.status==='assistant'&&basedOn.includes(reading.id),'请以当前有效方案为依据',409)
  for(const basis of annotate(db,basedOn.map(id=>({id})))){
    check((!basis.frame||basis.id===reading?.id)&&(!basis.output||basis.output.phase===phase),
      '依据属于此前的方案或阶段，请用当前有效依据',409)
  }
}

export function logStudy(db,args,ctx,version){
  check(exact(args,Object.keys(logArgs))&&logRequired.every(k=>Object.hasOwn(args,k)),'请先核对完整的对照和依据')
  check(!ctx.child&&ctx.origin==='mcp'&&ctx.thread,'仅由现任将复验结论记回原工作',403)
  const {expected,generation,phase,receipt,basedOn}=args
  check(typeof receipt==='string'&&/^[a-f0-9]{64}$/.test(receipt)&&Array.isArray(basedOn)&&
    basedOn.length>0&&basedOn.length<=8&&basedOn.every(id=>typeof id==='string'&&/^e_[a-f0-9]{32}$/.test(id))&&
    new Set(basedOn).size===basedOn.length,'需要比对回执和最多八条有效依据')
  return tx(db,()=>{
    const work=getWork(db,args.work).id
    const live=continuity(db,'inspect',{work,limit:1},ctx)
    check(live.owner==='self'&&live.generation===generation&&live.phase===phase,'接手人或阶段已变，请先查看 brief',409)
    const cursor='study:'+work
    const old=readMeta(db,cursor)
    const input=fingerprint(Object.fromEntries(Object.keys(logArgs).map(k=>[k,args[k]])))
    const repeated=entry=>({id:entry.event,verdict:entry.verdict,repeated:true})
    if(old?.input===input)return repeated(old)

    // An exact retry uses its full original input. A new receipt, reordered
    // rows or changed source metadata do not establish a second comparison.
    const review=study(db,args,ctx,version)
    const trial='study-trial:'+fingerprint([work,version,ctx.profileHash,phase,review.baseline,review.candidate,trialRows(args.checks)])
    const saved=readMeta(db,trial)
    if(saved?.input===input)return repeated(saved)
    check(review.expected===expected,'已有新记录，先核工作与依据',409)
    check(receipt===review.receipt,'版本或数据已变，请重新比较',409)
    check(!saved,'本阶段已记录相同对照；新的来源快照或表述不能当作新增试验',409)
    const verdict=review.assessment.verdict
    check(verdict!=='incomplete','对照不完整；请补齐问题、原本有效的功能和未见例')
    checkStudyBasis(db,work,phase,basedOn,ctx)

    const fields={}
    for(const key of ['title','body','reason','source','keep','next'])fields[key]=safeText(args[key],key==='title'?140:400,true)
    const outcome={reject:'对照结果为未通过。',unchanged:'本次对照未见问题改善。',candidate:'对照结果达到候选条件。'}
    fields.body=outcome[verdict]+fields.body
    const proof=version+' · '+review.baseline+' → '+review.candidate+' · '+review.assessment.count+' checks · '+verdict+' · '+receipt
    const window=sourceWindow(old?.sources??[],args.sources??[])
    const result=recordWithBasis(db,{...fields,work,expected,generation,phase,thread:ctx.thread,basedOn,proof,
      kind:'evidence',audience:'background',request:'study-'+input},ctx.origin,ctx)
    const stamp={event:result.id,verdict,input}
    writeMeta(db,trial,stamp)
    const observation={event:result.id,at:iso(),phase,generation,version,profileHash:ctx.profileHash,
      candidate:review.candidate,verdict}
    writeMeta(db,cursor,{...stamp,...observation,sources:window.active})
    writeMeta(db,'study-proof:'+result.id,{...observation,work,receipt,
      checks:args.checks.map(({id,area,before,after})=>({id,area,before,after})),
      before:keepSnapshot(db,window.before),observed:keepSnapshot(db,window.observed),sourcesOutside:window.outside})
    return {...result,verdict,tracked:window.active.length,...(window.outside.length&&{outOfWindow:window.outside})}
  })
}
