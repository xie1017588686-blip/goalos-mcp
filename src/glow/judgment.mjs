// Record short, observable bets and their outcomes. No transcripts, implicit
// permissions, keyword interpretation, or background model. One live question
// belongs to a work phase; old answers stay addressable in the journal.
import {check,digest,iso,readPlan,tx} from './store.mjs'
import {getWork,lastSeq,safeText} from './journal.mjs'
import {annotate,recordWithBasis} from './points.mjs'
import {continuity} from './continuity.mjs'
import {lapsedSQL,limitClock} from './validity.mjs'
import {changedReferencesSince} from './reliance.mjs'
import {decisionStages} from './stages.mjs'
import {projectPurpose} from './project-purpose.mjs'
import {contrastSchema,assessmentSchema,resultsSchema,contrastOf,assessmentOf,resultsOf,
  evidenceIds,assess,reviewResult} from './decision-evidence.mjs'

const str=description=>({type:'string',description})
const choice=(...values)=>({type:'string',enum:values})
const positive={type:'integer',minimum:1}
const premise={
  purposeReview:{type:'object',additionalProperties:false,required:['revision','scope','miss','test'],
    description:'有项目目的参考时核对当前动作覆盖哪一部分。原文只是资料，不产生授权。',
    properties:{revision:str('brief.projectPurpose.revision'),
      scope:choice('serves','subtask','different'),
      miss:str('即使这步成功，接收者还可能缺什么？若当前目的另有明确限定，写明区别。'),
      test:str('哪一项实物或证据能看出这个差别？')}},
  stage:choice(...decisionStages),
  aim:str('最终由谁用它完成什么，如何观察到？'),
  contrast:{...contrastSchema,description:'重要分歧先写另一解释和可辨别的结果。采用后带证据的 resolve 需附 assessment。'},
  candidate:str('当前首选的下一步，尚未授权'),
  assumption:str('如果不成立就不值得这样做的关键前提'),
  alternative:str('从原目标独立提出的另一条路，可省去这一步'),
  probe:str('最小查证动作，先查外部原件或接收端'),
  switchWhen:str('看见什么不同结果就改变安排'),
  basedOn:{type:'array',minItems:1,maxItems:6,items:str('同工作现行目标、要求或有出处的观测编号。仅相关用普通引用。')}
}
const outcome={
  assessment:{...assessmentSchema,description:'依据原件判别两种解释，说明只是观察、部分交付还是已使用。转述或未能区分时填 open。'},
  verdict:choice('keep','change','stop','open'),
  finding:str('可核对的观察或缺口。不存推理过程'),
  proof:str('本阶段已有且有出处的 evidence 或 done 记录编号。新查证用 observation。'),
  observation:{type:'object',additionalProperties:false,required:['source','body'],
    description:'已实际核查的新观察，与 proof 互斥。open 带观察时需附 assessment。review 仅用判断后的实测。',
    properties:{source:{...str('原件定位，例如公开网址、文件位置或正式工单号'),maxLength:460},
      body:{...str('实际看到的结果，简短写作事实'),maxLength:320}}},
  reuse:str('观察发生在提议前，或材料在前次待核前已登记时，说明为何现在仍适用。补录请保留已知的发生时间'),
  next:str('改变后实际下一步，待核时仅给查证动作。保留与停止不用填')
}
const review={results:resultsSchema,proof:outcome.proof,observation:outcome.observation}
const common={work:str('工作编号'),expected:{type:'integer',minimum:0},generation:positive,phase:positive,
  request:str('重试沿用同一英文短编号'),action:choice('propose','resolve','review')}
