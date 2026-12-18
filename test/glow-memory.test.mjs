import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {openService,initHome} from '../src/glow/service.mjs'
import {digest} from '../src/glow/store.mjs'
import {archive} from '../src/glow/archive.mjs'
import {serveDesktop} from '../src/glow/desktop.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {DatabaseSync} from 'node:sqlite'

function lab(t) {
  const tmp=fs.realpathSync(os.tmpdir())
  const home=fs.mkdtempSync(path.join(tmp,'glow-records-'))
  const root=path.join(home,'work')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root,'工作入口.md'),'# 工作入口\n\n一个日常总控。由这位负责汇总并交付。\n')
  initHome(home,root)
  const svc=openService(home)
  const after=[]
  t.after(()=>{
    for(const fn of after)fn()
    svc.close()
    assert.equal(path.dirname(fs.realpathSync(home)),tmp)
    fs.rmSync(home,{recursive:true,force:true})
  })
  return {home,root,svc,call:svc.call,after}
}
test('a brief can follow a primary record back to the original line without copying the file',t=>{
  const {call,root}=lab(t)
  const r=call('recall',{query:'究竟几名主控？'})
  const src=r.sources[0]
  assert.equal(src.document,'工作入口.md')
  assert.equal(src.line,3)
  assert.match(src.excerpt,/一个日常总控/)
  assert.equal(call('timeline').items.length,0)
  assert(!call('recall',{query:'几个主控？',at:'2023-01-01T00:00:00Z'}).sources)
  assert.equal(call('open_document',src).text.split('\n')[src.line-1],src.excerpt)
  fs.appendFileSync(path.join(root,src.document),'新情况')
  assert.throws(()=>call('open_document',src),/变更/)
  assert.throws(()=>call('open_document',{work:'inbox',document:'../glow.json'}))
})
test('preferences propagate to another live connection; the changed decision is retrievable by old terms',t=>{
  const {svc,call,home,after}=lab(t)
  const other=openService(home,{scan:false});after.push(()=>other.close())
  const work=call('new_work',{title:'排练室预约'}).id
  const idea=call('remember',{kind:'idea',work,title:'建议使用晴空剧场'},'mcp')
  const reject=call('remember',{work,kind:'reject',title:'改去北城',reason:'通勤时间更合适',replaces:idea.id,author:'值日生'},'ui')
  call('set_preference',{name:'assistant',expected:0,value:'松枝'},'ui')
  const newBrief=other.call('recall',{work,query:'为什么不用晴空剧场？'})
  assert.equal(newBrief.preferences.assistant,'松枝')
  assert.equal(newBrief.items[0].id,reject.id)
  assert.equal(newBrief.items[0].author,'值日生')
  assert.throws(()=>other.call('set_preference',{name:'assistant',expected:0,value:'阿北'},'mcp'),/已更改/)
  assert.throws(()=>other.call('remember',{kind:'reject',work,title:'篡改',origin:'ui',replaces:reject.id},'mcp'),/不能覆盖/)
  assert.equal(svc.call('health').records,2)
})
test('the model receives numbered evidence and quantities without embedded decisions; no transcripts written; wake-up queries are scoped',t=>{
  const {call}=lab(t)
  const work=call('new_work',{title:'重整目录'}).id
  call('remember',{work,kind:'goal',title:'安全精简旧目录'})
  const r=call('compose',{work,query:'我希望每天能继续工作。比方说要快一百倍。先只看，暂不清理。'})
  assert.equal(r.mode,'interpret')
  assert.deepEqual(r.clauses.map(s=>s.text),['我希望每天能继续工作','比方说要快一百倍','先只看','暂不清理'])
  assert.deepEqual(r.clauses[1].quantities,['一百倍'])
  assert(!r.clauses.some(p=>p.kind||p.action),'program did not decide what is a commitment')
  assert.match(r.checks.join(''),/限制/)
  assert.equal(call('health').records,1)
  assert.equal(call('search',{query:'接着做'}).items[0].work,work)
  assert.throws(()=>call('remember',{work,kind:'quote',title:'oversized',body:'a'.repeat(620)}),/短句/)
  assert.throws(()=>call('remember',{work,kind:'note',title:'不应写入',body:'api_key=synthetic_sample_only'}),/私密/)
  assert.throws(()=>call('remember',{work,kind:'note',title:'不应写入',occurred:'2024-02-31T02:00:00Z'}))
})
test('export is one coherent recoverable copy and does not include unselected files',async t=>{
  const {svc,call}=lab(t)
  const record=call('remember',{work:'inbox',kind:'note',title:'保留一段私人的想法',reason:'项目暂缓'},'ui')
  const {directory,count}=await archive(svc)
  assert.equal(count,1)
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json')))
  const txt=fs.readFileSync(path.join(directory,'工作记录.txt'),'utf8')
  assert(txt.includes(record.id)&&txt.includes('项目暂缓')&&!txt.includes('一个日常总控'))
  const bytes=fs.readFileSync(path.join(directory,'library.sqlite'))
  assert.equal(manifest.sha256['library.sqlite'],digest(bytes))
  call('remember',{work:'inbox',kind:'note',title:'补录'},'ui')
  const db=new DatabaseSync(path.join(directory,'library.sqlite'),{readOnly:true})
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM events').get().n,1)}finally{db.close()}
})
test('local screen rejects missing session or other origins and wakes on a second connection',async t=>{
  const {svc,home,after}=lab(t)
  const d=await serveDesktop(svc)
  const other=openService(home,{scan:false})
  after.push(()=>{d.close();other.close()})
  const headers={'content-type':'application/json','x-glow-local':d.url.split('#')[1],origin:d.base}
  const op=(name,body,custom={})=>fetch(d.base+'/api/'+name,{method:'POST',headers:{...headers,...custom},body:JSON.stringify(body)})
  assert.equal((await op('summary',{}, {origin:'http://another.invalid'})).status,403)
  assert.equal((await op('summary',{}, {'x-glow-local':''})).status,403)
  assert.equal((await fetch(d.base+'/library.sqlite')).status,404)
  assert.equal((await op('summary',{})).status,200)
  const prior=svc.call('revision')
  const waiting=op('watch',{revision:prior})
  other.call('remember',{work:'inbox',title:'传入一个新想法',kind:'idea'},'mcp')
  assert.notEqual((await (await waiting).json()).revision,prior)
  assert.equal((await (await op('summary',{})).json()).recent[0].origin,'mcp')
  assert.throws(()=>extension(svc).tools.find(t=>t.name==='remember').run(null,{work:'inbox',kind:'decision',title:'代签',origin:'ui'}),/未知参数/)
})
test('trace compares linked revisions without leaking a later verdict or conflating a citation',t=>{
  const {call}=lab(t)
  const work='inbox'
  const stamp=day=>'2024-02-0'+day+'T10:00:00+08:00'
  const a=call('remember',{work,title:'纸质阅读',kind:'idea',occurred:stamp(1)})
  const b=call('remember',{work,title:'改为电子刊',kind:'change',occurred:stamp(2),keep:'纸质目录',replaces:a.id})
  const c=call('remember',{work,title:'改为双版本',kind:'change',occurred:stamp(3),reason:'书店需要',replaces:b.id})
  call('remember',{work,title:'交付时复核',kind:'note',refs:[c.id]})
  const past=call('trace',{id:b.id,at:stamp(2)})
  assert.deepEqual(past.items.map(i=>i.id),[a.id,b.id])
  assert.equal(past.current,b.id)
  const current=call('trace',{id:b.id})
  assert.deepEqual(current.items.map(i=>i.id),[a.id,b.id,c.id])
  assert.equal(current.current,c.id)
  assert.equal(current.items[1].keep,'纸质目录')
})
test('a long spoken brief is distilled in memory without saving or echoing the full passage',t=>{
  const {call}=lab(t)
  const q='我希望改完之后还可以接上下文。'+'我们多看一遍原件。'.repeat(800)+'先不动旧目录。'
  const result=call('compose',{query:q})
  assert.equal(result.inputLength,q.length)
  assert.ok(result.clauses.length<=120&&result.nextOffset>0&&!JSON.stringify(result).includes(q))
  assert.ok(call('compose',{query:q,offset:result.count-1}).clauses.at(-1).text.includes('先不动'))
  assert.equal(call('health').records,0)
})
