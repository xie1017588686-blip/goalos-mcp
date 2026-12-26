import {check,digest,iso,readPlan,uid} from './store.mjs'
import {lapsedSQL,limitClock,overrideLive,overrideClock} from './validity.mjs'
import {closedRequests,milestoneHead} from './milestone.mjs'
import {capabilityHead} from './capabilities.mjs'

const actions=['inventory','start','select','next','append','finish','resume']
const groups=['scope','materials','advice','counter']
export const briefPageSchema={
  type:'object',required:['action'],additionalProperties:false,
  description:'分批核对。inventory 分页列全约定编号及待核原因，只查不派。每次均传同一 work、role、generation、phase、expected。start 列当页编号，select 仅该页可传 outside，独审逐条 neutral。执行者 start 设 all=true 可按页全选。暂存每个 part，next 回传该页摘要。options 可 append 参考材料或 finish。ready 后核对清单并组装才可转交。resume 查本批。',
  properties:{
    action:{type:'string',enum:actions},all:{type:'boolean'},
    token:{type:'string',pattern:'^bp_[a-f0-9]{32}$'},
    received:{type:'string',pattern:'^[a-f0-9]{64}$',description:'本页完整 part 的 JSON.stringify 结果按 UTF-8 算 SHA-256 小写十六进制。'}
  }
}

// Reopening the CLI must not lose a checked page. One active run per work
// and role, no conversations, packet text, input excerpts or journal writes.
export function ensureBriefPages(db){
  if(readPlan(db,"SELECT 1 FROM sqlite_schema WHERE name='glow_brief_links' AND type='table'").get())return
  db.exec(`CREATE TABLE IF NOT EXISTS glow_brief_pages(
    work TEXT NOT NULL REFERENCES works(id), role TEXT NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY(work,role));
    CREATE TABLE IF NOT EXISTS glow_brief_members(
      work TEXT NOT NULL,role TEXT NOT NULL,event TEXT NOT NULL,lane TEXT NOT NULL,
      PRIMARY KEY(work,role,event),
      FOREIGN KEY(work,role) REFERENCES glow_brief_pages(work,role) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS glow_brief_order ON events(work,seq);
    CREATE INDEX IF NOT EXISTS glow_brief_checks ON glow_checks(work);
    CREATE TABLE IF NOT EXISTS glow_brief_links(
      work TEXT NOT NULL,role TEXT NOT NULL,event TEXT NOT NULL,receipt TEXT NOT NULL,
      PRIMARY KEY(work,role,event,receipt),
      FOREIGN KEY(work,role) REFERENCES glow_brief_pages(work,role) ON DELETE CASCADE);`)
}

const fail=(reason,id)=>({status:'blocked',control:{reason,...(id&&{id})}})
const encode=JSON.stringify
const marker=()=>uid('bp')
const versionOf=({work,role,expected,generation,phase})=>({work,role,expected,generation,phase})
const same=(a,b)=>encode(versionOf(a))===encode(versionOf(b))
const checkpoint=(db,work)=>{
  const check=readPlan(db,'SELECT max(rowid) AS n FROM glow_checks WHERE work=?').get(work).n
  const revision=readPlan(db,"SELECT 1 FROM sqlite_schema WHERE name='glow_capability_versions'").get()
    ?readPlan(db,'SELECT max(revision) AS n FROM glow_capability_versions WHERE work=?').get(work).n:0
  return check+'/'+revision
}
// Crossing an activation or expiry can change the set without a journal
// write. Check the first such boundary once, then compare clocks in O(1).
function nextBoundary(db,work,at){
  return readPlan(db,`SELECT min(t) AS t FROM (
    SELECT min(effective) t FROM events WHERE work=? AND effective>?
    UNION ALL SELECT min(occurred) FROM events WHERE work=? AND occurred>?
    UNION ALL SELECT min(recorded) FROM events WHERE work=? AND recorded>?
    UNION ALL SELECT min(until) FROM glow_limits WHERE work=? AND until>?)`)
    .get(work,at,work,at,work,at,work,at).t
}

