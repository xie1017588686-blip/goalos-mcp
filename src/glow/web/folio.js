import {H,I,call,toast,errorText,el} from './pieces.js'

export const typeName={character:'角色',scene:'场景',book:'小说',film:'影片',model:'模型',art:'画作',software:'软件',audio:'音频',collection:'作品',report:'研究'}
export const stateName={accepted:'已采用',current:'现行',prior:'早期版本',replay:'离线回放',draft:'试作',retired:'已退役',review:'待审'}
const actionName={character:'看定妆原画',scene:'查看场景',film:'播放影片',model:'转动模型',book:'开始阅读',report:'读研报',audio:'开始播放'}
const coverTitle=s=>String(s).replace(/^[《「](.+?)[》」]/,'$1 ')
export const localDate=s=>new Date(new Date(s).getTime()+28800000).toISOString().slice(0,10)
export const md=s=>{const date=localDate(s);return Number(date.slice(5,7))+' 月 '+Number(date.slice(8,10))+' 日'}
export const shortDate=s=>localDate(s).slice(5).replace('-','.')
const cache=new Map()
export async function media(items){
  const key=q=>[q.piece,q.asset,q.frame,q.quality].join('/')
  const exists=q=>cache.has(key(q))&&cache.get(key(q)).until>Date.now()
  const missing=[...new Map(items.filter(q=>!exists(q)).map(q=>[key(q),q])).values()]
  for(let i=0;i<missing.length;i+=80){
    const page=missing.slice(i,i+80)
    const result=await call('tickets',{items:page})
    result.items.forEach((p,i)=>cache.set(key(page[i]),{url:p.url,until:Date.now()+3300000}))
  }
  if(cache.size>950)for(const k of [...cache.keys()].slice(0,180))if(!items.some(q=>key(q)===k))cache.delete(k)
  return items.map(q=>cache.get(key(q)).url)
}
export const ticket=async(piece,asset,frame)=>(await media([{piece,asset,frame}]))[0]
export function img(piece,asset,alt,cl='',frame,priority=false){
  return `<img class="${cl}" alt="${H(alt)}" data-original="${H(asset)}" data-project="${H(piece)}" ${frame==null?'':'data-angle="'+Number(frame)+'"'} decoding="async" ${priority?'fetchpriority="high"':'loading="lazy"'}>`
}
export async function loadPictures(container){
  const list=[...container.querySelectorAll('img[data-original]:not([src])')]
  if(!list.length)return
  const jobs=list.map(im=>({piece:im.dataset.project,asset:im.dataset.original,quality:im.fetchPriority==='high'?'cover':'mini',...(im.dataset.angle!=null&&{frame:Number(im.dataset.angle)})}))
  const set=(im,url)=>{
    im.onerror=()=>{im.classList.add('missing-art');im.alt='这份预览已变化，请核对原件'}
    if(url)im.src=url
    else im.onerror()
  }
  try{
    const urls=await media(jobs)
    list.forEach((im,i)=>set(im,urls[i]))
  }catch{
    await Promise.all(jobs.map(async(it,i)=>set(list[i],await ticket(it.piece,it.asset,it.frame).catch(()=>null))))
  }
}
export function openMeta(d){
  return {piece:d.piece,version:d.edition||'',asset:d.asset||'',compare:d.compare==='true',resume:d.resume==='true',
    ...(d.line&&{line:Number(d.line)}),...(d.frame&&{frame:Number(d.frame)})}
}
const card=(p,opt={})=>{
  const isBook=p.type==='book',report=p.type==='report'
  const date=p.asOf
  const version=opt.edition
  const visual=version?version.cover:p.cover
  const last=(!opt.noResume||isBook)&&!version&&!p.newEdition&&p.last
  const title=version?version.title:p.title
  const side=version?stateName[version.state]:p.newEdition?'新收录 · '+(p.editions.find(v=>v.id===p.newEdition)?.title||p.label):
    last?.anchor?.heading?'读到 '+last.anchor.heading:
    p.attention?p.attention.count+' 条意见待看':
    isBook?p.subtitle:report?p.label:p.type==='model'?'旋转查看 · '+p.label:p.subtitle||p.label
  const art=visual?img(p.id,visual,title,p.type==='model'?'portrait':''):
    (version?.turntable||p.turntable)?img(p.id,version?.turntable||p.turntable,title,'turn-poster',0):''
  const reportName=version?.title||p.heading||p.title
  let preview=art
  if(!art&&isBook){
    const name=p.title.match(/《(.+?)》/u)?.[1]||p.title
    preview=`<span class="book-jacket"><span class="bound-mark">${I('book',20)}</span><span class="spine-title">${H(name)}</span><span class="leaf-title">${H((version?.title||p.heading||p.label).replace(/^第\s*(\d+)\s*章\s*[· ]*/,'第 $1 章　'))}</span></span>`
  }else if(!art&&report){
    preview=`<span class="report-jacket"><span><b>${H(p.project)}</b><time>${localDate(version?.date||date).replaceAll('-',' / ')}</time></span><strong>${H(reportName)}</strong><span>${H(p.state==='replay'?'收盘回看':p.metadata?.groups?p.metadata.groups+' 组联动　'+p.metadata.industries+' 个行业':'研究记录')}${I('up',20)}</span></span>`
  }else if(!art){
    preview=`<span class="folio-text">${H(version?.excerpt||p.excerpt||p.summary||title)}</span>`
  }
  return `<button type="button" class="folio-card type-${H(p.type)} ${p.state==='replay'?'replay':''}" data-piece="${p.id}" ${version?'data-edition="'+version.id+'"':p.newEdition?'data-edition="'+p.newEdition+'"':last?'data-resume="true"':''}>
    <span class="folio-print">${preview}${p.type==='model'&&!version&&p.turntable?' <span class="print-icon">'+I('rotate',20)+'</span>':''}</span>
    <span class="folio-by"><span><b>${H(title)}</b>${side?'<small>'+H(side)+'</small>':''}${!version&&isBook&&last?.anchor?.heading&&p.subtitle?'<small>'+H(p.subtitle)+'</small>':''}</span>${opt.hideType?'':`<small>${H(typeName[p.type])}</small>`}</span>
  </button>`
}
const order=(list,hero)=>{
  const rest=list.filter(x=>x.id!==hero?.id)
  const newest=rest.filter(x=>x.type==='report').sort((a,b)=>b.updated.localeCompare(a.updated))[0]
  const recent=rest.filter(r=>r.last&&(r.type!=='report'||r===newest)).sort((a,b)=>b.last.visited.localeCompare(a.last.visited))
  const types=new Set(),line=[]
  for(const item of [...recent.slice(0,1),...rest]){
    const w=item.type==='report'?newest:item
    if(types.has(w.type))continue
    line.push(w);types.add(w.type)
  }
  return [...line,...rest.filter(w=>!line.includes(w))]
}
const heroMarkup=(p,list,index)=>{
  const lines=p.passage
  const quote=lines?.text&&lines.text.length<=84?lines:null
  const opened=p.newEdition?undefined:p.last
  const visual=p.cover?img(p.id,p.cover,p.title,'',undefined,true):''
  const dest=p.newEdition?'data-edition="'+p.newEdition+'"':opened?'data-resume="true"':''
  const caption=opened?.anchor?.heading?'接着读 · '+opened.anchor.heading:p.subtitle||p.label
  return `<div class="front-art">
    <button class="front-image" aria-label="放大查看${H(p.title)}" data-piece="${p.id}" data-asset="${H(p.cover)}">${visual}<span class="zoom-icon">${I('expand',18)}</span></button>
    </div><div class="front-copy">
    <div class="front-story">
      <h1 class="${p.title.length>7?'full-title':''}">${H(coverTitle(p.title))}</h1>
      <p class="front-caption">${H(caption)}</p>
      ${quote?`<button class="quoted-line" data-piece="${quote.piece}" data-asset="${quote.asset}" data-line="${quote.line}"><span>“${H(quote.text)}”</span><small>${I('book',15)} ${H(quote.book)} · ${H(quote.heading?.split(/\s+/u)[0])} ${I('open',13)}</small></button>`:`<p class="front-summary">${H(p.summary||p.excerpt)}</p>`}
      <div class="front-actions">
        <button class="primary" data-piece="${p.id}" ${dest}>${p.newEdition?'查看新稿':opened?'接着看':H(actionName[p.type]||'打开作品')} ${I('right',17)}</button>
        ${p.versions>1?`<button class="flat-action" data-piece="${p.id}" data-compare="true">${I('compare',17)} 对照版本</button>`:`<button class="flat-action" data-piece="${p.id}" data-asset="${p.cover}">${I('expand',16)} 看大图</button>`}
      </div>
    </div>
    ${list.length>1?`<div class="front-switch"><div class="frame-mini">${list.map((m,j)=>`<button data-slide="${j}" aria-pressed="${j===index}" aria-label="展示${H(m.title)}">${img(m.id,m.cover,'')}</button>`).join('')}</div><div class="frame-step">
    <button class="icon" data-step="-1" aria-label="上一幅">${I('prev',19)}</button><button class="icon" data-step="1" aria-label="下一幅">${I('next',19)}</button></div></div>`:''}
  </div>`
}
export async function listPieces(){
  const items=[]
  let offset=0
  do{
    const result=await call('portfolio',{offset,limit:100})
    items.push(...result.items);offset=result.nextOffset
  }while(offset!=null)
  return items
}
let feature=0
function featurePage(main,items){
  const visuals=items.filter(p=>p.cover)
  const heroes=order(visuals).slice(0,4)
  feature=feature<heroes.length?feature:0
  const p=heroes[feature]
  const shelf=order(items,p)
  const arc=items.find(x=>x.journey)
  main.innerHTML=`<div class="front-collection">${p?`<section class="folio-cover kind-${p.type}" aria-label="作品特写">${heroMarkup(p,heroes,feature)}</section>`:''}
    ${shelf.length?`<section class="shelf"><div class="shelf-heading"><h2>${shelf.some(w=>w.last)?'接着看':'作品选集'}</h2><button data-go="collection">全部作品 ${I('right',16)}</button></div>
      <div class="shelf-items">${shelf.slice(0,4).map(w=>card(w)).join('')}</div>
    </section>`:''}
    <section class="other-scenes"><div class="shelf-heading"><h2>原文与镜头</h2><button data-go="chronicle">按时间回看 ${I('right',16)}</button></div>${arc?`<button class="read-sequence" data-story="${arc.id}"><span>${I('play',17)} ${H(arc.journey.title)}</span><span>跟着 ${arc.journey.count} 个镜头读原文 ${I('right',17)}</span></button>`:''}<div class="origin-list"></div></section></div>`
  const update=i=>{
    feature=(i+heroes.length)%heroes.length
    const active=document.activeElement?.dataset
    const nextSelector=active?.step?'[data-step="'+active.step+'"]':'[data-slide="'+feature+'"]'
    const front=main.querySelector('.folio-cover'),sel=heroes[feature]
    front.className='folio-cover kind-'+sel.type
    front.innerHTML=heroMarkup(sel,heroes,feature)
    const line=main.querySelector('.shelf-items')
    if(line)line.innerHTML=order(items,sel).slice(0,4).map(w=>card(w)).join('')
    front.querySelector(nextSelector)?.focus({preventScroll:true})
    loadPictures(main)
  }
  const onClick=e=>{
    const d=e.target.closest('button')?.dataset
    if(d?.slide!=null)update(Number(d.slide))
    if(d?.step)update(feature+Number(d.step))
  }
  main.addEventListener('click',onClick)
  const origins=items.filter(w=>w.cover&&w.passage?.text&&w.type!=='model').slice(0,4)
  if(!origins.length&&!arc)main.querySelector('.other-scenes').remove()
  else main.querySelector('.origin-list').innerHTML=origins.map(w=>`<article class="origin"><button data-piece="${w.id}" data-asset="${w.cover}">${img(w.id,w.cover,w.title)}</button><div><button data-piece="${w.passage.piece}" data-asset="${w.passage.asset}" data-line="${w.passage.line}">${H(w.passage.text)}</button><span>${H(w.passage.heading)} ${I('right',14)} ${H(w.title)}</span></div></article>`).join('')
  return ()=>main.removeEventListener('click',onClick)
}
export function collectionPage(main,items,query){
  const options=[...new Set(items.map(p=>p.type))]
  main.innerHTML=`<section class="full-shelf">
    <div class="shelf-title"><h1>全部作品</h1><label class="folio-query">${I('search',17)}<input type="search" aria-label="搜索作品" placeholder="作品、项目或章节" value="${H(query||'')}"></label></div>
    <div class="shelf-filters"><button aria-pressed="true" data-filter="">全部</button>${options.map(t=>`<button aria-pressed="false" data-filter="${t}">${H(typeName[t])}</button>`).join('')}<button aria-pressed="false" data-filter="attention">有意见</button></div>
    <div class="deeper-search" hidden><span>还可以在这里找</span><button data-full-text>搜正文</button><button data-cmd="notesearch">查工作记录 ${I('right',14)}</button></div>
    <div class="found-text" hidden aria-live="polite"></div><div class="shelf-items" aria-live="polite"></div></section>`
  const input=main.querySelector('input'),grid=main.querySelector('.shelf-items')
  const searchRow=main.querySelector('.deeper-search'),found=main.querySelector('.found-text')
  let stamp=0
  async function openText(offset=0){
    const word=input.value.trim()
    if(!word||!main.isConnected)return
    const request=++stamp
    const type=main.querySelector('[data-filter][aria-pressed=true]').dataset.filter
    const btn=searchRow.querySelector('[data-full-text]')
    btn.textContent='正在翻阅…';btn.disabled=true
    try{
      const result=await call('portfolio',{inText:true,query:word,offset,...(type&&type!=='attention'&&{type})})
      if(request!==stamp||input.value.trim()!==word||!searchRow.isConnected)return
      found.querySelectorAll('[data-continue]').forEach(b=>b.remove())
      if(!offset)found.innerHTML='<h2>正文里找到的</h2>'
      for(const group of result.items){
        found.insertAdjacentHTML('beforeend',`<article class="paper-result"><h3>${H(group.title)} <small>${H(group.edition)} · ${H(stateName[group.state])}</small></h3>
        ${group.verification?`<small>${H(group.verification)}</small>`:''}
        ${group.matches.map(m=>`<button data-piece="${group.piece}" data-asset="${group.asset}" data-line="${m.line}"><span>${H(m.title)}</span><span>${H(m.text)}</span>${I('next',15)}</button>`).join('')}</article>`)
      }
      if(!found.querySelector('article')&&!result.nextOffset)found.insertAdjacentHTML('beforeend','<p class="folio-no">已收录的正文里没找到这句话。</p>')
      if(result.unchecked.length)found.insertAdjacentHTML('beforeend',`<p class="folio-no">${result.unchecked.length} 份原件的版本需要重新核对，未加入此次检索。</p>`)
      if(result.nextOffset){
        found.insertAdjacentHTML('beforeend','<button data-continue class="soft">继续查后面的作品</button>')
        found.querySelector('[data-continue]').onclick=()=>openText(result.nextOffset)
      }
      found.hidden=false
      if(!offset)found.scrollIntoView({block:'nearest'})
    }catch(e){toast(errorText(e))}
    finally{btn.textContent='搜正文';btn.disabled=false}
  }
  searchRow.querySelector('[data-full-text]').onclick=()=>openText()
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();openText()}}
  const draw=()=>{
    stamp++;found.hidden=true;searchRow.hidden=!input.value.trim()
    const type=main.querySelector('[data-filter][aria-pressed=true]').dataset.filter
    const q=input.value.toLowerCase().trim()
    const visible=items.filter(p=>(!type||(type==='attention'?p.attention:p.type===type))&&
      [p.title,p.subtitle,p.project,p.heading,p.summary,p.excerpt,...p.editions.map(v=>v.title)].some(x=>x?.toLowerCase().includes(q)))
    grid.innerHTML=visible.length?visible.map(p=>card(p,{noResume:true})).join(''):'<p class="folio-no">这里暂时没有符合条件的作品。</p>'
    loadPictures(grid)
  }
  main.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{
    main.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(b===x)));draw()
  })
  input.oninput=draw
  draw()
  if(query!=null){input.focus({preventScroll:true});input.select()}
}
function chronicle(main,items){
  const all=items.flatMap(p=>p.editions.map(v=>({p,v,date:localDate(v.date)}))).sort((a,b)=>b.v.date.localeCompare(a.v.date))
  if(!all.length){emptyGallery(main);return}
  const dates=[...new Set(all.map(a=>a.date))].reverse()
  main.innerHTML=`<div class="yearbook"><div class="shelf-title"><h1>时光</h1><button data-go="collection">全部作品 ${I('right',16)}</button></div>
    <div class="time-scrub"><div class="time-name"><button class="icon" aria-label="前一个日期">${I('prev')}</button><output></output><button class="icon" aria-label="后一个日期">${I('next')}</button></div><div class="time-line"><input aria-label="回到作品日期" type="range" min="0" max="${dates.length-1}" value="${dates.length-1}" step="1"><div>${dates.map((d,i)=>`<button data-when="${i}">${d.slice(5).replace('-','.')}</button>`).join('')}</div></div><span class="time-count"></span></div>
    <div class="month-stack"></div><p class="folio-no">日期按选集中可核对的版本和回迁时间排列。作品早于登记，文件时间也可能晚于创作。</p></div>`
  const slider=main.querySelector('input'),out=main.querySelector('output'),grid=main.querySelector('.month-stack')
  const [prev,next]=main.querySelectorAll('.time-name button')
  const draw=()=>{
    const max=Number(slider.value),day=dates[max],past=all.filter(x=>x.date<=day)
    prev.disabled=max===0;next.disabled=max===dates.length-1
    out.textContent=day.replaceAll('-',' / ')
    main.querySelector('.time-count').textContent=new Set(past.map(x=>x.p.id)).size+' 件作品，'+past.length+' 次留版'
    main.querySelectorAll('[data-when]').forEach(x=>x.setAttribute('aria-pressed',String(+x.dataset.when===max)))
    const groups=Map.groupBy(past,x=>x.date.slice(0,7))
    grid.innerHTML=[...groups].map(([month,group])=>`<section class="folio-month"><div class="month-name"><h2>${Number(month.slice(-2))} 月</h2><b>${month.slice(0,4)}</b></div>
      <div>${[...Map.groupBy(group,r=>r.date)].map(([date,list])=>`<div class="folio-day"><time>${Number(date.slice(-2))} 日</time><div class="day-cards">${list.map(({p,v})=>card(p,{edition:v,hideType:true})).join('')}</div></div>`).join('')}</div>
    </section>`).join('')
    loadPictures(grid)
  }
  slider.oninput=draw
  prev.onclick=()=>{slider.stepDown();draw()};next.onclick=()=>{slider.stepUp();draw()}
  main.querySelectorAll('[data-when]').forEach(x=>x.onclick=()=>{slider.value=x.dataset.when;draw()})
  draw()
}
function emptyGallery(main){
  main.innerHTML=`<section class="empty-studio">${I('book',45)}<h1>从一件作品开始</h1><p>把想接着读的文章、想比较的图或一段试片放在这里。</p><div class="actions"><button class="primary" data-cmd="publish">${I('add')} 收录作品</button><button class="flat-action" data-go="library">浏览项目 ${I('right')}</button></div></section>`
}
export async function mountFolio(main,{route,param,isCurrent}){
  const items=await listPieces()
  if(!isCurrent())return
  let cleanup
  if(!items.length)emptyGallery(main)
  else if(route==='chronicle')chronicle(main,items)
  else if(route==='collection')collectionPage(main,items,param?.query)
  else cleanup=featurePage(main,items)
  await loadPictures(main)
  return cleanup
}
