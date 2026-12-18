
import {continuity} from './continuity.mjs'
import {getWork,lastSeq,remember,safeText} from './journal.mjs'
import {annotate} from './points.mjs'
import {check,digest,iso,readPlan,tx,uid} from './store.mjs'
import {studyProof} from './study.mjs'

const string=description=>({type:'string',description})
const integer=(description,minimum=0)=>({type:'integer',minimum,description})
const bool=description=>({type:'boolean',description})
const choices=(...values)=>({type:'string',enum:values})
const box=(maxItems,items)=>({type:'array',maxItems,items})
const shape=(properties,required)=>({type:'object',properties,required,additionalProperties:false})
const identity=string('经验编号')
const revision=integer('明确引用的经验版本',1)
const reference=shape({id:identity,revision},['id','revision'])
const states=['candidate','adopted','demoted','archived','merged']
const actions=['propose','revise','adopt','demote','archive','restore','merge']
const work=string('已核对的本机工作编号')
const cardFields={
  title:string('这个经验解决的事'),
  principle:string('能重复验证的做法，内容只供参考'),
  appliesWhen:string('谁在什么情况下适用'),
  counterexample:string('反例、限制或需要停下复验的条件'),
  scope:choices('project','general'),
  sources:box(8,string('可核对的 HTTPS 来源或同项目公开工作材料相对路径')),
  dependencies:box(8,reference)
}
const requiredCard=['title','principle','appliesWhen','counterexample','scope','sources']
const proofFields={
  study:string('本工作 log_study 写回、匹配卡片 trialKey 的记录编号'),
  unseenCase:string('独立换例的输入和验收条件，避免客户原话和私有资料'),
  reference:string('可以复验的原始记录定位')
}
const queryLimit=16000
export const lessonSchema={
  work,id:identity,query:string('要解决的问题或已有做法中的词，先去掉敏感信息'),
  status:choices(...states),includeHistory:bool('在卡片原工作内查看修订沿革'),
  dependencies:box(8,reference),limit:{...integer('本页最多条数',1),maximum:24},
  offset:integer('下页起点')
}
export const lessonRequired=[]
export const reviseSchema={
  work,expected:integer('brief 返回的工作记录位置'),
  generation:integer('brief 返回的接手代次',1),phase:integer('brief 返回的阶段',1),
  request:string('同一动作重试沿用的稳定编号'),
  action:choices(...actions),id:identity,revision,reason:string('对采用、暂停或改变的简短说明'),
  card:shape(cardFields,requiredCard),fromRevision:integer('从指定的历史内容重新列为候选',1),
  verification:shape(proofFields,Object.keys(proofFields)),
  merge:box(8,reference)
}
export const reviseRequired=['work','expected','generation','phase','request','action']
const perAction={
  propose:['card'],revise:['id','revision','reason','card'],adopt:['id','revision','reason','verification'],
  demote:['id','revision','reason'],archive:['id','revision','reason'],
  restore:['id','revision','reason'],merge:['id','revision','reason','card','merge']
}
const lessonPattern=/^l_[a-f0-9]{32}$/
const eventPattern=/^e_[a-f0-9]{32}$/
const table='glow_learning_cards'
const contentBoundary='卡片和来源属于研究资料，需要当前工作另行判断与验证。记录不会执行指令或改动授权。'

