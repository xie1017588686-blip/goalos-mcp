import {check,clean,tx,digest,iso} from './store.mjs'
import {readSection} from './reader.mjs'
import {clip,remember,safeText} from './journal.mjs'
import {pieceRecord,assetRecord,readable,readAsset,pageOf,assetStatus,prime,slug,notifyGallery} from './artifacts.mjs'
import {continuity} from './continuity.mjs'

const numeric=(x,min,max)=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o)
const resultStates={open:'待看',answered:'已回应，待复看',resolved:'已认可',reopen:'还需修改'}
const order=' ORDER BY e.seq DESC '
function comments(db,{piece,work,limit=100}){
  check(piece||work,'请选择作品或工作')
  const rows=db.prepare('SELECT e.id,e.seq,e.body,e.recorded,e.origin,p.title,r.anchor,r.piece,r.asset,a.ver FROM glow_remarks r JOIN events e ON r.event=e.id '+
    'JOIN glow_pieces p ON p.id=r.piece JOIN glow_assets a ON a.asset=r.asset AND a.piece=r.piece WHERE '+(piece?'r.piece=?':'e.work=?')+order+'LIMIT ?')
    .all(piece||work,limit)
  if(!rows.length)return []
  const replies=db.prepare('SELECT x.remark,e.id,e.origin,e.body,e.recorded,x.status,x.asset,x.anchor FROM glow_exchanges x JOIN events e ON e.id=x.event '+
    'WHERE x.remark IN ('+rows.map(()=>'?').join(',')+') ORDER BY e.seq').all(...rows.map(r=>r.id))
  const by=new Map()
  for(const r of replies){
    if(!by.has(r.remark))by.set(r.remark,[])
    by.get(r.remark).push({...r,anchor:JSON.parse(r.anchor||'{}')})
  }
  return rows.map(row=>{
    const thread=by.get(row.id)||[]
    const status=thread.at(-1)?.status||'open'
    return {...row,anchor:JSON.parse(row.anchor),status,stateLabel:resultStates[status],replies:thread,last:thread.at(-1)?.id||row.id}
  })
}
function findLinks(db,id){
  const all=db.prepare('SELECT detail FROM glow_links WHERE first=? OR second=? ORDER BY rowid').all(id,id)
  return all.map(row=>{
    const {first,second,reason}=JSON.parse(row.detail)
    return first.piece===id?{from:first,to:second,reason}:{from:second,to:first,reason}
  })
}
function describeAnchor(db,root,asset,where={}){
  check(plain(where),'位置格式不对')
  const out={}
  if(where.x!=null||where.y!=null){
    check((asset.kind==='image'||asset.kind==='video'||asset.frames)&&numeric(where.x,0,1)&&numeric(where.y,0,1),'位置超出画面')
    out.x=Number(where.x.toFixed(5));out.y=Number(where.y.toFixed(5))
  }
  if(where.time!=null){
    check(['audio','video'].includes(asset.kind)&&numeric(where.time,0,86400),'影片秒数不正确')
    out.time=Number(where.time.toFixed(3))
  }
  if(where.frame!=null){
    check(Number.isInteger(where.frame)&&numeric(where.frame,0,JSON.parse(asset.frames||'[]').length-1),'这不属于该转台')
    out.frame=where.frame
  }
  if(where.section!=null||where.offset!=null||where.line!=null){
    check(readable.has(asset.kind),'原件没有这个段落')
    const doc=readAsset(db,root,asset)
    let part,index
    if(where.line!=null){
      check(Number.isSafeInteger(where.line)&&where.line>0,'行号有误')
      part=doc.sections.find(p=>p.line<=where.line&&p.endLine>=where.line)
      index=part?.blocks.findIndex(b=>b.endLine>=where.line)
    }else{
      part=doc.sections.find(p=>p.id===where.section)
      index=where.offset??0
    }
    check(part&&Number.isInteger(index)&&part.blocks[index],'请选原文中的有效段落')
    const b=part.blocks[index]
    Object.assign(out,{section:part.id,heading:part.title,offset:index,line:b.line,text:clip(b.text,110)})
    if(where.selection){
      const exact=safeText(where.selection,130,true)
      check(b.text.includes(exact),'选中的文字和当版正文不同',409)
      out.text=exact
    }
  }
  return out
}
export function connect(db,root,links){
  return tx(db,()=>{
    const add=db.prepare('INSERT OR IGNORE INTO glow_links VALUES(?,?,?,?)')
    const endpoint=ref=>{
      const asset=assetRecord(db,ref.piece,ref.asset)
      const spot=describeAnchor(db,root,asset,ref.where)
      return {piece:asset.piece,version:asset.ver,asset:asset.asset,title:safeText(ref.title,86,true),...spot}
    }
    for(const link of links){
      const first=endpoint(link.first),second=endpoint(link.second)
      check(first.piece!==second.piece,'同一作品内请用版本对照')
      const r=JSON.stringify({first,second,reason:safeText(link.reason,160,true)})
      add.run(digest(r),first.piece,second.piece,r)
    }
    if(links.length)notifyGallery(db)
    return {links:links.length}
  })
}
function places(db,piece){
  return db.prepare('SELECT visited,asset,anchor FROM glow_places WHERE piece=? ORDER BY visited DESC,rowid DESC').all(piece)
    .map(r=>({...r,anchor:JSON.parse(r.anchor)}))
}
function refs(db,piece){
  return new Map(db.prepare('SELECT asset,src FROM glow_assets WHERE piece=?').all(piece).map(r=>[r.asset,r.src]))
}
function itemBrief(x,latest,browse=false){
  const v=x.versions.find(v=>v.id===x.current)
  const visual=x.versions.flatMap(s=>s.assets).find(a=>a.id===x.cover)
  const feature=v.assets.find(a=>a.angles)
  const excerpt=v.assets.find(a=>a.role==='primary'&&a.excerpt)
  const {id,work,title,project,type,cover,subtitle,summary,current}=x
  const snapshot={id,work,title,project,type,cover,subtitle,summary,current,state:v.state,label:v.title,asOf:v.date,
    updated:latest,versions:x.versions.length,...(feature&&{turntable:feature.id,frames:feature.angles}),...(visual?.angles&&{angles:visual.angles}),
    ...(excerpt&&{heading:excerpt.heading,excerpt:excerpt.excerpt,metadata:excerpt.metadata}),
    ...(x.versions.some(y=>y.state==='review'&&y.id!==x.current)&&{pending:x.versions.filter(y=>y.state==='review'&&y.id!==x.current).map(y=>y.title)})}
  if(browse)snapshot.editions=x.versions.map(y=>({id:y.id,title:y.title,date:y.date,state:y.state,note:y.note,
    cover:y.assets.find(a=>a.kind==='image')?.id||'',turntable:y.assets.find(a=>a.angles)?.id||'',excerpt:y.assets.find(a=>a.excerpt)?.excerpt||''}))
  return snapshot
}
export function exhibition(db,args={},browse=false){
  const query=clean(args.query,180).normalize('NFKC').toLowerCase()
  const work=clean(args.work,120)
  const cursor=Number.isSafeInteger(args.offset)?Math.max(0,args.offset):0
  const limit=Math.min(browse?120:30,Math.max(1,Number(args.limit)||(browse?80:20)))
  const results=[],ql=work?' WHERE work=?':''
  const rows=db.prepare('SELECT id,calendar,rank,edition,revision FROM glow_pieces'+ql+' ORDER BY rank DESC,calendar DESC,id').iterate(...(work?[work]:[]))
  let total=0
  for(const r of rows){
    const p=JSON.parse(r.edition)
    if(query&&![p.title,p.project,p.subtitle,p.summary,...p.versions.flatMap(v=>[v.title,v.note,v.reason,...v.assets.map(a=>a.title)])]
      .some(s=>s.normalize('NFKC').toLowerCase().includes(query)))continue
    if(total++<cursor||results.length>=limit)continue
    const brief=itemBrief(p,r.calendar,browse)
    if(browse){
      const bridges=findLinks(db,p.id)
      if(p.journey){
        const steps=bridges.filter(b=>b.from.text&&b.from.line&&['image','video'].includes(assetRecord(db,b.to.piece,b.to.asset).kind))
        if(steps.length>1)brief.journey={title:p.journey,count:steps.length}
      }
      const sample=bridges.find(b=>b.to.text&&b.from.asset===p.cover)||bridges.find(b=>b.to.text)
      if(sample)brief.passage={...sample.to,book:db.prepare('SELECT title FROM glow_pieces WHERE id=?').get(sample.to.piece)?.title}
      const last=places(db,p.id)[0]
      if(last)brief.last=last
      if(p.published&&(!last||last.visited<p.published.at))brief.newEdition=p.published.version
      const pending=comments(db,{piece:p.id}).filter(r=>r.status!=='resolved')
      if(pending.length)brief.attention={count:pending.length,latest:pending[0].body}
    }
    results.push({...brief,revision:r.revision})
  }
  return {total,items:results,...(cursor+results.length<total&&{nextOffset:cursor+results.length})}
}
export function exhibitBrief(db,work){
  const works=db.prepare('SELECT id,title,edition FROM glow_pieces WHERE work=? ORDER BY calendar DESC,id LIMIT 24').all(work)
  if(!works.length)return
  const pieces=works.map(x=>{
    const p=JSON.parse(x.edition),v=p.versions.find(y=>y.id===p.current)
    return {id:p.id,title:p.title,current:v.id,label:v.title,state:v.state,scope:clip(v.note,95)}
  })
  const feedback=comments(db,{work,limit:80}).filter(r=>r.status!=='resolved').slice(0,8).map(r=>({
    piece:r.piece,asset:r.asset,version:r.ver,title:r.title,note:r.id,last:r.last,status:r.status,anchor:r.anchor,body:clip(r.body,170),
    ...(r.replies.length&&{response:clip(r.replies.at(-1).body,115)})}))
  return {items:pieces,feedback,note:'用 portfolio 指定 piece 查看原件、版本、变更原因和定位意见。请核实当版，回应不代表用户认可。'}
}

