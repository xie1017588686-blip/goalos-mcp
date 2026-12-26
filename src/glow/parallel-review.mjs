import {readSync} from 'node:fs'
import {check, digest, iso, tx, uid} from './store.mjs'
import {getWork, lastSeq, safeText} from './journal.mjs'
import {continuity} from './continuity.mjs'
import {annotate} from './points.mjs'
import {impacted} from './impacts.mjs'
import {lapsedSQL,limitClock} from './validity.mjs'
import {openMedia, primeMedia} from './media.mjs'

// This is an opt-in receipt book. The host must actually isolate the two
// contexts. Local file hashes cannot attest to authorship or unread messages.
const str=description=>({type:'string',description})
const int={type:'integer',minimum:0}
const fields=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const list=(items,maxItems)=>({type:'array',items,maxItems})
const decisions=['adopt','keep','return','pending']
const id=str('独审按顺序 R1 起，对稿另发现的问题用 D1 起')
const source={...int,minimum:1,description:'原件序号，从 1 开始'}
const quote=str('所指文件中的连续短引')
const reason=str('核实依据、处理理由或待查动作')
const pathField=str('项目开头的工作区相对路径，用 / 分隔。仅非敏感 Markdown、TXT 或 JSON')
const actions={
  start:['expected','question','sources'],
  inspect:[],
  recheck:['review','revision','expected','outside'],
  seal:['review','revision','role','lineage','unseen','cutoff','path','sha256'],
  compare:['review','revision','draftSha256','summary','items'],
  verify:['review','revision','path','sha256','summary','checks']
}
export const parallelReviewSchema=fields({
  work:str('工作 ID'),generation:int,phase:int,
  action:{type:'string',enum:Object.keys(actions),description:'start 仅重要判断。独立收两份 seal 后 compare，再 verify。inspect 查进度。新增其他范围用 recheck 逐项核实'},
  outside:list(fields({id:str('inspect 返回的新增范围记录 ID'),reason:str('核原件后说明与当前审阅无关的理由。有关则按新截至点重开')}),100),
  expected:int,question:str('同一原题，勿透露候选答案或疑点'),sources:list(pathField,16),
  request:str('start 如需重试，用同一个稳定编号，另开一轮请换编号'),
  basedOn:list(str('start 可列同一工作的关键事实或决定编号。纠正这些依据须重核'),8),
  review:str('start 返回的编号，inspect 省略则查本工作最近一次记录'),
  revision:{...int,description:'续办传当版。inspect 可与 review 同传回看旧版'},cutoff:str('分支回传的同一材料批次摘要'),
  role:{type:'string',enum:['author','reviewer']},lineage:str('真实分支回执的来源编号，不填人名或凭据'),
  unseen:{type:'boolean',description:'仅当分支明确已隔离且未看对方稿件才传 true'},
  path:pathField,sha256:str('分支回传或本次核验的文件字节 SHA-256，小写十六进制'),
  draftSha256:str('对照的主笔封版 SHA-256'),summary:str('独审无新发现时仍说明对稿、复验的实际检查'),
  items:list(fields({id,source,quote,supplement:list(fields({source,quote}),8),draftQuote:str('封版相关短引，遗漏可指相邻段落'),
    decision:{type:'string',enum:decisions},reason,finding:str('D 项必填，R 项沿用独审记录')},
    ['id','source','quote','draftQuote','decision','reason']),100),
  checks:list(fields({id,quote:str('修订版连续短引，采纳项请含相应改动'),reason}),100)
},['work','generation','phase','action'])