function hasLibrary(db){
  return Boolean(readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
}

function ensureLibrary(db){
  if(hasLibrary(db))return
  db.exec(`
    CREATE TABLE IF NOT EXISTS glow_learning_cards(
      id TEXT PRIMARY KEY,
      work TEXT NOT NULL REFERENCES works(id),
      scope TEXT NOT NULL CHECK(scope IN('project','general')),
      revision INTEGER NOT NULL CHECK(revision>=1),
      status TEXT NOT NULL CHECK(status IN('candidate','adopted','demoted','archived','merged')),
      title TEXT NOT NULL,
      search TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      updated TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS glow_learning_recent
      ON glow_learning_cards(status,scope,updated DESC,id);
    CREATE INDEX IF NOT EXISTS glow_learning_work
      ON glow_learning_cards(work,updated DESC);
    CREATE INDEX IF NOT EXISTS glow_learning_fingerprint
      ON glow_learning_cards(fingerprint);
    CREATE TABLE IF NOT EXISTS glow_learning_revisions(
      id TEXT NOT NULL REFERENCES glow_learning_cards(id),
      revision INTEGER NOT NULL,
      status TEXT NOT NULL,
      event TEXT NOT NULL REFERENCES events(id),
      action TEXT NOT NULL,
      runtime TEXT NOT NULL,
      body TEXT NOT NULL,
      reason TEXT NOT NULL,
      proof TEXT,
      study TEXT UNIQUE REFERENCES events(id),
      merged_into TEXT REFERENCES glow_learning_cards(id),
      PRIMARY KEY(id,revision)
    );
    CREATE TABLE IF NOT EXISTS glow_learning_requests(
      work TEXT NOT NULL REFERENCES works(id),
      request TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      response TEXT NOT NULL,
      PRIMARY KEY(work,request)
    );
  `)
}

function validObject(value,fields,required=[]){
  return value&&typeof value==='object'&&!Array.isArray(value)
    &&Object.keys(value).every(k=>Object.hasOwn(fields,k))
    &&required.every(k=>Object.hasOwn(value,k))
}

function checkedInteger(v,minimum,maximum,label){
  check(Number.isSafeInteger(v)&&v>=minimum&&v<=maximum,label+'无效')
  return v
}

function checkedId(v,pattern,label){
  check(typeof v==='string'&&pattern.test(v),label+'无效')
  return v
}

function checkedReferences(value=[],label='依赖'){
  check(Array.isArray(value)&&value.length<=8,label+'最多八项')
  const refs=value.map(item=>{
    check(validObject(item,{id:0,revision:0},['id','revision']),label+'需要经验编号和明确版本')
    return {id:checkedId(item.id,lessonPattern,'经验编号'),
      revision:checkedInteger(item.revision,1,Number.MAX_SAFE_INTEGER,'经验版本')}
  })
  check(new Set(refs.map(r=>r.id)).size===refs.length,label+'包含重复经验')
  return refs.sort((a,b)=>a.id.localeCompare(b.id,'en'))
}

function safeLine(value,n){
  const s=safeText(value,n,true)
  check(!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s),'请保留单行摘要')
  return s
}

function scopeKey(db,work){
  if(!work?.present)return null
  if(work.category==='project')return work.id
  if(work.parent&&readPlan(db,"SELECT id FROM works WHERE id=? AND present=1 AND category='project'").get(work.parent))return work.parent
  return 'work:'+work.id
}

function obscuredMaterial(value){
  // These are locators. They must never carry authentication state, private
  // paths or local execution instructions. No source is fetched by this tool.
  return /(?:^|\/)(?:应用数据|运行数据|待删除|密钥|凭据|私密|日志|会话记录|sessions|rollouts|auth|credentials?|secrets?|AGENTS\.md|SKILL\.md)(?=\/|$)/iu.test(value)
}

function checkedSource(value,origin,scope){
  const item=safeLine(value,390)
  if(/^https:\/\//i.test(item)){
    let parsed
    try{parsed=new URL(item)}catch{check(false,'请给出可定位的 HTTPS 原件')}
    const domain=parsed.hostname
    check(parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&!parsed.search&&!parsed.port
      &&/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(domain)
      &&!/\.(?:local|localhost|internal|lan|test|invalid|example|onion)$/i.test(domain),'只保存不带账号参数的公开 HTTPS 原件')
    let loc
    try{loc=decodeURIComponent(parsed.pathname+parsed.hash)}catch{check(false,'原件定位编码不完整')}
    safeText(loc,390,true)
    check(!obscuredMaterial(loc)&&!/[\\\p{Cc}]/u.test(loc),'原件定位涉及保护目录')
    return parsed.href
  }
  check(scope==='project','通用经验只携带可公开核对的来源，相对路径留在所属项目',403)
  const parts=item.split('/')
  check(parts.length>1&&parts[0]===origin.project&&!obscuredMaterial(item)
    &&parts.every(s=>s&&!s.startsWith('.')&&!/[\\:%\p{Cc}]/u.test(s)),'只保存当前项目的相对原件路径',403)
  return item
}

