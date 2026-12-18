import {H,I,call,toast,errorText} from './pieces.js'
import {img,loadPictures,ticket,stateName} from './folio.js'

// A reading path is built from the edition's actual paragraph anchors, never
// from the file creation order. A shot can carry a different verdict to its text.
export async function mountSequence(main,{param,go,isCurrent}){
  const book=await call('portfolio',{piece:param.piece})
  const related=[...new Set(book.links.filter(x=>x.from.text).map(l=>l.to.piece))]
  const catalog=await Promise.all(related.map(piece=>call('portfolio',{piece})))
  if(!isCurrent())return
  const steps=book.links.map(link=>{
    const target=catalog.find(x=>x.id===link.to.piece)
    const version=target?.versions.find(v=>v.id===link.to.version)
    const item=version?.assets.find(a=>a.id===link.to.asset)
    return {link,version,item,target}
  }).filter(e=>e.link.from.line&&['image','video'].includes(e.item?.kind))
    .sort((a,b)=>a.link.from.line-b.link.from.line)
  if(!steps.length){main.innerHTML='<p>还没有可对照的原文和镜头。</p><button data-go="home">返回作品</button>';return}
  const title=book.journey||book.title
  document.title=title+' · GlowOS'
  let slot=Math.max(0,Math.min(Number(param.index)||0,steps.length-1))
  let seq=0
  main.innerHTML=`<section class="story-player">
    <div class="story-top"><button class="icon" data-go="home" aria-label="返回作品">${I('left',21)}</button><h1>${H(title)}</h1>
      <div><button class="icon" data-skip="-1" aria-label="上一幕">${I('prev',21)}</button>
      <output></output>
      <button class="icon" data-skip="1" aria-label="下一幕">${I('next',21)}</button></div>
    </div>
    <div class="story-diptych"><div class="story-image"></div><div class="story-paper"></div></div>
    <div class="story-reel">${steps.map((s,i)=>`<button data-turn-page="${i}" aria-pressed="false">
        <span>${s.item.kind==='image'?img(s.target.id,s.item.id,''):I('play',30)}</span>
        <small>${H(s.link.to.title)}</small></button>`).join('')}</div></section>`
  const $=q=>main.querySelector(q)
  const screen=$('.story-image'),page=$('.story-paper')
  const figures=[...main.querySelectorAll('.story-reel button')]
  const [prev,next]=main.querySelectorAll('[data-skip]')
  const still=()=>{const v=screen.querySelector('video');if(v){v.pause();v.removeAttribute('src');v.load()}}
  async function update(index){
    if(index<0||index>=steps.length||!isCurrent())return
    const turn=++seq
    slot=index;param.index=slot
    history.replaceState({...history.state,route:'sequence',param},'',location.pathname+'?view=sequence&id='+book.id+'&from='+slot)
    const {link,version,item,target}=steps[slot]
    const start=link.from
    const read=await call('portfolio',{piece:start.piece,asset:start.asset,section:start.section,offset:Math.max(0,start.offset-1),compact:true,limit:start.offset?3:2})
    if(!isCurrent()||turn!==seq)return
    prev.disabled=index===0;next.disabled=index===steps.length-1
    $('output').textContent=(slot+1)+' / '+steps.length
    figures.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===slot)))
    const thumb=figures[slot],line=$('.story-reel')
    line.scrollLeft=Math.max(0,thumb.offsetLeft-line.offsetLeft-(line.clientWidth-thumb.offsetWidth)/2)
    still()
    screen.innerHTML=item.kind==='image'?`<button class="cine-image" data-piece="${target.id}" data-asset="${item.id}" aria-label="查看${H(item.title)}">${img(target.id,item.id,item.title,'',undefined,true)}<span>${I('expand',17)}</span></button>`:''
    const rows=read.section.blocks
    const selected=rows.find(r=>r.line===start.line)
    const lineText=selected?.text||start.text
    const snippet=rows.filter(r=>r.type==='p'&&r.line!==start.line&&r.text.length<99)
    const first=snippet.find(r=>r.line<start.line)
    const last=snippet.find(r=>r.line>start.line)
    page.innerHTML=`<section class="story-text">
      <h2>${H(start.heading)}</h2>
      <div class="excerpt-leaf" tabindex="0">
        ${first&&lineText.length<105?'<p>'+H(first.text)+'</p>':''}
        <p class="key-sentence">${H(lineText)}</p>
        ${last&&lineText.length<94?'<p>'+H(last.text)+'</p>':''}
      </div>
      <button class="cue-link" data-piece="${start.piece}" data-asset="${start.asset}" data-line="${start.line}">${I('book',16)} 从这里读原文 ${I('right',16)}</button>
    </section>
    <div class="scene-proof"><button data-piece="${target.id}" data-asset="${item.id}">${H(link.to.title)} ${I('open',15)}</button>
      <p>${H(link.reason)}</p>${['retired','review','draft'].includes(version.state)?`<small>${H(version.title)} · ${H(stateName[version.state])}</small>`:''}</div>`
    if(item.kind==='image')await loadPictures(screen)
    else{
      const url=await ticket(target.id,item.id)
      if(isCurrent()&&seq===turn)screen.innerHTML=`<video preload="metadata" controls playsinline src="${url}" aria-label="${H(item.title)}"></video>`
    }
  }
  function show(n){update(n).catch(e=>toast(errorText(e)))}
  prev.onclick=()=>show(slot-1);next.onclick=()=>show(slot+1)
  figures.forEach((b,i)=>b.onclick=()=>show(i))
  const key=e=>{
    if(document.querySelector('dialog[open]')||e.defaultPrevented||e.target.matches('input,textarea,video'))return
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();show(slot+(e.key==='ArrowLeft'?-1:1))}
  }
  window.addEventListener('keydown',key)
  await Promise.all([update(slot),loadPictures($('.story-reel'))])
  return ()=>{seq++;window.removeEventListener('keydown',key);still()}
}
