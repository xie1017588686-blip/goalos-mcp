import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fragments} from '../scripts/desktop/connect.mjs'
const exec=promisify(execFile)

test('Windows hook handles a Chinese path, explicitly closed pipes and a host which leaves stdin open', {skip:process.platform!=='win32',timeout:24000}, async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"glow-取件's 空格-"))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  fs.mkdirSync(path.join(dir,'desktop'))
  const launcher=path.join(dir,'launch.mjs')
  const bridge=path.join(dir,'desktop','GlowHook.ps1')
  fs.copyFileSync(new URL('../scripts/desktop/GlowHook.ps1',import.meta.url),bridge)
  fs.writeFileSync(launcher,[
    "let chunks=[];for await(const part of process.stdin)chunks.push(part)",
    "const event=JSON.parse(Buffer.concat(chunks).toString('utf8'))",
    "if(event.test==='hang')setTimeout(()=>{},10000)",
    "else console.log(JSON.stringify({pid:process.pid,op:process.argv[2],name:event.test}))"].join('\n'))
  const {hookJson}=fragments({node:process.execPath,launcher,hooks:true})
  const command=hookJson.UserPromptSubmit[0].hooks[0].command
  const text=JSON.stringify({test:'让接收人试一次。'.repeat(1400)})
  for(const mode of ['open','closed','pipeline','pipeline-utf8','hang']){
    const opts={windowsHide:true,timeout:5200,cwd:dir,encoding:'utf8',maxBuffer:2*1024*1024}
    // Emulate both a legacy host with an ASCII-safe serialized payload
    // and a UTF-8 host. Input already decoded by a parent is not recoverable.
    const msg=mode==='pipeline'?text.replace(/[^\x00-\x7f]/g,x=>'\\u'+x.charCodeAt(0).toString(16).padStart(4,'0')):text
    const shell=mode==='pipeline-utf8'?'[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);':''
    const request=mode.startsWith('pipeline')?
      exec('pwsh.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',shell+'[Console]::In.ReadLine() | '+command],opts):
      exec('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',bridge,'-NodePath',process.execPath],opts)
    request.child.stdin.on('error',()=>{})
    try{
      if(mode==='closed')request.child.stdin.end(text)
      else request.child.stdin.write((mode==='hang'?'{"test":"hang"}':msg)+'\n')
      const result=await request
      assert.equal(result.stderr,'')
      if(mode==='hang'){assert.equal(result.stdout,'');continue}
      assert.ok(result.stdout.length,'missing response for '+mode)
      const response=JSON.parse(result.stdout)
      assert.equal(response.op,'hook')
      assert.equal(response.name,JSON.parse(text).test)
      assert.throws(()=>process.kill(response.pid,0),e=>e.code==='ESRCH')
    } finally {request.child.stdin.destroy()}
  }
})
