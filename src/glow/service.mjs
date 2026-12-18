import {ensureImpacts} from './impacts.mjs'
import {screenEvidence} from './evidence.mjs'
import {study,logStudy} from './study.mjs'
import {lessons,lessonHints,reviseLesson} from './lessons.mjs'
import {roundStatus,closeRound} from './rounds.mjs'
import {writePreference} from './preference-records.mjs'
import {decisionContext,decisionReader,routeText} from './decision-context.mjs'
import {localReports} from './local-reports.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import { check, clean, digest, iso, openStore, revision, tx, releaseReadPlans } from './store.mjs'
import { createWork, detail, getWork, safeText, timeline, clip, ensureEventIndexes } from './journal.mjs'
import {ensureArtifacts,publish} from './artifacts.mjs'
import {portfolio,markPlace,remark,exhibitBrief} from './portfolio.mjs'
import {ensureContext} from './context.mjs'
import {ensureAccounting} from './accounting.mjs'
import {compareTurn} from './turn-source.mjs'
import {ensureContinuity} from './continuity.mjs'
import {annotate,ensurePoints,listen,recordWithBasis,correctPoint} from './points.mjs'
import {addContext,brief,handleReturn,takeSnapshot} from './brief.mjs'
import {incoming,collect} from './incoming.mjs'
import {currentPortion} from './fragments.mjs'
import {localDay,ensureOverrides} from './validity.mjs'
import {humanEdition} from './edition.mjs'
import { lookup, compose, recall } from './recall.mjs'
import { catalog, scanCatalog, readDocument, entranceDocs } from './catalog.mjs'
import {trace} from './trace.mjs'
import {checkIntegration,learningIntegration} from './integration.mjs'
import {sourceHints} from './source-hints.mjs'
import { securePath, blockedName } from '../ui/fs-api.mjs'

