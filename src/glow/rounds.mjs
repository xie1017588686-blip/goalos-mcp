// This is a local ledger. A read never wakes a model, fetches a URL or registers an OS task.
import {check,digest,iso,readPlan,tx} from './store.mjs'
import {getWork,lastSeq,remember,safeText} from './journal.mjs'
import {continuity} from './continuity.mjs'
import {studyProof} from './study.mjs'
import {pendingPractice} from './practice.mjs'
import {annotate} from './points.mjs'

import {roundInterval as interval,roundDue,checkRoundLease} from './round-lease.mjs'
export {roundDue,roundSchedules,roundBlockers,roundRun,roundRunArgs,roundRunRequired} from './round-lease.mjs'

const str=description=>({type:'string',description})
const int={type:'integer',minimum:0}
const choice=(...values)=>({type:'string',enum:values})
const units={type:'integer',minimum:1,maximum:90}
const work=str('持续研究的原工作编号')
const roles=['lead','independent','history']
const lanes=['mature','reference','bridge','independent']
const common={work,expected:int,generation:int,phase:int,request:str('重试保持相同的英文短编号')}
const item={id:str('范围内唯一的短编号'),lane:choice(...lanes),units,agent:str('工位代号，不含个人资料'),
  question:str('本支实际查的问题'),outcome:str('查到、排除或仍缺什么'),source:str('公开 HTTPS 原件或同项目内不含个人信息的相对证据路径')}
const signal=choice('unfamiliar','changed','unexpected','feedback','established')
const clueFields={finding:str('本轮独立探索的 finding.id'),target:str('可省。明确关联且由现任负责的同项目工作'),
  targetPhase:int,basis:str('可省。受影响工作中当前有效的决定或证据编号'),
  assumption:str('该工作待核的具体前提'),impact:str('若成立会推翻什么判断或省掉什么工作'),
  check:str('回原件或小试时怎样核对')}
const clueRequired=['finding','assumption','impact','check']
export const roundArgs={work,role:choice(...roles),signal,limit:{type:'integer',minimum:1,maximum:20},offset:int,
  round:{type:'integer',minimum:1,description:'role=history 时按来源轮号定位'}}
export const closeArgs={...common,lease:str('已开工须提供本轮有效凭据，过期应重开。未开工或已主动放回的手动结轮可省'),receipt:str('本工作 learning_round 的核对码'),purpose:str('本轮目标'),
  findings:{type:'array',minItems:2,maxItems:40,items:{type:'object',properties:item,required:Object.keys(item),additionalProperties:false}},
  change:str('哪些判断改变了，哪些仍不确定'),next:str('下轮先验什么'),
  trials:{type:'array',maxItems:10,items:str('可选，本轮实际 log_study 证据编号')},
  source:str('回到原件核对本轮用量和取舍'),isolation:choice('fresh-context','separate-worker'),
  clues:{type:'array',maxItems:3,items:{type:'object',properties:clueFields,required:clueRequired,additionalProperties:false}}}
export const closeRequired=Object.keys(closeArgs).filter(k=>!['trials','clues','lease'].includes(k))
export const reviewClueArgs={...common,id:str('独立探索线索编号'),action:choice('verify','withdraw'),
  reason:str('实测后支持或推翻什么，或为何撤下'),evidence:str('核销时给出受影响工作本阶段的有效背景证据编号')}
