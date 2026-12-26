import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_LAYOUT } from '../config.mjs'
import { blockedName, securePath, TEXT_LIMIT } from '../ui/fs-api.mjs'
import { check, digest, iso, tx, uid } from './store.mjs'

const XL_PROJECT = '项目'
const XL_TASK_DIR = '任务结果/00_AI自动化框架'
const DENIED = /^(?:应用数据|运行数据|本地缓存|待删除|密钥|凭据|supabase|cache|caches|temp|tmp|logs|secrets|credentials|owner-preview-.+)$/i
const PRIVATE_NAME = /凭据|口令|密钥|私钥|访问令牌|password|access[-_.]?token/i
const PRIVATE_PATH = /密码|授权码|验证码|机密|密文|私密|令牌|权限|登录态|账号|个人隐私|(?:api|private)[_. -]?key|passwd|token|oauth|bearer|cookie|(?:^|[. _-])(?:private|runtime|backup|auth|session|sessions|config|env|passwd|vault|login|credentials?|id_rsa|id_ed25519|key|pem|dpapi)(?:[. _-]|$)/i
const SPECIAL_FILE = /^(?:con|prn|aux|nul|(?:com|lpt)[0-9¹²³])(?:\.|$)|^(?:agents|claude|gemini|skill)\.md$/i
const FILENAMES = new Set(Object.values(DEFAULT_LAYOUT.files).flat().concat([
  '任务书.md', '任务书-当前.md', '任务书_当前.md', 'brief-current.md', 'brief_current.md',
  'TASK.md', 'CURRENT.md', '任务与交接.md', '交接.md', '验收.md', '任务说明.md',
  '发布验收.json', '新会话接续实测.json', '验收结果.json', '交付说明.md', 'delivery.json', 'acceptance.json',
]).map(s => s.toLowerCase()))
const UNAVAILABLE = new Set(['ENOENT','ENOTDIR'])
const stamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join(':')
const identity = s => s.ino && s.birthtimeNs > 0n ? [s.dev,s.ino,s.birthtimeNs].join(':') : null
const rel = (root,target) => path.relative(root,target).split(path.sep).join('/')
const scopeKey = value => digest(value).slice(0,20)
const fold = name => process.platform === 'win32' ? name.toLowerCase() : name

function publicName(name) {
  return name && !name.startsWith('.') && !blockedName(name) && !DENIED.test(name) && !PRIVATE_NAME.test(name)
}

function canonicalRoot(root) {
  const base = realpathSync(path.resolve(root))
  check(lstatSync(base).isDirectory(),'工作区位置无效',400)
  return base
}

function optionalStat(target) {
  try {
    return lstatSync(target,{bigint:true})
  } catch(error) {
    if (!UNAVAILABLE.has(error.code)) throw error
    return null
  }
}

function directory(root,relative) {
  let target=root
  for(const segment of relative.split('/')){
    if(!publicName(segment) || /[\\/]/.test(segment)) return null
    target=path.join(target,segment)
    const stat=optionalStat(target)
    if(!stat?.isDirectory() || stat.isSymbolicLink()) return null
  }
  return target
}

function children(dir) {
  try {
    return readdirSync(dir,{withFileTypes:true}).filter(entry => publicName(entry.name) && !entry.isSymbolicLink())
  } catch(error) {
    if(!UNAVAILABLE.has(error.code)) throw error
    return []
  }
}

function documentFiles(folder,entries) {
  const docs=[]
  for(const entry of entries){
    if(!entry.isFile() || !FILENAMES.has(entry.name.toLowerCase())) continue
    const stat=optionalStat(path.join(folder,entry.name))
    if(!stat?.isFile() || stat.nlink!==1n || stat.size>BigInt(TEXT_LIMIT)) continue
    docs.push({name:entry.name, stamp:stamp(stat), modified:Number(stat.mtimeMs)})
  }
  return docs.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))
}

function examine(root,folder,project,title,category,scope,parentFolder,entries=children(folder)){
  const stat=optionalStat(folder)
  if(!stat?.isDirectory() || stat.isSymbolicLink()) return null
  const docs=documentFiles(folder,entries)
  return {
    folder:rel(root,folder),project,title,category,scope,parentFolder,docs,
    identity:identity(stat),
    touched:iso(Math.max(Number(stat.mtimeMs),...docs.map(f=>f.modified))),
  }
}

