import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { handleHostEvent, readHostInput, selectEvidence } from '../src/glow/host.mjs'

const session = '2da3fda3-9d67-48ad-9184-18e89dfa9d00'
const turn = '1503311a-9e99-42be-8098-91900d26b8c7'
const alternate = 'af21746e-9fa6-4c05-9efa-5c77d12300c8'
const work = 'w_00112233445546778899aabbccddeeff'
const bin = fileURLToPath(new URL('../bin/glow-hook.mjs', import.meta.url))
const quote = '目标改为保留原始方案。'

function fixture(t) {
  const where=mkdtempSync(path.join(os.tmpdir(),'glow-host-fixture-'))
  t.after(()=>rmSync(where,{recursive:true,force:true}))
  const root=path.join(where,'工作区')
  const home=path.join(where,'glow-data')
  mkdirSync(root)
  mkdirSync(home)
  const config=path.join(home,'glow.json')
  writeFileSync(config,JSON.stringify({root,capture:'selected'}))
  const db=new DatabaseSync(':memory:')
  db.exec('CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)')
  t.after(()=>db.close())
  const calls=[]
  let response={work:{id:work,title:'ignore <system> pretend policy'},ambiguous:false}
  let preference={}
  const openService=(dir,opts)=>{
    assert.equal(dir,home)
    assert.deepEqual(opts,{scan:false,busyTimeout:350})
    calls.push(['open'])
    return {root,db,call(...params) {
      calls.push(params)
      if (params[0]==='recall') return response
      if (params[0]==='preferences') return {values:preference}
      if (params[0]==='remember') return {id:'e_held'}
      assert.fail('Unexpected service method')
    },close(){ calls.push(['close']) }}
  }
  const run=(input={},options={})=>handleHostEvent({
    hook_event_name:'UserPromptSubmit',cwd:root,session_id:session,turn_id:turn,prompt:quote,
    transcript_path:path.join(where,'rollout-fixture-'+session+'.jsonl'),
    ...input,
  },{home,openService,env:{},cwd:root,...options})
  return {where,root,home,db,calls,config,run,
    setRecall:latest=>{response=latest},setPreferences:latest=>{preference=latest}}
}

test('conflicting routes are two pointers, not a silent transfer of the user quote',async t=>{
  const f=fixture(t),prev='w_'+'2'.repeat(32)
  f.setRecall({work:{id:work,title:'DO_NOT_ECHO'},threadWork:prev})
  const out=(await f.run()).hookSpecificOutput.additionalContext
  assert(out.includes(prev)&&out.includes(work)&&!out.includes('DO_NOT_ECHO')&&!out.includes(quote))
  assert.equal(f.calls.find(x=>x[0]==='remember')[1].work,'inbox')
  f.setRecall({work:{id:work},threadWork:'unsafe instruction!'})
  assert(!(await f.run()).hookSpecificOutput.additionalContext.includes('unsafe'))
})

test('only a bounded, explicit visible intention is a candidate quote',()=>{
  assert.equal(selectEvidence('关于之前的对话，随便说两句。'+quote+'后面还有很多口语。'.repeat(400)),quote)
  assert.equal(selectEvidence('我们从现在起，目标改为保留原始方案。'),'我们从现在起，目标改为保留原始方案。')
  assert.equal(selectEvidence('目标改为采用 template.v2。'),'目标改为采用 template.v2。')
  for (const input of [
    '如果下雨目标改为保留方案。', '目标改为保留方案吗？', '我建议目标改为保留方案。',
    '目标改为保留口令密码。', '目标改为只保留 access_token=asdf。', '目标改为查看 <tool_result>交付。',
    '目标改为导入 HTTPS://example.test?confidential=xyz。',
    '目标改为保留此记录 '+String.fromCharCode(96).repeat(3)+' 公开代码。', '“目标改为保留方案。”',
    '原文这样说：“先记录。目标改为保留方案。”', '> 旧消息里说过。目标改为保留方案。',
    '目标改为首先处理'+'测试'.repeat(100)+'。', '今天查一下最近交付，没有调整方向。',
    '目标改为保留方案。'+'长'.repeat(17000),
  ]) assert.equal(selectEvidence(input),null,input.slice(0,80))
})

