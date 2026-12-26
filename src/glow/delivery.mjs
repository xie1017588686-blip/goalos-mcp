// Delivery is ephemeral, scoped to one transport connection and one work.
// A receipt is not consent, a completed observation, or evidence of reasoning.
import {randomUUID} from 'node:crypto'
import {check,digest} from './store.mjs'
import {stepCue} from './judgment.mjs'
import {decisionStages} from './stages.mjs'

const named = v => decisionStages.includes(v)
const bytes = obj => Buffer.byteLength(JSON.stringify(obj))
const size = obj => JSON.stringify(obj).length
const lifetime = 20*60*1000
const bound = 128

export const receiptSchema = {type:'object',additionalProperties:false,
  required:['id','stage','stepCheck'],description:'可选。仅在完整读到提示后回传同一短结果中的三个字段。无授权作用。',
  properties:{id:{type:'string'},stage:{type:'string',enum:decisionStages},stepCheck:{type:'string'}}}
export function routeWarning(page) {
  if(page.ambiguous||page.work?.id==='inbox'||!page.work?.id)
    return {state:'select',next:'先按原件核对候选，再读对应工作的 brief。'}
  if(page.threadWork)return {state:'separate',next:'两项工作分别核对目的，不转交。'}
  if(page.handoff?.owner==='other')return {state:'review',next:'只核对原件，未接手。'}
}
export function makeDelivery({now=Date.now}={}){
  // No user content or proof of authority is stored here. Reconnects and
  // restarts re-offer the check instead of guessing the previous client read it.
  const entries=new Map()
  function notices(state,ctx,stage,{ack,manual=false}={}){
    const {page,judgment,ref,stamp}=state
    const notice=routeWarning(page)
    if(notice){
      check(!ack,'工作尚未定位或已换人，不能沿用旧接收记录',409)
      return {stepDelivery:notice}
    }
    check(named(stage),'选择当前阶段')
    const view={...page,judgment}
    const question=stepCue(view,stage)
    const cue=question&&ref&&!['recheck','check-scope'].includes(judgment?.status)&&!judgment?.purposeReview?
      '核 brief.projectPurpose 与本次委托。'+question:question
    const session=ctx.origin==='mcp'&&!ctx.child&&/^[0-9a-f]{24}$/.test(ctx.thread||'')
    if(!session || !cue){
      check(!ack,'仅当前会话可以确认完整接收',403)
      return {stepDelivery:{state:'inspect',next:'用 brief 复查原件，未建立接收记录。'}}
    }
    const h=page.handoff||{}
    const key=ctx.thread+'/'+page.work.id
    const tag=digest(JSON.stringify([key,ctx.turn||'',h.owner,h.generation,h.phase,h.waiting,h.forReview,h.blockedOrAwaited,
      page.expected,stage,judgment?.id,judgment?.status,ref?.revision,stamp,cue]))
    const time=now()
    let node=entries.get(key)
    if(node&&(time>=node.expiry || node.tag!==tag))node=undefined
    if(ack!==undefined){
      check(ack&&typeof ack==='object'&&!Array.isArray(ack)&&Object.keys(ack).length===3&&
        node && node.id===ack.id && ack.stage===stage && ack.stepCheck===cue,
        '未收到完整提示或版本已变。请在同一连接、同一轮重新 read_step，勿使用旧回执。单次 call 进程之间不能确认。',409)
      node.seen=true
    }
    if(!node){
      if(entries.size>=bound)entries.delete(entries.keys().next().value)
      node={id:randomUUID(),tag,stage,turn:ctx.turn,seen:false,expiry:time+lifetime}
      entries.set(key,node)
    }
    const stepDelivery={state:node.seen?'received':'pending',stage,id:node.id}
    if(ack)return {stepDelivery}
    return node.seen&&!manual?{stepDelivery}:{stepCheck:cue,stepDelivery}
  }
  function pending(work,ctx){
    if(ctx.origin!=='mcp'||ctx.child||!ctx.thread)return
    const entry=entries.get(ctx.thread+'/'+work)
    if(entry && entry.turn===ctx.turn && !entry.seen && now()<entry.expiry)return entry.stage
  }
  return {notices,pending}
}

