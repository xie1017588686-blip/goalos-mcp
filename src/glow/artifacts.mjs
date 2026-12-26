import {proofs} from './proofs.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {check, clean, digest, instant, iso, tx, uid} from './store.mjs'
import {getWork, createWork, safeText, clip} from './journal.mjs'
import {openMedia,primeMedia,TEXT_LIMIT} from './media.mjs'
import {parseReading, readSection} from './reader.mjs'
import {continuity} from './continuity.mjs'

// An edition names the material that was actually delivered. A later addition
// does not replace a selected edition unless its publisher explicitly says so.
// No crawling of files or histories. All reads resolve registered ids only.
const kinds=['character','scene','book','report','model','film','art','software','audio','collection']
const states=['accepted','current','review','prior','draft','retired','replay']
export const readable=new Set(['text','html','report'])
const cacheMax=64*1024*1024, small=3*1024*1024
const label=(x,n=110)=>safeText(x,n,true)
export function slug(x){
  check(typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,75}$/i.test(x),'请用作品或版本的稳定编号')
  return x
}
export function ensureArtifacts(db){
  if(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('glow_pieces','glow_assets','glow_copies','glow_remarks','glow_places','glow_exchanges','glow_links','glow_previews')").get().n===8)return
  tx(db,()=>db.exec(
    'CREATE TABLE IF NOT EXISTS glow_pieces(id TEXT PRIMARY KEY, work TEXT NOT NULL REFERENCES works(id),title TEXT NOT NULL,calendar TEXT NOT NULL,rank INTEGER NOT NULL,revision TEXT NOT NULL,edition TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_pieces_work ON glow_pieces(work);'+
    'CREATE TABLE IF NOT EXISTS glow_assets(piece TEXT NOT NULL REFERENCES glow_pieces(id), asset TEXT NOT NULL, ver TEXT NOT NULL, kind TEXT NOT NULL, src TEXT NOT NULL, mime TEXT NOT NULL, etag TEXT NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, frozen INTEGER NOT NULL, frames TEXT, PRIMARY KEY(piece,asset));'+
    'CREATE TABLE IF NOT EXISTS glow_copies(hash TEXT PRIMARY KEY, data BLOB NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS glow_previews(original TEXT NOT NULL REFERENCES glow_copies(hash), quality TEXT NOT NULL, hash TEXT NOT NULL REFERENCES glow_copies(hash), PRIMARY KEY(original,quality));'+
    'CREATE TABLE IF NOT EXISTS glow_links(id TEXT PRIMARY KEY, first TEXT NOT NULL REFERENCES glow_pieces(id), second TEXT NOT NULL REFERENCES glow_pieces(id), detail TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_link_from ON glow_links(first);CREATE INDEX IF NOT EXISTS glow_link_to ON glow_links(second);'+
    'CREATE TABLE IF NOT EXISTS glow_places(piece TEXT NOT NULL, asset TEXT NOT NULL, visited TEXT NOT NULL, anchor TEXT NOT NULL, PRIMARY KEY(piece,asset),FOREIGN KEY(piece,asset) REFERENCES glow_assets(piece,asset));'+
    'CREATE TABLE IF NOT EXISTS glow_remarks(event TEXT PRIMARY KEY REFERENCES events(id), piece TEXT NOT NULL, asset TEXT NOT NULL, stamp TEXT NOT NULL, anchor TEXT NOT NULL, FOREIGN KEY(piece,asset) REFERENCES glow_assets(piece,asset));'+
    'CREATE INDEX IF NOT EXISTS glow_remarks_piece ON glow_remarks(piece);'+
    'CREATE TABLE IF NOT EXISTS glow_exchanges(event TEXT PRIMARY KEY REFERENCES events(id), remark TEXT NOT NULL REFERENCES glow_remarks(event), status TEXT NOT NULL, asset TEXT, anchor TEXT);'+
    'CREATE INDEX IF NOT EXISTS glow_exchanges_remark ON glow_exchanges(remark);'
  ))
}
export function notifyGallery(db){
  db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('gallery',?)").run(uid('v'))
}
export function pieceRecord(db,id){
  const row=db.prepare('SELECT * FROM glow_pieces WHERE id=?').get(slug(id))
  check(row,'这件作品还没有收录',404)
  return {...JSON.parse(row.edition),revision:row.revision}
}
export function assetRecord(db,piece,asset){
  const row=db.prepare('SELECT * FROM glow_assets WHERE piece=? AND asset=?').get(slug(piece),slug(asset))
  check(row,'此版本里没有这份原件',404)
  return row
}
function checkedPath(work,value){
  const p=label(value,650)
  const list=p.split('/')
  check(list.length>1&&list[0]===(work.folder||work.project).split('/')[0]&&list.every(s=>s&&s[0]!=='.'&&!/[\\:%\0]/u.test(s)),
    '只可登记这项工作所处的项目内的相对路径',403)
  check(!list.some(s=>/^(?:应用数据|运行数据|待删除|日志|会话记录|归档会话|sessions|rollouts|auth|secrets?|AGENTS\.md|SKILL\.md)$/i.test(s)),'不能把对话、配置和内部材料当作作品',403)
  return p
}
function readBytes(m){
  const b=Buffer.alloc(m.size)
  for(let j=0;j<b.length;){
    const n=fs.readSync(m.fd,b,j,b.length-j,j)
    check(n>0,'原件正在变化，请稍后重试',409)
    j+=n
  }
  if(m.sha256)check(digest(b)===m.sha256,'打开期间原件内容发生了变化',409)
  return b
}
function getCopy(db,hash){
  const b=db.prepare('SELECT data FROM glow_copies WHERE hash=?').get(hash)?.data
  check(b&&digest(b)===hash,'留版已受损，请核对原件',409)
  return Buffer.from(b.buffer,b.byteOffset,b.byteLength)
}
function decode(b){
  try{return new TextDecoder('utf-8',{fatal:true}).decode(b)}
  catch{check(false,'只展示可核对的 UTF-8 正文')}
}
const caches=new WeakMap()
function parse(db,hash,bytes,kind,title){
  const lru=caches.get(db)||new Map()
  caches.set(db,lru)
  const key=[hash,kind,title].join('/')
  if(lru.has(key))return lru.get(key)
  const text=decode(bytes())
  safeText(text,8*1024*1024)
  const document=parseReading({text,kind,title})
  // Entity decoding and joining inline spans can expose a sensitive label.
  if(document.metadata.format==='static-controls')
    safeText(document.sections[0].blocks.map(b=>b.text).join(' '),8*1024*1024)
  if(text.length<950000){
    if(lru.size>=3)lru.delete(lru.keys().next().value)
    lru.set(key,document)
  }
  return document
}
function tease(doc){
  const main=doc.sections.find(x=>x.role==='chapter'||x.role==='overview')||doc.sections[0]
  const first=main?.blocks.filter(b=>b.type==='p'||b.type==='item').slice(0,4).map(x=>x.text).join(' ')
  const chapters=doc.sections.filter(x=>x.role==='chapter')
  return {supported:doc.supported,sections:doc.sections.length,...(chapters.length&&{chapters:chapters.length}),
    ...(main&&{heading:main.title}),...(first&&{excerpt:clip(first,155)}),metadata:doc.metadata}
}
function copySaver(db){
  let remaining=cacheMax-db.prepare('SELECT ifnull(sum(length(data)),0) n FROM glow_copies').get().n
  const known=db.prepare('SELECT 1 FROM glow_copies WHERE hash=?')
  const add=db.prepare('INSERT INTO glow_copies VALUES(?,?)')
  return (media,bytes)=>{
    if(known.get(media.sha256))return true
    if(media.size>remaining||media.size>small)return false
    add.run(media.sha256,bytes())
    remaining-=media.size
    return true
  }
}
export function prime(root,paths){
  const names=[...new Set(paths.filter(Boolean))]
  for(let i=0;i<names.length;i+=96)primeMedia(root,names.slice(i,i+96))
}
// Used only by the local, explicit importer of generated turntable frames.
// MCP callers cannot supply an alternate filesystem root or a path to a frame.
function framesFor(save,item){
  if(!item)return null
  check(item.frames?.length>=4&&item.frames.length<=60,'转台角度数量不对')
  prime(item.root,item.frames)
  const frames=[]
  for(const file of item.frames){
    const media=openMedia(item.root,file,{kind:'image',hash:true})
    try{
      check(media.mime==='image/webp'&&media.size<=160000&&save(media,()=>readBytes(media)),'转台预览超出轻量留版额度')
      frames.push(media.sha256)
    }finally{media.close()}
  }
  return frames
}
function registerAsset(db,root,work,piece,ver,a,known,save,turntables,trusted){
  const id=slug(a.id),title=label(a.title),role=a.role||'primary'
  check(!known.has(id)&&['primary','cover','extra'].includes(role),'同一作品的资源不能重名，角色须明确',409)
  const src=checkedPath(work,a.path)
  const frames=framesFor(save,turntables.get(id))
  const still=frames?{angles:frames.length}:{}
  let mime='',etag='',size=0,hash='',frozen=false,kind=a.kind,info={}
  if(kind==='source'&&trusted){
    // A locator is inert text, never a capability to open a raw project file.
    check(/\.(blend|json)$/i.test(src),'仅支持已核对的原件定位')
    hash=digest('location:'+src)
  }else{
    const media=openMedia(root,src,{kind,hash:true})
    try{
      kind=media.kind
      mime=media.mime;etag=media.etag;size=media.size;hash=media.sha256
      let loaded
      const bytes=()=>loaded??=readBytes(media)
      if(readable.has(kind)){
        const doc=parse(db,hash,bytes,kind,title)
        check(doc.supported&&doc.sections.length,'未能识别为可读正文，请核对格式')
        info=tease(doc)
      }
      // The cap is global. No background copying or automatic eviction.
      if(a.freeze!==false&&role!=='extra'&&(kind==='image'||kind==='text')&&size<=small)
        frozen=save(media,bytes)
    }finally{media.close()}
  }
  db.prepare('INSERT INTO glow_assets VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(piece,id,ver,kind,src,mime,etag,hash,size,frozen?1:0,frames?JSON.stringify(frames):null)
  const view={id,title,role,kind,stamp:hash,bytes:size,...(frozen&&{frozen:true}),...still,...info}
  known.set(id,view)
  return view
}
function publishOne(db,root,work,item,options={}){
  const key=slug(item.id)
  const prior=db.prepare('SELECT * FROM glow_pieces WHERE id=?').get(key)
  const base=prior&&JSON.parse(prior.edition)
  check(!base||prior.work===work.id,'作品编号属于不同工作',409)
  if(base)check(prior.revision===item.expectedRevision,'这件作品已经更新，请核对版本后再添加',409)
  else check(!item.expectedRevision,'新作品没有旧修订号')
  const title=base?.title||label(item.title,120),type=base?.type||item.type
  check(kinds.includes(type),'请选择作品类型')
  const project=work.project
  const versions=[...base?.versions||[]]
  const known=new Map(versions.flatMap(v=>v.assets.map(a=>[a.id,a])))
  const selected=options.trusted===true
  const src=item.versions
  check(Array.isArray(src)&&src.length>0&&src.length<=(selected?60:1),'一次只增加一份明确的新版本')
  const revision=uid('ed'),rank=selected?Number(item.rank)||0:200
  if(!base)db.prepare('INSERT INTO glow_pieces VALUES(?,?,?,?,?,?,?)').run(key,work.id,title,iso(),rank,revision,'{}')
  const save=copySaver(db)
  const turntables=options.turntables||new Map()
  for(const v of src){
    const id=slug(v.id),state=v.state||'review'
    check(states.includes(state)&&!versions.some(old=>old.id===id),'版本状态不可用或编号重复',409)
    check(Array.isArray(v.assets)&&v.assets.length>0&&v.assets.length<=36,'每版可登记 1 至 36 件作品原件')
    const date=instant(v.date,iso())
    check(Date.parse(date)<=Date.now()+60000,'未来的作品不能冒充已交付')
    const proof=safeText(v.source,440)
    check(state!=='accepted'||proof,'标为已采用必须有验收出处')
    if(!selected)check(state!=='accepted','AI 或快速收录不能替人验收。新稿按待看或现行登记。')
    const assets=v.assets.map(a=>registerAsset(db,root,work,key,id,a,known,save,turntables,selected))
    check(assets.some(a=>a.kind!=='source'||a.angles),'至少要有能实际查看的内容')
    versions.push({id,title:label(v.title),date,state,note:safeText(v.note,400),reason:safeText(v.reason,400),keep:safeText(v.keep,400),source:proof,assets})
  }
  const current=item.current||base?.current||src[0].id
  const primary=versions.find(v=>v.id===current)
  check(primary,'请指明当前要看的版本')
  if(!selected&&base&&base.current!==current){
    check(!['retired','prior','review','draft','replay'].includes(primary.state),'试作和旧版不能覆盖现行稿')
    if(base.versions.some(v=>v.id===base.current&&v.state==='accepted'))check(options.human,'已有采用稿，试作请保留在旁边',409)
  }
  const cover=item.cover||(base?.current===current?base.cover:'')||primary.assets.find(a=>a.kind==='image'||a.angles)?.id||''
  if(cover)check(known.get(cover)?.kind==='image'||known.get(cover)?.angles,'封面须引用已登记的图像或转台')
  const calendar=versions.map(v=>v.date).sort().at(-1)
  const document={id:key,work:work.id,project,title,type,cover,current,
    ...(!selected&&{published:{at:iso(),version:src[0].id}}),
    ...(selected&&item.journey?{journey:label(item.journey,64)}:base?.journey?{journey:base.journey}:{}),
    subtitle:safeText(item.subtitle??base?.subtitle,140),summary:safeText(item.summary??base?.summary,420),versions}
  db.prepare('UPDATE glow_pieces SET edition=?,revision=?,calendar=?,rank=? WHERE id=?').run(JSON.stringify(document),revision,calendar,rank,key)
  notifyGallery(db)
  return {id:key,work:work.id,current,revision,versions:versions.length,assets:known.size}
}

function generateProofs(db,pieces){
  const select=db.prepare("SELECT DISTINCT a.hash,a.mime FROM glow_assets a WHERE a.piece=? AND a.frozen=1 AND a.kind='image' "+
    "AND NOT EXISTS(SELECT 1 FROM glow_previews p WHERE p.original=a.hash)")
  const pending=new Map()
  const save=copySaver(db)
  const put=db.prepare('INSERT OR IGNORE INTO glow_previews VALUES(?,?,?)')
  for(const piece of pieces){
    for(const r of select.all(piece.id))pending.set(r.hash,r.mime)
  }
  const items=[...pending]
  for(let i=0;i<items.length;i+=24){
    const input=items.slice(i,i+24).map(([key,mime])=>({key,mime,bytes:getCopy(db,key)}))
    for(const [original,images] of proofs(input)){
      for(const [level,data] of Object.entries(images)){
        if(!Buffer.isBuffer(data)||!['mini','cover'].includes(level))continue
        const hash=digest(data)
        if(save({sha256:hash,size:data.length},()=>data))put.run(original,level,hash)
      }
    }
  }
}
export function registerCollection(db,root,items,options={}){
  check(Array.isArray(items)&&items.length>0,'选一件作品开始')
  const catalog=items.map(item=>{
    const work=getWork(db,item.work)
    check(work.present&&work.id!=='inbox'&&(!item.project||item.project===work.project),'工作归属未核实')
    const paths=item.versions.flatMap(v=>v.assets.filter(a=>a.kind!=='source').map(a=>checkedPath(work,a.path)))
    return {work,item,paths}
  })
  prime(root,catalog.flatMap(x=>x.paths))
  return tx(db,()=>{
    const pieces=catalog.map(x=>publishOne(db,root,x.work,x.item,{...options,trusted:true}))
    generateProofs(db,pieces)
    return pieces
  })
}
export function publish(db,root,args,ctx){
  check(!ctx.child&&['local','mcp','ui'].includes(ctx.origin),'受派方先交回当前负责人',403)
  if(ctx.origin==='ui'&&!args.work&&!args.piece){
    const first=label(args.assets?.[0]?.path,650),project=first.split('/')[0]
    checkedPath({project},first)
    return tx(db,()=>{
      const parent=db.prepare("SELECT id FROM works WHERE category='project' AND present=1 AND folder=? LIMIT 1").get(project)
      const work=createWork(db,{title:label(args.title),project,parent:parent?.id})
      return publish(db,root,{...args,work:work.id},ctx)
    })
  }
  const work=getWork(db,clean(args.work,120,true))
  check(work.present&&work.id!=='inbox','先确认归属工作')
  const piece=args.piece?slug(args.piece):uid('piece')
  const version=slug(args.version||uid('edition'))
  const assets=args.assets
  check(Array.isArray(assets)&&assets.length&&assets.length<=36,'请给出本版实际文件')
  const turntables=new Map()
  const list=assets.map(a=>{
    check(a&&typeof a==='object'&&!Array.isArray(a),'请核对原件说明')
    const id=slug(a.id||uid('media'))
    if(a.views!=null){
      check(Array.isArray(a.views)&&a.views.length>=4&&a.views.length<=60&&a.kind==='model','只给本地模型添加 4 至 60 帧转台')
      turntables.set(id,{root,frames:a.views.map(p=>checkedPath(work,p))})
    }
    return {path:checkedPath(work,a.path),title:a.title||path.basename(a.path),id,kind:a.kind,role:a.role||'primary',freeze:a.freeze!==false}
  })
  prime(root,list.map(x=>x.path))
  return tx(db,()=>{
    if(ctx.origin!=='ui'){
      const r=continuity(db,'inspect',{work:work.id,limit:1},ctx)
      check(r.owner!=='other'&&(!r.generation||args.generation===r.generation&&args.phase===r.phase),'接手人或阶段有变化，请回到工作交付',409)
    }
    const output=publishOne(db,root,work,{id:piece,title:args.title,type:args.type||'collection',cover:args.cover,
      subtitle:args.subtitle,summary:args.summary,expectedRevision:args.expectedRevision,current:args.select===true?version:undefined,
      versions:[{id:version,title:args.versionTitle||'第一版',date:args.date,state:args.state||'review',note:args.note,reason:args.reason,keep:args.keep,source:args.source,assets:list}]},{human:ctx.origin==='ui',turntables})
    generateProofs(db,[output])
    return {...output,version,registered:list.map(a=>a.id)}
  })
}
function readRestored(db,root,a,item,error){
  if(error.code!=='MEDIA_VERSION'||a.frozen!==0||!/^"[a-f0-9]{64}"$/.test(a.etag)||
    !/^[a-f0-9]{64}$/.test(a.hash)||a.hash!==item.stamp||a.kind!==item.kind||
    a.size!==item.bytes||a.size!==error.size||a.size>TEXT_LIMIT)throw error
  const m=openMedia(root,a.src,{expect:error.currentEtag,kind:a.kind})
  try{
    if(m.size!==a.size||m.mime!==a.mime)throw error
    // Verify the complete buffer on every retry, even on a parse cache hit.
    const bytes=readBytes(m)
    if(digest(bytes)!==a.hash)throw error
    m.verifyRead()
    const doc=parse(db,a.hash,()=>bytes,a.kind,item.title)
    return {...doc,verification:'原路径的文件标识或时间已变。本次读取已核对完整内容，字节数和 SHA-256 与登记版一致。'}
  }finally{m.close()}
}
export function readAsset(db,root,args){
  const a=assetRecord(db,args.piece,args.asset)
  check(readable.has(a.kind),'请选择可阅读的正文')
  const item=pieceRecord(db,a.piece).versions.find(v=>v.id===a.ver).assets.find(x=>x.id===a.asset)
  let doc
  if(a.frozen)doc=parse(db,a.hash,()=>getCopy(db,a.hash),a.kind,item.title)
  else{
    let m
    try{m=openMedia(root,a.src,{expect:a.etag,kind:a.kind})}
    catch(error){return readRestored(db,root,a,item,error)}
    try{doc=parse(db,a.hash,()=>readBytes(m),a.kind,item.title)}finally{m.close()}
  }
  return doc
}
export function pageOf(db,root,args){
  const doc=readAsset(db,root,args)
  let {section,offset}=args
  if(args.line!==undefined){
    const line=Number(args.line)
    check(Number.isSafeInteger(line)&&line>0,'行号有误')
    const part=doc.sections.find(x=>x.line<=line&&x.endLine>=line)||doc.sections.find(x=>x.line>=line)
    check(part,'正文没有这处位置',404)
    section=part.id;offset=part.blocks.findIndex(b=>b.endLine>=line)
    if(offset<0)offset=0
  }
  if(section==='first')section=(doc.sections.find(s=>s.role==='chapter'||s.role==='overview')||doc.sections[0]).id
  const reading=readSection(doc,{section,offset,limit:args.limit,query:clean(args.query,240)})
  if(args.compact&&section)delete reading.toc
  return {...reading,asset:args.asset,piece:args.piece,...(doc.verification&&{verification:doc.verification})}
}
export function openExhibit(db,root,args){
  const a=assetRecord(db,args.piece,args.asset)
  if(args.frame!=null){
    const frames=JSON.parse(a.frames||'[]')
    check(Number.isInteger(args.frame)&&args.frame>=0&&args.frame<frames.length,'这个角度没有登记',404)
    return {still:getCopy(db,frames[args.frame]),mime:'image/webp'}
  }
  check(['image','audio','video','model','document'].includes(a.kind),'请选择可展示的作品原件',403)
  if(a.kind==='image'&&a.frozen){
    const thumb=['mini','cover'].includes(args.quality)&&db.prepare('SELECT hash FROM glow_previews WHERE original=? AND quality=?').get(a.hash,args.quality)
    if(thumb)return {still:getCopy(db,thumb.hash),mime:'image/jpeg'}
    return {still:getCopy(db,a.hash),mime:a.mime}
  }
  return {stream:openMedia(root,a.src,{kind:a.kind,expect:a.etag})}
}
export function assetStatus(db,root,args){
  const a=assetRecord(db,args.piece,args.asset)
  const result={path:a.src,kind:a.kind,frozen:!!a.frozen,sha256:a.kind==='source'?'':a.hash}
  if(a.kind==='source')return {...result,status:'locator'}
  let m
  try{
    m=openMedia(root,a.src,{kind:a.kind,hash:true})
    return {...result,status:m.sha256===a.hash?(m.etag===a.etag?'same':'moved'):'changed'}
  }catch{return {...result,status:'unavailable'}}
  finally{m?.close()}
}

// One explicit, bounded image for a visual review. Never serialize a native
// project, a path request, a whole turntable or unrestricted source material.
export function preview(db,root,args){
  const a=assetRecord(db,args.piece,args.asset)
  const p=pieceRecord(db,a.piece)
  const edition=p.versions.find(v=>v.id===a.ver)
  check(args.frame!=null&&a.frames||a.kind==='image'&&a.size<=small,'请选已登记的小图，模型请给一个转台帧号')
  const media=openExhibit(db,root,args)
  const source=media.stream
  try{
    const bytes=media.still??readBytes(source)
    check(bytes.length<=small&&(!source||digest(bytes)===a.hash),'原件已变化，请重核')
    const mimeType=media.mime||source.mime
    check(['image/png','image/jpeg','image/webp','image/gif'].includes(mimeType),'不支持这项预览格式')
    return {info:{piece:p.id,title:p.title,asset:a.asset,version:edition.id,state:edition.state,
      frame:args.frame,stamp:args.frame!=null?digest(bytes):a.hash,scope:edition.note,
      note:args.frame!=null?'由登记的源模型离线生成的单角度预览。':'工作台所展示的登记图像。'},mimeType,bytes}
  }finally{source?.close()}
}
