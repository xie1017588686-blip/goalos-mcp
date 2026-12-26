import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {openService,initHome} from '../src/glow/service.mjs'
import {serveDesktop} from '../src/glow/desktop.mjs'
import {connect} from '../src/glow/portfolio.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {archive} from '../src/glow/archive.mjs'
import {digest} from '../src/glow/store.mjs'
import {openExhibit,readAsset} from '../src/glow/artifacts.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'

function lab(t){
  let base=fs.realpathSync.native(process.env.GLOWOS_MEDIA_TEST_TMP||os.tmpdir())
  const drive=path.parse(base).root,parts=base.slice(drive.length).split(path.sep)
  const cut=parts.findIndex(x=>/^(?:应用数据|运行数据|本地缓存|待删除|node_modules|memories_v2|__pycache__|supabase)$/i.test(x))
  if(cut>0)base=path.join(drive,...parts.slice(0,cut))
  const p=fs.mkdtempSync(path.join(base,'glow-works-'))
  const root=path.join(p,'shelf'),home=path.join(p,'state'),project='工作室'
  fs.mkdirSync(path.join(root,project),{recursive:true})
  const put=(n,v)=>fs.writeFileSync(path.join(root,project,n),v)
  const original='# 海上信号\n## 第一章 潮汐\n沙滩还有三封信。\n\n他最终选了第二封。\n## 第二章 清晨\n风筝又飞起来。'
  put('书.md',original)
  put('封面.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  initHome(home,root)
  const s=openService(home),work=s.call('new_work',{title:'春天的书',project}).id
  const actor=n=>sessionFromMeta({threadId:'03c64000-1234-4111-8222-'+String(n).padStart(12,'0')})
  const run=(name,args={},n=1)=>s.call(name,{work,...args},'mcp',actor(n))
  const take=n=>{
    const b=run('brief',{},n)
    return run('listen',{query:'这件事你继续。',mode:'take',assignment:'这件事你继续',expected:b.expected,generation:b.handoff.generation},n)
  }
  const create=(args={})=>run('publish',{piece:'seas',title:'《海上信号》第一卷',versionTitle:'作者稿',type:'book',version:'v1',state:'current',
    assets:[{id:'body',title:'潮汐',path:'工作室/书.md'},{id:'front',title:'封面',path:'工作室/封面.png',role:'cover'}],...args})
  t.after(()=>{s.close();assert.equal(fs.realpathSync(p),p);assert.equal(path.dirname(p),base);assert(path.basename(p).startsWith('glow-works-'));fs.rmSync(p,{force:true,recursive:true})})
  return {s,root,home,work,run,put,take,create,original}
}
test('selected editions stay readable after edits, manual latest and unapproved updates remain distinct',t=>{
  const {s,home,run,put,create,work}=lab(t)
  const v1=create()
  assert.equal(s.call('recall',{query:'读一下海上信号写到哪里了'}).work.id,work)
  const page=run('portfolio',{piece:'seas',asset:'body',line:5})
  assert.equal(page.toc.length,2)
  assert.match(page.section.blocks[0].text,/第二封/)
  put('书.md','## 第一章 潮汐\n换成第三封。')
  assert.equal(run('portfolio',{piece:'seas',asset:'body',inspect:true}).status,'changed')
  const prior={piece:'seas',asset:'body',query:'第二封'}
  assert.equal(run('portfolio',prior).hits.length,1)
  const newer={version:'v2',expectedRevision:v1.revision,state:'review',versionTitle:'未定稿',assets:[{id:'body2',title:'改写',path:'工作室/书.md'}]}
  assert.throws(()=>create({...newer,select:true}),/不能覆盖/)
  assert.equal(create(newer).current,'v1')
  assert.throws(()=>create({...newer,version:'v3'}),/已经更新/)
  const peer=openService(home,{scan:false})
  try{
    assert.equal(peer.call('portfolio',prior).hits.length,1)
    assert.equal(peer.call('portfolio',{...prior,asset:'body2',query:'第三封'}).hits.length,1)
    const list=peer.call('portfolio',{work})
    assert.equal(list.items[0].pending[0],newer.versionTitle)
  }finally{peer.close()}
})
test('each restored appendix is verified before cache reuse without updating registration',t=>{
  const {s,root,run,put,create,original}=lab(t)
  put('副本.md',original)
  const ref={piece:'seas',asset:'body',line:5},other={...ref,piece:'other'}
  for(const [piece,file] of [['seas','书.md'],['other','副本.md']])
    create({piece,assets:[{id:'body',path:'工作室/'+file,title:'潮汐',freeze:false}]})
  const read=arg=>run('portfolio',arg)
  const scan=()=>read({inText:true,query:'第二封'})
  const rows=()=>s.db.prepare('SELECT * FROM glow_assets ORDER BY piece').all()
  const before=rows(),normal=read(ref)
  assert.equal(normal.verification,undefined)
  const changed=original.replace('第二','第三')
  put('书.md',changed)
  assert.throws(()=>read(ref),{status:409})
  put('书.md',original)
  const restored=read(ref)
  assert.deepEqual(restored.section,normal.section)
  assert.match(restored.verification,/SHA-256/)
  assert.equal(read({...ref,inspect:true}).status,'moved')
  assert.equal(read(other).verification,undefined)
  assert.equal(scan().items.find(i=>i.piece===ref.piece).verification,restored.verification)
  put('替换.md',original)
  fs.renameSync(path.join(root,'工作室','替换.md'),path.join(root,'工作室','副本.md'))
  assert.deepEqual(read(other).section,normal.section)
  assert.equal(read(other).verification,restored.verification)
  put('书.md',changed)
  assert.throws(()=>read(ref),{status:409})
  assert.equal(read({...ref,inspect:true}).status,'changed')
  const result=scan()
  assert.deepEqual(result.items.map(i=>i.piece),['other'])
  assert.deepEqual(result.unchecked.map(i=>i.piece),['seas'])
  assert.deepEqual(rows(),before)
})
test('restoration rejects missing evidence, invalid format, linked or missing files and moved previews',t=>{
  const {s,root,run,put,create,original}=lab(t)
  const ref={piece:'seas',asset:'body',section:'first'}
  const file=name=>path.join(root,'工作室',name)
  create({assets:[{id:'body',path:'工作室/书.md',role:'extra'},{id:'img',path:'工作室/封面.png',freeze:false}]})
  const read=()=>run('portfolio',ref)
  put('书.md',Buffer.alloc(Buffer.byteLength(original),0xff))
  assert.throws(read,{status:415})
  put('书.md',original)
  assert.match(read().verification,/SHA-256/)
  // Simulate incomplete records through a read-only projection.
  for(const fields of [{hash:''},{hash:'f'.repeat(64)},{etag:''},{mime:'image/png'},{size:1},{kind:'html'}]){
    const db={prepare(sql){
      const q=s.db.prepare(sql)
      return sql.includes('FROM glow_assets')?{get:(...args)=>({...q.get(...args),...fields})}:q
    }}
    assert.throws(()=>readAsset(db,root,ref),{status:409})
  }
  fs.linkSync(file('书.md'),file('链接.md'))
  assert.throws(read,{status:403})
  fs.renameSync(file('书.md'),file('移走.md'))
  assert.throws(read,{status:404})
  const img={piece:'seas',asset:'img'}
  put('新图.png',fs.readFileSync(file('封面.png')))
  fs.renameSync(file('新图.png'),file('封面.png'))
  assert.throws(()=>openExhibit(s.db,root,img),{status:409})
  assert.throws(()=>openExhibit(s.db,root,ref),{status:403})
})
test('restoration uses the existing text limits, independent of the smaller frozen copy budget',t=>{
  const {run,create,put,root}=lab(t)
  const header='<main><p>大文件测试</p></main><!--'
  const body=header+'x'.repeat(3182215-Buffer.byteLength(header)-3)+'-->'
  assert.equal(Buffer.byteLength(body),3182215)
  put('大稿.html',body)
  create({assets:[{id:'large',path:'工作室/大稿.html'}]})
  const read=()=>run('portfolio',{piece:'seas',asset:'large',section:'first'})
  assert.equal(read().section.blocks[0].text,'大文件测试')
  put('替换.html',body)
  fs.renameSync(path.join(root,'工作室','替换.html'),path.join(root,'工作室','大稿.html'))
  assert.match(read().verification,/SHA-256/)
  const large=()=>create({piece:'oversize',assets:[{id:'over',path:'工作室/超限.html'}]})
  put('超限.html',header+'x'.repeat(6*1024*1024)+'-->')
  assert.throws(large,/未能识别为可读正文/)
  put('超限.html',header+'汉'.repeat(3*1024*1024)+'-->')
  assert.throws(large,{status:413})
})
test('the warm reader does no extra buffer read normally and rejects changes after the final byte',t=>{
  const {root,run,create,original,put}=lab(t)
  const file=path.join(root,'工作室','书.md')
  create({assets:[{id:'body',path:'工作室/书.md',freeze:false}]})
  const read=()=>run('portfolio',{piece:'seas',asset:'body',section:'first'})
  const raw=fs.readSync
  let after,reads=0
  t.mock.method(fs,'readSync',function(...args){
    const n=raw(...args)
    if(args[1]?.length===Buffer.byteLength(original)&&n===args[1].length){reads++;after?.()}
    return n
  })
  read()
  assert.equal(reads,0)
  for(const act of [()=>fs.appendFileSync(file,'尾注'),()=>{fs.renameSync(file,file+'.old');put('书.md',original)}]){
    put('书.md',original)
    after=act
    assert.throws(read,{status:409})
  }
  assert.equal(reads,2)
})
test('personal feedback is version-anchored, survives handoff, cannot be acknowledged by the assistant on behalf of a person',t=>{
  const {s,home,create,run,take}=lab(t)
  create();take(1)
  const view=run('portfolio',{piece:'seas'}),a=view.versions[0].assets[0]
  const attrs={piece:view.id,version:view.current,asset:a.id,stamp:a.stamp,anchor:{section:'s1',offset:0}}
  assert.throws(()=>s.call('feedback',{...attrs,stamp:'wrong',body:'落错一版'},'ui'),/版本/)
  const comment=s.call('feedback',{...attrs,body:'这里应该是四封。'},'ui')
  const other=openService(home,{scan:false})
  try{
    const b=other.call('brief',{work:view.work}).portfolio.feedback[0]
    assert.equal(b.note,comment.id)
    assert.equal(b.anchor.line,3)
    assert.equal(b.anchor.text,'沙滩还有三封信。')
    assert.throws(()=>run('position',attrs),/仅由本机/)
    other.call('position',attrs,'ui')
    assert.equal(run('portfolio',{piece:'seas'}).places[0].anchor.line,3)
    const old={...attrs,phase:1,generation:1,body:'先保留这句，待核对。',comment:comment.id,expectedReply:comment.id,status:'answered'}
    assert.throws(()=>run('feedback',{...old,status:'resolved'}),/只有本人/)
    take(2)
    assert.throws(()=>run('feedback',old),/接手者/)
    const answer=run('feedback',{...old,generation:2},2)
    assert.equal(run('brief',{},2).portfolio.feedback[0].status,'answered')
    assert.throws(()=>other.call('feedback',{...old,status:'resolved'},'ui'),/新回应/)
    other.call('feedback',{...old,expectedReply:answer.id,status:'resolved',body:'看到了。'},'ui')
    assert.equal(run('brief',{},2).portfolio.feedback.length,0)
    assert.equal(run('portfolio',{piece:'seas'}).comments[0].replies.length,2)
  }finally{other.close()}
})
test('a reader moves in both directions between a line and a specific frame',t=>{
  const {s,root,run,create}=lab(t)
  create()
  create({piece:'still',title:'海滩',type:'art',assets:[{id:'shore',title:'沙滩',path:'工作室/封面.png'}]})
  const link={
    first:{piece:'seas',asset:'body',title:'潮汐',where:{line:3}},second:{piece:'still',asset:'shore',title:'沙滩上的来信',where:{x:.2,y:.6}},reason:'看第一句。'}
  connect(s.db,root,[link])
  assert.equal(run('portfolio',{piece:'still'}).links[0].to.line,3)
  assert.equal(run('portfolio',{piece:'seas'}).links[0].to.x,.2)
  assert.throws(()=>connect(s.db,root,[{...link,second:{...link.second,where:{x:5,y:3}}}]),/超出/)
  assert.equal(run('portfolio',{piece:'seas'}).links.length,1)
})
test('registered media are bound to the local session and exact version, native input is never reachable as HTML',async t=>{
  const {s,root,create,put,run}=lab(t)
  create()
  assert.throws(()=>create({piece:'blocked',assets:[{path:'其他/书.md',title:'a'}]}),/项目内/)
  assert.throws(()=>create({piece:'blocked',assets:[{path:'工作室/../书.md',title:'a'}]}),/项目内/)
  assert.throws(()=>create({piece:'blocked',state:'accepted',source:'据说'}),/验收/)
  assert.throws(()=>openExhibit(s.db,root,{piece:'seas',asset:'body'}),/展示/)
  assert.equal(run('portfolio').total,1)
  const app=await serveDesktop(s)
  try{
    const headers={'Origin':app.base,'Content-Type':'application/json','X-Glow-Local':new URL(app.url).hash.slice(1)}
    const get=(items,h=headers)=>fetch(app.base+'/api/tickets',{method:'POST',headers:h,body:JSON.stringify({items})})
    const image={piece:'seas',asset:'front'}
    assert.equal((await get([image],{...headers,'X-Glow-Local':'fake'})).status,403)
    assert.equal((await get([{...image,asset:'body'}])).status,403)
    const url=app.base+(await (await get([image])).json()).items[0].url
    assert(!url.includes('png'))
    const res=await fetch(url)
    assert.equal(res.headers.get('Content-Type'),'image/png')
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'),'same-origin')
    assert.equal((await fetch(url,{method:'HEAD'})).status,200)
    assert.equal((await fetch(url,{headers:{Origin:'https://invalid.test'}})).status,403)
    assert.equal((await fetch(app.base+'/media/'+'a'.repeat(48))).status,404)
    put('封面.png',Buffer.from('text'))
    assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()),Buffer.from(await res.arrayBuffer()))
  }finally{app.close()}
})
test('unified content search returns version and location, pending publications are prominent, previews are opt-in',async t=>{
  const {s,run,create,put}=lab(t)
  const first=create()
  const r=run('portfolio',{inText:true,query:'第二封'})
  assert.equal(r.items[0].matches[0].line,5)
  const tool=extension(s).tools.find(x=>x.name==='preview')
  const context=run('portfolio',{piece:'seas',asset:'front'})
  assert.deepEqual(context.preview,{piece:'seas',asset:'front'})
  assert.equal(context.kind,'image')
  assert(!context.data&&!context.path&&!context.bytes)
  const preview=tool.formatResult(tool.run(null,{piece:'seas',asset:'front'},{}))
  assert.equal(preview.content[1].mimeType,'image/png')
  assert.equal(JSON.parse(preview.content[0].text).stamp,digest(Buffer.from(preview.content[1].data,'base64')))
  assert.throws(()=>tool.run(null,{piece:'seas',asset:'body'},{}))
  put('终稿.md','## 第一章 潮汐\n海边有一架风筝。')
  const v2=create({version:'next',expectedRevision:first.revision,versionTitle:'送审',state:'review',
    assets:[{path:'工作室/终稿.md',title:'新稿',id:'new-text'}]})
  assert.equal(v2.current,'v1')
  const fresh=s.call('portfolio',{},'ui').items[0]
  assert.equal(fresh.newEdition,'next')
  const book=await archive(s)
  const doc=fs.readFileSync(path.join(book.directory,'工作记录.txt'),'utf8')
  assert(doc.includes('工作室/终稿.md')&&doc.includes('送审'))
  assert(!doc.includes('海边有一架风筝'))
})
test('a person can add a first piece to a blank library without creating an unrelated task for invalid input',t=>{
  const {s}=lab(t)
  const send=path=>s.call('publish',{title:'选辑',versionTitle:'初版',type:'book',assets:[{title:'正文',path}]},'ui')
  const before=s.call('library').total
  assert.throws(()=>send('工作室/不存在.md'))
  assert.equal(s.call('library').total,before)
  const result=send('工作室/书.md')
  assert.equal(s.call('portfolio',{piece:result.id}).project,'工作室')
  assert.throws(()=>s.call('publish',{title:'选辑',assets:[{path:'工作室/书.md'}]},'mcp'))
})
