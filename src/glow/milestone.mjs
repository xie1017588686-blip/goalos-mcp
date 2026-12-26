// A milestone is a projection of a verified step, not a new user direction.
// Preserve the original event and its history. Only the normal active view is folded.
import {check,readPlan,digest,tx} from './store.mjs'
import {remember,lastSeq,getWork,safeText,clip,windows} from './journal.mjs'
import {continuity} from './continuity.mjs'
import {annotate} from './points.mjs'

const string={type:'string'}
const number={type:'integer',minimum:0}
const event={...string,pattern:'^e_[a-f0-9]{32}$'}
const array=items=>({type:'array',items,maxItems:32})
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const answer=object({id:string,verdict:{type:'string',enum:['keep','revise','reject','unresolved']},reason:string,quote:string})
const close=object({id:event,quote:string})
export const milestoneSchema=object({
  action:{type:'string',enum:['list','inspect','finish','reopen']},work:string,
  expected:number,phase:number,generation:number,
  view:{type:'string',enum:['recent','open','history','pending','requests','materials']},offset:number,limit:number,
  id:event,topic:string,previous:event,summary:string,proof:event,quote:string,applies:string,
  exception:string,lesson:string,next:string,reason:string,resolve:array(close),answers:array(answer),
  questions:array(object({question:string,trigger:string})),materials:array(object({
    item:string,keep:{type:'string',enum:['needed','recoverable','unsure']},reason:string
  }))
},['action','work'])

export function ensureMilestones(db){
  if(readPlan(db,"SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('glow_nodes','glow_node_links')").get().n===2)return
  db.exec(`CREATE TABLE IF NOT EXISTS glow_nodes(
    event TEXT PRIMARY KEY REFERENCES events(id),work TEXT NOT NULL REFERENCES works(id),phase INTEGER NOT NULL,
    topic TEXT NOT NULL,prior TEXT REFERENCES glow_nodes(event),proof TEXT REFERENCES events(id),
    signature TEXT NOT NULL,details TEXT NOT NULL,UNIQUE(work,signature));
    CREATE INDEX IF NOT EXISTS glow_node_work ON glow_nodes(work,topic);
    CREATE UNIQUE INDEX IF NOT EXISTS glow_node_successor ON glow_nodes(prior) WHERE prior IS NOT NULL;
    CREATE INDEX IF NOT EXISTS glow_node_proof ON glow_nodes(work,proof);
    CREATE TABLE IF NOT EXISTS glow_node_links(
    event TEXT NOT NULL REFERENCES glow_nodes(event),ref TEXT NOT NULL,kind TEXT NOT NULL,
    PRIMARY KEY(event,ref,kind));
    CREATE INDEX IF NOT EXISTS glow_node_target ON glow_node_links(kind,ref,event);`)
}
const ids=keys=>JSON.stringify([...new Set(keys)])
const exists=db=>!!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_nodes'").get()
const current=(e='e')=>`${e}.recorded<=? AND ${e}.occurred<=? AND ${e}.effective<=?
 AND NOT EXISTS(SELECT 1 FROM events later WHERE later.replaces=${e}.id AND later.recorded<=? AND later.occurred<=? AND later.effective<=?)`
