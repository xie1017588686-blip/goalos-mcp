import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {readPlan,releaseReadPlans,tx} from '../src/glow/store.mjs'
import {initHome,openService} from '../src/glow/service.mjs'

test('prepared reads are connection-specific, bounded and re-evaluated for each snapshot',t=>{
  const left=new DatabaseSync(':memory:'),right=new DatabaseSync(':memory:')
  t.after(()=>{left.close();right.close()})
  for(const db of [left,right])db.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY, x TEXT)')
  const sql='SELECT x FROM sample WHERE id=?'
  const first=readPlan(left,sql)
  assert.equal(readPlan(left,sql),first)
  assert.notEqual(readPlan(right,sql),first)
  const insert=left.prepare('INSERT INTO sample(x) VALUES(?)')
  insert.run('初稿')
  assert.equal(first.get(1).x,'初稿')
  assert(!readPlan(right,sql).get(1))
  assert(!readPlan(left,sql).get(2))
  assert.throws(()=>tx(left,()=>{
    insert.run('待撤')
    assert.equal(readPlan(left,sql).get(2).x,'待撤')
    throw Error('undo')
  }),/undo/)
  assert(!readPlan(left,sql).get(2))
  insert.run('后续')
  assert.equal(readPlan(left,sql).get(2).x,'后续')
  left.exec('CREATE INDEX sample_x ON sample(x)')
  assert.equal(readPlan(left,sql).get(1).x,'初稿')
  for(let i=0;i<90;i++)readPlan(left,'SELECT ? AS col'+i).get(i)
  const fresh=readPlan(left,sql)
  assert.notEqual(fresh,first)
  releaseReadPlans(left)
  assert.notEqual(readPlan(left,sql),fresh)
})
test('a warm reader sees corrections, withdrawal, changed evidence, and handoff by a different connection',async t=>{
  const tmp=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(tmp,'glow-fresh-'))
  const root=path.join(dir,'desk'),home=path.join(dir,'data')
  fs.mkdirSync(root)
  initHome(home,root)
  const a=openService(home),b=openService(home)
  t.after(()=>{
    a.close();b.close()
    assert.equal(fs.realpathSync(dir),dir)
    assert.equal(path.dirname(dir),tmp)
    assert(path.basename(dir).startsWith('glow-fresh-'))
    fs.rmSync(dir,{force:true,recursive:true})
  })
  const work=a.call('new_work',{title:'末班渡船'}).id
  const cold=(name,args={})=>a.call(name,{work,...args},'mcp',{thread:'0'.repeat(24)})
  const write=(name,args={})=>b.call(name,{work,...args},'mcp',{thread:'1'.repeat(24)})
  const q={query:'渡船几点开'}
  const first=cold('listen',{query:'渡船你继续负责，开船先按九点。',assignment:'渡船你继续负责',mode:'take',generation:0,expected:0,points:[
    {topic:'开船',kind:'decision',quote:'开船先按九点',priority:'carry'}]})
  const nine=first.saved[0].id
  const proof=cold('remember',{kind:'evidence',title:'九点时刻已核对',body:'已核对',basedOn:[nine]})
  const old=cold('open_record',{id:proof.id}).recorded
  for(let i=0;i<12;i++){
    const page=cold('brief',q)
    assert.equal(page.carry[0].id,nine)
    assert.equal(page.handoff.owner,'self')
    assert.equal(cold('recall',q).handoff.owner,'self')
    assert(!cold('open_record',{id:proof.id}).needsReview)
  }
  await new Promise(resolve=>setTimeout(resolve,6))
  const current=write('brief')
  const later=write('listen',{mode:'take',query:'后面你来跟，渡船改十点。',assignment:'后面你来跟',
    generation:current.handoff.generation,expected:current.expected,points:[
      {topic:'开船',kind:'change',quote:'渡船改十点',target:nine}]})
  const ten=later.saved[0].id
  assert.equal(cold('brief',q).handoff.owner,'other')
  assert.equal(cold('brief',q).carry[0].id,ten)
  assert.equal(cold('brief',{...q,known:old,at:old}).carry[0].id,nine)
  assert(cold('open_record',{id:proof.id}).needsReview)
  assert.equal(cold('trace',{id:nine}).current,ten)
  assert.equal(cold('recall',q).handoff.owner,'other')
  const item=write('remember',{kind:'idea',title:'沿江观景',body:'可选'})
  assert(cold('timeline',{active:true}).items.some(x=>x.id===item.id))
  write('remember',{kind:'withdraw',title:'停止考虑',reason:'仅示例',replaces:item.id})
  assert(!cold('timeline',{active:true}).items.some(x=>x.id===item.id))
  assert.equal(cold('trace',{id:item.id}).current,null)
  assert.throws(()=>write('remember',{kind:'evidence',title:'暂存',audience:'result',body:'待核'}),/kind=done/)
  assert.throws(()=>write('remember',{kind:'done',title:'已交',audience:'result',body:'待核'}),/proof/)
})
