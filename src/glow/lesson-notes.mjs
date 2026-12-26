import {safeText} from './journal.mjs'
import {annotate} from './points.mjs'
import {check,iso,readPlan,tx} from './store.mjs'
import {lapsedSQL,limitClock} from './validity.mjs'

const fields=['principle','appliesWhen','counterexample']
const verdicts=['supports','caution','disputes','untested']
const eventPattern='^e_[a-f0-9]{32}$'
const eventId=new RegExp(eventPattern)
const line=(description,maxLength)=>({type:'string',description,minLength:1,maxLength})
const reference=description=>({type:'string',description,pattern:eventPattern})
const properties={
  field:{type:'string',enum:fields},
  quote:line('当版经验正文中唯一出现的连续短引',120),
  verdict:{type:'string',enum:verdicts},
  context:line('本次适用情境的摘要。取代前一批注时沿用其情境，新情境另记',240),
  observation:line('实际观察摘要，待验时说明欠缺的检验',350),
  alternative:line('可再验证的候选做法',240),
  evidence:reference('同一工作的现行实证编号'),
  supersedes:reference('同一卡、连续有效的短引及同一情境中的先前批注编号')
}
const required=['field','quote','verdict','context','observation']
export const noteSchema={type:'object',properties,required,additionalProperties:false}

const hasNotes=db=>Boolean(readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_lesson_notes'").get())

function ensureNotes(db){
  if(hasNotes(db))return
  db.exec(`
    CREATE TABLE glow_lesson_notes(
      event TEXT PRIMARY KEY REFERENCES events(id),
      card TEXT NOT NULL,
      revision INTEGER NOT NULL,
      recorded TEXT NOT NULL,
      seq INTEGER NOT NULL,
      field TEXT NOT NULL,
      start INTEGER NOT NULL,
      quote TEXT NOT NULL,
      verdict TEXT NOT NULL,
      context TEXT NOT NULL,
      observation TEXT NOT NULL,
      alternative TEXT,
      evidence TEXT REFERENCES events(id),
      supersedes TEXT UNIQUE REFERENCES glow_lesson_notes(event)
    );
    CREATE INDEX glow_lesson_notes_current ON glow_lesson_notes(card,revision,recorded DESC,seq DESC);
    CREATE INDEX glow_lesson_notes_history ON glow_lesson_notes(card,recorded DESC,seq DESC);
  `)
}

function checkedLine(value,key){
  check(typeof value==='string','请提供批注摘要')
  const text=safeText(value,properties[key].maxLength,true)
  check(!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text),'请保留单行摘要')
  return text
}

function uniqueStart(source,quote){
  const start=typeof source==='string'?source.indexOf(quote):-1
  return start>=0&&source.indexOf(quote,start+1)===-1?start:-1
}

function checkedNote(note,body){
  check(note&&typeof note==='object'&&!Array.isArray(note)&&
    Object.keys(note).every(key=>Object.hasOwn(properties,key))&&required.every(key=>Object.hasOwn(note,key)),
    '请提供批注位置、判断、情境和观察')
  check(fields.includes(note.field)&&verdicts.includes(note.verdict),'批注位置或判断无效')
  const {field,verdict}=note
  const quote=checkedLine(note.quote,'quote')
  const start=uniqueStart(body[field],quote)
  check(start>=0,'请从当版正文选取唯一出现的连续短引',409)
  const context=checkedLine(note.context,'context')
  const observation=checkedLine(note.observation,'observation')
  const alternative=Object.hasOwn(note,'alternative')?checkedLine(note.alternative,'alternative'):null
  for(const key of ['evidence','supersedes']){
    if(Object.hasOwn(note,key))check(typeof note[key]==='string'&&eventId.test(note[key]),'批注引用编号无效')
  }
  const {evidence=null,supersedes=null}=note
  check(!['supports','disputes'].includes(verdict)||evidence,'支持或质疑需要同一工作的有效实证')
  check(verdict!=='untested'||!evidence,'待验批注请说明待验条件')
  return {field,start,quote,verdict,context,observation,alternative,evidence,supersedes}
}

const live=(alias)=>`${alias}.effective<=? AND ${alias}.occurred<=? AND ${alias}.recorded<=?`
const clock=at=>[at,at,at]
const placeholders=keys=>keys.map(()=>'?').join(',')
const checkRevision=(row,sinceRevision)=>check(Number.isSafeInteger(sinceRevision)&&sinceRevision>=1&&sinceRevision<=row.revision,'批注版本范围无效')

