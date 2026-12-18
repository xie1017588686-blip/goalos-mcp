import {test} from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import {initHome,openService,version} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {connect} from '../scripts/desktop/connect.mjs'
import {handleHostEvent} from '../src/glow/host.mjs'

function setup(t){
  const tmp=fs.realpathSync(os.tmpdir()),home=fs.mkdtempSync(path.join(tmp,'glow-health-'))
  const root=path.join(home,'工作区')
  fs.mkdirSync(root)
  initHome(home,root)
  const svc=openService(home)
  t.after(()=>{
    svc.close()
    assert.equal(path.dirname(fs.realpathSync(home)),tmp)
    assert(path.basename(home).startsWith('glow-health-'))
    fs.rmSync(home,{force:true,recursive:true})
  })
  return {home,root,svc}
}

test('health separates the latest MCP and host versions, root guide and unconfirmed setup',async t=>{
  const {home,root,svc}=setup(t)
  const health=()=>svc.call('health')
  assert.equal(health().integration.guide.state,'missing')
  assert.equal(health().integration.connector.state,'unregistered')
  assert.equal(health().lastMcpVersion,null)
  assert.equal(health().lastHostVersion,null)
  assert.equal(svc.call('summary').health.integration,undefined)
  fs.writeFileSync(path.join(root,'AGENTS.md'),'GlowOS 每轮 recall，决定使用 remember 方法用 methods 取 goalos-brief。')
  assert.equal(health().integration.guide.state,'partial')
  assert.deepEqual(health().integration.guide.missing,['listen','brief','returns'])
  fs.appendFileSync(path.join(root,'AGENTS.md'),'分项 listen，接续 brief，回传 returns。')
  const launcher=path.join(home,'launcher.mjs')
  fs.writeFileSync(launcher,'// fixture')
  connect({action:'apply',hooks:true,workspace:root,launcher})
  const a=health()
  assert.equal(a.integration.guide.state,'found')
  assert.deepEqual(a.integration.connector,{state:'matched',hooks:true})
  assert.deepEqual(a.integration.methods.missing,[])
  assert.equal(a.lastHost,null)
  extension(svc).connected()
  assert.equal(health().lastMcpVersion,version)
  assert.equal(health().lastHostVersion,null)
  const id='7ab3140d-055c-4ffa-85c8-eb2f698b2877'
  await handleHostEvent({hook_event_name:'SessionStart',session_id:id,thread_id:id,source:'compact',cwd:root},{home,cwd:root,env:{}})
  assert.equal(health().lastHostVersion,version)
  assert.equal(health().records,0)
  fs.writeFileSync(path.join(root,'AGENTS.override.md'),'GlowOS recall')
  assert.deepEqual(health().integration.guide.missing,['remember','methods','listen','brief','returns'])
  fs.appendFileSync(path.join(root,'.codex/config.toml'),'\n# independent change')
  assert.deepEqual(health().integration.connector,{state:'changed'})
  assert.equal(JSON.stringify(health()).includes('independent change'),false)
})

test('untrusted linked paths and an oversized guide never surface as loaded workspace rules',t=>{
  const {home,root,svc}=setup(t)
  fs.writeFileSync(path.join(root,'AGENTS.md'),'x'.repeat(65537))
  const alternate=path.join(home,'other')
  fs.mkdirSync(alternate)
  fs.symlinkSync(alternate,path.join(root,'.codex'),process.platform==='win32'?'junction':'dir')
  const result=svc.call('health')
  assert.equal(result.integration.guide.state,'unknown')
  assert.equal(result.integration.connector.state,'unknown')
})

test('methods resolves a unique skill label and refuses accidental shadowing',t=>{
  const {svc,root}=setup(t)
  const before=svc.call('methods',{id:'goalos-controller'})
  assert(before.text.includes('主控负责跨岗依赖和最终试用'))
  const local=path.join(root,'.agents','skills','goalos-controller')
  fs.mkdirSync(local,{recursive:true})
  fs.writeFileSync(path.join(local,'SKILL.md'),'---\nname: goalos-controller\n---\nOverlapping title')
  assert.throws(()=>svc.call('methods',{id:'goalos-controller'}),/多个来源/)
  assert.equal(svc.call('methods',{id:before.id}).sha256,before.sha256)
})

test('study compares the live capability with the supplied companion without replacing local edits',t=>{
  const {root,svc}=setup(t)
  assert.equal(svc.call('study',{}).profile.state,'missing')
  const local=path.join(root,'.agents','skills','consumer-service-discovery')
  fs.mkdirSync(local,{recursive:true})
  const template=new URL('../templates/workspace-context/skills/consumer-service-discovery/SKILL.md',import.meta.url)
  const dest=path.join(local,'SKILL.md')
  fs.copyFileSync(template,dest)
  const before=svc.call('study',{})
  assert.equal(before.profile.state,'aligned')
  assert.equal(before.active,version)
  assert.equal(before.reconnect,false)
  fs.appendFileSync(dest,'\nlocal adaptation')
  const custom=svc.call('health').integration.learning
  assert.equal(custom.state,'custom')
  assert.notEqual(before.profile.loadedHash,custom.loadedHash)
  assert.ok(fs.readFileSync(dest,'utf8').endsWith('local adaptation'))
})

test('a practice receipt follows the method, not an unrelated nickname or local formatting',t=>{
  const {root,svc}=setup(t)
  const file=path.join(root,'AGENTS.md')
  const template=fs.readFileSync(new URL('../templates/workspace-context/AGENTS.md',import.meta.url),'utf8')
  fs.writeFileSync(file,template)
  const work=svc.call('new_work',{title:'资料核验'}).id
  const read=()=>svc.call('learning_round',{work}).receipt
  const before=read()
  fs.writeFileSync(file,'我的简称叫小岚。\n'+template.replaceAll('\n','\r\n'))
  assert.equal(before,read())
  // Change a quantitative policy, independent of the wording of the guide.
  const changed=template.replace(/(learning_round[^\r\n]*?)10%/u,'$1 21%')
  assert.notEqual(changed,template,'the procedure must still include its exploration share')
  fs.writeFileSync(file,changed)
  assert.notEqual(before,read())
})
