import {ensureImpacts} from './impacts.mjs'
import {projectPurpose,markPurpose} from './project-purpose.mjs'
import {makeDelivery,front,packet,readerPacket,routeWarning} from './delivery.mjs'
import {alignment} from './objective.mjs'
import {recentChecks} from './accounting.mjs'
import {routeDigest} from './brief.mjs'
import {screenEvidence} from './evidence.mjs'
import {study,logStudy} from './study.mjs'
import {lessons,reviseLesson} from './lessons.mjs'
import {methodHead,methodTurn} from './method-head.mjs'
import {methodPolicy,methodSummary} from './method-index.mjs'
import {observationHead} from './observation-head.mjs'
import {sensitiveInput,matchingHook} from './host.mjs'
import {interventionResult} from './host-edge.mjs'
import {roundStatus,closeRound,roundClues,reviewRoundClue,roundRun} from './rounds.mjs'
import {exchange} from './exchange.mjs'
import {workBrief} from './work-brief.mjs'
import {ensureBriefPages} from './brief-pages.mjs'
import {milestone,ensureMilestones,milestoneHead} from './milestone.mjs'
import {capability,ensureCapabilities,capabilityHead,ensureAcceptance,acceptProduct,acceptance} from './capabilities.mjs'
import {reviewInput} from './intake-review.mjs'
import {parallelReview} from './parallel-review.mjs'
import {learningDesk,learningPointers,checkOwnedClock} from './team-desk.mjs'
import {attachJudgment,currentJudgment,pastJudgment,weighStep,pendingIntervention} from './judgment.mjs'
import {referenceCues} from './reliance.mjs'
import {writePreference} from './preference-records.mjs'
import {decisionContext,decisionReader,routeText} from './decision-context.mjs'
import {localReports} from './local-reports.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import { check, clean, digest, iso, openStore, revision, tx, releaseReadPlans } from './store.mjs'
import { createWork, detail, getWork, lastSeq, safeText, timeline, clip, ensureEventIndexes } from './journal.mjs'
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
import {sourceHints,locateDocument} from './source-hints.mjs'
import {selectedSnapshot} from './project-index.mjs'
import { securePath, blockedName } from '../ui/fs-api.mjs'