// The cursor is not a client-provided offset. Visit *every* live goal as
// well as the mandatory cross-turn decisions, including old UI entries.
function candidates(db,s,size){
  const {work,at}=s
  const sql=`SELECT e.seq,e.id FROM events e
    LEFT JOIN glow_points p ON p.event=e.id LEFT JOIN glow_limits l ON l.event=e.id
    WHERE e.work=? AND e.seq>? AND e.seq<=? AND e.occurred<=? AND e.effective<=? AND e.recorded<=?
    AND (p.lane IN ('position','pause','keep','request','goal')
      OR (p.event IS NULL AND e.origin='ui' AND e.kind IN ('hold','reject','decision','change','goal')))
    AND (l.event IS NULL OR NOT ${lapsedSQL()})
    AND NOT EXISTS(SELECT 1 FROM events n WHERE n.replaces=e.id AND n.occurred<=? AND n.effective<=? AND n.recorded<=?)
    AND NOT EXISTS(SELECT 1 FROM glow_overrides o JOIN events v ON v.id=o.event
      JOIN glow_limits vl ON vl.event=o.event WHERE o.base=e.id AND ${overrideLive()})
    ORDER BY e.seq LIMIT ?`
  while(true){
    const rows=readPlan(db,sql).all(work,s.cursor,s.expected,at,at,at,...limitClock(at,at),at,at,at,...overrideClock(at,at),size)
    if(!rows.length)return []
    s.cursor=rows.at(-1).seq
    const ids=rows.map(r=>r.id)
    const closed=closedRequests(db,work,{at,known:at},ids)
    const active=ids.filter(id=>!closed.has(id))
    if(active.length||rows.length<size)return active
  }
}

export function briefPartDigest(part){
  check(part&&Object.keys(part).length===4&&typeof part.run==='string'&&Number.isSafeInteger(part.index)&&
    typeof part.chunk==='string'&&part.chunk.length>0&&typeof part.end==='boolean','页内容或字段不全')
  const {run,index,chunk,end}=part
  return digest(encode({run,index,chunk,end}))
}
const fold=(prior,received)=>digest(prior+received)
function seed(receipt){
  return digest(encode({...versionOf(receipt),run:receipt.run,at:receipt.at}))
}

const checksum=(chain,pages,outside)=>digest(encode({chain,pages,outside}))

// Only controller-held parts are assembled. An isolated reviewer receives
// the validated packet alone, never control state or the receipt.
export function assembleBriefPages(receipt,parts){
  check(receipt&&Number.isSafeInteger(receipt.pages)&&receipt.pages>0&&Number.isSafeInteger(receipt.outside)&&
    receipt.outside>=0&&['executor','challenger'].includes(receipt.role),'缺少完成清单')
  const packet={role:receipt.role,purpose:[],limits:[],materials:[]}
  let chain=seed(receipt),index=0,segment=''
  for(const part of parts){
    check(part&&part.index===++index&&part.run===receipt.run,'不是同一批的连续页')
    chain=fold(chain,briefPartDigest(part))
    segment+=part.chunk
    if(!part.end)continue
    const item=JSON.parse(segment)
    check(item.role===receipt.role,'工位不符')
    for(const [key,list] of Object.entries(item)){
      if(key==='role')continue
      check(Array.isArray(list)&&['purpose','limits','materials',...(receipt.role==='executor'?
        ['advice','counter','inference','referenceOnly']:[])].includes(key),'交接分组有误')
      const target=packet[key]??=[]
      target.push(...list)
    }
    segment=''
  }
  check(!segment&&index===receipt.pages&&checksum(chain,index,receipt.outside)===receipt.checksum&&packet.purpose.length>0,'漏页或内容与完成清单不符')
  return packet
}

// Opt-in local transport. It verifies bytes and ordering only. The caller
// chooses scope and neutral material, and separately judges the assembled text.
export async function collectBriefPages(call,base,{all=false,select,append=[]}={}){
  check(Object.keys(base).every(k=>['work','role','expected','generation','phase','budget'].includes(k))&&
    (all===true&&base.role==='executor'&&select===undefined||!all&&typeof select==='function'),
    '执行者全选须明示 all，其他情况请提供逐批核对函数')
  const send=async(page,extra={})=>{
    check(extra&&Object.keys(extra).every(k=>[...groups,'neutral','outside'].includes(k)),'请仅提交本批编号')
    const request={...base,...extra,page}
    let reply=await call(request)
    if(reply.status==='pointer'&&reply.required<=24000&&reply.required>(base.budget??6000))
      reply=await call({...request,budget:reply.required})
    return reply
  }
  const parts=[]
  const additional=append[Symbol.iterator]()
  let r=await send({action:'start',all})
  while(true){
    const token=r.token
    if(r.status==='select'){
      const choice=await select(r.ids)
      check(choice&&typeof choice==='object'&&!Array.isArray(choice),'请明确本批核对结果')
      r=await send({action:'select',token},choice)
    }else if(r.status==='partial'){
      check(r.part.index===parts.length+1&&(!parts.length||r.part.run===parts[0].run),'分页顺序有误')
      parts.push(r.part)
      r=await send({action:'next',token,received:briefPartDigest(r.part)})
    }else if(r.status==='options'){
      const next=additional.next()
      r=next.done?await send({action:'finish',token}):await send({action:'append',token},next.value)
    }else if(r.status==='ready'){
      check(same(base,r.receipt),'清单版本不一致')
      return {status:'ready',receipt:r.receipt,packet:assembleBriefPages(r.receipt,parts)}
    }else return r
  }
}