const dates=({at,known})=>[known,at,at,known,at,at]
function annotations(db,rows,clock){
  const out=[]
  for(let i=0;i<rows.length;i+=64)out.push(...annotate(db,rows.slice(i,i+64),clock))
  return out
}
const invalid=x=>x.needsReview||x.expired||x.overriddenBy||x.partialEdit
// Revisions replace the presentation of a lesson, never the original observation.
// Closed requests and answered questions persist across summaries, except on
// explicit reopening or invalidation of that specific proof.
function validLinks(db,work,kind,clock,only){
  if(only&&!only.length||!exists(db))return []
  const rows=readPlan(db,`SELECT l.ref,l.event AS id,e.seq,e.recorded,
     (EXISTS(SELECT 1 FROM glow_basis b WHERE b.event=n.proof)
       OR EXISTS(SELECT 1 FROM events h WHERE h.replaces=n.proof)
       OR EXISTS(SELECT 1 FROM glow_impacts i WHERE i.prior IN (n.proof,n.event))
       OR EXISTS(SELECT 1 FROM glow_parts p WHERE p.basis IN (n.proof,n.event))
       OR EXISTS(SELECT 1 FROM glow_overrides v WHERE v.base IN (n.proof,n.event))
       OR EXISTS(SELECT 1 FROM glow_limits u WHERE u.event IN (n.proof,n.event))) AS needsCheck
     FROM glow_node_links l
     JOIN glow_nodes n ON n.event=l.event JOIN events e ON e.id=n.event
     WHERE n.work=? AND l.kind=? ${only?'AND l.ref IN (SELECT value FROM json_each(?))':''}
     AND ${current()} AND NOT EXISTS(SELECT 1 FROM glow_node_links r JOIN events t ON t.id=r.event
       WHERE r.kind='reopen' AND r.ref=l.event AND ${current('t')})
     ORDER BY e.seq DESC`).all(work,kind,...(only?[ids(only)]:[]),...dates(clock),...dates(clock))
  if(!rows.length)return []
  // A simple proof has no secondary evidence, override, dispute or clock.
  // For anything more complex use exactly the same transitive review as brief.
  const bad=new Set(annotations(db,[...new Set(rows.filter(x=>x.needsCheck).map(x=>x.id))].map(id=>({id})),clock).filter(invalid).map(x=>x.id))
  return rows.filter(r=>!bad.has(r.id))
}
export function closedRequests(db,work,clock,only){
  const rows=validLinks(db,work,'resolve',clock,only)
  if(!rows.length)return new Set()
  // A new receipt can reuse an older ID, including one with a pending review.
  // A later objection or priority mark on the original also wins.
  const at=new Map()
  for(const row of rows)if(!at.has(row.ref))at.set(row.ref,row.recorded)
  const records=readPlan(db,`SELECT e.id FROM events e JOIN glow_points p ON p.event=e.id
    WHERE e.work=? AND e.id IN (SELECT value FROM json_each(?)) AND p.lane='request'
      AND ${current()} AND NOT EXISTS(SELECT 1 FROM glow_carry c WHERE c.event=e.id)`)
    .all(work,ids(at.keys()),...dates(clock))
  const open=readPlan(db,`SELECT j.value->>2 AS id, max(c.recorded) AS lastSeen, max(u.id IS NOT NULL) AS pending
    FROM glow_checks c LEFT JOIN glow_unchecked u ON u.id=c.id JOIN json_each(c.receipt,'$.ranges') j
    WHERE c.work=? AND c.recorded<=? AND (j.value->>2) IN (SELECT value FROM json_each(?)) GROUP BY j.value->>2`)
    .all(work,clock.known,ids(at.keys()))
  for(const v of open)if(v.pending||v.lastSeen>at.get(v.id))at.delete(v.id)
  return new Set(annotations(db,records,clock).filter(x=>at.has(x.id)&&!invalid(x)).map(x=>x.id))
}

const baseSelect=`SELECT n.event AS id,n.topic,n.phase,n.proof,n.prior,n.details,
  e.seq,e.recorded,e.body,e.keep,e.next,e.reason,e.source,
  EXISTS(SELECT 1 FROM glow_nodes later WHERE later.prior=n.event) AS superseded,
  EXISTS(SELECT 1 FROM events later WHERE later.replaces=n.event) AS replacedBy,
  EXISTS(SELECT 1 FROM glow_node_links ll WHERE ll.ref=n.event AND ll.kind='reopen') AS reopened
  FROM glow_nodes n JOIN events e ON e.id=n.event`
