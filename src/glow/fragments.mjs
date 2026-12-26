import {readPlan} from './store.mjs'
// An old journal entry may cover several independent choices. In that case
// replace only a detached literal clause. Do not mutate the original entry,
// elevate retained phrases to new approvals, or split a conditional sentence.
import {windows,clip} from './journal.mjs'
const norm=s=>s.normalize('NFKC').toLowerCase().replace(/[\p{Z}\p{P}\s]/gu,'')
const split=s=>[...s.matchAll(/[^，。；,;！!\n]+/gu)].map(m=>({start:m.index,end:m.index+m[0].length,text:m[0].trim()})).filter(x=>x.text)
export function locateClause(db,row,field){
  const text=row.body||row.title
  const clauses=split(text)
  const key=norm(row.title)
  const matched=clauses.filter(item=>norm(item.text).includes(field))
  const multi=/以及|同时|另外|其余|分别|一方面|另一方面|[、和与及]/u
  const complex=/因为|所以|如果|除非|只要|否则|前提|之前|之后|前者|后者|但是|从而|或者|要么|转述|[“”「」『』‘’"《》]/u
  if(clauses.length===1){
    if(!norm(text+' '+row.title).includes(field)||multi.test(row.title.replaceAll(field,''))||multi.test(text.replaceAll(field,''))||
       complex.test(text)||(!matched.length&&key!==field))return {issue:'原文范围无法确定，保留整条旧记录'}
    if(db.prepare('SELECT 1 FROM glow_parts WHERE basis=?').get(row.id))return {issue:'请沿已修改的分项继续'}
    return {replaces:row.id}
  }
  if(!row.body||clauses.length>12||matched.length!==1||complex.test(text)||multi.test(matched[0].text.replaceAll(field,'')))return {issue:'旧记录无法安全拆分，先保留并核对原句'}
  const {start,end}=matched[0]
  if(db.prepare('SELECT 1 FROM glow_parts WHERE basis=? AND start=?').get(row.id,start))return {issue:'这一小句已有更新，先查现行版本'}
  return {fragment:{basis:row.id,start,end}}
}

export function changedFragments(db,ids,args={}){
  const {at,known}=windows(args)
  const query='SELECT p.basis,p.event,p.start,p.end,p.topic,e.body FROM glow_parts p JOIN events e ON e.id=p.basis '+
    'JOIN events n ON n.id=p.event WHERE p.basis IN ('+ids.map(()=>'?').join(',')+
    ') AND n.recorded<=? AND n.occurred<=? AND n.effective<=? ORDER BY p.start'
  const changes=new Map()
  for(const r of readPlan(db,query).all(...ids,known,at,at)){
    if(!changes.has(r.basis))changes.set(r.basis,{original:r.body,covered:new Set(),items:[]})
    const changed=changes.get(r.basis)
    changed.covered.add(r.start)
    changed.items.push({topic:r.topic,by:r.event,previous:clip(r.body.slice(r.start,r.end),130)})
  }
  for(const [id,c] of changes){
    const remaining=split(c.original).filter(row=>!c.covered.has(row.start)).map(row=>row.text).join('，')
    changes.set(id,{remaining:clip(remaining,410),changes:c.items})
  }
  return changes
}
export function currentPortion(r){
  if(!r.partialEdit||r.state!=='current')return r
  const text=r.partialEdit.remaining
  return {...r,title:text?'仍适用 · '+clip(text,64):'各项已分别更新',body:text,reason:'',keep:'',next:'',
    state:text?'partial':'past'}
}