function normalized(s){return s.normalize('NFKC').toLocaleLowerCase('und')}
function cardData(raw,origin,scope){
  check(validObject(raw,cardFields,requiredCard),'请提供经验、适用条件和反例')
  check(['project','general'].includes(raw.scope)&&(!scope||raw.scope===scope),'请保留经验的作用域')
  check(Array.isArray(raw.sources)&&raw.sources.length>0&&raw.sources.length<=8,'请给出一至八项可复验原件')
  const sources=[...new Set(raw.sources.map(s=>checkedSource(s,origin,raw.scope)))].sort()
  return {title:safeLine(raw.title,110),principle:safeLine(raw.principle,480),
    appliesWhen:safeLine(raw.appliesWhen,330),counterexample:safeLine(raw.counterexample,330),
    scope:raw.scope,sources,dependencies:checkedReferences(raw.dependencies)}
}

const scopeColumn="CASE WHEN w.category='project' THEN w.id ELSE COALESCE(p.id,'work:'||w.id) END"
const selected=`c.*,r.event,r.action,r.runtime,r.body,r.reason,r.proof,r.merged_into,
  w.project,w.present,${scopeColumn} AS scope_key`
const join=` FROM glow_learning_cards c JOIN glow_learning_revisions r
  ON r.id=c.id AND r.revision=c.revision JOIN works w ON w.id=c.work
  LEFT JOIN works p ON p.id=w.parent AND p.present=1 AND p.category='project' `
const getCard=(db,id)=>readPlan(db,'SELECT '+selected+join+'WHERE c.id=?').get(id)
const canRead=(row,originKey)=>row.present&&(row.scope==='general'||row.scope_key===originKey)
const triple=row=>({id:row.id,revision:row.revision,status:row.status})
const trialKey=row=>'lesson:'+row.id+'@'+row.revision
const bodyOf=row=>JSON.parse(row.body)

function lookupDependency(db,ref,originKey,share){
  const row=getCard(db,ref.id)
  return row&&canRead(row,originKey)&&(!share||row.scope==='general')?row:null
}

function evidenceCurrent(db,row,cache){
  if(cache.has(row.id))return cache.get(row.id)
  const id=row.proof&&JSON.parse(row.proof).study
  const at=iso()
  const event=id&&readPlan(db,`SELECT e.id FROM events e WHERE e.id=? AND e.work=? AND e.kind='evidence'
    AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
    AND NOT EXISTS(SELECT 1 FROM events c WHERE c.replaces=e.id AND c.effective<=? AND c.occurred<=? AND c.recorded<=?)`)
    .get(id,row.work,at,at,at,at,at,at)
  const record=event&&annotate(db,[event],{at,known:at})[0]
  const current=Boolean(record&&!record.needsReview&&!record.expired&&!record.overriddenBy&&!record.partialEdit)
  cache.set(row.id,current)
  return current
}

function checkDependencies(db,originKey,share,refs,{exclude=[],evidence=new Map()}={}){
  const banned=new Set(exclude)
  const seen=new Set()
  const findings=[]
  function visit(ref,depth){
    if(findings.length>=8)return
    const row=lookupDependency(db,ref,originKey,share)
    if(!row){findings.push({...ref,state:'unavailable'});return}
    if(banned.has(ref.id)){
      findings.push({...ref,state:'cycle-or-merged'})
      return
    }
    if(row.status!=='adopted'||row.revision!==ref.revision){
      findings.push({...ref,state:'changed',current:triple(row)})
      return
    }
    if(!evidenceCurrent(db,row,evidence)){
      findings.push({...ref,state:'needs-review',reason:'evidence-changed'})
      return
    }
    const tag=row.id+'@'+row.revision
    if(seen.has(tag))return
    if(depth>=8||seen.size>=64){findings.push({...ref,state:'needs-review'});return}
    seen.add(tag)
    for(const child of bodyOf(row).dependencies)visit(child,depth+1)
  }
  for(const ref of refs)visit(ref,0)
  return findings
}

