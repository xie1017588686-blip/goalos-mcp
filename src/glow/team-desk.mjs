// A read-only view for an already running client. It never calls a model,
// schedules jobs, opens links or moves another project's work.
import {check,iso,readPlan} from './store.mjs'
import {takeSnapshot} from './brief.mjs'
import {exchange,exchangeInbox,exchangeOwned} from './exchange.mjs'
import {roundDue,roundSchedules} from './round-lease.mjs'

export const deskArgs={
  limit:{type:'integer',minimum:1,maximum:24,description:'每页最多 24 项'},
  offset:{type:'integer',minimum:0,maximum:1000000,description:'按 nextOffset 继续查'}
}
const has=(db,name)=>!!readPlan(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
const valid=ctx=>!ctx.child&&typeof ctx.thread==='string'&&/^[0-9a-f]{24}$/.test(ctx.thread)

// For the verified host, output only a flag. No work name, text, identifier,
// stale source or network location may become a developer instruction.
export function checkOwnedClock(db,ctx,now=Date.now()){
  if(ctx.origin!=='hook'||!valid(ctx))return false
  return takeSnapshot(db,()=>roundSchedules(db,ctx,now).some(r=>r.state==='due'))
}
export function learningPointers(db,work,ctx){
  if(ctx.origin!=='mcp'||!valid(ctx)||!work||work==='inbox')return {}
  return takeSnapshot(db,()=>{
    const due=roundDue(db,work,ctx)
    const income=exchangeInbox(db,work,ctx)
    return {...(due&&{roundDue:due}),...(income&&{crossLearning:income})}
  })
}
export function learningDesk(db,args,ctx,now=Date.now()){
  check(ctx.origin==='mcp'&&valid(ctx),'仅当前主会话可查本人负责的进展',403)
  check(Object.keys(args).every(k=>Object.hasOwn(deskArgs,k)&&Number.isSafeInteger(args[k])&&
    args[k]>=deskArgs[k].minimum&&args[k]<=deskArgs[k].maximum),'仅支持有效的分页参数')
  return takeSnapshot(db,()=>{
    const {limit=8,offset=0}=args
    const ticks=roundSchedules(db,ctx,now)
    const all=new Set(ticks.map(t=>t.work))
    if(has(db,'glow_exchange')&&has(db,'continuity_state')){
      const rows=readPlan(db,`SELECT w.id FROM continuity_state s JOIN works w ON s.work=w.id
        WHERE s.owner=? AND w.present=1
        AND (EXISTS(SELECT 1 FROM glow_exchange i WHERE i.target=w.id AND i.target_phase=s.phase AND i.withdrawn=0)
          OR EXISTS(SELECT 1 FROM glow_exchange o WHERE o.sender=w.id AND o.sender_phase=s.phase))
        ORDER BY w.id`).all(ctx.thread)
      for(const r of rows)if(exchangeOwned(db,r.id,ctx))all.add(r.id)
    }
    const items=[]
    let total=0
    for(const id of all){
      const round=ticks.find(t=>t.work===id)
      const inbox=exchangeInbox(db,id,ctx)
      // Show outcomes only, never the receiving project's notes or evidence.
      const sending=has(db,'glow_exchange')&&exchangeOwned(db,id,ctx)&&readPlan(db,`SELECT 1 FROM glow_exchange s
        JOIN continuity_state c ON c.work=s.sender AND c.phase=s.sender_phase WHERE s.sender=? LIMIT 1`).get(id)
      if(!round&&!inbox&&!sending)continue
      if(total++<offset||items.length>=limit)continue
      const sent=sending?exchange(db,{work:id,action:'sent',limit:5},ctx):undefined
      items.push({work:id,...(round&&{round}),...(inbox&&{inbox}),...(sent?.items.length&&{sent})})
    }
    return {observedAt:iso(now),trigger:'manual',due:ticks.filter(x=>x.state==='due').length,
      total,items,...(offset+limit<total&&{nextOffset:offset+limit}),
      note:'只列当前负责的工作。到期未开工，开工凭据也不代表完成。查 learning_round 核实际进度，exchange.open 核来源和边界。'}
  })
}