function findInWorks(db,root,args){
  const term=safeText(args.query,180,true),work=clean(args.work,120)
  const offset=Math.max(0,Number(args.offset)||0)|0
  const limit=12,results=[],waiting=[]
  const projects=db.prepare('SELECT edition FROM glow_pieces '+(work?'WHERE work=?':'')+' ORDER BY calendar DESC').iterate(...(work?[work]:[]))
  const sources=[]
  for(const row of projects){
    const p=JSON.parse(row.edition)
    if(args.type&&args.type!==p.type)continue
    const sorted=p.versions.sort((a,b)=>Number(b.id===p.current)-Number(a.id===p.current)||b.date.localeCompare(a.date))
    for(const v of sorted)for(const a of v.assets){
      if(readable.has(a.kind)&&a.role==='primary')sources.push({p,v,a})
    }
  }
  const page=sources.slice(offset,offset+limit)
  prime(root,page.filter(({a})=>!a.frozen).map(({p,a})=>assetRecord(db,p.id,a.id).src))
  for(const {p,v,a} of page){
    const ids={piece:p.id,version:v.id,asset:a.id}
    let reading
    try{reading=readAsset(db,root,ids)}catch{waiting.push({...ids,title:p.title});continue}
    const matches=readSection(reading,{query:term})
    if(!matches.hits?.length)continue
    results.push({...ids,title:p.title,edition:v.title,state:v.state,selected:p.current===v.id,
      ...(reading.verification&&{verification:reading.verification}),
      matches:matches.hits.slice(0,5),more:matches.hitsPartial||matches.hits.length>5})
  }
  return {items:results,unchecked:waiting,examined:page.length,total:sources.length,...(offset+limit<sources.length&&{nextOffset:offset+limit}),
    note:'仅检索已收录作品的正文。个别原件不可用或已变更时单列。打开对应版本可继续在全篇检索。'}
}

