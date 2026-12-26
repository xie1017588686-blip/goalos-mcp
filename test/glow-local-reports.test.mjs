import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {openService,initHome} from '../src/glow/service.mjs'
import {digest} from '../src/glow/store.mjs'
import {localReports} from '../src/glow/local-reports.mjs'
import {extension} from '../src/glow/mcp.mjs'

const day='2024-12-02'
const at=time=>day+'T'+time+'+08:00'
const lab=t=>{
  const base=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(base,'glow-daily-'))
  const root=path.join(dir,'reader'),home=path.join(dir,'library')
  const folder=path.join(root,'Research','数据','每日研究',day)
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(root,'Research','README.md'),'隔离项目')
  initHome(home,root)
  const s=openService(home)
  const recv=(action='sync',time='19:00:00',expected=false)=>localReports(s.db,s.root,{action,expected},{origin:'ui'},Date.parse(at(time)))
  t.after(()=>{
    s.close()
    assert.equal(fs.realpathSync(dir),dir)
    assert.equal(path.dirname(dir),base)
    assert(path.basename(dir).startsWith('glow-daily-'))
    fs.rmSync(dir,{force:true,recursive:true})
  })
  return {s,recv,folder}
}
function edition(folder,{n=1,slot='pre',reason='保留早稿，补两段',basis,alter=()=>{},badPage=false}={}){
  const stamp=at(slot==='post'?'18:08:30':n===1?'07:24:05':'09:33:17')
  const doc={day,window:slot,as_of:at(slot==='post'?'18:00:00':'07:20:00'),generated_bjt:stamp,
    overview:{judgment:'合成的研究总览，保留正文。',source_ids:['a']},groups:[],by_code:{},relations:{},gaps:[],
    sources:{a:{published_bjt:at('07:12:00'),obtained_at:at('07:19:59')}},
    ...(n>1&&{review_only:true,training_eligible:false,revision:{
      original_sha256:basis,original_generated_bjt:at('07:24:05'),reason}}),
    ...(slot==='post'&&{original_pre:{sha256:basis,day,window:'pre'}})}
  const content=['<article id="r0"><h2>总览</h2><p>合成的研究总览，保留正文。</p></article>']
  let count=0
  for(let i=1;i<=13;i++){
    const group={name:'档案组'+i,judgment:'本组资料系隔离样本。',codes:[]}
    doc.groups.push(group)
    content.push(`<article id="r${i}"><h2>${group.name}</h2><p>${group.judgment}</p><details>`)
    for(let j=0;j<(i===13?6:7);j++){
      const code=String(810001+count++)
      group.codes.push(code)
      const name='合成行业'+count
      doc.by_code[code]={name,judgment:'证据待核。',support:'核实第一项。',counter:'核实反例。',relation_ids:[],source_ids:['a']}
      content.push(`<section><h3>${name}　<small>${code}</small></h3><p>保留当前材料。</p></section>`)
    }
    content.push('</details></article>')
  }
  alter(doc)
  const json=JSON.stringify(doc,null,2)
  const sha=digest(json)
  const dest=path.join(folder,slot,n>1?'v'+n:'')
  fs.mkdirSync(dest,{recursive:true})
  fs.writeFileSync(path.join(dest,'研究.json'),json)
  const html='<!doctype html><html><head><meta name="research-source-sha256" content="'+(badPage?'0'.repeat(64):sha)+'"><title>合成日稿</title></head><body><main>'+content.join('\n')+'</main></body></html>'
  fs.writeFileSync(path.join(dest,'阅读版.html'),html)
  return sha
}
test('local deliveries are opt-in, do not run commands, and preserve the initial and later viewing copies',t=>{
  const {recv,s,folder}=lab(t)
  const basis=edition(folder)
  assert.equal(recv('status').project,'Research')
  edition(folder,{n:2,basis})
  edition(folder,{slot:'post',basis})
  assert.equal(recv().enabled,false)
  assert.equal(s.call('portfolio').total,0)
  assert.throws(()=>s.call('local_reports',{action:'enable',expected:false},'mcp'),/本机/)
  assert.equal(recv('enable','07:26:00').attached,1)
  assert.equal(recv('sync','09:34:00').attached,1)
  const piece=s.call('portfolio',{piece:'daily-20241202-pre'})
  assert.equal(piece.current,'v1')
  assert.equal(piece.versions.length,2)
  assert.equal(piece.versions[1].state,'review')
  assert.equal(s.call('portfolio',{piece:piece.id,asset:'research-2'}).metadata.reviewOnly,true)
  assert.equal(recv('disable','09:35:00',true).enabled,false)
  extension(s).connected()
  assert.equal(s.call('portfolio').total,1)
  recv('enable','09:35:00')
  extension(s).connected()
  const items=s.call('portfolio').items
  assert.equal(items.length,2)
  assert.equal(recv().attached,0)
  assert.equal(s.db.prepare('SELECT count(*) n FROM events').get().n,0)
})
test('mismatched, late, partial, or reconstructed reports never get upgraded into a new local delivery',t=>{
  const {recv,s,folder}=lab(t)
  recv('enable')
  for(const alter of [
    x=>{x.sources.a.obtained_at=at('07:20:01')},x=>{x.is_reconstruction=true},
    x=>{x.replay=true},x=>{x.generated_bjt=at('09:32:00')},x=>{x.window='post'},
    x=>{x.sources.a.obtained_at=null},x=>{x.groups.pop()},x=>{x.overview.judgment='password: OMITTED_TEST_VALUE'},
  ]){
    edition(folder,{alter})
    assert.equal(recv().attached,0)
  }
  edition(folder,{badPage:true})
  assert.equal(recv().attached,0)
  assert.equal(s.call('portfolio').total,0)
  const sha=edition(folder)
  assert.equal(recv().attached,1)
  edition(folder,{n:2,basis:'f'.repeat(64)})
  edition(folder,{slot:'post',basis:'e'.repeat(64)})
  assert.equal(recv().attached,0)
  edition(folder,{n:2,basis:sha})
  assert.equal(recv().attached,1)
  assert.equal(s.call('portfolio').total,1)
})
test('a source file cannot be replaced in place to rewrite a registered issue',t=>{
  const {recv,s,folder}=lab(t)
  edition(folder)
  assert.equal(recv('enable').attached,1)
  const id=s.call('portfolio').items[0].id
  const first=s.call('portfolio',{piece:id}).revision
  edition(folder,{alter:x=>{x.overview.judgment='改写过的材料。'}})
  assert.equal(recv().attached,0)
  assert.equal(s.call('portfolio',{piece:id}).revision,first)
  assert.throws(()=>s.call('portfolio',{piece:id,asset:'research-1',section:'first'}),e=>e.status===409&&e.message.includes('登记版本不同'))
  edition(folder)
  const restored=s.call('portfolio',{piece:id,asset:'research-1',section:'first'})
  assert.match(restored.verification,/SHA-256/)
  assert.equal(s.call('portfolio',{piece:id}).revision,first)
})
