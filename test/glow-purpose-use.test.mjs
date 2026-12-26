import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {initHome,openService} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'

function fixture(t){
  const base=fs.realpathSync(process.env.GLOWOS_CONTINUITY_TEMP??os.tmpdir())
  const folder=fs.mkdtempSync(path.join(base,'glow-purpose-use-'))
  const home=path.join(folder,'data'),workRoot=path.join(folder,'root')
  fs.mkdirSync(workRoot)
  initHome(home,workRoot)
  const service=openService(home)
  t.after(()=>{
    service.close()
    assert.equal(path.dirname(fs.realpathSync(folder)),base)
    assert(path.basename(folder).startsWith('glow-purpose-use-'))
    fs.rmSync(folder,{force:true,recursive:true})
  })
  const tools=extension(service).tools
  const tool=name=>tools.find(x=>x.name===name)
  const meta={threadId:'59add6d4-4f4a-41b3-b22a-0af11cda4bce'}
  const work=service.call('new_work',{title:'项目文件分发'}).id
  const call=(name,args)=>tool(name).run(null,{work,...args},meta)
  const save=(...rows)=>{
    const points=rows.map(p=>({kind:'decision',aspect:'delivery',...p}))
    const result=call('listen',{query:points.map(p=>p.quote).join('。'),mode:'record',points})
    assert.deepEqual(result.declined,[])
    assert.equal(result.saved.length,points.length)
    return result.saved.map(p=>p.id)
  }
  const read=(draft,...deliveryIds)=>call('brief',{draft,...(deliveryIds.length&&{deliveryIds})})
  const legacy=id=>service.db.prepare("UPDATE glow_context SET info=json_remove(info,'$.countTarget') WHERE event=?").run(id)
  const info=id=>service.db.prepare('SELECT info FROM glow_context WHERE event=?').get(id).info
  return {tool,save,read,legacy,info,call}
}
const copies={topic:'保存用途',quote:'保留两个用途，本机一份，GitHub 一份',unit:'items',count:2}
const list={topic:'通知排版',quote:'答复请逐项列出两条',unit:'items',count:2,countTarget:'format'}
const correct='本机和 GitHub 留当前及上一版，腾讯只留当前版。'
const irrelevant='- 首页换色\n- 头像换图'

test('legacy quantities do not decide success from the length of an unrelated answer',t=>{
  const {save,read,legacy,info}=fixture(t)
  const [a,b,c]=save(copies,{topic:'时间深度',quote:'只保留当前与上一版',unit:'items',count:2},
    {topic:'独立分发范围',quote:'腾讯仅当前',unit:'items',count:1})
  for(const id of [a,b,c])legacy(id)
  const previous=[a,b,c].map(info)
  for(const draft of [correct,irrelevant]){
    const {delivery,draftCheck}=read(draft)
    assert(delivery.items.every(row=>row.countTarget==='legacy'))
    assert.equal(draftCheck.status,'no_rules')
    assert.deepEqual(draftCheck.against,[])
    assert.equal(draftCheck.actual,undefined)
    assert(!JSON.stringify(draftCheck).includes(a))
    const scoped=read(draft,a,b,c).draftCheck
    assert.equal(scoped.status,'review_required')
    assert.deepEqual(scoped.review.map(x=>x.id),[a,b,c])
    assert(scoped.review.every(x=>x.quote&&x.next&&!('actual' in x)&&!('equal' in x)))
  }
  assert.deepEqual([a,b,c].map(info),previous)
})

test('two purposes and a requested list in one message are independently revisable',t=>{
  const {save,read,tool}=fixture(t)
  assert.deepEqual(tool('listen').inputSchema.properties.points.items.properties.countTarget.enum,['format','objects'])
  const [a,b]=save({...copies,countTarget:'objects'},list)
  const result=read(irrelevant,a,b).draftCheck
  assert.equal(result.status,'review_required')
  assert.deepEqual(result.against.map(x=>[x.id,x.actual,x.equal]),[[b,2,true]])
  assert.deepEqual(result.review.map(x=>[x.id,x.countTarget,x.quote]),[[a,'objects',copies.quote]])
  assert.equal(read(correct,b).draftCheck.against[0].equal,false)
  const [changed]=save({...list,kind:'change',target:b,count:3,quote:'通知改为逐条列出三条'})
  const after=read('1. 甲\n2. 乙\n3. 丙',a,changed).draftCheck
  assert.equal(after.against[0].equal,true)
  assert.deepEqual(after.review,result.review)
  assert.throws(()=>read(correct,a,b),e=>e.status===409)
  const [scope]=save({...copies,kind:'change',target:a,quote:'改为仅在本机保留一份',count:1,countTarget:'objects'})
  assert.deepEqual(read(irrelevant,changed,scope).draftCheck.against.map(x=>[x.id,x.equal]),[[changed,false]])
  assert.throws(()=>read(irrelevant,a),e=>e.status===409)
})

test('new ambiguous items remain distinct from old text rules and cannot crowd them out',t=>{
  const {save,read,legacy}=fixture(t)
  const [text]=save({topic:'通知行数',quote:'通知用两行',unit:'lines',count:2})
  legacy(text)
  let outside
  for(let i=0;i<32;i++){
    const [id]=save({topic:'分发地点 '+i,quote:'向第 '+i+' 个地点各送两份',unit:'items',count:2})
    outside??=id
  }
  const {delivery,draftCheck}=read('第一行\n第二行')
  assert(!delivery.items.some(x=>x.id===outside||x.id===text))
  assert.deepEqual(draftCheck.against.map(x=>[x.id,x.equal]),[[text,true]])
  const check=read(irrelevant,outside).draftCheck
  assert.equal(check.review[0].countTarget,'unconfirmed')
  assert.equal(check.against.length,0)
  const [other]=save(list)
  const select=read(irrelevant).draftCheck
  assert.equal(select.status,'select_delivery')
  assert.deepEqual(select.options.map(x=>x.id),[other,text])
})

test('invalid classification and withdrawn evidence cannot promote a draft to checked',t=>{
  const {save,read,call}=fixture(t)
  for(const bad of [{...list,countTarget:'legacy'},{...list,countTarget:null},
    {topic:'通知',quote:'逐项写',countTarget:'format'},{...list,aspect:'scope'}]){
    assert.throws(()=>save(bad),e=>e.status===400)
  }
  const [id]=save({...copies,countTarget:'objects'})
  call('remember',{kind:'evidence',title:'用途改变',body:'已收到变更原件',affects:[id]})
  assert.throws(()=>read(irrelevant,id),e=>e.status===409)
})

test('explicit list counts ignore version numbers, signed values and emphasis; historical list requests stay unclassified',t=>{
  const {save,read,legacy}=fixture(t)
  const [id]=save(list)
  const nonList='2.4.0 当前版\n**历史记录**\n-30\n+40'
  const check=draft=>read(draft,id).draftCheck
  assert.equal(check(nonList).against[0].actual,0)
  for(const draft of ['1、甲\n2、乙','1. 甲\n2) 乙','• 甲\n•乙','- 甲\n* 乙']){
    assert.equal(check(nonList+'\n'+draft).against[0].equal,true)
  }
  legacy(id)
  const old=check('1、甲\n2、乙')
  assert.equal(old.review[0].countTarget,'legacy')
  assert.deepEqual(old.against,[])
})
