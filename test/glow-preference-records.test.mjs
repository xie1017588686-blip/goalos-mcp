
import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {initHome,openService} from '../src/glow/service.mjs'
import {listen} from '../src/glow/points.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {continuity} from '../src/glow/continuity.mjs'
import {createWork,lastSeq,remember} from '../src/glow/journal.mjs'
import {preferenceArgs,preferenceRequired,preferenceRows,preferenceHistory,writePreference} from '../src/glow/preference-records.mjs'

const version='1.5.0-verify'
const owner={origin:'mcp',thread:'a'.repeat(24)}
const successor={...owner,thread:'b'.repeat(24)}
const verified={...owner,verification:{available:true,matched:true}}

const card={
  scope:'work',
  question:'先和阅读者核对他此时想作哪个判断吗？',
  unless:'只有固定流程且当天没有新情况时直接检查结果',
  situations:['写给个人读者前厘清用途','整理证据后判断还缺哪一步'],
  exclude:['只读归档一份文件'],
  stage:'choose'
}

function setup(t){
  const base=realpathSync(tmpdir())
  const root=mkdtempSync(path.join(base,'glow-preference-records-'))
  const home=path.join(root,'store')
  for(const name of ['项目甲','项目乙']){
    mkdirSync(path.join(root,name))
    writeFileSync(path.join(root,name,'README.md'),'# '+name,'utf8')
  }
  initHome(home,root)
  let svc=openService(home,{scan:true})
  let peer=openService(home,{scan:false})
  t.after(()=>{
    svc.close()
    peer.close()
    assert.equal(path.dirname(realpathSync(root)),base)
    assert.ok(path.basename(root).startsWith('glow-preference-records-'))
    rmSync(root,{recursive:true,force:true})
  })
  const catalog=svc.call('library',{category:'project'}).items
  const parent=name=>catalog.find(item=>item.project===name).id
  const work=createWork(svc.db,{title:'甲第一件工作',parent:parent('项目甲')}).id
  const sibling=createWork(svc.db,{title:'甲第二件工作',parent:parent('项目甲')}).id
  const other=createWork(svc.db,{title:'不同项目',parent:parent('项目乙')}).id
  const alias=createWork(svc.db,{title:'同名便笺',project:'项目甲'}).id
  let sequence=0
  function take(which,who=owner){
    const live=continuity(svc.db,'inspect',{work:which},who)
    continuity(svc.db,'take',{work:which,expectedGeneration:live.generation,reason:'隔离试验负责人'},who)
  }
  take(work)
  take(sibling)
  take(other,successor)
  function addSource(input={},which=work,who=verified){
    const quote=input.quote??'我倾向先看一眼读者准备做什么'
    const result=listen(svc.db,{work:which,query:quote,mode:'record',
      expected:lastSeq(svc.db,which),request:'source-'+ ++sequence,points:[{
        topic:'接收者下一步',kind:'preference',frame:'preference',...input,quote
      }]},who)
    assert.equal(result.saved.length,1,JSON.stringify(result.declined))
    return result.saved[0].id
  }
  function args(action,extra={},which=work,who=owner){
    const live=continuity(svc.db,'inspect',{work:which},who)
    return {work:which,expected:lastSeq(svc.db,which),generation:live.generation,phase:live.phase,
      action,request:'preference-'+ ++sequence,...extra}
  }
  const write=(action,extra,which=work,who=owner)=>writePreference(svc.db,args(action,extra,which,who),who,version)
  return {work,sibling,other,alias,take,addSource,args,write,get db(){return svc.db},get peer(){return peer.db},
    reopen(){svc.close();peer.close();svc=openService(home,{scan:false});peer=openService(home,{scan:false})}}
}

const basis=(event,changes={})=>({...card,evidence:[event],...changes})
const rev=entry=>({id:entry.id,revision:entry.revision})
const rows=(f,work=f.work)=>preferenceRows(f.db,{work})
const history=(f,entry,who=owner,args={})=>preferenceHistory(f.db,{work:f.work,id:entry.id,...args},who)

