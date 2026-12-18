// This is a local ledger. A read never wakes a model, fetches a URL or registers an OS task.
import {check,digest,iso,tx} from './store.mjs'
import {getWork,lastSeq,remember,safeText} from './journal.mjs'
import {continuity} from './continuity.mjs'
import {studyProof} from './study.mjs'
import {pendingPractice} from './practice.mjs'

const interval=6*3600000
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
export const roundArgs={work,role:choice(...roles),signal,limit:{type:'integer',minimum:1,maximum:20},offset:int}
export const closeArgs={...common,receipt:str('本工作 learning_round 的核对码'),purpose:str('本轮目标'),
  findings:{type:'array',minItems:2,maxItems:40,items:{type:'object',properties:item,required:Object.keys(item),additionalProperties:false}},
  change:str('哪些判断改变了，哪些仍不确定'),next:str('下轮先验什么'),
  trials:{type:'array',maxItems:10,items:str('可选，本轮实际 log_study 证据编号')},
  source:str('回到原件核对本轮用量和取舍'),isolation:choice('fresh-context','separate-worker')}
export const closeRequired=Object.keys(closeArgs).filter(k=>k!=='trials')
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
function head(db,key){
  if(!hasRounds(db))return null
  const row=db.prepare('SELECT detail FROM glow_research_rounds WHERE work=? ORDER BY n DESC LIMIT 1').get(key)
  return row?JSON.parse(row.detail):null
}
function compact(r){return {n:r.n,event:r.event,finished:r.finished,version:r.version,purpose:r.purpose,
  actual:r.actual,change:r.change,next:r.next,source:r.source,trials:r.trials}}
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
  if(args.role==='history'){
    const list=hasRounds(db)?db.prepare('SELECT detail FROM glow_research_rounds WHERE work=? ORDER BY n DESC LIMIT ? OFFSET ?').all(origin.id,limit+1,offset):[]
    result.rounds=list.slice(0,limit).map(r=>{const {profile,...item}=JSON.parse(r.detail);return item})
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
export function closeRound(db,args,ctx,version,now=Date.now()){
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
    if(old){ check(old.fingerprint===hash,'同一编号的数据发生变化',409);return {...compact(JSON.parse(old.detail)),repeated:true} }
    const current=roundStatus(db,{work:work.id},ctx,version,now)
    check(current.expected===args.expected&&current.receipt===args.receipt,'本轮版本、工作或进展已变化，请重新读取',409)
    check(current.due,'距上次结束不足六小时，本次只留普通验证证据',409)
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
    db.prepare('INSERT INTO glow_research_rounds VALUES(?,?,?,?,?,?,?)').run(work.id,item.n,request,hash,item.event,finished,JSON.stringify(item))
    return {...compact(item),nextAt:iso(now+interval),trigger:'manual'}
  })
}
