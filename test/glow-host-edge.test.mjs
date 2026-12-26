import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { handleHostEvent, readHostInput } from '../src/glow/host.mjs'
import { initHome, openService } from '../src/glow/service.mjs'
import { digest, openStore } from '../src/glow/store.mjs'

const exec = promisify(execFile)
const host = new URL('../src/glow/host.mjs',import.meta.url).href
const bin = fileURLToPath(new URL('../bin/glow-hook.mjs',import.meta.url))
const session = '2da3fda3-9d67-48ad-9184-18e89dfa9d00'
const turn = '1503311a-9e99-42be-8098-91900d26b8c7'
const other = 'af21746e-9fa6-4c05-9efa-5c77d12300c8'
const work = 'w_'+'1'.repeat(32)
const id = 'e_'+'2'.repeat(32)
const unrelated = 'private synthetic tool payload'
const thread = digest(session).slice(0,24)

function fixture(t) {
  const directory=mkdtempSync(path.join(os.tmpdir(),'glow-host-edge-'))
  const root=path.join(directory,'root')
  const home=path.join(directory,'home')
  mkdirSync(root)
  mkdirSync(home)
  const configure=options=>writeFileSync(path.join(home,'glow.json'),JSON.stringify({root,capture:'off',...options}))
  configure()
  const file=path.join(home,'library.sqlite')
  const db=openStore(file,root)
  db.exec('CREATE TABLE fixture_pending (thread TEXT PRIMARY KEY, work TEXT NOT NULL, id TEXT NOT NULL)')
  t.after(()=>{ db.close(); rmSync(directory,{recursive:true,force:true}) })
  const state=path.join(home,'.host-interventions')
  const input={hook_event_name:'PreToolUse',cwd:root,session_id:session,turn_id:turn,
    transcript_path:path.join(directory,'rollout-fixture-'+session+'.jsonl'),
    tool_name:'apply_patch',tool_use_id:'call_test',tool_input:{command:unrelated}}
  const mark=(next=id)=>db.prepare('INSERT OR REPLACE INTO fixture_pending(thread,work,id) VALUES(?,?,?)').run(thread,work,next)
  let reads=0
  const run=(overrides={},options={})=>handleHostEvent({...input,...overrides},{home,env:{},cwd:root,
    openService(){assert.fail('PreToolUse must not open the writable service')},
    pendingIntervention(readOnly,actor){
      reads++
      assert.throws(()=>readOnly.exec('CREATE TABLE unexpected_write(id)'),/readonly/i)
      return readOnly.prepare('SELECT work,id FROM fixture_pending WHERE thread=?').get(actor)
    },...options})
  return {directory,root,home,file,db,state,input,configure,mark,run,reads:()=>reads}
}

function assertDeny(out) {
  assert.deepEqual(out,{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',
    permissionDecisionReason:'GlowOS 有一项待核的决定。用 recall 找到当前工作，brief 核对决定与原件，再按当前授权重试。'}})
}

test('ordinary calls and an unrelated verified session pass through without markers',async t=>{
  const f=fixture(t)
  assert.deepEqual(await f.run(),{})
  f.mark()
  assert.deepEqual(await f.run({session_id:other,transcript_path:'rollout-fixture-'+other+'.jsonl'}),{})
  assert.equal(f.reads(),2)
  assert.equal(existsSync(f.state),false)
  for (const tool_name of ['Agent','Edit','Bash','mcp__lookalike__spawn_agent']) assert.deepEqual(await f.run({tool_name}),{})
  assert.equal(f.reads(),2)
})

test('same decision pauses once across calls, tools and turns, and a new decision can pause again',async t=>{
  const f=fixture(t)
  f.mark()
  const journal=readFileSync(f.file)
  assertDeny(await f.run({parent_tool_use_id:'call_code_mode'}))
  assert.deepEqual(await f.run({tool_name:'spawn_agent',tool_use_id:'call_retry'}),{})
  assert.deepEqual(await f.run({turn_id:other}),{})
  f.mark('e_'+'3'.repeat(32))
  assertDeny(await f.run({tool_name:'spawn_agent'}))
  assert.deepEqual(await f.run(),{})
  assert.deepEqual(readFileSync(f.file),journal)
  const markers=readdirSync(f.state)
  assert.equal(markers.length,2)
  for(const marker of markers) {
    assert.match(marker,/^[a-f0-9]{64}$/)
    assert.equal(statSync(path.join(f.state,marker)).size,0)
  }
})

