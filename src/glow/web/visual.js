import {call,H,I,toast,errorText,copy} from './pieces.js'
import {media,ticket} from './folio.js'

const imageLike=a=>a?.kind==='image'||!!a?.angles
export const canRead=a=>['text','report','html'].includes(a?.kind)
export function bestAsset(p,version){
  const list=version.assets
  return (p.type==='model'&&list.find(a=>a.angles))||list.find(a=>a.role==='primary'&&(a.kind!=='source'||a.angles))||
    list.find(a=>a.id===p.cover)||list.find(a=>a.kind!=='source'||a.angles)||list[0]
}
export function bestPeer(p,asset,version){
  const editions=p.versions.filter(v=>v.id!==version.id)
  const peer=editions.filter(v=>v.date<version.date).sort((a,b)=>b.date.localeCompare(a.date))
  const versions=[...new Set([...peer,...editions.filter(v=>v.id===p.current),...editions,version])]
  const others=versions.flatMap(v=>v.assets.filter(x=>x.id!==asset.id))
  if(asset.angles)return others.find(a=>a.angles)||others.find(imageLike)
  if(asset.kind==='image')return others.find(a=>a.kind==='image'&&a.role==='primary')||others.find(imageLike)
  if(canRead(asset))return others.find(a=>canRead(a)&&a.role==='primary')
  return others.find(a=>a.kind===asset.kind&&['audio','video'].includes(a.kind))
}
export function compatible(asset,peer){
  if(!peer||peer.id===asset.id)return false
  if(imageLike(asset))return imageLike(peer)
  if(canRead(asset))return canRead(peer)
  return ['video','audio'].includes(asset.kind)&&asset.kind===peer.kind
}
const degrees=(i,n)=>Math.round((i||0)*360/n)+'°'
const pad=v=>String(v).padStart(2,'0')
function moment(time){return pad(Math.floor(time/60))+':'+pad(Math.floor(time)%60)+'.'+Math.floor((time%1)*10)}
function hostError(stage){
  stage.innerHTML=`<div class="media-error">${I('folder',26)}<h3>需要核对这份原件</h3><p>文件可能已经移动或更新。请打开“原件与出处”，查看本地位置和登记状态。</p></div>`
}
async function mountImage(stage,model){
  const {piece,asset,before,anchor,valid,setAnchor,store,comment,showNotes}=model
  const entries=before?[before,asset]:[asset]
  const count=entries.find(x=>x.angles)?.angles||0
  let frame=anchor?.frame??(count&&before?Math.round(count/2):0)
  let zoom=1,x=0,y=0,drag,turn=0,split=false,point=false,turnDelay
  const initial=frame
  const thumbs=entries.map((a,j)=>`<div class="art-panel ${a.angles?'turntable':''}"><div class="art-object"><img alt="${H(a.title)}" draggable="false" decoding="async"></div>${before?`<span class="art-badge">${j?'当前查看':'对照'}</span>`:''}</div>`).join('')
  stage.innerHTML=`<div class="picture-inspection">
    <div tabindex="0" class="art-space ${before?'side-by-side':''} ${count?'can-rotate':''}" aria-label="${count?'左右拖动或用方向键转动模型':'缩放查看图像'}">${thumbs}
      ${before?'<div class="wipe-handle" hidden><input type="range" min="0" max="100" step="0.5" value="50" aria-label="版本分界位置"></div>':''}</div>
    <div class="visual-controls">
      ${count?`<div class="turn-controls"><button data-front>正面</button><input type="range" min="0" max="${count-1}" value="${frame}" aria-label="转动模型"><output>${degrees(frame,count)}</output><button data-back>背面</button></div>`:''}
      <div class="zoom-controls"><button data-less aria-label="缩小">${I('minus',16)}</button><button data-reset title="恢复适合窗口的大小">适合窗口</button><button data-more aria-label="放大">${I('add',17)}</button></div>
      ${before?`<button data-wipe>${I('compare',16)}<span>叠放对照</span></button>`:''}<button data-pin aria-pressed="false">${I('cross',17)}<span>点图说</span></button>
    </div></div>`
  const $=q=>stage.querySelector(q)
  const canvas=$('.art-space')
  const panels=[...stage.querySelectorAll('.art-panel')]
  const images=panels.map(p=>p.querySelector('img'))
  const objects=panels.map(p=>p.querySelector('.art-object'))
  const urlList=entries.map(a=>({piece:piece.id,asset:a.id,...(a.angles&&{frame:initial%a.angles})}))
  const urls=await media(urlList)
  if(!valid())return
  const place=(el,a)=>{
    const parent=el.parentElement,image=el.querySelector('img')
    if(!image.naturalWidth)return
    const scale=Math.min(parent.clientWidth/image.naturalWidth,parent.clientHeight/image.naturalHeight)*(a.angles ? .945 : 1)
    const w=image.naturalWidth*scale,h=image.naturalHeight*scale
    el.style.width=w+'px';el.style.height=h+'px'
    el.style.transform='translate(-50%,-50%) translate('+x+'px,'+y+'px) scale('+zoom+')'
  }
  const draw=()=>{
    for(let i=0;i<objects.length;i++)place(objects[i],entries[i])
    $('[data-reset]').textContent=zoom===1?'适合窗口':Math.round(zoom*100)+'%'
    $('[data-less]').disabled=zoom<=1;$('[data-more]').disabled=zoom>=6
  }
  const pins=()=>{
    stage.querySelectorAll('.picture-pin').forEach(n=>n.remove())
    entries.forEach((a,i)=>{
      const marks=piece.comments.filter(c=>c.asset===a.id&&c.anchor.x!=null&&(c.anchor.frame==null||c.anchor.frame===frame))
      for(const [index,c] of marks.entries()){
        const dot=document.createElement('button')
        dot.type='button';dot.className='picture-pin'+(c.status==='resolved'?' checked':'')
        dot.style.left=c.anchor.x*100+'%';dot.style.top=c.anchor.y*100+'%'
        dot.title=c.body;dot.textContent=String(index+1);dot.setAttribute('aria-label',c.body)
        dot.onclick=e=>{e.stopPropagation();showNotes(c.id)}
        objects[i].append(dot)
      }
    })
  }
  images.forEach((image,i)=>{
    image.onload=draw
    image.onerror=()=>{if(valid())hostError(stage)}
    image.src=urls[i]
  })
  const resize=new ResizeObserver(draw)
  panels.forEach(p=>resize.observe(p))
  draw();pins()
  const atFrame=v=>((v%count)+count)%count
  async function rotate(v){
    if(!count||!valid())return
    frame=atFrame(Math.round(v))
    const seq=++turn
    $('.turn-controls input').value=frame
    $('.turn-controls output').textContent=degrees(frame,count)
    const index=frame
    const next=await Promise.all(entries.map(async(a,i)=>{
      if(!a.angles)return images[i].src
      const url=await ticket(piece.id,a.id,Math.round(index/count*a.angles)%a.angles)
      return url
    }))
    if(turn!==seq||!valid())return
    for(let i=0;i<images.length;i++)if(entries[i].angles)images[i].src=next[i]
    pins()
    if(asset.angles){
      setAnchor({frame},degrees(frame,count))
      clearTimeout(turnDelay)
      turnDelay=setTimeout(()=>{if(valid())store({frame})},180)
    }
  }
  const adjust=v=>rotate(v).catch(e=>toast(errorText(e)))
  function setScale(v){
    zoom=Math.max(1,Math.min(6,v))
    if(zoom===1){x=0;y=0}
    canvas.classList.toggle('can-pan',zoom>1)
    draw()
  }
  if(count){
    $('.turn-controls input').oninput=e=>adjust(+e.target.value)
    $('[data-front]').onclick=()=>adjust(0)
    $('[data-back]').onclick=()=>adjust(count/2)
    if(asset.angles)setAnchor({frame},degrees(frame,count))
  }
  $('[data-reset]').onclick=()=>setScale(1)
  $('[data-less]').onclick=()=>setScale(zoom/1.45)
  $('[data-more]').onclick=()=>setScale(zoom*1.45)
  if(before){
    const slider=$('.wipe-handle')
    $('[data-wipe]').onclick=()=>{
      split=!split
      canvas.classList.toggle('wipe',split)
      slider.hidden=!split
      $('[data-wipe] span').textContent=split?'并排对照':'叠放对照'
      draw()
    }
    slider.querySelector('input').oninput=e=>canvas.style.setProperty('--wipe',e.target.value+'%')
  }
  function pinMode(v){
    point=v
    canvas.classList.toggle('pinning',point)
    $('[data-pin]').setAttribute('aria-pressed',String(v))
    $('[data-pin] span').textContent=point?'在画面上点一下':'点图说'
  }
  $('[data-pin]').onclick=()=>pinMode(!point)
  canvas.onpointerdown=e=>{
    if(e.target.closest('button,input')||e.button!==0)return
    const el=e.target.closest('.art-object')
    if(point){
      if(!el){toast('请点在原图范围里');return}
      const r=el.getBoundingClientRect()
      const target=entries[objects.indexOf(el)]
      if(!target)return
      const hint={x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height,...(target.angles&&{frame:Math.round(frame/count*target.angles)%target.angles})}
      const pin=document.createElement('span')
      canvas.querySelector('.draft-pin')?.remove()
      pin.className='picture-pin draft-pin';pin.style.left=hint.x*100+'%';pin.style.top=hint.y*100+'%';pin.innerHTML=I('add',14)
      el.append(pin)
      pinMode(false)
      comment(hint,'画面标注'+(target.angles?' · '+degrees(frame,count):''),target)
      return
    }
    if(!count&&zoom===1)return
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,frame,dx:x,dy:y,pan:zoom>1&&!e.shiftKey}
    canvas.setPointerCapture(e.pointerId)
  }
  canvas.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId)return
    if(drag.pan){
      const mx=canvas.clientWidth*(zoom-1)/2,my=canvas.clientHeight*(zoom-1)/2
      x=Math.min(mx,Math.max(-mx,drag.dx+e.clientX-drag.x))
      y=Math.min(my,Math.max(-my,drag.dy+e.clientY-drag.y))
      draw()
    }else if(count){
      const delta=(e.clientX-drag.x)*count/Math.max(180,Math.min(535,canvas.clientWidth))
      const to=atFrame(drag.frame+Math.round(delta))
      if(to!==frame)adjust(to)
    }
  }
  canvas.onlostpointercapture=()=>{drag=null}
  canvas.ondblclick=e=>{if(!e.target.closest('input,button')&&!point)setScale(zoom>1?1:2)}
  canvas.onwheel=e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();setScale(zoom*(e.deltaY<0?1.16:1/1.16))}
  canvas.onkeydown=e=>{
    if(e.target.matches('input,button'))return
    if(count&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();adjust(frame+(e.key==='ArrowRight'?1:-1))}
    if(e.key==='+'||e.key==='=')setScale(zoom*1.45)
    if(e.key==='-')setScale(zoom/1.45)
    if(e.key==='Escape'&&point)pinMode(false)
  }
  const close=()=>{clearTimeout(turnDelay);resize.disconnect();canvas.onpointermove=null}
  close.update=()=>{canvas.querySelector('.draft-pin')?.remove();pins()}
  return close
}
async function mountFilm(stage,model){
  const {piece,asset,before,valid,anchor,store,comment,setAnchor}=model
  const list=before?[before,asset]:[asset]
  const urls=await media(list.map(a=>({piece:piece.id,asset:a.id})))
  if(!valid())return
  stage.innerHTML=`<div class="film-view"><div class="film-stage ${before?'two':''}">${list.map((a,i)=>`<div>${a.kind==='audio'?'<span>'+H(a.title)+'</span>':''}<${a.kind} preload="metadata" playsinline ${i===0&&before?'muted':''} controls src="${urls[i]}"></${a.kind}></div>`).join('')}</div>
    <div class="visual-controls">${before?`<button data-sync>${I('play',16)} 同步播放</button>`:''}<output>00:00.0</output><button data-note-time>${I('message',16)} 停在这里说</button></div></div>`
  const videos=[...stage.querySelectorAll('video,audio')],v=videos.at(-1)
  const note=stage.querySelector('[data-note-time]')
  let endTimer
  v.onloadedmetadata=()=>{if(anchor?.time!=null)v.currentTime=Math.min(v.duration,anchor.time)}
  v.ontimeupdate=()=>{
    if(!valid())return
    stage.querySelector('output').textContent=moment(v.currentTime)
    setAnchor({time:v.currentTime},moment(v.currentTime))
    if(!v.paused&&!v.ended)return
    clearTimeout(endTimer)
    endTimer=setTimeout(()=>{if(valid())store({time:v.currentTime})},200)
  }
  if(before)stage.querySelector('[data-sync]').onclick=async()=>{
    for(const el of videos)el.currentTime=0
    try{await Promise.all(videos.map(x=>x.play()))}catch{videos.forEach(el=>el.pause());toast('两份试片没能同时播放，请分别核对。')}
  }
  if(before){
    const old=note.cloneNode(true)
    old.removeAttribute('data-note-time')
    old.textContent='评对照片段';note.textContent='评当前片段'
    note.before(old)
    old.onclick=()=>{videos.forEach(x=>x.pause());comment({time:videos[0].currentTime},'停在 '+moment(videos[0].currentTime),before)}
  }
  note.onclick=()=>{videos.forEach(x=>x.pause());comment({time:v.currentTime},'停在 '+moment(v.currentTime))}
  videos.forEach(el=>el.onerror=()=>{if(valid())hostError(stage)})
  return ()=>{clearTimeout(endTimer);videos.forEach(el=>{el.onerror=null;el.ontimeupdate=null;el.pause();el.removeAttribute('src');el.load()})}
}
export async function mountVisual(stage,model){
  const {piece,asset}=model
  if(imageLike(asset))return mountImage(stage,model)
  if(['video','audio'].includes(asset.kind))return mountFilm(stage,model)
  stage.innerHTML=`<div class="file-asset">${I('folder',32)}<h2>${H(asset.title)}</h2>
    <p>${asset.kind==='source'?'此项只保留了工程原件位置。':'此格式保留原件。工作台不会自动载入大文件。'}</p>
    <div class="actions"><button class="soft">${I('copy',16)} 复制相对位置</button>${asset.kind!=='source'?' <button class="primary" data-dl>'+I('download',17)+' 另存原件</button>':''}</div></div>`
  stage.querySelector('.soft').onclick=()=>copy(asset.path)
  const download=stage.querySelector('[data-dl]')
  if(download)download.onclick=async()=>{
    try{
      const a=document.createElement('a')
      a.href=await ticket(piece.id,asset.id)
      a.download=asset.path.split('/').at(-1)
      a.click()
    }catch(e){toast(errorText(e))}
  }
}