test('read-only empty queries never initialize tables and note preference is opt-in',t=>{
  const f=setup(t)
  const source=f.addSource()
  const exists=()=>f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_work_preferences'").get()
  assert.equal(exists(),undefined)
  assert.deepEqual(preferenceRows(f.db,{}),[])
  assert.deepEqual(rows(f),[])
  assert.equal(exists(),undefined)
  assert.ok(preferenceRequired.every(key=>Object.hasOwn(preferenceArgs,key)))
  const created=f.write('add',{card:basis(source)})
  assert.equal(created.status,'active')
  assert.deepEqual(rows(f).map(r=>r.id),[created.id])
  assert.equal(f.db.prepare('PRAGMA user_version').get().user_version,2)
  assert.equal(lastSeq(f.db,f.work),1,'writing a preference does not add a regular journal item')
  assert.ok(exists())
})

test('a selector sees only its own work and registered project group alongside general questions',t=>{
  const f=setup(t)
  const real=f.addSource()
  const work=f.write('add',{card:basis(real)})
  const project=f.write('add',{card:basis(real,{scope:'project',question:'是否先核对这组作品的配套材料？'})})
  const general=f.write('add',{card:basis(real,{scope:'general',question:'是否理解实际使用者正在作的选择？'})})
  assert.deepEqual(new Set(rows(f).map(x=>x.id)),new Set([work.id,project.id,general.id]))
  assert.deepEqual(new Set(rows(f,f.sibling).map(x=>x.id)),new Set([project.id,general.id]))
  assert.deepEqual(rows(f,f.other).map(x=>x.id),[general.id])
  assert.deepEqual(rows(f,f.alias).map(x=>x.id),[general.id])
  assert.deepEqual(preferenceRows(f.db,{}).map(x=>x.id),[general.id])
  assert.doesNotMatch(JSON.stringify(rows(f)),/项目甲|甲第一件工作|verified|接收者下一步|我倾向先看一眼/)
  assert.doesNotMatch(JSON.stringify(rows(f)),new RegExp(real))
  assert.throws(()=>history(f,general,successor),/当前负责人|现任/)
  f.take(f.work,successor)
  assert.throws(()=>history(f,general),/现任/)
  const item=history(f,general,successor).items[0]
  assert.equal(item.sources[0].id,real)
  assert.equal(item.sources[0].level,'host')
  assert.equal(item.sources[0].active,true)
  assert.equal(item.sources[0].quote,undefined)
})

test('independent inputs and the two receipt levels remain distinguishable after restart',t=>{
  const f=setup(t)
  const host=f.addSource({quote:'请先看看谁是下一步要使用这份文件的人'})
  const submitted=f.addSource({quote:'我偏向拿实际材料先试用一下'},f.work,owner)
  const result=f.write('add',{card:basis(host,{evidence:[host,submitted]})})
  assert.equal(result.supportCount,2)
  assert.equal(result.evidenceLevel,'mixed')
  f.reopen()
  const page=history(f,result)
  assert.deepEqual(new Set(page.items[0].sources.map(s=>s.level)),new Set(['host','submitted']))
  assert.equal(rows(f)[0].evidenceLevel,'mixed')

  const query='我倾向先了解接收者。然后对照原件再给判断。'
  const split=listen(f.db,{work:f.work,query,mode:'record',request:'several-points-one-input',
    points:[{kind:'preference',frame:'preference',topic:'读者',quote:'我倾向先了解接收者'},
      {kind:'preference',frame:'preference',topic:'证据',quote:'然后对照原件再给判断'}]},verified)
  assert.equal(split.saved.length,2)
  const additional=f.write('add',{card:basis(host,{question:'还有哪一份原材料有必要对照片段？',evidence:split.saved.map(x=>x.id)})})
  assert.equal(additional.supportCount,1)
  assert.equal(additional.evidenceLevel,'host')
})

test('only applicable same-work user points and exact receipts can support a reference',t=>{
  const f=setup(t)
  for(const [i,type] of [
    {kind:'example',frame:'illustration'},
    {kind:'interest',frame:'direct'},
    {kind:'option',frame:'tentative'},
    {kind:'uncertain',frame:'uncertain'},
    {kind:'preference',frame:'reported'},
    {kind:'preference',frame:'illustration'},
    {kind:'preference',frame:'tentative'},
    {kind:'request',frame:'direct'}
  ].entries()){
    const example=f.addSource({quote:'隔离样本第'+i+'条，在下个阶段再核对',topic:'验收例 '+i,...type})
    assert.throws(()=>f.write('add',{card:basis(example)}),/分项原话/)
  }
  const other=f.addSource({quote:'其他项目的工作流单独保留'},f.other,{...successor,verification:{available:true,matched:true}})
  assert.throws(()=>f.write('add',{card:basis(other)}),/分项原话/)
  const content=remember(f.db,{work:f.work,kind:'decision',title:'助手写一条评价',body:'不是分项记录'},'mcp')
  assert.throws(()=>f.write('add',{card:basis(content.id)}),/分项原话/)
  const source=f.addSource({quote:'拿到诚信的产品证据再承诺'})
  // A scoped synthetic deletion mimics a missing audit receipt in an old database.
  f.db.prepare('DELETE FROM glow_checks WHERE work=?').run(f.work)
  assert.throws(()=>f.write('add',{card:basis(source)}),/核对回执/)
})