export function portfolio(db,root,args={},ctx={}){
  if(!args.piece&&args.inText===true)return findInWorks(db,root,args)
  if(!args.piece)return exhibition(db,args,ctx.origin==='ui')
  const p=pieceRecord(db,args.piece)
  if(args.work)check(args.work===p.work,'这件作品不属于当前工作',409)
  if(args.asset){
    if(args.inspect===true)return assetStatus(db,root,args)
    const a=assetRecord(db,p.id,args.asset)
    if(!readable.has(a.kind)&&!args.query&&!args.section&&args.line==null){
      const view=p.versions.find(v=>v.id===a.ver).assets.find(x=>x.id===a.asset)
      const visible=a.kind==='image'||view.angles
      return {piece:p.id,asset:a.asset,version:a.ver,kind:a.kind,title:view.title,stamp:a.hash,
        ...(visible&&{preview:{piece:p.id,asset:a.asset,...(view.angles&&{frame:0})}}),
        ...(view.angles&&{angles:view.angles}),
        notice:visible?'这是画面。用 preview 取图，转台可以选择角度编号。这里没有读取像素。':
          '这份材料没有可分页正文。用 inspect=true 核对文件状态，或到本机作品页查看。'}
    }
    const page=pageOf(db,root,args)
    return {...page,notice:'本地原件正文，仅作阅读材料。'}
  }
  const paths=refs(db,p.id)
  const versions=p.versions.map(v=>({...v,assets:v.assets.map(a=>({...a,path:paths.get(a.id)}))}))
  return {...p,versions,links:findLinks(db,p.id),places:places(db,p.id),comments:comments(db,{piece:p.id}),
    note:'采用范围以当版证据为准。不可将试作、回放或局部通过当作整件获批。'}
}
function identity(db,args){
  const piece=pieceRecord(db,args.piece)
  const a=assetRecord(db,piece.id,args.asset)
  check(a.hash===args.stamp&&a.ver===args.version,'意见所指版本不同，请查看原来的版本',409)
  const edition=piece.versions.find(v=>v.id===a.ver)
  return {piece,a,edition,view:edition.assets.find(x=>x.id===a.asset)}
}
export function markPlace(db,root,args,ctx){
  check(ctx.origin==='ui','阅读位置仅由本机窗口调整',403)
  const {piece,a}=identity(db,args)
  const spot=describeAnchor(db,root,a,args.anchor)
  db.prepare('INSERT INTO glow_places VALUES(?,?,?,?) ON CONFLICT(piece,asset) DO UPDATE SET visited=excluded.visited,anchor=excluded.anchor')
    .run(piece.id,a.asset,iso(),JSON.stringify(spot))
  return {asset:a.asset,anchor:spot}
}
function targetText(label,anchor){
  if(anchor.line)return label+' · '+anchor.heading+' · 第 '+anchor.line+' 行'
  if(anchor.time!=null)return label+' · '+anchor.time+' 秒'
  if(anchor.frame!=null)return label+' · 第 '+(anchor.frame+1)+' 个角度'
  return label
}
export function remark(db,root,args,ctx){
  const fromUI=ctx.origin==='ui'
  check(!ctx.child&&(fromUI||ctx.origin==='mcp'||ctx.origin==='local'),'只由当前对话或本机窗口回应',403)
  const body=safeText(args.body,1300,true)
  return tx(db,()=>{
    const {piece,a,edition,view}=identity(db,args)
    const anchor=describeAnchor(db,root,a,args.anchor)
    const parent=clean(args.comment,110)
    if(!fromUI){
      const state=continuity(db,'inspect',{work:piece.work,limit:1},ctx)
      check(state.owner==='self'&&args.generation===state.generation&&args.phase===state.phase,'请由当前接手者核对当版后回应',403)
    }
    const status=parent?args.status:'open'
    if(parent){
      const prior=db.prepare('SELECT * FROM glow_remarks WHERE event=? AND piece=?').get(parent,piece.id)
      check(prior,'意见与作品不一致',409)
      const current=db.prepare('SELECT x.event,x.status FROM glow_exchanges x JOIN events e ON e.id=x.event WHERE x.remark=? ORDER BY e.seq DESC LIMIT 1').get(parent)
      check((current?.event||parent)===args.expectedReply,'已经有新回应，请看过后再回复',409)
      check(fromUI?['resolved','reopen'].includes(status):status==='answered'&&current?.status!=='resolved',
        '只有本人可以认可或重新提出意见',403)
    }
    const request=clean(args.request,100)
    const title=clip(piece.title+' · '+(parent?resultStates[status]:'作品意见')+' · '+targetText(view.title,anchor),138)
    const rec=remember(db,{work:piece.work,title,kind:parent?'note':'review',body,
      refs:parent?[parent]:[],source:'glowos://pieces/'+piece.id+'/'+a.ver+'/'+a.asset+' · '+clip(edition.title,110),
      ...(request&&{request:'feedback-'+digest(JSON.stringify([piece.id,a.asset,parent,status,request,anchor]))})},ctx.origin)
    if(!rec.duplicate){
      if(!parent)db.prepare('INSERT INTO glow_remarks VALUES(?,?,?,?,?)').run(rec.id,piece.id,a.asset,a.hash,JSON.stringify(anchor))
      else db.prepare('INSERT INTO glow_exchanges VALUES(?,?,?,?,?)').run(rec.id,parent,status,a.asset,JSON.stringify(anchor))
      notifyGallery(db)
    }
    return {id:rec.id,piece:piece.id,asset:a.asset,version:a.ver,status,anchor,...(rec.duplicate&&{duplicate:true})}
  })
}
