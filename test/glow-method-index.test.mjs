import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {methodSummary,methodPolicy} from '../src/glow/method-index.mjs'
import {initHome,openService} from '../src/glow/service.mjs'

function fixture(t) {
  const tmp=fs.realpathSync(os.tmpdir()),home=fs.mkdtempSync(path.join(tmp,'glow-live-method-'))
  const root=path.join(home,'work'),dir=path.join(root,'.agents')
  fs.mkdirSync(dir,{recursive:true})
  initHome(home,root)
  const app=openService(home)
  const policy=(s)=>fs.writeFileSync(path.join(dir,'glow-methods.json'),s)
  const add=(name,data)=>{
    const p=path.join(dir,'skills',name)
    fs.mkdirSync(p,{recursive:true})
    fs.writeFileSync(path.join(p,'SKILL.md'),data)
  }
  t.after(()=>{
    app.close()
    assert.equal(fs.realpathSync(home),home)
    assert.equal(path.dirname(home),tmp)
    assert(path.basename(home).startsWith('glow-live-method-'))
    fs.rmSync(home,{recursive:true})
  })
  const get=(args={})=>app.call('methods',args)
  return {dir,policy,add,get}
}
test('description stays inside the header, handles folded and quoted text',()=>{
  for(const style of ['>','>-','|','|+','>2-']) {
    assert.equal(methodSummary('\ufeff---\r\nname: qa\r\ndescription: '+style+'\r\n  第一项\r\n  第二项\r\nversion: two\r\n---\r\ndescription: third'),'第一项 第二项')
  }
  assert.equal(methodSummary("---\nname: qa\n---\ndescription: body"),'')
  assert.equal(methodSummary("---\ndescription: 'reader''s question'\n---"),"reader's question")
  assert.equal(methodSummary('---\ndescription: "first: second"\n---'),'first: second')
  assert.equal(methodSummary('description: legacy'),'legacy')
})
test('approved routes are live, shadowed text cannot be retrieved even by old id',t=>{
  const {add,get,policy}=fixture(t)
  add('finance','---\nname: finance\ndescription: >\n  追溯原件\n  核对时点\n---\nnew work')
  add('retired','description: old\nold note')
  add('test-ghost','description: stale')
  const stale=get({id:'test-ghost'}),retired=get({id:'retired'})
  policy(JSON.stringify({version:1,enabled:['finance'],retired:{retired:'finance'}}))
  const list=get().items.filter(m=>m.group==='工作区')
  assert.equal(list.length,1)
  assert.equal(list[0].description,'追溯原件 核对时点')
  assert.equal(list[0].text,undefined)
  assert.equal(get({id:'retired'}).retiredName,'retired')
  assert.equal(get({id:'retired'}).name,'finance')
  assert(!get({id:'retired'}).text.includes('old note'))
  assert.throws(()=>get({id:'retired',sha256:retired.sha256}),/已更新/)
  assert.throws(()=>get({id:retired.id}))
  assert.throws(()=>get({id:stale.id}))
  assert.throws(()=>get({id:stale.name}))
  const orig=get({id:'finance'})
  add('finance','description: 已修订\nchanged')
  assert.throws(()=>get({id:orig.id,sha256:orig.sha256}),/已更新/)
  assert.equal(get({id:'retired'}).description,'已修订')
})
test('unparseable catalog never widens access, packaged controller unaffected',t=>{
  const {policy,get,add}=fixture(t)
  add('unknown','description: not selected')
  const id=get({id:'goalos-controller'}).id
  for (const data of ['{','{}',JSON.stringify({version:1,enabled:['../escape']}),JSON.stringify({version:1,enabled:['one'],retired:{two:'three'}})]){
    policy(data)
    const list=get()
    assert(list.warning)
    assert(list.items.every(m=>m.group==='内置'))
    assert.equal(get({id}).name,'goalos-controller')
  }
  assert.equal(methodPolicy('{"version":1,"enabled":["ab","ab"]}').state,'invalid')
})
test('an old project name never redirects a packaged method',t=>{
  const {policy,get,add}=fixture(t)
  const old=get({id:'goalos-controller'})
  add('scope','description: scoped')
  policy(JSON.stringify({version:1,enabled:['scope'],retired:{'goalos-controller':'scope'}}))
  assert.equal(get({id:'goalos-controller'}).sha256,old.sha256)
  assert.equal(get({id:old.id}).name,'goalos-controller')
})
