import {check,clean,iso,instant} from './store.mjs'

// Walk only actual replacement edges. A related note is not a replacement.
// Bound navigation around the requested card; callers can continue from either end.
export function trace(db,args) {
  const id=clean(args.id,120,true)
  const now=iso()
  const at=instant(args.at,now),known=instant(args.known,now)
  const cols='id,work,kind,title,origin,author,occurred,effective,recorded,replaces,refs,substr(body,1,360) AS body,substr(reason,1,240) AS reason,substr(keep,1,240) AS keep,substr(next,1,240) AS next'
  const prev=db.prepare('SELECT '+cols+' FROM events WHERE id=? AND recorded<=? AND occurred<=?')
  const next=db.prepare('SELECT '+cols+' FROM events WHERE replaces=? AND recorded<=? AND occurred<=?')
  const read=i=>prev.get(i,known,at)
  const follow=i=>next.get(i,known,at)
  const start=read(id)
  check(start,'这一时点还没有该记录',404)
  const rows=[start]
  for(let i=0;i<7;i++){
    const before=rows[0].replaces && read(rows[0].replaces)
    if(!before)break
    rows.unshift(before)
  }
  // An earlier or later event may itself have been entered out of order.
  // Never skip an unavailable intermediate record to guess a successor.
  for(let i=0;i<8;i++){
    const after=follow(rows.at(-1).id)
    if(!after)break
    rows.push(after)
  }
  const moreBefore=rows[0].replaces?read(rows[0].replaces)?.id:null
  const moreAfter=follow(rows.at(-1).id)
  const timeline=rows.map((r,i)=>{
    const superseded=(rows[i+1]??moreAfter)?.effective<=at
    const state=superseded?'past':r.effective>at?'planned':r.kind==='withdraw'?'withdrawn':'current'
    return {...r,refs:JSON.parse(r.refs).filter(ref=>!!read(ref)),state}
  })
  return {work:start.work,selected:id,at,known,items:timeline,
    current:timeline.find(r=>r.state==='current')?.id??null,
    before:moreBefore||null,after:moreAfter?.id??null,
    partial:Boolean(moreBefore||moreAfter)}
}
