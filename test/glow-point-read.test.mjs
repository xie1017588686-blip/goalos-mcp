import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {writeFileSync,appendFileSync,renameSync} from 'node:fs'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {spawn,spawnSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'

const program=fileURLToPath(new URL('../bin/glow.mjs',import.meta.url))
const file=f=>join(f.root,'甲工作室','README.md')
const pointer=({work,document,sha256,offset,limit})=>({work,document,sha256,offset,limit})
const long='页首 🧭\r\n'+'仅供对照。\r\n'.repeat(3500)+'中段条件仅在本地核对。\r\n'+
  '分隔内容\r\n'.repeat(4000)+'尾段条件禁止对外。'
const key='尾段条件'

test('reader follows matching project and version to the middle and end, without claiming skipped pages',async t=>{
  const f=await lessonFixture(t),{work,call}=f
  writeFileSync(file(f),long)
  writeFileSync(join(f.root,'乙工作室','README.md'),'尾段条件允许外发。')
  const other=call('new_work',{title:'方法复验',parent:call('library',{category:'project'}).items.find(p=>p.project==='乙工作室').id})
  assert.ok(call('recall',{query:'方法复验'}).ambiguous)
  const scoped=call('recall',{query:'甲工作室的方法复验',stage:'verify'})
  assert.equal(scoped.work.id,work)
  assert.notEqual(scoped.work.id,other.id)
  for(const query of ['中段条件',key]){
    const r=call('recall',{work:scoped.work.id,stage:'verify',query})
    assert.ok(JSON.stringify(r).length<=3500)
    const s=r.sources[0]
    assert.equal(s.path,'甲工作室/README.md')
    assert.equal(s.line,long.slice(0,long.indexOf(query)).split('\n').length)
    const doc=call('open_document',pointer(s))
    assert.equal(doc.line,s.line)
    assert.equal(doc.text,long.slice(doc.offset,doc.end))
    assert.ok(doc.text.includes(query))
    assert.equal(doc.complete,false)
    assert.equal(doc.total,long.length)
    assert.equal(doc.nextOffset===null,query===key)
    assert.equal(call('search',{work,query}).sourceScan.unread.length,0)
    assert.doesNotMatch(JSON.stringify(r),/允许外发/)
  }
  const s=call('search',{work,query:key}).sources[0]
  const {document,sha256}=s
  const open=args=>call('open_document',{work:s.work,document,sha256,...args})
  let text='',offset=0
  do{
    const part=open({offset,limit:1553})
    assert.equal(part.offset,text.length)
    assert.ok(part.text.isWellFormed())
    text+=part.text
    offset=part.nextOffset
  }while(offset!==null)
  assert.equal(text,long)
  assert.deepEqual(open({find:'缺席的字面原文',offset:20}).searched,[20,long.length])
  assert.equal(open({find:'缺席的字面原文'}).found,false)
  assert.equal(open({find:key}).offset,long.indexOf(key))
  assert.equal(open({find:'🧭',limit:2}).text,'🧭')
  assert.throws(()=>open({offset:long.indexOf('🧭')+1}),/起点/)
  appendFileSync(file(f),'已更新')
  assert.throws(()=>open({offset:0}),/变更/)
  assert.equal(call('search',{work,query:key,at:'2000-02-01T00:00:00Z'}).sourceScan,undefined)
})

test('a long line, unreadable files and missing originals give distinct outcomes',async t=>{
  const f=await lessonFixture(t),{work,call}=f
  const search=()=>call('search',{work,query:key})
  writeFileSync(file(f),'图😊'.repeat(25000)+key+'禁止对外')
  const hit=search().sources[0]
  assert.match(call('open_document',pointer(hit)).text,/尾段条件禁止对外/)
  writeFileSync(file(f),'x'.repeat(530000)+key)
  assert.equal(search().sourceScan.unread[0].status,'oversize')
  writeFileSync(file(f),key+'\n'+'password: synthetic-example')
  assert.equal(search().sourceScan.unread[0].status,'unavailable')
  assert.deepEqual(search().sources,[])
  renameSync(file(f),file(f)+'.renamed')
  assert.equal(search().sourceScan.unread[0].status,'missing')
  assert.throws(()=>call('open_document',{work:hit.work,document:'../README.md',find:key}),/请选择/)
})

test('changed premises compact exact repeats only, keeping current evidence, exceptions and pending edits',async t=>{
  const f=await lessonFixture(t),{work,call}=f
  const title='夜间试灯'
  const prior=f.record('上次试灯数据',work,{title})
  const note=(extra={},body='记录'.repeat(300)+'暂时调高亮度')=>f.record(body,work,{title,basedOn:[prior.id],...extra})
  const copies=Array.from({length:5},()=>note())
  const exception=note({},'记录'.repeat(300)+'只有东街亮度不变')
  const separate=note({occurred:'2023-01-01T02:00:00Z'})
  const fixed=f.record('修订亮度表',work,{title,replaces:prior.id})
  const pending=call('remember',{work,kind:'reject',title,body:'线下情况'.repeat(150)+'禁止通电'})
  const fresh=f.record('实测新读数',work,{title,affects:[pending.id]})
  const page=call('recall',{work,query:title,stage:'verify',budget:10000})
  const pointer=page.items.filter(x=>x.copies)
  assert.equal(pointer.length,1)
  assert.equal(pointer[0].copies,5)
  assert.equal(pointer[0].changedBasis[0].after,fixed.id)
  assert.equal(pointer[0].next,'open_record')
  for(const row of [exception,separate,pending,fresh])assert.ok(page.items.some(x=>x.id===row.id&&!x.copies))
  for(const {id} of copies)assert.equal(call('open_record',{id}).needsReview,true)
  const b=f.brief()
  assert.equal(b.results[0].id,fresh.id)
  assert.equal(b.boundaries.items[0].id,pending.id)
  assert.equal(b.boundaries.items[0].quote,undefined)
  assert.equal(b.boundaries.items[0].next,'open_record')
  assert.ok(!JSON.stringify(b).includes('线下情况'))
  assert.match(call('open_record',{id:pending.id}).body,/禁止通电$/)
  const past=call('recall',{work,query:'当时夜间试灯',budget:10000})
  assert.ok(past.items.filter(x=>copies.some(c=>x.id===c.id)).length>1)
  const tiny=call('recall',{work,query:title,stage:'create',budget:900})
  assert.equal(tiny.scopeCheck,'brief')
  assert.ok(tiny.stepCheck&&tiny.partial&&JSON.stringify(tiny).length<=900)
})

test('pending amendments can be paged without resolving a single restriction',async t=>{
  const f=await lessonFixture(t),{work,call}=f
  const ids=Array.from({length:23},(_,i)=>call('remember',{work,kind:'hold',title:'暂停'+i,body:'终稿单独确认'+i}).id)
  for(let i=0;i<ids.length;i+=8)f.record('变更待核'+i,work,{affects:ids.slice(i,i+8)})
  const b=f.brief()
  const next=call('brief',{work,reviewOffset:b.nextReviewOffset})
  assert.equal(b.expected,next.expected)
  assert.deepEqual(new Set([...b.boundaries.items,...next.boundaries.items].map(x=>x.id)),new Set(ids))
  assert.equal(next.nextReviewOffset,undefined)
  assert.equal(next.boundaries.nextReviewOffset,undefined)
})

test('stdio client reads the exact page and acknowledges on one connection only',{timeout:20000},async t=>{
  const f=await lessonFixture(t)
  writeFileSync(file(f),long)
  const env={TEMP:process.env.TEMP,TMP:process.env.TMP,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}
  const server=spawn(process.execPath,['--no-warnings',program,'mcp','--home',f.home],{windowsHide:true,env})
  t.after(()=>{if(server.exitCode===null)server.kill()})
  const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]()
  let id=0
  async function rpc(method,params){
    server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
    const reply=JSON.parse((await lines.next()).value)
    assert.equal(reply.id,id)
    assert.ifError(reply.error)
    return reply.result
  }
  await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'reader',version:'1'},capabilities:{}})
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  async function call(name,args){
    const r=await rpc('tools/call',{name,arguments:args,_meta:f.user})
    assert.ok(!r.isError,r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
  const page=await call('recall',{query:'甲工作室 方法复验 尾段条件',stage:'create'})
  assert.equal(page.work.id,f.work)
  const work=page.work.id,stage='create'
  const {id:sourceWork}= (await call('library',{category:'project',query:page.work.project})).items[0]
  const source=(await call('search',{work,query:key})).sources[0]
  assert.equal(source.work,sourceWork)
  const text=await call('open_document',pointer(source))
  assert.equal(text.text,'尾段条件禁止对外。')
  const check=await call('read_step',{work,stage})
  const received={id:check.stepDelivery.id,stage,stepCheck:check.stepCheck}
  assert.equal((await call('brief',{work,received})).stepDelivery.state,'received')
  const done=once(server,'exit')
  server.stdin.end()
  assert.equal((await done)[0],0)
  function single(name,args){
    const e={...env,CODEX_THREAD_ID:f.user.threadId,CODEX_SESSION_ID:f.user.threadId}
    return spawnSync(process.execPath,['--no-warnings',program,'call','--home',f.home],
      {windowsHide:true,encoding:'utf8',env:e,input:JSON.stringify({name,args}),timeout:5000})
  }
  const input=single('read_step',{work,stage})
  assert.equal(input.status,0,input.stderr)
  const cue=JSON.parse(input.stdout)
  const refused=single('brief',{work,received:{id:cue.stepDelivery.id,stage,stepCheck:cue.stepCheck}})
  assert.equal(refused.status,1)
  assert.match(refused.stderr,/单次 call 进程之间不能确认/)
})