function reportDependency(db,ref,originKey,evidence){
  const row=lookupDependency(db,ref,originKey,false)
  if(!row)return {...ref,state:'unavailable'}
  if(row.status!=='adopted'||row.revision!==ref.revision)return {...ref,state:'changed',current:triple(row)}
  const changed=evidenceCurrent(db,row,evidence)?
    checkDependencies(db,originKey,row.scope==='general',bodyOf(row).dependencies,{exclude:[row.id],evidence}):
    [{...ref,state:'needs-review',reason:'evidence-changed'}]
  return {...ref,state:changed.length?'needs-review':'current',...(changed.length&&{changed})}
}

function recoveryCandidates(db,row,body){
  if(!['demoted','archived'].includes(row.status))return []
  const candidates=[]
  for(const ref of body.merge??[]){
    const source=getCard(db,ref.id)
    if(source?.status==='merged'&&source.merged_into===row.id){
      candidates.push({...triple(source),title:source.title,fromRevision:ref.revision})
    }
  }
  return candidates
}

function pageCard(db,row,originKey,{details=false,manage=false,evidence=new Map()}={}){
  const body=bodyOf(row)
  const changed=checkDependencies(db,originKey,body.scope==='general',body.dependencies,{exclude:[row.id],evidence})
  if(row.status==='adopted'&&!evidenceCurrent(db,row,evidence)){
    changed.unshift({...triple(row),state:'needs-review',reason:'evidence-changed'})
  }
  const result={...triple(row),title:body.title,scope:row.scope,updated:row.updated,
    ...(changed.length&&{needsReview:true,changed})}
  if(details){
    Object.assign(result,body,{runtime:row.runtime})
    if(manage)Object.assign(result,{reason:row.reason,event:row.event,
      ...(row.proof&&{verification:JSON.parse(row.proof)}),...(body.merge&&{merge:body.merge})})
    else delete result.merge
    if(row.merged_into)result.mergedInto=row.merged_into
    if(manage){
      if(['candidate','demoted'].includes(row.status))result.trialKey=trialKey(row)
      const recovery=recoveryCandidates(db,row,body)
      if(recovery.length)result.recoveryCandidates=recovery
    }
  }
  return result
}

const localScope=`(c.scope='general' OR (c.scope='project' AND (${scopeColumn})=?))`
const fillerPairs=new Set(['嗯这','这个','那个','我们','你看','今天','昨天','明天','之前','以后','然后','再说','先把','一下','东西','事情','就是','这样','那么','怎么','什么','还有','可能','我的'])

function sample(items,maximum){
  const all=[...items]
  if(all.length<=maximum)return all
  return Array.from({length:maximum},(_,i)=>all[Math.round(i*(all.length-1)/(maximum-1))])
}

function searchTerms(query){
  const terms=new Set(),pairs=new Set(),phrases=new Set()
  for(const word of query.match(/[\p{Script=Han}]+|[a-z0-9][a-z0-9_-]+/gu)??[]){
    if(!/^\p{Script=Han}/u.test(word)){
      if(word.length<=64)terms.add(word)
      continue
    }
    const text=[...word]
    for(let i=0;i+1<text.length;i++){
      const pair=text[i]+text[i+1]
      if(!fillerPairs.has(pair))pairs.add(pair)
      if(i+2<text.length&&!fillerPairs.has(pair)&&!fillerPairs.has(text[i+1]+text[i+2])){
        phrases.add(pair+text[i+2])
      }
    }
  }
  return [...sample(terms,16).map(value=>[value,4]),...sample(phrases,36).map(value=>[value,3]),
    ...sample(pairs,24).map(value=>[value,1])]
}

