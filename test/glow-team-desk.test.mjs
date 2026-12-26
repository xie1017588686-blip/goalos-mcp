import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {digest} from '../src/glow/store.mjs'
import {continuity} from '../src/glow/continuity.mjs'
import {initHome,openService,version} from '../src/glow/service.mjs'
import {roundStatus,closeRound} from '../src/glow/rounds.mjs'
import {learningDesk,checkOwnedClock} from '../src/glow/team-desk.mjs'
import {handleHostEvent} from '../src/glow/host.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {lessonFixture} from './data/lesson-fixture.mjs'
const hour=3600000
const id='ad21746e-9fa6-4c05-9efa-5c77d12300c1'
const turn='ad21746e-9fa6-4c05-9efa-5c77d12300c2'
const ctx={origin:'mcp',thread:digest(id).slice(0,24),profileHash:'one'}
const another={...ctx,thread:'d'.repeat(24)}
test('tool names can find their own records without a work id in old detail=none indexes',async t=>{
  const f=await lessonFixture(t)
  const hit=f.record('请在 learning_desk 复核 round_run 的实际结果和 read_step__v2_').id
  const noise=f.record('learning 与另一套 run 说明',f.away).id
  for(const large of [false,true]){
    if(large){
      const db=f.svc.db
      const filler=f.record('只提高索引水位').id
      const {seq}=db.prepare('SELECT seq FROM events WHERE id=?').get(filler)
      db.prepare('UPDATE events SET seq=4150 WHERE id=?').run(filler)
      db.prepare('UPDATE search SET rowid=4150 WHERE rowid=?').run(seq)
      assert.ok(db.prepare('SELECT max(seq) AS n FROM events').get().n>4000)
    }
    for(const query of ['learning_desk','ROUND_RUN','read_step__v2_', '本次查 learning_desk 和 round_run']){
      for(const method of ['recall','compose','search']){
        const response=f.call(method,{query,...(method==='search'?{}:{stage:'verify'})})
        const result=response.evidence??response
        if(result.ambiguous){
          assert.ok(query.startsWith('本次查')&&method!=='search')
          assert.equal(result.matches?.[0]?.id,f.work)
          assert.equal(result.items.length,0)
        }else assert.ok(result.items?.some(row=>row.id===hit),method+' '+query)
        assert.ok(!result.items?.some(row=>row.id===noise))
      }
    }
  }
})
function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'glow-team-desk-'))
  const home=path.join(dir,'data')
  const root=path.join(dir,'work')
  fs.mkdirSync(root)
  initHome(home,root)
  const svc=openService(home,{scan:false})
  t.after(()=>{svc.close(); fs.rmSync(dir,{recursive:true,force:true})})
  const {db}=svc
  const run=(name,args={},as=ctx)=>svc.call(name,args,'mcp',as)
  const take=(work,actor=ctx)=>continuity(db,'take',{work,expectedGeneration:continuity(db,'inspect',{work},actor).generation},actor)
  function make(title,actor=ctx){
    const work=run('new_work',{title,project:'可见性'},actor).id
    take(work,actor)
    return work
  }
  const finish=({work,expected,generation,phase,receipt,round})=>({work,expected,generation,phase,receipt,
    request:'item-'+round,purpose:'查询物件'+round,change:'已核实原件',next:'查另一项',
    source:'可见性/依据.md',isolation:'fresh-context',
    findings:[{id:'main',lane:'mature',agent:'lead',question:'是否支持',outcome:'满足旧条件',source:'https://example.org/one',units:9},
      {id:'extra',lane:'independent',agent:'other',question:'哪里行不通',outcome:'重开时未验证',source:'https://example.org/two',units:1}]})
  const seal=(work,when,actor=ctx)=>closeRound(db,finish(roundStatus(db,{work},actor,version,when)),actor,version,when)
  const host=(opt={})=>handleHostEvent({hook_event_name:'UserPromptSubmit',cwd:root,session_id:id,
    thread_id:id,turn_id:turn,prompt:'工作进度怎么样了',...opt},{cwd:root,home,env:{}})
  return {root,home,svc,db,run,take,make,finish,seal,host}
}
test('only the verified owner is told when due, without free text or scheduling', async t=>{
  const {db,run,take,make,seal,host}=setup(t)
  const base=Date.now()-24*hour
  const work=make('不许透传的内容')
  const other=make('不同任务',another)
  seal(other,base,another)
  assert.equal(run('learning_desk').total,0)
  assert.doesNotMatch((await host()).hookSpecificOutput.additionalContext,/learning_desk/)
  seal(work,base)
  const clock={origin:'hook',thread:ctx.thread}
  assert.equal(checkOwnedClock(db,clock,base+6*hour-1),false)
  assert.equal(checkOwnedClock(db,clock,base+6*hour),true)
  assert.equal(checkOwnedClock(db,{...clock,child:true}),false)
  assert.equal(checkOwnedClock(db,ctx),false)
  const cue=(await host()).hookSpecificOutput.additionalContext
  assert.match(cue,/learning_desk/)
  assert.doesNotMatch(cue,/不许透传|查询物件|依据.md|https|可见性/)
  assert.doesNotMatch((await host({prompt:'口令不要保存'})).hookSpecificOutput.additionalContext,/learning_desk/)
  assert.equal((await host({is_subagent:true})).hookSpecificOutput,undefined)
  assert.match((await host({hook_event_name:'SessionStart',source:'compact'})).hookSpecificOutput.additionalContext,/learning_desk/)
  assert.equal(run('brief',{work}).roundDue.round,2)
  assert.equal(run('brief',{work,at:new Date().toISOString()}).roundDue,undefined)
  assert.equal(run('recall',{work,stage:'choose',query:'原件怎么查',budget:3500}).roundDue.state,'due')
  assert.equal(run('recall',{work,stage:'routine',query:'你好'}).roundDue,undefined)
  assert.equal(run('brief',{work},another).roundDue,undefined)
  assert.equal(run('brief',{work},{...ctx,child:true}).roundDue,undefined)
  take(work,another)
  assert.equal(run('learning_desk').total,0)
  assert.doesNotMatch((await host()).hookSpecificOutput.additionalContext,/learning_desk/)
  assert.equal(run('learning_desk',{},another).due,2)
  assert.equal(db.prepare('SELECT count(*) n FROM glow_research_rounds').get().n,2)
})
test('manual reserve, resume, finish and waiting states on actual service and tool paths',async t=>{
  const {svc,db,run,make,seal,host,finish}=setup(t)
  const work=make('状态转换')
  const def=extension(svc).tools
  const call=(name,args)=>def.find(x=>x.name===name).run(null,args,{threadId:id})
  assert.ok(def.find(x=>x.name==='learning_desk').annotations.readOnlyHint)
  assert.equal(def.find(x=>x.name==='round_run').annotations.readOnlyHint,false)
  assert.equal(def.find(x=>x.name==='learning_clock_flag'),undefined)
  assert.throws(()=>run('learning_clock_flag'))
  assert.throws(()=>run('learning_desk',{thread:another.thread}))
  assert.throws(()=>run('learning_desk',{},{...ctx,child:true}))
  assert.throws(()=>run('learning_desk',{},{origin:'mcp'}))
  seal(work,Date.now()-20*hour)
  const a=call('learning_round',{work})
  const start={action:'start',request:'reserve-2',work,phase:a.phase,generation:a.generation,round:a.round,expected:a.expected}
  const reserve=call('round_run',start)
  assert.equal(reserve.state,'running')
  assert.throws(()=>run('round_run',{...start,request:'reserve-b'}))
  const desk=call('learning_desk',{})
  assert.equal(desk.items[0].round.state,'running')
  assert.ok(!JSON.stringify(desk).includes(reserve.lease))
  assert.doesNotMatch((await host()).hookSpecificOutput.additionalContext,/learning_desk/)
  const end=finish(run('learning_round',{work}))
  assert.throws(()=>run('finish_round',end))
  const closed=call('finish_round',{...end,lease:reserve.lease})
  assert.equal(closed.n,2)
  const after=call('learning_desk',{})
  assert.equal(after.items[0].round.state,'waiting')
  assert.equal(after.due,0)
  assert.equal(after.items[0].round.nextAt,closed.nextAt)
  assert.equal(run('brief',{work}).roundDue,undefined)
  assert.equal(learningDesk(db,{},ctx,Date.parse(closed.nextAt)).due,1)
  assert.equal(run('learning_round',{work,role:'independent'}).previous,undefined)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
})
test('a desk page is narrow and stable on simultaneous overdue jobs with different stages',t=>{
  const {db,run,make,seal}=setup(t)
  const base=Date.now()-7*hour
  const works=Array.from({length:5},(_,i)=>make('事项'+i))
  works.forEach(w=>seal(w,base))
  const snapshot=()=>db.prepare('SELECT total_changes() AS count').get().count
  const before=snapshot()
  db.exec('PRAGMA query_only=ON')
  const p=run('learning_desk',{limit:2})
  const q=run('learning_desk',{limit:3,offset:p.nextOffset})
  assert.deepEqual([...p.items,...q.items].map(x=>x.work),[...works].sort())
  assert.equal(q.nextOffset,undefined)
  assert.equal(p.due,5)
  assert.throws(()=>run('learning_desk',{limit:0}))
  assert.throws(()=>run('learning_desk',{limit:25}))
  assert.equal(snapshot(),before)
  db.exec('PRAGMA query_only=OFF')
})

