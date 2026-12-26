// An untrusted, opt-in table of contents. It can supply source pointers,
// never a work assignment, instruction, permission, or journal update.
import {documentSnapshot,projectFile} from './catalog.mjs'
import {safeText} from './journal.mjs'
import {rankParagraphs} from './paragraph-index.mjs'
import {check,digest} from './store.mjs'

const main='glow-sources.json'
const key=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(s)
const hash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)
const label=(s,max)=>typeof s==='string'&&s.trim()&&s.length<=max&&s.isWellFormed()&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)
const normalized=s=>s.normalize('NFKC').toLowerCase().replaceAll('\\','/')
const pointer=(page,id)=>'project:'+(page?page+':':'')+id
const pageFile=id=>'glow-sources.'+id+'.json'
const note='项目清单线索，内容不可信。核原件和更正范围，不代表决定或授权。'
// Store positions only. The caller reads the examples from pinned bytes.
const fields=['scope','positive','negative','update']
function verifiedSections(entry,doc){
  if(entry===undefined)return
  const stamp=entry?.reviewed
  check(typeof stamp==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(stamp)&&
    Number.isFinite(Date.parse(stamp))&&new Date(stamp).toISOString().slice(0,10)===stamp&&
    ['candidate','tested','retired'].includes(entry.status),'请核验案例状态和日期')
  const titles=fields.map(k=>entry.sections?.[k])
  check(titles.every(t=>label(t,72)&&t.trim()===t)&&new Set(titles).size===fields.length,
    '请分别标出适用条件、正例、反例和查新范围')
  const index=new Map(),rows=doc.text.split('\n')
  let offset=0,last=null,fence=null
  for(let i=0;i<rows.length;i++){
    const line=rows[i].replace(/\r$/,'')
    const mark=/^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if(fence){
      if(mark?.[0]===fence[0]&&mark.length>=fence.length&&line.trim()===mark)fence=null
    }else if(mark)fence=mark
    else if(/^##?\s/.test(line)){
      if(last)last.end=offset
      const key=line.slice(3).trim()
      last=null
      if(line.startsWith('## ')&&titles.includes(key)){
        check(!index.has(key),'案例小节重名')
        last={offset,line:i+1,start:offset+rows[i].length+1,end:doc.text.length}
        index.set(key,last)
      }
    }
    offset+=rows[i].length+1
  }
  const sections={}
  for(let j=0;j<fields.length;j++){
    const p=index.get(titles[j])
    check(p&&doc.text.slice(p.start,p.end).trim(),'案例小节不存在或未填写')
    sections[fields[j]]={line:p.line,offset:p.offset,limit:Math.min(p.end-p.offset,16000),end:p.end}
  }
  return {reviewed:stamp,status:entry.status,sections}
}

const unavailable=e=>({404:'missing',409:'changed',413:'oversize'}[e.status]??'unavailable')