test('the first historical mention cannot stand alone when the middle and signature contradict it',async t=>{
  const f=await lessonFixture(t),{work,call}=f
  const query='现在固定池到底怎么用'
  const lines=['过去默认只有固定池。','背景文字\r\n'.repeat(5000),'本周修正，固定池之外也要核查。',
    '补充材料\n'.repeat(6000),'署名复核，否决只看固定池。']
  writeFileSync(file(f),lines.join('\n'))
  const page=call('recall',{work,query,stage:'verify'})
  const src=page.sources[0]
  assert.equal(src.passages,3)
  assert.equal(src.also.length,2)
  assert.doesNotMatch(JSON.stringify(page),/过去默认只有固定池/)
  assert.ok(JSON.stringify(page).length<=3500&&page.stepCheck)
  const read=anchor=>call('open_document',pointer({...src,...anchor})).text
  assert.match(read(src.also[0]),/固定池之外也要核查/)
  assert.match(read(src.also[1]),/否决只看固定池/)
  const open=args=>call('open_document',{work:src.work,document:src.document,sha256:src.sha256,locate:query,...args})
  const first=open({limit:1})
  assert.equal(first.items.length,1)
  assert.equal(first.complete,false)
  assert.equal(first.text,undefined)
  const rest=open({offset:first.nextOffset})
  assert.deepEqual(rest.items,src.also)
  assert.equal(rest.nextOffset,null)
  appendFileSync(file(f),'新版本')
  assert.throws(()=>open({offset:first.nextOffset}),/变更/)
})

test('one unbroken line retains distinct hits and warns when a following exception falls beyond the page',async t=>{
  const f=await lessonFixture(t),{work,call}=f
  const query='固定池'
  const text='过去默认固定池。'+'背景'.repeat(9000)+'固定池用于样例。'+'😊'.repeat(290)+'严禁据此排除其他候选。'+'余文'.repeat(9500)+'否决只查固定池。'
  writeFileSync(file(f),text)
  const src=call('search',{work,query}).sources[0]
  assert.equal(src.passages,3)
  assert.equal(src.also[0].line,1)
  const open=args=>call('open_document',pointer({...src,...args}))
  const mid=open(src.also[0])
  assert.ok(mid.missingBefore&&mid.missingAfter&&mid.warning&&mid.previousOffset>0)
  assert.ok(mid.text.isWellFormed())
  assert.ok(open({offset:mid.previousOffset}).end>=mid.offset)
  assert.match(open({offset:mid.nextOffset}).text,/严禁据此排除/)
  assert.match(open(src.also[1]).text,/否决只查固定池/)
})