function shape(value,required,extra=[]){
  check(value&&typeof value==='object'&&!Array.isArray(value)&&
    required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>required.includes(k)||extra.includes(k)),
    '请只填写本步所需字段 '+required.join('、'))
}
function short(value,max=500){return safeText(value,max,true)}
function locator(work,value){
  const path=short(value,650), parts=path.split('/')
  check(parts.length>1&&parts[0]===(work.folder||work.project).split('/')[0]&&
    parts.every(p=>p&&!p.startsWith('.')&&!/[\\:%]/u.test(p)&&
      !/^(?:日志|会话记录|归档会话|AGENTS\.md|SKILL\.md|config|settings|profiles?|glow|auth|secrets?)(?:$|[.-])/iu.test(p))&&
    /\.(?:md|txt|json)$/i.test(path),'仅限本项目非敏感的普通原件',403)
  return path
}
function read(root,path,expected){
  const m=openMedia(root,path,{kind:/\.json$/i.test(path)?'report':'text',hash:true})
  try{
    check(m.size<=2*1024*1024,'请提供本次要核对的短材料',413)
    check(expected===undefined||m.sha256===expected,'原件或封版摘要不符，请核对版本',409)
    const data=Buffer.alloc(m.size)
    for(let offset=0;offset<data.length;){
      const n=readSync(m.fd,data,offset,data.length-offset,offset)
      check(n>0,'原件正在变化',409)
      offset+=n
    }
    check(digest(data)===m.sha256,'原件正在变化',409)
    const text=safeText(new TextDecoder('utf-8',{fatal:true}).decode(data),m.size,true)
    return {ref:{path,sha256:m.sha256},text}
  }finally{m.close()}
}
function byQuote(text,input){
  const excerpt=short(input,350)
  check(text.includes(excerpt),'短引不在指定版本中，请核对原文',409)
  return excerpt
}
function basis(sources,{source,quote}){
  check(Number.isInteger(source)&&source>0&&source<=sources.length,'请用原件序号，从 1 起')
  return {source,quote:byQuote(sources[source-1].text,quote)}
}
function reviewerNote(text,sources){
  let note
  try{note=JSON.parse(text)}catch{check(false,'独审请交 JSON，含 checked 和 findings')}
  shape(note,['checked','findings'])
  check(Array.isArray(note.findings)&&note.findings.length<=100,'findings 请用数组，无发现填 []')
  return {checked:short(note.checked,900),findings:note.findings.map((f,i)=>{
    shape(f,['finding','source','quote'])
    return {id:'R'+(i+1),finding:short(f.finding),...basis(sources,f)}
  })}
}
function seal(state,a,work,root,sources){
  check(['author','reviewer'].includes(a.role)&&!state.seals[a.role],'角色有误或该稿已封版',409)
  check(a.cutoff===state.cutoff&&a.unseen===true,'请核对共同材料批次和未看互稿的分支声明',409)
  const lineage=short(a.lineage,160)
  check(/^[a-z0-9_./:-]+$/i.test(lineage),'请用分支来源编号')
  const path=locator(work,a.path)
  const {text,ref}=read(root,path,short(a.sha256,64))
  check(!state.sources.some(s=>s.sha256===ref.sha256)&&Object.values(state.seals).every(s=>
    s.lineage.toLowerCase()!==lineage.toLowerCase()&&s.sha256!==ref.sha256),'材料、来源或回执重复',409)
  state.seals[a.role]={...ref,lineage,unseen:true,received:iso(),
    ...(a.role==='reviewer'&&reviewerNote(text,sources))}
}
function compare(state,a,sources,draft){
  check(a.draftSha256===state.seals.author.sha256,'请对照主笔封版',409)
  check(Array.isArray(a.items)&&a.items.length<=100,'对照项请用数组，无问题填 []')
  const previous=state.comparison?.items??state.seals.reviewer.findings
  const outstanding=new Map(previous.map(i=>[i.id,i]))
  const original=new Map(state.seals.reviewer.findings.map(i=>[i.id,i]))
  let next=1+previous.filter(i=>i.id.startsWith('D')).length
  const items=a.items.map(x=>{
    shape(x,['id','source','quote','draftQuote','decision','reason'],['finding','supplement'])
    const id=short(x.id,8), known=outstanding.get(id)
    if(!known)check(id==='D'+next++,'对照项重复或编号有误，请保留原项并按序追加 D 项')
    const anchor=original.get(id)??known
    const finding=anchor?.finding??short(x.finding)
    check(x.finding===undefined||x.finding===finding,'不能改写原发现')
    outstanding.delete(id)
    check(decisions.includes(x.decision),'每项请选择采纳、保留、退回或待查')
    const primary=basis(sources,x),draftQuote=byQuote(draft,x.draftQuote)
    check(!anchor||anchor.source===primary.source&&anchor.quote===primary.quote,
      '请保留该项原件序号和原始短引，补证另列 supplement',409)
    const supplement=x.supplement??[]
    check(Array.isArray(supplement)&&supplement.length<=8,'补证须列出原件序号和短引')
    return {id,finding,...primary,draftQuote,...(supplement.length&&{supplement:supplement.map(entry=>{
      shape(entry,['source','quote'])
      return basis(sources,entry)
    })}),
      decision:x.decision,reason:short(x.reason)}
  })
  check(!outstanding.size,'仍有遗漏的分歧，请逐项回应 '+[...outstanding.keys()].join('、'))
  state.comparison={draftSha256:a.draftSha256,summary:short(a.summary,900),items}
  delete state.verification
}
function verify(state,a,work,root,draft){
  const items=state.comparison?.items
  check(items&&!items.some(i=>['pending','return'].includes(i.decision)),'先对照成稿，退回或待查项补证后重新对照',409)
  const {ref,text}=read(root,locator(work,a.path),short(a.sha256,64))
  check(![...state.sources,state.seals.reviewer].some(i=>i.sha256===ref.sha256),'不能拿原件或独审记录作修订稿')
  check(!items.some(i=>i.decision==='adopt')||ref.sha256!==state.seals.author.sha256,'有采纳项，请核对另存的修订版',409)
  const missing=new Set(items.map(i=>i.id))
  check(Array.isArray(a.checks)&&a.checks.length===missing.size,'须逐一核对修订版与分歧，无问题填 []')
  const checks=a.checks.map(x=>{
    shape(x,['id','quote','reason'])
    check(missing.delete(x.id),'复核编号重复或有误')
    const quote=byQuote(text,x.quote),item=items.find(i=>i.id===x.id)
    if(item.decision==='adopt'){
      check(!draft.includes(quote),'采纳项请引含本项改动的修订段落，不能仅引原稿已有内容',409)
      // An omission may be fixed immediately beside an unchanged anchor.
      // A detached edit elsewhere does not locate that fix.
      check(!text.includes(item.draftQuote)||quote.includes(item.draftQuote)||quote.includes(item.quote),
        '原稿所指片段仍在。请连同相邻改动一起短引，或引修订中补入的原证据',409)
    }
    return {id:x.id,quote,reason:short(x.reason)}
  })
  state.verification={...ref,summary:short(a.summary,900),checks}
}

