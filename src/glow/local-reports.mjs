// Local daily research is a source of readable deliverables, never a source
// of commands. One opted-in folder, two exact filenames. No background job.
import fs from 'node:fs'
import path from 'node:path'
import {securePath} from '../ui/fs-api.mjs'
import {check,digest,tx} from './store.mjs'
import {clip,safeText} from './journal.mjs'
import {localDay} from './validity.mjs'
import {openMedia} from './media.mjs'
import {prime,registerCollection,notifyGallery} from './artifacts.mjs'
import {parseReading} from './reader.mjs'

import {reportProject,sourceTag} from './report-profile.mjs'

const source=reportProject+'/数据/每日研究'
const key='library.daily'
const validDay=/^\d{4}-\d\d-\d\d$/
const healthy=(yes,label)=>{if(!yes)throw Object.assign(new Error(label),{localIssue:label})}
const status=db=>db.prepare('SELECT v FROM meta WHERE k=?').get(key)?.v||''
const project=db=>db.prepare("SELECT id FROM works WHERE present=1 AND category='project' AND folder=? AND project=?").get(reportProject,reportProject)?.id
const absolute=(root,rel)=>securePath([root],path.join(root,rel))
const exists=(root,rel)=>{
  try{const p=absolute(root,rel);return fs.lstatSync(p).isDirectory()&&path.relative(path.join(root,rel),fs.realpathSync(p))===''}
  catch{return false}
}
function folders(root,rel,re){
  if(!exists(root,rel))return []
  const list=[]
  const dir=fs.opendirSync(absolute(root,rel))
  try{
    for(let i=0;i<4096;i++){
      const d=dir.readSync()
      if(!d)break
      if(d.isDirectory()&&!d.isSymbolicLink()&&re.test(d.name))list.push(d.name)
    }
  }finally{dir.closeSync()}
  return list
}
function readVerified(root,rel,kind){
  const m=openMedia(root,rel,{kind,hash:true})
  try{
    healthy(m.size<=4*1024*1024,'本期过大，请单独核对')
    const buf=Buffer.alloc(m.size)
    let pos=0
    while(pos<m.size){
      const n=fs.readSync(m.fd,buf,pos,m.size-pos,pos)
      healthy(n>0,'文件还在写入')
      pos+=n
    }
    healthy(digest(buf)===m.sha256,'文件还在写入')
    const text=new TextDecoder('utf-8',{fatal:true}).decode(buf)
    safeText(text,4*1024*1024,true)
    return {text,hash:m.sha256}
  }finally{m.close()}
}
const hhmm=t=>new Date(t+28800000).toISOString().slice(11,16)
const toTime=s=>{
  healthy(typeof s==='string'&&/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s)),'时点未核实')
  return Date.parse(s)
}
function timing(r,day,slot,now){
  const pre=slot==='pre',limit=Date.parse(day+(pre?'T07:20:00':'T18:00:00')+'+08:00')
  const produced=toTime(r.generated_bjt)
  healthy(r.day===day&&r.window===slot&&localDay(new Date(produced).toISOString())===day&&toTime(r.as_of)===limit,'日期、窗口或资料截点不同')
  healthy(limit<=produced&&produced<=now,'尚未到该稿成稿时间')
  healthy([r.review_only,r.replay,r.is_reconstruction].every(x=>x===undefined||typeof x==='boolean'),'用途标记异常')
  healthy(!r.replay&&!r.is_reconstruction,'回放或重建材料请单独收录')
  const late=pre&&produced>=Date.parse(day+'T09:30:00+08:00')
  healthy(!late||r.review_only,'开盘后成稿未注明仅供回看')
  healthy(!r.review_only||!r.training_eligible,'回看与计分标记冲突')
  const evidence=new Map(Array.isArray(r.sources)?r.sources.map(x=>[x.id,x]):Object.entries(r.sources||{}))
  const received=new Set()
  healthy(evidence.size>0&&(!Array.isArray(r.sources)||evidence.size===r.sources.length),'缺少来源或编号重复')
  for(const [id,s] of evidence){
    healthy(typeof id==='string'&&id.trim()&&s&&typeof s==='object','资料编号无效')
    const pub='published_bjt' in s?s.published_bjt:s.available_at
    const got=s.obtained_at
    healthy((pub!==null&&got!==null)||r.gaps?.some(g=>typeof g==='string'&&g.trim()),'未知时间未注明缺口')
    if(pub!==null)healthy(toTime(pub)<=limit,'资料公开晚于截点')
    if(got!==null){
      healthy(toTime(got)<=limit,'资料实收晚于截点')
      healthy(pub===null||toTime(pub)<=toTime(got),'资料实收早于公开')
      received.add(id)
    }
  }
  for(const x of Object.values(r.by_code||{})){
    healthy(Array.isArray(x.source_ids)&&x.source_ids.length&&x.source_ids.every(id=>evidence.has(id)),'行业资料编号缺失')
    if(pre&&!r.review_only)healthy(x.source_ids.some(id=>received.has(id)),'缺少截点前实收来源')
  }
  return {produced,limit}
}
function checkReport(root,rel,day,slot,number,base,morning,now){
  const file=rel+'/研究.json',page=rel+'/阅读版.html'
  prime(root,[file,page])
  const raw=readVerified(root,file,'report'),html=readVerified(root,page,'html')
  const matches=[...html.text.matchAll(sourceTag)]
  healthy(matches.length===1&&matches[0][1]===raw.hash,'底稿和阅读版不配套')
  const read=parseReading({text:raw.text,kind:'report',title:'当期研究'})
  healthy(read.supported&&read.metadata.format==='daily'&&read.metadata.groups===13&&read.metadata.industries===90,'当期结构不完整')
  const reading=parseReading({text:html.text,kind:'html',title:'阅读版'})
  healthy(reading.supported&&reading.metadata.format==='daily'&&reading.metadata.groups===13&&reading.metadata.industries===90,'阅读版未包含完整的总览和分组')
  const r=JSON.parse(raw.text)
  const {produced,limit}=timing(r,day,slot,now)
  if(number===1)healthy(!r.revision,'修订未单独存放')
  else healthy(base&&r.revision?.original_sha256===base.hash&&r.revision?.reason?.trim()&&
    toTime(r.revision.original_generated_bjt)===base.at&&produced>base.at,'修订与首稿不符')
  if(slot==='post'&&r.original_pre)healthy(morning&&r.original_pre.sha256===morning.hash,'盘后引用的晨稿不一致')
  const title=hhmm(produced)+' '+(number===1?(slot==='pre'?'盘前首稿':'盘后研究'):'修订 v'+number)+(r.review_only?' · 仅供回看':'')
  const note='资料截至 '+hhmm(limit)+'，成稿于 '+hhmm(produced)+'。'+(r.review_only?'仅供回看。':number>1?'保留首稿的原判断。':'')+'本机成稿，会员刊载需另核。'
  return {hash:raw.hash,at:produced,html:html.hash,version:{id:'v'+number,title,date:r.generated_bjt,
    state:r.review_only?'review':'current',note,reason:clip(safeText(r.revision?.reason||'',1500),320),
    keep:number>1?'后续观察只从实际成稿时间起算。':'',source:file,assets:[
      {id:'research-'+number,title:'研究正文和行业依据',kind:'report',path:file,role:'primary'},
      {id:'edition-'+number,title:'本机阅读页',kind:'html',path:page,role:'extra'}]}}
}