test('child, remote and review tool calls pass without touching the local journal',async t=>{
  const f=fixture(t)
  f.mark()
  for (const input of [
    {agent_id:other}, {agent_type:'worker'}, {parent_thread_id:session}, {is_subagent:true},
    {transcript_path:'rollout-fixture-'+other+'.jsonl'}, {thread_id:other}, {transcript_path:null},
    {review_only:true}, {tool_target_is_remote:true}, {permission_mode:'plan'},
    {tool_use_id:''}, {turn_id:'missing'}, {cwd:f.home},
  ]) assert.deepEqual(await f.run(input),{})
  assert.deepEqual(await f.run({},{env:{CODEX_THREAD_ID:session,CODEX_SESSION_ID:other}}),{})
  assert.deepEqual(await f.run({},{env:{CODEX_SUBAGENT_ID:other}}),{})
  assert.deepEqual(await f.run({},{cwd:f.home}),{})
  f.configure({intervention:'off'})
  assert.deepEqual(await f.run(),{})
  assert.equal(f.reads(),0)
  assert.equal(existsSync(f.state),false)
})

test('invalid databases, borrowed workspace and invalid decisions fail open',async t=>{
  const f=fixture(t)
  f.mark('e_'+'arbitrary text')
  assert.deepEqual(await f.run(),{})
  f.mark()
  assert.deepEqual(await f.run({},{pendingIntervention(){throw new Error(unrelated)}}),{})
  f.db.prepare("UPDATE meta SET v='wrong-workspace' WHERE k='workspace'").run()
  assert.deepEqual(await f.run(),{})
  const empty=path.join(f.directory,'empty')
  mkdirSync(empty)
  writeFileSync(path.join(empty,'glow.json'),JSON.stringify({root:f.root}))
  assert.deepEqual(await f.run({},{home:empty}),{})
  assert.equal(existsSync(path.join(empty,'library.sqlite')),false)
  writeFileSync(path.join(empty,'library.sqlite'),'malformed')
  assert.deepEqual(await f.run({},{home:empty}),{})
  assert.equal(existsSync(f.state),false)
})

test('an exclusively locked database fails open without taking a write lock',async t=>{
  const f=fixture(t)
  const lockedHome=path.join(f.directory,'locked')
  mkdirSync(lockedHome)
  writeFileSync(path.join(lockedHome,'glow.json'),JSON.stringify({root:f.root}))
  const holder=new DatabaseSync(path.join(lockedHome,'library.sqlite'))
  try {
    holder.exec('CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)')
    holder.prepare("INSERT INTO meta VALUES('workspace',?)").run(digest(process.platform==='win32'?f.root.toLowerCase():f.root))
    holder.exec('BEGIN EXCLUSIVE')
    assert.deepEqual(await f.run({},{home:lockedHome}),{})
    assert.equal(f.reads(),0)
  } finally {
    holder.close()
  }
})

test('directory and journal aliases fail open and cannot put a receipt in another directory',async t=>{
  const f=fixture(t)
  f.mark()
  const dirLink=process.platform==='win32'?'junction':'dir'
  const alias=path.join(f.directory,'alias')
  symlinkSync(f.home,alias,dirLink)
  assert.deepEqual(await f.run({},{home:alias}),{})
  mkdirSync(path.join(f.directory,'linked-library'))
  linkSync(f.file,path.join(f.directory,'linked-library','library.sqlite'))
  assert.deepEqual(await f.run(),{})
  assert.equal(f.reads(),0)
  rmSync(path.join(f.directory,'linked-library','library.sqlite'))
  mkdirSync(path.join(f.directory,'other'))
  symlinkSync(path.join(f.directory,'other'),f.state,dirLink)
  assert.deepEqual(await f.run(),{})
  assert.deepEqual(readdirSync(path.join(f.directory,'other')),[])
})