const boundary='这里只核对文件、短引和记录顺序。来源与未见互稿由分支报告，未认证身份、隔离程度或判断正确性。最终验收另行进行。'
function view(s,stale=false){
  const {seals,...common}=s
  const both=seals.author&&seals.reviewer
  const open=s.comparison?.items.filter(i=>['return','pending'].includes(i.decision)).map(i=>i.id)
  const status=stale?'stale':!both?'collecting':!s.comparison?'compare':open.length?'unresolved':
    s.verification?'awaiting_acceptance':'verify'
  // Never expose paths, hashes, issues or even the issue count for a lone seal.
  return {...common,status,received:Object.keys(seals),...(both&&{seals}),...(open&&{open}),
    ...(stale&&{next:'记录或原件有变，当版需重新核对。历史记录不可作当前验收依据。'}),
    ...(status==='collecting'&&{next:'两支仅收原题及同批原件，各自交来源编号、cutoff、未见互稿声明、路径与字节摘要。主笔交成稿，独审交 JSON {checked,findings:[{finding,source,quote}]}，无发现填 []。'}),
    boundary}
}

// Bind the cutoff to operative instructions, not unrelated journal traffic.
// Expiry, partial corrections and replacements also matter without a new goal.
function scope(db,work,at,expected){
  const rows=db.prepare(`SELECT e.id,e.seq,e.kind,p.intent FROM events e LEFT JOIN glow_points p ON p.event=e.id
    LEFT JOIN glow_limits l ON l.event=e.id
    WHERE e.work=? AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
      AND (p.lane IN ('goal','position','pause','request','keep')
        OR (p.event IS NULL AND e.kind IN ('goal','decision','change','reject','hold')))
      AND (l.event IS NULL OR NOT ${lapsedSQL()})
      AND NOT EXISTS (SELECT 1 FROM events n WHERE n.replaces=e.id AND n.effective<=? AND n.occurred<=? AND n.recorded<=?)
    ORDER BY e.seq`).all(work,at,at,at,...limitClock(at,at),at,at,at)
  // Existing directives cannot be waived. Unclassified additions, even to
  // other goals in this work, pause the round for explicit scope review.
  const baseline=rows.filter(r=>r.seq<=expected).map(({id})=>({id}))
  const added=rows.filter(r=>r.seq>expected).map(({id,kind,intent})=>({id,kind:intent||kind}))
  const active=new Set(baseline.map(r=>r.id))
  const impacts=impacted(db,work,{at,known:at}).filter(r=>active.has(r.id)).map(r=>[r.id,r.cause])
  return {stamp:digest(JSON.stringify([baseline,impacts])),added}
}
function currentBasis(db,s,at){
  if(!s.basedOn.length)return true
  const rows=db.prepare(`SELECT e.id FROM json_each(?) b JOIN events e ON e.id=b.value
    WHERE e.work=? AND e.kind NOT IN ('withdraw','idea') AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
      AND NOT EXISTS (SELECT 1 FROM events n WHERE n.replaces=e.id AND n.effective<=? AND n.occurred<=? AND n.recorded<=?)`)
    .all(JSON.stringify(s.basedOn),s.work,at,at,at,at,at,at)
  return rows.length===s.basedOn.length&&annotate(db,rows,{at,known:at}).every(r=>
    !r.needsReview&&!r.expired&&!r.overriddenBy&&!r.partialEdit&&r.interpretation?.lane!=='reference')
}
function start(db,work,root,a){
  check(Array.isArray(a.sources)&&a.sources.length>0&&a.sources.length<=16,'请指定一至十六份共同原件')
  const paths=a.sources.map(p=>locator(work,p))
  primeMedia(root,paths)
  const sources=paths.map(p=>read(root,p).ref)
  check(new Set(sources.map(s=>s.sha256)).size===sources.length,'共同原件有重复')
  const asOf=iso(),basedOn=a.basedOn??[]
  check(Array.isArray(basedOn)&&basedOn.length<=8&&new Set(basedOn).size===basedOn.length&&
    basedOn.every(id=>typeof id==='string'&&/^e_[a-f0-9]{32}$/.test(id)),'请仅列同工作有效的依据记录')
  const review=a.request===undefined?uid('pr'):'pr_'+digest(JSON.stringify([work.id,short(a.request,140)]))
  const batch={work:work.id,generation:a.generation,phase:a.phase,expected:a.expected,review,
    question:short(a.question,1200),sources,asOf,basedOn,scope:scope(db,work.id,asOf,a.expected).stamp}
  return {...batch,cutoff:digest(JSON.stringify(batch)),revision:0,seals:{}}
}
function snapshot(root,s,includeRevision){
  const refs=[...s.sources,...Object.values(s.seals)]
  if(includeRevision&&s.verification)refs.push(s.verification)
  primeMedia(root,refs.map(r=>r.path))
  const files=refs.map(r=>read(root,r.path,r.sha256))
  return {sources:files.slice(0,s.sources.length),
    draft:files.find(f=>f.ref.sha256===s.seals.author?.sha256)?.text}
}
function latest(db,work,a){
  const row=a.review===undefined?
    db.prepare('SELECT state FROM glow_parallel_review WHERE work=? ORDER BY rowid DESC LIMIT 1').get(work.id):
    db.prepare('SELECT state FROM glow_parallel_review WHERE work=? AND review=? ORDER BY revision DESC LIMIT 1')
      .get(work.id,short(a.review,80))
  check(row,'未找到本工作的对照记录',404)
  return JSON.parse(row.state)
}

