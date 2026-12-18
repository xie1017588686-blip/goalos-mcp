
import {continuity} from './continuity.mjs'
import {getWork,lastSeq,safeText} from './journal.mjs'
import {annotate} from './points.mjs'
import {sessionFromMeta} from './session.mjs'
import {check,digest,iso,readPlan,tx,uid} from './store.mjs'

const scopes=['work','project','general']
const stages=['choose','create','deliver','verify','learn']
const sourceIntents=['preference','keep','goal','correction','decision','change','reject']
const sourcePattern=/^e_[a-f0-9]{32}$/
const cardPattern=/^pref_[a-f0-9]{32}$/
const advice='模型根据可核对的工作表态整理的待核问题。偏好只作参考，权限以当前决定为准。'
const text=(description,maxLength)=>({type:'string',description,maxLength})
const integer=(description,minimum=0)=>({type:'integer',minimum,description})
const choices=(...values)=>({type:'string',enum:values})
const list=(items,minItems,maxItems)=>({type:'array',items,minItems,maxItems})
const cardFields={
  scope:choices(...scopes),
  question:text('下次遇到类似任务时该考虑的问题',88),
  unless:text('出现何种情况要重新判断',85),
  cue:text('可选。给短目录的一句有条件的自检问题。只用于展示，不影响检索。',42),
  situations:list(text('相关用途或场景的短句',58),2,12),
  exclude:list(text('表面相似、实际不适用的场景',58),0,12),
  stage:choices(...stages),
  evidence:list(text('同工作听取原话时留下的现行分项编号',34),1,8)
}
const cardRequired=['scope','question','unless','situations','stage','evidence']
export const preferenceArgs={
  work:text('当前工作的编号',125),expected:integer('当前工作记录位置'),
  generation:integer('当前接手代次',1),phase:integer('当前工作阶段',1),
  request:text('同一改动重试时沿用的编号',100),
  action:choices('add','revise','retire'),id:text('要调整的偏好编号',37),
  revision:integer('要调整的精确版本',1),reason:text('这次为什么修订或停用',180),
  card:{type:'object',properties:cardFields,required:cardRequired,additionalProperties:false}
}
export const preferenceRequired=['work','expected','generation','phase','request','action']
const detailFields={add:['card'],revise:['id','revision','reason','card'],retire:['id','revision','reason']}
const tbl='glow_work_preferences'
const exists=db=>Boolean(readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(tbl))

function ensure(db){
  if(exists(db))return
  db.exec(`
    CREATE TABLE IF NOT EXISTS glow_work_preferences(
      id TEXT PRIMARY KEY,
      work TEXT NOT NULL REFERENCES works(id),
      project TEXT REFERENCES works(id),
      scope TEXT NOT NULL CHECK(scope IN ('work','project','general')),
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active','retired')),
      revision INTEGER NOT NULL CHECK(revision>0),
      recorded TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS glow_preferences_scope ON glow_work_preferences(status,scope,project,work);
    CREATE INDEX IF NOT EXISTS glow_preferences_question ON glow_work_preferences(fingerprint);
    CREATE TABLE IF NOT EXISTS glow_work_preference_versions(
      id TEXT NOT NULL REFERENCES glow_work_preferences(id),
      revision INTEGER NOT NULL,
      work TEXT NOT NULL REFERENCES works(id),
      request TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      recorded TEXT NOT NULL,
      runtime TEXT NOT NULL,
      reason TEXT NOT NULL,
      card TEXT NOT NULL,
      sources TEXT NOT NULL,
      PRIMARY KEY(id,revision),
      UNIQUE(work,request)
    );
  `)
}

function fields(value,allowed,required){
  return value&&typeof value==='object'&&!Array.isArray(value)
    &&Object.keys(value).every(k=>Object.hasOwn(allowed,k))
    &&required.every(k=>Object.hasOwn(value,k))
}

const norm=value=>value.normalize('NFKC').toLowerCase().replace(/[\p{Z}\p{P}\s]/gu,'')
function line(input,length){
  const value=safeText(input,length,true)
  check(!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)&&norm(value),'请保留一行可核对的简短问题或场景')
  return value
}

function guardId(value,pattern,label){
  check(typeof value==='string'&&pattern.test(value),label+'编号无效')
  return value
}

function guardInteger(value,min,max,label){
  check(Number.isSafeInteger(value)&&value>=min&&value<=max,label+'无效')
  return value
}

function strings(value,minimum,maximum){
  check(Array.isArray(value)&&value.length>=minimum&&value.length<=maximum,'场景条数不符合要求')
  const checked=value.map(t=>line(t,58))
  check(new Set(checked.map(norm)).size===checked.length,'场景有重复')
  return checked
}