test('the host handoff never reads the tool body or opens the transcript',async t=>{
  const f=fixture(t)
  f.mark()
  const input={...f.input}
  Object.defineProperty(input,'tool_input',{get(){assert.fail('Tool input was inspected')}})
  assert.equal(existsSync(input.transcript_path),false)
  assertDeny(await handleHostEvent(input,{home:f.home,env:{},cwd:f.root,
    pendingIntervention:(_db,actor)=>actor===thread?{work,id,title:unrelated}:null}))
  const envelope=await readHostInput(Readable.from([JSON.stringify(f.input)]))
  assert.equal(Object.hasOwn(envelope,'tool_input'),false)
  assert.equal(envelope.tool_use_id,f.input.tool_use_id)
})

test('separate simultaneous processes emit one pause and retries pass',async t=>{
  const f=fixture(t)
  f.mark()
  const source=`import { handleHostEvent } from ${JSON.stringify(host)};
    const out=await handleHostEvent(${JSON.stringify(f.input)},{home:process.argv[1],env:{},
      pendingIntervention:(db,thread)=>db.prepare('SELECT work,id FROM fixture_pending WHERE thread=?').get(thread)});
    process.stdout.write(JSON.stringify(out));`
  const run=async()=>JSON.parse((await exec(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',source,f.home],
    {cwd:f.root,timeout:4000,windowsHide:true})).stdout)
  const results=await Promise.all(Array.from({length:4},run))
  assert.equal(results.filter(out=>out.hookSpecificOutput?.permissionDecision==='deny').length,1)
  assert.deepEqual(await run(),{})
  const skip=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',bin,'--home',f.home],
    {cwd:f.root,input:JSON.stringify({...f.input,tool_name:'Bash'}),encoding:'utf8',timeout:4000,windowsHide:true})
  assert.equal(skip.status,0)
  assert.deepEqual(JSON.parse(skip.stdout),{})
  assert.equal(skip.stderr,'')
})

test('the command exits cleanly if its launcher leaves standard input open',async t=>{
  const f=fixture(t)
  const processResult=exec(process.execPath,['--disable-warning=ExperimentalWarning',bin,'--home',f.home],
    {cwd:f.root,timeout:4000,windowsHide:true})
  try {
    const result=await processResult
    assert.deepEqual(JSON.parse(result.stdout),{})
    assert.equal(result.stderr,'')
  } finally {
    processResult.child.stdin.destroy()
  }
})

test('the command entry pauses only after an owned judgment has a changed source',t=>{
  const f=fixture(t)
  initHome(f.home,f.root)
  const service=openService(f.home,{scan:false})
  try {
    const owned=service.call('new_work',{title:'测试版式'}).id
    const call=(name,args)=>service.call(name,{work:owned,...args},'mcp',{thread})
    const handoff=call('listen',{mode:'take',query:'这一单你接着做。排版按这期实物。',assignment:'这一单你接着做',
      expected:0,generation:0,points:[{topic:'验收原件',kind:'decision',quote:'排版按这期实物。'}]})
    assert.equal(handoff.effect.owner,'self')
    const source={kind:'evidence',title:'标题实测',body:'原尺寸可放下一行。',source:'fixture-edition.md'}
    const basis=call('remember',source)
    const proposal=call('weigh_step',{expected:basis.seq,generation:handoff.effect.generation,phase:handoff.effect.phase,
      request:'fixture-layout',action:'propose',stage:'create',aim:'减少返工',candidate:'使用原尺寸',assumption:'标题放得下一行',
      alternative:'按实测改短标题',probe:'打开预览',switchWhen:'标题换行就换',basedOn:[basis.id]})
    assert.equal(proposal.judgment.status,'propose')
    const run=(overrides={})=>{
      const result=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',bin,'--home',f.home],{
        cwd:f.root,input:JSON.stringify({...f.input,...overrides}),encoding:'utf8',timeout:4000,windowsHide:true,
        env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{},
      })
      assert.equal(result.status,0,result.error?.message)
      assert.equal(result.stderr,'')
      return JSON.parse(result.stdout)
    }
    assert.deepEqual(run(),{})
    call('remember',{...source,body:'更正：原尺寸会换行。',replaces:basis.id})
    assert.deepEqual(run({session_id:other,transcript_path:'rollout-fixture-'+other+'.jsonl'}),{})
    assert.deepEqual(run({agent_id:other}),{})
    f.configure({intervention:'off'})
    assert.deepEqual(run(),{})
    f.configure()
    assertDeny(run())
    assert.deepEqual(run({tool_use_id:'call_retry'}),{})
  } finally {
    service.close()
  }
})