// No migration, background worker, publication or event on the normal path.
// Each explicit transition appends a receipt and never overwrites an earlier
// decision. Original documents stay in the project; keep sealed files intact.
export function parallelReview(db,root,a,ctx){
  check(ctx.origin==='mcp'&&!ctx.child&&/^[0-9a-f]{24}$/.test(ctx.thread??''),'请由现任主控转交分支回执',403)
  check(typeof a.action==='string'&&Object.hasOwn(actions,a.action),'未知的对照操作')
  shape(a,[...parallelReviewSchema.required,...actions[a.action]],
    a.action==='start'?['basedOn','request']:a.action==='inspect'?['review','revision']:[])
  return tx(db,()=>{
    const work=getWork(db,a.work)
    check(work.present&&work.id!=='inbox'&&work.id===a.work,'请定位现行工作')
    const route=continuity(db,'inspect',{work:work.id,limit:1},ctx)
    check(route.owner==='self'&&route.phase===a.phase&&route.generation===a.generation,'请核对当前负责人和阶段',403)
    if(a.action==='start'){
      db.exec('CREATE TABLE IF NOT EXISTS glow_parallel_review(work TEXT NOT NULL REFERENCES works(id), review TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY(work,review,revision))')
    }else{
      check(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_parallel_review'").get(),'尚无对照记录',404)
    }
    const s=a.action==='start'?start(db,work,root,a):latest(db,work,a)
    if(a.action==='start'&&a.request!==undefined){
      const old=db.prepare('SELECT state FROM glow_parallel_review WHERE work=? AND review=? AND revision=1').get(work.id,s.review)
      if(old){
        const prior=JSON.parse(old.state)
        check(['generation','phase','question','sources','basedOn'].every(k=>
          JSON.stringify(prior[k])===JSON.stringify(s[k])),'重试的材料、范围或阶段有变，请使用新编号',409)
        return {review:s.review,repeated:true,next:'已开审。用 inspect 核对当前版本和收到的稿件。'}
      }
    }
    if(a.action==='start')check(lastSeq(db,work.id)===a.expected,'工作已更新，请先核对简报',409)
    if(a.action==='inspect'&&a.revision!==undefined){
      check(a.review&&Number.isSafeInteger(a.revision)&&a.revision>0&&a.revision<=s.revision,'请指定该轮的有效历史版本')
      if(a.revision<s.revision){
        const old=db.prepare('SELECT state FROM glow_parallel_review WHERE work=? AND review=? AND revision=?')
          .get(work.id,s.review,a.revision)
        check(old,'未找到旧版',404)
        return {...view(JSON.parse(old.state)),status:'historical',currentRevision:s.revision,next:'只读历史，未复查原件。续办先取当前版。'}
      }
    }
    const now=iso()
    const current=scope(db,s.work,now,s.expected)
    const changed=s.generation!==route.generation||s.phase!==route.phase||
      s.scope!==current.stamp||current.added.some(r=>['change','correction'].includes(r.kind))||!currentBasis(db,s,now)
    const pending=current.added.filter(r=>!s.outside?.some(entry=>entry.id===r.id))
    const recheck=db.prepare(`SELECT id FROM events WHERE work=? AND seq>? AND kind IN ('evidence','done','review')
      AND effective<=? AND occurred<=? ORDER BY seq DESC LIMIT 8`).all(s.work,s.expected,now,now).map(r=>r.id)
    const result=()=>{
      const pendingScope=pending.filter(r=>!s.outside?.some(entry=>entry.id===r.id))
      return {...view(s),...(recheck.length&&{recheck,notice:'另有证据或疑问，先核其影响。封版仍按原截至点。'}),
        ...(pendingScope.length&&{status:'recheck',pendingScope,currentExpected:lastSeq(db,s.work),
          next:'核新增原件。有关则按新截至点重开。确实无关才用 recheck，expected 取 currentExpected，outside 按 id 写明理由。'})}
    }
    if(a.action==='inspect'){
      if(changed)return view(s,true)
      try{snapshot(root,s,true)}catch{return view(s,true)}
      return result()
    }
    check(!changed,'负责人、阶段、范围或关键依据有变，请按新截至点重开',409)
    if(a.action!=='start'){
      check(a.revision===s.revision,'对照记录已更新，请先 inspect',409)
      check(!pending.length||a.action==='recheck','新增范围需先 inspect 核实，再决定是否重开',409)
      const {sources,draft}=snapshot(root,s,a.action==='recheck')
      if(a.action==='recheck'){
        check(lastSeq(db,s.work)===a.expected,'工作已更新，请先 inspect',409)
        const ids=new Set(pending.map(r=>r.id))
        check(ids.size&&Array.isArray(a.outside)&&a.outside.length>0&&a.outside.length<=100,
          '请只核对新增的范围，逐项说明理由')
        const reviewed=a.outside.map(entry=>{
          shape(entry,['id','reason'])
          check(ids.delete(entry.id),'不能忽略原有依据或重复处理')
          return {id:entry.id,reason:short(entry.reason)}
        })
        check(!ids.size||reviewed.length===100,'须逐项核清新增范围')
        s.outside=[...(s.outside??[]),...reviewed]
      }else if(a.action==='seal')seal(s,a,work,root,sources)
      else{
        check(s.seals.author&&s.seals.reviewer,'须先分别封存两份回执',409)
        if(a.action==='compare')compare(s,a,sources,draft)
        else verify(s,a,work,root,draft)
      }
    }
    s.revision++
    s.recorded=iso()
    db.prepare('INSERT INTO glow_parallel_review(work,review,revision,state) VALUES(?,?,?,?)')
      .run(s.work,s.review,s.revision,JSON.stringify(s))
    return result()
  })
}
