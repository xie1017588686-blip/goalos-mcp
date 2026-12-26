import {readPlan} from './store.mjs'
import { check, clean, digest, instant, iso, tx, uid } from './store.mjs'

export const kinds = Object.freeze({
  goal:'目标', idea:'提议', decision:'决定', reject:'驳回', change:'转向', hold:'暂缓',
  quote:'原话摘录', note:'笔记', progress:'进展', evidence:'证据', review:'待验', done:'已验证', withdraw:'撤回'
})
export const actors = {ui:'本机用户',mcp:'AI 记录',hook:'对话摘录',import:'资料整理',local:'本机记录'}
export const clip=(text,n=120)=>text.length>n?text.slice(0,n-1).replace(/[\uD800-\uDBFF]$/,'')+'…':text
import { termsFor,rankEntry,quantitativeMatch } from './vocabulary.mjs'
const privatePattern=/(?:\b(?:bearer|basic)\s+[A-Za-z0-9+/_.=-]{9,}|(?:\b(?:password|api[_ -]?key|client_secret|access_token|refresh_token|authorization|cookie)\b|密码|私钥|口令|令牌|密钥)\s*[:：=]\s*["']?\S{4,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?|ghp_|github_pat_|xox[baprs]-)[\w-]{15,}|https?:\/\/[^/\s:@]+:[^/\s@]+@)/i
export function safeText(input,max,required=false){
  const value=clean(input,max,required)
  check(!privatePattern.test(value),'检测到疑似私密信息，请只保留不敏感的要点')
  return value
}
export const unbox = row=>row?{...row,refs:JSON.parse(row.refs)}:null

// A tiny Chinese index: adjacent pairs survive dictation filler and punctuation.
// Exact substring matches are promoted after recall. No third-party tokenizer or model.
export function tokens(text,query=false){
  const fragments=text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z]+[a-z0-9_]*|[0-9]{2,}/gu)??[]
  const result=new Set()
  for(const fragment of fragments){
    if(!/^\p{Script=Han}/u.test(fragment)){
      if(fragment.length>1 && fragment.length<70)result.add(fragment)
    }else{
      const a=Array.from(fragment)
      for(let i=1;i<a.length;i++){
        const pair=a[i-1]+a[i]
        if(!query || !/^(?:我想|昨天|今天|明天|什么|那个|之前|我们|还是|一个|我的|你看|你说|帮我|给我|怎么|可以|不是|一下|我们|接着|上次|继续|现在|然后|那个|就是|时候|的话|那个|看看|这个|为什么|么样|有没有)$/.test(pair))result.add(pair)
      }
    }
    if(result.size>=(query?40:4500))break
  }
  return [...result].slice(0,query?40:4500)
}

export function getWork(db,id) {
  const work=readPlan(db,'SELECT * FROM works WHERE id=?').get(clean(id,125,true))
  check(work,'没有找到这项工作，请先查目录',404)
  return work
}
export const lastSeq=(db,id)=>readPlan(db,'SELECT ifnull(max(seq),0) as n FROM events WHERE work=?').get(id).n
export function createWork(db,{title,project,parent}) {
  title=safeText(title,120,true)
  parent=clean(parent,125)||null
  return tx(db,()=>{
  if(parent) {
    const p=getWork(db,parent)
    check(p.category==='project' && p.present,'请选择仍在工作区的项目')
    project=p.project
  }
  project=safeText(project,100)||'随手记'
    const known=db.prepare("SELECT id FROM works WHERE title=? AND project=? AND category='note' AND parent IS ?").get(title,project,parent)
    if(known) return getWork(db,known.id)
    const id=uid('w'), now=iso()
    db.prepare('INSERT INTO works(id,title,project,parent,created,touched) VALUES(?,?,?,?,?,?)')
      .run(id,title,project,parent,now,now)
    db.prepare("INSERT OR REPLACE INTO meta VALUES('catalog',?)").run(uid('v'))
    return getWork(db,id)
  })
}