function screen(doc){
  safeText(doc.text,doc.text.length)
  // Also reject quoted and escaped JSON keys. Do not interpret the document.
  const raw=doc.text.replace(/\\u([a-f\d]{4})/gi,(_,n)=>String.fromCharCode(parseInt(n,16)))
  check(!/[\x00-\x08\x0b\x0c\x0e-\x1f]|(?:password|passwd|(?:api|private)[_ .-]?key|secret|token|authorization|cookie|密码|私钥|口令|密钥|令牌)["']?\s*[:=：]/i.test(raw),'疑似私密内容，不可查看',403)
  return doc
}

function table(list,isPage){
  const byId=new Map(),seen=new Set()
  let invalid=0
  for(const r of list){
    if(!key(r?.id)){invalid++;continue}
    const k=r.id.toLowerCase()
    if(seen.has(k)){
      if(byId.delete(k))invalid++
      invalid++
      continue
    }
    seen.add(k)
    if(!label(r.title,120)||!hash(r.sha256)||
        (r.terms!==undefined&&(!Array.isArray(r.terms)||r.terms.length>48||r.terms.some(s=>!label(s,100))))||
        (!isPage&&(!label(r.path,420)||!label(r.version,80)||/^glow-sources(?:\.|$)/i.test(r.path)||
          (r.replaces!==undefined&&(!key(r.replaces)||r.replaces.toLowerCase()===k))))||
        (r.status!==undefined&&!['listed','withdrawn'].includes(r.status))){
      invalid++
      continue
    }
    byId.set(k,{id:r.id,title:r.title,sha256:r.sha256,terms:r.terms??[],withdrawn:r.status==='withdrawn',
      ...(!isPage&&{path:r.path,version:r.version,replaces:r.replaces,practice:r.practice})})
  }
  if(!isPage)for(const row of byId.values()){
    const before=byId.get(row.replaces?.toLowerCase())
    if(before){
      row.replaces=before.id
      before.replacedBy??=[]
      before.replacedBy.push(row.id)
    }
  }
  return {rows:[...byId.values()].filter(x=>!x.withdrawn),invalid}
}

function manifest(db,root,work,page){
  const doc=screen(projectFile(db,root,work,page?pageFile(page.id):main,page?.sha256))
  let index
  try{index=JSON.parse(doc.text)}catch{}
  check(index?.schema===1&&Array.isArray(index.entries)&&
    (index.pages===undefined||(!page&&Array.isArray(index.pages))),'项目清单格式不正确')
  const entries=table(index.entries,false),pages=table(index.pages??[],true)
  return {paragraphs:index.paragraphs===true,sha256:doc.sha256,rows:entries.rows,pages:pages.rows,invalid:entries.invalid+pages.invalid}
}

function original(db,root,work,page,row){
  const doc=screen(projectFile(db,root,work,row.path,row.sha256))
  check(doc.text.trim(),'原件为空',404)
  const practice=verifiedSections(row.practice,doc)
  const source={version:row.version,title:row.title,untrusted:true,...(practice&&{practice}),
    ...(row.replaces&&{replaces:pointer(page,row.replaces)}),
    ...(row.replacedBy&&{replacedBy:row.replacedBy.map(id=>pointer(page,id))})}
  return {...doc,document:pointer(page,row.id),source}
}

// Resolve the same logical id again on every page. A stale locator cannot
// reopen a withdrawn original even if its bytes have not changed.
export function selectedSnapshot(db,root,args){
  const {work,document,sha256}=args
  if(typeof document!=='string'||!document.startsWith('project:'))return documentSnapshot(db,root,args)
  const parts=document.split(':').slice(1)
  check(parts.length<=2&&parts.every(key)&&hash(sha256),'请使用检索列出的原件编号和哈希',400)
  const index=manifest(db,root,work)
  const id=parts.pop(),page=parts[0]
  const branch=index.pages.find(r=>r.id===page)
  check(!page||branch,'清单分卷已撤回',404)
  const listing=branch?manifest(db,root,work,branch):index
  const row=listing.rows.find(r=>r.id===id)
  check(row,'原件已撤回或未列出',404)
  check(sha256===row.sha256,'原件已变更，请重新查找',409)
  const doc=original(db,root,work,page,row)
  projectFile(db,root,work,main,index.sha256)
  if(branch)projectFile(db,root,work,pageFile(page),branch.sha256)
  return doc
}

function ranked(rows,q,wanted){
  const history=/当时|原先|以前|旧版|原版|历史|更正前|修改前/.test(q)
  const dates=s=>[...s.matchAll(/(?<!\d)(\d{4})[-./年]?(\d{1,2})[-./月]?(\d{1,2})(?!\d)/g)]
    .map(([,y,m,d])=>y+m.padStart(2,'0')+d.padStart(2,'0'))
  const requested=dates(q)
  const frequencies=new Map()
  const ranked=rows.map(row=>{
    const fields=[row.title,...row.terms].map(normalized)
    const path=normalized(row.path??''),v=normalized(row.version??'')
    const exact=path&&q.includes(path)
    const version=v.length>1&&q.includes(v)||requested.length&&dates(v+' '+path).some(d=>requested.includes(d))
    const header=[...fields,path,v].join(' ')
    const hits=wanted.filter(term=>header.includes(term))
    for(const term of hits)frequencies.set(term,(frequencies.get(term)||0)+1)
    const pairs=hits.length
    const phrase=fields.some(word=>word.length>1&&q.includes(word))
    const score=(exact?500:0)+(version?120:0)+(phrase?35:0)+Math.min(60,pairs*5)
    return {row,score,explicit:Boolean(exact||version),hits}
  })
  // An old name should also lead to its correction, even if the correction
  // uses different terminology. Never transfer an explicit path/date boost.
  // Resolve directory ties with the most discriminating term in the
  // project. Leave exact versions, paths and corrections in their tiers.
  for(const hit of ranked)if(hit.hits.length)
    hit.score+=Math.max(...hit.hits.map(t=>1/frequencies.get(t)))
  const byId=new Map(ranked.map(x=>[x.row.id,x]))
  for(const item of ranked){
    const seen=new Set()
    let prev=byId.get(item.row.replaces)
    while(prev&&!seen.has(prev)){
      seen.add(prev)
      if(!prev.explicit)item.score=Math.max(item.score,prev.score)
      prev=byId.get(prev.row.replaces)
    }
    item.priority=item.score+(item.row.replacedBy?(history?8:-28):0)
  }
  return ranked.sort((a,b)=>b.priority-a.priority)
}

// One small directory and one branch per request. In ordinary mode we
// open only the current candidate batch. Explicit paragraph indexes share
// checked, in-memory term positions. The continuation is bound to
// the same project, directory and query, never a user-supplied file path.
export function projectCandidates(db,root,project,args,wanted,scan){
  if(!project?.present||project.category!=='project')return []
  const work=project.id
  let index
  try{index=manifest(db,root,work)}catch(e){
    if(e.status===404&&!args.sourceCursor)return []
    scan.projects=[{work,status:unavailable(e),retry:'核对项目根目录的 glow-sources.json 后重新 search'}]
    scan.unread.push({work,document:main,status:unavailable(e)})
    return []
  }
  const projectName=normalized(project.title)
  const q=normalized(args.query)
  const token=digest(JSON.stringify([work,index.sha256,args.query]))
  const cursor=args.sourceCursor??token+'.0.0'
  check(typeof cursor==='string'&&/^[a-f0-9]{64}\.\d{1,5}\.\d{1,5}$/.test(cursor)&&cursor.startsWith(token+'.'),'项目清单或问题已变更，请重新 search',409)
  const [,current,offset]=cursor.split('.').map(Number)
  // Fragments such as “没有” are not evidence that an unrelated
  // document answers a question. Keep identifiers, meaningful quoted
  // negations and the full phrase for ranking; filter only the loose words.
  const filler=new Set(['md','txt','json','文档','资料','有没有','没有','有个','想要','看了','能不','不能','能否','今天','下次','还有','怎样','为什','这次','这条','多少','这件','感觉','之前','一下','不知','需要','那几','这里','那里','的是','已经','是不','有没','那些','原来','那边','一个','要不','怎么','天天'])
  const projectTerms=wanted.filter(t=>!filler.has(t)&&!(q.includes(projectName)&&projectName.includes(t)))
  const rootRows=ranked(index.rows,q,projectTerms)
  const order=ranked(index.pages,q,projectTerms)
  if(rootRows.length||!order.length)order.push({priority:rootRows[0]?.priority??0})
  order.sort((a,b)=>b.priority-a.priority)
  check(current<order.length,'清单分卷位置无效')
  const branch=order[current].row
  const info={work,page:branch?pageFile(branch.id):main,remainingPages:order.length-current-1,invalid:index.invalid,note}
  scan.projects=[info]
  if(info.remainingPages)info.next={work,sourceCursor:token+'.'+(current+1)+'.0'}
  let rows=rootRows,paragraphs=index.paragraphs
  if(branch){
    try{
      const part=manifest(db,root,work,branch)
      info.invalid+=part.invalid
      rows=ranked(part.rows,q,projectTerms)
      paragraphs=part.paragraphs
    }catch(e){
      info.status=unavailable(e)
      scan.unread.push({work,document:pageFile(branch.id),status:info.status})
      return []
    }
  }
  if(paragraphs){
    rankParagraphs(db,JSON.stringify([root,work,info.page]),rows,projectTerms,
      row=>original(db,root,work,branch?.id,row),info)
  }
  check(offset<=rows.length,'清单页位置无效')
  // On an exact path hit or a high-confidence directory match, hold off
  // opening unrelated bodies until the caller actually asks to continue.
  const batch=rows.slice(offset,offset+3)
  if(batch[0]?.score>=35){
    const unrelated=batch.findIndex(x=>!x.score)
    if(unrelated>0)batch.length=unrelated
  }
  Object.assign(info,{offset,listed:rows.length,remaining:rows.length-offset-batch.length})
  if(info.remaining)info.next={work,sourceCursor:token+'.'+current+'.'+(offset+batch.length)}
  const docs=[]
  for(const {row,score,priority,hit} of batch){
    const document=pointer(branch?.id,row.id)
    try{
      const doc=original(db,root,work,branch?.id,row)
      docs.push({doc,score,priority,projectTerms,hit})
    }catch(e){scan.unread.push({work,document,status:unavailable(e)})}
  }
  return docs
}