function noteWork(row,work,localWork,projectVisible){
  if(localWork===undefined)return row.work
  check(typeof localWork==='string'&&localWork.length>0&&localWork!==row.work&&work===row.work&&
    row.status==='adopted'&&(row.scope==='general'||row.scope==='project'&&projectVisible===true),
    '这项经验不接受当前工作的局部批注',403)
  return localWork
}

// A warning follows its literal passage through consecutive editions. An
// endorsement also needs the field and applicability conditions to stay intact.
function noteAnchors(db,row,body,notes,sinceRevision,acrossEdits){
  const oldest=acrossEdits?notes.reduce((first,note)=>note.revision>=sinceRevision&&uniqueStart(body[note.field],note.quote)>=0?
    Math.min(first,note.revision):first,row.revision):row.revision
  if(oldest===row.revision){
    return note=>{
      const start=uniqueStart(body[note.field],note.quote)
      return {current:note.revision>=sinceRevision&&start>=0&&start===note.start,start}
    }
  }
  const revisions=readPlan(db,`SELECT revision,action,body FROM glow_learning_revisions
    WHERE id=? AND revision BETWEEN ? AND ? ORDER BY revision DESC`).all(row.id,oldest,row.revision)
    .map(version=>({...version,body:version.revision===row.revision?body:JSON.parse(version.body)}))
  const anchors=new Map()
  return note=>{
    const start=uniqueStart(body[note.field],note.quote)
    if(note.revision===row.revision)return {current:start>=0&&start===note.start,start}
    if(note.revision<sinceRevision||start<0)return {current:false,start}
    const key=JSON.stringify([note.field,note.quote])
    if(!anchors.has(key)){
      let first=row.revision,positiveFrom=row.revision,expected=row.revision
      let unchanged=true
      for(const version of revisions){
        if(version.revision!==expected||uniqueStart(version.body[note.field],note.quote)<0)break
        expected--
        first=version.revision
        unchanged=unchanged&&version.body[note.field]===body[note.field]&&version.body.appliesWhen===body.appliesWhen&&version.body.scope===body.scope
        if(unchanged)positiveFrom=first
        if(['merge','restore'].includes(version.action))unchanged=false
      }
      anchors.set(key,{first,positiveFrom})
    }
    const {first,positiveFrom}=anchors.get(key)
    return {current:note.revision>=first,start,needsReview:note.verdict==='supports'&&note.revision<positiveFrom}
  }
}

// A past explicit impact is relevant to notes that relied on the evidence at
// the time. Expiry of the impact cannot silently revalidate those notes.
function evidenceHistory(db,keys,at){
  const q=placeholders(keys)
  return new Map(readPlan(db,`WITH RECURSIVE chain(root,id) AS (
    SELECT e.id,e.id FROM events e WHERE e.id IN (${q})
    UNION SELECT c.root,b.basis FROM chain c JOIN glow_basis b ON b.event=c.id
  ), changes AS (
    SELECT c.root,a.id,a.seq,max(a.effective,a.occurred,a.recorded) AS changed
    FROM chain c JOIN glow_impacts i ON i.prior=c.id JOIN events a ON a.id=i.cause WHERE ${live('a')}
    UNION ALL
    SELECT c.root,a.id,a.seq,max(a.effective,a.occurred,a.recorded) AS changed
    FROM chain c JOIN glow_overrides o ON o.base=c.id JOIN events a ON a.id=o.event WHERE ${live('a')}
  ), ranked AS (
    SELECT *,row_number() OVER (PARTITION BY root ORDER BY changed DESC,seq DESC) AS rank FROM changes
  ) SELECT root,id,seq,changed FROM ranked WHERE rank=1`).all(...keys,...clock(at),...clock(at)).map(r=>[r.root,r]))
}

function evidenceStates(db,keys,work,at,cache,{history=true}={}){
  const pending=[...new Set(keys.filter(id=>id&&!cache.has(id)))]
  for(let i=0;i<pending.length;i+=48){
    const batch=pending.slice(i,i+48)
    const rows=readPlan(db,`SELECT e.id,e.seq,n.id AS change,n.kind AS change_kind,
      CASE WHEN l.event IS NOT NULL AND ${lapsedSQL()} THEN 1 ELSE 0 END AS expired FROM events e
      LEFT JOIN events n ON n.replaces=e.id AND ${live('n')}
      LEFT JOIN glow_limits l ON l.event=e.id
      WHERE e.id IN (${placeholders(batch)}) AND e.work=? AND e.kind='evidence' AND ${live('e')}`)
      .all(...limitClock(at,at),...clock(at),...batch,work,...clock(at))
    for(const id of batch)cache.set(id,{state:'stale'})
    for(const r of rows){
      if(r.change)cache.set(r.id,{state:r.change_kind==='withdraw'?'withdrawn':'replaced',change:r.change})
    }
    const candidates=rows.filter(r=>!r.change&&!r.expired)
    if(!candidates.length)continue
    const valid=annotate(db,candidates,{at,known:at})
    const previous=history?evidenceHistory(db,candidates.map(r=>r.id),at):new Map()
    for(const r of valid){
      const stale=r.expired||r.overriddenBy||r.needsReview||r.partialEdit||r.interpretation?.lane==='reference'
      const change=r.overriddenBy??r.changedBasis?.[0]?.after??r.partialEdit?.changes[0]?.by
      cache.set(r.id,{state:stale?'stale':'current',seq:r.seq,change,previous:previous.get(r.id)})
    }
  }
}