function publicPhrasing(value){
  const brief=value.normalize('NFKC').replace(/\b[A-Z]\/[A-Z]\b/g,'').replace(/\b[0-9]+\/[0-9]+\b/g,'')
  return !/(?:[/\\]|\bwww\.|(?:^|[^\w])@[a-z0-9_\p{Script=Han}]{2,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[0-9]{11}\b)/iu.test(brief)
}

function inputCard(raw){
  check(fields(raw,cardFields,cardRequired),'请提供问题、暂停条件、使用阶段、适用场景和用户原话证据')
  check(scopes.includes(raw.scope)&&stages.includes(raw.stage),'请选择适用范围和阶段')
  check(Array.isArray(raw.evidence)&&raw.evidence.length>0&&raw.evidence.length<=8
    &&raw.evidence.every(e=>typeof e==='string'&&sourcePattern.test(e))
    &&new Set(raw.evidence).size===raw.evidence.length,'请指定一至八项不同的有效分项原话')
  const question=line(raw.question,88),unless=line(raw.unless,85)
  const cue=Object.hasOwn(raw,'cue')?line(raw.cue,42):undefined
  if(cue!==undefined)check(publicPhrasing(cue),'目录请用可通用的简短问题，不保留身份、路径或链接')
  const situations=strings(raw.situations,2,12),exclude=strings(raw.exclude??[],0,12)
  if(raw.scope==='general')check([question,unless,...situations,...exclude].every(publicPhrasing),
    '通用建议请抽象成做法，不保留身份、路径、链接或凭据')
  return {scope:raw.scope,question,unless,...(cue&&{cue}),situations,exclude,stage:raw.stage,evidence:[...raw.evidence].sort()}
}

function currentProject(db,work){
  if(!work?.present)return null
  if(work.category==='project')return work.id
  if(!work.parent)return null
  return readPlan(db,"SELECT id FROM works WHERE id=? AND category='project' AND present=1").get(work.parent)?.id??null
}

function ownerState(db,work,ctx){
  check(ctx?.origin==='mcp'&&!ctx.child&&/^[a-f0-9]{24}$/.test(ctx.thread??''),'仅本工作现任可以处理偏好记录',403)
  const live=continuity(db,'inspect',{work,limit:1},ctx)
  check(live.owner==='self','仅本工作现任可以处理偏好记录',403)
  return live
}

function matchingReceipt(db,source){
  // Each receipt range binds the original split offsets to its saved
  // journal event. A model-created note with the same title can't qualify.
  const matches=readPlan(db,`SELECT DISTINCT c.scope FROM glow_checks c JOIN json_each(c.receipt,'$.ranges') p
    WHERE c.work=? AND c.scope IN ('host','submitted') AND json_extract(p.value,'$[0]')=?
    AND json_extract(p.value,'$[1]')=? AND json_extract(p.value,'$[2]')=?`)
    .all(source.work,source.offset,source.offset+source.quote.length,source.id)
  return matches.some(r=>r.scope==='host')?'host':matches[0]?.scope
}

// Older local callers used the same listen receipts but labelled the source
// "local". Reconstruct the receipt key, including the session. Some versions
// included a turn in the locator and had no turn in the caller envelope.
// Never reinterpret these local submissions as host-verified utterances.
function localReceipt(db,entry){
  const match=/^codex:\/\/threads\/([a-f0-9-]{36})(?:#turn-([a-f0-9-]{36}))?$/iu.exec(entry.source)
  if(!match)return false
  const ctx=sessionFromMeta({threadId:match[1],'x-codex-turn-metadata':{turn_id:match[2]}})
  if(!ctx.thread||ctx.source!==entry.source)return false
  const receipt=readPlan(db,`SELECT 1 FROM glow_checks c JOIN json_each(c.receipt,'$.ranges') p
    WHERE c.id=? AND c.work=? AND c.source=? AND c.scope='submitted'
      AND json_extract(c.receipt,'$.status')='accounted'
      AND json_extract(p.value,'$[0]')=? AND json_extract(p.value,'$[1]')=? AND json_extract(p.value,'$[2]')=? LIMIT 1`)
  return [ctx.turn,''].some(turn=>turn!==undefined&&receipt.get(
    digest(JSON.stringify([entry.work,ctx.thread,turn,entry.evidence])),entry.work,entry.source,
    entry.offset,entry.offset+entry.quote.length,entry.id))
}

function sourceRecords(db,ids,at){
  const rows=new Map(),properties=new Map()
  if(!ids.length)return rows
  for(let start=0;start<ids.length;start+=40){
    const batch=ids.slice(start,start+40),marks=batch.map(()=>'?').join(',')
    const inputs=readPlan(db,`SELECT e.id,e.work,e.kind,e.origin,e.request,e.occurred,e.source,
      p.intent,p.flags,p.quote,p.offset,p.topic,p.evidence,l.event AS temporary
      FROM events e JOIN glow_points p ON p.event=e.id AND p.work=e.work
      LEFT JOIN glow_limits l ON l.event=e.id
      WHERE e.id IN (${marks}) AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
      AND NOT EXISTS(SELECT 1 FROM events newer WHERE newer.replaces=e.id
        AND newer.effective<=? AND newer.occurred<=? AND newer.recorded<=?)`)
      .all(...batch,at,at,at,at,at,at)
    for(const r of inputs){
      if(r.request?.startsWith('sp-')&&sourceIntents.includes(r.intent)&&!r.flags&&
        (r.origin==='mcp'||r.origin==='local'&&localReceipt(db,r))){
        properties.set(r.id,r)
      }
    }
    for(const entry of annotate(db,inputs.filter(r=>properties.has(r.id)).map(({id})=>({id})),{at,known:at})){
      if(!entry.expired&&!entry.overriddenBy&&!entry.partialEdit&&!entry.needsReview){
        rows.set(entry.id,properties.get(entry.id))
      }
    }
  }
  return rows
}

const usable=(source,work,scope)=>source?.work===work&&(scope==='work'||!source.temporary)

function checkedEvidence(db,card,work,at){
  const current=sourceRecords(db,card.evidence,at)
  return card.evidence.map(id=>{
    const found=current.get(id)
    check(usable(found,work.id,card.scope),'分项原话已失效、未明确采用，或超出该建议范围',409)
    const level=found.origin==='local'?'submitted':matchingReceipt(db,found)
    check(level,'无法关联该分项与本机用户输入核对回执',409)
    return {id,level,group:found.evidence,kind:found.intent,topic:found.topic,occurred:found.occurred}
  })
}

function viewCard(card,sources){
  const distinct=new Set(sources.map(s=>s.group))
  const levels=new Set(sources.map(s=>s.level))
  return {scope:card.scope,question:card.question,unless:card.unless,...(card.cue&&{cue:card.cue}),
    situations:card.situations,exclude:card.exclude,stage:card.stage,supportCount:distinct.size,
    evidenceLevel:levels.size===1?[...levels][0]:'mixed'}
}

const snapshot=row=>({id:row.id,revision:row.revision,status:row.status})
function canonical(value){
  if(Array.isArray(value))return value.map(canonical)
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]))
  return value
}

