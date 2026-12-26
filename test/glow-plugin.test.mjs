import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync,writeFileSync,realpathSync,existsSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {dirname,join,basename} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {initHome,version} from '../src/glow/service.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const json=name=>JSON.parse(readFileSync(join(root,name),'utf8'))
const server=json('mcp.json').mcpServers.glowos
const expand=s=>s.replace('$'+'{PLUGIN_ROOT}',root.replace(/[\\/]$/,''))
const meta={threadId:randomUUID()}
const input=[['initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'client',version:'1'},capabilities:{}}],
  ['tools/list',{}],['tools/call',{name:'health',arguments:{},_meta:meta}]]
  .map(([method,params],id)=>JSON.stringify({jsonrpc:'2.0',id:id+1,method,params})).join('\n')+'\n'
function run(home){
 const env=Object.fromEntries(['SystemRoot','WINDIR','ComSpec','PATH','TEMP','TMP','LANG'].map(k=>[k,process.env[k]]).filter(x=>x[1]))
 if(home!==undefined)env.GLOWOS_HOME=home
 return spawnSync(process.execPath,server.args.map(expand),{windowsHide:true,cwd:expand(server.cwd),
   input,encoding:'utf8',env,timeout:12000,maxBuffer:1024*1024*2})
}
test('portable and compatibility descriptors use one server, version, library and current instructions',t=>{
 assert.equal(json('plugin.json').version,version)
 assert.equal(json('.codex-plugin/plugin.json').version,version)
 assert.deepEqual(json('.mcp.json').mcpServers.glowos,server)
 assert.equal(server.type,'stdio')
 assert.equal(json('plugin.json').license,'LicenseRef-MITNC-1.0')
 assert.equal(json('package.json').license,'SEE LICENSE IN LICENSE')
 assert.match(readFileSync(join(root,'LICENSE'),'utf8'),/^MIT \+ NO CLAUDE License \(MITNC-1\.0\)/)
 assert.match(readFileSync(join(root,'docs/glow-prior-license.md'),'utf8'),/Copyright \(c\) 2026 GoalOS Contributors/)
 const parent=realpathSync(tmpdir())
 const base=mkdtempSync(join(parent,'glow-wire-'))
 t.after(()=>{
   assert.equal(dirname(realpathSync(base)),parent)
   assert.ok(basename(base).startsWith('glow-wire-'))
   rmSync(base,{recursive:true,force:true})
 })
 const home=join(base,'data'),workspace=join(base,'work space')
 mkdirSync(workspace)
 for(const invalid of [undefined,'here',home]){
   const r=run(invalid)
   assert.notEqual(r.status,0)
   assert.match(r.stderr,/GLOWOS_HOME/)
   assert.equal(existsSync(home),false)
 }
 initHome(home,workspace)
 const reply=run(home)
 assert.equal(reply.status,0,reply.stderr)
 const [hello,list,health]=reply.stdout.trim().split('\n').map(line=>JSON.parse(line).result)
 assert.equal(hello.serverInfo.version,version)
 assert.match(hello.instructions,/read_step/)
 for(const name of ['read_step','recall','brief','listen','weigh_step'])assert.ok(list.tools.some(x=>x.name===name))
 assert.equal(JSON.parse(health.content[0].text).root,realpathSync(workspace))
 writeFileSync(join(base,'release.json'),JSON.stringify({product:'GlowOS',current:'0.0.0'}))
 assert.match(run(home).stderr,/版本与桌面版/)
})