function evidenceFor(note,cache){
  const proof=cache.get(note.evidence)
  if(!proof)return {state:'none'}
  const prior=proof.previous
  if(proof.state==='current'&&prior&&
    (prior.changed>note.recorded||prior.changed===note.recorded&&prior.seq>note.seq))return {state:'stale',change:prior.id}
  return proof
}

const needsReview=(note,anchor,proof)=>Boolean(note.journalChange||anchor.needsReview||proof.state!=='none'&&proof.state!=='current')

function itemFor(note,body,anchor,proof,manage){
  const review=needsReview(note,anchor,proof)
  const state=note.supersededBy?'superseded':!anchor.current?'historical':review?'needs-review':'current'
  const quote=manage?note.quote:body[note.field].slice(anchor.start,anchor.start+note.quote.length)
  const item={field:note.field,quote,verdict:review?'untested':note.verdict,state}
  if(!manage)return item
  return {...item,event:note.event,revision:note.revision,recorded:note.recorded,
    context:note.context,observation:note.observation,
    ...(note.alternative&&{alternative:note.alternative}),
    ...(note.evidence&&{evidence:note.evidence,evidenceState:proof.state}),
    ...(review&&{reportedVerdict:note.verdict}),...(proof.change&&{evidenceChange:proof.change}),
    ...(anchor.needsReview&&{reviewReason:'edition-changed'}),
    ...(note.supersedes&&{supersedes:note.supersedes}),...(note.supersededBy&&{supersededBy:note.supersededBy}),
    ...(note.journalChange&&{journalChange:note.journalChange})}
}