export const reviewClueRequired=Object.keys(reviewClueArgs).filter(k=>k!=='evidence')
const exact=(x,def,required)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>Object.hasOwn(def,k))&&required.every(k=>Object.hasOwn(x,k))
function localLine(value,n){
  const s=safeText(value,n,true)
  check(!/[\p{Cc}\u202a-\u202e\u2066-\u2069]|[a-z0-9]+:\/\/[^ ]+\?|\b[a-z]:[\\/]|(?:\+?86[\s-]?)?1[3-9]\d{9}(?!\d)|[\w.+-]+@[\w.-]+\.[\w-]+/iu.test(s),'不收个人资料、脚本或带参数网址')
  return s
}
function reference(value,origin){
  const raw=localLine(value,390)
  if(/^https:\/\//i.test(raw)){
    let u
    try{u=new URL(raw)}catch{check(false,'公开原件地址无效')}
    check(!u.search&&!u.username&&!u.password&&!u.port&&/^(?:[\w-]+\.)+[a-z]{2,}$/i.test(u.hostname)
      && !/\.(?:internal|local|lan|localhost|invalid|onion)$/i.test(u.hostname),'仅收不带账号参数的公开原件')
    let text
    try{text=decodeURIComponent(u.pathname+u.hash)}catch{check(false,'无效的原件定位')}
    localLine(text,390)
    check(!/[\\]|(?:secret|token|session|password|auth)[=:/]/i.test(text),'请去除私有参数')
    return u.href
  }
  const parts=raw.split('/')
  check(parts.length>1&&parts[0]===origin.project&&parts.every(s=>s&&!s.startsWith('.')&&!/[\\:%?#]/u.test(s))&&
    !/\/(?:密钥|日志|会话记录|credentials?|secret|private|auth|cookies?|应用数据|运行数据)(?:\/|$)/i.test(raw)&&
    /\.(md|txt|json|csv|html|png|pdf)$/i.test(raw),'请指向本项目可公开复验的材料')
  return raw
}
const short=(x)=>{check(typeof x==='string'&&/^[a-z0-9][a-z0-9._-]{0,70}$/i.test(x),'请用非私人英文短编号');return x}
function setup(db){
  db.exec("CREATE TABLE IF NOT EXISTS glow_research_rounds(work TEXT NOT NULL REFERENCES works(id),n INTEGER NOT NULL,request TEXT NOT NULL,fingerprint TEXT NOT NULL,event TEXT NOT NULL REFERENCES events(id),finished TEXT NOT NULL,detail TEXT NOT NULL,PRIMARY KEY(work,n),UNIQUE(work,request))")
}
const hasRounds=db=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_research_rounds'").get())
const hasClues=db=>Boolean(readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_round_clues'").get())
function setupClues(db){
  db.exec(`CREATE TABLE IF NOT EXISTS glow_round_clues(
    id TEXT PRIMARY KEY REFERENCES events(id), round_event TEXT NOT NULL REFERENCES events(id), n INTEGER NOT NULL,
    target TEXT NOT NULL REFERENCES works(id), phase INTEGER NOT NULL, finding TEXT NOT NULL,
    basis TEXT REFERENCES events(id), fingerprint TEXT NOT NULL UNIQUE
  );
  CREATE INDEX IF NOT EXISTS glow_round_clues_target ON glow_round_clues(target,phase);
  CREATE INDEX IF NOT EXISTS glow_round_clues_round ON glow_round_clues(round_event);
  CREATE TABLE IF NOT EXISTS glow_round_clue_reviews(
    event TEXT PRIMARY KEY REFERENCES events(id), clue TEXT NOT NULL REFERENCES glow_round_clues(id),
    work TEXT NOT NULL REFERENCES works(id), request TEXT NOT NULL, fingerprint TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('verify','withdraw')), evidence TEXT REFERENCES events(id),
    UNIQUE(work,request)
  );
  CREATE INDEX IF NOT EXISTS glow_round_clue_reviews_clue ON glow_round_clue_reviews(clue);`)
}
const projectOf=w=>w.category==='project'?w.id:w.parent
const sameProject=(a,b)=>a.present&&b.present&&a.id!=='inbox'&&b.id!=='inbox'&&
  (a.id===b.id||projectOf(a)&&projectOf(a)===projectOf(b))
const currentPhase=(db,work)=>readPlan(db,'SELECT phase FROM continuity_state WHERE work=?').get(work)?.phase??1
const activeEvent=(db,id,at)=>readPlan(db,`SELECT e.* FROM events e WHERE e.id=? AND e.recorded<=? AND e.effective<=? AND e.occurred<=?
  AND NOT EXISTS(SELECT 1 FROM events x WHERE x.replaces=e.id AND x.recorded<=? AND x.effective<=? AND x.occurred<=?)`)
  .get(id,at,at,at,at,at,at)
function usable(db,row,at){
  if(!row||row.kind==='withdraw')return false
  const [m]=annotate(db,[row],{at,known:at})
  return !m.expired&&!m.needsReview&&!m.overriddenBy&&!m.partialEdit&&m.interpretation?.lane!=='reference'
}
function verification(db,id,clue,work,phase,at){
  const event=activeEvent(db,id,at)
  const output=readPlan(db,'SELECT phase,audience FROM glow_outputs WHERE event=? AND work=?').get(id,work)
  return event?.work===work&&event.kind==='evidence'&&event.body&&event.reason&&event.source&&event.keep&&event.next&&
    output?.phase===phase&&output.audience==='background'&&JSON.parse(event.refs).includes(clue)&&usable(db,event,at)
}
const clueSelect=`SELECT c.*,e.work,e.title,e.body,e.next,e.source,e.seq,e.recorded FROM glow_round_clues c JOIN events e ON e.id=c.id`
function clueStatus(db,row,at){
  const reviews=readPlan(db,`SELECT r.action,r.evidence,r.event,e.body AS reason FROM glow_round_clue_reviews r
    JOIN events e ON e.id=r.event WHERE r.clue=? AND e.recorded<=? ORDER BY e.seq DESC`).all(row.id,at)
  const withdrawal=reviews.find(r=>r.action==='withdraw')
  if(withdrawal)return {state:'withdrawn',review:withdrawal}
  if(!activeEvent(db,row.id,at)||!activeEvent(db,row.round_event,at))return {state:'expired',because:'source'}
  const origin=getWork(db,row.work),target=getWork(db,row.target)
  if(!sameProject(origin,target))return {state:'expired',because:'work'}
  if(currentPhase(db,row.target)!==row.phase)return {state:'expired',because:'phase'}
  if(row.basis&&!usable(db,activeEvent(db,row.basis,at),at))return {state:'expired',because:'basis'}
  const verified=reviews.find(r=>r.action==='verify'&&verification(db,r.evidence,row.id,row.target,row.phase,at))
  return verified?{state:'verified',review:verified}:{state:'pending'}
}
const clueRef=({id,n,work})=>({id,n,work})
function pendingClues(db,work,at){
  if(!hasClues(db))return null
  const rows=readPlan(db,clueSelect+' WHERE c.target=? AND c.phase=? AND e.recorded<=? ORDER BY e.seq DESC')
    .all(work,currentPhase(db,work),at)
  const items=[]
  for(const row of rows){
    if(clueStatus(db,row,at).state==='pending')items.push(clueRef(row))
    if(items.length===3)break
  }
  return items.length?items:null
}
// The receiving work gets a pointer, never the finding, hypotheses or outcome.
export function roundClues(db,work){return pendingClues(db,work,iso())}
function clueDetails(db,event,at){
  if(!hasClues(db))return []
  return readPlan(db,clueSelect+' WHERE c.round_event=? ORDER BY e.seq').all(event).map(row=>({
    ...clueRef(row),target:row.target,targetPhase:row.phase,finding:row.finding,...(row.basis&&{basis:row.basis}),
    assumption:row.title,impact:row.body,check:row.next,source:row.source,...clueStatus(db,row,at)
  }))
}
function head(db,key){
  if(!hasRounds(db))return null
  const row=db.prepare('SELECT detail FROM glow_research_rounds WHERE work=? ORDER BY n DESC LIMIT 1').get(key)
  return row?JSON.parse(row.detail):null
}
function compact(r){return {n:r.n,event:r.event,finished:r.finished,version:r.version,purpose:r.purpose,
  actual:r.actual,change:r.change,next:r.next,source:r.source,trials:r.trials,...(r.clues?.length&&{clues:r.clues})}}
const budget=Object.freeze({hours:6,independentPercent:10,unit:'一次实际的独立查询或一次原件审阅。按相同口径记录，合计以十为单位。未达到不作完整轮。',example:{total:40,network:36,independent:4}})
export function roundStatus(db,args,ctx,version,now=Date.now()){
  check(exact(args,roundArgs,['work'])&&roles.includes(args.role??'lead'),'请给出工作编号和读取方式')
  check(args.signal===undefined||signal.enum.includes(args.signal),'请提供有效的实践情况')
  const origin=getWork(db,args.work)
  check(origin.present&&origin.id!=='inbox','请选择工作区内的工作')
  const notes='只读时钟与研究记录。没有唤醒器。外部材料只提供证据。已用比例按申报的查阅单位计算，不代表耗时或费用。'
  // An independent request must not be seeded with the lead's answers, titles or candidate URLs.
  if(args.role==='independent')return {version,budget,role:'independent',note:'只接收目标、限制和时间窗。在独立上下文另找入口，先报告证据与空缺，再看其他候选。不要读取主线答案。'}
  const limit=args.limit??4,offset=args.offset??0
  check(Number.isSafeInteger(limit)&&limit>0&&limit<=20&&Number.isSafeInteger(offset)&&offset>=0&&offset<1000000,'分页范围无效')
  check(args.round===undefined||args.role==='history'&&Number.isSafeInteger(args.round)&&args.round>0&&offset===0,'仅历史查询可指定来源轮号')
  const last=head(db,origin.id),next=last?Date.parse(last.finished)+interval:0
  const chain=continuity(db,'inspect',{work:origin.id,limit:1},ctx)
  const state={work:origin.id,expected:lastSeq(db,origin.id),generation:chain.generation,phase:chain.phase,
    version,round:(last?.n??0)+1}
  const receipt=digest(JSON.stringify([state,ctx.profileHash,last?.event??null]))
  const review=pendingPractice(db,origin.id,chain.phase,{at:iso(now),known:iso(now)})
  const urgent=review||args.signal&&args.signal!=='established'
  const practice=review??(urgent?{action:'review-now',reason:args.signal,
    note:'现在检查这一步缺什么，向同场景做得好的人学，并找反例。原题实做后核对。不改变六小时节奏。'}:
    args.signal==='established'?{action:'reuse-with-check',note:'核实类似条件下的复验记录，确认没有未处理的反馈，再沿用。仍按实物验收。'}:
    {action:'assess',note:'动手前逐步找经验缺口。受众、用途或环境有变时就地回查，别等下一轮。'})
  const result={...state,receipt,budget,trigger:'manual',due:now>=next,nextAt:last?iso(next):null,observedAt:iso(now),
    previous:last?compact(last):null,changedSinceLast:!!last&&(last.version!==version||last.phase!==chain.phase||last.generation!==chain.generation||last.profile!==ctx.profileHash),
    practice,note:notes}
  if(last&&result.due&&args.role!=='history'){
    const run=roundDue(db,origin.id,ctx,now)
    if(run)result.run=run
  }
  const clues=pendingClues(db,origin.id,iso(now))
  if(clues)result.clues=clues
  if(args.role==='history'){
    const list=!hasRounds(db)?[]:args.round===undefined?
      readPlan(db,'SELECT detail FROM glow_research_rounds WHERE work=? ORDER BY n DESC LIMIT ? OFFSET ?').all(origin.id,limit+1,offset):
      readPlan(db,'SELECT detail FROM glow_research_rounds WHERE work=? AND n=?').all(origin.id,args.round)
    result.rounds=list.slice(0,limit).map(r=>{
      const {profile,clues,...item}=JSON.parse(r.detail)
      return {...item,...(clues?.length&&{clues:clueDetails(db,item.event,iso(now))})}
    })
    if(list.length>limit)result.nextOffset=offset+limit
  }
  return result
}
function audit(rows,origin){
  check(Array.isArray(rows)&&rows.length>=2&&rows.length<=40,'请分别给出主线和自主探索的实际证据')
  const ids=new Set(),teams=new Map(),fingerprints=new Set(),counts={mature:0,reference:0,bridge:0,independent:0}
  const findings=rows.map(r=>{
    check(exact(r,item,Object.keys(item))&&lanes.includes(r.lane),'需要完整的研究路线')
    const id=short(r.id),agent=short(r.agent),owner=agent.toLowerCase(),independent=r.lane==='independent'
    check(!ids.has(id.toLowerCase()),'记录编号重复')
    ids.add(id.toLowerCase())
    check(!teams.has(owner)||teams.get(owner)===independent,'独立探索不能与主线路径共用工位')
    teams.set(owner,independent)
    check(Number.isSafeInteger(r.units)&&r.units>=1&&r.units<=90,'阅读单位无效')
    const question=localLine(r.question,170),source=reference(r.source,origin),outcome=localLine(r.outcome,340)
    const key=digest(JSON.stringify([question,source,outcome]).normalize('NFKC').toLowerCase())
    check(!fingerprints.has(key),'同一观察不能多次计入')
    fingerprints.add(key)
    counts[r.lane]+=r.units
    return {id,agent,lane:r.lane,units:r.units,question,source,outcome}
  })
  const total=Object.values(counts).reduce((a,b)=>a+b,0)
  check(total<=300&&total>0&&counts.independent*10===total,'完整轮应给 10% 独立探索。未完成的观察可单独留证，不要补造工作量。')
  return {findings,actual:{...counts,total,independentPercent:10,reported:true}}
}
function normalize(v){
  if(Array.isArray(v))return v.map(normalize)
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,normalize(v[k])]))
  return v
}
function saveClues(db,clues,origin,item,ctx,at){
  check(Array.isArray(clues)&&clues.length<=3,'每轮至多提交三条独立探索线索')
  if(!clues.length)return []
  setupClues(db)
  const saved=[]
  for(const clue of clues){
    check(exact(clue,clueFields,clueRequired),'线索需说明相关前提、实际影响和核验办法')
    const finding=item.findings.find(r=>r.id===clue.finding&&r.lane==='independent')
    check(finding,'线索必须指向本轮独立探索项')
    const target=clue.target===undefined?origin:getWork(db,clue.target)
    const sameWork=target.id===origin.id
    check(sameProject(origin,target),'只能关联同一已登记项目下的工作')
    const route=sameWork?{phase:item.phase,owner:'self'}:continuity(db,'inspect',{work:target.id,limit:1},ctx)
    check(route.owner==='self'&&(sameWork&&clue.targetPhase===undefined||clue.targetPhase===route.phase),
      '仅可关联自己负责的现行阶段，跨工作请给出明确阶段',409)
    const assumption=localLine(clue.assumption,140),impact=localLine(clue.impact,230),test=localLine(clue.check,260)
    const basis=clue.basis===undefined?null:short(clue.basis)
    if(basis){
      const row=activeEvent(db,basis,at)
      check(row?.work===target.id&&usable(db,row,at),'关联依据不属于该工作或已失效',409)
    }
    const fingerprint=digest(JSON.stringify([target.id,route.phase,basis,finding.source,assumption]).normalize('NFKC').toLowerCase())
    if(readPlan(db,'SELECT 1 FROM glow_round_clues WHERE fingerprint=?').get(fingerprint))continue
    const event=remember(db,{work:origin.id,kind:'note',title:assumption,body:impact,next:test,source:finding.source,
      refs:[item.event,...(basis?[basis]:[])],request:'round-clue-'+fingerprint},ctx.origin)
    db.prepare('INSERT INTO glow_round_clues VALUES(?,?,?,?,?,?,?,?)')
      .run(event.id,item.event,item.n,target.id,route.phase,finding.id,basis,fingerprint)
    saved.push(clueRef({id:event.id,n:item.n,work:origin.id}))
  }
  return saved
}
export function closeRound(db,args,ctx,version,clock){
  check(ctx.origin==='mcp'&&!ctx.child&&/^[a-f0-9]{24}$/.test(ctx.thread??''),'仅当前会话负责人可结轮',403)
  check(exact(args,closeArgs,closeRequired)&&closeArgs.isolation.enum.includes(args.isolation),'请提供独立尝试、原件和后续验证路径')
  const request=short(args.request),hash=digest(JSON.stringify(normalize(args)))
  return tx(db,()=>{
    const work=getWork(db,args.work)
    check(work.present&&work.id!=='inbox','工作不在本地')
    const scope=continuity(db,'inspect',{work:work.id,limit:1},ctx)
    check(scope.owner==='self'&&scope.generation===args.generation&&scope.phase===args.phase,'负责人或阶段已变，请复核',409)
    setup(db)
    const old=db.prepare('SELECT detail,fingerprint FROM glow_research_rounds WHERE work=? AND request=?').get(work.id,request)
    if(old){ check(old.fingerprint===hash,'同一编号的数据发生变化',409);return {...compact(JSON.parse(old.detail)),expected:lastSeq(db,work.id),repeated:true} }
    if(work.parent)check(readPlan(db,"SELECT 1 FROM works WHERE id=? AND present=1 AND category='project'").get(work.parent),
      '所属项目已不在工作区，请先核对原件',409)
    const now=clock??Date.now()
    const current=roundStatus(db,{work:work.id},ctx,version,now)
    check(current.expected===args.expected&&current.receipt===args.receipt,'本轮版本、工作或进展已变化，请重新读取',409)
    check(current.due,'距上次结束不足六小时，本次只留普通验证证据',409)
    const reservedRun=checkRoundLease(db,current,args,now)
    const verified=audit(args.findings,work)
    const trials=args.trials??[]
    check(Array.isArray(trials)&&trials.length<=10&&new Set(trials).size===trials.length,'试验编号无效')
    for(const event of trials){
      const proof=studyProof(db,{work:work.id,event},ctx,version)
      check(proof&&!proof.recheck,'引用的试验已过期、跨工作或当前不可核实',409)
    }
    const {purpose,change,next,source}={purpose:localLine(args.purpose,180),change:localLine(args.change,350),next:localLine(args.next,320),source:reference(args.source,work)}
    const finished=iso(now)
    const item={n:current.round,finished,phase:current.phase,generation:current.generation,version,profile:ctx.profileHash,
      ...verified,purpose,change,next,source,trials,isolation:args.isolation}
    const data=remember(db,{work:work.id,expected:current.expected,thread:ctx.thread,kind:'evidence',
      title:'研究第 '+item.n+' 轮 · '+purpose.slice(0,95),body:change,source,next,
      proof:'已登记 '+item.actual.total+' 个阅读单位，其中独立探索 '+item.actual.independent+' 个。仅作研究观察，商业成绩另验。',
      refs:trials,request:'round-'+digest(work.id+'|'+request)},ctx.origin)
    item.event=data.id
    if(Object.hasOwn(args,'clues'))item.clues=saveClues(db,args.clues,work,item,ctx,iso(now))
    if(reservedRun!==undefined)db.prepare('INSERT INTO glow_round_closures(work,round,run,event) VALUES(?,?,?,?)')
      .run(work.id,item.n,reservedRun,item.event)
    db.prepare('INSERT INTO glow_research_rounds VALUES(?,?,?,?,?,?,?)').run(work.id,item.n,request,hash,item.event,finished,JSON.stringify(item))
    return {...compact(item),expected:lastSeq(db,work.id),nextAt:iso(now+interval),trigger:'manual'}
  })
}