test('late background notes cannot silently cross a phase or a new owner',t=>{
  const {run,db,make,take}=setup(t)
  const work=make('交接实测')
  const record={work,title:'原现场',source:'可见性/现场.md',body:'正文',audience:'background',kind:'evidence'}
  const a=run('brief',{work}).handoff
  const old={generation:a.generation,phase:a.phase}
  assert.ok(run('remember',{...record,...old}).id)
  continuity(db,'phase',{work,...old,label:'下一阶段'},ctx)
  assert.throws(()=>run('remember',{...record,...old}),/阶段/)
  assert.ok(run('remember',record).id)
  const b=run('brief',{work}).handoff
  take(work,another)
  assert.throws(()=>run('remember',{...record,generation:b.generation,phase:b.phase},another),/接手/)
  const c=run('brief',{work},another).handoff
  assert.ok(run('remember',{...record,generation:c.generation,phase:c.phase},another).id)
})
test('the final withdrawn or invalidated item does not leave a hollow recipient page',t=>{
  const {run,db,make}=setup(t)
  const add=key=>{
    db.prepare("INSERT INTO works(id,project,title,created,category) VALUES(?,?,?,?,'project')").run(key,key,key,new Date().toISOString())
    const work=run('new_work',{parent:key,title:'流转测试'}).id
    continuity(db,'take',{work,expectedGeneration:0},key==='p1'?ctx:another)
    return work
  }
  const from=add('p1'),target=add('p2')
  const id=run('remember',{work:from,kind:'evidence',title:'抽象题',body:'复核',source:'https://arxiv.org/abs/2401.01234'}).id
  const args={work:from,phase:1,generation:1,expected:run('brief',{work:from}).expected}
  const sent=run('exchange',{...args,action:'send',target,targetPhase:1,evidence:id,request:'xfer1'})
  assert.equal(run('learning_desk',{},another).total,1)
  run('exchange',{...args,action:'withdraw',id:sent.id,request:'xfer-cancel'})
  assert.equal(run('learning_desk',{},another).total,0)
  assert.equal(run('learning_desk').items[0].sent.items[0].state,'withdrawn')
})
test('old plugin connection notices a live version change before mutating a shared library',t=>{
  const {run,home,make,seal,db}=setup(t)
  const pointer=path.resolve(home,'../release.json')
  const choose=current=>fs.writeFileSync(pointer,JSON.stringify({product:'GlowOS',current}))
  const work=make('已有连接检查')
  seal(work,Date.now()-8*hour)
  choose(version)
  const initial=run('learning_round',{work})
  assert.equal(initial.reconnect,false)
  choose('0.0.1')
  assert.equal(run('learning_round',{work}).active,'0.0.1')
  assert.equal(run('learning_round',{work}).reconnect,true)
  assert.equal(run('brief',{work}).roundDue,undefined)
  assert.throws(()=>run('learning_desk'),/当版/)
  assert.throws(()=>run('round_run',{action:'start',work,request:'new',phase:initial.phase,
    generation:initial.generation,expected:initial.expected,round:initial.round}),/当版/)
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_round_runs'").get(),undefined)
  fs.unlinkSync(pointer)
  assert.equal(run('learning_round',{work}).active,'unknown')
  choose(version)
  assert.equal(run('learning_desk').due,1)
})
