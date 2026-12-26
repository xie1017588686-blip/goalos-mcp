import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {openService,initHome,version} from '../src/glow/service.mjs'
import {continuity} from '../src/glow/continuity.mjs'
import {roundStatus,roundDue,roundSchedules,roundBlockers,roundRun,closeRound} from '../src/glow/rounds.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'
import {lessonFixture} from './data/lesson-fixture.mjs'

const hour=3600000,base=Date.parse('2026-12-12T10:00:00Z'),due=base+6*hour
const ctx={origin:'mcp',thread:'a'.repeat(24),profileHash:'first'}
const other={...ctx,thread:'b'.repeat(24)}
function fixture(t){
  const dir=mkdtempSync(path.join(tmpdir(),'glow-lease-')),home=path.join(dir,'glow')
  initHome(home,dir)
  const open=()=>openService(home,{scan:false})
  let svc=open()
  t.after(()=>{svc.close();rmSync(dir,{recursive:true,force:true})})
  const work=svc.call('new_work',{title:'到期续查',project:'实测'},'mcp',ctx).id
  continuity(svc.db,'take',{work,expectedGeneration:0},ctx)
  return {work,open,get db(){return svc.db},reopen(){svc.close();svc=open()},
    read:(time=due,c=ctx,extra={})=>roundStatus(svc.db,{work,...extra},c,version,time),
    notice:(time=due,c=ctx)=>roundDue(svc.db,work,c,time),
    run:(a,time=due,c=ctx)=>roundRun(svc.db,a,c,time),
    close:(a,time=due,c=ctx)=>closeRound(svc.db,a,c,version,time)}
}
function finish({work,expected,generation,phase,receipt,round}){
  return {work,expected,generation,phase,receipt,request:'finish-'+round,
    purpose:'对照两种核验办法',change:'需要核对原稿',source:'实测/试验.md',next:'另查日期',isolation:'fresh-context',
    findings:[
      {id:'a',agent:'main',lane:'mature',units:9,question:'需求还有效吗',outcome:'原帖尚在',source:'https://example.org/a'},
      {id:'b',agent:'other',lane:'independent',units:1,question:'有别的来源吗',outcome:'没有找到',source:'https://example.org/b'}]}
}
function operation({work,expected,generation,phase,round},request='one',action='start',lease){
  return {work,expected,generation,phase,round,request,action,...(lease&&{lease})}
}
function begin(t){
  const q=fixture(t)
  q.close(finish(q.read(base)),base)
  return q
}
test('existing clock required, legacy reads stay read-only and only the current owner gets a reminder',t=>{
  const q=fixture(t)
  assert.equal(q.notice(),null)
  assert.throws(()=>q.run(operation(q.read())),/已有研究记录/)
  q.close(finish(q.read(base)),base)
  assert.throws(()=>q.run(operation(q.read()),due-1),/不足六小时/)
  q.db.exec('PRAGMA query_only=ON')
  assert.equal(q.notice(due-1),null)
  const info={work:q.work,round:2,state:'due',nextAt:new Date(due).toISOString(),trigger:'manual'}
  assert.deepEqual(q.notice(),info)
  assert.deepEqual(q.read().run,info)
  assert.deepEqual(q.notice(due+120*hour),info)
  for(const caller of [other,{...ctx,child:true},{...ctx,origin:'ui'},{}]){
    assert.equal(q.notice(due,caller),null)
    assert.equal(q.read(due,caller).run,undefined)
  }
  assert.equal(q.read(due,ctx,{role:'independent'}).run,undefined)
  assert.equal(q.read(due,ctx,{role:'history'}).run,undefined)
  assert.equal(roundDue(q.db,'missing',ctx,due),null)
  assert.equal(q.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_round_runs'").get(),undefined)
  q.db.exec('PRAGMA query_only=OFF')
  q.db.prepare('UPDATE works SET present=0 WHERE id=?').run(q.work)
  assert.equal(q.notice(),null)
})
test('a second connection cannot start twice, reopening and retrying leave one reservation and one completion',t=>{
  const q=begin(t),time=due+48*hour,a=operation(q.read(time))
  const peer=q.open()
  let lease
  try{
    const stale=roundStatus(peer.db,{work:q.work},ctx,version,time)
    const held=q.run(a,time)
    lease=held.lease
    assert.equal(held.state,'running')
    assert.equal(Date.parse(held.expiresAt),time+hour/2)
    assert.throws(()=>roundRun(peer.db,operation(stale,'second'),ctx,time),/已经开工/)
    assert.throws(()=>closeRound(peer.db,finish(stale),ctx,version,time),/开工凭据/)
    assert.throws(()=>q.run({...a,expected:0},time),/数据发生变化/)
    assert.throws(()=>q.run({...a,request:'second',duration:24},time),/稳定/)
  }finally{peer.close()}
  q.reopen()
  const replay=q.run(a,time+100)
  assert.ok(replay.repeated)
  assert.equal(replay.lease,lease)
  assert.equal(Date.parse(replay.expiresAt),time+hour/2)
  assert.equal(q.read(time).run.state,'running')
  assert.equal(JSON.stringify(q.read(time)).includes(lease),false)
  const bad={...finish(q.read(time)),lease:'bad'}
  assert.throws(()=>q.close(bad,time),/开工凭据/)
  const good={...bad,lease}
  assert.throws(()=>q.close({...good,findings:[]},time))
  assert.equal(q.notice(time).state,'running')
  const done=q.close(good,time+200)
  assert.equal(done.n,2)
  assert.equal(Date.parse(done.nextAt),time+200+6*hour)
  assert.equal(q.close(good,time+300).repeated,true)
  assert.equal(q.notice(time+300),null)
  assert.throws(()=>q.run(a,time+300),/轮次/)
  assert.equal(q.notice(time+200+6*hour).state,'due')
  assert.equal(JSON.stringify(q.read(time+300,ctx,{role:'history'})).includes(lease),false)
})
test('renewal, release and expiration do not resurrect leases or change the clock',t=>{
  const q=begin(t),plan=q.read(),a=operation(plan),first=q.run(a)
  const renew=operation(plan,'extend','renew',first.lease)
  const renewed=q.run(renew,due+hour/4)
  assert.equal(Date.parse(renewed.expiresAt),due+hour*0.75)
  assert.equal(q.run(renew,due+hour/2).expiresAt,renewed.expiresAt)
  const release=operation(plan,'leave','release',first.lease)
  assert.equal(q.run(release,due+hour/2).state,'released')
  assert.equal(q.notice(due+hour/2).state,'due')
  assert.throws(()=>q.run(a,due+hour/2),/已失效/)
  const replacement=q.run(operation(plan,'replace'),due+hour/2)
  assert.notEqual(replacement.lease,first.lease)
  const delayed=q.run(release,due+hour/2)
  assert.ok(delayed.repeated)
  assert.deepEqual(delayed.current,q.notice(due+hour/2))
  assert.equal(JSON.stringify(delayed).includes(replacement.lease),false)
  assert.equal(q.notice(due+hour/2).state,'running')
  assert.throws(()=>q.run({...release,request:'stale'},due+hour/2),/凭据/)
  assert.equal(q.notice(due+hour-1).state,'running')
  q.reopen()
  assert.equal(q.notice(due+hour).state,'due')
  assert.throws(()=>q.close({...finish(plan),lease:replacement.lease},due+hour),/凭据/)
  assert.throws(()=>q.run(operation(plan,'late','renew',replacement.lease),due+hour),/凭据/)
  const resumed=q.run(operation(plan,'again'),due+hour)
  assert.equal(resumed.round,2)
  assert.equal(resumed.nextAt,first.nextAt)
  q.run(operation(plan,'free','release',resumed.lease),due+hour)
  assert.equal(q.close(finish(q.read(due+hour)),due+hour).n,2)
})
test('ownership and phase changes invalidate old tickets without blocking the new owner',t=>{
  const q=begin(t),plan=q.read(),a=operation(plan)
  assert.throws(()=>q.run(a,due,{...ctx,child:true}),/负责人/)
  assert.throws(()=>q.run(a,due,other),/负责人/)
  assert.throws(()=>q.run({...a,expected:0}),/工作进展/)
  const first=q.run(a)
  continuity(q.db,'phase',{work:q.work,generation:plan.generation,phase:plan.phase,label:'下阶段'},ctx)
  assert.equal(q.notice().state,'due')
  assert.throws(()=>q.run(a),/阶段/)
  assert.throws(()=>q.close(finish(q.read())),/重新开工/)
  const newPhase=q.read(),second=q.run(operation(newPhase,'post-phase'))
  assert.notEqual(first.lease,second.lease)
  continuity(q.db,'take',{work:q.work,expectedGeneration:plan.generation},other)
  assert.equal(q.notice(),null)
  assert.equal(q.notice(due,other).state,'due')
  assert.throws(()=>q.close({...finish(newPhase),lease:second.lease}),/负责人/)
  const takeover=q.read(due,other)
  assert.throws(()=>q.close({...finish(takeover),lease:second.lease},due,other),/凭据/)
  assert.throws(()=>q.close(finish(takeover),due,other),/重新开工/)
  assert.throws(()=>q.close({...finish(takeover),receipt:newPhase.receipt},due,other),/重新读取/)
  const current=q.run(operation(takeover,'post-transfer'),due,other)
  assert.equal(q.close({...finish(takeover),lease:current.lease},due,other).n,2)
})
test('deleting an expired ticket cannot turn reserved research into a manual completion',t=>{
  const q=begin(t),prev=q.read(),hold=q.run(operation(prev))
  const time=due+hour/2
  q.reopen()
  const fresh=q.read(time)
  assert.equal(fresh.run.restartRequired,true)
  assert.throws(()=>q.close({...finish(prev),lease:hold.lease},time),/凭据/)
  assert.throws(()=>q.close(finish(prev),time),/重新开工/)
  assert.throws(()=>q.close(finish(fresh),time),/重新开工/)
  assert.equal(q.read(time).round,2)
  const next=q.run(operation(fresh,'restart'),time)
  assert.throws(()=>q.close({...finish(prev),lease:hold.lease},time),/凭据/)
  assert.equal(q.close({...finish(fresh),lease:next.lease},time).n,2)
})
test('the same read-only clock serves the desk and the owner, including standalone notes',t=>{
  const q=begin(t),hook={...ctx,origin:'hook'}
  q.db.exec('PRAGMA query_only=ON')
  assert.deepEqual(roundSchedules(q.db,ctx,due-1),[
    {work:q.work,round:2,nextAt:new Date(due).toISOString(),state:'waiting'}])
  for(const actor of [other,{...hook,child:true},{...ctx,origin:'ui'},{}])
    assert.deepEqual(roundSchedules(q.db,actor,due),[])
  assert.deepEqual(roundSchedules(q.db,hook,due),roundSchedules(q.db,ctx,due))
  q.db.exec('PRAGMA query_only=OFF')
  const held=q.run(operation(q.read()))
  q.db.exec('PRAGMA query_only=ON')
  for(const at of [due,due+hour/2]){
    const calculated=roundSchedules(q.db,ctx,at)
    assert.deepEqual({...calculated[0],trigger:'manual'},q.notice(at))
    assert.equal(JSON.stringify(calculated).includes(held.lease),false)
  }
})
test('rescan of a removed project hides its still-present notes and stops stale opens and completions',async t=>{
  const f=await lessonFixture(t),actor={...sessionFromMeta(f.user),origin:'mcp'}
  const {db}=f.svc
  const read=at=>roundStatus(db,{work:f.work},actor,version,at)
  closeRound(db,{...finish(read(base)),source:'甲工作室/试验.md'},actor,version,base)
  const prior=read(due)
  assert.equal(roundSchedules(db,actor,due)[0].work,f.work)
  renameSync(path.join(f.root,'甲工作室'),path.join(path.dirname(f.root),'movedDemo'))
  f.svc.call('rescan')
  assert.equal(db.prepare('SELECT present FROM works WHERE id=?').get(f.work).present,1)
  assert.equal(roundDue(db,f.work,actor,due),null)
  assert.deepEqual(roundSchedules(db,actor,due),[])
  assert.throws(()=>roundRun(db,operation(prior),actor,due),/原工作/)
  assert.throws(()=>closeRound(db,{...finish(prior),source:'甲工作室/试验.md'},actor,version,due),/所属项目/)
})
test('a legacy writer rolls back its entire transaction, and downgrade checks still see expired reservations',t=>{
  const q=begin(t),plan=q.read(),peer=q.open()
  try{
    const before=peer.db.prepare('SELECT count(*) n FROM events').get().n
    const insert=peer.db.prepare(`INSERT INTO glow_research_rounds(work,n,request,fingerprint,event,finished,detail)
      SELECT work,n+1,'old-client','legacy',?,finished,detail FROM glow_research_rounds WHERE work=? AND n=1`)
    const oldWrite=()=>{
      peer.db.exec('BEGIN IMMEDIATE')
      const e=peer.call('remember',{work:q.work,kind:'note',title:'旧连接',body:'模拟先写佐证记录'},'mcp',ctx)
      insert.run(e.id,q.work)
    }
    assert.deepEqual(roundBlockers(peer.db),[])
    assert.equal(peer.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_guard_reserved_round'").get(),undefined)
    const held=q.run(operation(plan))
    assert.throws(oldWrite,/本轮已保留/)
    assert.equal(peer.db.isTransaction,false)
    assert.equal(peer.db.prepare('SELECT count(*) n FROM events').get().n,before)
    assert.equal(q.read().expected,plan.expected)
    assert.equal(q.read(due+hour).run.restartRequired,true)
    peer.db.exec('PRAGMA query_only=ON')
    assert.deepEqual(roundBlockers(peer.db),[{work:q.work,round:2,expiresAt:held.expiresAt}])
    peer.db.exec('PRAGMA query_only=OFF')
    assert.throws(oldWrite,/本轮已保留/)
    const next=q.run(operation(plan,'resumed'),due+hour)
    q.run(operation(plan,'returned','release',next.lease),due+hour)
    assert.deepEqual(roundBlockers(peer.db),[])
    oldWrite()
    assert.equal(peer.db.prepare('SELECT max(n) n FROM glow_research_rounds').get().n,2)
    peer.db.exec('ROLLBACK')
    assert.equal(q.close(finish(q.read(due+hour)),due+hour).n,2)
    assert.deepEqual(peer.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{peer.close()}
})
test('the proof of successful close and its round cannot commit separately',t=>{
  const q=begin(t),plan=q.read(),held=q.run(operation(plan))
  const good={...finish(plan),lease:held.lease}
  q.db.exec(`CREATE TEMP TRIGGER fail_close BEFORE INSERT ON glow_research_rounds
    BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;`)
  assert.throws(()=>q.close(good),/simulated write failure/)
  assert.equal(q.db.prepare('SELECT count(*) n FROM glow_round_closures').get().n,0)
  assert.equal(roundBlockers(q.db).length,1)
  q.reopen()
  const done=q.close(good)
  assert.equal(q.db.prepare('SELECT event FROM glow_round_closures').get().event,done.event)
  assert.deepEqual(roundBlockers(q.db),[])
  assert.deepEqual(q.db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(q.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  const later=due+6*hour
  assert.equal(q.close(finish(q.read(later)),later).n,3)
})
