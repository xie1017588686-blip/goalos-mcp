// A project may explicitly opt its reviewed files into a volatile paragraph
// index. The index cannot open a document. Re-use still requires access to
// the pinned file, and all excerpts come from a new, checked read.
const pools=new WeakMap()
const cacheBudget=12*1024*1024
const buildBudget=1024*1024
const clean=x=>x.normalize('NFKC').toLowerCase()
const fragment=/\p{Script=Han}+|[a-z\d]+(?:[._:-][a-z\d]+)*/gu
const isHan=/^\p{Script=Han}/u
function pieces(text){
  const parts=clean(text).match(fragment)||[]
  const out=new Set()
  for(const term of parts){
    if(!isHan.test(term)){
      if(term.length>=2&&term.length<=64)out.add(term)
      continue
    }
    const cs=[...term]
    for(let i=1;i<cs.length;i++)out.add(cs[i-1]+cs[i])
  }
  return out
}
// A cache slot corresponds to one section heading or a paragraph.
// Use numeric locations and term postings. Never cache prose or return a new
// excerpt without reopening and verifying the source.
function compile(text){
  const postings=new Map()
  let pos=0,cost=100
  for(const raw of text.split('\n')){
    let line=raw.trim()
    if(line){
      line=line.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/https?:\/\/\S+/g,' ')
      const title=/^#{1,6}\s/.test(line)
      let jump=0
      for(const chunk of line.match(/[\s\S]{1,400}/gu)||[]){
        for(const t of pieces(chunk)){
          let indices=postings.get(t)
          if(!indices){postings.set(t,indices=[]);cost+=120+t.length*2}
          indices.push((pos+jump+1)*(title?-1:1));cost+=13
        }
        jump+=chunk.length
      }
    }
    pos+=raw.length+1
  }
  return {postings,cost}
}

export function rankParagraphs(db,scope,rows,wanted,load,info){
  const terms=[...new Set(wanted)]
  if(!terms.length||!rows.length)return
  let cache=pools.get(db)
  if(!cache){cache={used:0,slots:new Map()};pools.set(db,cache)}
  const local=[],frequency=new Map()
  let bytes=0,created=0,missed=0
  const live=new Set(rows.map(r=>r.row.id+'|'+r.row.sha256+'|'+r.row.path))
  for(const [key,entry]of cache.slots){
    if(entry.scope===scope&&!live.has(entry.token)){
      cache.used-=entry.cost;cache.slots.delete(key)
    }
  }
  let partial=false
  // Stable page ordering. If a page cannot be completely ranked, keep
  // directory order for it. Repeated invocations do not produce a different
  // first page just because the cache warmed up.
  for(const {row}of rows){
    const token=row.id+'|'+row.sha256+'|'+row.path,key=scope+'|'+token
    let entry=cache.slots.get(key)
    if(!entry){
      try{
        const original=load(row)
        const len=Buffer.byteLength(original.text)
        bytes+=len
        if(bytes>buildBudget){partial=true;break}
        entry={...compile(original.text),bytes:len,scope,token};created++
      }catch{missed++;continue}
      if(entry.cost<=cacheBudget){
        while(cache.slots.size&&cache.used+entry.cost>cacheBudget){
          const first=cache.slots.keys().next().value
          cache.used-=cache.slots.get(first).cost;cache.slots.delete(first)
        }
        cache.slots.set(key,entry);cache.used+=entry.cost
      }
    }else{
      cache.slots.delete(key);cache.slots.set(key,entry)
      bytes+=entry.bytes
      if(bytes>buildBudget){partial=true;break}
    }
    local.push([row.id,entry.postings])
    for(const term of terms)if(entry.postings.has(term))frequency.set(term,1+(frequency.get(term)||0))
  }
  info.passages={indexed:local.length,read:created,unavailable:missed,approxBytes:cache.used,complete:!partial&&!missed,
    note:partial||missed?'正文范围不全，本页仍按目录排序。建议拆分资料或核查原件。':'按相邻字与段落定位。线索只指向原件，缺对象、时点或属性时不据此回答。'}
  if(partial||missed)return
  const scores=new Map()
  const guide=rows.find(r=>r.score>0)
  const coverage=new Set()
  for(const [id,postings] of local){
    let whole=0,hits=0,rare=0,peak=0,at=0
    const bins=new Map()
    for(const term of terms){
      const list=postings.get(term)
      if(!list)continue
      hits++
      coverage.add(term)
      const count=frequency.get(term)||1
      const idf=Math.log(1+(local.length-count+0.5)/(count+0.5))
      const value=1+idf
      rare=Math.max(rare,idf);whole+=value
      for(const pos of list){
        const pos0=Math.abs(pos)-1
        const gain=(bins.get(pos0)||0)+value*(pos<0?1.25:1)
        bins.set(pos0,gain)
        if(gain>peak){peak=gain;at=pos0}
      }
    }
    if(hits>=2||hits&&terms.length===1)scores.set(id,{hits,peak,whole,at,rare})
  }
  for(const item of rows){
    const hit=scores.get(item.row.id)
    if(!hit)continue
    const increase=Math.min(86,Math.round(3.5*hit.peak+1.25*hit.whole))
    item.priority+=increase
    item.score+=increase
    item.hit=hit
  }
  rows.sort((a,b)=>b.priority-a.priority)
  // Preserve a route via the directory even when a long document gets
  // many incidental matches. Merge before pagination and remove duplicates.
  if(guide&&rows.indexOf(guide)>1){
    rows.splice(rows.indexOf(guide),1)
    rows.splice(1,0,guide)
  }
  info.passages.literal={covered:coverage.size,query:terms.length,answer:'unverified'}
  if(coverage.size<terms.length)
    info.passages.note='只找到部分相近表述。先核原件中的对象、时点、所问属性及证据类型，缺项说明未证实。'
}
