// Version-scoped contracts. The journal owns the observations. This ledger
// records who compared them and keeps experiments out of the release line.
import {check,iso,readPlan,tx,digest} from './store.mjs'
import {getWork,lastSeq,safeText} from './journal.mjs'
import {takeSnapshot} from './brief.mjs'
import {annotate} from './points.mjs'

const text=(description,maxLength=180)=>({type:'string',description,minLength:1,maxLength})
const one=(...values)=>({type:'string',enum:values})
const integer=minimum=>({type:'integer',minimum})
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const proof={...text('当前工作有出处的 evidence 编号',34),pattern:'^e_[a-f0-9]{32}$'}
const quote=text('证据正文中的连续短引')
const condition=text('复验条件和预期行为。复验时照录原条件，条件不同不能计入通过',320)
const test=object({proof,quote,condition,result:one('pass','fail','partial')})
const actions={
  check:[],list:['offset','limit','status'],versions:['offset','limit'],
  start:['lane'],add:['id','title','condition'],assess:['id','proof','quote','decision','reason','test'],
  replace:['id','proof','quote','reason','successor'],pause:['id','reason'],promote:[]
}
const writeFields=['version','revision','generation','phase','expected']
const statuses=['pending','gap','regressed','verified','replaced','recheck','paused']
export const capabilitySchema=object({
  work:text('工作编号',125),action:one(...Object.keys(actions)),
  version:text('本工作唯一的版本标识。写入必填，读取默认候选或在用版',80),
  revision:{...integer(0),description:'账本版本，首次 0。翻页带上首页 revision 和 expected'},
  expected:integer(0),generation:integer(1),phase:integer(1),lane:one('release','experiment'),
  id:text('本版能力编号，继承项保持原编号',80),title:text('接收者能做到什么'),
  condition,proof,quote,decision:one('unhandled','keep','reject','open'),
  reason:text('依据如何影响决定，或仍缺什么。替代时说明原能力由谁承接',320),
  test,successor:text('本版已验证的替代项编号',80),
  offset:integer(0),limit:{...integer(1),maximum:50},status:one(...statuses)
},['work','action'])
const installed=db=>readPlan(db,`SELECT count(*) n FROM sqlite_schema WHERE type='table'
  AND name IN ('glow_capability_versions','glow_capabilities','glow_capability_trials')`).get().n===3