function threadId(value){
  const id=clean(value,24)
  check(!id || /^[a-f0-9]{24}$/.test(id),'无效的会话标识')
  return id
}
export function boundWork(db,value){
  const id=threadId(value)
  return id ? db.prepare('SELECT work FROM threads WHERE id=?').get(id)?.work : undefined
}
export function judgmentEvent(db,id){
  return !!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE name='glow_judgments' AND type='table'").get()&&
    !!readPlan(db,'SELECT 1 FROM glow_judgments WHERE event=?').get(id)
}
export function remember(db,args,origin='mcp'){
  check(Object.hasOwn(actors,origin),'未知来源')
  const work=clean(args.work,125,true), kind=clean(args.kind,20,true)
  const author=origin==='hook'?'用户原话':safeText(args.author,70)
  check(Object.hasOwn(kinds,kind),'未知记录类型')
  if(origin==='hook') check(kind==='quote' && !args.replaces && !args.effective,'自动采集只保留原话线索')
  const title=safeText(args.title,140,true), body=safeText(args.body,origin==='hook'?400:12000)
  const reason=safeText(args.reason,1600), keep=safeText(args.keep,1200), next=safeText(args.next,1200)
  const source=safeText(args.source,460), request=clean(args.request,140)||null
  if(request)check(/^[\w./:-]+$/.test(request),'请使用英文或数字组成的去重标识')
  const replaces=clean(args.replaces,120)||null, thread=threadId(args.thread)
  check(!['quote','evidence'].includes(kind) || body,'请附上摘录或验证记录')
  check(kind!=='withdraw'||replaces,'撤回须指定原记录')
  check(kind!=='done'||(body||args.refs?.length),'请附上验证证据')
  check(kind!=='quote'||body.length<=600,'请只保留必要短句，原文用出处定位')
  check(kind!=='quote'||!replaces,'原话摘录不能替代判断')
  const refs=args.refs??[]
  check(Array.isArray(refs) && refs.length<=10 && refs.every(r=>typeof r==='string'&&r.length<=120),'引用须为最多十条记录编号')
  const recorded=iso(), occurred=instant(args.occurred,recorded), effective=instant(args.effective,occurred)
  check(Date.parse(occurred)<=Date.now()+60000, '发生时间不能在未来，计划请选择生效时间')
  const effects=args.settles?.length||args.affects?.length?[{settles:args.settles||[],affects:args.affects||[]}]:[]
  const fingerprint=digest(JSON.stringify([work,kind,title,body,reason,keep,next,refs,replaces,origin,args.occurred??'',args.effective??'',source,thread,...(author?[author]:[]),...effects]))
  return tx(db,()=>{
    if(request){
      const old=db.prepare('SELECT id,seq,fingerprint FROM events WHERE request=?').get(request)
      if(old){
        check(old.fingerprint===fingerprint,'该去重编号已用于另一条记录',409)
        return {id:old.id,seq:old.seq,work,duplicate:true}
      }
    }
    const item=getWork(db,work)
    if(args.expected!==undefined)check(lastSeq(db,work)===args.expected,'这项工作有新记录。草稿已保留，请先核对最新内容',409)
    for(const id of refs) check(db.prepare('SELECT seq FROM events WHERE id=?').get(id),'引用的原记录不存在')
    if(replaces){
      const old=db.prepare('SELECT * FROM events WHERE id=? AND work=?').get(replaces,work)
      check(old,'只能在同一工作内接续原记录')
      check(!judgmentEvent(db,old.id),'请通过原判断的版本入口修订，普通记录不能替代判断',403)
      if(old.kind==='progress'&&readPlan(db,"SELECT 1 FROM sqlite_schema WHERE name='glow_nodes' AND type='table'").get()){
        check(!readPlan(db,'SELECT 1 FROM glow_nodes WHERE event=?').get(old.id),
          '请通过 milestone.reopen 或带上 previous 追加新一段，普通记录不能改变阶段事实。',403)
      }
      // A margin is a typed statement, not an editable journal comment.
      // Its work, evidence, context and passage must be checked together.
      if(old.kind==='note'&&readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_lesson_notes'").get()){
        check(!readPlan(db,'SELECT 1 FROM glow_lesson_notes WHERE event=?').get(old.id),
          '请在原工作用分项批注的 supersedes 更正，不可用普通记录替换批注',403)
      }
      check(!db.prepare('SELECT 1 FROM events WHERE replaces=?').get(replaces),'原记录已有新版，请先查看后续变化',409)
      check(effective>=old.effective,'新判断不能先于被替代的内容生效')
      check(origin==='ui'||origin==='import'||old.origin!=='ui','AI 可提出修订并引用用户记录，不能覆盖用户亲自写下的判断',403)
      check(old.kind!=='quote'||kind==='withdraw','原话只可撤回或另附更正说明')
    }
    const id=uid('e')
    const {lastInsertRowid:seq}=db.prepare('INSERT INTO events (id,work,kind,title,body,reason,keep,next,refs,replaces,origin,occurred,effective,recorded,source,request,fingerprint,author) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,work,kind,title,body,reason,keep,next,JSON.stringify(refs),replaces,origin,occurred,effective,recorded,source,request,fingerprint,author)
    db.prepare('INSERT INTO search(rowid,terms) VALUES(?,?)').run(seq,tokens([title,body,reason,keep,next].join(' ')).join(' '))
    if(thread && work!=='inbox')db.prepare('INSERT OR REPLACE INTO threads(id,work,seq) VALUES(?,?,?)').run(thread,work,seq)
    if(item.category==='note') db.prepare('UPDATE works SET touched=? WHERE id=?').run(recorded,work)
    return {id,seq,work,recorded}
  })
}
export function windows(args={}){
  return {at:instant(args.at,iso()),known:instant(args.known,iso())}
}
export function classify(row,at){
  if(row.replacedBy) return 'past'
  if(row.effective>at) return 'planned'
  if(row.kind==='withdraw')return 'withdrawn'
  return 'current'
}
const compactFields='e.seq,e.id,e.work,e.kind,e.title,e.origin,e.occurred,e.effective,e.recorded,e.replaces,e.refs,e.source,e.author,substr(e.body,1,300) AS body,substr(e.reason,1,240) AS reason,substr(e.keep,1,200) AS keep,substr(e.next,1,240) AS next'
const eventIndexes = [
  ['glow_event_work_time', 'work, occurred DESC, seq DESC'],
  ['glow_event_kind_time', 'kind, occurred DESC, seq DESC'],
  ['glow_event_work_kind_time', 'work, kind, occurred DESC, seq DESC'],
  ['glow_event_work_kind_effective', 'work, kind, effective DESC, seq DESC'],
]

export function ensureEventIndexes(db) {
  const lookup = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?")
  const missing = eventIndexes.filter(([name]) => !lookup.get(name))
  if (!missing.length) return
  tx(db, () => {
    for (const [name, columns] of missing) {
      db.exec('CREATE INDEX IF NOT EXISTS ' + name + ' ON events(' + columns + ')')
    }
  })
}

export function timeline(db,args={}){
  const {at,known}=windows(args)
  const where=['e.recorded<=?'], params=[known]
  if(!args.includeFuture||args.at) {where.push('e.occurred<=?');params.push(at)}
  if(args.work){where.push('e.work=?');params.push(clean(args.work,125,true))}
  if(args.kind){where.push('e.kind=?');params.push(clean(args.kind,20,true))}
  if(args.origin){where.push('e.origin=?');params.push(clean(args.origin,32,true))}
  if (args.active) {
    where.push("e.effective<=? AND e.kind<>'withdraw' AND NOT EXISTS (SELECT 1 FROM events f WHERE f.replaces=e.id AND f.effective<=? AND f.recorded<=? AND f.occurred<=?)")
    params.push(at, at, known, at)
  }
  if(args.before){
    const b=clean(args.before,80,true).split('|')
    check(b.length===2 && /^\d+$/.test(b[1]),'翻页位置格式有误')
    where.push('(e.occurred,e.seq)<(?,?)');params.push(instant(b[0]),Number(b[1]))
  }
  const limit=Math.max(1,Math.min(Number(args.limit)||30,100))|0
  const visible = 'newer.replaces=e.id AND newer.effective<=? AND newer.recorded<=? AND newer.occurred<=?'
  const rows = readPlan(db,
    'WITH page AS MATERIALIZED (SELECT e.seq FROM events e WHERE ' + where.join(' AND ') +
    ' ORDER BY e.occurred DESC,e.seq DESC LIMIT ?) SELECT ' + compactFields +
    ',w.title AS workTitle,w.project,newer.id AS replacedBy FROM page JOIN events e ON e.seq=page.seq ' +
    'JOIN works w ON w.id=e.work LEFT JOIN events newer ON ' + visible + ' ORDER BY e.occurred DESC,e.seq DESC'
  ).all(...params, limit + 1, at, known, at)
  const more=rows.length>limit
  if(more)rows.pop()
  const items=rows.map(r=>({...unbox(r),state:classify(r,at)}))
  return {items,...(more&&{before:rows.at(-1).occurred+'|'+rows.at(-1).seq}),at,known}
}
export function detail(db,{id,at,known}){
  const w=windows({at,known})
  const row=db.prepare('SELECT e.*,w.title AS workTitle,w.project FROM events e JOIN works w ON w.id=e.work WHERE e.id=? AND e.recorded<=? AND e.occurred<=?').get(clean(id,120,true),w.known,w.at)
  check(row,'此时点没有这条记录',404)
  delete row.fingerprint;delete row.request
  const {refs}=unbox(row)
  const read=db.prepare('SELECT id,work,title,kind,origin,effective,occurred FROM events WHERE id=? AND recorded<=? AND occurred<=?')
  const ref=i=>read.get(i,w.known,w.at)
  const prev=row.replaces?ref(row.replaces):null
  const after=db.prepare('SELECT id,work,title,kind,origin,effective,occurred FROM events WHERE replaces=? AND recorded<=? AND occurred<=?').get(row.id,w.known,w.at)
  const replacedBy=after?.effective<=w.at?after.id:null
  const citedBy=db.prepare("SELECT e.id,e.work,e.title,e.kind,e.origin,e.effective,e.occurred FROM events e WHERE e.recorded<=? AND e.occurred<=? AND EXISTS(SELECT 1 FROM json_each(e.refs) WHERE value=?) ORDER BY seq DESC LIMIT 25").all(w.known,w.at,row.id)
  return {...row,refs:refs.filter(ref),previous:prev,after,replacedBy,state:classify({ ...row,replacedBy },w.at),references:refs.map(ref).filter(Boolean),citedBy}
}

const replacementJoin = [
  'LEFT JOIN events newer ON newer.replaces=e.id',
  'AND newer.effective<=? AND newer.recorded<=? AND newer.occurred<=?',
].join(' ')
const eventFields = compactFields + ',w.title AS workTitle,w.project,newer.id AS replacedBy'
const searchOrder = (a,b) => b.score-a.score || b.seq-a.seq
// unicode61 indexes foo_bar as two lexemes. detail=none cannot execute
// a quoted multi-token phrase. Keep both halves together for candidate
// selection, then rank the original spelling against the actual record.
const matchAny = terms => terms.map(term=>{
  const parts=[...new Set(term.split('_').filter(Boolean))]
  const words=parts.map(word=>'"'+word+'"')
  return words.length>1?'('+words.join(' AND ')+')':words[0]
}).filter(Boolean).join(' OR ')
const smallScope = 320
const quantitativeHandles=new WeakSet()

function factorCandidates(db,{where,filters,asOf},plan,limit) {
  if (!quantitativeHandles.has(db)) {
    let lastKey
    let values
    db.function('glow_match_factor',{deterministic:true},(text,key,needsSpeed)=>{
      if (key!==lastKey) {
        lastKey=key
        values=new Set(key.split('|'))
      }
      return Number(quantitativeMatch(text,values,Boolean(needsSpeed)))
    })
    quantitativeHandles.add(db)
  }
  // Validate the quantity and its context before limiting the candidate page.
  // Read old rows directly so one-digit factors and new spellings work without
  // changing a record or rewriting existing full-text indexes.
  const combined="e.title||'。'||e.body||'。'||e.reason||'。'||e.keep||'。'||e.next"
  const select='WITH hits AS MATERIALIZED (SELECT e.seq FROM events e WHERE '+where+
    ' AND glow_match_factor('+combined+',?,?)=1 ORDER BY e.seq DESC LIMIT ?) '
  return readPlan(db,select+'SELECT '+eventFields+',0 AS rank,1 AS numericMatch FROM hits '+
    'JOIN events e ON e.seq=hits.seq JOIN works w ON w.id=e.work '+replacementJoin)
    .all(...filters,plan.factors.join('|'),Number(plan.wantsSpeed),Math.max(100,limit*3),...asOf)
}

function scopedCandidates(db, work, {where, filters, asOf}, plan) {
  const size = readPlan(db,'SELECT count(*) AS n FROM (SELECT 1 FROM events WHERE work=? LIMIT ?)')
    .get(work, smallScope + 1).n
  if (size > smallScope) return null
  // A narrow work uses its own index and never ranks other works' FTS postings.
  // Every visible record is considered here rather than truncating at recent hits.
  let checkFullText
  const indexedTerms = matchAny(plan.all)
  return readPlan(db,'SELECT '+eventFields+',0 AS rank FROM events e JOIN works w ON w.id=e.work '+
    replacementJoin+' WHERE '+where).all(...asOf, ...filters).filter(row=>{
      const text = [row.title,row.body,row.reason,row.keep,row.next].join(' ')
        .normalize('NFKC').toLowerCase()
      if (text.includes(plan.q) || plan.all.some(term=>text.includes(term))) return true
      if (row.body.length<300 && row.reason.length<240 && row.keep.length<200 && row.next.length<240) return false
      // The preview fields are short. An exact clue can still be near the end
      // of the full entry, so verify only these possible misses by rowid.
      checkFullText ??= indexedTerms
        ? readPlan(db,'SELECT 1 FROM search WHERE rowid=? AND search MATCH ?')
        : readPlan(db,"SELECT 1 FROM events WHERE seq=? AND instr(lower(title||body||reason||keep||next),lower(?))>0")
      row.matchedBeyondPreview = !!checkFullText.get(row.seq,indexedTerms||plan.q)
      return row.matchedBeyondPreview
    })
}

function ftsCandidates(db, filters, plan, limit) {
  const {where, filters:args, asOf} = filters
  const full = matchAny(plan.all)
  const n = Math.max(100, limit * 3)
  if (!full) {
    return readPlan(db,'SELECT '+eventFields+',0 AS rank FROM events e JOIN works w ON w.id=e.work ' +
      replacementJoin+' WHERE '+where+
      " AND instr(lower(e.title||e.body||e.reason||e.keep||e.next),lower(?))>0 ORDER BY e.seq DESC LIMIT ?")
      .all(...asOf, ...args, plan.q, n)
  }
  function run(terms, rank, size) {
    return readPlan(db,'WITH hits AS MATERIALIZED (SELECT search.rowid AS seq,'+rank+
      ' AS score FROM search CROSS JOIN events e ON e.seq=search.rowid WHERE search MATCH ? AND '+where+
      ' ORDER BY '+(rank==='0'?'search.rowid DESC':'search.rank,search.rowid DESC')+
      ' LIMIT ?) SELECT '+eventFields+',hits.score AS rank FROM hits JOIN events e ON e.seq=hits.seq '+
      'JOIN works w ON w.id=e.work '+replacementJoin)
      .all(terms, ...args, size, ...asOf)
  }
  // fts5vocab has no single entry for snake_case. Use the compiled query
  // here rather than incorrectly treating the absent compound as a miss.
  if (plan.all.some(k=>k.includes('_')) || readPlan(db,'SELECT max(seq) AS n FROM events').get().n <= 4000) {
    return run(full, 'search.rank', n)
  }
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.glow_counts USING fts5vocab(main,search,'row')")
  const freq = readPlan(db,'SELECT term,doc FROM glow_counts WHERE term IN ('+plan.all.map(()=>'?').join(',')+')')
    .all(...plan.all)
  const rare = freq.filter(item => item.doc < 2000).map(item=>item.term)
  if (!freq.length) return []
  if (rare.length === freq.length) return run(full, 'search.rank', n)
  if (!rare.length) {
    return run(full, '0', n)
  }
  // Find dated clues through rare postings. If they are all outside this
  // scope or time window, try common terms with the same filters.
  const uncommon = run(matchAny(rare), 'search.rank', n)
  if (uncommon.length) return uncommon
  return run(matchAny(freq.filter(item=>item.doc>=2000).map(item=>item.term)), '0', n)
}

function terminalResolver(db, at, known) {
  const read = readPlan(db,'SELECT '+eventFields+' FROM events e JOIN works w ON w.id=e.work '+
    replacementJoin+' WHERE e.id=? AND e.occurred<=? AND e.recorded<=? AND e.effective<=?')
  const cache = new Map()
  return start => {
    const chain = []
    let row = start
    while (row.replacedBy) {
      if (cache.has(row.id)) {
        row = cache.get(row.id)
        break
      }
      const next = read.get(at, known, at, row.replacedBy, at, known, at)
      if (!next || next.work!==row.work || next.seq<=row.seq) break
      chain.push(row.id)
      row = next
    }
    for (const id of chain) cache.set(id,row)
    return row
  }
}

export function findEvents(db,args={}) {
  const query = clean(args.query,2000)
  const {at,known} = windows(args)
  if (!query) return timeline(db,{...args,at,known}).items
  const plan = termsFor(query,tokens)
  const limit = Math.min(80,Math.max(1,Number(args.limit)||16))|0
  const work = clean(args.work,125)
  const kind = clean(args.kind,20)
  const where = ['e.recorded<=? AND e.occurred<=?']
  const filters = [known,at]
  if (work) {
    where.push('e.work=?')
    filters.push(work)
  }
  if (kind && !args.active) {
    where.push('e.kind=?')
    filters.push(kind)
  }
  const criteria = {where:where.join(' AND '),filters,asOf:[at,known,at]}
  const rows = plan.factors.length
    ? factorCandidates(db,criteria,plan,limit)
    : (work && scopedCandidates(db,work,criteria,plan)) || ftsCandidates(db,criteria,plan,limit)
  const ranked = rows.map(row=>{
    row.state = classify(row,at)
    const score = Math.max(rankEntry(row,plan),row.matchedBeyondPreview ? 2.5 : 0)
    delete row.rank
    delete row.numericMatch
    return {...unbox(row),score:Math.round(score*100)/100}
  }).filter(row=>row.score>0).sort(searchOrder)
  let terminal
  const results = new Map()
  function rememberHit(hit) {
    const prior = results.get(hit.id)
    if (!prior || prior.score < hit.score) results.set(hit.id,hit)
  }
  for (const hit of ranked) {
    if ((!args.active || hit.state==='current') && (!kind || hit.kind===kind)) rememberHit(hit)
    if (!hit.replacedBy || (kind && !args.active)) continue
    terminal ??= terminalResolver(db,at,known)
    const last = terminal(hit)
    if (last.id === hit.id) continue
    const state = classify(last,at)
    if (args.active && state!=='current') continue
    if (kind && last.kind!==kind) continue
    const score = hit.score + (plan.why ? 7 : 1)
    // Convert only fetched rows. The input shortlist has already decoded refs.
    const item = Array.isArray(last.refs) ? last : unbox(last)
    rememberHit({...item,state,score})
  }
  return [...results.values()].sort(searchOrder).slice(0,limit)
}