export const pkg=fileURLToPath(new URL('../../',import.meta.url))
export const version=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')).version
function activeVersion(){
  if(path.basename(path.dirname(path.resolve(pkg)))!=='versions')return version
  try{return JSON.parse(readSmall(path.resolve(pkg,'../../release.json'))).current}
  catch{return 'unknown'}
}
export const prefKeys={assistant:42,owner:42,preference:1400,theme:16,focus:120,capture:16}
function readSmall(file,max=32768){
  const stat=fs.lstatSync(file)
  check(stat.isFile()&&stat.nlink===1&&stat.size<=max,'文件不可用')
  return fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')
}
export function initHome(home,root){
  const resolved=fs.realpathSync(root)
  check(fs.statSync(resolved).isDirectory(),'请选择有效的工作区')
  fs.mkdirSync(home,{recursive:true})
  const file=path.join(home,'glow.json')
  const config={root:resolved,capture:'selected'}
  if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600})
  const current=JSON.parse(readSmall(file))
  check(path.relative(current.root,resolved)==='','这个资料库已经绑定另一工作区')
  const svc=openService(home)
  try{return svc.call('health')}finally{svc.close()}
}
export function preferences(db){
  const rows=db.prepare('SELECT * FROM revisions WHERE seq IN(SELECT max(seq) FROM revisions GROUP BY name)').all()
  return {values:Object.fromEntries(rows.map(x=>[x.name,x.value])),versions:Object.fromEntries(rows.map(x=>[x.name,x.seq]))}
}
function setPref(db,{name,value,expected},origin){
  check(Object.hasOwn(prefKeys,name),'不支持的偏好')
  check(origin==='ui'||(origin==='mcp'&&['assistant','owner','preference','focus'].includes(name)),'请从本地设置修改此项',403)
  value=safeText(value,prefKeys[name])
  if(name==='theme')check(['day','night','auto'].includes(value),'显示模式无效')
  if(name==='focus'&&value)getWork(db,value)
  if(name==='capture')check(['selected','off'].includes(value),'不支持此采集方式')
  return tx(db,()=>{
    const v=preferences(db)
    check((v.versions[name]??0)===expected,'这项偏好已更改。请刷新后重试',409)
    if(v.values[name]!==value)db.prepare('INSERT INTO revisions(name,value,origin,recorded) VALUES(?,?,?,?)').run(name,value,origin,iso())
    return preferences(db)
  })
}
function methods(root,params){
  const entries=[]
  const candidates=[['内置',pkg,'skills'],['工作区',root,'.agents/skills']]
  for(const [label,base,dir] of candidates){
    const visit=(rel,level)=>{
      if(level>2)return
      let names
      try {names=fs.readdirSync(securePath([base],path.join(base,rel)),{withFileTypes:true})}
      catch{return}
      for(const sub of names){
        if(!sub.isDirectory()||sub.isSymbolicLink()||blockedName(sub.name)||!/^[a-z0-9][a-z0-9_-]{0,78}$/i.test(sub.name))continue
        const folder=rel+'/'+sub.name
        if(['all','controller','research','executor','verifier'].includes(sub.name)&&!level){visit(folder,level+1);continue}
        try {
          const file=securePath([base],path.join(base,folder,'SKILL.md'))
          const text=readSmall(file,65536)
          const id=digest(label+folder).slice(0,16), sha256=digest(text)
          const m={id,name:sub.name,group:label,sha256,description:clip(text.match(/^description:\s*([^\r\n]+)/m)?.[1]??'',220)}
          if(params.id===id||params.id===m.name)m.text=safeText(text,65536)
          entries.push(m)
        } catch {}
      }
    }
    visit(dir,0)
  }
  if(params.id){
    const selected=entries.filter(e=>e.name===params.id)
    const item=entries.find(e=>e.id===params.id)||(selected.length===1?selected[0]:null)
    if(!item&&selected.length>1)check(false,'同名方法有多个来源，请先列出目录并用对应 ID 读取',409)
    check(item,'找不到这项方法',404)
    check(!params.sha256||item.sha256===params.sha256,'方法已更新，请重新取用',409)
    return item
  }
  return {items:entries}
}
function library(db,root,light=false){
  const sql=light?'SELECT id AS work,1 AS count FROM works w WHERE EXISTS(SELECT 1 FROM events e WHERE e.work=w.id)':
    'SELECT work,count(*) AS count,max(seq) AS expected,max(recorded) AS last FROM events GROUP BY work'
  const idx=new Map(db.prepare(sql).all().map(x=>[x.work,x]))
  return catalog(db).map(({identity,...w})=>({...w,count:0,expected:0,...idx.get(w.id),...w.id==='inbox'&&{documents:entranceDocs(root)}}))
}
export function openService(home,{scan=true,busyTimeout=5000}={}){
  home=path.resolve(home)
  const config=JSON.parse(readSmall(path.join(home,'glow.json')))
  check(path.isAbsolute(config.root),'工作区必须是绝对路径')
  const root=fs.realpathSync(config.root)
  const db=openStore(path.join(home,'library.sqlite'),root,{busyTimeout})
  try{
    ensureEventIndexes(db);ensureContinuity(db);ensurePoints(db);ensureAccounting(db);ensureArtifacts(db);ensureContext(db);ensureImpacts(db);ensureOverrides(db)
    if(scan)scanCatalog(db,root)
  }catch(e){db.close();throw e}
  // Bind an omitted receipt to a prior read on THIS connection and turn.
  // Keep digests only. A different utterance/turn, including a retry from
  // another session, cannot borrow its checked fragment numbers.
  const receipts=new Map()
  const offerDecision=decisionReader()
  function retainReceipt(key,value){
    if(!key||!value)return
    if(receipts.size>=24)receipts.delete(receipts.keys().next().value)
    receipts.set(key,{value,expires:Date.now()+20*60*1000})
  }
  function call(name,args={},origin='local',caller={}){
    check(args&&typeof args==='object'&&!Array.isArray(args),'请求格式有误')
    const ctx={...caller,origin}
    const receiptKey=origin==='mcp'&&ctx.thread&&ctx.turn&&!ctx.child?ctx.thread+'/'+ctx.turn:''
    // Human-language idempotency labels are identifiers, not a command
    // vocabulary. Keep existing ASCII ids stable and avoid saving free text.
    if(['listen','remember','returns'].includes(name)){
      for(const k of (name==='returns'?['request','resultId']:['request'])){
        if(typeof args[k]==='string'&&/[^\x00-\x7f]/u.test(args[k]))
          args={...args,[k]:'local-'+digest(JSON.stringify([name,k,safeText(args[k],160,true)]))}
      }
    }
    if((name==='listen'||name==='compose')&&ctx.thread&&ctx.turn&&!ctx.child&&origin==='mcp'&&config.capture==='selected'&&preferences(db).values.capture!=='off')
      ctx.verification=compareTurn(home,{thread:ctx.thread,turn:ctx.turn,text:args.query})
    if(ctx.thread&&['recall','compose','remember'].includes(name))args={...args,thread:ctx.thread}
    if(name==='local_reports')return localReports(db,root,args,ctx)
    if(name==='portfolio')return portfolio(db,root,args,ctx)
    if(name==='publish')return publish(db,root,args,ctx)
    if(name==='position')return markPlace(db,root,args,ctx)
    if(name==='feedback')return remark(db,root,args,ctx)
    if(name==='listen'){
      if(receiptKey&&args.omit?.length&&!args.inputDigest&&typeof args.query==='string'){
        const recent=receipts.get(receiptKey)
        if(recent?.expires>Date.now()&&recent.value===digest(args.query.trim()))args={...args,inputDigest:recent.value}
      }
      const result=listen(db,args,ctx)
      retainReceipt(receiptKey,result.coverage?.inputDigest)
      if(config.legacy?.enabled&&['taken','continuing'].includes(result.route.state)){
        try{result.arrivals=collect(db,root,config.legacy,{work:args.work,generation:result.route.generation,phase:result.route.phase},ctx)}
        catch{result.arrivals={available:false,accepted:0}}
      }
      return result
    }
    if(name==='brief')return takeSnapshot(db,()=>{
      const page=brief(db,args,ctx)
      if(!args.known&&!args.at){const p=exhibitBrief(db,args.work);if(p)page.portfolio=p}
      if(page.handoff?.owner==='self'&&config.legacy?.enabled){
        const arrivals=incoming(db,root,config.legacy,args.work)
        if(arrivals?.available&&arrivals.items.length){
          page.handoff.incoming={count:arrivals.items.length,items:arrivals.items.slice(0,3).map(({category,evidence,time,title})=>({category,evidence,time,title})),note:'新材料仍在原单，returns collect 后按本阶段核对。'}
        }
      }
      return page
    })
    if(name==='returns'){
      if(args.action==='collect')return collect(db,root,config.legacy,args,ctx)
      return handleReturn(db,args,ctx)
    }
    if(name==='rescan')return scanCatalog(db,root)
    if(name==='correct_point')return correctPoint(db,args,origin)
    if(name==='remember')return recordWithBasis(db,args,origin,ctx)
    if(name==='new_work')return createWork(db,args)
    if(name==='set_preference')return setPref(db,args,origin)
    if(name==='decision_context')return takeSnapshot(db,()=>decisionContext(db,args,ctx))
    if(name==='note_preference'){
      check(activeVersion()===version,'程序已更新，请用当前版本核对原件',409)
      return writePreference(db,args,ctx,version)
    }
    if(name==='preferences')return preferences(db)
    if(name==='preference_history'){
      check(Object.hasOwn(prefKeys,args.name),'请选择偏好')
      return {items:db.prepare('SELECT * FROM revisions WHERE name=? ORDER BY seq DESC LIMIT 30').all(args.name)}
    }
    if(name==='screen_evidence'){
      const active=activeVersion()
      return {...screenEvidence(args),version,active,reconnect:version!==active}
    }
    if(name==='lessons')return takeSnapshot(db,()=>{
      const active=activeVersion()
      return {...lessons(db,args,ctx,version),active,reconnect:version!==active}
    })
    if(['learning_round','finish_round','revise_lesson'].includes(name)){
      const active=activeVersion(),profile=learningIntegration(methods(root,{}).items,root)
      const origin={...ctx,profileHash:digest(JSON.stringify(profile))}
      if(name==='learning_round')return takeSnapshot(db,()=>({...roundStatus(db,args,origin,version),active,reconnect:version!==active}))
      check(active===version,'程序已更新，请用当前版本重新核对',409)
      if(name==='finish_round')return closeRound(db,args,origin,version)
      return reviseLesson(db,args,origin,version)
    }
    if(name==='study'){
      const active=activeVersion()
      const profile=learningIntegration(methods(root,{}).items,root)
      const profileHash=digest(JSON.stringify(profile))
      const page=takeSnapshot(db,()=>study(db,args,{...ctx,profileHash},version))
      return {...page,active,reconnect:active!==version,profile}
    }
    if(name==='log_study'){
      check(activeVersion()===version,'程序已更新，请用当前版本重新比较',409)
      const profileHash=digest(JSON.stringify(learningIntegration(methods(root,{}).items,root)))
      return logStudy(db,args,{...ctx,profileHash},version)
    }
    if(name==='methods')return methods(root,args)
    if(name==='open_document')return readDocument(db,root,args)
    if(name==='timeline'||name==='trace'){
      const r=name==='timeline'?timeline(db,args):trace(db,args)
      const enriched=annotate(db,r.items,args)
      if(name==='trace'){
        // Resolve day -> phase -> standing in both directions, never giving
        // an expired, disputed or retired instruction as the current answer.
        const seen=new Set()
        while(r.current){
          if(seen.has(r.current)||seen.size>3){r.current=null;break}
          seen.add(r.current)
          const selected=enriched.find(x=>x.id===r.current)||
            annotate(db,[detail(db,{...args,id:r.current})],args)[0]
          if(selected.overriddenBy)r.current=selected.overriddenBy
          else if(selected.expired)r.current=selected.temporaryFor?trace(db,{...args,id:selected.temporaryFor}).current:null
          else if(selected.needsReview){r.recheck={id:selected.id,changedBasis:selected.changedBasis};r.current=null}
          else break
        }
      }
      return {...r,items:args.active?enriched.map(currentPortion).filter(x=>!x.expired&&x.state!=='past'):enriched}
    }
    if(name==='open_record'){
      const [r]=annotate(db,[detail(db,args)],args)
      const basedOn=db.prepare('SELECT basis FROM glow_basis WHERE event=?').all(r.id).map(x=>x.basis)
      return basedOn.length?{...r,basedOn}:r
    }
    if(name==='revision')return revision(db)+'.'+localDay(iso())
    if(name==='health'){
      const counts=db.prepare('SELECT category,count(*) AS n FROM works WHERE present=1 GROUP BY category').all()
      const rows=db.prepare('SELECT count(*) AS n,max(recorded) AS latest FROM events').get()
      const active=activeVersion()
      return {version,active,root,revision:call('revision'),counts:Object.fromEntries(counts.map(r=>[r.category,r.n])),
        records:rows.n,latest:rows.latest,bytes:db.prepare('SELECT page_count*page_size AS n FROM pragma_page_count(),pragma_page_size()').get().n,
        capture:config.capture==='selected'&&preferences(db).values.capture!=='off'?'selected':'off',
        ...(!args.quick&&{integration:checkIntegration(root,methods(root,{}).items)}),
        lastMcpVersion:db.prepare("SELECT v FROM meta WHERE k='mcp.version'").get()?.v??null,
        lastHostVersion:db.prepare("SELECT v FROM meta WHERE k='host.version'").get()?.v??null,
        lastHost:db.prepare("SELECT v FROM meta WHERE k='host'").get()?.v??null,
        lastMcp:db.prepare("SELECT v FROM meta WHERE k='mcp'").get()?.v??null}
    }
    if(name==='summary'||name==='library'||name==='recall'||name==='compose'||name==='search'){
      const works=library(db,root,name!=='summary' && name!=='library')
      const prefs=preferences(db)
      if(name==='library'){
        const q=clean(args.query,200).toLowerCase()
        const n=Math.max(0,Number(args.offset)||0)|0
        const filtered=works.filter(w=>(!args.parent||w.parent===args.parent)&&(!args.category||w.category===args.category)&&(!q||(w.title+' '+w.project+' '+(w.folder||'')).toLowerCase().includes(q)))
        return {total:filtered.length,items:filtered.slice(n,n+30),...(n+30<filtered.length&&{nextOffset:n+30})}
      }
      if(name==='search'){
        const result=lookup(db,works,args)
        result.items=annotate(db,result.items,args)
        if(args.active)result.items=result.items.map(currentPortion).filter(x=>!x.expired&&x.state!=='past')
        result.sources=sourceHints(db,root,works,args,result)
        return result
      }
      if(name==='summary')return {works,prefs,desk:humanEdition(db,works,prefs.values.focus),health:call('health',{quick:true}),recent:call('timeline',{limit:24}).items,
        focused:prefs.values.focus?call('timeline',{work:prefs.values.focus,active:true,limit:20}).items:[]}
      const a={...args}
      const input=a.query
      if(name==='recall')a.query=routeText(input)
      const limit=Math.max(900,Math.min(Number(a.budget)||3500,10000))
      const prep=name==='compose'?compose(db,works,a,prefs.values,ctx.verification):null
      if(prep)retainReceipt(receiptKey,prep.inputDigest)
      const page=prep?.evidence??recall(db,works,a,prefs.values)
      addContext(db,page,a,ctx,limit)
      // Never inject a lesson body as an instruction. Small calls, snapshots,
      // ambiguous matches and passive hooks keep their original budgets.
      if(origin!=='hook'&&!prep&&!a.at&&!a.known&&!page.ambiguous&&a.query&&limit>=1700){
        const work=page.work?.id
        const hints=lessonHints(db,{work:work&&work!=='inbox'?work:undefined,query:input,limit:2})
        if(hints.length){
          const relevant=hints.map(({id,revision,scope,title})=>({id,revision,scope,title:clip(title,78)}))
          if(JSON.stringify({...page,lessonHints:relevant}).length<=limit)page.lessonHints=relevant
        }
      }
      if(origin!=='hook' && limit>=1400){
        const sources=sourceHints(db,root,works,a,page)
        for (const ref of sources){
          const next=[...page.sources||[],ref]
          while(JSON.stringify({...page,sources:next}).length>limit&&page.items.length>4){page.items.pop();page.partial=true}
          if(JSON.stringify({...page,sources:next}).length<=limit)page.sources=next
        }
      }
      if(config.capture==='selected'&&prefs.values.capture!=='off'){
        // Personalization is optional. A partial migration or a busy index
        // must never prevent the model from seeing the underlying decision.
        try{takeSnapshot(db,()=>offerDecision(db,page,{...a,query:input},ctx,limit))}catch{}
      }
      return prep??page
    }
    throw Object.assign(new Error('没有这个操作'),{status:404})
  }
  return {root,home,db,call,version,close(){releaseReadPlans(db);if(db.isOpen)db.close()}}
}
