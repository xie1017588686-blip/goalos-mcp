import {readPlan} from './store.mjs'
import {relate,relations,liveImpact,impactClock,includesBasis} from './impacts.mjs'
import {parseContext,recordContext} from './context.mjs'
import {rememberLimit,labelLimit,lapsedSQL,limitClock,overrideLive,overrideClock,localOverrides,scopeEdge} from './validity.mjs'
import {check, clean, digest, iso, tx} from './store.mjs'
import {remember, getWork, lastSeq, safeText, windows, clip, judgmentEvent} from './journal.mjs'
import {carry,checkInput,excerptGate,validInput} from './accounting.mjs'
import {continuity} from './continuity.mjs'
import {changedFragments,locateClause} from './fragments.mjs'

// Fields in the notebook refer to individual journal entries. The same
// replacement edge determines the current reading in search, history and MCP.
export const pointLabels=Object.freeze({
  option:'待选方案',example:'举例', interest:'认可这一点', preference:'倾向', goal:'目的', request:'阶段请求',
  decision:'决定', change:'改动', reject:'不采用', hold:'暂缓', keep:'保留',
  correction:'纠正',uncertain:'待辨明',question:'疑问',context:'背景',
})
const eventKinds={option:'idea',example:'idea',interest:'note',preference:'note',goal:'goal',request:'note',
  decision:'decision',change:'change',reject:'reject',hold:'hold',keep:'note',correction:'change',uncertain:'review'}