export const weighArgs={...common,prior:str('已存在时必填，取 brief.judgment.id'),...premise,...outcome,...review}
export const weighRequired=Object.keys(common)
const eventId=/^e_[a-f0-9]{32}$/
const proofHelp='请引用真实记录编号。proof 只填本阶段有出处的 evidence 或 done 编号。刚查的新观察请把原件定位填 observation.source，实际结果填 observation.body。'
const label={propose:'查证方向',open:'仍缺依据',keep:'保留方案',change:'改用另一条路',stop:'停止这项投入',reviewed:'按使用结果复核'}
const tableExists=db=>!!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='glow_judgments'").get()
function setup(db){
  if(tableExists(db))return
  db.exec(`CREATE TABLE glow_judgments(
    event TEXT PRIMARY KEY REFERENCES events(id), seq INTEGER NOT NULL UNIQUE,
    work TEXT NOT NULL REFERENCES works(id), phase INTEGER NOT NULL, generation INTEGER NOT NULL,
    prior TEXT REFERENCES glow_judgments(event), payload TEXT NOT NULL, fingerprint TEXT NOT NULL);
    CREATE INDEX glow_judgments_head ON glow_judgments(work,phase,seq DESC)`)
}
function latest(db,work,phase){
  if(!tableExists(db))return
  return readPlan(db,'SELECT * FROM glow_judgments WHERE work=? AND phase=? ORDER BY seq DESC LIMIT 1').get(work,phase)
}
function scope(db,head){
  // Check journal replacement as well as transitive/partial corrections,
  // including updates recorded by an older client.
  const at=iso()
  const [tag]=annotate(db,[{id:head.event}],{at,known:at})
  const later=readPlan(db,'SELECT id FROM events WHERE replaces=? AND occurred<=? AND effective<=? AND recorded<=? LIMIT 1').get(head.event,at,at,at)
  if(later)return [{before:head.event,after:later.id}]
  if(tag.needsReview)return tag.changedBasis
  return null
}
// A later instruction without an explicit dependency does not cancel an
// earlier conclusion. Leave it discoverable but stop recommending it as-is.
function reconsider(db,h,entry){
  const now=iso()
  // A summary filed as a goal by an earlier client is still searchable.
  // Existing verdicts based on it need the same review as a new proposal.
  if(entry.basedOn?.length){
    const prior=readPlan(db,"SELECT e.id FROM json_each(?) j JOIN events e ON e.id=j.value LEFT JOIN glow_points p ON p.event=e.id "+
      "WHERE e.work=? AND e.kind='goal' AND e.origin<>'ui' AND p.event IS NULL LIMIT 1").get(JSON.stringify(entry.basedOn),h.work)
    if(prior)return {reviewGoal:prior.id,why:'判断使用了未关联原话的目标。先核原件和现行委托。'}
  }
  // Read legacy assessments through the same time boundary as new writes.
  // A receipt may have been filed after the trial or after a phase change.
  if(entry.proof){
    const observed=readPlan(db,'SELECT occurred,recorded FROM events WHERE id=?').get(entry.proof)
    const since=h.phase>1?phaseStart(db,h.work,h.phase):null
    if(!observed||h.phase>1&&(!since||observed.occurred<since||observed.recorded<since))
      return {reviewProof:entry.proof,why:'实测不在当前阶段，需本阶段复查'}
    if(entry.verdict!=='reviewed'&&!entry.reuse&&observed.occurred!==observed.recorded){
      const proposal=originalProposal(db,h.prior)
      if(!proposal||observed.occurred<proposal.recorded)
        return {reviewProof:entry.proof,why:'观察早于提议，后补的记录需复核适用条件'}
    }
  }
  const rows=readPlan(db,`SELECT e.id FROM events e LEFT JOIN glow_points p ON p.event=e.id
    LEFT JOIN glow_frames f ON f.event=e.id LEFT JOIN glow_limits l ON l.event=e.id
    WHERE e.work=? AND (e.seq>? OR e.effective>(SELECT recorded FROM events WHERE id=?))
    AND (p.lane IN ('goal','position','pause','request','keep') OR f.phase=?
      OR (p.event IS NULL AND (e.kind IN ('decision','reject','change','hold') OR (e.kind='goal' AND e.origin='ui'))))
    AND (l.event IS NULL OR NOT ${lapsedSQL()})
    AND e.effective<=? AND e.occurred<=? AND e.recorded<=? AND NOT EXISTS
    (SELECT 1 FROM events x WHERE x.replaces=e.id AND x.effective<=? AND x.occurred<=? AND x.recorded<=?)
    ORDER BY e.seq DESC LIMIT 8`).all(h.work,h.seq,h.event,h.phase,...limitClock(now,now),now,now,now,now,now,now)
  const newer=annotate(db,rows,{at:now,known:now}).find(a=>!a.expired&&!a.overriddenBy)
  if(newer)return {newer:newer.id}
  const ids=evidenceIds(entry)
  const sources=readPlan(db,'SELECT id,kind,refs,replaces FROM events WHERE id IN ('+ids.map(()=>'?').join(',')+')').all(...ids)
  if(!sources.some(s=>s.refs&&s.refs!=='[]'))return null
  const at=readPlan(db,'SELECT recorded FROM events WHERE id=?').get(h.event).recorded
  return changedReferencesSince(db,sources,at,h.seq)
}
function view(db,h){
  const entry=JSON.parse(h.payload),changed=scope(db,h)
  const base={id:h.event,stage:entry.stage,aim:entry.aim,origin:'assistant',...(h.prior&&{prior:h.prior})}
  if(changed)return {...base,status:'recheck',changedBasis:changed,
    note:'原判断的依据有变，先核改动和没有变的部分。查原件后用 prior 重新提议。'}
  const after=reconsider(db,h,entry)
  if(after)return {...base,status:'check-scope',...after,note:'另有交代或相关材料变化。核清影响再沿用，尚未判错。旧判断可按 id 回看。'}
  const {verdict='propose',candidate,...rest}=entry
  if(verdict==='reviewed')return {...base,...rest,status:'reviewed',
    note:'只复核 results 所列项，原选择见 reviewOf。短引只核对出处，未证明判断正确，也未改变用户决定或授权。'}
  const selected=verdict==='keep'?candidate:verdict==='change'?entry.next:undefined
  const pending=verdict==='propose'||verdict==='open'
  return {...base,...rest,status:verdict,candidate,...(selected&&{selected}),
    note:pending?'先做最小查证。候选及备选均未定，更不代表授权。':
      entry.assessment?'只据当时核到的范围作选择。实际使用效果要另查，观察和部分交付不等于完成。':
      verdict==='stop'?'此项投入已经放下，理由保留备查。':'助手根据当时证据作的选择。继续前核实当前目标、授权与实际后果。'}
}
export function currentJudgment(db,work,phase){
  const head=latest(db,work,phase)
  return head?view(db,head):null
}
export function attachJudgment(db,page){
  const head=latest(db,page.work.id,page.handoff.phase)
  if(!head)return
  page.judgment=view(db,head)
  // Sequence establishes order, not scope. An optional investment should
  // never erase a separate, still-live delivery in the same work phase.
  if(!page.nextSource&&!page.reading?.next&&!page.checkpoint?.nextTest)return
  const context=readPlan(db,`WITH RECURSIVE links(id) AS (
    SELECT basis FROM glow_basis WHERE event=?
    UNION SELECT b.basis FROM glow_basis b JOIN links l ON b.event=l.id)
    SELECT e.id,e.seq,EXISTS(SELECT 1 FROM links l WHERE l.id=e.id) AS used
      FROM events e WHERE e.id IN (?,?,?)`)
    .all(head.event,page.nextSource?.id??null,page.reading?.id??null,page.checkpoint?.id??null)
  const earlier=new Map(context.filter(r=>r.seq<=head.seq).map(r=>[r.id,!!r.used]))
  const included=earlier.get(page.reading?.id)
  const checkpoint=earlier.has(page.checkpoint?.id)&&(included||earlier.get(page.checkpoint?.id))
  if(earlier.get(page.nextSource?.id)||(page.nextSource?.type==='follow-up'&&checkpoint)){
    delete page.next
    delete page.nextSource
  }else if(earlier.has(page.nextSource?.id)){
    page.nextSource.reviewAlongside=head.event
  }
  if(included)delete page.reading.next
  if(checkpoint)delete page.checkpoint.nextTest
}
// Only a compact question for the actual transition. The program never
// classifies the user's phrasing or chooses what is worth doing.
const questions=Object.freeze({
  invest:'即使把钱或时间花出去，哪项真实结果会改变？先核现有条件的瓶颈、免费办法和授权。',
  choose:'核 brief.goalFocus。谁要做成什么？能省这步吗？看哪项能区分另一解释，旧事转述另核。',
  learn:'除了主线，谁用另一种办法已解决此事？查原件和反例，别把重复转述当多份证据。',
  create:'开始制作前，哪项结果能证明这一步值得？需要投入时先做现有条件能完成的验证。',
  verify:'从真实起点试用，保住正常项。按结果分开核对前提、选择和实际效果。',
  deliver:'核版本和发布范围。对方已能做完哪一步？只观察到或只交付一部分，就说明还缺什么。'
})
export function stepCue(page,stage){
  if(!Object.hasOwn(questions,stage)||page.ambiguous||page.threadWork||page.work?.id==='inbox')return
  const status=page.judgment?.status
  if(status==='recheck'||status==='check-scope')return '先看 brief.judgment 的变更，旧方案不自动续做。'
  if(status==='propose'||status==='open')return page.judgment.contrast?
    '按 brief.judgment.contrast 核实预期。旧事查适用性，只有转述或无法区分就待核。':
    '先看 brief.judgment 的查证动作，核实后再定下一步。'
  if(status==='reviewed'&&stage==='choose')return '先核最终用途和 brief.judgment.results，只改实测推翻的部分。'
  if(['keep','change','stop'].includes(status)&&stage==='verify')
    return '对照原题和后来使用结果，用 weigh_step 的 review 分别核前提、选择与效果。'
  return questions[stage]
}
export function pastJudgment(db,event){
  if(!tableExists(db))return
  const h=readPlan(db,'SELECT * FROM glow_judgments WHERE event=?').get(event)
  if(!h)return
  return {phase:h.phase,...JSON.parse(h.payload),...(h.prior&&{prior:h.prior}),
    note:'当时的助手判断，不表示现行选择或许可。请用 brief 核当前工作。'}
}
export function pendingIntervention(db,thread,root){
  if(!/^[a-f0-9]{24}$/.test(thread??'')||!tableExists(db))return null
  const s=readPlan(db,'SELECT c.work,c.phase FROM threads t JOIN continuity_state c ON c.work=t.work JOIN works w ON w.id=t.work WHERE t.id=? AND c.owner=? AND w.present=1').get(thread,thread)
  if(!s)return null
  const head=latest(db,s.work,s.phase)
  if(!head)return null
  if(scope(db,head))return {work:s.work,id:head.event}
  // Only flag a *verified different* revision. An absent file or a newly
  // opted-in project can ask for a review in brief without blocking the host.
  const revision=JSON.parse(head.payload).purposeReview?.revision
  const current=revision&&root&&projectPurpose(db,root,s.work)
  return current&&current.revision!==revision?{work:s.work,id:head.event}:null
}
function phaseStart(db,work,phase){
  return readPlan(db,"SELECT occurred FROM continuity_actions WHERE work=? AND kind='phase' AND phase=? ORDER BY seq DESC LIMIT 1")
    .get(work,phase)?.occurred
}
function fact(db,work,id,phase,proof=false){
  check(typeof id==='string'&&eventId.test(id),'请引用真实记录编号')
  const now=iso()
  const row=readPlan(db,`SELECT e.id,e.kind,e.seq,e.recorded,e.occurred,e.source,e.origin,p.intent,f.phase AS planPhase,o.phase AS resultPhase,o.proof
    FROM events e LEFT JOIN glow_points p ON p.event=e.id LEFT JOIN glow_frames f ON f.event=e.id
    LEFT JOIN glow_outputs o ON o.event=e.id WHERE e.work=? AND e.id=? AND e.effective<=? AND e.occurred<=? AND e.recorded<=?
    AND NOT EXISTS(SELECT 1 FROM events r WHERE r.replaces=e.id AND r.effective<=? AND r.occurred<=? AND r.recorded<=?)`)
    .get(work,id,now,now,now,now,now,now)
  check(row,proof?'原件已更改或不在这项工作中，先核对。已有证据填当前记录编号，新查证用 observation。':
    '原件已更改或不在这项工作中，先核对',409)
  const observable=['evidence','done'].includes(row.kind)&&!!(row.source||(!proof||row.kind==='done')&&row.proof)
  check(row.kind!=='goal'||row.intent||row.origin==='ui','旧目标未关联原话。先核现行委托或有出处的实际观察，不能直接当作依据。',409)
  const goal=['goal','decision','change','request','keep','correction','reject','hold'].includes(row.intent)
    ||(row.kind==='goal'&&row.origin==='ui')||row.planPhase===phase
  const noSource='需要有出处的实测或现行要求，不能将猜测当证据。'
  check(row.origin!=='hook'&&(observable||(!proof&&goal)),noSource+(proof?
    '新查证用 observation.source 和 observation.body。已有证据缺出处时，请核对原件后用 remember 的 source 记录。':''))
  check((row.resultPhase??phase)===phase&&(row.planPhase??phase)===phase,'请在当前阶段重新核对原件',409)
  // A phase stamped at write time is not the phase when a backfill happened.
  // Proposal premises can still use applicable background from earlier stages.
  if(proof&&phase>1){
    const start=phaseStart(db,work,phase)
    check(start&&row.occurred>=start&&row.recorded>=start,'请在当前阶段重新核对原件。新查证填 observation.source 和 observation.body。',409)
  }
  return row
}
function originalProposal(db,id){
  return readPlan(db,`WITH RECURSIVE chain(event,prior,verdict) AS (
    SELECT event,prior,json_extract(payload,'$.verdict') FROM glow_judgments WHERE event=?
    UNION ALL
    SELECT j.event,j.prior,json_extract(j.payload,'$.verdict') FROM glow_judgments j
    JOIN chain c ON c.prior=j.event WHERE c.verdict='open'
  ) SELECT e.seq,e.recorded FROM chain c JOIN events e ON e.id=c.event WHERE c.verdict IS NULL`).get(id)
}
const line=(v,n=220)=>{
  const s=safeText(v,n,true)
  check(!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s),'只保留一行简短事实')
  return s
}
function hasPrivateURL(url){
  const privateKey=key=>/(?:token|password|secret|signature|credential|apikey|auth|session(?:id)?|jwt|sig)$/i.test(key.replace(/[-_.]/g,''))
  return Boolean(url.username||url.password||
    [...url.searchParams.keys(),...new URLSearchParams(url.hash.slice(1)).keys()].some(privateKey))
}
function normalizeObservation(value){
  check(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===2&&
    Object.hasOwn(value,'source')&&Object.hasOwn(value,'body'),'observation 只填 source 原件定位和 body 实际观察')
  const locatorHelp='observation.source 请填可回查的原件位置，例如公开网址、本地文件及行号或正式工单号'
  check(typeof value.source==='string'&&value.source.trim(),locatorHelp)
  check(typeof value.body==='string'&&value.body.trim(),'observation.body 请简短填写实际看到的结果')
  const source=line(value.source,460)
  const body=line(value.body,320)
  const privacyHelp='检测到疑似私密信息，请使用无凭据的原件定位'
  for(const link of body.matchAll(/https?:\/\/[^\s<>"'，。；]+/giu)){
    const url=URL.parse(link[0])
    check(!url||!hasPrivateURL(url),privacyHelp)
  }
  // Validate a locator without requesting it. The caller is responsible for
  // having opened the source and reporting what was actually observed.
  if(/^https?:/i.test(source)){
    const url=URL.parse(source)
    check(/^https?:\/\//i.test(source)&&url&&!/[\\\s]/u.test(source),locatorHelp)
    check(!hasPrivateURL(url),privacyHelp)
  }else{
    check(!/^(?:[a-z][\w+.-]{1,}:\/\/|[a-z][\w+-]{1,}:)/i.test(source)&&
      (/^[a-z]:[\\/]|[\\/][^\\/]|\.[a-z0-9]{1,12}(?=$|[\s#:：])/i.test(source)||
        /^(?:工单[\s#＃:：]*)?(?:[a-z][a-z0-9]{0,19}-\d+|[a-z]_[a-z0-9]{8,64}|[#＃]\d+|\d{5,})(?:$|[\s#＃:：])/i.test(source)),locatorHelp)
  }
  return {source,body}
}
function normalize(a){
  const spec=a.action==='propose'?premise:a.action==='review'?review:outcome
  check(Object.keys(a).every(k=>Object.hasOwn(common,k)||k==='prior'||Object.hasOwn(spec,k)),'两种操作只填各自的字段')
  for(const k of weighRequired)check(Object.hasOwn(a,k),'缺少 '+k)
  check(weighArgs.action.enum.includes(a.action),'无效操作')
  check(typeof a.request==='string'&&/^[a-z0-9][a-z0-9._-]{0,90}$/i.test(a.request),'重试编号需用英文或数字短标识')
  check(!Object.hasOwn(a,'prior')||(typeof a.prior==='string'&&eventId.test(a.prior)),'先核对前一次判断')
  const fields={}
  if(a.action==='propose'){
    check(premise.stage.enum.includes(a.stage),'请选择当前动作')
    fields.stage=a.stage
    if(a.purposeReview!==undefined){
      const v=a.purposeReview
      check(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===4&&
        typeof v.revision==='string'&&/^[a-f0-9]{64}$/.test(v.revision)&&
        premise.purposeReview.properties.scope.enum.includes(v.scope),'请按简报核对项目目的版本和适用范围')
      fields.purposeReview={revision:v.revision,scope:v.scope,miss:line(v.miss),test:line(v.test)}
      check(fields.purposeReview.miss!==fields.purposeReview.test,'把未解决的情形和实际验证办法分开')
    }
    for(const k of ['aim','candidate','assumption','alternative','probe','switchWhen'])fields[k]=line(a[k])
    check(fields.candidate!==fields.alternative,'请给出能改变做法的另一条路')
    check(Array.isArray(a.basedOn)&&a.basedOn.length>0&&a.basedOn.length<=6&&a.basedOn.every(id=>typeof id==='string'&&eventId.test(id)),'请确认一至六项依据')
    fields.basedOn=[...new Set(a.basedOn)].sort()
    if(a.contrast!==undefined)fields.contrast=contrastOf(a.contrast,fields.assumption,line)
  }else if(a.action==='review'){
    fields.results=resultsOf(a.results,line)
    check((a.proof!==undefined)!==(a.observation!==undefined),'事后复核用 proof 或 observation 二选一')
    if(a.observation!==undefined)fields.observation=normalizeObservation(a.observation)
    else{
      check(typeof a.proof==='string'&&eventId.test(a.proof.trim()),proofHelp)
      fields.proof=a.proof.trim()
    }
  }else{
    check(outcome.verdict.enum.includes(a.verdict),'请选择核验结论')
    fields.verdict=a.verdict
    fields.finding=line(a.finding,320)
    if(a.assessment!==undefined)fields.assessment=assessmentOf(a.assessment,line)
    if(a.observation!==undefined){
      check(a.verdict!=='open'||fields.assessment,'待核时先填 next 指明补查动作，已有部分观察可附 assessment 和 observation')
      check(a.proof===undefined&&a.reuse===undefined,'observation 与 proof、reuse 二选一。已有记录填 proof，本次新查证填 observation。')
      fields.observation=normalizeObservation(a.observation)
    }else if(a.verdict!=='open'||a.proof!==undefined){
      check(typeof a.proof==='string'&&eventId.test(a.proof.trim()),proofHelp)
      fields.proof=a.proof.trim()
    }
    if(a.reuse!==undefined)fields.reuse=line(a.reuse)
    if(['change','open'].includes(a.verdict))fields.next=line(a.next)
    else check(a.next===undefined,'保留沿用原项，停止不指定执行动作')
  }
  return fields
}

// No API can certify that an interpretation is true. We can require the caller
// to point at an actual scoped record and preserve what would change the choice.
export function weighStep(db,a,ctx,reference){
  check(ctx.origin==='mcp'&&!ctx.child&&/^[0-9a-f]{24}$/.test(ctx.thread??''),'仅现任主控可登记判断',403)
  const input=normalize(a)
  return tx(db,()=>{
    const work=getWork(db,a.work)
    check(work.present&&work.id!=='inbox','需要已定位的工作')
    const {phase,generation,owner}=continuity(db,'inspect',{work:a.work,limit:1},ctx)
    check(owner==='self'&&phase===a.phase&&generation===a.generation,'负责人或阶段已变，先核对简报',409)
    const fingerprint=digest(JSON.stringify([a.work,a.action,a.prior,phase,generation,input]))
    const request='weigh-'+digest(JSON.stringify([a.work,a.request]))
    setup(db)
    const old=readPlan(db,"SELECT j.event,j.fingerprint,e.seq,json_extract(j.payload,'$.proof') AS proof FROM glow_judgments j "+
      'JOIN events e ON e.id=j.event WHERE e.request=?').get(request)
    if(old){
      check(old.fingerprint===fingerprint,'重试内容有变，请使用新的编号',409)
      return {id:old.event,seq:old.seq,...(old.proof&&{proof:old.proof}),repeated:true,note:'按原编号返回当时的回执，当前判断以 brief 为准。'}
    }
    check(lastSeq(db,a.work)===a.expected,'资料已更新，请先核对简报',409)
    const h=latest(db,a.work,phase)
    check(h?.event===a.prior,'先读 brief.judgment 并提供当前 prior',409)
    const previous=h&&JSON.parse(h.payload)
    const changedPurpose=previous && previous.purposeReview?.revision!==reference?.revision
    const outdated=changedPurpose||h&&scope(db,h)
    let payload,expected=a.expected
    if(a.action==='propose'){
      if(reference||input.purposeReview)check(reference && input.purposeReview?.revision===reference.revision,
        '请读 brief.projectPurpose 后再用 purposeReview 交代这一步的作用、遗漏与核实办法。若当前只是子任务或另有目标，请分别标为 subtask 或 different。',409)
      check(!h||outdated||previous.verdict||reconsider(db,h,previous),'已有待核方案。先核对，未决时可以写 open 和下一次查证动作。',409)
      for(const id of input.basedOn)fact(db,a.work,id,phase)
      payload=input
    }else{
      check(!reference||previous?.purposeReview?.revision===reference.revision,'项目目的已变或先前没有核对，请读简报再重提',409)
      const reviewing=a.action==='review'
      const valid=previous&&!outdated&&!reconsider(db,h,previous)
      if(reviewing)check(valid&&['keep','change','stop','reviewed'].includes(previous.verdict),
        '只能事后复核当前有效的已定判断，依据或要求变化后先重新提议',409)
      else check(valid&&(!previous.verdict||previous.verdict==='open'),'只能核对当前有效的待核方案，依据或要求变化后先重新提议',409)
      const {verdict,proof,next,finding,reuse,proofTiming,proofRecorded,proofOccurred,assessment,sameSourceAndText,...plan}=previous
      for(const id of plan.basedOn)fact(db,a.work,id,phase)
      if(input.verdict==='change')check(input.next!==plan.candidate,'改道需给出改变后的动作')
      if(input.verdict==='open')check(input.next!==plan.candidate,'仍缺依据时只留补查动作')
      const {observation,...resolution}=input
      const proposal=!reviewing&&(input.proof||input.assessment)&&originalProposal(db,h.event)
      if(observation){
        const observed=recordWithBasis(db,{work:a.work,kind:'evidence',audience:'background',
          title:'助手核验 · 实际观察',...observation,expected,thread:ctx.thread,generation,phase},ctx.origin,ctx)
        resolution.proof=observed.id
        resolution.proofTiming='recorded-later'
        resolution.proofRecorded=observed.recorded
        expected=observed.seq
      }else if(input.proof){
        const observed=fact(db,a.work,input.proof,phase,true)
        if(!reviewing){
          check(proposal,'找不到待核方案的原始记录，请重新提议',409)
          const recordedEarlier=observed.seq<=h.seq
          const occurredEarlier=observed.occurred<proposal.recorded
          check(!(recordedEarlier||occurredEarlier)||input.reuse,
            '这条材料在提议前已发生，或在前次待核前已登记。请用 reuse 说明当前适用性，或用 observation 记录新的实测')
          const backfilled=occurredEarlier&&observed.seq>proposal.seq
          resolution.proofTiming=backfilled?'backfilled':recordedEarlier?'existing':'recorded-later'
          resolution.proofRecorded=observed.recorded
          if(observed.occurred!==observed.recorded)resolution.proofOccurred=observed.occurred
        }
      }else check(!input.reuse,'复用时须引用已核原件')
      if(reviewing)payload=reviewResult(db,a.work,h,previous,resolution)
      else {
        check(!input.assessment||proposal,'找不到待核方案的原始记录，请重新提议',409)
        assess(db,a.work,proposal,resolution,previous)
        payload={...plan,...resolution}
      }
    }
    const basis=evidenceIds(payload)
    // Never place the proposed action into the general next-action channel.
    const result=recordWithBasis(db,{work:a.work,kind:'note',audience:'background',
      title:'助手判断 · '+label[payload.verdict||'propose'],body:'当时的建议，非用户决定。先查看本阶段简报。',
      refs:a.prior?[a.prior]:[],basedOn:basis,request,expected,thread:ctx.thread,
      generation,phase},ctx.origin,ctx)
    check(!result.duplicate,'编号已使用，请更换',409)
    db.prepare('INSERT INTO glow_judgments(event,seq,work,phase,generation,prior,payload,fingerprint) VALUES(?,?,?,?,?,?,?,?)')
      .run(result.id,result.seq,a.work,phase,generation,a.prior??null,JSON.stringify(payload),fingerprint)
    return {...result,...(payload.proof&&{proof:payload.proof}),judgment:currentJudgment(db,a.work,phase)}
  })
}
