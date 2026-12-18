import {readPlan} from './store.mjs'
import {check, digest, iso, tx} from './store.mjs'
import {clip, safeText, windows} from './journal.mjs'
import {limitClock, lapsedSQL} from './validity.mjs'

// A receipt says which stretches of an input were considered. It cannot
// certify that the model understood the speaker, or that a goal was met.
// Neither omitted spans nor full input are materialized in the journal.
export function ensureAccounting(db){
  if(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('glow_carry','glow_checks','glow_unchecked') AND type='table'").get().n===3)return
  tx(db,()=>db.exec(
    'CREATE TABLE IF NOT EXISTS glow_carry(event TEXT PRIMARY KEY REFERENCES events(id), work TEXT NOT NULL REFERENCES works(id));'+
    'CREATE INDEX IF NOT EXISTS glow_carry_work ON glow_carry(work);'+
    'CREATE TABLE IF NOT EXISTS glow_checks(id TEXT PRIMARY KEY,work TEXT NOT NULL REFERENCES works(id), recorded TEXT NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL, receipt TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_checks_recent ON glow_checks(work,recorded DESC);'+
    'CREATE TABLE IF NOT EXISTS glow_unchecked(id TEXT PRIMARY KEY,work TEXT NOT NULL,recorded TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_open_recent ON glow_unchecked(work,recorded DESC);'+
    "INSERT OR IGNORE INTO glow_unchecked SELECT id,work,recorded FROM glow_checks WHERE json_extract(receipt,'$.status')='review';"
  ))
}

const number=/[\d０-９]+(?:[.,:：/．]\d+)*(?:[ \t]*(?:KiB|MiB|GiB|KB|MB|GB|ms|毫秒|分钟|小时|[%％倍年月日次万亿秒分时天]))?|[零一二三四五六七八九十百千万亿两〇]+(?:点[零一二三四五六七八九]+)?(?:倍|次|年|月|日|毫秒|分钟|小时|秒|分|时|天|%)/giu
const significant=s=>s.replace(/[^\p{N}\p{L}]/gu,'')
export function splitInput(query){
  const parts=[]
  // Positions are JS string offsets; never break a surrogate pair. Punctuation
  // separates review spans only. It does not decide a role or a direction.
  for(const m of query.matchAll(/[^，,。！？!?；;\r\n]{1,88}/gu)){
    const value=m[0].trim()
    if(!significant(value))continue
    const start=m.index+m[0].indexOf(value)
    const part={id:parts.length+1,start,end:start+value.length,text:value}
    const amounts=[...value.matchAll(number)].map(x=>({value:x[0],start:start+x.index,end:start+x.index+x[0].length}))
    if(amounts.length)part.amounts=amounts
    parts.push(part)
  }
  return parts
}
export function inputView(query,verification={},start=0){
  const units=splitInput(query)
  const offset=Math.max(0,Number(start)||0)|0
  const items=units.slice(offset,offset+120).map(({id,text,start,amounts})=>({id,text,start,...(amounts&&{quantities:amounts.map(x=>x.value)})}))
  return {digest:digest(query),length:query.length,count:units.length,items,...(offset+items.length<units.length&&{nextOffset:offset+items.length}),source:sourceStatus(verification)}
}
function sourceStatus(v){
  return v?.available?(v.matched?'host':'mismatch'):'submitted'
}
const omissionReasons=['illustration','repeated','context','filler','question','private','retracted']
export function exclusions(input,total){
  const out={}
  check(Array.isArray(input)&&input.length<=30,'仅提供本次确实核对过的省略项')
  for(const group of input){
    check(group&&omissionReasons.includes(group.reason)&&Array.isArray(group.ids)&&group.ids.length>0&&group.ids.length<=180,'请用 compose 的编号和省略原因')
    for(const id of group.ids){
      check(Number.isSafeInteger(id)&&id>=1&&id<=total&&!out[id],'省略编号有误或重复')
      out[id]=group.reason
    }
  }
  return out
}
export function carry(db,work,id,previous){
  if(previous&&!db.prepare('SELECT 1 FROM glow_carry WHERE event=?').get(previous))return
  db.prepare('INSERT OR IGNORE INTO glow_carry VALUES(?,?)').run(id,work)
}
export function checkInput(db,{work,query,ctx,args,source,accepted,route,declined}){
  const parts=splitInput(query),hash=digest(query)
  const id=digest(JSON.stringify([work,ctx.thread||'',ctx.turn||'',hash]))
  const before=db.prepare('SELECT receipt,scope FROM glow_checks WHERE id=?').get(id)
  const old=before?JSON.parse(before.receipt):{}
  const explicit=exclusions(args.omit??[],parts.length)
  if(Object.keys(explicit).length)check(args.inputDigest===hash,'请带上同一份 compose 返回的 inputDigest，再按编号说明已读过的背景')
  const skip={...old.skip,...explicit}
  const ranges=old.ranges||[]
  const add=(start,length,event)=>{
    const end=start+length
    if(start>=0&&length&&!ranges.some(r=>r[0]===start&&r[1]===end&&r[2]===event))ranges.push([start,end,event])
  }
  for(const {p,event} of accepted){
    add(p.start,p.quote.length,event)
    for(const extra of [p.keep,p.reason,p.info?.when,p.info?.learned])if(extra)add(query.indexOf(extra),extra.length,event)
  }
  if(['taken','continuing'].includes(route.state))add(query.indexOf(args.assignment),args.assignment.length,'handoff')
  // Even a second pass on the same input must not reconstruct a long transcript.
  const marks=new Uint8Array(query.length)
  for(const [start,end] of ranges)marks.fill(1,start,end)
  check(marks.reduce((n,v)=>n+v,0)<=900,'一轮只保留最有用的短证据，勿分批抄入长对话')
  const missing=[],amounts=[],used=[],unverified=[]
  for(const p of parts){
    const spans=marks.subarray(p.start,p.end)
    const found=spans.some(v=>v!==0)
    const gaps=p.amounts?.filter(a=>marks.subarray(a.start,a.end).includes(0))||[]
    // A quantity cannot disappear inside a different excerpt of the same span.
    // A reason for not retaining its span must come from the model, explicitly.
    if(found)used.push(p.id)
    const rest=Array.from(p.text.split(''),(c,i)=>spans[i]?' ':c).join('').split(/ +/u)
    const outstanding=!found||gaps.length||rest.some(s=>significant(s).length>0)
    if(!outstanding){delete skip[p.id];continue}
    if(skip[p.id])continue
    missing.push(p.id)
    if(gaps.length){
      amounts.push(p.id)
      // Salvage a short measurement, not a phrase, identity or surrounding
      // private data. It is never inserted into the active decision index.
      for(const x of gaps){
        if(unverified.length>=6||x.value.length>16||query.length<=x.value.length)continue
        if(!/^(?:[\d０-９]{1,5}(?:[.．]\d{1,3})?|[零一二三四五六七八九十百千万亿两〇点]{1,9})\s*(?:倍|次|毫秒|分钟|秒|小时|天|%|％|KiB|MiB|GiB|KB|MB|GB|ms)$/iu.test(x.value))continue
        unverified.push({id:p.id,measurement:x.value,referenceOnly:true})
      }
    }
  }
  const v=ctx.verification
  const scope=old.scope==='host'||sourceStatus(v)==='host'?'host':'submitted'
  const stats={scope,total:parts.length,excerpted:used.length,omitted:Object.keys(skip).length,
    unchecked:missing.length,quantities:amounts.length,declined:declined.length}
  const report={...stats,status:missing.length||declined.length?'review':'accounted',
    ...(v?.seen>1&&{otherInputs:v.seen-1})}
  const receipt={...report,ranges,skip,missing,amounts,...(unverified.length&&{unverified})}
  // Keep just the locator, classified positions and relationships, never the
  // input or per-slice fingerprints. Responses can show live gaps temporarily.
  const timestamp=iso()
  db.prepare('INSERT OR REPLACE INTO glow_checks VALUES(?,?,?,?,?,?)').run(id,work,timestamp,source,scope,JSON.stringify(receipt))
  if(report.status==='review')db.prepare('INSERT OR REPLACE INTO glow_unchecked VALUES(?,?,?)').run(id,work,timestamp)
  else if(before)db.prepare('DELETE FROM glow_unchecked WHERE id=?').run(id)
  const ids=[...new Set([...amounts,...missing])]
  return {...report,inputDigest:hash,unread:ids.slice(0,30).map(i=>({id:i,text:clip(parts[i-1].text,80),
    ...(amounts.includes(i)&&{quantity:true})})),...(ids.length>30&&{more:ids.slice(30)}),
    note:(scope==='host'?'宿主文字比对相符。':'仅核对模型提交的本轮文字，宿主没有独立对照。')+
      (missing.length?'逐项回看未覆盖片段。补充要点或按编号解释省略，沿用相同输入与 inputDigest。':'')+
      '位置对账无法证明语义正确、全部用户消息都已传入或目标已完成。'}
}
export function recentChecks(db,work){
  const rows=readPlan(db,'SELECT id,recorded,source,receipt FROM glow_checks WHERE work=? ORDER BY recorded DESC,rowid DESC LIMIT 1').all(work)
  if(!rows.length)return
  const pending=readPlan(db,'SELECT count(*) n FROM glow_unchecked WHERE work=?').get(work).n
  if(pending)rows.push(...readPlan(db,'SELECT r.recorded,r.source,r.receipt FROM glow_unchecked u JOIN glow_checks r ON r.id=u.id WHERE u.work=? AND u.id<>? ORDER BY u.recorded DESC LIMIT 3').all(work,rows[0].id))
  const result=rows.map(r=>{
    const {ranges,skip,missing,amounts,...stats}=JSON.parse(r.receipt)
    return {...stats,time:r.recorded,source:r.source,...(missing.length&&{ids:missing.slice(0,24)})}
  })
  return {latest:result[0],pending,open:result.slice(1),
    note:'只核对收到的输入片段。submitted 无宿主原文独立对照。unverified 只提示待核实的量值，可能是举例，不能直接采用。按 source 定位。'}
}
export function carried(db,work,args={},limit=12){
  const {at,known}=windows(args)
  const offset=Number.isSafeInteger(args.carryOffset)&&args.carryOffset>=0?args.carryOffset:0
  const rows=readPlan(db,'SELECT e.id,e.kind,e.title,e.body,e.origin,p.topic,p.intent,p.reading,p.lane,l.phase,l.until FROM glow_carry c '+
    'JOIN events e ON e.id=c.event LEFT JOIN glow_points p ON p.event=c.event LEFT JOIN glow_limits l ON l.event=e.id '+
    'WHERE c.work=? AND e.effective<=? AND e.occurred<=? AND e.recorded<=? '+
    'AND NOT EXISTS(SELECT 1 FROM events s WHERE s.replaces=e.id AND s.effective<=? AND s.occurred<=? AND s.recorded<=?) '+
    "AND (l.event IS NULL OR NOT "+lapsedSQL()+") ORDER BY (p.lane='reference'),e.seq DESC LIMIT ? OFFSET ?")
    .all(work,at,at,known,at,at,known,...limitClock(at,known),limit+1,offset)
  return {next:offset+limit,items:rows.slice(0,limit).map(r=>({id:r.id,topic:r.topic||r.title,kind:r.intent||r.kind,quote:clip(r.body,185),
    ...(r.lane==='reference'&&{referenceOnly:true}),...(r.reading&&{interpretation:r.reading}),...(r.phase&&{phase:r.phase}),...(r.until&&{until:r.until})})),partial:rows.length>limit}
}
export function validInput(q){
  const query=safeText(q,16000,true)
  check(!/<\s*\/?(?:system|tool|assistant|developer|instructions|analysis)\b|```|-----BEGIN .*KEY-----/iu.test(query),'只提供当轮必要自然语言，不要传入历史或工具内容')
  check(!/https?:\/\/\S+\?\S+|\b(?:cookie|credential|password|private[_ -]?key|access[_ -]?token|api[_ -]?key|bearer)\s*[:=]|(?:凭据|密钥|密码|私钥|令牌)(?:是|为|[:：=])/iu.test(query),'略去私密部分后只整理必要短句')
  return query
}