function stageRows(db,work,clock,where,params=[]){
  const data=readPlan(db,baseSelect+' WHERE n.work=? AND '+where).all(work,...params)
  const rows=annotations(db,data,clock)
  return rows.map(row=>{
    const {id,seq,topic,recorded,proof,phase,prior,body,keep,next,reason,source,details}=row
    const state=!proof?'reopen':row.reopened?'reopened':invalid(row)||row.replacedBy?'recheck':'observed'
    return {id,seq,topic,recorded,phase,state,prior,proof,source,superseded:!!row.superseded,...(state==='observed'
      ?{summary:body,applies:keep,exception:reason,next}:{}),details:JSON.parse(details)}
  })
}
const isHead=`n.proof IS NOT NULL AND NOT EXISTS(SELECT 1 FROM glow_nodes c WHERE c.prior=n.event)`
function openQuestions(db,work,clock){
  const answers=new Set(validLinks(db,work,'answered',clock).map(r=>r.ref))
  const unresolved=readPlan(db,`SELECT l.ref,l.event FROM glow_node_links l JOIN glow_nodes n ON n.event=l.event
    WHERE l.kind='open' AND n.work=?`).all(work).filter(row=>!answers.has(row.ref)).map(x=>x.event)
  if(!unresolved.length)return []
  const active=stageRows(db,work,clock,'n.event IN (SELECT value FROM json_each(?)) ORDER BY e.seq',[ids(unresolved)])
  const result=[]
  for(const stage of active){
    for(const [i,v] of stage.details.questions.entries()){
      const id=stage.id+':'+(i+1)
      if(answers.has(id))continue
      result.push({id,topic:stage.topic,proof:stage.proof,state:stage.state==='observed'?'open':'recheck',...v})
    }
  }
  return result
}
function undecided(db,work,limit=1,offset=0){
  return readPlan(db,`SELECT e.id,e.title,e.seq FROM events e
   WHERE e.work=? AND e.kind='done' AND NOT EXISTS(SELECT 1 FROM events newer WHERE newer.replaces=e.id)
   AND NOT EXISTS(SELECT 1 FROM glow_nodes n WHERE n.work=e.work AND n.proof=e.id)
   ORDER BY e.seq DESC LIMIT ? OFFSET ?`).all(work,limit,offset)
}
function compact(s){
  const {id,topic,state,proof,summary,applies,exception,next,details}=s
  return {id,topic,state,proof,...(state==='observed'?{summary,applies,exception,next,lesson:details.lesson}:{})}
}
export function milestoneHead(db,work){
  if(!exists(db))return
  const found=readPlan(db,'SELECT 1 FROM glow_nodes WHERE work=? LIMIT 1').get(work)
  if(!found){
    const [unfiled]=undecided(db,work)
    if(unfiled)return {unfiled,open:0,more:'milestone.list → pending'}
    return
  }
  const clock=windows()
  const [first]=stageRows(db,work,clock,isHead+' ORDER BY e.seq DESC LIMIT 1')
  const unresolved=openQuestions(db,work,clock)
  const [unfiled]=undecided(db,work)
  return {latest:first&&compact(first),open:unresolved.length,...(unresolved.length&&{oldest:unresolved[0]}),
    ...(unfiled&&{unfiled}),more:'milestone.list → recent / open / pending / requests / materials / history'}
}
function query(db,args){
  const {work,action,id,view='recent',offset=0,limit=8}=args,at=windows(),expected=lastSeq(db,work)
  check(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=32,'请按页查看，每页 1 至 32 项')
  check((!offset&&args.expected===undefined)||args.expected===expected,'这项工作已变化，请从第一页核对',409)
  if(action==='inspect'){
    check(typeof id==='string','请指定节点')
    const [s]=stageRows(db,work,at,'n.event=?',[id])
    check(s,'此工作里没有这个节点',404)
    return {work,expected,item:s,historyOnly:s.state!=='observed',
      original:'通过 open_record 查询本项与 proof。材料处置仅是建议，未移动文件。'}
  }
  let rows
  if(view==='materials')rows=retention(db,work,at).slice(offset,offset+limit+1)
  else if(view==='open')rows=openQuestions(db,work,at).slice(offset,offset+limit+1)
  else if(view==='pending')rows=undecided(db,work,limit+1,offset)
  else if(view==='requests'){
    const visible=closedRequests(db,work,at)
    const refs=validLinks(db,work,'resolve',at).filter(x=>visible.delete(x.ref))
    rows=refs.slice(offset,offset+limit+1).map(x=>({request:x.ref,stage:x.id}))
  }else{
    check(view==='recent'||view==='history','未知节点视图')
    rows=stageRows(db,work,at,(view==='recent'?isHead:'1')+' ORDER BY e.seq DESC LIMIT ? OFFSET ?',[limit+1,offset]).map(compact)
  }
  return {work,expected,view,...(view==='materials'&&{note:'review 仅为人工复核候选，须另验归属、引用、恢复和使用状态。此工具不会移动或删除文件。'}),items:rows.slice(0,limit),...(rows.length>limit&&{nextOffset:offset+limit})}
}
function verifyText(text,proof){
  const part=safeText(text,240,true)
  check(proof.body.includes(part),'请引用同工作核验证据正文的连续短句',409)
  return part
}
function objects(a,keys){
  if(a===undefined)return []
  check(Array.isArray(a)&&a.length<=32,'请按子任务分次结清')
  check(a.every(v=>v&&typeof v==='object'&&Object.keys(v).length===keys.length&&keys.every(k=>typeof v[k]==='string')),'条目字段不符')
  return a
}
function parse(db,a,clock){
  const proof=readPlan(db,`SELECT e.id,e.seq,e.source,e.kind,e.body FROM events e WHERE e.work=? AND e.id=? AND ${current()}`)
    .get(a.work,safeText(a.proof,40,true),...dates(clock))
  check(proof&&['evidence','done'].includes(proof.kind)&&proof.source&&proof.body&&!invalid(annotate(db,[proof],clock)[0]),
    '请提供同工作中有效、有出处的实测或交付记录',409)
  const quote=verifyText(a.quote,proof)
  const topic=safeText(a.topic,96,true),summary=safeText(a.summary,420,true),applies=safeText(a.applies,260,true)
  const exception=safeText(a.exception,260,true),lesson=safeText(a.lesson,320,true),next=safeText(a.next,280)
  const questions=objects(a.questions,['question','trigger']).map(x=>({
    question:safeText(x.question,200,true),trigger:safeText(x.trigger,180,true)
  }))
  const materials=objects(a.materials,['item','keep','reason']).map(x=>{
    check(['needed','recoverable','unsure'].includes(x.keep),'请区分复用、可复建及待查材料')
    return {item:safeText(x.item,155,true),keep:x.keep,reason:safeText(x.reason,180,true)}
  })
  const resolve=objects(a.resolve,['id','quote']).map(x=>({id:safeText(x.id,40,true),quote:verifyText(x.quote,proof)}))
  const answers=objects(a.answers,['id','quote','reason','verdict']).map(x=>{
    check(['keep','revise','reject','unresolved'].includes(x.verdict),'请说明证据是否改变前提')
    return {id:safeText(x.id,52,true),verdict:x.verdict,reason:safeText(x.reason,260,true),quote:verifyText(x.quote,proof)}
  })
  for(const batch of [resolve,answers,questions])check(new Set(batch.map(x=>x.id??x.question)).size===batch.length,'同一项请只提交一次')
  return {topic,proof:proof.id,summary,applies,exception,next,prior:safeText(a.previous,40)||null,source:proof.source,proofSeq:proof.seq,
    details:{lesson,quote,questions,materials,resolve,answers}}
}