function discover(root){
  const items=[]
  for(const entry of children(root)){
    if(!entry.isDirectory()) continue
    const project=entry.name
    const projectPath=directory(root,project)
    if(!projectPath) continue
    const entries=children(projectPath)
    const groups=entries.some(e=>e.isFile() && DEFAULT_LAYOUT.files.readme.some(n=>n.toLowerCase()===e.name.toLowerCase()))
    const seen=new Set()
    const taskItems=[]
    const projectScope='p-'+scopeKey(project)
    const layouts=project===XL_PROJECT ? [...DEFAULT_LAYOUT.taskDirs,XL_TASK_DIR] : DEFAULT_LAYOUT.taskDirs
    for(const layout of layouts){
      const base=directory(root,project+'/'+layout)
      if(!base) continue
      for(const child of children(base)){
        if(!child.isDirectory()) continue
        const folder=directory(root,project+'/'+layout+'/'+child.name)
        if(!folder || seen.has(fold(folder))) continue
        seen.add(fold(folder))
        const scope=layout===XL_TASK_DIR ? null : projectScope+'/t-'+scopeKey(rel(root,folder))
        const item=examine(root,folder,project,child.name,'task',scope,project)
        if(item) taskItems.push(item)
      }
    }
    if(groups || taskItems.length){
      const item=examine(root,projectPath,project,project,'project',projectScope,null,entries)
      if(item) items.push(item,...taskItems)
    }
  }
  return items
}

function setup(db){
  db.exec([
    'CREATE TABLE IF NOT EXISTS catalog_documents (',
    'work TEXT NOT NULL REFERENCES works(id), document TEXT NOT NULL, stamp TEXT NOT NULL,',
    'PRIMARY KEY(work,document));',
    'CREATE TABLE IF NOT EXISTS catalog_legacy(scope TEXT PRIMARY KEY, work TEXT NOT NULL);',
    'INSERT OR IGNORE INTO catalog_legacy(scope,work) SELECT scope,id FROM works WHERE scope IS NOT NULL AND folder IS NOT NULL;',
  ].join(' '))
}

function insertDocumentRows(db,work,docs){
  db.prepare('DELETE FROM catalog_documents WHERE work=?').run(work)
  const insert=db.prepare('INSERT INTO catalog_documents(work,document,stamp) VALUES(?,?,?)')
  for(const doc of docs) insert.run(work,doc.name,doc.stamp)
}

export function scanCatalog(db,root){
  const base=canonicalRoot(root)
  return tx(db,()=>{
    setup(db)
    const existing=db.prepare('SELECT * FROM works WHERE folder IS NOT NULL').all()
    const existingByIdentity=new Map()
    const byFolder=new Map()
    for(const row of existing){
      if(row.identity){
        const group=existingByIdentity.get(row.identity)??[]
        group.push(row)
        existingByIdentity.set(row.identity,group)
      }
      if(row.present) byFolder.set(fold(row.folder),row)
    }
    const incoming=discover(base)
    const newIdentityCount=new Map()
    for(const item of incoming){
      if(item.identity) newIdentityCount.set(item.identity,(newIdentityCount.get(item.identity)??0)+1)
    }
    const known=new Map()
    for(const item of incoming){
      const same=byFolder.get(fold(item.folder))
      const candidates=item.identity ? existingByIdentity.get(item.identity)??[] : []
      // Unverified IDs never follow a path. A present entry at the same path still
      // needs an identity match whenever the filesystem provides a reliable one.
      const matched=same && same.identity===item.identity ? same :
        candidates.length===1 && newIdentityCount.get(item.identity)===1 ? candidates[0] : null
      item.prior=matched
      item.id=matched?.id??uid('w')
      known.set(fold(item.folder),item)
    }

    const movedOrMissing=existing.filter(row=>row.present && known.get(fold(row.folder))?.id!==row.id)
    const moved=db.prepare('UPDATE works SET present=0,scope=NULL WHERE id=?')
    const retained=new Set(incoming.map(item=>item.id))
    let changed=0
    for(const row of movedOrMissing){
      moved.run(row.id)
      if(!retained.has(row.id)){
        insertDocumentRows(db,row.id,[])
        changed++
      }
    }
    const docsById=new Map()
    for(const row of db.prepare('SELECT work,document,stamp FROM catalog_documents').all()){
      const list=docsById.get(row.work)??new Map()
      list.set(row.document,row.stamp)
      docsById.set(row.work,list)
    }

    const upsert=db.prepare([
      'INSERT INTO works(id,project,title,created,folder,identity,scope,present,touched,parent,category)',
      'VALUES(?,?,?,?,?,?,?,1,?,?,?)',
      'ON CONFLICT(id) DO UPDATE SET project=excluded.project,title=excluded.title,folder=excluded.folder,',
      'identity=excluded.identity,scope=excluded.scope,present=1,touched=excluded.touched,parent=excluded.parent,category=excluded.category',
    ].join(' '))
    const legacyOwner=db.prepare('SELECT work FROM catalog_legacy WHERE scope=?')
    const addLegacy=db.prepare('INSERT OR IGNORE INTO catalog_legacy(scope,work) VALUES(?,?)')
    const renameNotes=db.prepare("UPDATE works SET project=? WHERE folder IS NULL AND parent=? AND category='note' AND project<>?")
    for(const item of incoming){
      const row=item.prior
      const project=item.parentFolder ? known.get(fold(item.parentFolder)) : null
      const parent=project?.id??null
      if(item.scope){
        const priorOwner=legacyOwner.get(item.scope)?.work
        // Legacy scope hashes follow the path. Never point a new directory at
        // historical collaboration records that belong to the retired directory.
        if ((priorOwner && priorOwner!==item.id) || (project && !project.scope)){
          item.scope=null
        } else {
          addLegacy.run(item.scope,item.id)
        }
      }
      const oldDocs=docsById.get(item.id)??new Map()
      const docsChanged=oldDocs.size!==item.docs.length || item.docs.some(doc=>oldDocs.get(doc.name)!==doc.stamp)
      const valueChanged=!row || !row.present || row.folder!==item.folder || row.touched!==item.touched || row.title!==item.title ||
        row.category!==item.category || row.project!==item.project || row.scope!==item.scope || row.parent!==parent
      if(valueChanged){
        upsert.run(item.id,item.project,item.title,row?.created??iso(),item.folder,item.identity,item.scope,item.touched,parent,item.category)
      }
      if(docsChanged) insertDocumentRows(db,item.id,item.docs)
      if(valueChanged || docsChanged) changed++
      if(item.category==='project') changed+=Number(renameNotes.run(item.project,item.id,item.project).changes)
    }
    if(changed){
      db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('catalog',?)").run(uid('v'))
    }
    return {changed,works:incoming.length}
  })
}

