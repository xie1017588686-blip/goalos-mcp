import path from 'node:path'
import {continuity} from './continuity.mjs'
import {check,digest,tx} from './store.mjs'
import {readIncoming} from './legacy-incoming.mjs'

// Workspace opt-in only. A tool cannot choose the path or pretend a legacy
// scope belongs to a different work. Reading does not mark the original read.
export function incoming(db,root,setting,work,read=readIncoming){
  if(!setting?.enabled||typeof setting.since!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(setting.since))return null
  const item=db.prepare('SELECT scope FROM works WHERE id=? AND present=1').get(work)
  if(!/^p-[a-f0-9]{20}\/t-[a-f0-9]{20}$/.test(item?.scope??''))return null
  const first=db.prepare("SELECT occurred FROM continuity_actions WHERE work=? AND kind='take' ORDER BY seq LIMIT 1").get(work)
  if(!first)return null
  const phase=db.prepare("SELECT occurred FROM continuity_actions WHERE work=? AND kind='phase' ORDER BY seq DESC LIMIT 1").get(work)
  const baseline=[setting.since,first.occurred,phase?.occurred].filter(Boolean).sort().at(-1)
  const file=path.join(root,'运行数据','GoalOS','goalos-mcp','state','workbench.sqlite')
  let seen
  try{seen=read(file,item.scope,baseline,{limit:80})}catch{return {available:false,items:[]}}
  if(!seen?.available)return {available:false,items:[]}
  const existing=db.prepare('SELECT id FROM continuity_results WHERE work=? AND result_key=?')
  const items=[]
  for(const r of seen.items){
    if(!r.time||r.time<=baseline||r.time>new Date().toISOString())continue
    if(r.category!=='learning'&&(r.category!=='delivery'||!r.awaited||r.received))continue
    const key='legacy-'+digest(item.scope+'/'+r.key)
    if(existing.get(work,key))continue
    items.push({key,category:r.category,title:r.title,summary:r.summary,evidence:r.evidence,time:r.time})
  }
  return {available:true,items,partial:!!seen.partial}
}

// Only the current receiver may promote fresh, still-pending legacy IDs to
// the local inbox. Another client can archive them at the source independently.
export function collect(db,root,setting,args,ctx,read){
  const work=args.work
  check(ctx?.thread&&!ctx.child,'需要当前接手的会话',403)
  const s=continuity(db,'inspect',{work,limit:1},ctx)
  check(s.owner==='self'&&s.generation===args.generation&&s.phase===args.phase,'接收者或阶段已变化',409)
  const fresh=incoming(db,root,setting,work,read)
  if(!fresh?.available)return {available:false,accepted:0}
  return tx(db,()=>{
    const state=continuity(db,'inspect',{work,limit:1},ctx)
    check(state.owner==='self'&&state.generation===args.generation&&state.phase===args.phase,'接收者或阶段已变化',409)
    let accepted=0
    for(const row of fresh.items){
      if(db.prepare('SELECT id FROM continuity_results WHERE work=? AND result_key=?').get(work,row.key))continue
      const job=continuity(db,'start',{work,generation:s.generation,phase:s.phase,request:row.key,title:row.title,awaited:row.category==='delivery'},ctx)
      continuity(db,'report',{work,ticket:job.ticket,resultId:row.key,category:row.category,title:row.title,
        summary:row.summary,evidence:row.evidence,impact:'原工单有新材料，按本阶段需要核对原件。'},ctx)
      accepted++
    }
    return {available:true,accepted,partial:fresh.partial}
  })
}
