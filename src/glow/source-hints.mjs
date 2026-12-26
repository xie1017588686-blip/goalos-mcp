import {documentSnapshot} from './catalog.mjs'
import {check,clean} from './store.mjs'
import {tokens,safeText} from './journal.mjs'
import {termsFor} from './vocabulary.mjs'

function searchTerms(q){
  const {direct}=termsFor(q,tokens)
  const wanted=direct.filter(t=>!['工作','一下','就是','这个','那个','什么','任务','怎么','接着','是的','要做','多少','几个','现在','知道','之后','继续','我们'].includes(t))
  if(/主控|总控|负责人|项目经理/.test(q))wanted.push('总控','主控','负责人')
  if(/单一|多少|几个|多席|多人/.test(q)&&/会话|模型|[主总]控/.test(q))wanted.push('单会话','一个日常','多席')
  return [...new Set(wanted)]
}

const position=({line,offset,limit})=>({line,offset,limit})
// One candidate per short line or 512-character window of a long line.
// Include a right overlap for terms crossing windows. Do not count a hit
// twice. No inference about which passage is authoritative.
function* passages(doc,q,wanted){
  const {text,document}=doc
  safeText(text,text.length)
  if(!wanted.length)return
  const lines=text.split('\n'),needle=q.trim().toLowerCase()
  const roleQuestion=/[主总]控|负责人|项目经理/.test(q)
  const overlap=Math.max(...wanted.map(x=>x.length),Math.min(needle.length,200))
  let pos=0
  for(let i=0;i<lines.length;i++){
    const raw=lines[i],base=pos
    pos+=raw.length+1
    if(!raw.trim())continue
    for(let j=0;j<raw.length;j+=512){
      const fragment=raw.slice(j,j+512+overlap)
      const lower=fragment.toLowerCase()
      const index=term=>{
        const n=lower.length===fragment.length?lower.indexOf(term):fragment.indexOf(term)
        return n<512?n:-1
      }
      const matches=wanted.map(index).filter(n=>n>=0)
      if(!matches.length)continue
      const exact=index(needle)
      const person=roleQuestion&&/(?:一[个位名]|单一|\d{1,6}\s*[个名位]).{0,5}(?:[总主]控|负责人)/.test(fragment)
      const score=(person?32:0)+matches.length*4+(exact>=0?9:0)+(document==='工作入口.md'?1:0)+
        (i<12?2:0)+(/几[个名位]|多少|数量/.test(q)&&/一个|两个|两次|一名|单个|\d/.test(fragment)?6:0)
      const center=j+(exact>=0?exact:Math.min(...matches))
      let start=raw.length<=512?0:Math.max(0,center-90)
      if(/[\uDC00-\uDFFF]/.test(raw[start]))start--
      const part=raw.slice(start,start+220).replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[#*|]+/g,' ').trim()
      if(!part||part.includes('://'))continue
      const offset=base+start
      const limit=Math.min(text.length-offset,Math.max(512,center-start+needle.length))
      yield {line:i+1,offset,limit,score,excerpt:raw.length>(text.length>4500?100:174)?
        '命中长行，打开原件核对完整条件。':part}
    }
  }
}

// Discover further positions on demand. A locator page contains no file
// text and cannot count as a read. The same hash pins all later jumps.
export function locateDocument(db,root,{work,document,sha256,locate,offset=0,limit=8,find}){
  check(find===undefined&&Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=20,'位置目录每页 1 至 20 处，请勿混用 find')
  const q=clean(locate,16000,true)
  const doc=documentSnapshot(db,root,{work,document,sha256})
  check(offset<=doc.text.length&&(!offset||sha256),'位置目录续页须保留原件哈希和有效起点')
  const items=[]
  let nextOffset=null
  for(const hit of passages(doc,q,searchTerms(q))){
    if(hit.offset<offset)continue
    if(items.length===limit){nextOffset=hit.offset;break}
    items.push(position(hit))
  }
  return {work,document,path:doc.path,sha256:doc.sha256,mode:'locations',items,offset,nextOffset,
    total:doc.text.length,complete:false,note:'仅列候选位置。移除 locate，按各项 offset 和 limit 读原件。'}
}

// Do not build a second, stale copy of the workspace. Rank passages from the
// selected work, its project and the small top-level entry, only on demand.
export function sourceHints(db,root,works,args,result) {
  if(args.at||args.known||(!args.query&&!args.work))return []
  const q=args.query||''
  const wanted=searchTerms(q)
  if(!wanted.length)return []
  const where=new Map(works.map(w=>[w.id,w]))
  const focus=where.get(args.work||result.work?.id)
  const parent=where.get(focus?.parent)
  const candidates=new Map()
  const add=(w,file)=>{if(w?.documents.includes(file))candidates.set(w.id+'/'+file,[w.id,file])}
  const peers=!args.work&&(!focus||focus.id==='inbox')?(result.matches||[]).slice(0,2).map(m=>where.get(m.id)):[]
  for(const w of [focus,parent,...peers]){
    if(!w?.present||!w.folder)continue
    for(const name of ['CURRENT.md','任务书.md','任务与交接.md','README.md'])add(w,name)
  }
  add(where.get('inbox'),'工作入口.md')
  if(/规则|权限|约定|授权|批准|必读|agent/i.test(q))add(where.get('inbox'),'AGENTS.md')
  if(/归档|文件夹|目录|移动|路径|位置|放到哪/.test(q))add(where.get('inbox'),'工作区说明.md')
  const rows=[],checked=[],unread=[]
  for(const [work,document] of candidates.values()){
    if(checked.length+unread.length>=6){unread.push({work,document,status:'skipped'});continue}
    try{
      // A single version-checked, allowlisted file per candidate. Never
      // index on disk, scan sibling directories or widen the size cap.
      const doc=documentSnapshot(db,root,{work,document})
      const total=doc.text.length
      let best,first,last,middle,second,count=0
      for(const hit of passages(doc,q,wanted)){
        count++
        if(!first)first=hit
        if(count===2)second=hit
        if(!middle||Math.abs(hit.offset-total/2)<Math.abs(middle.offset-total/2))middle=hit
        if(!best||hit.score>best.score)best=hit
        last=hit
      }
      checked.push({work,document})
      if(best){
        const {line,score}=best
        const offset=count===1&&total<=4500?0:best.offset
        const limit=offset===0&&total<=4500?total:best.limit
        const also=[...new Set([first,count===3?second:middle,last])].filter(x=>x!==best).map(position)
        rows.push({work,document,line,sha256:doc.sha256,path:doc.path,offset,limit,total,score,
          ...(count>1?{passages:count,also,excerpt:'同文多处命中，请对照前后条件。'}:{excerpt:best.excerpt})})
      }
    }catch(e){
      unread.push({work,document,status:e.status===413?'oversize':e.status===404?'missing':'unavailable'})
    }
  }
  result.sourceScan={checked,unread,hits:rows.length}
  return rows.sort((a,b)=>b.score-a.score).slice(0,3)
}