export const pkg=fileURLToPath(new URL('../../',import.meta.url))
export const version=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')).version
function versionReader(home){
  // A desktop launch and a plugin connected to the same data directory must
  // see the same live release. Do not remember the startup version forever.
  const bundled=path.basename(path.dirname(path.resolve(pkg)))==='versions'
  const file=bundled?path.resolve(pkg,'../../release.json'):
    path.basename(home).toLowerCase()==='data'?path.resolve(home,'../release.json'):null
  let bound=bundled
  return ()=>{
    if(!file)return version
    try{
      if(!bound&&!fs.lstatSync(file,{throwIfNoEntry:false}))return version
      bound=true
      const active=JSON.parse(readSmall(file))
      return active.product==='GlowOS'&&typeof active.current==='string'&&
        /^\d+\.\d+\.\d+(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i.test(active.current)?active.current:'unknown'
    }catch{return 'unknown'}
  }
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
  const policyFile=path.join(root,'.agents','glow-methods.json')
  let policy
  try{
    const meta=fs.lstatSync(policyFile)
    if(!meta.isFile()||meta.isSymbolicLink())throw Error('not plain')
    policy=methodPolicy(readSmall(securePath([root],policyFile),16384))
  }catch(e){policy=methodPolicy(e.code==='ENOENT'?null:'')}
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
        if(label==='工作区'&&!policy.permits(sub.name,level))continue
        try {
          const file=securePath([base],path.join(base,folder,'SKILL.md'))
          const text=readSmall(file,65536)
          const id=digest(label+folder).slice(0,16), sha256=digest(text)
          const m={id,name:sub.name,group:label,sha256,description:clip(safeText(methodSummary(text),65536),220)}
          if(params.id===id||params.id===m.name||(label==='工作区'&&policy.redirect.get(params.id)===m.name))m.text=safeText(text,65536)
          entries.push(m)
        } catch {}
      }
    }
    visit(dir,0)
  }
  if(params.id){
    const selected=entries.filter(e=>e.name===params.id)
    let item=entries.find(e=>e.id===params.id)||(selected.length===1?selected[0]:null)
    if(!item&&selected.length>1)check(false,'同名方法有多个来源，请先列出目录并用对应 ID 读取',409)
    if(!item&&policy.redirect.has(params.id)){
      const successor=entries.find(e=>e.group==='工作区'&&e.name===policy.redirect.get(params.id))
      if(successor)item={...successor,retiredName:params.id,note:'此旧入口已合并。返回的是当前工作区方法，旧方法权限或脚本不沿用。'}
    }
    check(item,'找不到这项方法',404)
    check(!params.sha256||item.sha256===params.sha256,'方法已更新，请重新取用',409)
    return item
  }
  return {items:entries,...(policy.state==='invalid'?{warning:'工作区方法名单格式或路径异常。仅列内置，核对 .agents/glow-methods.json。'}:{})}
}
function library(db,root,light=false){
  const sql=light?'SELECT id AS work,1 AS count FROM works w WHERE EXISTS(SELECT 1 FROM events e WHERE e.work=w.id)':
    'SELECT work,count(*) AS count,max(seq) AS expected,max(recorded) AS last FROM events GROUP BY work'
  const idx=new Map(db.prepare(sql).all().map(x=>[x.work,x]))
  return catalog(db).map(({identity,...w})=>({...w,count:0,expected:0,...idx.get(w.id),...w.id==='inbox'&&{documents:entranceDocs(root)}}))
}
// Put a changed premise before an optional index. A compact routine question
// never displaces an actual record. A recheck can drop secondary observations
// but never a boundary, primary match, handoff or quoted decision.
function offerTransition(page,hint,limit,urgent=false){
  const fits=extra=>JSON.stringify({...page,...hint,...extra}).length<=limit
  if(!fits({})){
    if(page.ambiguous||page.threadWork)return false
    const compact={partial:true}
    if(page.matches?.length)compact.matches=[]
    if(!fits(compact)&&page.location?.documents?.length){
      const {documents,...location}=page.location
      compact.location=location
    }
    if(!fits(compact)&&urgent){
      if(page.location)compact.location=undefined
      if(!fits(compact)){
        const items=[...page.items]
        compact.items=items
        for(let i=items.length-1;i>0&&!fits(compact);i--){
          const item=items[i]
          if(item.interpretation||item.needsReview||item.reviewRefs||
            !['note','progress','evidence','done','review','idea'].includes(item.kind))continue
          items.splice(i,1)
        }
      }
    }
    if(!fits(compact))return false
    Object.assign(page,compact)
    if(page.location===undefined)delete page.location
  }
  Object.assign(page,hint)
  return true
}
export function openService(home,{scan=true,busyTimeout=5000}={}){
  home=path.resolve(home)
  const activeVersion=versionReader(home)
  const config=JSON.parse(readSmall(path.join(home,'glow.json')))
  check(path.isAbsolute(config.root),'工作区必须是绝对路径')
  const root=fs.realpathSync(config.root)
  const db=openStore(path.join(home,'library.sqlite'),root,{busyTimeout})
  try{
    ensureEventIndexes(db);ensureContinuity(db);ensurePoints(db);ensureAccounting(db);ensureArtifacts(db);ensureContext(db);ensureImpacts(db);ensureOverrides(db)
    ensureMilestones(db);ensureBriefPages(db);ensureCapabilities(db);ensureAcceptance(db)
    if(scan)scanCatalog(db,root)
  }catch(e){db.close();throw e}
  // Bind an omitted receipt to a prior read on THIS connection and turn.
  // Keep digests only. A different utterance/turn, including a retry from
  // another session, cannot borrow its checked fragment numbers.
  const receipts=new Map()
  const offerDecision=decisionReader()
  const directories=new Map()
  const lead=methodTurn()
  const delivery=makeDelivery()
  // When acknowledging inside a brief, use that same snapshot, including its
  // checked project file. Reading again could attest a different revision.
  function deliveryState(work,ctx,briefPage) {
    const item=briefPage?.work??getWork(db,work)
    check(item.present && item.id!=='inbox','先核对当前工作',409)
    const route=briefPage?.handoff??routeDigest(db,work,ctx,1)
    const handoff={owner:route.owner,phase:route.phase,generation:route.generation,waiting:route.pending,
      forReview:route.counts.review,blockedOrAwaited:route.counts.urgent}
    const page={work:{id:item.id},handoff,expected:briefPage?.expected??lastSeq(db,item.id)}
    const ref=briefPage?briefPage.projectPurpose:projectPurpose(db,root,work)
    const current=briefPage?briefPage.judgment:route.owner==='self'&&!ctx.child?currentJudgment(db,work,route.phase):null
    const view={judgment:current}
    if(!briefPage)markPurpose(view,ref)
    const previous=briefPage?briefPage.coverage:recentChecks(db,work)
    return {page,ref,judgment:view.judgment,scope:previous?.latest?.scope,
      stamp:[previous?.latest?.time,previous?.pending,activeVersion()]}
  }
  function retainReceipt(key,value){
    if(!key||!value)return
    if(receipts.size>=24)receipts.delete(receipts.keys().next().value)
    receipts.set(key,{value,expires:Date.now()+20*60*1000})
  }
  function call(name,args={},origin='local',caller={}){
    check(args&&typeof args==='object'&&!Array.isArray(args),'请求格式有误')
    const ctx={...caller,origin}
    if(name==='learning_clock_flag'){
      check(origin==='hook','仅限已核验的宿主',403)
      return activeVersion()===version&&checkOwnedClock(db,ctx)
    }
    if(name==='milestone'||name==='capability'||name==='review_input'){
      check(activeVersion()===version,'请从当版入口核对',409)
      if(name==='milestone')return milestone(db,args,ctx)
      if(name==='capability')return capability(db,args,ctx)
      return reviewInput(db,args,ctx)
    }
    if(name==='work_brief'||name==='parallel_review'){
      check(activeVersion()===version,'请在当前版本重新核对',409)
      return name==='work_brief'?workBrief(db,args,ctx):parallelReview(db,root,args,ctx)
    }
    if(name==='round_run'||name==='exchange'||name==='learning_desk'){
      check(activeVersion()===version,'当前连接不是安装所选版本，请用当版入口核对',409)
      if(name==='round_run')return roundRun(db,args,ctx)
      return name==='exchange'?exchange(db,args,ctx):learningDesk(db,args,ctx)
    }
    if(name==='read_step')return takeSnapshot(db,()=>{
      check(origin==='mcp','仅供当前对话按已定位的工作核查',403)
      check(activeVersion()===version,'版本已切换，请用新连接重取提示。',409)
      if(args.bytes!==undefined){
        check(Number.isSafeInteger(args.bytes)&&args.bytes>=48&&args.bytes<=4096,'bytes 取 48 至 4096')
        check(args.received===undefined||args.bytes>=256,'接收回执请至少预留 256 字节')
      }
      if(ctx.child){
        check(args.received===undefined,'受派分支不能确认接收',403)
        return readerPacket(getWork(db,args.work),args.stage,args.bytes)
      }
      if(args.received!==undefined)check(args.received&&typeof args.received==='object','接收信息不全')
      const state=deliveryState(args.work,ctx)
      const notice=delivery.notices(state,ctx,args.stage,{manual:true,ack:args.received})
      return packet(state,notice,args.bytes)
    })
    if(name==='check_step'){
      try{
        if(activeVersion()!==version||!matchingHook(home,root,args.session,args.turn,args.tool,args.cwd,ctx))return {}
        const match=takeSnapshot(db,()=>pendingIntervention(db,ctx.thread,root))
        return interventionResult(home,ctx.thread,match)
      }catch{return {}}
    }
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
      const raw=brief(db,args,ctx)
      const ref=!args.known&&!args.at ? projectPurpose(db,root,args.work) : undefined
      const page=ref ? {work:raw.work,projectPurpose:ref,...raw} : raw
      const canReadJudgment=(page.handoff?.owner==='self'||origin==='ui')&&!ctx.child
      if(!args.known&&!args.at){
        const p=exhibitBrief(db,args.work);if(p)page.portfolio=p
        const stage=milestoneHead(db,args.work),features=capabilityHead(db,args.work)
        if(stage)page.milestones=stage
        if(features){
          page.capabilities=features
          for(const item of page.results||[])if(item.kind==='done')
            item.acceptance=acceptance(db,item.id)??{scope:'item'}
        }
        if(canReadJudgment){
          attachJudgment(db,page)
          markPurpose(page,ref)
          const clues=origin==='ui'?[]:roundClues(db,args.work)
          if(clues?.length)page.roundClues=clues
        }
      }
      if(page.handoff?.owner==='self'&&config.legacy?.enabled){
        const arrivals=incoming(db,root,config.legacy,args.work)
        if(arrivals?.available&&arrivals.items.length){
          page.handoff.incoming={count:arrivals.items.length,items:arrivals.items.slice(0,3).map(({category,evidence,time,title})=>({category,evidence,time,title})),note:'新材料仍在原单，returns collect 后按本阶段核对。'}
        }
      }
      let confirmation
      if(args.received!==undefined){
        check(!args.at&&!args.known&&!ctx.child&&activeVersion()===version,'历史、旧连接或受派会话不能确认当前提示',409)
        check(args.received&&typeof args.received==='object','接收信息不全')
        confirmation=delivery.notices(deliveryState(args.work,ctx,page),ctx,args.received.stage,{ack:args.received})
      }else if(!args.at&&!args.known){
        const pending=delivery.pending(args.work,ctx)
        if(pending && activeVersion()===version)confirmation=delivery.notices(deliveryState(args.work,ctx,page),ctx,pending)
      }
      const focus=!args.at&&!args.known&&alignment(page,canReadJudgment)
      const j=page.judgment
      const review=j&&{status:j.status,stage:j.stage,id:j.id,...(j.proof&&{proof:j.proof})}
      const learning=canReadJudgment&&origin==='mcp'&&!args.at&&!args.known&&!args.carryOffset&&!args.focusOffset&&!args.reviewOffset&&
        activeVersion()===version?learningPointers(db,args.work,ctx):undefined
      return {...confirmation,...(page.goalFocus&&{goalFocus:page.goalFocus}),...(page.boundaries&&{boundaries:page.boundaries}),...(review&&{review}),...(ref&&{projectPurpose:ref}),...(focus&&{alignment:focus}),...learning,...page}
    })
    if(name==='returns'){
      if(args.action==='collect')return collect(db,root,config.legacy,args,ctx)
      return handleReturn(db,args,ctx)
    }
    if(name==='rescan')return scanCatalog(db,root)
    if(name==='correct_point')return correctPoint(db,args,origin)
    if(name==='remember'){
      if(!Object.hasOwn(args,'capabilityVersion'))return recordWithBasis(db,args,origin,ctx)
      check(activeVersion()===version,'请从当版入口核对',409)
      return acceptProduct(db,args,ctx,input=>recordWithBasis(db,input,origin,ctx))
    }
    if(name==='weigh_step'||name==='review_round_clue'){
      check(activeVersion()===version,'当前连接不是安装所选版本，请用当版入口核对',409)
      return name==='weigh_step'?weighStep(db,args,ctx,projectPurpose(db,root,args.work)):reviewRoundClue(db,args,ctx,version)
    }
    if(name==='new_work'){
      const work=createWork(db,args)
      if(origin!=='mcp'||ctx.child||!ctx.thread||activeVersion()!==version)return work
      // A title-only note has no project privileges. Re-select from the
      // scope that was actually created, never the former route's context.
      try{return lead.fresh(db,work,ctx)}catch{return work}
    }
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
    if(name==='open_document')return args.locate===undefined?readDocument(db,root,args,selectedSnapshot):locateDocument(db,root,args)
    if(name==='timeline'||name==='trace'){
      const r=name==='timeline'?timeline(db,args):trace(db,args)
      const enriched=referenceCues(db,annotate(db,r.items,args),args)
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
      const [r]=referenceCues(db,annotate(db,[detail(db,args)],args),args)
      if(r.reviewRefs)r.referenceNote='有引用已变化。先判断对这条结论有无影响，普通引用不会自行撤销事实。'
      const old=pastJudgment(db,r.id)
      if(old)r.judgment=old
      if(!args.at&&!args.known&&r.kind==='done'){
        const receipt=acceptance(db,r.id)
        if(receipt)r.acceptance=receipt
      }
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
        result.items=referenceCues(db,annotate(db,result.items,args),args)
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
      const page=prep?.evidence??recall(db,works,a,prefs.values,input)
      addContext(db,page,a,ctx,limit)
      let notice,stageState
      if(origin==='mcp'&&ctx.thread&&!ctx.child&&!a.at&&!a.known&&!a.offset&&a.stage&&a.stage!=='routine'&&
          input&&!sensitiveInput(input)){
        const warning=routeWarning(page)
        if(warning)notice={stepDelivery:warning}
        else if(activeVersion()!==version)notice={stepDelivery:{state:'stale',next:'版本已切换，重新连接再核对。'}}
        else {
          stageState=takeSnapshot(db,()=>deliveryState(page.work.id,ctx))
          // A concurrent edit may have committed after routing. Do not issue
          // a receipt against a newer snapshot than the selected evidence.
          if(page.expected!==stageState.page.expected ||
              page.handoff && (page.handoff.generation!==stageState.page.handoff.generation||page.handoff.phase!==stageState.page.handoff.phase)){
            notice={stepDelivery:{state:'stale',next:'资料或负责人已变化，重新核对当前工作。'}}
          }else notice=delivery.notices(stageState,ctx,a.stage)
        }
      }
      if(origin==='mcp'&&!ctx.child&&!a.at&&!a.known&&!page.ambiguous&&page.handoff?.owner==='self'){
        const j=stageState?stageState.judgment:takeSnapshot(db,()=>{
          const view={judgment:currentJudgment(db,page.work.id,page.handoff.phase)}
          if(view.judgment?.purposeReview)markPurpose(view,projectPurpose(db,root,page.work.id))
          return view.judgment
        })
        if(j){
          const hint={id:j.id,status:j.status,stage:j.stage}
          const urgent=['recheck','check-scope'].includes(j.status)
          if(urgent)offerTransition(page,{judgment:hint},limit,true)
          else if(JSON.stringify({...page,judgment:hint}).length<=limit)page.judgment=hint
        }
      }
      if(origin!=='hook' && limit>=1400){
        const report={work:page.work,matches:page.matches}
        const sources=sourceHints(db,root,works,a,report)
        for (const ref of sources){
          const next=[...page.sources||[],ref]
          if(JSON.stringify({...page,sources:next}).length<=limit)page.sources=next
          else if(ref.untrusted){
            // A whole deep link or a pointer to search. Never truncate a
            // digest or a half section. The library rechecks every jump.
            const {work,document,sha256}=ref
            const minimal={work,document,sha256,untrusted:true,offset:0,
              ...(ref.practice&&{practice:{reviewed:ref.practice.reviewed,status:ref.practice.status}}),
              next:'open_document'}
            const compact=[...page.sources||[],minimal]
            if(JSON.stringify({...page,sources:compact}).length<=limit)page.sources=compact
            else page.partial=true
          }
        }
        const scan=report.sourceScan
        if(scan&&(scan.unread.length||scan.hits>(page.sources?.length||0)||scan.projects?.some(p=>p.next||p.invalid))){
          const sourceScan={checked:scan.checked.length,unread:scan.unread.length,hits:scan.hits,next:'search'}
          if(JSON.stringify({...page,sourceScan}).length<=limit)page.sourceScan=sourceScan
          else page.partial=true
        }
      }
      if(config.capture==='selected'&&prefs.values.capture!=='off'){
        // Personalization is optional. A partial migration or a busy index
        // must never prevent the model from seeing the underlying decision.
        try{takeSnapshot(db,()=>offerDecision(db,page,{...a,query:input},ctx,limit))}catch{}
      }
      // Routing and entitlement are checked without allowing evidence to
      // pick the destination. A live brief can always reopen a short pointer.
      if(origin==='mcp'&&!ctx.child&&ctx.thread&&!a.at&&!a.known&&!a.offset&&
          !page.ambiguous&&!page.threadWork&&page.handoff?.owner==='self'&&
          a.stage!=='routine'&&input&&!sensitiveInput(input)&&activeVersion()===version){
        Object.assign(page,learningPointers(db,page.work.id,ctx))
      }
      // Keep one route back to the same project. Never mix ambiguous matches,
      // historical snapshots, private input or a blind reader's independent work.
      if(!ctx.child&&origin!=='hook'&&!a.at&&!a.known&&!a.offset&&!page.ambiguous&&!page.threadWork&&
        page.work?.id&&page.work.id!=='inbox'&&a.stage!=='routine'&&(!input||!sensitiveInput(input))&&activeVersion()===version){
        const onward=takeSnapshot(db,()=>{
          if(page.expected!==lastSeq(db,page.work.id))return {stale:true,next:'brief'}
          const m=milestoneHead(db,page.work.id),c=capabilityHead(db,page.work.id)
          if(m||c)return {next:'brief',...(m&&{stage:m.latest?.id,state:m.latest?.state,open:m.open}),
            ...(c&&{capability:c.version||'check',ready:c.ready})}
        })
        if(onward&&!offerTransition(page,{resume:onward},limit,true)){
          page.partial=true
          page.resume={next:'brief'}
        }
      }
      // Finish routing and pack the decision before offering the optional index.
      const selection={args:a,input,ctx,limit}
      const focused=observationHead(page,front(page,notice,limit),selection)
      const visible=methodHead(db,focused,{...selection,directories})
      lead.observe(ctx,a,input)
      if(!prep)return visible
      const project=!a.known&&!a.at&&!page.ambiguous&&!page.threadWork&&page.work?.id&&
        (stageState?stageState.ref:projectPurpose(db,root,page.work.id))
      const {mode,inputDigest,inputLength,source,nextOffset,count,window,...rest}=prep
      return {...notice,mode,...(nextOffset&&{nextOffset}),count,window,inputDigest,inputLength,source,
        ...(project&&{projectPurpose:project}),...rest,evidence:visible}
    }
    throw Object.assign(new Error('没有这个操作'),{status:404})
  }
  return {root,home,db,call,version,close(){releaseReadPlans(db);if(db.isOpen)db.close()}}
}
