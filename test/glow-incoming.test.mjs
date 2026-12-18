import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../src/glow/store.mjs'
import {ensureContinuity,continuity} from '../src/glow/continuity.mjs'
import {collect,incoming} from '../src/glow/incoming.mjs'
import {createWork} from '../src/glow/journal.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import os from 'node:os'
const actor=n=>({origin:'mcp',...sessionFromMeta({threadId:'246299d2-984a-4e6b-85fe-'+String(n).padStart(12,'0')})})
test('work scope, live status, cutoff, phase and receiver gate the read-only adapter',async t=>{
  const root=os.tmpdir(),db=openStore(':memory:',root)
  t.after(()=>db.close())
  ensureContinuity(db)
  const work=createWork(db,{title:'包装版式'}).id
  const scope='p-'+'a'.repeat(20)+'/t-'+'b'.repeat(20)
  const one=actor(1),two=actor(2)
  const setting={enabled:true,since:'2025-01-01T00:00:00.000Z'}
  const bad=()=>assert.fail('must not touch an unrelated source')
  assert.equal(incoming(db,root,setting,work,bad),null)
  db.prepare('UPDATE works SET scope=? WHERE id=?').run(scope,work)
  assert.equal(incoming(db,root,setting,work,bad),null)
  continuity(db,'take',{work,expectedGeneration:0},one)
  assert.equal(incoming(db,root,{enabled:false},work,bad),null)
  await new Promise(f=>setTimeout(f,6))
  const arrived=new Date().toISOString()
  const get=(file,key,cutoff)=>{
    assert.equal(key,scope)
    assert(file.endsWith('workbench.sqlite'))
    const common={time:arrived,title:'阶段判断',summary:'交回原件核查',evidence:'test',category:'learning',key:'l1'}
    return {available:true,items:[common,{...common,key:'l2',time:'2025-02-01T00:00:00.000Z'},
     {...common,key:'d1',category:'delivery',awaited:true,received:true},
     {...common,key:'d2',category:'delivery',awaited:false,received:false}]}
  }
  assert.equal(incoming(db,root,setting,work,get).items.length,1)
  await new Promise(f=>setTimeout(f,6))
  continuity(db,'take',{work,expectedGeneration:1},two)
  const args={work,generation:2,phase:1}
  assert.throws(()=>collect(db,root,setting,args,one,bad),/变化/)
  assert.equal(collect(db,root,setting,args,two,get).accepted,1)
  assert.equal(collect(db,root,setting,args,two,get).accepted,0)
  assert.equal(continuity(db,'inspect',{work},two).review.length,1)
  continuity(db,'phase',{...args,label:'打样'},two)
  assert.equal(incoming(db,root,setting,work,get).items.length,0)
  assert.equal(continuity(db,'inspect',{work},two).review.length,0)
  assert.equal(continuity(db,'inspect',{work},two).history.length,1)
})
