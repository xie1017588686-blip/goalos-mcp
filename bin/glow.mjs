#!/usr/bin/env node
import path from 'node:path'
import {initHome,openService,version} from '../src/glow/service.mjs'
import {check} from '../src/glow/store.mjs'
import {readFileSync,lstatSync} from 'node:fs'
import {localCaller} from '../src/glow/session.mjs'
const [mode,...argv]=process.argv.slice(2)
function arg(flag){const i=argv.indexOf(flag);return i<0?undefined:argv[i+1]}
function output(x){console.log(JSON.stringify(x))}
async function main(){
  if(!mode||mode==='help'){
    console.log('node bin/glow.mjs init --home DATA --root WORKSPACE\nnode bin/glow.mjs ui|mcp|doctor|call --home DATA  [--open]  [--with-workbench CONFIG]\ncall 从 stdin 接收 {"name":"recall","args":{}}')
    return
  }
  let folder=arg('--home')
  if(mode==='mcp'&&!argv.includes('--home')){
    folder=process.env.GLOWOS_HOME
    check(folder&&path.isAbsolute(folder),'请指定 GLOWOS_HOME 为已初始化资料库的绝对路径，或用桌面版 launch.mjs mcp')
    const config=lstatSync(path.join(folder,'glow.json'),{throwIfNoEntry:false})
    const data=lstatSync(path.join(folder,'library.sqlite'),{throwIfNoEntry:false})
    check(config?.isFile()&&data?.isFile()&&config.nlink===1&&data.nlink===1,'GLOWOS_HOME 未指向现有资料库，未新建空库。')
    if(path.basename(folder).toLowerCase()==='data'){
      const channel=path.resolve(folder,'../release.json')
      const st=lstatSync(channel,{throwIfNoEntry:false})
      if(st){
        check(st.isFile()&&st.nlink===1&&st.size<32768,'请用本机 launch.mjs mcp 检查安装')
        const state=JSON.parse(readFileSync(channel,'utf8').replace(/^\uFEFF/,''))
        check(state.product==='GlowOS'&&state.current===version,'插件版本与桌面版不一致。请更新插件或使用 launch.mjs mcp。')
      }
    }
  }
  check(folder,'需要指定 --home')
  const home=path.resolve(folder)
  if(mode==='init'){
    check(arg('--root'),'请选择工作区 --root')
    output(initHome(home,path.resolve(arg('--root'))));return
  }
  check(!process.env.GOALOS_WORKER_RETURN_PROOF && !process.env.GOALOS_WORKER_ID,'隔离工位请沿原单入口工作')
  if(mode==='ui') {
    const {desktop}=await import('../src/glow/desktop.mjs')
    await desktop(home,argv.includes('--open'));return
  }
  const svc=openService(home,{scan:mode!=='call'})
  let ctx
  try{
    if(mode==='doctor'){
      const ok=svc.db.prepare('PRAGMA quick_check').get().quick_check==='ok'
      check(ok,'本地资料库需要检查')
      output({...svc.call('health'),integrity:'ok',methods:svc.call('methods').items.length})
    } else if(mode==='mcp'){
      const config=arg('--with-workbench')
      if(config){
        const {loadConfig}=await import('../src/config.mjs')
        const c=loadConfig(path.resolve(config))
        check(!path.relative(svc.root,c.workspaceRoot),'工单和记忆必须属于同一工作区')
        const {createContext}=await import('../src/db.mjs')
        ctx=createContext(c.configPath)
      }
      const {serveMcp}=await import('../src/glow/mcp.mjs')
      await serveMcp(svc,ctx)
    } else if(mode==='call'){
      const {name,args}=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))
      check(!['summary','preference_history'].includes(name),'请从本地界面查看')
      output(svc.call(name,args,'mcp',localCaller()))
    } else throw Error('未识别的启动方式')
  }finally{ctx?.close();svc.close()}
}
await main().catch(e=>{console.error('GlowOS · '+e.message);process.exitCode=1})
