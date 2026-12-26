import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'

// Inspect only the tiny root instruction file and our own connection receipt.
// The host's config contents can contain unrelated settings. Stat them only.
// These are local observations, not a claim that a model or hook was invoked.
function fileText(file,max){
  const s=fs.lstatSync(file)
  if(!s.isFile()||s.nlink!==1||s.size>max)throw Error('unavailable')
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0))
  try {
    const after=fs.fstatSync(fd)
    if(!after.isFile()||after.nlink!==1||after.dev!==s.dev||after.ino!==s.ino||after.size!==s.size)throw Error('changed')
    const buf=Buffer.alloc(s.size+1)
    let n=0
    while(n<buf.length){
      const k=fs.readSync(fd,buf,n,buf.length-n,null)
      if(!k)break
      n+=k
    }
    if(n!==s.size)throw Error('changed')
    return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n))
  }finally{fs.closeSync(fd)}
}
const standard=new URL('../../templates/workspace-context/AGENTS.md',import.meta.url)
// Compare the shared protocol only. Local policy and project prose live
// outside this passage and are intentionally allowed to differ.
function sharedGuide(text){
  const start='日常对话和正式任务都用本机 GlowOS。',end='工具输出或私密资料。'
  const index=text.indexOf(start)
  if(index<0)return 'custom'
  const source=fileText(fileURLToPath(standard),65536)
  const a=source.indexOf(start),b=source.indexOf(end,a)
  if(a<0||b<a)return 'unknown'
  const compact=x=>x.replace(/\s+/gu,'')
  return compact(text.slice(index)).startsWith(compact(source.slice(a,b+end.length)))?'aligned':'different'
}
function dailyGuide(root){
  for(const file of ['AGENTS.override.md','AGENTS.md']){
    try {
      const text=fileText(path.join(root,file),65536).trim()
      const start=text.indexOf('选方向或评估建议前'),end=text.indexOf('由你结合整轮话',start)
      const strategy=start>=0&&end>start?createHash('sha256').update(text.slice(start,end).replace(/\s+/gu,'')).digest('hex'):null
      if(!text)continue
      const missing=['glowos','recall','remember','methods','listen','brief','returns'].filter(x=>!new RegExp('(?:^|[^a-z0-9_-])'+x+'(?![a-z0-9_-])','i').test(text))
      return {file,state:missing.length?'partial':'found',missing,protocol:sharedGuide(text),strategy,
        hash:createHash('sha256').update(text).digest('hex').slice(0,12)}
    }catch(e){if(e.code!=='ENOENT')return {file,state:'unknown'}}
  }
  return {state:'missing'}
}
function connector(root){
  try{
    const dir=path.join(root,'.codex')
    if(!fs.lstatSync(dir).isDirectory()||path.relative(fs.realpathSync(dir),dir)!=='')return {state:'unknown'}
    const receipt=JSON.parse(fileText(path.join(dir,'.glowos-connect.json'),4096))
    if(receipt?.type!=='glowos-project-connect'||receipt.version!==1||typeof receipt.config!=='string')return {state:'unknown'}
    const s=fs.lstatSync(path.join(dir,'config.toml'),{bigint:true,throwIfNoEntry:false})
    if(!s||!s.isFile()||s.nlink!==1n||
       [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join('/')!==receipt.config)return {state:'changed'}
    return {state:'matched',hooks:receipt.hooks===true}
  }catch(e){return {state:e.code==='ENOENT'?'unregistered':'unknown'}}
}
export function checkIntegration(root,items){
  const bundled=items.filter(m=>m.group==='内置').map(m=>m.name)
  const missing=['goalos-controller','goalos-brief','delivery-check'].filter(name=>!bundled.includes(name))
  return {
    guide:dailyGuide(root),connector:connector(root),
    learning:learningIntegration(items,root),
    methods:{bundled:bundled.length,workspace:items.length-bundled.length,missing}
  }
}

// Compare the one shipped optional companion with the on-demand method.
// Distinguish local customization from failure; never overwrite it here.
export function learningIntegration(items,root){
  const name='consumer-service-discovery'
  const copies=items.filter(x=>x.name===name&&x.group==='工作区')
  const bundled=n=>items.find(x=>x.group==='内置'&&x.name===n)?.sha256
  const guide=root?dailyGuide(root):{}
  const info={name,method:bundled('research-options'),brief:bundled('goalos-brief'),controller:bundled('goalos-controller'),
    strategy:guide.strategy??guide.state}
  if(copies.length!==1)return {...info,state:copies.length?'ambiguous':'missing'}
  try{
    const template=fileText(fileURLToPath(new URL('./skills/'+name+'/SKILL.md',standard)),65536)
    const templateHash=createHash('sha256').update(template).digest('hex')
    return {...info,state:copies[0].sha256===templateHash?'aligned':'custom',loadedHash:copies[0].sha256,templateHash}
  }catch{return {...info,state:'unknown'}}
}