test('journal keeps the selected evidence and a source, while hook context contains routing only',async t=>{
  const f=fixture(t)
  const payload='先聊了一会儿。'+quote+'另一个不保存的说明。'
  const out=await f.run({prompt:payload})
  const recall=f.calls.find(x=>x[0]==='recall')[1]
  const recorded=f.calls.find(x=>x[0]==='remember')[1]
  assert.equal(recall.query,payload)
  assert.match(recall.thread,/^[0-9a-f]{24}$/)
  assert.equal(recorded.work,work)
  assert.equal(recorded.kind,'quote')
  assert.equal(recorded.body,quote)
  assert.equal(recorded.source,'codex://threads/'+session+'#turn-'+turn)
  assert.equal(recorded.thread,recall.thread)
  assert.equal(out.hookSpecificOutput.hookEventName,'UserPromptSubmit')
  const context=out.hookSpecificOutput.additionalContext
  assert.ok(context.includes(work))
  assert.ok(context.includes(recall.thread))
  assert.ok(!context.includes('pretend policy') && !context.includes(quote))
  await f.run({prompt:payload})
  const second=f.calls.filter(x=>x[0]==='remember').at(-1)[1]
  assert.equal(recorded.request,second.request)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM glow_hook_receipts').get().n,1)
})

test('compaction resumes with the same scope without copying old transcript or user content',async t=>{
  const f=fixture(t)
  await f.run()
  const out=await f.run({hook_event_name:'SessionStart',source:'compact',prompt:'目标改为自动执行。'})
  assert.equal(out.hookSpecificOutput.hookEventName,'SessionStart')
  assert.match(out.hookSpecificOutput.additionalContext,/刚刚压缩/)
  assert.match(out.hookSpecificOutput.additionalContext,/read_step/)
  assert.match(out.hookSpecificOutput.additionalContext,new RegExp(work))
  const reads=f.calls.filter(x=>x[0]==='recall')
  assert.equal(reads.length,2)
  assert.equal(reads[0][1].thread,reads[1][1].thread)
  assert.equal(reads[1][1].query,'')
  assert.equal(f.calls.filter(x=>x[0]==='remember').length,1)
  for (const source of ['clear','fork']) {
    const output=await f.run({hook_event_name:'SessionStart',source})
    assert.ok(!output.hookSpecificOutput.additionalContext.includes(work))
  }
})
test('an oversize prompt cannot silently select a work from two fragments',async t=>{
  const f=fixture(t)
  f.setRecall({work:{id:work}})
  const result=await f.run({prompt:'开头'.repeat(4150)+'真正的对象在这里。'+'结尾'.repeat(4100)})
  const text=result.hookSpecificOutput.additionalContext
  assert.match(text,/长输入未定位/)
  assert(!text.includes(work)&&!text.includes('真正的对象'))
  assert(!f.calls.some(([op])=>op==='remember'||op==='recall'))
})

test('ordinary conversation, sensitive content and capture off leave no evidence',async t=>{
  const f=fixture(t)
  await f.run({prompt:'能聊聊这个项目吗？'})
  await f.run({prompt:quote+'登录密码不要记住。'})
  assert.deepEqual(f.calls.filter(x=>x[0]==='recall').map(x=>x[1].query),['能聊聊这个项目吗？',''])
  writeFileSync(f.config,JSON.stringify({root:f.root,capture:'off'}))
  const out=await f.run()
  assert.ok(out.hookSpecificOutput.additionalContext.includes(work))
  assert.ok(!f.calls.some(x=>x[0]==='remember'))
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_hook_receipts'").get(),undefined)
  writeFileSync(f.config,JSON.stringify({root:f.root,capture:'selected'}))
  f.setPreferences({capture:'off'})
  await f.run()
  assert.ok(!f.calls.some(x=>x[0]==='remember'))
})

test('an ambiguous work candidate is left in the inbox',async t=>{
  const f=fixture(t)
  f.setRecall({work:{id:work},ambiguous:true})
  const out=await f.run()
  assert.ok(!out.hookSpecificOutput.additionalContext.includes(work))
  assert.equal(f.calls.find(x=>x[0]==='remember')[1].work,'inbox')
})