function validate(args){
  const {action,token,received,all}=args.page
  check(actions.includes(action),'请选择分页动作')
  check(all===undefined||action==='start'&&typeof all==='boolean'&&(!all||args.role==='executor'),'自动全选仅适用于执行者开批')
  if(action==='start'||action==='resume'||action==='inventory'&&token===undefined)check(token===undefined,'开批和查看进度无需游标')
  else check(typeof token==='string'&&/^bp_[a-f0-9]{32}$/.test(token),'请沿用同一批上一步的 token')
  check(action==='next'?typeof received==='string'&&/^[0-9a-f]{64}$/.test(received):received===undefined,'只在 next 时回传本页完整校验值')
  for(const key of groups)check(args[key]===undefined||action==='append','开批自动核对全量约定，附加材料请用 append')
  check(args.outside===undefined||action==='select','请逐批选出确实无关的编号')
  check(args.neutral===undefined||args.role==='challenger'&&['select','append'].includes(action),'独审仅核准本批原料')
  if(action==='append'&&args.role==='challenger')check(!args.scope&&!args.advice&&!args.counter,'独审只可另附核准的原料')
}

// One bounded database transaction per call. No cursor, reader or write lock
// survives a reply. An invalid call leaves the previous checkpoint intact.
export function briefPage(db,args,ctx,budget,render){
  validate(args)
  if(args.page.action==='inventory')return inventory(db,args,ctx,budget,render)
  const {work,role,page:{action,token,received,all=false},outside=[],neutral=[]}=args
  const now=iso(),owner=digest(ctx.thread)
  let s
  if(action==='start'){
    s={...versionOf(args),owner,run:marker(),at:now,until:nextBoundary(db,work,now),
      check:checkpoint(db,work),all,cursor:0,pages:0,purposes:0,excluded:0}
    s.chain=seed(s)
  }else{
    const row=readPlan(db,'SELECT state FROM glow_brief_pages WHERE work=? AND role=?').get(work,role)
    if(!row)return fail('restart')
    s=JSON.parse(row.state)
    if(owner!==s.owner||!same(args,s)||now<s.at||s.until&&now>=s.until||s.check!==checkpoint(db,work))return fail('refresh-brief')
    if(action!=='resume'&&token!==s.token)return fail('cursor')
  }
  const clock={at:s.at,known:s.at}
  const save=(reply,members=[])=>{
    if(encode(reply).length>budget)return {status:'pointer',incomplete:true,required:encode(reply).length,retry:'work_brief',page:args.page}
    if(action==='resume')return reply
    if(action==='start')db.prepare('DELETE FROM glow_brief_pages WHERE work=? AND role=?').run(work,role)
    db.prepare(`INSERT INTO glow_brief_pages VALUES(?,?,?)
      ON CONFLICT(work,role) DO UPDATE SET state=excluded.state`).run(work,role,encode(s))
    // Index receipt IDs once for this run. The same submitted source can
    // span thousands of old turns. Later pages inspect only linked receipts.
    if(action==='start')db.prepare(`INSERT OR IGNORE INTO glow_brief_links
      SELECT c.work,?,json_extract(r.value,'$[2]'),c.id FROM glow_checks c
      JOIN json_each(c.receipt,'$.ranges') r WHERE c.work=? AND json_extract(r.value,'$[2]') GLOB 'e_*'`)
      .run(role,work)
    if(members.length){
      const insert=db.prepare('INSERT INTO glow_brief_members VALUES(?,?,?,?)')
      for(const [id,lane] of members)insert.run(work,role,id,lane)
    }
    if(s.status==='ready'){
      db.prepare('DELETE FROM glow_brief_members WHERE work=? AND role=?').run(work,role)
      db.prepare('DELETE FROM glow_brief_links WHERE work=? AND role=?').run(work,role)
    }
    return reply
  }
  const show=()=>s.status==='ready'?{status:'ready',receipt:s.receipt}:
    {status:s.status,incomplete:true,token:s.token,...(s.status==='select'&&{ids:s.ids})}
  const issue=(status)=>{
    s.status=status
    s.token=marker()
  }
  const deliver=(batch,offset=0,members=[])=>{
    // An executor who requested the whole work must also see where the
    // preceding stage stopped. Keep this in the assistant-only section.
    let result
    if(batch.continuation){
      check(s.all&&role==='executor','交接通道有误')
      const milestones=milestoneHead(db,work),capabilities=capabilityHead(db,work)
      if(!milestones?.latest&&!capabilities)return fail('refresh-brief')
      result={status:'ready',packet:{role,purpose:[],inference:[{
        note:'上一阶段的观察和待核项，仅供核查。不得视为用户授权或本版已通过。',
        ...(milestones&&{milestones}),...(capabilities&&{capabilities})}]}}
    }else result=render(batch,clock)
    if(result.status!=='ready'){
      const issue=result.control.recheck?.[0]
      const id=issue?.id||issue?.ids?.[0]
      const blocked=fail(result.control.reason||issue?.reason||'recheck',id)
      if(issue?.reason==='coverage'&&id){
        const row=readPlan(db,`SELECT c.id FROM glow_unchecked u JOIN glow_checks c ON c.id=u.id AND c.work=u.work
          JOIN json_each(c.receipt,'$.ranges') a WHERE u.work=? AND json_extract(a.value,'$[2]')=?
          ORDER BY u.recorded DESC,c.id DESC LIMIT 1`).get(work,id)
        if(row)Object.assign(blocked.control,{next:'review_input',check:row.id})
      }else if(id)blocked.control.next=issue?.reason==='unlinked'?'review_input':'open_record'
      blocked.control.inventory='work_brief.page.inventory'
      return blocked
    }
    const body=encode(result.packet)
    if(!offset)s.purposes+=result.packet.purpose.filter(item=>role==='challenger'||item.kind==='goal').length
    if(!offset&&!Object.values(result.packet).some(x=>Array.isArray(x)&&x.length))return fail('empty')
    if(action!=='resume')issue('partial')
    const format=length=>({...show(),part:{run:s.run,index:s.pages+1,chunk:body.slice(offset,offset+length),end:offset+length===body.length}})
    let length=s.length
    if(action!=='resume'){
      let lo=0,hi=Math.min(budget,body.length-offset)
      while(lo<hi){
        const mid=Math.ceil((lo+hi)/2)
        if(encode(format(mid)).length<=budget)lo=mid
        else hi=mid-1
      }
      length=lo
      if(/[\uD800-\uDBFF]/u.test(body.charAt(offset+length-1)))length--
    }
    check(length>0,'预算过小，无法返回一个完整字符')
    const reply=format(length),hash=briefPartDigest(reply.part)
    if(action==='resume'&&hash!==s.hash)return fail('refresh-brief')
    Object.assign(s,{batch,offset,length,hash,end:reply.part.end})
    return save(reply,members)
  }
  const seek=(members=[])=>{
    const size=s.all?Math.max(1,Math.min(24,Math.floor(budget/200))):Math.min(24,Math.max(1,Math.floor((budget-128)/38)))
    const ids=candidates(db,s,size)
    if(!ids.length){
      if(s.all&&!s.handedOff&&role==='executor'&&(milestoneHead(db,work)?.latest||capabilityHead(db,work))){
        s.handedOff=true
        return deliver({continuation:true},0,members)
      }
      issue('options')
      return save(show(),members)
    }
    if(!s.all){
      issue('select')
      s.ids=ids
      return save(show(),members)
    }
    return deliver({lists:{scope:ids}},0,ids.map(id=>[id,'scope']))
  }
  if(action==='start')return seek()
  if(action==='resume')return s.status==='partial'?deliver(s.batch,s.offset):save(show())
  if(action==='select'&&s.status==='select'){
    if(outside.some(id=>!s.ids.includes(id)))return fail('outside')
    const scope=s.ids.filter(id=>!outside.includes(id))
    const batch={lists:{scope},outside,neutral}
    const members=s.ids.map(id=>[id,outside.includes(id)?'outside':'scope'])
    delete s.ids
    s.excluded+=outside.length
    if(scope.length)return deliver(batch,0,members)
    const result=render(batch,clock)
    return result.status==='ready'?seek(members):fail('outside')
  }
  if(action==='next'&&s.status==='partial'){
    if(received!==s.hash)return fail('receipt')
    s.chain=fold(s.chain,received)
    s.pages++
    if(!s.end)return deliver(s.batch,s.offset+s.length)
    for(const key of ['batch','offset','length','hash','end'])delete s[key]
    return seek()
  }
  if(action==='append'&&s.status==='options'){
    const lists=Object.fromEntries(groups.filter(k=>args[k]?.length).map(k=>[k,args[k]]))
    const members=Object.entries(lists).flatMap(([lane,ids])=>ids.map(id=>[id,lane]))
    const ids=members.map(([id])=>id)
    check(ids.length>0&&ids.length<=32&&new Set(ids).size===ids.length,'每次补充一至三十二个不同编号，可以连续补充')
    if(readPlan(db,`SELECT 1 FROM glow_brief_members WHERE work=? AND role=? AND event IN (SELECT value FROM json_each(?))`)
      .get(work,role,encode(ids)))return fail('duplicate')
    if(lists.scope?.length&&readPlan(db,`SELECT 1 FROM json_each(?) j LEFT JOIN glow_points p ON p.event=j.value
      LEFT JOIN glow_frames f ON f.event=j.value WHERE f.event IS NULL AND coalesce(p.lane,'')<>'reference'`)
      .get(encode(lists.scope)))return fail('scope')
    return deliver({lists,neutral},0,members)
  }
  if(action==='finish'&&s.status==='options'){
    if(!s.pages||!s.purposes)return fail('purpose')
    s.status='ready'
    s.receipt={...versionOf(s),run:s.run,at:s.at,pages:s.pages,checksum:checksum(s.chain,s.pages,s.excluded),outside:s.excluded}
    return save(show())
  }
  return fail('sequence')
}