function collect(db,root,work,now){
  const result={enabled:true,available:true,attached:0,ignored:0,issues:[]}
  const today=localDay(new Date(now).toISOString())
  const days=folders(root,source,validDay).filter(x=>x<=today).sort().reverse().slice(0,14)
  const registered=db.prepare('SELECT a.hash,p.edition,p.revision,p.work,p.id,a.ver FROM glow_assets a JOIN glow_pieces p ON p.id=a.piece WHERE a.src=? LIMIT 1')
  const seen=db.prepare('SELECT edition,revision,work FROM glow_pieces WHERE id=?')
  let opened=0
  for(const day of days){
    let morning
    for(const slot of ['pre','post']){
      const prefix=source+'/'+day+'/'+slot
      if(!exists(root,prefix))continue
      const variants=folders(root,prefix,/^v(?:[2-9]|[1-9]\d{1,3})$/).map(x=>Number(x.slice(1))).sort((x,y)=>x-y)
      const title=Number(day.slice(5,7))+' 月 '+Number(day.slice(8))+' 日'+(slot==='pre'?'盘前研报':'盘后复盘')
      const id='daily-'+day.replaceAll('-','')+'-'+slot
      let base
      for(const n of [1,...variants.slice(0,24)]){
        const rel=n===1?prefix:prefix+'/v'+n
        try{
          const prior=registered.get(rel+'/研究.json')
          if(prior){
            const edition=JSON.parse(prior.edition)
            if(n===1){
              base={hash:prior.hash,at:toTime(edition.versions.find(x=>x.id===prior.ver).date)}
              if(slot==='pre')morning=base
            }
            continue
          }
          if(opened++>=6){result.more=true;return result}
          const file=checkReport(root,rel,day,slot,n,base,morning,now)
          const current=seen.get(id)
          const predecessor=current&&JSON.parse(current.edition)
          if(!current)healthy(n===1,'未找到本机首稿')
          else healthy(current.work===work&&n>1&&predecessor.versions[0].source===prefix+'/研究.json'&&
            predecessor.versions[0].assets[0].stamp===base?.hash,'本机同名稿件需核对')
          const latest=predecessor?.versions.find(x=>x.id===predecessor.current)
          // Existing editions, current user choices and replies are never rewritten.
          const primary=latest&&(latest.state==='accepted'||file.version.state==='review'||toTime(latest.date)>=file.at)?latest.id:file.version.id
          const entry={id,title,type:'report',work,project:reportProject,rank:85,current:primary,
            expectedRevision:current?.revision,versions:[file.version],subtitle:'13 组联动 · 90 个行业',
            summary:'按本机成稿时点阅读。收录不代表已经对外刊载，也不能据此认定预测成绩。'}
          tx(db,()=>{
            healthy(status(db)===work&&project(db)===work,'来源已停用')
            healthy(!registered.get(rel+'/研究.json'),'其他窗口已收录')
            registerCollection(db,root,[entry])
            // Recheck after the normal media path opens each file itself.
            // Any intervening rewrite cancels just this edition.
            healthy(registered.get(rel+'/研究.json')?.hash===file.hash&&
              registered.get(rel+'/阅读版.html')?.hash===file.html,'入册期间稿件有变化')
          })
          result.attached++
          if(n===1){
            base={hash:file.hash,at:file.at}
            if(slot==='pre')morning=base
          }
        }catch(e){
          result.ignored++
          if(result.issues.length<4)result.issues.push({day,slot,version:n,reason:e.localIssue||'文件尚未齐全或无法核对'})
          if(n===1)break
        }
      }
    }
  }
  return result
}
export function localReports(db,root,{action='status',expected}={},ctx={},now=Date.now()){
  check(!ctx.child&&['local','ui'].includes(ctx.origin),'仅在本机打开已选择的交付目录',403)
  check(['status','enable','disable','sync'].includes(action),'未知的本地收稿操作')
  const chosen=status(db)
  if(!chosen&&action==='sync')return {enabled:false,attached:0}
  const work=project(db)
  const available=!!work&&exists(root,source)
  const enabled=!!chosen
  if(action==='status')return {enabled,available,project:reportProject}
  if(action==='enable'||action==='disable'){
    check(expected===enabled,'设置已变化，请刷新',409)
    if(action==='enable')check(available,'没有找到本机每日研究目录',404)
    tx(db,()=>{
      check(status(db)===chosen,'设置已变化，请刷新',409)
      db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run(key,action==='enable'?work:'')
      notifyGallery(db)
    })
    if(action==='disable')return {enabled:false,available,attached:0}
  }
  if(!available||action==='sync'&&chosen!==work)return {available:false,enabled,attached:0,unavailable:true}
  try{return collect(db,root,work,now)}
  catch{return {available:true,enabled:true,attached:0,unavailable:true}}
}