function availableRows(db,{origin,originKey,manage,query,status,limit,offset}){
  const args=[originKey,status]
  const where=[localScope,'c.status=?','w.present=1']
  if(status!=='adopted'){
    if(!manage)return []
    where.push('c.work=?')
    args.push(origin.id)
  }
  if(!query){
    return readPlan(db,'SELECT '+selected+join+'WHERE '+where.join(' AND ')+' ORDER BY c.updated DESC,c.id LIMIT ? OFFSET ?')
      .all(...args,limit,offset)
  }
  const terms=searchTerms(query)
  if(!terms.length)return []
  // Exact titles and complete short queries outrank partial overlap. Select
  // terms throughout the utterance so one long introductory clause can't
  // displace concrete terms mentioned near the end.
  const score="CASE WHEN length(c.title)>=2 AND instr(?,lower(c.title))>0 THEN 512+min(length(c.title),60) ELSE 0 END"+
    (query.length<=180?" + CASE WHEN instr(c.search,?)>0 THEN 245 ELSE 0 END":"")+
    terms.map(([,weight])=>` + CASE WHEN instr(c.search,?)>0 THEN ${weight} ELSE 0 END`).join('')
  const binds=[query,...(query.length<=180?[query]:[]),...terms.map(([value])=>value)]
  return readPlan(db,`WITH ranked AS (
    SELECT c.id AS match_id, ${score} AS relevance ${join} WHERE ${where.join(' AND ')}
  ) SELECT ${selected} ${join} JOIN ranked ON ranked.match_id=c.id
    WHERE ranked.relevance>=? ORDER BY ranked.relevance DESC,c.updated DESC,c.id LIMIT ? OFFSET ?`)
    .all(...binds,...args,query.length<=3?1:3,limit,offset)
}

export function lessons(db,args={},ctx={},version){
  check(validObject(args,lessonSchema),'只接受经验查询参数')
  check(args.status===undefined||states.includes(args.status),'经验状态无效')
  check(args.includeHistory===undefined||typeof args.includeHistory==='boolean','沿革选项无效')
  const origin=args.work?getWork(db,args.work):null
  check(!origin||origin.present,'这项工作已离开当前工作区',404)
  const originKey=scopeKey(db,origin)
  const refs=checkedReferences(args.dependencies)
  const limit=checkedInteger(args.limit??10,1,24,'条数')
  const offset=checkedInteger(args.offset??0,0,100000,'起点')
  const query=args.query===undefined?'':normalized(safeText(args.query,queryLimit))
  const result={version,items:[],dependencies:[],note:contentBoundary}
  if(!hasLibrary(db)){
    if(args.id)check(false,'没有可读的该项经验',404)
    return {...result,dependencies:refs.map(ref=>({...ref,state:'unavailable'}))}
  }
  const manage=Boolean(origin&&ctx.origin==='mcp'&&!ctx.child&&ctx.thread&&
    continuity(db,'inspect',{work:origin.id,limit:1},ctx).owner==='self')
  const evidence=new Map()
  result.dependencies=refs.map(ref=>reportDependency(db,ref,originKey,evidence))
  if(args.id){
    const row=getCard(db,checkedId(args.id,lessonPattern,'经验编号'))
    const mayManage=manage&&origin.id===row?.work
    check(row&&canRead(row,originKey)&&(row.status==='adopted'||mayManage),'没有可读的该项经验',404)
    result.items=[pageCard(db,row,originKey,{details:true,manage:mayManage,evidence})]
    if(args.includeHistory){
      check(mayManage,'由当前负责人在经验所属工作查看沿革',403)
      const history=readPlan(db,`SELECT revision,status,action,runtime,event,reason,proof,merged_into,body
        FROM glow_learning_revisions WHERE id=? ORDER BY revision DESC LIMIT ? OFFSET ?`).all(row.id,limit+1,offset)
      result.history=history.slice(0,limit).map(r=>({revision:r.revision,status:r.status,action:r.action,runtime:r.runtime,
        event:r.event,reason:r.reason,card:bodyOf(r),...(r.proof&&{verification:JSON.parse(r.proof)}),
        ...(r.merged_into&&{mergedInto:r.merged_into})}))
      if(history.length>limit)result.nextOffset=offset+limit
    }
    return result
  }
  check(!args.includeHistory,'请先指定经验编号')
  const list=availableRows(db,{origin,originKey,manage,query,status:args.status??'adopted',limit:limit+1,offset})
  result.items=list.slice(0,limit).map(r=>pageCard(db,r,originKey,
    {details:true,manage:manage&&origin.id===r.work,evidence}))
  if(list.length>limit)result.nextOffset=offset+limit
  return result
}