test('previous local input is advisory only with a matching complete session receipt, checked again on read',t=>{
  const f=setup(t)
  const threadId='9f33b783-62f4-496d-9c22-1f430911e4fd'
  const turn_id='06d2d0aa-b643-4103-9d2f-d39f48b3a85a'
  const legacy={...sessionFromMeta({threadId,'x-codex-turn-metadata':{turn_id}}),origin:'local'}
  // The old CLI stored a full locator, yet passed only the thread in its envelope.
  const ok=f.addSource({topic:'早期作品',kind:'goal',frame:'direct',quote:'我想打开就看到作品'},f.work,{...legacy,turn:undefined})
  const saved=f.write('add',{card:basis(ok,{scope:'general'})})
  assert.equal(saved.evidenceLevel,'submitted')
  assert.equal(preferenceRows(f.db,{}).length,1)
  assert.equal(history(f,saved).items[0].sources[0].level,'submitted')
  f.reopen()
  assert.equal(rows(f).length,1)
  f.db.prepare("UPDATE glow_checks SET receipt=json_set(receipt,'$.status','review') WHERE source=?").run(legacy.source)
  assert.equal(rows(f).length,0)
  assert.equal(history(f,saved).items[0].sources[0].active,false)
})
test('a bare local source, another session, an unrelated receipt or a missing turn cannot qualify',t=>{
  const f=setup(t)
  const meta={threadId:'9f33b783-62f4-496d-9c22-1f430911e4fd','x-codex-turn-metadata':{turn_id:'06d2d0aa-b643-4103-9d2f-d39f48b3a85a'}}
  const legacy={...sessionFromMeta(meta),origin:'local'}
  const callers=[{...owner,origin:'local'}, {...legacy,thread:'9'.repeat(24)},
    {...legacy,source:legacy.source.replace('#turn-','#other-')},{...legacy,source:legacy.source.split('#')[0]}]
  for(const [i,ctx] of callers.entries()){
    const id=f.addSource({topic:'来源例'+i,quote:'我在看第'+i+'份材料'},f.work,ctx)
    assert.throws(()=>f.write('add',{card:basis(id)}),/分项原话/)
  }
  const id=f.addSource({topic:'本地回执',quote:'希望看可复查的依据'},f.work,legacy)
  const saved=f.write('add',{card:basis(id)})
  assert.equal(saved.evidenceLevel,'submitted')
  f.db.prepare("UPDATE glow_checks SET receipt=json_set(receipt,'$.ranges[0][1]',0) WHERE source=?").run(legacy.source)
  assert.equal(rows(f).length,0)
})
test('a temporary preference can guide the current work and expires without affecting a separate card',t=>{
  const f=setup(t)
  const temporary=f.addSource({kind:'decision',frame:'direct',validFor:'phase',topic:'这轮选题',
    quote:'这一阶段暂时先按具体答辩标准查一条出处'})
  const durable=f.addSource({topic:'跨入新领域',quote:'新领域先问终点，再看已有公开经验'})
  const active=f.write('add',{card:basis(temporary)})
  const general=f.write('add',{card:basis(durable,{scope:'general',question:'动手时要先对照已有的公开实践吗？'})})
  assert.throws(()=>f.write('add',{card:basis(temporary,{scope:'general'})}),/超出该建议范围/)
  assert.equal(rows(f).length,2)
  continuity(f.db,'phase',{work:f.work,phase:1,generation:1,label:'第二阶段',reason:'换到新的材料'},owner)
  assert.deepEqual(rows(f).map(r=>r.id),[general.id])
  assert.equal(history(f,active).items[0].sources[0].active,false)
})