const readCurrent=(db,id)=>readPlan(db,`SELECT c.*,v.card,v.sources,v.runtime FROM glow_work_preferences c
  JOIN glow_work_preference_versions v ON v.id=c.id AND v.revision=c.revision WHERE c.id=?`).get(id)

export function writePreference(db,args,ctx,version){
  check(fields(args,preferenceArgs,preferenceRequired)&&Object.hasOwn(detailFields,args.action),'请提交完整的偏好记录操作')
  const own=[...preferenceRequired,...detailFields[args.action]]
  check(Object.keys(args).length===own.length&&own.every(k=>Object.hasOwn(args,k)),'本动作缺少必要字段或所给字段不适用')
  const action=args.action
  guardId(args.request,/^[a-z0-9][a-z0-9_.:-]{0,99}$/i,'重试')
  guardInteger(args.expected,0,Number.MAX_SAFE_INTEGER,'工作记录位置')
  guardInteger(args.generation,1,Number.MAX_SAFE_INTEGER,'接手代次')
  guardInteger(args.phase,1,Number.MAX_SAFE_INTEGER,'阶段')
  check(typeof version==='string'&&version.length>0&&version.length<=64,'需要可核对的程序版本')
  const hash=digest(JSON.stringify(canonical(args)))
  return tx(db,()=>{
    const work=getWork(db,args.work)
    check(work.present&&work.id!=='inbox','请指定仍在工作区内的工作')
    const live=ownerState(db,work.id,ctx)
    check(live.generation===args.generation&&live.phase===args.phase,'接手人或阶段已改，请刷新后重试',409)
    ensure(db)
    const prior=readPlan(db,`SELECT id,revision,status,fingerprint,recorded,card,sources FROM glow_work_preference_versions
      WHERE work=? AND request=?`).get(work.id,args.request)
    if(prior){
      check(prior.fingerprint===hash,'同一重试编号的内容不同',409)
      const latest=readCurrent(db,prior.id)
      return {...snapshot(prior),recorded:prior.recorded,...viewCard(JSON.parse(prior.card),JSON.parse(prior.sources)),repeated:true,
        ...(latest.revision!==prior.revision&&{superseded:true,current:snapshot(latest)}),note:advice}
    }
    check(lastSeq(db,work.id)===args.expected,'工作原话和证据有更新，请刷新后重试',409)
    let before
    if(action!=='add'){
      before=readCurrent(db,guardId(args.id,cardPattern,'偏好'))
      check(before?.work===work.id,'只能调整本工作归属的偏好',404)
      check(before.revision===guardInteger(args.revision,1,Number.MAX_SAFE_INTEGER,'偏好版本'),'该偏好已有新版，请先复查',409)
      check(before.status==='active'||action==='revise','这项偏好已经停用',409)
    }
    const reason=action==='add'?'根据工作表态整理待核问题':line(args.reason,180)
    const at=iso()
    const card=action==='retire'?JSON.parse(before.card):inputCard(args.card)
    const project=action==='retire'?before.project:currentProject(db,work)
    check(card.scope!=='project'||project||action==='retire','选择项目范围前须已有登记的项目')
    const sources=action==='retire'?JSON.parse(before.sources):checkedEvidence(db,card,work,at)
    const fingerprint=digest(JSON.stringify([card.scope,card.stage,norm(card.question)]))
    const id=before?.id??uid('pref')
    if(action!=='retire'){
      const existing=readPlan(db,`SELECT id FROM glow_work_preferences WHERE status='active' AND fingerprint=? AND id<>?
        AND (scope='general' OR (scope='project' AND project=?) OR (scope='work' AND work=?)) LIMIT 1`)
        .get(fingerprint,id,project,work.id)
      check(!existing,'已经有同样的参考问题，请选择要独立修订的记录',409)
    }
    const revision=(before?.revision??0)+1
    const status=action==='retire'?'retired':'active'
    db.prepare(`INSERT INTO glow_work_preferences (id,work,project,scope,fingerprint,status,revision,recorded)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      project=excluded.project,scope=excluded.scope,fingerprint=excluded.fingerprint,status=excluded.status,
      revision=excluded.revision,recorded=excluded.recorded`)
      .run(id,work.id,project,card.scope,fingerprint,status,revision,at)
    db.prepare(`INSERT INTO glow_work_preference_versions
      (id,revision,work,request,fingerprint,action,status,recorded,runtime,reason,card,sources) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,revision,work.id,args.request,hash,action,status,at,version,reason,JSON.stringify(card),JSON.stringify(sources))
    return {id,revision,status,recorded:at,...viewCard(card,sources),note:advice}
  })
}

// The retrieval layer reads only the suggestion and its applicability. Do not
// embed the originating project's name, the quote or the receipt in a hint.
export function preferenceRows(db,{work}={}){
  if(!exists(db))return []
  const origin=work?getWork(db,work):null
  const project=currentProject(db,origin)
  const records=readPlan(db,`SELECT c.*,v.card,v.sources,w.category,w.parent,w.present
    FROM glow_work_preferences c JOIN glow_work_preference_versions v
    ON v.id=c.id AND v.revision=c.revision JOIN works w ON w.id=c.work
    WHERE c.status='active' AND w.present=1 AND
      (c.scope='general' OR (c.scope='project' AND c.project=? AND (
        (w.category='project' AND w.id=c.project) OR w.parent=c.project
      )) OR (c.scope='work' AND c.work=?))
    ORDER BY c.recorded DESC,c.id`).all(project,origin?.present?origin.id:null)
    .map(r=>({...r,card:JSON.parse(r.card),sources:JSON.parse(r.sources)}))
  const active=sourceRecords(db,[...new Set(records.flatMap(r=>r.sources.map(s=>s.id)))],iso())
  return records.filter(row=>row.sources.every(s=>usable(active.get(s.id),row.work,row.scope)))
    .map(row=>({id:row.id,revision:row.revision,...viewCard(row.card,row.sources)}))
}

export function preferenceHistory(db,{work,id,limit=12,offset=0}={},ctx){
  guardId(id,cardPattern,'偏好')
  guardInteger(limit,1,24,'页大小')
  guardInteger(offset,0,100000,'页起始位置')
  check(work&&exists(db),'没有可查看的偏好记录',404)
  const origin=getWork(db,work)
  check(origin.present,'工作已离开本机目录',404)
  ownerState(db,origin.id,ctx)
  const current=readCurrent(db,id)
  check(current?.work===origin.id,'没有可查看的偏好记录',404)
  const page=readPlan(db,`SELECT revision,action,status,recorded,runtime,reason,card,sources
    FROM glow_work_preference_versions WHERE id=? ORDER BY revision DESC LIMIT ? OFFSET ?`)
    .all(id,limit+1,offset)
  const items=page.slice(0,limit).map(row=>({...row,card:JSON.parse(row.card),sources:JSON.parse(row.sources)}))
  const active=sourceRecords(db,[...new Set(items.flatMap(r=>r.sources.map(s=>s.id)))],iso())
  return {...snapshot(current),items:items.map(({card,sources,...rest})=>({...rest,
    ...viewCard(card,sources),sources:sources.map(({group,...s})=>({...s,active:usable(active.get(s.id),origin.id,card.scope)}))})),
    ...(page.length>limit&&{nextOffset:offset+limit}),note:advice}
}