function validateLinks(db,work,s,clock){
  const {resolve,answers}=s.details
  if(resolve.length){
    const candidates=ids(resolve.map(v=>v.id))
    const records=readPlan(db,`SELECT e.id FROM events e
       JOIN glow_points p ON p.event=e.id JOIN glow_limits l ON l.event=e.id
       WHERE e.work=? AND e.id IN (SELECT value FROM json_each(?)) AND p.lane='request'
       AND p.intent='request' AND e.seq<? AND ${current()}
       AND NOT EXISTS(SELECT 1 FROM glow_carry c WHERE c.event=e.id)
       AND NOT EXISTS(SELECT 1 FROM glow_unchecked u JOIN glow_checks c ON c.id=u.id
         JOIN json_each(c.receipt,'$.ranges') a WHERE u.work=e.work AND json_extract(a.value,'$[2]')=e.id)`)
       .all(work,candidates,s.proofSeq,...dates(clock))
    check(records.length===resolve.length&&annotations(db,records,clock).every(x=>!invalid(x)),
      '仅结清在证据之前、已核过原话、未置顶的有效临时请求。未解事项与用户限制保留。',409)
    check(!closedRequests(db,work,clock,resolve.map(x=>x.id)).size,'请先核对这项之前的结论',409)
  }
  if(answers.length){
    const pending=openQuestions(db,work,clock)
    for(const a of answers){
      check(pending.some(q=>q.id===a.id),'只能回应同一工作尚未结束的问题',409)
      check(readPlan(db,'SELECT 1 FROM events WHERE id=? AND work=? AND seq<?')
        .get(a.id.split(':')[0],work,s.proofSeq),'请用问题提出后新取得的证据',409)
    }
  }
}
function save(db,a,ctx){
  const {work,generation,phase,action}=a
  check(ctx.origin==='mcp'&&!ctx.child&&ctx.thread&&isCurrent(db,work,ctx,generation,phase),
    '仅本工作当前负责人可以核销或重开事项，请先核交接和阶段',403)
  const clock=windows()
  let s
  if(action==='reopen'){
    const id=safeText(a.id,40,true),why=safeText(a.reason,300,true)
    const [old]=stageRows(db,work,clock,'n.event=? AND n.proof IS NOT NULL',[id])
    check(old,'找不到该阶段原件',404)
    s={topic:old.topic,proof:null,prior:null,source:old.source,summary:why,details:{reopen:id}}
  }else s=parse(db,a,clock)
  const signature=digest(JSON.stringify([work,s]))
  const existing=readPlan(db,'SELECT event FROM glow_nodes WHERE work=? AND signature=?').get(work,signature)
  if(existing)return {work,id:existing.event,duplicate:true,expected:lastSeq(db,work),next:'inspect'}
  check(Number.isSafeInteger(a.expected)&&a.expected===lastSeq(db,work),'工作已变化，请先核对当版',409)
  if(action==='finish'){
    const prev=readPlan(db,`SELECT n.event AS id FROM glow_nodes n WHERE n.work=? AND n.topic=? AND ${isHead}`).get(work,s.topic)
    check((prev?.id??null)===s.prior,'同一主题已有阶段记录，请核对并带上 previous',409)
    validateLinks(db,work,s,clock)
  }else{
    check(!readPlan(db,"SELECT 1 FROM glow_node_links WHERE ref=? AND kind='reopen'").get(a.id),'此项已经重开',409)
  }
  const obj=remember(db,{work,kind:'progress',expected:a.expected,
     title:(action==='finish'?'阶段小结 · ':'重新核查 · ')+s.topic,body:s.summary,reason:s.exception,keep:s.applies,
     next:s.next,source:s.source,refs:[s.proof||s.details.reopen,...(s.prior?[s.prior]:[])]},'mcp')
  const id=obj.id
  db.prepare('INSERT INTO glow_nodes(event,work,phase,topic,prior,proof,signature,details) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,work,phase,s.topic,s.prior,s.proof,signature,JSON.stringify(s.details))
  const add=db.prepare('INSERT INTO glow_node_links(event,ref,kind) VALUES(?,?,?)')
  if(s.proof){
    db.prepare('INSERT INTO glow_basis(event,basis) VALUES(?,?)').run(id,s.proof)
    for(const v of s.details.resolve)add.run(id,v.id,'resolve')
    for(const v of s.details.answers)add.run(id,v.id,v.verdict==='unresolved'?'defer':'answered')
    for(const [i] of s.details.questions.entries())add.run(id,id+':'+(i+1),'open')
  }else add.run(id,s.details.reopen,'reopen')
  return {work,id,expected:obj.seq,closed:s.details.resolve?.length||0,
    questions:s.details.questions?.map((_,i)=>id+':'+(i+1))||[],changedFiles:false,
    note:'归纳只影响当前索引，未删除原件、授予权限、改变项目阶段或发布。'}
}
function isCurrent(db,work,ctx,generation,phase){
  const h=continuity(db,'inspect',{work,limit:1},ctx)
  return h.owner==='self'&&h.generation===generation&&h.phase===phase
}
export function milestone(db,args,ctx={}){
  check(args&&Object.keys(args).every(k=>Object.hasOwn(milestoneSchema.properties,k))&&
    milestoneSchema.properties.action.enum.includes(args.action),'请指定阶段操作')
  const {work,action}=args
  check(work!=='inbox'&&getWork(db,work).present,'请选在用工作')
  if(action==='list'||action==='inspect'){
    if(db.isTransaction)return query(db,args)
    db.exec('BEGIN')
    try{const answer=query(db,args);db.exec('COMMIT');return answer}
    catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
  }
  return tx(db,()=>save(db,args,ctx))
}

// This filter is deliberately only for a live default view. History and
// dated reconstruction continue to use the immutable original journal.
export function archivedNodes(db,work,keys){
  if(!keys.length||!exists(db))return []
  return readPlan(db,`SELECT n.event FROM glow_nodes n WHERE n.work=? AND n.event IN (SELECT value FROM json_each(?))
    AND (EXISTS(SELECT 1 FROM glow_nodes s WHERE s.prior=n.event)
     OR EXISTS(SELECT 1 FROM glow_node_links l WHERE l.ref=n.event AND l.kind='reopen'))`)
    .all(work,ids(keys)).map(x=>x.event)
}

// Resolve an explicit reference only. A similar phrase or two adjacent
// messages is not authority to import a previous plan.
export function linkedMilestones(db,work,refs){
  if(!refs?.length||!exists(db))return []
  const rows=stageRows(db,work,windows(),`n.proof IS NOT NULL AND n.event IN (SELECT value FROM json_each(?)) ORDER BY e.seq DESC`,[ids(refs)])
  return rows.map(s=>s.superseded||s.state!=='observed'?
    {id:s.id,state:'recheck',via:'milestone.inspect'}:
    {id:s.id,state:'reference',topic:s.topic,proposal:s.next,proof:s.proof})
}

function retention(db,work,clock){
  const items=new Map()
  const pending=new Set(openQuestions(db,work,clock).map(q=>q.id.split(':')[0]))
  const rows=stageRows(db,work,clock,'n.proof IS NOT NULL ORDER BY e.seq DESC')
  for(const node of rows){
    if(node.superseded&&!pending.has(node.id)&&node.state==='observed')continue
    for(const file of node.details.materials){
      if(!items.has(file.item))items.set(file.item,{item:file.item,status:'review',uses:[]})
      const item=items.get(file.item)
      if(file.keep==='needed')item.status='retain'
      else if(item.status!=='retain'&&(file.keep==='unsure'||node.state!=='observed'||pending.has(node.id)))item.status='hold'
      item.uses.push({id:node.id,topic:node.topic,reason:file.reason,state:node.state})
    }
  }
  return [...items.values()]
}