test('replacements, an explicit impact and a withdrawal invalidate exactly their own dependent questions',t=>{
  const f=setup(t)
  const first=f.addSource({kind:'decision',frame:'direct',topic:'呈现顺序',quote:'先把事实放前面'})
  const second=f.addSource({kind:'decision',frame:'direct',topic:'使用对象',quote:'练习稿都先给有需要的读者'})
  const third=f.addSource({topic:'被撤回的偏好',quote:'我倾向先试同一家店'})
  const a=f.write('add',{card:basis(first)})
  const b=f.write('add',{card:basis(second,{question:'先列出负责接收的几位读者吗？'})})
  const c=f.write('add',{card:basis(third,{question:'是否先挑能核实已交付结果的店？'})})
  const newFirst=f.addSource({kind:'change',frame:'direct',target:first,topic:'呈现顺序',quote:'开头先给当前需作的决定'})
  assert.deepEqual(new Set(rows(f).map(r=>r.id)),new Set([b.id,c.id]))
  f.addSource({kind:'change',frame:'direct',topic:'练习稿已换人',affects:[second],quote:'练习稿现在用于后续内部交接'})
  assert.deepEqual(rows(f).map(r=>r.id),[c.id])
  remember(f.db,{work:f.work,kind:'withdraw',title:'撤回这项倾向',replaces:third},'mcp')
  assert.deepEqual(rows(f),[])
  assert.equal(history(f,b).items[0].sources[0].active,false)
  const updated=f.write('revise',{...rev(a),reason:'改用本轮明确给出的先后顺序',card:basis(newFirst)})
  assert.equal(updated.revision,2)
  assert.deepEqual(rows(f).map(r=>r.id),[a.id])
  assert.equal(history(f,a).items[1].sources[0].active,false)
})

test('exact retry, compare-and-set and explicit retirement preserve independent preference versions',t=>{
  const f=setup(t)
  const source=f.addSource()
  const a=f.args('add',{card:basis(source)})
  const first=writePreference(f.db,a,owner,version)
  assert.deepEqual(writePreference(f.peer,a,owner,version),{...first,repeated:true})
  assert.throws(()=>writePreference(f.peer,{...a,card:{...a.card,question:'已经想好要改变记录吗？'}},owner,version),/内容不同/)
  assert.throws(()=>f.write('add',{card:basis(source)},f.work,successor),/现任/)
  assert.throws(()=>f.write('add',{card:basis(source)},f.work,{...owner,child:true}),/现任/)
  assert.throws(()=>f.write('add',{card:basis(source)}),/同样/)
  const second=f.write('add',{card:basis(source,{question:'是否先和读者核对真实要看的材料？'})})
  const stale=f.args('retire',{...rev(first),reason:'这项单独停用'})
  remember(f.peer,{work:f.work,title:'补充较新资料',kind:'note'},'mcp')
  assert.throws(()=>writePreference(f.db,stale,owner,version),/有更新/)
  const stopped=f.write('retire',{...rev(first),reason:'由用户改变方向，撤回这张参考卡'})
  assert.deepEqual(rows(f).map(r=>r.id),[second.id])
  const repeated=writePreference(f.peer,a,owner,version)
  assert.equal(repeated.superseded,true)
  assert.deepEqual(repeated.current,{...rev(stopped),status:'retired'})
  assert.deepEqual(history(f,first,owner,{limit:1}).items.map(r=>r.status),['retired'])
  assert.equal(history(f,first,owner,{limit:1}).nextOffset,1)
  assert.equal(history(f,first,owner,{offset:1}).items[0].status,'active')
  assert.throws(()=>f.write('revise',{...rev(first),reason:'这是迟到的修订',card:basis(source)}),/新版/)
  f.take(f.work,successor)
  assert.throws(()=>writePreference(f.peer,a,owner,version),/现任/)
})

test('a general reference must be abstract and malformatted or incomplete cards leave no records',t=>{
  const f=setup(t)
  const source=f.addSource()
  for(const question of [
    '先使用 https://example.org/account',
    '再读取 项目甲/研究/用户',
    '先联系 @用户甲 核实',
    '这次使用 password: example-only'
  ]){
    assert.throws(()=>f.write('add',{card:basis(source,{scope:'general',question})}),/通用建议|私密信息/)
  }
  assert.throws(()=>f.write('add',{card:basis(source,{situations:['只有一个场景']})}),/条数/)
  assert.throws(()=>f.write('add',{card:basis(source,{evidence:[source,source]})}),/不同/)
  assert.throws(()=>f.write('add',{card:basis(source,{question:'甲'.repeat(89)})}),/88/)
  assert.deepEqual(rows(f),[])
})