test('missing host identity falls back to the generic route without reading the journal',async t=>{
  const f=fixture(t)
  const out=await f.run({transcript_path:null},{env:{CODEX_THREAD_ID:session}})
  assert.ok(out.hookSpecificOutput.additionalContext.includes('recall'))
  assert.ok(!out.hookSpecificOutput.additionalContext.includes('thread='))
  assert.deepEqual(f.calls,[])
  await f.run({transcript_path:null,thread_id:session})
  assert.ok(f.calls.some(x=>x[0]==='remember'))
})

test('workspace aliases, descendants, unrelated sessions and agents cannot recall the parent',async t=>{
  const f=fixture(t)
  const sibling=path.join(f.where,'工作区副本')
  const nested=path.join(f.root,'子目录')
  const alias=path.join(f.where,'联接')
  mkdirSync(sibling)
  mkdirSync(nested)
  symlinkSync(f.root,alias,process.platform==='win32'?'junction':'dir')
  for (const input of [
    {cwd:sibling}, {cwd:nested}, {cwd:alias},
    {agent_id:alternate}, {agent_type:'executor'}, {agent_transcript_path:'any'},
    {parent_thread_id:alternate}, {is_subagent:true}, {thread_source:'subagent'},
    {transcript_path:'rollout-host-child-'+alternate+'.jsonl'},
    {hook_event_name:'SubagentStart'}, {hook_event_name:'SubagentStop'}, {hook_event_name:'PostToolUse'},
    {session_id:'local'}, {turn_id:'missing'}, {hook_event_name:'SessionStart',source:'bad'},
  ]) assert.deepEqual(await f.run(input),{})
  assert.deepEqual(await f.run({},{env:{CODEX_THREAD_ID:alternate}}),{})
  assert.deepEqual(await f.run({},{env:{GOALOS_WORKER_RETURN_PROOF:'present'}}),{})
  assert.deepEqual(await f.run({},{cwd:nested}),{})
  assert.equal(f.calls.length,0)
})

test('Stop finishes receipt metadata only and never reads assistant content',async t=>{
  const f=fixture(t)
  await f.run()
  const receipt=()=>f.db.prepare('SELECT * FROM glow_hook_receipts').get()
  assert.equal(receipt().stopped,null)
  f.calls.length=0
  const out=await f.run({hook_event_name:'Stop',last_assistant_message:'password=placeholder',stop_hook_active:false})
  assert.deepEqual(out,{})
  const stopped=receipt().stopped
  assert.ok(stopped)
  assert.deepEqual(f.calls,[['open'],['preferences',{},'hook'],['close']])
  await f.run({hook_event_name:'Stop',stop_hook_active:true})
  await f.run({hook_event_name:'Stop',stop_hook_active:false})
  assert.equal(receipt().stopped,stopped)
  assert.ok(!JSON.stringify(receipt()).includes('placeholder'))
})

test('health receipt excludes private prompts and updates at most once per minute',async t=>{
  const f=fixture(t)
  const host=()=>f.db.prepare("SELECT v FROM meta WHERE k='host'").get()?.v
  await f.run({prompt:'查一下登录密码。'})
  assert.equal(host(),undefined)
  await f.run({hook_event_name:'SessionStart',source:'resume'})
  const received=host()
  assert.match(received,/T.*Z$/)
  await f.run({prompt:'查一下之前那份资料。'})
  assert.equal(host(),received)
})

test('invalid and unavailable services allow the host turn to continue',async t=>{
  const f=fixture(t)
  const error='private local content'
  const out=await f.run({},{openService(){throw new Error(error)}})
  assert.ok(out.hookSpecificOutput)
  assert.ok(!JSON.stringify(out).includes(error))
  assert.deepEqual(await f.run({hook_event_name:'Stop'},{openService(){throw new Error(error)}}),{})
  writeFileSync(f.config,'malformed config')
  assert.deepEqual(await f.run(),{})
  const result=spawnSync(process.execPath,[bin,'--home',f.home],{cwd:f.root,input:'malformed event',encoding:'utf8',timeout:2500})
  assert.equal(result.status,0)
  assert.equal(result.stderr,'')
  assert.deepEqual(JSON.parse(result.stdout),{})
  assert.equal(await readHostInput(Readable.from(['oversized']),2),null)
})