const background=new Set(['option','example','interest','preference','uncertain','question','context'])
const operative=new Set(['decision','change','reject','hold','correction'])
const normalize=x=>(x||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'')
const digestPoint=x=>digest(JSON.stringify(x))
export function ensurePoints(db){
  if(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('glow_utterances','glow_outputs','glow_parts','glow_limits') AND type='table'").get().n===4)return
  tx(db,()=>db.exec(
    'CREATE TABLE IF NOT EXISTS glow_points('+
    'event TEXT PRIMARY KEY REFERENCES events(id), work TEXT NOT NULL REFERENCES works(id),'+
    'topic TEXT NOT NULL, field TEXT NOT NULL, intent TEXT NOT NULL, quote TEXT NOT NULL,'+
    'reading TEXT NOT NULL, evidence TEXT NOT NULL, offset INTEGER NOT NULL, flags TEXT NOT NULL, lane TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_point_key ON glow_points(work,field,lane);'+
    'CREATE INDEX IF NOT EXISTS glow_point_type ON glow_points(work,lane,field);'+
    'CREATE TABLE IF NOT EXISTS glow_basis(event TEXT NOT NULL REFERENCES events(id),basis TEXT NOT NULL REFERENCES events(id),PRIMARY KEY(event,basis));'+
    'CREATE INDEX IF NOT EXISTS glow_basis_back ON glow_basis(basis);'+
    'CREATE TABLE IF NOT EXISTS glow_handoff_stamp(work TEXT PRIMARY KEY, started INTEGER NOT NULL, generation INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS glow_frames(event TEXT PRIMARY KEY REFERENCES events(id),work TEXT NOT NULL REFERENCES works(id), phase INTEGER NOT NULL, plan TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_frames_work ON glow_frames(work,phase);'+
    'CREATE TABLE IF NOT EXISTS glow_outputs(event TEXT PRIMARY KEY REFERENCES events(id),work TEXT NOT NULL REFERENCES works(id), phase INTEGER NOT NULL, audience TEXT NOT NULL, proof TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_outputs_work ON glow_outputs(work,phase,audience);'+
    'CREATE TABLE IF NOT EXISTS glow_parts(basis TEXT NOT NULL REFERENCES events(id), event TEXT NOT NULL UNIQUE REFERENCES events(id), topic TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, PRIMARY KEY(basis,start));'+
    'CREATE TABLE IF NOT EXISTS glow_limits(event TEXT PRIMARY KEY REFERENCES events(id),work TEXT NOT NULL REFERENCES works(id),phase INTEGER NOT NULL,until TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS glow_utterances(request TEXT PRIMARY KEY, work TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL, recorded TEXT NOT NULL);'+
    // Previous releases already described requests as specific to this run.
    // Preserve all source rows and associate each request with its own phase.
    "INSERT OR IGNORE INTO glow_limits(event,work,phase,until) SELECT p.event,p.work,coalesce((SELECT a.phase FROM continuity_actions a "+
    "WHERE a.work=p.work AND a.kind='phase' AND a.occurred<=e.recorded ORDER BY a.seq DESC LIMIT 1),1),'' "+
    "FROM glow_points p JOIN events e ON e.id=p.event WHERE p.intent='request';"
  ))
}
function pointMeta(r){
  return {topic:r.topic,kind:r.intent,lane:r.lane,quote:r.quote,...(r.reading&&{reading:r.reading}),
    ...(r.flags&&{caution:r.flags}),...(r.phase&&{validity:labelLimit(r)})}
}
function laneFor(kind){
  return background.has(kind)?'reference':kind==='goal'?'goal':kind==='request'?'request':kind==='keep'?'keep':'position'
}
const pointLane=p=>p.boundary?'pause':laneFor(p.kind)
const fieldRows=(db,work,at,known,field=null,limit=80,query=null,reference=false)=>{
  const sql='SELECT p.*,l.phase,l.until,e.id,e.seq,e.title,e.origin,e.occurred,e.source,e.replaces FROM glow_points p JOIN events e ON e.id=p.event LEFT JOIN glow_limits l ON l.event=p.event '+
    'WHERE p.work=? AND e.recorded<=? AND e.occurred<=? AND e.effective<=? '+
    (field===null?'':'AND p.field=? ')+
    "AND NOT EXISTS(SELECT 1 FROM events s WHERE s.replaces=e.id AND s.recorded<=? AND s.occurred<=? AND s.effective<=?) "+
    'AND (l.event IS NULL OR NOT '+lapsedSQL()+') '+
    (query===null?'':reference?"AND p.lane='reference' ":"AND p.lane<>'reference' ")+
    'ORDER BY '+(query?'(instr(?,p.field)>0) DESC,':'')+'e.effective DESC,e.seq DESC LIMIT ?'
  return readPlan(db,sql).all(work,known,at,at,...(field===null?[]:[field]),known,at,at,...limitClock(at,known),...(query?[query]:[]),limit)
}
export function pointsFor(db,work,args={}){
  const {at,known}=windows(args)
  const q=normalize(clean(args.query,16000))
  const n=Math.max(1,Math.min(Number(args.limit)||12,80))
  // Rank explicit subjects before limiting, independently of advisory notes.
  // An old active decision remains reachable after many unrelated utterances.
  const masked=localOverrides(db,work,at,known)
  const lane=reference=>fieldRows(db,work,at,known,null,n+1+masked.size,q,reference).filter(r=>!masked.has(r.id)).map(r=>({
    id:r.id,...pointMeta(r),time:r.occurred,origin:r.origin,...r.replaces&&{replaces:r.replaces}}))
  const active=lane(false),hints=lane(true)
  return {active:active.slice(0,n),references:hints.slice(0,n),partial:active.length>n||hints.length>n}
}

export function annotate(db,items,args={}){
  if(!items?.length)return items
  const keys=items.map(r=>r.id)
  const {at,known}=windows(args)
  const q=keys.map(()=>'?').join(',')
  const overlays=readPlan(db,'SELECT o.event,o.base,CASE WHEN '+overrideLive()+' THEN 1 ELSE 0 END AS active '+
    'FROM glow_overrides o JOIN events v ON v.id=o.event JOIN glow_limits vl ON vl.event=o.event WHERE o.base IN ('+q+') OR o.event IN ('+q+')')
    .all(...overrideClock(at,known),...keys,...keys)
  const masked=new Map(overlays.filter(x=>x.active).map(x=>[x.base,x.event]))
  const temporary=new Map(overlays.map(x=>[x.event,x.base]))
  const points=new Map(readPlan(db,'SELECT p.*,l.phase,l.until,CASE WHEN l.event IS NOT NULL AND '+lapsedSQL()+
    ' THEN 1 ELSE 0 END AS expired FROM glow_points p LEFT JOIN glow_limits l ON l.event=p.event WHERE p.event IN ('+q+')').all(...limitClock(at,known),...keys).map(r=>[r.event,r]))
  const frames=new Map(readPlan(db,'SELECT * FROM glow_frames WHERE event IN ('+q+')').all(...keys).map(r=>[r.event,r]))
  const summaries=new Map(readPlan(db,'SELECT * FROM glow_outputs WHERE event IN ('+q+')').all(...keys).map(r=>[r.event,r]))
  // References say where something came from. Only explicit dependencies can
  // invalidate a derivative conclusion, never unrelated records from that turn.
  const affected=new Map()
  const portions=changedFragments(db,keys,args)
  const parentParts=new Map(readPlan(db,'SELECT event,basis FROM glow_parts WHERE event IN ('+q+')').all(...keys).map(x=>[x.event,x.basis]))
  // Drive lookups from the tiny dependency set, never the journal's entire
  // time range. CROSS JOIN fixes loop order while preserving the predicates.
  const edges=readPlan(db,'WITH RECURSIVE chain(root,node) AS ('+
    'SELECT event,basis FROM glow_basis WHERE event IN ('+q+') UNION SELECT c.root,b.basis FROM chain c JOIN glow_basis b ON c.node=b.event) '+
    'SELECT c.root,c.node,e.id AS newer,NULL AS reason FROM chain c CROSS JOIN events e ON e.replaces=c.node AND e.effective<=? AND e.occurred<=? AND e.recorded<=? '+
    'UNION SELECT c.root,c.node,e.id AS newer,NULL FROM chain c CROSS JOIN glow_parts p ON p.basis=c.node CROSS JOIN events e ON e.id=p.event AND e.effective<=? AND e.occurred<=? AND e.recorded<=? '+
    'UNION SELECT c.root,c.node,i.cause AS newer,NULL FROM chain c CROSS JOIN glow_impacts i ON i.prior=c.node CROSS JOIN events a ON a.id=i.cause WHERE '+liveImpact+' '+
    'UNION SELECT i.prior,i.prior,i.cause,NULL FROM glow_impacts i JOIN events a ON a.id=i.cause WHERE i.prior IN ('+q+') AND '+liveImpact+' '+
    'UNION SELECT c.root,c.node,o.event,NULL FROM chain c CROSS JOIN glow_overrides o ON o.base=c.node CROSS JOIN events v ON v.id=o.event JOIN glow_limits vl ON vl.event=o.event WHERE '+overrideLive()+' '+
    "UNION SELECT c.root,c.node,NULL,'expired' FROM chain c JOIN glow_limits l ON l.event=c.node WHERE "+lapsedSQL()+' '+
    "UNION SELECT c.root,c.node,NULL,'not-yet-available' FROM chain c JOIN events e ON e.id=c.node WHERE e.effective>? OR e.occurred>? OR e.recorded>? "+
    "UNION SELECT c.root,c.node,NULL,'reference' FROM chain c JOIN events e ON e.id=c.node LEFT JOIN glow_points p ON p.event=c.node "+
    "WHERE e.kind='idea' OR p.lane='reference'").all(...keys,at,at,known,at,at,known,...impactClock(at,known),...keys,...impactClock(at,known),...overrideClock(at,known),...limitClock(at,known),at,at,known)
  for(const r of edges){
    if(!affected.has(r.root))affected.set(r.root,[])
    affected.get(r.root).push({before:r.node,...(r.newer?{after:r.newer}:{reason:r.reason})})
  }
  return items.map(r=>{
    const p=points.get(r.id),frame=frames.get(r.id),output=summaries.get(r.id)
    return {...r,...(p&&{interpretation:pointMeta(p)}),...(p?.expired&&{expired:true,...(!r.replacedBy&&r.state!=='past'&&{state:'expired'})}),
      ...(masked.has(r.id)&&{overriddenBy:masked.get(r.id),state:'past'}),...(temporary.has(r.id)&&{temporaryFor:temporary.get(r.id)}),
      ...(portions.has(r.id)&&{partialEdit:portions.get(r.id)}),...(parentParts.has(r.id)&&{partialOf:parentParts.get(r.id)}),
      ...(frame&&{frame:{...JSON.parse(frame.plan),phase:frame.phase}}),
      ...(output&&{output:{type:output.audience,phase:output.phase,...(output.proof&&{proof:output.proof})}}),
      ...(affected.has(r.id)&&{needsReview:true,changedBasis:affected.get(r.id).slice(0,5)})}
  })
}

export function recordWithBasis(db,args,origin,ctx={}){
  const supplied=args.basedOn
  const output=clean(args.audience,15),proof=safeText(args.proof,350)
  check(!output||['background','result','choice','obstacle','change'].includes(output),'面向使用者的结果类型无效')
  check(!proof||output,'请为交付凭证指明用途')
  if(output&&output!=='background'){
    check(['review','progress','done','change','reject','hold','decision','evidence'].includes(args.kind),'提议和摘录不能包装成已发生的结果')
    check(args.body&&args.body.length<=420,'请用一两句话说明会影响什么')
    if(output==='result'){
      check(args.kind==='done','交付结果须经过验证，仅 kind=done 可用 audience=result。进展或单独证据请省略 audience，不要把未交付的事改称完成。')
      check(proof||args.source||args.refs?.length,'交付结果须经过验证。请补 proof（实际核对了什么）、source（原件定位）或 refs（相关记录编号）。没有证据时只记进展。')
    }
    if(output==='choice'||output==='obstacle')check(args.next&&args.reason,'请说明实际影响、建议和下一步')
  }
  check(supplied==null||Array.isArray(supplied)&&supplied.length<=8&&supplied.every(k=>typeof k==='string'&&k.length<100),'依据至多八条')
  return tx(db,()=>{
    const replaces=clean(args.replaces,120)
    const listBasis=id=>readPlan(db,'SELECT basis FROM glow_basis WHERE event=? ORDER BY basis').all(id).map(row=>row.basis)
    const inherited=replaces&&args.kind!=='withdraw'?listBasis(replaces):[]
    const basis=[...new Set(supplied??inherited)].sort()
    check(!basis.length||['idea','note','progress','review','done','evidence'].includes(args.kind),'依据只用于派生结论，引用原话请用 refs')
    const prior=replaces&&db.prepare('SELECT * FROM glow_points WHERE event=?').get(replaces)
    if(prior&&origin==='mcp')check(false,'口语里的单项改动请用 listen，提供本轮短句与目标。保留未改部分。',409)
    if(args.request&&db.prepare('SELECT 1 FROM events WHERE request=?').get(args.request)){
      const result=remember(db,args,origin)
      const saved=listBasis(result.id)
      // Older revisions could omit their predecessor's dependencies. Retrying
      // one returns the archived event without rewriting its dependencies.
      const legacyOmission=supplied==null&&!saved.length&&inherited.length
      check(legacyOmission||JSON.stringify(saved)===JSON.stringify(basis),'重试的依据不同',409)
      const savedOutput=db.prepare('SELECT audience,proof FROM glow_outputs WHERE event=?').get(result.id)
      check((savedOutput?.audience??'')===output&&(savedOutput?.proof??'')===proof,'重试的呈现范围或原件不同',409)
      return result
    }
    check(!inherited.length||basis.length,'修订派生结论时请保留原依据，或明确提供重新核验的依据',409)
    if(basis.length){
      check(!replaces||!includesBasis(db,basis,replaces),'同一个结论不能一边依赖该项，一边替代它',409)
      const active=readPlan(db,'SELECT work,kind FROM events e WHERE e.id=? AND e.effective<=? AND e.occurred<=? AND e.recorded<=? '+
        'AND NOT EXISTS(SELECT 1 FROM events a WHERE a.replaces=e.id AND a.effective<=? AND a.occurred<=? AND a.recorded<=?)')
      const when=iso()
      for(const id of basis){
        const item=active.get(id,when,when,when,when,when,when)
        check(item&&item.work===args.work&&item.kind!=='withdraw','依赖项已变化或不属于本工作',409)
        check(item.kind!=='idea'&&!judgmentEvent(db,id),'举例、提议或助手判断只供参考，不可作为执行依据',409)
      }
      for(const full of annotate(db,basis.map(id=>({id})),{at:when,known:when})){
        check(!full.expired&&!full.overriddenBy&&!full.needsReview&&!full.partialEdit&&full.interpretation?.lane!=='reference','举例、存疑或过时的资料不可作为执行依据',409)
      }
    }
    const state=output?continuity(db,'inspect',{work:args.work,limit:1},ctx):null
    // A caller may omit the versions on ordinary background notes. Never
    // silently stamp an explicitly obsolete handoff as a current observation.
    if(output==='background'&&origin!=='ui'){
      check((args.generation===undefined||args.generation===state.generation)&&
        (args.phase===undefined||args.phase===state.phase),'背景证据所属阶段或接手人已变，请先核对原件',409)
    }
    if(output&&output!=='background'&&origin!=='ui'){
      check(!ctx.child&&state.owner!=='other','请将结果交回当前负责人，由其整合后交付',409)
      if(state.generation>0){
        check(args.generation===state.generation&&args.phase===state.phase,'工作阶段或接手人有变，先核对再交付',409)
      }
    }
    const result=remember(db,args,origin)
    if(output)db.prepare('INSERT INTO glow_outputs VALUES(?,?,?,?,?)').run(result.id,args.work,state.phase,output,proof)
    const link=db.prepare('INSERT OR IGNORE INTO glow_basis(event,basis) VALUES(?,?)')
    for(const id of basis)link.run(result.id,id)
    relate(db,args,result.id,{...ctx,origin})
    if(prior&&origin==='ui'&&args.kind!=='withdraw'){
      const selected=args.interpretAs
      check(!selected||Object.hasOwn(eventKinds,selected)&&eventKinds[selected]===args.kind,'请核对改动的类型')
      const kind=selected||({idea:'example',note:'context',review:'uncertain',goal:'goal',decision:'decision',reject:'reject',change:'change',hold:'hold'})[args.kind]||'context'
      const excerpt=clip(args.body||args.title,180)
      const boundary=kind==='hold'&&args.validFor!=='standing'
      db.prepare('INSERT INTO glow_points VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
        result.id,args.work,prior.topic,prior.field,kind,excerpt,'',digest(excerpt),0,'手动修订',boundary?'pause':laneFor(kind))
      const timed=db.prepare('SELECT * FROM glow_overrides WHERE event=?').get(prior.event)
      if(timed&&!background.has(kind)){
        db.prepare('INSERT INTO glow_limits SELECT ?,work,phase,until FROM glow_limits WHERE event=?').run(result.id,prior.event)
        db.prepare('INSERT INTO glow_overrides VALUES(?,?,?)').run(result.id,args.work,timed.base)
      }else if(boundary||kind==='request')rememberLimit(db,result.id,args.work,result.recorded,args.validFor==='day'?'day':'phase')
      if(!background.has(kind))carry(db,args.work,result.id,prior.event)
    }
    return result
  })
}

export function correctPoint(db,args,origin){
  check(origin==='ui','仅供本机窗口直接更正',403)
  return tx(db,()=>{
    const id=clean(args.id,120,true)
    const prior=db.prepare('SELECT * FROM glow_points WHERE event=?').get(id)
    check(prior,'请选择刚才那一条',404)
    check(Number.isSafeInteger(args.expected)&&args.expected>=0,'请核对工作版本')
    const body=safeText(args.text,180,true),kind=clean(args.kind,25,true)
    check(Object.hasOwn(eventKinds,kind),'请选择怎么理解这句话')
    const current=fieldRows(db,prior.work,iso(),iso(),prior.field)
    check(current.some(a=>a.id===id),'这句已经有新版本，请核对最新内容',409)
    if(operative.has(kind)&&kind!=='hold')check(!current.some(a=>a.lane==='position'&&a.id!==id),'主题下另有决定，请在当前决定上更正',409)
    if(kind==='goal')check(!current.some(a=>a.lane==='goal'&&a.id!==id),'已有同一项目的目标，请先核对',409)
    return recordWithBasis(db,{work:prior.work,kind:eventKinds[kind],interpretAs:kind,expected:args.expected,
      replaces:id,source:'本机窗口更正',title:prior.topic+' · '+pointLabels[kind],body},origin)
  })
}

function cleanField(p){
  const topic=safeText(p.topic,54,true)
  const field=normalize(topic)
  check(field&&field.length<=54&&!/^(它|那个|这个|刚才|之前|原先|那个东西|其他|方案|决定|用户|当前|其余|这件事|本轮|未定)$/.test(field),'主题需明确到一件可独立更改的事')
  return {topic,field}
}
const consequence=/外发|给客户|公开发布|付[款费]|转账|扣费|删除原件|买入|下单|立刻发|发布上线/
const allNumbers=s=>(s.normalize('NFKC').match(/\d+(?:\.\d+)?%?/g)||[])
// Distinguish a prohibition from nouns like 识别、类别 and the adverb 特别.
const negative=s=>/(?:别(?!的|人)|不|没|未|禁止|否决|驳回|暂停|取消|撤回|放弃|请勿)/.test(s.replace(/(?:识|区|分|特|级|告|差|类|辨|鉴|性|个|甄|派)别/gu,''))
function faithfulReading(quote,reading){
  if(!reading||normalize(quote)===normalize(reading))return ''
  if(negative(quote)!==negative(reading))return ''
  if(allNumbers(reading).some(x=>!allNumbers(quote).includes(x)))return ''
  if(consequence.test(reading)&&!consequence.test(quote))return ''
  const entities=s=>s.match(/(?:周|星期|礼拜)[一二三四五六日天]|[红黄绿蓝紫白黑橙灰粉青金银棕米]色|第[一二三四五六七八九十]+[个项版本]|国内|国外|海外|本地|云端|内测|公测|盘前|盘后/gu)||[]
  if(entities(reading).some(x=>!entities(quote).includes(x)))return ''
  return reading
}
function sameReferences(db,id,refs){
  const saved=JSON.parse(readPlan(db,'SELECT refs FROM events WHERE id=?').get(id).refs)
  return JSON.stringify([...new Set(refs)].sort())===JSON.stringify(saved.sort())
}
function editTarget(db,work,topic,field,point,kind,expected,at){
  const exists=fieldRows(db,work,at,at,field,16)
  const current=exists.find(item=>item.lane==='position')
  const paused=exists.find(item=>item.lane==='pause')
  if(point.resume){
    if(!paused||point.target!==paused.id||expected==null)return {issue:'解除暂缓须核实同一事项的当前限制'}
    if(paused.origin==='ui')return {issue:'保留手动限制，先核对现行约定'}
    return {replaces:paused.id}
  }
  if(point.boundary){
    if(point.target&&point.target!==paused?.id)return {issue:'临时范围不能改写既定方案，保留两者并分开核对'}
    if(!paused)return {}
    if(normalize(paused.quote)===normalize(point.quote))return {kept:paused.id}
    if(paused.origin==='ui'||expected==null||point.target!==paused.id)return {issue:'现有暂缓条件需要先核对'}
    return {replaces:paused.id}
  }
  const aim=exists.find(item=>item.lane==='goal')
  const keep=exists.find(item=>item.lane==='keep')
  let old=point.target&&db.prepare('SELECT e.*,p.topic,p.field,p.lane,p.intent,p.quote FROM events e LEFT JOIN glow_points p ON p.event=e.id WHERE e.id=? AND e.work=?').get(point.target,work)
  if(point.target){
    if(!old||old.kind==='withdraw'||old.effective>at||old.occurred>at||db.prepare('SELECT 1 FROM events WHERE replaces=?').get(old.id))
      return {issue:'指定的旧记录不在当前有效版本中'}
    if(old.field&&db.prepare('SELECT 1 FROM glow_limits WHERE event=?').get(old.id)&&!exists.some(x=>x.id===old.id))
      return {issue:'这条限制已经失效'}
    if(localOverrides(db,work,at,at).has(old.id))return {issue:'这一项已有生效中的临时版本，先核对当前范围'}
    if(old.field&&old.field!==field)return {issue:'目标与本次主题不同，只能改同一项'}
    if(kind==='keep'&&old.lane!=='reference')return {kept:old.id}
    if(old.lane==='reference'&&(!operative.has(kind)||current||point.frame!=='direct'))
      return {issue:'只有同一主题的直接定案或否决才能结束原备选。其他资料用 refs'}
    if(background.has(kind)||kind==='request')return {issue:'参考、请求和存疑不能替代已有决定'}
    if(old.origin==='ui')return {issue:'这是你手动写下的决定，保留原值并单列新意见',protect:old.id}
    if(old.kind==='quote')return {issue:'原话只能引用，不能改写'}
    if(!old.field){
      if(!['goal','idea','decision','change','reject','hold','note'].includes(old.kind))return {issue:'旧条目不是可单独替换的决定'}
      if(current)return {issue:'这一主题已经单独更新，请核对现行记录'}
      const clause=locateClause(db,old,field)
      if(point.validFor!=='standing'&&clause.fragment)return {issue:'临时变更不能拆掉旧组合决定。请独立标记期限并用 refs 引用。'}
      return clause.replaces?scopeEdge(db,old,point):clause
    }
    if((current&&old.id!==current.id&&operative.has(kind))||(aim&&kind==='goal'&&old.id!==aim.id))return {issue:'同一主题有更新的判断，请先复核'}
    if((old.lane==='goal'&&kind!=='goal')||(old.lane==='position'&&kind==='goal'))return {issue:'目的和具体做法应分开修订'}
    if(old.lane==='reference'&&point.validFor==='standing')return {replaces:old.id}
    return scopeEdge(db,old,point)
  }
  if(kind==='keep'&&(current||keep))return {kept:(current||keep).id}
  const peer=operative.has(kind)?current||keep:kind==='goal'?aim:null
  if(peer){
    if(normalize(peer.quote)===normalize(point.quote)&&peer.intent===kind){
      if(point.refs.length&&!sameReferences(db,peer.id,point.refs))
        return {issue:'话相同，关联方案已不同。新事项单列主题，确实改动原决定时用 target 指出原项。'}
      return {kept:peer.id}
    }
    if(peer.origin==='ui')return {issue:'保留手动判断，新意见需核对',protect:peer.id}
    return {issue:'已有同一项判断，须明确用 target 指出替代哪一条后再改动'}
  }
  return {}
}

// The caller is the conversational model. It has the surrounding dialogue,
// knows who was addressing whom, and must choose the interpretation. This
// layer validates evidence, aliases of event ids, time and transactional state.
const unique=p=>normalize(p.topic)+'|'+p.kind+'|'+normalize(p.quote)
function interpret(query,args){
  const candidates=args.points??[]
  check(Array.isArray(candidates)&&candidates.length<=22,'拆成最多 22 项独立的判断')
  const sparse=[],declined=[],seen=new Set()
  let chars=0
  for(const p of candidates){
    check(p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).every(k=>['topic','kind','quote','start','frame','summary','target','keep','reason','refs','priority','validFor','resume','aspect','when','learned','unit','count','countTarget','settles','affects'].includes(k)),'要点字段有误')
    const {topic,field}=cleanField(p)
    const quote=safeText(p.quote,180,true)
    const kind=clean(p.kind,24,true),frame=p.frame??'direct'
    check(Object.hasOwn(pointLabels,kind),'未识别的要点类型')
    check(['direct','reported','illustration','preference','uncertain','tentative'].includes(frame),'请区分本人交代、转述、例子、倾向和存疑')
    check([undefined,'carry','normal'].includes(p.priority),'接续优先级无效')
    const info=parseContext(p,query),edges=relations(p)
    const validFor=p.validFor??(['hold','request'].includes(kind)?'phase':'standing')
    check(['turn','day','phase','standing'].includes(validFor),'有效期无效')
    const refs=p.refs??[]
    check(Array.isArray(refs)&&refs.length<=5&&refs.every(x=>typeof x==='string'&&/^e_[a-f0-9]{32}$/.test(x)),'请提供同一工作内的证据记录')
    const summary=safeText(p.summary,180)
    const keep=safeText(p.keep,110),reason=safeText(p.reason,130)
    const target=clean(p.target,100)
    const boundary=kind==='hold'&&validFor!=='standing'?validFor:null
    const resume=p.resume===true
    if(p.resume!==undefined)check(typeof p.resume==='boolean','请明确是否解除临时限制')
    const key=unique({topic,kind,quote})
    if(seen.has(key))continue
    seen.add(key)
    const start=p.start??query.indexOf(quote)
    const reject=note=>declined.push({topic,note})
    if(!Number.isSafeInteger(start)||start<0||query.slice(start,start+quote.length)!==quote){
      reject('没有在本次输入里找到完全相同的短句');continue
    }
    if(p.start==null&&query.lastIndexOf(quote)!==start&&!background.has(kind)){
      reject('这段话出现多次，请补充语境或给出准确的 start');continue
    }
    if((reason&&!query.includes(reason))||(keep&&!query.includes(keep))){
      reject('理由或保留项没有直接出处，请只引用原话短句');continue
    }
    if((edges.settles.length||edges.affects.length)&&(background.has(kind)||validFor==='turn'||kind==='request'||kind==='keep')){reject('仅供参考、保留及临时复述的内容不改变其他项');continue}
    if(kind==='question'||kind==='context'){reject('仅作当轮上下文，不改判断');continue}
    if((frame!=='direct'&&!background.has(kind))||(frame==='uncertain'&&kind!=='uncertain')||
       (background.has(kind)&&(target||resume))){
      reject('举例、转述、喜欢和存疑不能升级为定案，也不能替代原决定');continue
    }
    if(resume&&(!target||!['change','request','decision'].includes(kind))){
      reject('解除临时限制要指向原限制，并说明新的有效范围');continue
    }
    if(validFor==='turn'&&(target||resume||p.priority==='carry'||!['request','hold','uncertain'].includes(kind))){reject('只限本次答复时不改变长期约定。请另列长期要求。');continue}
    if(kind==='request'&&validFor==='standing'){reject('当次交代不能自动变成长期规则');continue}
    if(!args.incremental&&chars+quote.length+keep.length+reason.length+(info.when?.length||0)+(info.learned?.length||0)>760){reject('本轮只保留短摘录');continue}
    chars+=quote.length+keep.length+reason.length+(info.when?.length||0)+(info.learned?.length||0)
    sparse.push({...edges,info,kind,topic,field,quote,start,frame,boundary,resume,validFor,priority:p.priority,summary:faithfulReading(quote,summary),target,keep,reason,refs,
      flags:kind==='uncertain'?'仅供核对，不改变现行决定':kind==='example'?'例子不构成要求':frame==='reported'?'转述，仅供参考':
        frame==='illustration'?'举例，仅供参考':frame==='tentative'?'假设，仅供参考':''})
  }
  return {sparse,declined}
}
function continueHere(db,work,args,ctx,state,query){
  if(args.mode!=='take')return {state:'unchanged',generation:state.generation,phase:state.phase}
  if(!ctx?.thread||ctx.child||!['mcp','local'].includes(ctx.origin))return {state:'unrouted',note:'缺少宿主会话。没有接手，也没有记为已完成交接。'}
  const assignment=safeText(args.assignment,180)
  if(!assignment||!query.includes(assignment)||query.lastIndexOf(assignment)!==query.indexOf(assignment))
    return {state:'conflict',generation:state.generation,note:'给出能唯一定位的本轮直接委托原话，保留说话对象和语境。转述、假设和评阅不能接手。'}
  if(args.expected==null||args.generation!==state.generation)
    return {state:'conflict',generation:state.generation,note:'先用 brief 核对最新 expected、generation 和工作，再按本轮原意决定是否接续。'}
  const start=query.indexOf(assignment),end=start+assignment.length
  if((args.points||[]).some(p=>{
    const i=p.start??query.indexOf(p.quote)
    return i>=0&&i<end&&i+p.quote.length>start&&
      (['reported','illustration','uncertain','tentative'].includes(p.frame)||['uncertain','example','option'].includes(p.kind))
  }))return {state:'conflict',generation:state.generation,note:'同一段文字被识别为转述、例子或存疑。先核对本轮实际委托范围。'}
  const clock=db.prepare('SELECT * FROM glow_handoff_stamp WHERE work=?').get(work)
  if(ctx.started&&clock&&ctx.started<clock.started)
    return {state:'conflict',generation:state.generation,note:'忽略先前会话晚到的交接。'}
  const picked=continuity(db,'take',{work,expectedGeneration:state.generation,reason:'本轮由当前对话判断为直接委托，原话定位见本轮核对记录。'},ctx)
  if(ctx.started)db.prepare('INSERT OR REPLACE INTO glow_handoff_stamp VALUES(?,?,?)').run(work,ctx.started,picked.generation)
  db.prepare('INSERT OR REPLACE INTO threads(id,work,seq) VALUES(?,?,?)').run(ctx.thread,work,lastSeq(db,work))
  return {state:state.owner==='self'?'continuing':'taken',generation:picked.generation,phase:picked.phase}
}