// Inventory never produces a packet, approval, or exclusion. It can walk the
// whole work even if the strict execution path stops on an unresolved receipt.
// One small server-side cursor is kept separately from each live handoff.
function inventory(db,args,ctx,budget,render){
  const {work,page:{token}}=args,now=iso(),owner=digest(ctx.thread)
  check(args.role==='executor','清点仅供当前负责人使用')
  let state
  if(!token){
    state={...versionOf(args),owner,at:now,until:nextBoundary(db,work,now),check:checkpoint(db,work),cursor:0,seen:0,pending:0}
  }else{
    const row=readPlan(db,"SELECT state FROM glow_brief_pages WHERE work=? AND role='inventory'").get(work)
    if(!row)return fail('restart')
    state=JSON.parse(row.state)
    if(state.owner!==owner||state.token!==token||!same(args,state)||now<state.at||state.until&&now>=state.until||
      state.check!==checkpoint(db,work))return fail('refresh-brief')
  }
  const clock={at:state.at,known:state.at}
  const keys=candidates(db,state,Math.min(24,Math.max(1,Math.floor((budget-300)/132))))
  const indexed=new Map(keys.map(id=>[id,{id}]))
  if(keys.length){
    const result=render({lists:{scope:keys}},clock)
    if(result.status==='blocked')return fail(result.control.reason)
    for(const signal of result.control.recheck){
      const targets=signal.ids||[signal.id]
      for(const id of targets){
        const item=indexed.get(id)
        if(!item)return fail('refresh-brief')
        ;(item.issues??=[]).push(signal.reason)
        item.next=['coverage','unlinked'].includes(signal.reason)?'review_input':'open_record'
      }
    }
  }
  const items=[...indexed.values()]
  state.seen+=items.length
  state.pending+=items.filter(x=>x.issues).length
  state.token=marker()
  const result={status:'inventory',dispatchable:false,items,seen:state.seen,pending:state.pending,
    ...(!items.length?{complete:true}:{nextPage:{action:'inventory',token:state.token}})}
  if(encode(result).length>budget)return {status:'pointer',required:encode(result).length,incomplete:true,retry:'work_brief',page:args.page}
  if(!items.length)db.prepare("DELETE FROM glow_brief_pages WHERE work=? AND role='inventory'").run(work)
  else db.prepare("INSERT INTO glow_brief_pages VALUES(?,'inventory',?) ON CONFLICT(work,role) DO UPDATE SET state=excluded.state")
    .run(work,encode(state))
  return result
}