export function lessonHints(db,{work,project,query,limit=3}={}){
  if(typeof query!=='string'||!query.trim()||!hasLibrary(db))return []
  let terms
  try{terms=normalized(safeText(query,queryLimit))}
  catch{return []}
  const origin=work?getWork(db,work):project?readPlan(db,
    "SELECT * FROM works WHERE present=1 AND category='project' AND project=? LIMIT 1").get(project):null
  const originKey=scopeKey(db,origin)
  const evidence=new Map()
  const hints=[]
  const maximum=Math.min(5,Math.max(0,limit))
  for(let offset=0;offset<48&&hints.length<maximum;offset+=12){
    const rows=availableRows(db,{origin,originKey,query:terms,status:'adopted',limit:12,offset})
    for(const row of rows){
      const suggestion=pageCard(db,row,originKey,{evidence})
      if(!suggestion.needsReview)hints.push(suggestion)
      if(hints.length>=maximum)return hints
    }
    if(rows.length<12)break
  }
  return hints
}

function canonical(value){
  if(Array.isArray(value))return value.map(canonical)
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]))
  return value
}

function cardFingerprint(body){
  // A recitation with different sources cannot multiply the same experience.
  return digest(JSON.stringify([body.scope,body.title,body.principle,body.appliesWhen,body.counterexample].map(normalized)))
}

function verifyProof(db,origin,row,args,ctx,version){
  const raw=args.verification
  check(validObject(raw,proofFields,Object.keys(proofFields)),'请提供对照记录、换例说明和验收原件')
  const id=checkedId(raw.study,eventPattern,'对照记录编号')
  const retained=studyProof(db,{work:origin.id,event:id},ctx,version)
  check(retained?.verdict==='candidate'&&!retained.recheck&&retained.candidate===trialKey(row)
    &&retained.checks?.some(x=>x.area==='transfer'&&x.after),
    '请先以本卡 trialKey 为候选版完成当前阶段的对照和换例',409)
  const report=readPlan(db,'SELECT seq FROM events WHERE id=? AND work=?').get(id,origin.id)
  const created=readPlan(db,'SELECT seq FROM events WHERE id=?').get(row.event)
  check(report&&created&&report.seq>created.seq,'对照必须在本经验版本形成之后完成',409)
  check(!readPlan(db,'SELECT 1 FROM glow_learning_revisions WHERE study=?').get(id),'对照证据已经用于采用',409)
  const reference=checkedSource(raw.reference,origin,'project')
  return {study:id,receipt:retained.receipt,unseenCase:safeLine(raw.unseenCase,300),reference,
    transfer:retained.checks.filter(x=>x.area==='transfer').map(x=>x.id),
    assessment:'reported',note:'由当前工作核对对照回执和换例记录，测试的执行者及独立性需回原件确认。'}
}