export function appendLessonNote(db,{row,body,note,event,work,localWork,projectVisible=false,sinceRevision=row.revision,acrossEdits=false}){
  checkRevision(row,sinceRevision)
  check(work===row.work,'由经验所属工作的负责人添加批注',403)
  check(['adopted','candidate'].includes(row.status),'当前经验状态不接受批注',409)
  const layer=noteWork(row,work,localWork,projectVisible)
  const data=checkedNote(note,body)
  return tx(db,()=>{
    const at=iso()
    const record=readPlan(db,`SELECT e.id,e.recorded,e.seq FROM events e WHERE e.id=? AND e.work=? AND e.kind='note' AND ${live('e')}`)
      .get(event.id,layer,...clock(at))
    check(record&&record.seq===event.seq&&record.recorded===event.recorded,'工作记录与批注不匹配',409)
    const cache=new Map()
    let previous,anchor
    if(data.supersedes){
      previous=hasNotes(db)&&readPlan(db,`SELECT ${historyFields} ${historyJoin}
        WHERE e.work=? AND n.event=? AND n.card=? AND n.revision BETWEEN ? AND ? AND n.field=? AND n.quote=? AND n.seq<? AND s.event IS NULL`)
        .get(...clock(at),layer,data.supersedes,row.id,sinceRevision,row.revision,data.field,data.quote,record.seq)
      anchor=previous&&noteAnchors(db,row,body,[previous],sinceRevision,acrossEdits)(previous)
      check(anchor?.current,'只能取代本卡同版本同一处或跨版本连续存在的批注',409)
    }
    evidenceStates(db,[data.evidence,previous?.evidence],layer,at,cache,{history:Boolean(previous?.evidence)})
    const proof=evidenceFor({...data,recorded:record.recorded,seq:record.seq},cache)
    check(!data.evidence||proof.state==='current'&&proof.seq<record.seq,'实证已变化或不属于当前工作',409)
    if(previous){
      const earlier=evidenceFor(previous,cache)
      if(needsReview(previous,anchor,earlier))check(data.evidence,'待复核批注需要现行实证才能取代',409)
      else if(previous.verdict==='disputes')check(['supports','disputes'].includes(data.verdict),'取代实证争议需给出有现行实证的复验判断',409)
      if(previous.verdict==='disputes'&&data.verdict!=='disputes'){
        check(data.evidence!==previous.evidence,'更改实证争议的判断需要新的复验证据',409)
      }
      check(previous.context===data.context,'取代批注须保留同一情境，新情境请另记',409)
    }
    ensureNotes(db)
    db.prepare(`INSERT INTO glow_lesson_notes
      (event,card,revision,recorded,seq,field,start,quote,verdict,context,observation,alternative,evidence,supersedes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(record.id,row.id,row.revision,record.recorded,record.seq,
        data.field,data.start,data.quote,data.verdict,data.context,data.observation,data.alternative,data.evidence,data.supersedes)
    return itemFor({...data,event:record.id,revision:row.revision,recorded:record.recorded},body,{current:true,start:data.start},proof,true)
  })
}

const priority={needsReview:0,disputes:0,caution:1,untested:2,supports:3}
const layerJoin='FROM glow_lesson_notes n JOIN events e ON e.id=n.event'
const sameLayer=`EXISTS(SELECT 1 FROM events x WHERE x.id=s.event AND x.work=e.work)`
const historyFields='n.*,s.event AS supersededBy,w.id AS journalChange'
const historyJoin=`${layerJoin} LEFT JOIN glow_lesson_notes s ON s.supersedes=n.event AND ${sameLayer}
  LEFT JOIN events w ON w.replaces=n.event AND w.work=e.work AND ${live('w')}`

export function lessonNotes(db,{row,body,work,localWork,projectVisible=false,manage=false,history=false,limit=12,offset=0,sinceRevision=row.revision,acrossEdits=false}){
  checkRevision(row,sinceRevision)
  const layer=noteWork(row,work,localWork,projectVisible)
  const privateView=manage===true&&work===row.work
  check(!history||privateView,'由经验所属工作的负责人查看批注沿革',403)
  check(Number.isSafeInteger(limit)&&limit>=1&&limit<=24&&Number.isSafeInteger(offset)&&offset>=0&&offset<=100000,'批注分页范围无效')
  if(!hasNotes(db)||!privateView&&row.status!=='adopted')return undefined
  const at=iso()
  const counts={supports:0,caution:0,disputes:0,untested:0,needsReview:0}
  const liveNotes=readPlan(db,`SELECT n.event,n.revision,n.recorded,n.seq,n.field,n.start,n.quote,n.verdict,n.evidence,w.id AS journalChange
    ${historyJoin} WHERE e.work=? AND n.card=? AND n.revision BETWEEN ? AND ? AND s.event IS NULL
    ORDER BY n.recorded DESC,n.seq DESC`).all(...clock(at),layer,row.id,sinceRevision,row.revision)
  const older=history?readPlan(db,`SELECT ${historyFields} ${historyJoin} WHERE e.work=? AND n.card=? ORDER BY n.recorded DESC,n.seq DESC LIMIT ? OFFSET ?`)
    .all(...clock(at),layer,row.id,limit+1,offset):[]
  const anchorOf=noteAnchors(db,row,body,[...liveNotes,...older],sinceRevision,acrossEdits)
  const current=liveNotes.filter(note=>anchorOf(note).current)
  const cache=new Map()
  evidenceStates(db,current.map(r=>r.evidence),layer,at,cache)
  const buckets=[[],[],[],[]]
  for(const note of current){
    const proof=evidenceFor(note,cache)
    const kind=needsReview(note,anchorOf(note),proof)?'needsReview':note.verdict
    counts[kind]++
    buckets[priority[kind]].push(note)
  }
  let page,total
  if(history){
    page=older
    if(!current.length&&!page.length&&!readPlan(db,`SELECT 1 ${layerJoin} WHERE e.work=? AND n.card=? LIMIT 1`).get(layer,row.id))return undefined
    total=offset+page.length
  }else{
    if(!current.length)return undefined
    const selected=buckets.flat().slice(offset,offset+limit)
    if(privateView&&selected.length){
      const byId=new Map(readPlan(db,`SELECT ${historyFields} ${historyJoin} WHERE n.event IN (${placeholders(selected)})`)
        .all(...clock(at),...selected.map(n=>n.event)).map(n=>[n.event,n]))
      page=selected.map(n=>byId.get(n.event))
    }else page=selected
    total=current.length
  }
  const entries=page.slice(0,limit)
  evidenceStates(db,entries.map(n=>n.evidence),layer,at,cache)
  return {counts,items:entries.map(n=>itemFor(n,body,anchorOf(n),evidenceFor(n,cache),privateView)),
    ...(total>offset+limit&&{nextOffset:offset+limit})}
}