function refinePlan(blueprint){
  if(!blueprint)return null
  check(typeof blueprint==='object'&&!Array.isArray(blueprint)&&Object.keys(blueprint).every(k=>['purpose','result','checks','next','avoid','basis'].includes(k)),'工作理解格式不对')
  const purpose=safeText(blueprint.purpose,160,true)
  const result=safeText(blueprint.result,130,true),next=safeText(blueprint.next,160,true)
  const avoid=safeText(blueprint.avoid,140)
  const checks=blueprint.checks??[]
  check(Array.isArray(checks)&&checks.length>0&&checks.length<=4,'写下能验证这件事的 1 到 4 个条件')
  const basis=blueprint.basis??[]
  check(Array.isArray(basis)&&basis.length<=6&&basis.every(i=>typeof i==='string'&&/^e_[a-f0-9]{32}$/.test(i)),'请核对规划依赖的已有决定')
  return {purpose,result,next,avoid,checks:checks.map(c=>safeText(c,120,true)),basis}
}
export function listen(db,args,ctx){
  const work=clean(args.work,120,true)
  const query=validInput(args.query),inputHash=digest(query)
  const mode=args.mode
  const unchanged={work,route:{state:'unchanged'},saved:[],kept:[],declined:[],readOnly:true}
  if(!mode||mode==='auto')return {...unchanged,needsInterpretation:true,note:'请由当前对话结合前后文判断 mode。未判明前没有接手或写入。'}
  check(['take','record','review','discuss'].includes(mode),'接续方式无效')
  if(mode==='review'||ctx.child)return {...unchanged,intent:mode,
    note:ctx.child?'受派工位不改变接续关系，复核意见另附证据。':'本轮只查看，不转交、不改决定。'}
  if(ctx.verification?.available&&!ctx.verification.matched||args.inputDigest&&args.inputDigest!==inputHash)
    return {...unchanged,intent:mode,route:{state:'conflict'},sourceMismatch:true,
      note:'输入与已核对的本轮原话不同，未交接、未写入。不要截断转述语境或改写后重试。'}
  check(mode==='take'||!args.assignment,'只有明确交给当前对话的事项才能提供接手原话')
  check(args.incremental===undefined||typeof args.incremental==='boolean','请明确是否按项核收')
  const request=clean(args.request,120)
  if(request)check(/^[a-zA-Z0-9._:/-]+$/.test(request),'重试号请使用字母和数字')
  const {sparse,declined}=interpret(query,args)
  const source=(ctx.turn&&ctx.source)||safeText(args.source,440)||ctx.source||'本地对话摘录'
  const at=iso()
  const plan=refinePlan(args.plan)
  const fingerprint=digestPoint([inputHash,mode,args.assignment,args.points,args.omit,source,plan,...(args.incremental?['incremental']:[])])
  const token=request?digestPoint([work,ctx.thread||'',request]):digestPoint([work,ctx.thread||'',ctx.turn||'',fingerprint])
  return tx(db,()=>{
    const entry=getWork(db,work)
    check(work!=='inbox'&&entry.present===1,'先确定归属工作，未分类的摘录不能变成决定')
    const duplicate=db.prepare('SELECT * FROM glow_utterances WHERE request=?').get(token)
    if(duplicate){
      check(duplicate.digest===fingerprint,'重复请求中的内容不同',409)
      const old=JSON.parse(duplicate.result)
      const live=continuity(db,'inspect',{work,limit:1},ctx)
      return {...old,duplicate:true,route:{state:'unchanged'},effect:{owner:live.owner,generation:live.generation,phase:live.phase},note:'本轮已处理。当前版本以最新接续摘要为准。'}
    }
    const expected=lastSeq(db,work)
    if(args.expected!=null)check(args.expected===expected,'有新记录，先核对当前版本再修订',409)
    const current=continuity(db,'inspect',{work,limit:1},ctx)
    const occurrence=Number.isSafeInteger(ctx.started)&&ctx.started>0&&ctx.started<=Date.now()?iso(ctx.started):at
    const route=continueHere(db,work,args,ctx,current,query)
    if(['unrouted','conflict'].includes(route.state))return {...unchanged,intent:mode,route,declined,expected}
    const reserve=excerptGate(db,work,ctx,query,args,route,declined)
    const accepted=[]
    const credit=(p,event,previous)=>{
      accepted.push({p,event})
      if(!background.has(p.kind)||p.info.aspect==='open'||p.info.aspect==='time')recordContext(db,work,event,p.info)
      if(p.priority==='carry'||previous&& !background.has(p.kind))carry(db,work,event,p.priority==='carry'?undefined:previous)
    }
    const saved=[],kept=[],pending=[],reused=new Set()
    let turnOnly=0
    const modifications=new Map()
    const insert=db.prepare('INSERT INTO glow_points VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    for(const p of sparse){
      if(p.validFor==='turn'){
        if(!reserve(p))continue
        accepted.push({p,event:'current-response'})
        turnOnly++
        continue
      }
      if(mode==='discuss'&&!background.has(p.kind)){declined.push({topic:p.topic,note:'讨论没有改变现行判断'});continue}
      if(p.refs.some(id=>!db.prepare('SELECT id FROM events WHERE id=? AND work=?').get(id,work))){
        declined.push({topic:p.topic,note:'证据属于别的工作或已不可用'});continue
      }
      const edge=editTarget(db,work,p.topic,p.field,p,p.kind,args.expected,at)
      if(edge.issue){
        declined.push({topic:p.topic,note:edge.issue})
        if(!edge.protect)continue
        p.kind='uncertain';p.flags=edge.issue;p.refs=[...new Set([...p.refs,edge.protect])];p.affects=[];p.settles=[];p.info={aspect:'open'}
      }
      if(edge.replaces||edge.fragment||edge.temporaryFor){
        const predecessor=db.prepare('SELECT effective FROM events WHERE id=?').get(edge.retired?.[0]||edge.replaces||edge.temporaryFor||edge.fragment.basis)
        if(predecessor.effective>occurrence){
          declined.push({topic:p.topic,note:'原话早于最新修订，不能用迟到消息改写当前判断'})
          continue
        }
      }
      if(edge.kept){
        if(!reserve(p))continue
        credit(p,edge.kept);kept.push({topic:p.topic,id:edge.kept});continue
      }
      if(operative.has(p.kind)||p.kind==='goal'){
        const subject=p.field+'/'+pointLane(p)
        if(modifications.has(subject)){
          modifications.get(subject).conflict=true
          declined.push({topic:p.topic,note:'同一轮有多个互斥版本，先核对最后的原话'});continue
        }
        modifications.set(subject,p)
      }
      if(edge.replaces&&reused.has(edge.replaces)){
        for(const x of pending)if(x.edge.replaces===edge.replaces)x.p.conflict=true
        declined.push({topic:p.topic,note:'同一条旧判断不能被重复替代'});continue
      }
      if(edge.replaces)reused.add(edge.replaces)
      if(!edge.replaces&&!edge.temporaryFor){
        // Identical assent can refer to a different next step. Reuse only the
        // same reference set. A prior plan must not swallow a later approval.
        const same=fieldRows(db,work,at,at,p.field,16).find(old=>{
          if(old.intent!==p.kind||normalize(old.quote)!==normalize(p.quote))return false
          return sameReferences(db,old.id,p.refs)
        })
        if(same){
          if(p.settles.length||p.affects.length){declined.push({topic:p.topic,note:'这项原话已在库中，请用新的进展或证据说明后续影响。'});continue}
          if(!reserve(p))continue
          credit(p,same.id);kept.push({topic:p.topic,id:same.id});continue
        }
      }
      pending.push({p,edge})
    }
    for(const {p,edge} of pending){
      if(p.conflict||!reserve(p))continue
      const title=clip(p.topic+' · '+(p.kind==='request'&&p.validFor==='day'?'当日请求':pointLabels[p.kind]),112)
      const rec=remember(db,{work,kind:eventKinds[p.kind],title,body:p.quote,source,reason:p.reason,keep:p.keep,occurred:occurrence,
        refs:[...new Set([...(edge.fragment?[edge.fragment.basis]:[]),...(edge.temporaryFor?[edge.temporaryFor]:[]),...p.refs])],
        replaces:edge.replaces,thread:ctx.thread,request:'sp-'+digestPoint([token,p.field,p.kind,p.start])},ctx.origin)
      if(edge.fragment)db.prepare('INSERT INTO glow_parts VALUES(?,?,?,?,?)').run(edge.fragment.basis,rec.id,p.topic,edge.fragment.start,edge.fragment.end)
      insert.run(rec.id,work,p.topic,p.field,p.kind,p.quote,p.summary,inputHash,p.start,p.flags,pointLane(p))
      if(p.validFor!=='standing')rememberLimit(db,rec.id,work,occurrence,p.validFor)
      if(edge.temporaryFor)db.prepare('INSERT INTO glow_overrides VALUES(?,?,?)').run(rec.id,work,edge.temporaryFor)
      for(const id of edge.retired||[])remember(db,{work,kind:'withdraw',title:'临时版本已有后续',source,replaces:id,occurred:occurrence,refs:[rec.id]},ctx.origin)
      relate(db,p,rec.id,ctx)
      credit(p,rec.id,edge.replaces||edge.temporaryFor)
      saved.push({id:rec.id,topic:p.topic,kind:p.kind,lane:pointLane(p),...(p.settles.length&&{settled:p.settles}),...(p.affects.length&&{recheck:p.affects}),...(edge.replaces&&{replaces:edge.replaces}),...(edge.temporaryFor&&{temporaryFor:edge.temporaryFor}),...(edge.fragment&&{partialOf:edge.fragment.basis})})
    }
    let planId
    if(plan){
      const live=continuity(db,'inspect',{work,limit:1},ctx)
      const judged=[...saved.filter(p=>p.lane!=='reference').map(p=>p.id),...kept.map(k=>k.id)]
      // An explicit old premise may still be reflected in the proposal's text.
      // Save the user's correction even when that proposal needs a fresh review.
      const basedOn=[...new Set([...judged,...plan.basis])]
      if(live.owner==='other'||mode==='discuss'||mode==='review'||(!judged.length&&route.state!=='taken'&&route.state!=='continuing')){
        declined.push({topic:'本次理解',note:'没有本轮直接委托或有效要点，仅讨论，不更新工作理解'})
      }else if(declined.length||basedOn.length>8){
        declined.push({topic:'本次理解',note:basedOn.length>8?'方案直接依据超过八条。已有要点已保留，另用相同原文和最新版本单独提交 plan，basis 仅选直接依据。':'先核对尚未说清的分项，已明确的独立记录不受影响'})
      }else{
        const {basis,...view}=plan
        db.exec('SAVEPOINT voice_plan')
        try{
          const rec=recordWithBasis(db,{work,kind:'progress',title:plan.result,body:plan.purpose,
            next:plan.next,source,basedOn,refs:basedOn,thread:ctx.thread,request:'plan-'+token},ctx.origin,ctx)
          planId=rec.id
          db.prepare('INSERT INTO glow_frames VALUES(?,?,?,?)').run(rec.id,work,live.phase,JSON.stringify(view))
          db.exec('RELEASE voice_plan')
        }catch(error){
          db.exec('ROLLBACK TO voice_plan; RELEASE voice_plan')
          if(error.status!==409)throw error
          planId=undefined
          declined.push({topic:'本次理解',note:'规划依据已有变化，已核清的独立事项保留'})
        }
      }
    }
    const final=continuity(db,'inspect',{work,limit:1},ctx)
    const effect={owner:final.owner,generation:final.generation,phase:final.phase,forReview:final.counts.review,urgent:final.counts.urgent}
    if(mode==='take')check(final.owner==='self'&&route.generation===final.generation,'交接没有成功，撤回本轮写入',409)
    const coverage=checkInput(db,{work,query,ctx,args,source,accepted,route,declined})
    const result={work,intent:mode,route,effect,saved,kept,declined,...(turnOnly&&{turnOnly}),expected:lastSeq(db,work),...(planId&&{planId})}
    // No excerpt of an unrecorded span goes into the idempotency cache.
    const {unread,more,...counts}=coverage
    // Budget failures may have a verbatim clause as their proposed topic.
    // Keep their position and reason, never a second copy of the refused text.
    const cacheDeclined=declined.map(r=>{
      if(!r.limit)return r
      const {topic,...pointer}=r
      return pointer
    })
    db.prepare('INSERT INTO glow_utterances VALUES(?,?,?,?,?)').run(token,work,fingerprint,JSON.stringify({...result,declined:cacheDeclined,coverage:counts}),at)
    const followup=saved.length?{
      active:saved.filter(x=>x.lane!=='reference').map(x=>x.topic),
      referenceOnly:saved.filter(x=>x.lane==='reference').map(x=>x.topic),
      note:'请反向检查。这里的现行项是否误收了备选、转述或本轮答复要求？若真实状态或交付有变，在答复前补记进展或证据。'
    }:undefined
    return {...result,coverage,followup}
  })
}