// Keep a complete compact head. A size limit is a target for supplemental
// information, never a request to cut JSON in the middle of a decision.
export function front(page,notice,limit){
  if(!notice&&!page.crossLearning&&!page.roundDue)return page
  const {work,ambiguous,expected,handoff,judgment,threadWork,crossLearning,roundDue,...tail}=page
  const followUp={...(crossLearning&&{crossLearning}),...(roundDue&&{roundDue})}
  const out={...notice,work,ambiguous,...(expected!==undefined&&{expected}),...(threadWork&&{threadWork}),
    ...(handoff&&{handoff}),...(judgment&&{judgment}),...followUp,...tail}
  if(size(out)<=limit)return out
  out.partial=true
  for(const field of ['decisionOptions','sources','pieces','location','preferences','note']){
    delete out[field]
    if(size(out)<=limit)return out
  }
  // The owner can reopen both notices from brief. Keep the route and the
  // live decision ahead of the contents of either notice under pressure.
  for(const field of Object.keys(followUp)){
    if(size(out[field])>size({next:'brief'}))out[field]={next:'brief'}
    if(size(out)<=limit)return out
  }
  // Drop ordinary records only after secondary data. Preserve ambiguous
  // candidate IDs; don't silently exchange a primary match for an old hint.
  if(out.matches && !ambiguous && !threadWork)out.matches=[]
  while(out.items?.length>1 && size(out)>limit)out.items.pop()
  if(size(out)>limit&&out.items?.length){
    const {id,kind}=out.items[0];out.items=[{id,kind,pointer:true}]
  }
  if(size(out)>limit&&out.carry?.length){
    out.moreCarry=true
    while(out.carry.length>1 && size(out)>limit)out.carry.pop()
    if(size(out)>limit)delete out.carry
  }
  if(size(out)>limit && out.matches)out.matches=out.matches.map(({id})=>({id}))
  if(size(out)>limit)return {...notice,work:{id:work.id},ambiguous,expected,threadWork,judgment,
    ...(crossLearning&&{crossLearning:out.crossLearning}),...(roundDue&&{roundDue:out.roundDue}),
    retrieval:out.retrieval,...(out.scopeCheck&&{scopeCheck:out.scopeCheck}),partial:true,items:[],
    matches:out.matches?.slice(0,2)??[],next:ambiguous?'recall':'brief'}
  return out
}

// Delegated readers can use the public stage question without seeing the
// controller's decision, queue, project description or receipt. Even a
// privileged caller must take the ordinary path to acknowledge delivery.
export function readerPacket(work,stage,limit=768){
  check(named(stage),'选择当前阶段')
  check(Number.isSafeInteger(limit)&&limit>=48&&limit<=4096,'bytes 取 48 至 4096')
  const visible=work.present&&work.id!=='inbox'
  const packet=visible?
    {stepCheck:stepCue({work:{id:work.id}},stage),stepDelivery:{state:'inspect',next:'分支只读通用提示。按本次分工核对 brief，不代收。'}}:
    {stepDelivery:{state:'select',next:'先按当前项目核对工作。'}}
  return bytes(packet)<=limit?packet:{state:'incomplete',next:'read_step'}
}

// The one short call never embeds history, work titles, free text from
// other sessions, archived rules or raw project files. Caller supplies work.
export function packet(state,notice,limit=768){
  check(Number.isSafeInteger(limit)&&limit>=48&&limit<=4096,'bytes 取 48 至 4096')
  const {page,ref,judgment,scope}=state
  const {owner,phase,generation}=page.handoff||{}
  const context={work:page.work.id,expected:page.expected,owner,phase,generation,
    ...(ref&&{purpose:'brief.projectPurpose'}),...(judgment&&{judgment:judgment.status}),
    ...(scope&&{input:scope}),more:'brief'}
  // Put the receipt ID after the message and version, not in front of it.
  const full={stepCheck:notice.stepCheck,...context,stepDelivery:notice.stepDelivery}
  if(bytes(full)<=limit)return full
  const short={stepCheck:notice.stepCheck,work:page.work.id,more:'brief',stepDelivery:notice.stepDelivery}
  if(bytes(short)<=limit)return short
  return {state:'incomplete',next:'read_step'}
}