export function catalog(db){
  const hasDocs=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='catalog_documents' AND type='table'").get()
  const docList=hasDocs
    ? '(SELECT json_group_array(document ORDER BY document) FROM catalog_documents WHERE work=works.id)'
    : "'[]'"
  const rows=db.prepare('SELECT works.*, '+docList+' AS documents FROM works ORDER BY project, category = ? DESC, touched DESC, title, id').all('project')
  return rows.map(row=>({
    ...row,present:Boolean(row.present),scope:row.present ? row.scope : null,documents:row.present ? JSON.parse(row.documents) : [],
  }))
}

export function documentSnapshot(db,root,{work,document,sha256}={}){
  const entrance=work==='inbox' && ROOT_DOCS.includes(document)
  check(typeof work==='string' && typeof document==='string' && (entrance||FILENAMES.has(document.toLowerCase())),'请选择可查看的原件',404)
  const item=db.prepare('SELECT folder,identity FROM works WHERE id=? AND present=1').get(work)
  check(entrance||item?.folder,'这项工作的目录已不在工作区',404)
  return snapshot(root,item,work,document,sha256,entrance)
}

// Internal to the curated index. Never pass an open_document argument here.
// Unlike the fixed catalog filenames, every segment comes from an untrusted
// manifest. Check before path.join (normalization would hide traversal).
export function projectFile(db,root,work,document,sha256){
  const index=/^glow-sources(?:\.[a-zA-Z0-9_-]{1,64})?\.json$/.test(document)
  const parts=document.split('/')
  check(typeof work==='string'&&parts.length<=20&&document.length<=420&&
    (index||(/^[a-f0-9]{64}$/.test(sha256)&&/\.(?:md|json|txt)$/i.test(document)))&&
    parts.every(p=>publicName(p)&&p===p.trim()&&!/[\\~%<>?"*|\u007f\u202a-\u202e\u2066-\u2069]/u.test(p)&&
      !PRIVATE_PATH.test(p)&&!SPECIAL_FILE.test(p)),
    '该原件不可查看',403)
  const item=db.prepare("SELECT folder,identity FROM works WHERE id=? AND category='project' AND present=1").get(work)
  check(item?.folder&&!/[\\/]/.test(item.folder),'项目已不在目录中',404)
  return snapshot(root,item,work,document,sha256,false,index?65536:TEXT_LIMIT)
}

function snapshot(root,item,work,document,sha256,entrance,maxBytes){
  const base=canonicalRoot(root)
  const dir=entrance?base:checkedWorkFolder(base,item)
  let file
  try {
    file=securePath([base],path.join(dir,document))
  } catch(error) {
    if(UNAVAILABLE.has(error.code)) check(false,'找不到此原件',404)
    throw error
  }
  if(maxBytes)check(rel(dir,file)===document,'项目原件路径不一致',403)
  const content=readStableFile(file,maxBytes)
  // Confirm that both the document and its parent still refer to the observed entries.
  check(entrance||checkedWorkFolder(base,item)===dir,'目录正在变更，请刷新后重试',409)
  check(stamp(lstatSync(file,{bigint:true}))===content.stamp,'原件正在变更，请刷新后重试',409)
  const hash=digest(content.bytes)
  check(sha256==null || sha256===hash,'原件已变更，请从首页重新读取',409)
  const text=new TextDecoder('utf-8',{fatal:true}).decode(content.bytes)
  check(!/-----BEGIN [^-\n]*PRIVATE KEY-----|\bgh[pousr]_[a-zA-Z0-9]{30,}\b|\bgithub_pat_[a-zA-Z0-9_]{30,}\b|\bsk-(?:proj-)?[a-zA-Z0-9_-]{32,}\b/i.test(text),
    '原件含有疑似访问密钥，未提供预览',403)
  return {work,document,text,path:rel(base,file),sha256:hash}
}

// Positions are UTF-16 offsets in the decoded file, with CRLF left intact.
// Reaching EOF after a jump is not evidence of reading the skipped prefix.
export function readDocument(db,root,{work,document,offset=0,limit=4500,sha256,find}={},load=documentSnapshot){
  check(Number.isSafeInteger(offset) && offset>=0 && Number.isSafeInteger(limit) && limit>0 && limit<=16000,'分页范围无效')
  check(find===undefined||typeof find==='string'&&find.trim()&&find.length<=200&&find.isWellFormed()&&find.length<=limit,'查找原文须为 1 至 200 字，且不超过页长')
  const {text,path,sha256:hash,source}=load(db,root,{work,document,sha256})
  check(offset<=text.length && !isLowSurrogate(text.charCodeAt(offset)),'分页起点无效')
  const total=text.length
  const base={work,document,path,sha256:hash,total,...(source&&{source})}
  const hit=find===undefined?offset:text.indexOf(find,offset)
  if(hit<0)return {...base,found:false,searched:[offset,total],text:'',offset,end:offset,nextOffset:null,complete:false}
  const start=hit
  let end=Math.min(start+limit,total)
  if(isLowSurrogate(text.charCodeAt(end)))end++
  const page=text.slice(start,end)
  const line=1+(text.slice(0,start).match(/\n/g)?.length??0)
  const lastLine=line+(page.replace(/\n$/,'').match(/\n/g)?.length??0)
  const missingBefore=start>0&&text[start-1]!=='\n'
  const missingAfter=end<total&&text[end-1]!=='\n'&&text[end]!=='\n'
  let previousOffset=Math.max(0,start-limit)
  if(isLowSurrogate(text.charCodeAt(previousOffset)))previousOffset--
  return {...base,...(missingBefore&&{missingBefore:true,previousOffset}),
    ...(missingAfter&&{missingAfter:true}),...((missingBefore||missingAfter)&&{warning:'行内有未读内容，核对前后文再判断。'}),
    ...(find!==undefined&&{found:true,searched:[offset,hit+find.length]}),
    offset:start,end,line,lastLine,nextOffset:end<total?end:null,complete:start===0&&end===total,text:page}
}

function isLowSurrogate(code) {
  return code>=0xDC00 && code<=0xDFFF
}

const ROOT_DOCS=['工作入口.md','工作区说明.md','AGENTS.md']
export function entranceDocs(root){
  return ROOT_DOCS.filter(name=>{
    const info=optionalStat(path.join(root,name))
    return info?.isFile()&&!info.isSymbolicLink()&&info.nlink===1n&&info.size<=BigInt(TEXT_LIMIT)
  })
}

function checkedWorkFolder(root,item){
  const folder=directory(root,item.folder)
  check(folder,'工作目录已移动，请刷新工作区',404)
  const stat=optionalStat(folder)
  check(item.identity && stat?.isDirectory() && identity(stat)===item.identity,'无法核实工作目录，请刷新工作区',409)
  return folder
}

function readStableFile(file,maxBytes=TEXT_LIMIT){
  const expected=optionalStat(file)
  check(expected?.isFile() && expected.nlink===1n,'该原件不可查看',403)
  check(expected.size<=BigInt(maxBytes),'原件超过 '+(maxBytes/1024)+' KiB，请在本地打开',413)
  const fd=openSync(file,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0))
  try{
    const opened=fstatSync(fd,{bigint:true})
    check(opened.isFile() && opened.nlink===1n && stamp(opened)===stamp(expected),'原件正在变更，请刷新后重试',409)
    const bytes=Buffer.alloc(Number(expected.size))
    let copied=0
    while(copied<bytes.length){
      const count=readSync(fd,bytes,copied,bytes.length-copied,copied)
      if(!count) break
      copied+=count
    }
    check(copied===bytes.length && stamp(fstatSync(fd,{bigint:true}))===stamp(expected),
      '原件正在变更，请刷新后重试',409)
    return {bytes,stamp:stamp(expected)}
  }finally{
    closeSync(fd)
  }
}
