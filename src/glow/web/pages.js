import {call,H,I,toast,errorText} from './pieces.js'
import {alignParagraphs,changedText} from './compare.js'

const text=(block,index)=>{
  const body=H(block.text)
  let value=body
  if(block.type==='table'&&block.rows?.length)value='<div class="text-table"><table>'+block.rows.map((cells,i)=>'<tr>'+cells.map(c=>i?'<td>'+H(c)+'</td>':'<th>'+H(c)+'</th>').join('')+'</tr>').join('')+'</table></div>'
  const tag=({h:'h3',p:'p',item:'p',quote:'blockquote',pre:'pre',table:'div'})[block.type]||'p'
  return `<${tag} class="line-${block.type}" data-para="${index}" data-line="${block.line}">${value}</${tag}>`
}
const fmt=meta=>[meta.replay?'离线回放':meta.reviewOnly?'仅供回看':'',meta.reconstructed?'本稿为事后重建':'',
  meta.groups?meta.groups+' 组联动':'',meta.industries?meta.industries+' 个行业':'',
  meta.referenceReconstructed?'参考资料含重建样稿':''].filter(Boolean).join('　·　')
const isBody=x=>x.role!=='appendix'
const apage=(s,a,o={})=>call('portfolio',{piece:s.id,asset:a.id,limit:85,...o})
async function fullSection(piece,asset,spec){
  const page=await apage(piece,asset,{...spec,offset:0})
  if(!page.section)throw Error('这一节没有可读的内容')
  const target=page.section
  while(target.nextOffset!=null&&target.blocks.length<630){
    const more=await apage(piece,asset,{section:target.id,offset:target.nextOffset,compact:true})
    if(more.verification)page.verification=more.verification
    target.blocks.push(...more.section.blocks);target.nextOffset=more.section.nextOffset
  }
  return page
}
function cellHtml(r,value,left){
  if(!r)return '<div class="empty-change"></div>'
  const inner=Array.isArray(value)?H(value[0])+'<mark>'+H(value[1])+'</mark>'+H(value[2]):H(r.text)
  return `<div class="${left?'previous':'present'}"><button type="button" data-original-line="${r.line}" data-past="${left}">第 ${r.line} 行 ${I('open',12)}</button><button data-note-line="${r.line}" data-past="${left}">${I('message',13)} 说这段</button><p>${inner}</p></div>`
}
export async function comparePages(stage,model){
  const {piece,asset,before,valid,jump}=model
  const now=await fullSection(piece,asset,{section:model.section||'first'})
  const contents=await apage(piece,before)
  const section=contents.toc.find(x=>x.title===now.section.title||x.chapter&&x.chapter===now.section.chapter)?.id||
    contents.toc.find(x=>x.role===now.section.role)?.id||'first'
  const past=await fullSection(piece,before,{section})
  if(!valid())return
  const rows=alignParagraphs(past.section.blocks,now.section.blocks)
  if(!rows)throw Error('这一节较长，请选择短一点的章节来对照。')
  const changed=rows.filter(r=>r.change)
  const ended=past.section.nextOffset!=null||now.section.nextOffset!=null
  const show=all=>{
    const visible=all?rows:changed
    stage.innerHTML=`<div class="text-comparison"><div class="diff-controls"><span>${H(now.section.title)} · ${ended?'本页 ':''}${changed.length} 处差异</span><button class="flat-action" data-show-all>${all?'只看改动':'连同上下文'}</button></div>
      <div class="diff-body" tabindex="0" aria-label="对照原文"><div class="diff-subhead">${[past,now].map(p=>`<b>${H(p.section.title)}${p.verification?`<br><small>${H(p.verification)}</small>`:''}</b>`).join('')}</div>
      ${visible.map(({was,now:next,change})=>{
        const [a,b]=change==='edit'?changedText(was.text,next.text):[]
        return `<article class="changed-row ${change||''}">${cellHtml(was,a,true)}${cellHtml(next,b,false)}</article>`
      }).join('')}
      ${!changed.length?'<p class="folio-no">这两节正文逐段一致。</p>':''}${ended?'<p class="folio-no">为避免长时间等待，仅比较前约 630 段。后续请回原文查阅。</p>':''}
      </div></div>`
    stage.querySelector('[data-show-all]').onclick=()=>show(!all)
    for(const b of stage.querySelectorAll('[data-note-line]'))b.onclick=()=>{
      const source=b.dataset.past==='true'?before:asset
      model.comment({line:+b.dataset.noteLine},b.parentElement.querySelector('p').textContent,source)
    }
    for(const b of stage.querySelectorAll('[data-original-line]'))b.onclick=()=>jump(b.dataset.past==='true'?before.id:asset.id,{line:+b.dataset.originalLine})
  }
  show(false)
  return ()=>{}
}
export async function mountPages(stage,model){
  const {piece,asset,edition,valid,jump,store,comment,setAnchor,anchor,link,showNotes}=model
  const parts=await apage(piece,asset,anchor?.line?{line:anchor.line,limit:1}:{})
  const toc=parts.toc||[]
  if(!parts.supported||!toc.length)throw Error('正文暂时无法读取，查看版本说明里的原件位置。')
  const first=toc.find(e=>e.role==='chapter'||e.role==='overview')||toc[0]
  const initial=toc.find(e=>e.id===(parts.section?.id||anchor?.section))||first
  if(!valid())return
  const book=piece.type==='book',report=piece.type==='report'
  const type=book?'prose':report?'research':'prose'
  const key=book?'novel':'papers'
  const font=Number(localStorage.getItem('glow.font.'+key))
  const fontSize=Math.min(Math.max(font|| (book?19:17),15),27)
  const tools=fmt(parts.metadata||{})
  const headers=`<div class="reader-bar"><button type="button" data-open-chapters>${I('contents',17)}<span>目录</span> ${toc.length>1?'· '+toc.length:''}</button>
    <button type="button" data-previous aria-label="上一节">${I('prev',16)}</button>
    <button data-current-heading aria-label="打开目录"></button><button type="button" aria-label="下一节" data-next>${I('next',16)}</button>
    <div class="reader-appearance"><button aria-label="缩小字号" data-size="-1">A−</button><button aria-label="放大字号" data-size="1">A+</button><button aria-label="在这份正文中查找" data-find-in>${I('search',17)}</button></div></div>`
  stage.innerHTML=`<section class="book-reader ${type}">${headers}<aside class="contents-panel" hidden>
      <div class="within-search">${I('search',17)}<input type="search" placeholder="在这份正文中查找" aria-label="在这份正文中查找"><button data-hide aria-label="收起目录">${I('x')}</button></div><div class="contents-list"></div>
    </aside><div class="reading-scroll" tabindex="0" aria-label="作品正文"><article class="page-leaf"></article></div><div class="reading-foot"><span></span><button data-quote>${I('message',15)} 对这段说</button></div><button class="quote-pop" hidden>${I('message',15)} 就这句说</button></section>`
  const $=s=>stage.querySelector(s)
  const doc=$('.book-reader'),scroller=$('.reading-scroll'),body=$('.page-leaf'),foot=$('.reading-foot span')
  const panel=$('.contents-panel'),input=$('.within-search input'),list=$('.contents-list')
  let current=initial,blocks=[],nextOffset=null,sequence=0,timer,scrollTimer,ready=false,loading=false,phrase=null,searchTick=0
  let size=fontSize,focusedIndex=-1,lastPosition='',verified=false
  doc.style.setProperty('--read-font',size+'px')
  const topic=()=>toc.findIndex(s=>s.id===current.id)
  function updateFont(delta){
    size=Math.min(27,Math.max(15,size+delta))
    localStorage.setItem('glow.font.'+key,size)
    doc.style.setProperty('--read-font',size+'px')
    document.querySelectorAll('[data-size]').forEach(b=>{b.disabled=+b.dataset.size<0?size===15:size===27})
  }
  const at=index=>({section:current.id,offset:index})
  function position(index,force=false){
    if(!blocks[index])return
    focusedIndex=index
    setAnchor(at(index),current.title+' · 第 '+blocks[index].line+' 行')
    const value=current.id+':'+index
    foot.textContent=(book&&current.role==='chapter'?'本章':'本节')+'　'+(index+1)+' / '+current.count+' 段'
    if(value===lastPosition&&!force)return
    lastPosition=value
    store(at(index))
  }
  function highlight(index){
    body.querySelectorAll('.marked-line').forEach(n=>n.classList.remove('marked-line'))
    const p=body.querySelector('[data-para="'+index+'"]')
    if(!p)return
    p.classList.add('marked-line')
    position(index)
  }
  function reveal(index,focus=true){
    const p=body.querySelector('[data-para="'+index+'"]')
    if(p&&index>0)scroller.scrollTop+=p.getBoundingClientRect().top-scroller.getBoundingClientRect().top-50
    else scroller.scrollTop=0
    if(focus)highlight(index);else position(index)
  }
  const jumpTo=(section,offset=0,exact=false)=>load(section,offset,exact).catch(e=>toast(errorText(e)))
  const selectList=(matches)=>{
    if(matches){
      list.innerHTML=matches.length?matches.map((m,i)=>`<button data-hit="${i}"><b>${H(m.title)}</b><span>${H(m.text)}</span></button>`).join(''):'<p class="folio-no">没找到这段文字。</p>'
      list.querySelectorAll('[data-hit]').forEach(b=>b.onclick=()=>{
        const hit=matches[Number(b.dataset.hit)]
        jumpTo(toc.find(t=>t.id===hit.section),hit.offset,true)
      })
    }else{
      list.innerHTML=toc.map((t,i)=>`<button data-chapter="${i}" ${t.id===current.id?'aria-current="page"':''}>${t.role==='appendix'?'附记　':''}${H(t.title)} ${t.id===current.id?I('check',16):''}</button>`).join('')
      list.querySelectorAll('[data-chapter]').forEach(b=>b.onclick=()=>jumpTo(toc[+b.dataset.chapter]))
    }
  }
  function openList(find=false){
    panel.hidden=!panel.hidden&&!find
    if(!panel.hidden){
      input.value='';selectList()
      if(find)input.focus()
      else{
        const active=list.querySelector('[aria-current]')
        if(active)list.scrollTop=active.offsetTop-list.clientHeight/2
      }
    }
  }
  function sideLinks(block,index){
    const inbound=piece.links.filter(x=>x.from.asset===asset.id&&x.from.section===current.id&&x.from.offset===index)
    const comments=piece.comments.filter(c=>c.asset===asset.id&&c.anchor.section===current.id&&c.anchor.offset===index&&c.status!=='resolved')
    return inbound.map(r=>`<button class="foot-link" data-jump="${piece.links.indexOf(r)}">${I('link',15)}${H(r.to.title)} ${I('right',15)}</button>`).join('')+(comments.length?`<button class="foot-link" data-remark="${comments[0].id}">${I('message',15)} ${comments.length} 条意见</button>`:'')
  }
  function append(rows){
    const base=blocks.length
    blocks.push(...rows)
    body.insertAdjacentHTML('beforeend',rows.map((b,i)=>text(b,base+i)+sideLinks(b,base+i)).join(''))
  }
  function appendBottom(){
    const following=toc[topic()+1]
    const sign=following&&isBody(following)?'接着读　'+following.title:following?'查看附记':''
    const review=book&&edition.state==='accepted'&&piece.versions.find(v=>v.state==='review'&&v.date>edition.date)
    const cross=piece.links.find(x=>x.from.asset===asset.id&&x.from.section===current.id&&x.to.piece!==piece.id&&x.to.heading)
    body.insertAdjacentHTML('beforeend',`<div class="reading-next">${review?`<button class="primary" data-go-draft>${H(review.title)} ${I('right',16)}</button>`:''}
    ${cross?`<button class="primary" data-jump="${piece.links.indexOf(cross)}">${H(cross.to.title)} ${I('right',16)}</button>`:''}
    ${following?`<button class="flat-action" data-go-next>${H(sign)} ${I('right',16)}</button>`:''}</div>`)
    if(review)$('[data-go-draft]').onclick=()=>jump(review.assets[0].id)
    if(following)$('[data-go-next]').onclick=()=>jumpTo(following)
  }
  async function page(seq){
    if(loading||nextOffset==null)return
    loading=true
    try{
      const reply=await apage(piece,asset,{section:current.id,offset:nextOffset,compact:true})
      if(seq!==sequence||!valid())return
      if(reply.verification&&!verified){
        body.insertAdjacentHTML('afterbegin',`<p class="article-imprint">${H(reply.verification)}</p>`)
        verified=true
      }
      append(reply.section.blocks)
      nextOffset=reply.section.nextOffset
      if(nextOffset==null)appendBottom()
    }finally{if(seq===sequence)loading=false}
  }
  async function load(part,index=0,exact=false){
    if(!part||!valid())return
    const seq=++sequence
    ready=false;panel.hidden=true;current=part;blocks=[];loading=false;nextOffset=0;verified=false
    phrase=null;$('.quote-pop').hidden=true
    $('[data-current-heading]').textContent=part.title
    $('[data-previous]').disabled=topic()===0
    $('[data-next]').disabled=topic()>=toc.length-1
    body.innerHTML=`<h2>${H(part.title)}</h2>${tools?`<p class="article-imprint">${H(tools)}</p>`:''}`
    await page(seq)
    while(valid()&&seq===sequence&&nextOffset!=null&&index>=blocks.length)await page(seq)
    if(!valid()||seq!==sequence)return
    if(index>0&&document.fonts){await document.fonts.ready;if(!valid()||seq!==sequence)return}
    scroller.scrollTop=0;focusedIndex=-1;lastPosition=''
    reveal(Math.max(0,Math.min(index,blocks.length-1)),exact)
    ready=true
  }
  const note=()=>{
    const selected=phrase
    phrase=null;$('.quote-pop').hidden=true
    if(selected)comment({...at(selected.index),selection:selected.text},selected.text)
    else if(focusedIndex>=0)comment(at(focusedIndex),blocks[focusedIndex].text)
  }
  doc.querySelectorAll('[data-size]').forEach(b=>b.onclick=()=>updateFont(+b.dataset.size))
  $('[data-open-chapters]').onclick=()=>openList()
  $('[data-current-heading]').onclick=()=>openList()
  $('[data-find-in]').onclick=()=>openList(true)
  $('[data-previous]').onclick=()=>jumpTo(toc[topic()-1])
  $('[data-next]').onclick=()=>jumpTo(toc[topic()+1])
  $('[data-quote]').onclick=note;$('.quote-pop').onclick=note
  $('[data-hide]').onclick=()=>{panel.hidden=true}
  input.oninput=()=>{
    const q=input.value.trim(),seq=++searchTick
    clearTimeout(timer)
    if(!q){selectList();return}
    timer=setTimeout(async()=>{
      try{
        const results=await apage(piece,asset,{query:q})
        if(valid()&&seq===searchTick)selectList(results.hits||[])
      }catch(e){toast(errorText(e))}
    },175)
  }
  body.onclick=e=>{
    const b=e.target.closest('button')
    if(b?.dataset.jump!=null)return link(piece.links[+b.dataset.jump])
    if(b?.dataset.remark)return showNotes()
    const n=e.target.closest('[data-para]')
    if(!n)return
    highlight(Number(n.dataset.para))
    const selection=window.getSelection(),quoted=selection?.toString()?.trim()||''
    const text=blocks[focusedIndex].text
    if(quoted&&quoted.length<=130&&text.includes(quoted)){
      phrase={index:focusedIndex,text:quoted}
      const bounds=doc.getBoundingClientRect(),rect=selection.getRangeAt(0).getBoundingClientRect()
      const pop=$('.quote-pop');pop.hidden=false
      pop.style.left=Math.min(bounds.width-130,Math.max(6,rect.x-bounds.x))+'px'
      pop.style.top=Math.max(48,rect.y-bounds.y-48)+'px'
    }else{phrase=null;$('.quote-pop').hidden=true}
  }
  scroller.onscroll=()=>{
    if(!ready||!valid())return
    $('.quote-pop').hidden=true;phrase=null
    if(nextOffset!=null&&scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<700)
      page(sequence).catch(e=>toast(errorText(e)))
    clearTimeout(scrollTimer)
    scrollTimer=setTimeout(()=>{
      if(!valid()||!ready)return
      const nodes=body.querySelectorAll('[data-para]'),target=scroller.getBoundingClientRect().top+65
      let lo=0,hi=nodes.length
      while(lo<hi){const mid=(lo+hi)>>1;if(nodes[mid].getBoundingClientRect().bottom<=target)lo=mid+1;else hi=mid}
      if(nodes.length)position(Math.min(lo,nodes.length-1))
    },290)
  }
  const keydown=e=>{
    if(e.key==='Escape'&&!panel.hidden){e.stopPropagation();panel.hidden=true}
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'){e.preventDefault();openList(true)}
  }
  stage.addEventListener('keydown',keydown)
  await load(initial,parts.section?.offset??anchor?.offset??0,!!(anchor?.line||anchor?.selection))
  return ()=>{clearTimeout(timer);clearTimeout(scrollTimer);stage.removeEventListener('keydown',keydown)}
}
