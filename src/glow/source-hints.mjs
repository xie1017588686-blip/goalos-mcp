import {readDocument} from './catalog.mjs'
import {tokens,clip,safeText} from './journal.mjs'
import {termsFor} from './vocabulary.mjs'

// Do not build a second, stale copy of the workspace. Rank passages from the
// selected work, its project and the small top-level entry, only on demand.
export function sourceHints(db,root,works,args,result) {
  if(args.at||args.known||(!args.query&&!args.work))return []
  const q=args.query||''
  const {direct}=termsFor(q,tokens)
  const wanted=direct.filter(t=>!['工作','一下','就是','这个','那个','什么','任务','怎么','接着','是的','要做','多少','几个','现在','知道','之后','继续','我们'].includes(t))
  if(/主控|总控|负责人|项目经理/.test(q))wanted.push('总控','主控','负责人')
  if(/单一|多少|几个|多席|多人/.test(q)&&/会话|模型|[主总]控/.test(q))wanted.push('单会话','一个日常','多席')
  if(!wanted.length)return []
  const where=new Map(works.map(w=>[w.id,w]))
  const focus=where.get(args.work||result.work?.id)
  const parent=where.get(focus?.parent)
  const candidates=[]
  const add=(w,file)=>{if(w?.documents.includes(file))candidates.push([w.id,file])}
  add(where.get('inbox'),'工作入口.md')
  if(/规则|权限|约定|授权|批准|必读|agent/i.test(q))add(where.get('inbox'),'AGENTS.md')
  if(/归档|文件夹|目录|移动|路径|位置|放到哪/.test(q))add(where.get('inbox'),'工作区说明.md')
  for(const w of [focus,parent,...(result.matches||[]).slice(0,2).map(m=>where.get(m.id))]){
    if(!w?.present || !w.folder)continue
    for(const name of ['CURRENT.md','任务书.md','任务与交接.md','README.md'])add(w,name)
  }
  const rows=[], seen=new Set()
  for(const [work,document] of candidates.slice(0,6)){
    if(seen.has(work+document))continue
    seen.add(work+document)
    try{
      const doc=readDocument(db,root,{work,document,limit:14000})
      safeText(doc.text,14001)
      const lines=doc.text.split(/\r?\n/)
      const options=[]
      for(let i=0;i<lines.length;i++){
        const line=lines[i].replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[#*|]+/g,' ').trim()
        if(line.length<5 || line.length>1400 || line.includes('://'))continue
        const lower=line.toLowerCase(),matches=wanted.filter(t=>lower.includes(t))
        if(!matches.length)continue
        const exact=lower.includes(q.toLowerCase())
        const roleQuestion=/[主总]控|负责人|项目经理/.test(q)
        const person=roleQuestion&&/(?:一[个位名]|单一|\d+\s*[个名位]).{0,5}(?:[总主]控|负责人)/.test(line)
        const score=(person?32:0)+matches.length*4+Number(exact)*9+(document==='工作入口.md'?1:0)+
          (i<12?2:0)+(/几[个名位]|多少|数量/.test(q)&&/一个|两个|两次|一名|单个|\d/.test(line)?6:0)
        const center=person?Math.max(0,line.search(/[主总]控|负责人/)):Math.min(...matches.map(k=>lower.indexOf(k)))
        const start=Math.max(0,center-45)
        options.push({work,document,line:i+1,sha256:doc.sha256,excerpt:(start?'…':'')+clip(line.slice(start),174),score})
      }
      options.sort((a,b)=>b.score-a.score)
      if(options[0])rows.push(options[0])
    }catch{ /* No fall-through outside the allowlist. */ }
  }
  return rows.sort((a,b)=>b.score-a.score).slice(0,3)
}