export function reviewRoundClue(db,args,ctx,version,now=Date.now()){
  check(ctx.origin==='mcp'&&!ctx.child&&/^[a-f0-9]{24}$/.test(ctx.thread??''),'仅当前会话负责人可处理线索',403)
  check(exact(args,reviewClueArgs,reviewClueRequired)&&reviewClueArgs.action.enum.includes(args.action),'请提供线索和处置方式')
  const request=short(args.request),id=short(args.id),reason=localLine(args.reason,220)
  const verify=args.action==='verify'
  check(verify===Object.hasOwn(args,'evidence'),'核销须提供复验证据；撤下只需给出原因')
  const evidence=verify?short(args.evidence):null,at=iso(now)
  const fingerprint=digest(JSON.stringify([normalize(args),version]))
  return tx(db,()=>{
    const work=getWork(db,args.work)
    check(work.present&&work.id!=='inbox','工作不在本地')
    const route=continuity(db,'inspect',{work:work.id,limit:1},ctx)
    check(route.owner==='self'&&route.generation===args.generation&&route.phase===args.phase,'负责人或阶段已变，请复核',409)
    check(hasClues(db),'线索不存在',404)
    const clue=readPlan(db,clueSelect+' WHERE c.id=?').get(id)
    check(clue&&(verify?clue.target:clue.work)===work.id,'线索不属于此次操作的工作',404)
    const old=readPlan(db,'SELECT event,fingerprint FROM glow_round_clue_reviews WHERE work=? AND request=?').get(work.id,request)
    const state=verify?'verified':'withdrawn'
    if(old){
      check(old.fingerprint===fingerprint,'同一编号的数据发生变化',409)
      return {id,state:clueStatus(db,clue,at).state,event:old.event,expected:lastSeq(db,work.id),repeated:true}
    }
    check(lastSeq(db,work.id)===args.expected,'这项工作有新记录，请重新读取',409)
    const current=clueStatus(db,clue,at).state
    check(verify?current==='pending':current!=='withdrawn','线索状态已有变化，请重新读取',409)
    if(verify)check(verification(db,evidence,id,work.id,route.phase,at),'请给出本工作当阶段引用此线索的有效背景证据',409)
    const event=remember(db,{work:work.id,expected:args.expected,kind:'note',
      title:verify?'独立探索线索已复验':'独立探索线索已撤下',body:reason,refs:evidence?[id,evidence]:[id],
      request:'round-clue-review-'+digest(work.id+'|'+request)},ctx.origin)
    db.prepare('INSERT INTO glow_round_clue_reviews VALUES(?,?,?,?,?,?,?)')
      .run(event.id,id,work.id,request,fingerprint,args.action,evidence)
    return {id,state,event:event.id,expected:event.seq}
  })
}