function saveRevision(db,row,revision,status,action,version,body,event,reason,proof=null,mergedInto=null){
  const fingerprint=cardFingerprint(body)
  const searchable=normalized([body.title,body.principle,body.appliesWhen,body.counterexample].join(' '))
  db.prepare(`INSERT INTO glow_learning_cards(id,work,scope,revision,status,title,search,fingerprint,updated)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,
    status=excluded.status,title=excluded.title,search=excluded.search,fingerprint=excluded.fingerprint,updated=excluded.updated`)
    .run(row.id,row.work,body.scope,revision,status,body.title,searchable,fingerprint,event.recorded)
  db.prepare(`INSERT INTO glow_learning_revisions(id,revision,status,event,action,runtime,body,reason,proof,study,merged_into)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(row.id,revision,status,event.id,action,version,JSON.stringify(body),reason,
      proof?JSON.stringify(proof):null,proof?.study??null,mergedInto)
  return {id:row.id,work:row.work,revision,status,event:event.id,title:body.title,scope:body.scope,updated:event.recorded}
}

const labels={propose:'暂记候选',revise:'修订候选',adopt:'采用',demote:'降级',archive:'归档',restore:'重新列入候选',merge:'暂记合并候选'}
const nextStatus={propose:'candidate',revise:'candidate',adopt:'adopted',demote:'demoted',archive:'archived',restore:'candidate',merge:'candidate'}
const allowed={
  adopt:['candidate','demoted'],demote:['adopted'],archive:['candidate','adopted','demoted'],
  restore:['archived','merged'],revise:['candidate','demoted'],merge:['candidate','demoted']
}

function getSameWork(db,ref,origin,scope){
  const row=getCard(db,ref.id)
  check(row?.work===origin.id&&(!scope||row.scope===scope),'只能治理当前工作和作用域中的经验',403)
  check(row.revision===ref.revision,'经验版本已更新，请先查看当前内容',409)
  return row
}

function pendingMerge(db,origin,target,body){
  const pending=[]
  for(const ref of body.merge??[]){
    const source=getCard(db,ref.id)
    // A revalidated merger may keep the originals it already retired. The
    // merger cannot silently retire a source somebody has since restored.
    if(source?.work===origin.id&&source.scope===body.scope&&source.status==='merged'&&
      source.merged_into===target.id&&source.revision===ref.revision+1)continue
    const current=getSameWork(db,ref,origin,body.scope)
    check(['candidate','adopted','demoted'].includes(current.status),'拟合并经验已失效，请重查',409)
    pending.push(current)
  }
  return pending
}

export function reviseLesson(db,args,ctx={},version){
  check(ctx.origin==='mcp'&&!ctx.child&&/^[a-f0-9]{24}$/.test(ctx.thread??''),'由当前负责人治理经验',403)
  check(validObject(args,reviseSchema,reviseRequired)&&Object.hasOwn(perAction,args.action),'请提供完整的经验治理操作')
  const action=args.action
  const fields=[...reviseRequired,...perAction[action]]
  const optional=action==='restore'&&args.fromRevision!==undefined?1:0
  check(Object.keys(args).length===fields.length+optional&&fields.every(k=>Object.hasOwn(args,k)),'本动作缺少字段或含不适用字段')
  const request=checkedId(args.request,/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/,'重试编号')
  const expected=checkedInteger(args.expected,0,Number.MAX_SAFE_INTEGER,'工作记录位置')
  const generation=checkedInteger(args.generation,1,Number.MAX_SAFE_INTEGER,'接手代次')
  const phase=checkedInteger(args.phase,1,Number.MAX_SAFE_INTEGER,'阶段')
  const hash=digest(JSON.stringify(canonical(args)))
  check(typeof version==='string'&&version.length>0&&version.length<=64,'需核对运行版本')
  return tx(db,()=>{
    const origin=getWork(db,args.work)
    check(origin.present&&origin.id!=='inbox','请选择仍在工作区的正式工作')
    const originKey=scopeKey(db,origin)
    const live=continuity(db,'inspect',{work:origin.id,limit:1},ctx)
    check(live.owner==='self','由当前负责人治理经验',403)
    check(live.generation===generation&&live.phase===phase,'接手人或阶段已改变，请刷新工作',409)
    ensureLibrary(db)
    const saved=readPlan(db,'SELECT fingerprint,response FROM glow_learning_requests WHERE work=? AND request=?')
      .get(origin.id,request)
    if(saved){
      check(saved.fingerprint===hash,'重试的经验操作内容已变化',409)
      const response=JSON.parse(saved.response)
      const current=getCard(db,response.id)
      return {...response,repeated:true,
        ...(current&&current.revision!==response.revision&&{superseded:true,current:triple(current)})}
    }
    check(lastSeq(db,origin.id)===expected,'这项工作有新记录，请刷新后重试',409)
    const row=action==='propose'?{id:uid('l'),work:origin.id,revision:0}:
      getSameWork(db,{id:checkedId(args.id,lessonPattern,'经验编号'),
        revision:checkedInteger(args.revision,1,Number.MAX_SAFE_INTEGER,'经验版本')},origin)
    if(action!=='propose')check(allowed[action].includes(row.status),'这项经验当前不能进行该治理操作',409)
    const reason=action==='propose'?'等待实际验证':safeLine(args.reason,210)
    const priorBody=row.revision?bodyOf(row):null
    let body=args.card?cardData(args.card,origin,row.scope):priorBody
    if(optional){
      const old=checkedInteger(args.fromRevision,1,row.revision,'历史版本')
      const source=readPlan(db,'SELECT body FROM glow_learning_revisions WHERE id=? AND revision=?').get(row.id,old)
      check(source,'历史版本不可用',404)
      body=bodyOf(source)
    }
    if(action==='restore')delete body.merge
    if(action==='revise'&&priorBody.merge?.length){
      body.merge=priorBody.merge
      body.sources=[...new Set([...body.sources,...priorBody.sources])].sort()
      check(body.sources.length<=24,'合并的独立来源超过 24 项，请拆分')
    }

    if(['propose','revise','merge','restore'].includes(action)){
      const other=readPlan(db,'SELECT c.id '+join+
        "WHERE c.fingerprint=? AND c.id<>? AND w.present=1 AND c.status NOT IN('merged','archived') AND "+localScope+
        ' LIMIT 1').get(cardFingerprint(body),row.id,originKey)
      check(!other,'已有相同经验，请复验、合并或更新原卡片',409)
    }

    let sources=[]
    if(action==='merge'){
      const refs=checkedReferences(args.merge,'拟合并来源')
      check(refs.length>0&&!refs.some(ref=>ref.id===row.id),'请指定其他待合并经验')
      sources=refs.map(ref=>getSameWork(db,ref,origin,body.scope))
      check(sources.every(src=>['candidate','adopted','demoted'].includes(src.status)),'归档或已合并经验需要先取回',409)
      body.merge=refs
      const mergedSources=new Set([...body.sources,...bodyOf(row).sources,...sources.flatMap(src=>bodyOf(src).sources)])
      check(mergedSources.size<=24,'合并的独立来源超过 24 项，请拆分')
      body.sources=[...mergedSources].sort()
    }
    let proof=null
    if(action==='adopt'){
      sources=pendingMerge(db,origin,row,body)
      proof=verifyProof(db,origin,row,args,ctx,version)
    }
    if(['propose','revise','merge','adopt'].includes(action)){
      const changes=checkDependencies(db,originKey,body.scope==='general',body.dependencies,
        {exclude:[row.id,...(body.merge??[]).map(s=>s.id)]})
      check(!changes.length,'依赖已改变、超出作用域或尚未验证，请先复查',409)
    }
    const event=remember(db,{work:origin.id,kind:'note',title:labels[action]+'经验 · '+body.title,
      body:reason,expected,request:'lesson-'+digest(origin.id+' '+request)},'mcp')
    const savedCard=saveRevision(db,row,row.revision+1,nextStatus[action],action,version,body,event,reason,proof)
    let merged=[]
    if(action==='adopt'&&sources.length){
      merged=sources.map(src=>saveRevision(db,src,src.revision+1,'merged',action,version,
        bodyOf(src),event,'经合并经验验证后归并',null,row.id))
    }
    const recovery=recoveryCandidates(db,savedCard,body)
    const response={...savedCard,version,
      ...(savedCard.status==='candidate'||savedCard.status==='demoted'?{trialKey:trialKey(savedCard)}:{}),
      ...(merged.length&&{merged:merged.map(triple)}),...(proof&&{verification:proof}),
      ...(recovery.length&&{recoveryCandidates:recovery}),
      note:contentBoundary}
    db.prepare('INSERT INTO glow_learning_requests(work,request,fingerprint,response) VALUES(?,?,?,?)')
      .run(origin.id,request,hash,JSON.stringify(response))
    return response
  })
}
