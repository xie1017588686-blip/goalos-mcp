import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openService} from './service.mjs'
import {pipeMedia} from './media.mjs'
import {assetRecord,openExhibit} from './artifacts.mjs'
import {archive} from './archive.mjs'
import {check,digest} from './store.mjs'

const types={'.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.webp':'image/webp','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2'}
const commands=new Set(['local_reports','portfolio','feedback','position','publish','rescan','summary','trace','search','library','timeline','open_document','open_record','new_work','remember','recall','compose','brief','returns','correct_point','health','methods','preferences','set_preference','preference_history'])
const headers={
  'Referrer-Policy':'no-referrer','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
  'Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()'
}
const web=new URL('./web/',import.meta.url)
function send(res,status,payload){
  if(res.writableEnded||res.destroyed)return
  res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(payload))
}
async function body(req){
  const parts=[]
  let n=0
  for await(const buf of req){n+=buf.length;check(n<=96000,'请求过大',413);parts.push(buf)}
  try{return JSON.parse(Buffer.concat(parts).toString('utf8'))}catch{throw Object.assign(new Error('无法读取请求'),{status:400})}
}
export async function serveDesktop(service,{idle=0,onClose}={}){
  const key=randomBytes(32).toString('hex')
  let base,expired,watchdog,signal,observer,closed=false,busy=false
  const waiters=new Map(),grants=new Map()
  function tickets(args){
    check(Array.isArray(args.items)&&args.items.length>0&&args.items.length<=100,'一次可取 1 至 100 个预览')
    const now=Date.now()
    for(const [k,g] of grants)if(g.until<now)grants.delete(k)
    const items=args.items.map(({piece,asset,frame,quality})=>{
      const a=assetRecord(service.db,piece,asset)
      if(frame!=null)check(Number.isInteger(frame)&&frame>=0&&frame<JSON.parse(a.frames||'[]').length,'该角度未收录',404)
      else check(['image','video','audio','document','model'].includes(a.kind),'请从阅读器查看正文',403)
      const key=randomBytes(24).toString('hex')
      grants.set(key,{args:{piece,asset,frame,quality:['mini','cover'].includes(quality)?quality:null},until:now+7200000})
      return {url:'/media/'+key}
    })
    while(grants.size>1600)grants.delete(grants.keys().next().value)
    return {items}
  }
  function deliverMedia(req,res,token){
    const grant=grants.get(token)
    check(grant&&Date.now()<grant.until,'预览已过期，请重新打开作品',404)
    const origin=req.headers['sec-fetch-site']
    check(!origin||origin==='same-origin'||origin==='none','请使用工作台内的预览',403)
    touch()
    const media=openExhibit(service.db,service.root,grant.args)
    if(media.still){
      res.writeHead(200,{...headers,'Content-Type':media.mime,'Content-Length':media.still.length})
      res.end(req.method==='HEAD'?undefined:media.still)
      return
    }
    return pipeMedia(req,res,media.stream,headers)
  }
  function touch(){
    if(idle && !closed){
      clearTimeout(expired)
      expired=setTimeout(()=>{if(waiters.size||busy)touch();else close()},idle)
    }
  }
  function reply(res,rev){
    const waiter=waiters.get(res)
    if(!waiter)return
    clearTimeout(waiter.timer);waiters.delete(res)
    send(res,200,{revision:rev})
    if(!waiters.size){clearInterval(watchdog);watchdog=null}
  }
  function checkChanges(){
    if(!waiters.size||closed)return
    let rev
    try{rev=service.call('revision')}catch{return}
    for(const [res,w] of waiters)if(rev!==w.rev)reply(res,rev)
  }
  function wait(res,rev){
    check(waiters.size<40,'当前打开的窗口太多',429)
    const actual=service.call('revision')
    if(actual!==rev)return send(res,200,{revision:actual})
    const timer=setTimeout(()=>reply(res,rev),25000)
    waiters.set(res,{rev,timer})
    res.once('close',()=>{if(waiters.has(res)){clearTimeout(timer);waiters.delete(res)}if(!waiters.size){clearInterval(watchdog);watchdog=null}})
    if(!watchdog)watchdog=setInterval(checkChanges,observer?15000:3000)
  }
  const server=http.createServer({requestTimeout:12000,headersTimeout:8000},async(req,res)=>{
    try {
      check(base && 'http://'+req.headers.host===base,'仅支持本机入口',403)
      if(req.headers.origin)check(req.headers.origin===base,'拒绝跨站访问',403)
      const file=req.url.split('?')[0]
      if(['GET','HEAD'].includes(req.method)&&/^\/media\/[a-f0-9]{48}$/.test(file))return deliverMedia(req,res,file.slice(7))
      if(req.method==='GET' && (file==='/'||/^\/(?:art\/)?[a-zA-Z0-9_-]+\.(js|css|webp|svg|woff2)$/.test(file))){
        const filename=file==='/'?'index.html':file.slice(1)
        const asset=new URL(filename,web)
        const stat=fs.lstatSync(asset,{throwIfNoEntry:false})
        check(stat?.isFile()&&stat.nlink===1,'找不到页面',404)
        res.writeHead(200,{...headers,'Content-Type':types[path.extname(filename)],'Content-Length':stat.size})
        fs.createReadStream(asset).on('error',()=>res.destroy()).pipe(res)
        return
      }
      check(req.method==='POST' && file.startsWith('/api/'),'地址不存在',404)
      check(req.headers['x-glow-local']===key && req.headers.origin===base && /^application\/json\b/.test(req.headers['content-type']||''),'请从本机重新打开工作台',403)
      const cmd=file.slice(5),args=await body(req)
      touch()
      if(cmd==='tickets')return send(res,200,tickets(args))
      if(cmd==='watch')return wait(res,args?.revision)
      if(cmd==='backup'){
        check(!busy,'另一份备份正在写入',409);busy=true
        try{return send(res,200,await archive(service))}finally{busy=false}
      }
      check(commands.has(cmd),'操作不存在',404)
      if(cmd==='returns')check(args?.action==='inspect','窗口只显示工作回传，实际处理由当前接手者核对',403)
      const data=service.call(cmd,args,'ui')
      send(res,200,data)
      if(['local_reports','publish','feedback','rescan','remember','new_work','set_preference','correct_point'].includes(cmd))checkChanges()
    }catch(error){send(res,Number(error.status)||500,{error:error.status?error.message:error.code==='ERR_SQLITE_ERROR'?'资料库忙，请重试':'暂时无法完成，请刷新后重试'})}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  base='http://127.0.0.1:'+server.address().port
  try{
    observer=fs.watch(service.home,{persistent:false},(_,name)=>{
      if(!waiters.size||!name?.startsWith('library.sqlite'))return
      clearTimeout(signal);signal=setTimeout(checkChanges,60)
    })
    observer.on('error',()=>observer?.close())
  }catch{}
  function close(){
    if(closed)return
    closed=true
    clearTimeout(expired);clearInterval(watchdog);clearTimeout(signal);observer?.close()
    for(const [res,w] of waiters){clearTimeout(w.timer);res.destroy()}
    waiters.clear();grants.clear()
    server.close();server.closeAllConnections()
    onClose?.()
  }
  touch()
  return {base,url:base+'/#'+key,close,touch}
}

function openBrowser(url,home){
  const windows=process.platform==='win32'
  if(windows && process.env.GLOWOS_WINDOW==='app'){
    const edge=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean).map(d=>path.join(d,'Microsoft','Edge','Application','msedge.exe')).find(f=>fs.existsSync(f))
    if(edge){
      // A private Edge profile also works on systems where the normal profile
      // cannot be started by a desktop application. Reuse one bounded cache.
      const profile=path.join(os.tmpdir(),'GlowOS-window-'+digest(fs.realpathSync(home)).slice(0,18))
      fs.mkdirSync(profile,{recursive:true,mode:0o700})
      check(!fs.lstatSync(profile).isSymbolicLink(),'窗口临时目录不能是链接')
      const shell=spawn(edge,['--app='+url,'--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
        '--disable-sync','--disable-background-networking','--disable-extensions','--disable-background-mode','--disk-cache-size=4194304'],
        {windowsHide:false,stdio:'ignore',detached:true})
      shell.on('error',()=>{console.error('未能打开 Edge 应用窗口')})
      shell.unref()
      return
    }
  }
  const command=windows?path.join(process.env.SystemRoot||'C:\\Windows','System32','rundll32.exe'):process.platform==='darwin'?'open':'xdg-open'
  const child=spawn(command,windows?['url.dll,FileProtocolHandler',url]:[url],{windowsHide:true,stdio:'ignore',detached:true})
  child.on('error',()=>{console.error('请通过默认浏览器打开本机界面')})
  child.unref()
}
export async function desktop(home,open=false){
  let ipc,ui
  if(open&&process.platform==='win32'){
    const pipe='\\\\.\\pipe\\glowos-local-'+digest(fs.realpathSync(home).toLowerCase()).slice(0,32)
    ipc=net.createServer(s=>{
      if(ui){ui.touch();openBrowser(ui.url,home)}
      s.end('ok')
    })
    try{ ipc.listen(pipe);await once(ipc,'listening') }catch(err){
      if(['EADDRINUSE','EACCES'].includes(err.code)){
        const peer=net.connect(pipe)
        peer.setTimeout(2000,()=>peer.destroy(Error('已有实例未响应')))
        await once(peer,'data');peer.end();return
      }
      throw err
    }
  }
  let svc
  try{
    svc=openService(home)
    ui=await serveDesktop(svc,{idle:open?180000:0,onClose(){ipc?.close();svc.close()}})
  }catch(e){ipc?.close();svc?.close();throw e}
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,ui.close)
  if(open)openBrowser(ui.url,home)
  else console.log(JSON.stringify({url:ui.url}))
}