export function ensureCapabilities(db){
  if(installed(db))return
  tx(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS glow_capability_versions(
      work TEXT NOT NULL REFERENCES works(id), version TEXT NOT NULL, lane TEXT NOT NULL,
      base TEXT, started TEXT NOT NULL, since INTEGER NOT NULL, created INTEGER NOT NULL,
      revision INTEGER NOT NULL, promoted INTEGER, PRIMARY KEY(work,version),
      FOREIGN KEY(work,base) REFERENCES glow_capability_versions(work,version)
    );
    CREATE INDEX IF NOT EXISTS glow_capability_revision ON glow_capability_versions(work,revision);
    CREATE TABLE IF NOT EXISTS glow_capabilities(
      work TEXT NOT NULL, version TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL,
      condition TEXT NOT NULL, baseline TEXT, report TEXT,
      PRIMARY KEY(work,version,id),
      FOREIGN KEY(work,version) REFERENCES glow_capability_versions(work,version)
    );
    CREATE TABLE IF NOT EXISTS glow_capability_trials(
      work TEXT NOT NULL, version TEXT NOT NULL, id TEXT NOT NULL, proof TEXT NOT NULL REFERENCES events(id),
      quote TEXT NOT NULL, condition TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(work,version,id,proof),
      FOREIGN KEY(work,version,id) REFERENCES glow_capabilities(work,version,id)
    );
    CREATE INDEX IF NOT EXISTS glow_capability_trial_proof ON glow_capability_trials(work,proof);`))
}

function validate(input,schema){
  check(input&&typeof input==='object'&&!Array.isArray(input)&&schema.required.every(k=>Object.hasOwn(input,k)),'请填写必要的能力和证据字段')
  const out={}
  for(const [k,v] of Object.entries(input)){
    check(Object.hasOwn(schema.properties,k),'能力核对字段无效')
    const spec=schema.properties[k]
    if(spec.type==='object')out[k]=validate(v,spec)
    else if(spec.enum){
      check(spec.enum.includes(v),'请核对能力操作、版本类别或核验结果')
      out[k]=v
    }else if(spec.type==='integer'){
      check(Number.isSafeInteger(v)&&v>=spec.minimum&&v<=(spec.maximum??Number.MAX_SAFE_INTEGER),'版本或页码无效')
      out[k]=v
    }else{
      const s=safeText(v,spec.maxLength,true)
      check(!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s)&&(!spec.pattern||new RegExp(spec.pattern).test(s)),'请给出单行内容和有效的原证据编号')
      out[k]=s
    }
  }
  return out
}
function inputOf(input){
  const a=validate(input,capabilitySchema)
  const read=['check','list','versions'].includes(a.action)
  const fields=actions[a.action]
  const scope=read?['revision','expected',...(a.action==='versions'?[]:['version'])]:writeFields
  const allowed=new Set(['work','action',...scope,...fields])
  check(Object.keys(a).every(k=>allowed.has(k)),'本操作不接受多余的字段')
  if(!read)check([...scope,...fields].every(k=>k==='test'||a[k]!==undefined),'写入须提供版本、简报时点、账本 revision 和本操作所需字段')
  if(a.offset)check(a.revision!==undefined&&a.expected!==undefined,'请带上首页 revision 和 expected 翻页')
  return {a,read}
}

// Only effective source-backed evidence can support a decision. Resolve
// dependencies in bounded batches, without imposing a total item limit.
function observations(db,work,ids){
  const rows=new Map(),at=iso()
  const query=readPlan(db,`SELECT e.id,e.seq,e.occurred,e.body,e.source FROM json_each(?) j JOIN events e ON e.id=j.value
    WHERE e.work=? AND e.kind='evidence' AND e.origin<>'hook' AND trim(e.source)<>'' AND trim(e.body)<>''
      AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
      AND NOT EXISTS(SELECT 1 FROM events n WHERE n.replaces=e.id AND n.effective<=? AND n.occurred<=? AND n.recorded<=?)`)
  const keys=[...new Set(ids)]
  for(let i=0;i<keys.length;i+=64){
    const found=query.all(JSON.stringify(keys.slice(i,i+64)),work,at,at,at,at,at,at)
    for(const r of annotate(db,found,{at,known:at})){
      if(!r.needsReview&&!r.expired&&!r.overriddenBy&&!r.partialEdit)rows.set(r.id,r)
    }
  }
  return rows
}
const evidenceIds=r=>r?.proof?[r.proof,...(r.test?[r.test.proof]:[])]:[]
const valid=(proofs,r)=>proofs.get(r.proof)?.body.includes(r.quote)
const fresh=(proofs,v,r)=>valid(proofs,r)&&proofs.get(r.proof).seq>v.since&&proofs.get(r.proof).occurred>=v.started
function statusOf(item,v,proofs){
  const r=item.report
  if(!r)return 'pending'
  if(r.paused)return 'paused'
  if(!valid(proofs,r)||r.test&&!fresh(proofs,v,r.test))return 'recheck'
  if(r.successor)return 'replaced'
  if(!r.test||r.test.condition!==item.condition)return 'gap'
  if(r.test.result==='fail'&&item.baseline)return 'regressed'
  return r.test.result==='pass'&&['keep','reject'].includes(r.decision)?'verified':'gap'
}
function itemsOf(db,work,v){
  if(!v)return []
  const rows=readPlan(db,`SELECT id,title,condition,baseline,report FROM glow_capabilities
    WHERE work=? AND version=? ORDER BY id`).all(work,v.version)
  const items=rows.map(({id,title,condition,baseline,report})=>({id,title,condition,
    ...(baseline&&{baseline}),...(report&&{report:JSON.parse(report)})}))
  const proofs=observations(db,work,items.flatMap(i=>evidenceIds(i.report)))
  const map=new Map()
  for(const i of items){
    i.status=statusOf(i,v,proofs)
    map.set(i.id,i)
  }
  // Only the comparison with an earlier pass depends on that pass. A new
  // independently passing trial stays usable after the old report is corrected.
  const failures=items.filter(i=>i.status==='regressed')
  if(failures.length){
    const previous=readPlan(db,`SELECT i.id,i.report,v.since,v.started FROM json_each(?) j
      JOIN glow_capabilities i ON i.work=? AND i.version=json_extract(j.value,'$.version') AND i.id=json_extract(j.value,'$.id')
      JOIN glow_capability_versions v ON v.work=i.work AND v.version=i.version`)
      .all(JSON.stringify(failures.map(i=>({version:i.baseline,id:i.id}))),work)
    const baseline=new Map(previous.map(row=>[row.id,{...row,report:JSON.parse(row.report)}]))
    const priorProofs=observations(db,work,[...baseline.values()].flatMap(row=>evidenceIds(row.report)))
    for(const item of failures){
      const prior=baseline.get(item.id)
      if(!prior||statusOf({...item,report:prior.report},prior,priorProofs)!=='verified'){
        item.status='recheck'
        item.baselineChanged=true
      }
    }
  }
  // A replacement must end in a live, tested contract. Never follow a chain
  // optimistically if a successor was paused or its evidence changed.
  for(const i of items)if(i.status==='replaced'&&map.get(i.report.successor)?.status!=='verified')i.status='recheck'
  return items
}
function indexOf(db,work){
  if(!installed(db))return {revision:0,experiments:0}
  const {revision,active,candidate,experiments}=readPlan(db,`SELECT coalesce(max(revision),0) revision,
    max(CASE WHEN promoted IS NOT NULL THEN created END) active,max(CASE WHEN lane='release' THEN created END) candidate,
    count(*) FILTER(WHERE lane='experiment') experiments FROM glow_capability_versions WHERE work=?`).get(work)
  const byCreation=readPlan(db,'SELECT version FROM glow_capability_versions WHERE work=? AND created=?')
  return {revision,experiments,...(active&&{active:byCreation.get(work,active).version}),
    ...(candidate&&candidate!==active&&{candidate:byCreation.get(work,candidate).version})}
}
function versionOf(db,work,version){
  if(!version)return
  const v=readPlan(db,'SELECT * FROM glow_capability_versions WHERE work=? AND version=?').get(work,version)
  check(v,'本工作没有这个能力版本',404)
  return v
}
function summarize(index,v,items){
  const counts={}
  for(const i of items)counts[i.status]=(counts[i.status]??0)+1
  const ready=!!v&&v.lane==='release'&&[index.active,index.candidate].includes(v.version)&&
    !!counts.verified&&items.length===counts.verified+(counts.replaced??0)
  return {...index,...(v&&{version:v.version,lane:v.lane}),total:items.length,counts,ready}
}
export function capabilityHead(db,work){
  return takeSnapshot(db,()=>{
    const index=indexOf(db,work)
    if(!index.revision)return
    const v=versionOf(db,work,index.candidate??index.active)
    const items=itemsOf(db,work,v)
    const summary=summarize(index,v,items)
    // Supply a few concrete reading targets, prioritizing lost behaviour over
    // merely untested additions. The full inventory stays in the paged view.
    const priority=['regressed','recheck','gap','pending','paused','verified','replaced']
    const focus=items.sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status)).slice(0,3)
      .map(i=>({id:i.id,title:i.title,status:i.status,...(i.baseline&&{baseline:i.baseline}),
        ...(i.report?.proof&&{proof:i.report.proof})}))
    return {...summary,...(focus.length&&{focus})}
  })
}
function page(a,rows){
  const offset=a.offset??0,limit=a.limit??12
  const items=rows.slice(offset,offset+limit)
  return {items,matched:rows.length,...(offset+limit<rows.length&&{nextOffset:offset+limit})}
}
function readView(db,a,index,expected){
  const {work}=a
  if(a.action==='versions'){
    const versions=index.revision?readPlan(db,'SELECT version,lane,base,started FROM glow_capability_versions WHERE work=? ORDER BY created DESC').all(work):[]
    return {work,expected,...index,...page(a,versions)}
  }
  const v=versionOf(db,work,a.version??index.candidate??index.active)
  const items=itemsOf(db,work,v)
  const summary={work,expected,...summarize(index,v,items),...(v?.base&&{base:v.base})}
  if(a.action==='list')return {...summary,...page(a,items.filter(i=>!a.status||a.status===i.status))}
  return {...summary,note:'只核登记范围的证据链。实测是否可信、取舍是否合理及是否已实际部署，需另核原件。'}
}

// Experiments start from the active contracts when available. A new candidate
// inherits even unresolved obligations from an unfinished release. Test results
// never follow a contract into a different build.
function start(db,a,index,next){
  const {work,version,lane}=a
  check(!readPlan(db,'SELECT 1 FROM glow_capability_versions WHERE work=? AND version=?').get(work,version),'版本已存在，请沿用原版或使用新编号',409)
  const base=(lane==='experiment'?index.active:null)??index.candidate??index.active??null
  const prior=versionOf(db,work,base)
  const items=itemsOf(db,work,prior)
  db.prepare(`INSERT INTO glow_capability_versions(work,version,lane,base,started,since,created,revision)
    VALUES(?,?,?,?,?,?,?,?)`).run(work,version,lane,base,iso(),a.expected,next,next)
  const insert=db.prepare('INSERT INTO glow_capabilities(work,version,id,title,condition,baseline,report) VALUES(?,?,?,?,?,?,?)')
  for(const item of items){
    const baseline=item.status==='verified'?base:item.baseline??null
    // An explicit mapping stays visible. The new successor still needs its
    // own fresh trial. A changed mapping observation invalidates the mapping.
    const mapping=item.report?.successor?JSON.stringify(item.report):null
    insert.run(work,version,item.id,item.title,item.condition,baseline,mapping)
  }
}
function assess(db,a,v){
  const {work,version,id,proof,quote,reason,decision,test,successor}=a
  if(a.action==='pause'){
    check(v.lane==='experiment','临时停用只限实验版')
    return {paused:true,reason}
  }
  const proofs=observations(db,work,evidenceIds(a))
  check(valid(proofs,a),'请提供本工作当前有出处的 evidence 及其正文连续短引',409)
  if(successor){
    check(id!==successor&&fresh(proofs,v,a),'请给出不同的承接项及本版开始后核过的替代证据')
    const items=itemsOf(db,work,v)
    check(items.find(i=>i.id===successor)?.status==='verified'&&!items.some(i=>i.report?.successor===id),
      '承接项须在本版独立通过。请把旧映射直接指向新承接项，不能接成链或环',409)
    return {proof,quote,reason,successor}
  }
  if(test){
    check(fresh(proofs,v,test),'请引用本版开始后实际发生并记录的同工作实测，附原文短引',409)
    const observation=proofs.get(test.proof)
    const duplicate=readPlan(db,`SELECT 1 FROM events WHERE work=? AND source=? AND body=?
      AND kind IN ('evidence','done') AND seq<? LIMIT 1`).get(work,observation.source,observation.body,observation.seq)
    check(!duplicate,'同源同文的旧报告无法证明另一次实测，请另记可区分的原件',409)
    // log_study receipts include the structured comparison. If present it
    // must match the selected build, case and observed outcome.
    const saved=readPlan(db,'SELECT v FROM meta WHERE k=?').get('study-proof:'+test.proof)
    if(saved){
      const study=JSON.parse(saved.v)
      const row=study.checks?.find(c=>c.id===id)
      check(study.work===work&&study.candidate===version&&row&&test.result===(row.after?'pass':'fail'),
        '实测与原 study 的工作、候选版、项目或结果不一致',409)
    }
    // Keep trial bindings even if an interim decision has no test attached.
    // A later failure cannot be erased by resubmitting an older passing row.
    const used=readPlan(db,'SELECT * FROM glow_capability_trials WHERE work=? AND proof=?').all(work,test.proof)
    check(used.every(row=>row.version===version&&(row.id===id?
      row.condition===test.condition&&row.result===test.result&&row.quote===test.quote:
      saved||row.quote!==test.quote)),'不能改变同一实测的版本、条件或结果，也不能用同一句代替另一项实测',409)
    const later=readPlan(db,`SELECT 1 FROM glow_capability_trials t JOIN events e ON e.id=t.proof
      WHERE t.work=? AND t.version=? AND t.id=? AND (e.seq>? OR e.occurred>?) LIMIT 1`)
      .get(work,version,id,observation.seq,observation.occurred)
    check(!later,'已有后续实测，不能用旧结果覆盖',409)
    if(!used.some(row=>row.id===id))
      db.prepare('INSERT INTO glow_capability_trials VALUES(?,?,?,?,?,?,?)').run(work,version,id,test.proof,test.quote,test.condition,test.result)
  }
  return {proof,quote,decision,reason,...(test&&{test})}
}
function write(db,a,index){
  const {work,version,action,id}=a
  const next=index.revision+1
  if(action==='start')return start(db,a,index,next)
  const v=versionOf(db,work,version)
  check(v.lane==='experiment'||version===index.candidate,'在用和历史版本只读，请另开候选或实验',409)
  if(action==='promote'){
    check(summarize(index,v,itemsOf(db,work,v)).ready,'仅当前候选的全部登记项有有效证据后可转为在用基线',409)
    db.prepare('UPDATE glow_capability_versions SET promoted=?,revision=? WHERE work=? AND version=?').run(next,next,work,version)
    return
  }
  const item=readPlan(db,'SELECT 1 FROM glow_capabilities WHERE work=? AND version=? AND id=?').get(work,version,id)
  if(action==='add'){
    check(!item,'本版已有此编号，请直接核验。改变承诺请另加一项并说明承接关系',409)
    db.prepare('INSERT INTO glow_capabilities(work,version,id,title,condition) VALUES(?,?,?,?,?)').run(work,version,id,a.title,a.condition)
  }else{
    check(item,'请先登记本版需要验证的能力',404)
    const report=assess(db,a,v)
    db.prepare('UPDATE glow_capabilities SET report=? WHERE work=? AND version=? AND id=?').run(JSON.stringify(report),work,version,id)
  }
  db.prepare('UPDATE glow_capability_versions SET revision=? WHERE work=? AND version=?').run(next,work,version)
}

export function capability(db,args,ctx={}){
  const {a,read}=inputOf(args)
  const {work}=a
  return (read?takeSnapshot:tx)(db,()=>{
    const w=getWork(db,work)
    check(w.present&&work!=='inbox'&&(!w.parent||getWork(db,w.parent).present),'请核对当前工作及所属项目',409)
    if(!read){
      check(ctx.origin==='mcp'&&!ctx.child&&typeof ctx.thread==='string'&&/^[a-f0-9]{24}$/.test(ctx.thread),'仅当前负责人可登记能力',403)
      const owner=readPlan(db,'SELECT owner,generation,phase FROM continuity_state WHERE work=?').get(work)
      check(owner?.owner===ctx.thread,'仅当前负责人可登记能力',403)
      check(owner.generation===a.generation&&owner.phase===a.phase,'负责人或阶段已变，请重读简报',409)
      ensureCapabilities(db)
    }
    const index=indexOf(db,work),expected=lastSeq(db,work)
    check((a.revision===undefined||a.revision===index.revision)&&(a.expected===undefined||a.expected===expected),
      '账本或工作已变化，请重读简报和能力清单',409)
    if(read)return readView(db,a,index,expected)
    write(db,a,index)
    return {work,version:a.version,action:a.action,...(a.id&&{id:a.id}),revision:index.revision+1,expected}
  })
}

// The journal keeps its old wire format. A product assertion is a separate
// versioned receipt; a normal piece of work never upgrades the whole product.
export function ensureAcceptance(db){
  if(readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_acceptance'").get())return
  db.exec(`CREATE TABLE IF NOT EXISTS glow_acceptance(
    event TEXT PRIMARY KEY REFERENCES events(id),work TEXT NOT NULL REFERENCES works(id),
    version TEXT NOT NULL,revision INTEGER NOT NULL,featureStamp TEXT NOT NULL,
    FOREIGN KEY(work,version) REFERENCES glow_capability_versions(work,version))`)
}
function receiptStamp(db,work,v){
  // Report content is immutable for a promoted version. Ignore unrelated
  // experiments, version numbers of other work, and promotion itself.
  const rows=readPlan(db,'SELECT id,title,condition,report FROM glow_capabilities WHERE work=? AND version=? ORDER BY id').all(work,v)
  return digest(JSON.stringify(rows))
}
export function acceptProduct(db,args,ctx,write){
  return tx(db,()=>{
    const {capabilityVersion:target,...input}=args
    const work=input.work
    check(target&&input.kind==='done'&&input.audience==='result','请用整版交付核对已登记能力')
    const report=capability(db,{action:'check',work,version:target},ctx)
    check(report.ready&&report.version===target,'仍有能力未核实，或该版仅为实验。请查看 capability.check，专项进展单列。',409)
    const result=write(input),value=receiptStamp(db,work,target)
    const prev=readPlan(db,'SELECT * FROM glow_acceptance WHERE event=?').get(result.id)
    if(result.duplicate)check(prev&&prev.work===work&&prev.version===target&&prev.featureStamp===value,
      '同一交件不能转记为新版本，请单独核验',409)
    else db.prepare('INSERT INTO glow_acceptance VALUES(?,?,?,?,?)').run(result.id,work,target,report.revision,value)
    return {...result,validated:{version:target,revision:prev?.revision??report.revision}}
  })
}
export function acceptance(db,event){
  const rec=readPlan(db,'SELECT * FROM glow_acceptance WHERE event=?').get(event)
  if(!rec)return
  const {work,version,revision,featureStamp}=rec
  const check=capability(db,{work,action:'check',version})
  return {version,revision,scope:'registered',current:check.ready&&featureStamp===receiptStamp(db,work,version),
    note:'记录的是交件时的核对。当前依据、正式启用及实际结果分开查。'}
}
