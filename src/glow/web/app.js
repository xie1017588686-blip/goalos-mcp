import {mountSequence} from './sequence.js'
import {mountFolio,openMeta} from './folio.js'
import {mountViewer,addPiece} from './viewer.js'
import {H,I,el,call,time,short,stamp,kinds,glyph,semantic,semanticGlyph,origins,stateLabel,selection,action,toast,workButton,row,empty,errorText,copy} from './pieces.js'
import {terrain} from './horizon.js'
import {mountAtlas} from './atlas.js'
import {dialogs} from './dialogs.js'

const main=el('main'), topBar=el('top')
const routes={home:'工作台',sequence:'原文与镜头',collection:'全部作品',piece:'作品详情',chronicle:'时光',memory:'工作记录',library:'项目',time:'时间线',map:'地图',methods:'方法'}
const pages={...routes,settings:'设置',work:'工作',search:'检索'}
let data,route='home',param,scope='',filter='',at='',knownMode=false,heroIdx=0,viewSeq=0,cleanup,observer,scopeQuery=''
let events=[],more,displayed='',loading=false,readingPoint=''
const get=id=>data.works.find(w=>w.id===id)
const titles=()=>Object.fromEntries(data.works.filter(w=>w.present||w.count).map(w=>[w.id,short(w.title)+(w.category==='project'?'（项目）':w.project!==w.title?' · '+w.project:'')]))
const modal=dialogs({get,titles,summary:()=>data,refresh,go,openEntry:(id)=>modal.record(id,period())})
const workLabel=w=>short(w.title)
const activeWorks=()=>data.works.filter(w=>w.present||w.count)
const projects=()=>activeWorks().filter(w=>w.category==='project')
const asOf=()=>at?new Date(at+':59+08:00').toISOString():undefined
const period=()=>route==='time'&&at?{at:asOf(),...knownMode&&{known:asOf()}}:{}
const isDark=()=>data.prefs.values.theme==='night'||(data.prefs.values.theme!=='day' && (new Date().getHours()<7||new Date().getHours()>=19))
const heading=txt=>{
  const limit=innerWidth<760?12:innerWidth<1050?11:12
  const text=H(txt)
  if(txt.length<=limit||txt.length>limit*2)return text
  const i=txt.search(/[，。；、！？]/)
  return i>=4&&i<=limit&&txt.length-i>4?H(txt.slice(0,i+1))+'<br>'+H(txt.slice(i+1)):text
}
const highest=works=>[...works].sort((a,b)=>(b.last||b.touched||'').localeCompare(a.last||a.touched||''))
const fmtCount=n=>new Intl.NumberFormat('zh-CN').format(n)
const labelDate=t=>new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'long',timeZone:'Asia/Shanghai'}).format(new Date(t)).replace('星期','　星期')
const header=(title,desc,tools='')=>`<div class="pagehead"><div><h1>${H(title)}</h1>${desc?`<p>${H(desc)}</p>`:''}</div><div class="actions">${tools}</div></div>`
const localState=()=>`<button class="status" data-go="settings"><i></i>本地资料库</button>`
const pref=async(name,value)=>{
  await call('set_preference',{name,value,expected:data.prefs.versions[name]||0})
  await refresh(true)
}
function nav(){
  const mode=isDark()?'night':'day'
  if(document.documentElement.dataset.theme!==mode){
    document.documentElement.dataset.theme=mode
    window.chrome?.webview?.postMessage?.('glow:'+mode)
  }
  const active=['piece','collection','sequence'].includes(route)?'home':route==='work'?'library':['time','map','methods'].includes(route)?'memory':route
  const menus={home:'作品',chronicle:'时光',library:'项目',memory:'工作记录'}
  topBar.innerHTML=`<div class="mast"><button class="brand" data-go="home" aria-label="GlowOS 工作台"><img src="/logo.svg" alt="">GlowOS</button>
    <nav aria-label="主导航">${Object.entries(menus).map(([id,name])=>`<button data-go="${id}" ${active===id?'aria-current="page"':''}>${name}</button>`).join('')}</nav>
    <div class="tools"><button data-cmd="find" class="searchBtn" aria-label="搜索作品或记录">${I('search',17)}<span>搜索</span><kbd>Ctrl K</kbd></button>
    ${action(isDark()?'切换到日间':'切换到夜间',isDark()?'sun':'moon','data-cmd="theme"','icon')}
    ${action('设置','settings','data-go="settings"','icon')}
    ${active==='home'||active==='chronicle'?`<button class="primary" aria-label="收录作品" data-cmd="publish">${I('add',17)}<span>收录作品</span></button>`:`<button class="primary" aria-label="记一笔" data-cmd="write">${I('pen',16)}<span>记一笔</span></button>`}</div></div>`
}
function go(page,info='',push=true){
  el('toast').hidden=true
  if(!Object.hasOwn(pages,page))page='home'
  if(el('dialog').open)el('dialog').close()
  if(push){
    history.replaceState({...history.state,route,param,scroll:scrollY},'',location.pathname+location.search)
    const url=new URL(location.href);url.search=''
    if(page!=='home')url.searchParams.set('view',page)
    if(page==='sequence'&&info?.piece)url.searchParams.set('id',info.piece)
    if(page==='piece'&&info?.piece){url.searchParams.set('id',info.piece);if(info.asset)url.searchParams.set('asset',info.asset);if(info.version)url.searchParams.set('edition',info.version)}
    if(info&&page==='work')url.searchParams.set('work',info)
    history.pushState({route:page,param:info,fromGallery:['collection','chronicle','sequence','piece','home'].includes(route)},'',url)
  }
  if(page==='time'&&(route!=='time'||info)){scope=info||'';filter='';at='';knownMode=false}
  if(page==='library')scopeQuery=''
  if(page==='home'){heroIdx=0;readingPoint=''}
  route=page;param=info;nav();return render().then(()=>{if(route!==page)return;window.scrollTo(0,0);if(!main.contains(document.activeElement))main.focus({preventScroll:true})}).catch(fail)
}
function fail(e){toast(errorText(e))}
function nowView(){
  const desk=data.desk
  const focus=get(data.prefs.values.focus)
  const selected=desk.picked
  if(readingPoint){
    const index=selected.findIndex(r=>r.id===readingPoint)
    if(index>=0)heroIdx=index
    else{readingPoint='';heroIdx=0}
  }
  if(heroIdx>=selected.length)heroIdx=0
  const attention=desk.attention
  const hasOther=desk.others.length
  const ledger=desk.pivots
  const prompt=(r,i)=>`<button type="button" class="chapter" data-story="${i}" aria-pressed="${i===heroIdx}"><span>${I(r.type==='choice'?'bulb':(semanticGlyph[r.quote?.kind]||'book'),17)}</span><b>${H(r.quote?.topic||r.title)}</b></button>`
  const readingText=r=>r.kind==='interest'&&r.reading?.startsWith('认可')&&r.reading.length>3?r.reading.slice(2):r.reading||r.quote
  const note=(r)=>`<button type="button" class="reading-line reading-${r.kind}" data-entry="${r.id}"><span class="reading-label">${I(semanticGlyph[r.kind]||'note',16)} ${H(semantic[r.kind]||'记录')}</span><span><b>${H(readingText(r))}</b>${r.validity?'<small>'+H(r.validity.label)+'</small>':''}</span>${I('next',16)}</button>`
  const previous=r=>`<button type="button" class="change-line" data-trace="${r.id}"><span>${I('turn',17)}</span><span><b>${H(r.interpretation?.quote||r.title)}</b><small>${H(r.keep||r.reason||r.body)}</small></span>${I('next',16)}</button>`
  function agreements(){
    const work=selected[heroIdx]?.work||desk.work
    const topics=(desk.lenses[work]||[]).filter(x=>!['context','uncertain','question'].includes(x.kind))
    const ordered=[...topics.filter(x=>['decision','change','correction','keep','reject','hold'].includes(x.kind)),
      ...topics.filter(x=>['goal','request'].includes(x.kind)),
      ...topics.filter(x=>['example','interest','preference'].includes(x.kind))]
    const pickedGoal=ordered.find(x=>x.id===selected[heroIdx]?.quote?.id)||ordered.find(x=>x.kind==='goal')
    const pickedFirm=ordered.filter(x=>['decision','change','correction','keep','reject','hold'].includes(x.kind))
    const pause=ordered.find(x=>x.lane==='pause')
    const pickedLike=ordered.find(x=>['interest','preference'].includes(x.kind))
    const pickedExample=ordered.find(x=>x.kind==='example')
    const topLines=ordered.length?[...new Map([pause,pickedGoal,...pickedFirm,pickedLike,pickedExample,...ordered].filter(Boolean).map(r=>[r.id,r])).values()].slice(0,3):[]
    const openMore=work?`<button type="button" data-read="${work}">查看全部 ${I('right',16)}</button>`:''
    el('agreements').innerHTML=`<div class="sectionhead"><h2>${topLines.length?'这件事怎么定的':ledger.length?'改过的决定':'从这里继续'}</h2>${openMore}</div>
        <div class="reading-list">${topLines.length?topLines.map(note).join(''):ledger.length?ledger.slice(0,4).map(previous).join(''):
          selected.length?selected.slice(0,4).map(x=>row(x)).join(''):empty('记下想做的事，下次可以从这里接着看。','book')}</div>`
    const prior=main.querySelector('.decisions')
    if(prior)prior.hidden=!topLines.length
  }
  const branches=desk.others.map((r,i)=>`<button type="button" data-entry="${r.id}" class="feature-link"><span class="binding shade-${(i+1)%5}">${I(['book','layers','star','pen'][i%4],18)}</span><span><b>${H(r.title)}</b><small>${H(get(r.work)?.project||'')}　${H(short(get(r.work)?.title||''))}</small></span>${I('next',15)}</button>`).join('')
  const more=selected.length>1?`<section class="story-index" aria-label="本次要点">${selected.map(prompt).join('')}</section>`:''
  main.innerHTML=`<section class="horizon reading-scene" aria-label="工作摘要">
    <div class="drawing"><canvas aria-hidden="true"></canvas><div id="points" role="group" aria-label="选择一项变化"></div></div>
    <div id="moment" aria-live="polite"></div>
    <div class="turns">
      ${selected.length>1?`<div class="stepper">${action('上一条记录','prev','data-cmd="story-prev"','glass icon')}<span id="number"></span>${action('下一条记录','next','data-cmd="story-next"','glass icon')}</div>`:''}
      <span class="revealHint" hidden><kbd>空格</kbd> 按住看原话</span>
      <button data-go="time" class="see-all">${I('time',16)}时间线 ${I('right',15)}</button>
    </div>
    </section>${more}
    <section id="choices" class="due" hidden></section>
    ${desk.obstacles.length?`<section class="due"><h2>影响进度的事</h2>${desk.obstacles.slice(0,3).map(v=>`<button type="button" data-entry="${v.id}">${I('clock')}<span>${H(v.title)}<small>${H(v.next||v.body)}</small></span>${I('next',16)}</button>`).join('')}</section>`:''}
    ${attention.urgent.length?`<section class="due"><h2>可能影响交付</h2>${attention.urgent.map(v=>`<button type="button" data-receipts="${v.work}">${I('clock')}<span>${H(v.title)}${v.impact?'<small>'+H(v.impact)+'</small>':''}</span>${I('next',16)}</button>`).join('')}</section>`:''}
    <div class="spread">
      <section id="agreements"></section>
      <section><div class="sectionhead"><h2>${hasOther?'接着看':'常用项目'}</h2><button type="button" data-go="library">项目簿 ${I('right',16)}</button></div>
        <div class="shelf">${branches||highest(projects()).slice(0,4).map((p,i)=>`<button data-work="${p.id}" class="volume"><span class="binding shade-${i%5}">${I('book',19)}</span><span><b>${H(p.title)}</b><small>${H(highest(activeWorks().filter(w=>w.parent===p.id))[0]?.title||'打开项目')}</small></span>${I('next',16)}</button>`).join('')||empty('在项目中放入 README.md，刷新目录。','folder')}</div></section>
    </div>
    ${ledger.length?`<section class="decisions"><div class="sectionhead"><h2>改过的决定</h2><button type="button" data-go="time">看时间线 ${I('right',16)}</button></div><div class="before-after">${ledger.slice(0,3).map(previous).join('')}</div></section>`:''}`
  const h=main.querySelector('.horizon'),canvas=h.querySelector('canvas')
  let pinned=false,pressed=false
  function paint(){
    const position=selected.length>1?heroIdx/(selected.length-1):.35
    const room=terrain(canvas,data.health.records,isDark(),innerWidth<760,position)
    if(!room)return
    const {cx,cy,rad}=room
    const p=h.querySelector('#points')
    if(!p.childElementCount)p.innerHTML=selected.map((r,idx)=>`<button class="point" data-point="${idx}" aria-pressed="${idx===heroIdx}" title="${H(time(r.occurred)+' · '+r.title)}" aria-label="${H(r.title)}"><span></span><time>${H(r.quote?.topic||stamp(r.occurred))}</time></button>`).join('')
    p.querySelectorAll('button').forEach((b,idx)=>{
      const angle=(selected.length<=1?-90:-32-116*idx/(selected.length-1))*Math.PI/180
      b.style.left=(cx+Math.cos(angle)*rad*.86)+'px'
      b.style.top=(cy+Math.sin(angle)*rad*.86)+'px'
      b.setAttribute('aria-pressed',String(idx===heroIdx))
    })
  }
  function select(){
    const r=selected[heroIdx],w=get(r?.work)||focus||highest(projects())[0]||get('inbox')
    const q=r?.quote,reveal=q&&(pressed||pinned)
    const readingTitle=r?.type==='choice'?'需要你决定':r?.type==='result'?'这次交付':'查看来由'
    const body=r?.body||r?.reason||r?.next||''
    const detail=r?.document?`data-doc="${H(r.document)}" data-id="${H(r.work)}" data-section="${H(r.title)}"`:`data-entry="${r?.id}"`
    const curated=r&&['result','choice','change'].includes(r.type)&&r.document
    const title=reveal?'你当时说':r?.title||''
    const m=el('moment')
    m.classList.toggle('quote-mode',Boolean(reveal))
    m.innerHTML=r?`
      <h1 class="${title.length>16?'long':''}">${heading(title)}</h1>
      ${reveal?`<blockquote>${H(q.text)}</blockquote>`:`<p>${H(body)}</p>`}
      <div class="heroactions">
      ${reveal?`<button class="gold" data-entry="${q.id}">打开出处 ${I('right',17)}</button>`:
        curated?`<button class="gold" ${detail}>${r.type==='choice'?'核对方案':'打开成果'} ${I('right',17)}</button>`:
          `<button class="gold" ${r.type==='choice'||r.type==='result'?detail:'data-work="'+w.id+'"'}>${r.type==='choice'?'需要你决定':r.type==='result'?'查看成果':'继续工作'} ${I('right',17)}</button>`}
      ${q?`<button class="worklink" data-reveal="yes" aria-pressed="${!!reveal}">${I(reveal?'back':'quote',16)}<span>${reveal?'回到结果':'对照原话'}</span></button>`:''}
      ${!reveal&&(!q||r.type==='choice')&&(curated||!['choice','result'].includes(r.type))?`<button class="worklink" data-entry="${r.id}">${I('book',16)}<span>${readingTitle==='需要你决定'?'看建议':'查看来由'}</span></button>`:''}
      </div>
      <div class="sourceLine"><button class="hero-work" data-work="${w.id}">${H(workLabel(w))}</button><time>${H(time(reveal?q.time:r.occurred))}</time>${q&&!reveal&&r.type!=='choice'?`<button class="see-origin" data-entry="${r.id}">查看来由 ${I('next',13)}</button>`:''}</div>`:
      `<h1>${H(focus?w.title:'从一件事开始')}</h1><p>${focus?'现在可以为这件事留一个决定。':'在项目里找到正在做的事，或记一句下次还要用到的话。'}</p>
      <div class="heroactions"><button class="gold" data-go="library">打开项目簿 ${I('right')}</button><button class="worklink" data-cmd="write">${I('pen')}记一笔</button></div>`
    const waiting=selected.filter(x=>x.type==='choice'&&x.id!==r?.id)
    const choices=el('choices')
    choices.hidden=waiting.length===0
    choices.innerHTML=waiting.length?'<h2>需要你决定</h2>'+waiting.map(v=>`<button type="button" data-entry="${v.id}">${I('bulb')}<span>${H(v.title)}<small>${H(v.next||v.reason)}</small></span>${I('next',16)}</button>`).join(''):''
    h.querySelector('.revealHint').hidden=!q
    if(el('number')){
      el('number').textContent=String(heroIdx+1).padStart(2,'0')+' / '+String(selected.length).padStart(2,'0')
      h.querySelector('[data-cmd="story-prev"]').disabled=heroIdx===0
      h.querySelector('[data-cmd="story-next"]').disabled=heroIdx===selected.length-1
    }
    main.querySelectorAll('[data-story]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.story)===heroIdx)))
  }
  const click=e=>{
    const b=e.target.closest('button')
    if(!b||b.disabled)return
    if(b.dataset.reveal){
      const focused=b.matches(':focus-visible')
      pinned=!pinned;pressed=false;select()
      if(focused)h.querySelector('[data-reveal]')?.focus()
      return
    }
    if(b.dataset.point!=null)heroIdx=Number(b.dataset.point)
    else if(b.dataset.story!=null)heroIdx=Number(b.dataset.story)
    else if(b.dataset.cmd==='story-prev')heroIdx--
    else if(b.dataset.cmd==='story-next')heroIdx++
    else return
    pinned=pressed=false
    readingPoint=heroIdx?selected[heroIdx].id:''
    select();paint();agreements()
    const active=main.querySelector('.chapter[aria-pressed=true]')
    if(active)active.parentElement.scrollLeft=active.offsetLeft-active.parentElement.offsetLeft-(active.parentElement.clientWidth-active.offsetWidth)/2
  }
  const down=e=>{
    if(!selected[heroIdx]?.quote||e.code!=='Space'||e.altKey||e.ctrlKey||e.metaKey||e.isComposing||el('dialog').open||e.target.closest?.('button,a,input,select,textarea,[contenteditable]'))return
    e.preventDefault()
    if(!e.repeat&&!pressed){pressed=true;select()}
  }
  const up=e=>{
    if(pressed&&(e.code==='Space'||e.type==='blur')){pressed=false;select()}
  }
  main.addEventListener('click',click);window.addEventListener('keydown',down);window.addEventListener('keyup',up);window.addEventListener('blur',up)
  cleanup=()=>{main.removeEventListener('click',click);window.removeEventListener('keydown',down);window.removeEventListener('keyup',up);window.removeEventListener('blur',up)}
  select();agreements();observer=new ResizeObserver(paint);observer.observe(canvas)
}
function projectList(){
  main.innerHTML=header('项目簿',`${projects().length} 个项目，${fmtCount(data.health.counts.task||0)} 项磁盘工作。手动笔记只保存在本地资料库。`,
    action('刷新目录','refresh','data-cmd="scan"')+action('新建工作','add','data-cmd="new"','primary'))+
    `<label class="fieldsearch">${I('search')}<input id="filter" type="search" placeholder="搜索项目名、任务名或目录" value="${H(scopeQuery)}"></label><div id="list"></div>`
  function results(){
    const s=scopeQuery.toLowerCase().trim()
    const found=activeWorks().filter(w=>!s?w.category==='project'||w.category==='note'&&!w.parent:[w.title,w.project,w.folder].filter(Boolean).join(' ').toLowerCase().includes(s))
    el('list').innerHTML=s?highest(found).map(workButton).join('')||empty('没有匹配的工作，试试更短的关键词。','search'):
      `<div class="folders">${highest(found).map((w,i)=>{
        const kids=data.works.filter(x=>x.parent===w.id&&x.present)
        const rec=highest(kids)[0]
        return `<button class="folder-row" data-work="${w.id}"><span class="binding shade-${i%5}">${I(w.id==='inbox'?'pen':'book',20)}</span><span><b>${H(w.title)}</b><small>${H(rec?workLabel(rec):w.folder||'本地笔记')}</small></span><span class="total">${w.category==='project'?kids.length+' 项工作':w.count+' 条记录'}</span>${I('next',17)}</button>`
      }).join('')}</div>`
  }
  el('filter').oninput=e=>{scopeQuery=e.target.value;results()};results()
}
async function detailView(token){
  const w=get(param)
  if(!w){main.innerHTML=empty('找不到这项工作。请返回项目簿，刷新目录。');return}
  const [brief,hist,status]=await Promise.all([call('recall',{work:w.id,budget:4200}),call('timeline',{work:w.id,limit:20}),call('brief',{work:w.id,limit:4})])
  if(token!==viewSeq)return
  const kids=highest(activeWorks().filter(x=>x.parent===w.id))
  const focus=data.prefs.values.focus===w.id
  const forward=status
  const live=status.handoff
  const item=status.goal||brief.items.find(i=>!i.needsReview&&i.interpretation?.lane!=='reference'&&['progress','decision','change','review','done'].includes(i.kind))
  main.innerHTML=`<div class="crumb"><button data-go="library">项目簿</button>${w.parent?I('next',12)+`<button data-work="${w.parent}">${H(w.project)}</button>`:''}</div>`+
    header(workLabel(w),w.present?w.folder||'本地笔记':'此目录已离开工作区，保留原有记录',
    action(focus?'取消置顶':'设为当前工作','pin','data-cmd="focus"',focus?'soft picked':'soft')+action('记一笔','pen','data-cmd="write"','primary'))+
    `<div class="columns">
      <section>${item?`<article class="focusblock"><p class="over">${H(kinds[item.kind])}　${H(origins[item.origin])}</p><h2>${H(item.title)}</h2><p>${H(item.body||item.reason)}</p>${forward?.next?`<p class="nextStep"><b>下一步</b>　${H(forward.next)}</p>`:'' }<button data-entry="${item.id}" class="link">打开记录 ${I('right')}</button></article>`:''}
        ${kids.length||w.category==='project'?`<div class="sectionhead"><h2>工作</h2>${action('新建工作','add','data-cmd="new"','link')}</div><label class="fieldsearch">${I('search')}<input type="search" id="kids" placeholder="筛选工作"></label><div id="kidsList">${kids.map(workButton).join('')}</div>`:''}
        <div class="sectionhead"><h2>工作记录</h2><button data-history="${w.id}">时间线 ${I('right')}</button></div>
        ${hist.items.map(r=>row({...r,workTitle:''})).join('')||empty('暂无记录。你可以写下第一条目标或决定。')}
      </section>
      <aside>
        <h3>工作原件</h3>
        ${w.documents.map(file=>`<button class="mini" data-doc="${H(file)}" data-id="${w.id}">${I('note')}<span>${H(file)}</span>${I('next',15)}</button>`).join('')||'<p class="muted">暂时没有可预览的原件</p>'}
        ${w.folder?action('复制本地路径','copy','data-cmd="path"','link'):''}
        <h3>下次接着做</h3>
        <p class="muted">只带走当前判断、相关证据和待办。需要时沿编号查回原件。</p>
        ${action('查看接续摘要','book','data-cmd="brief"')+action('整理一句话','compose','data-cmd="compose"','link')}
        ${live&&(live.generation||live.counts.urgent||live.counts.review||live.pending)?`<h3>哪些事在等结果</h3><p class="muted">${H(live.phaseLabel)}　${live.pending?'正在等 '+live.pending+' 项工作':live.counts.review||live.counts.urgent?'有材料交回':'暂无待处理'}</p><button type="button" class="link" data-receipts="${w.id}">查看工作回传 ${I('right',16)}</button>`:''}
        ${w.scope?`<details class="technical"><summary>工作编号与兼容标识</summary><p>记忆库</p><code>${H(w.id)}</code><p>原工作台</p><code>${H(w.scope)}</code></details>`:''}
      </aside></div>`
  if(el('kids'))el('kids').oninput=e=>{el('kidsList').innerHTML=kids.filter(k=>k.title.toLowerCase().includes(e.target.value.trim().toLowerCase())).map(workButton).join('')||empty('没有匹配的工作。')}
}
async function timeView(token){
  main.innerHTML=header('时间线','按发生时间回看。可以只用当时已录入的证据，也可以纳入事后补录。',action('记一笔','pen','data-cmd="write"','primary'))+
    `<div class="filters">
    <label>工作<select id="timelineScope">${selection({'':'全部工作',...titles()},scope)}</select></label>
    <label>类型<select id="timelineKind">${selection({'':'全部类型',...kinds},filter)}</select></label>
    <details class="asof" ${at||innerWidth>759?'open':''}><summary>回到当时</summary><div><label>回到当时 · 北京时间<input type="datetime-local" id="at" value="${H(at)}"></label>
    <label class="checkfield"><input type="checkbox" id="asKnown" ${knownMode?'checked':''} ${at?'':'disabled'}>只看当时已录入</label></div></details>
    ${action('回到现在','refresh','data-cmd="reset"','link')}</div><div id="tlResult"></div>`
  const rerender=()=>{scope=el('timelineScope').value;filter=el('timelineKind').value;at=el('at').value;knownMode=!!at&&el('asKnown').checked;render().catch(fail)}
  for(const field of ['at','timelineScope','timelineKind','asKnown'])el(field).onchange=rerender
  const p=period()
  const batch=await call('timeline',{...p,kind:filter,work:scope,limit:30})
  if(token!==viewSeq)return
  events=batch.items;more=batch.before
  drawDates()
}
function drawDates(){
  let last=''
  el('tlResult').innerHTML=events.map(e=>{
    const d=time(e.occurred,true).split(' ')[0]
    const change=last!==d
    last=d
    return `<div class="daily"><span>${change?H(d):''}</span>${row(e,false)}</div>`
  }).join('')+(more?action('更早的记录','time','data-cmd="more"','soft'):'')||empty('这个范围没有记录。换个日期或放宽筛选条件。','time')
}
async function methodView(token){
  const {items}=await call('methods')
  if(viewSeq!==token)return
  main.innerHTML=header('方法','仅在需要时打开对应的方法。每次打开都会核对本地版本。',action('重新读取','refresh','data-cmd="reload"'))+
    ['工作区','内置'].map(group=>`<section class="methodgroup"><h2>${group}</h2><div>${items.filter(m=>m.group===group).map(m=>`<button data-method="${m.id}" class="methodrow"><span><b>${H(m.name)}</b><small>${H(m.description)}</small></span>${I('next')}</button>`).join('')||empty('这里还没有可用技能。')}</div></section>`).join('')
}
async function settings(token){
  const {values:v}=data.prefs,h=await call('health')
  const feed=await call('local_reports',{action:'status'})
  if(token!==viewSeq)return
  const {guide:g,connector:c,methods:m}=h.integration
  const configStatus={matched:'与接入时一致',changed:'配置有变，请核对',unknown:'无法核对',unregistered:'没有接入回执'}
  const guideStatus=g.state==='found'?(g.protocol==='aligned'?'与程序内的接续规则相符':g.protocol==='different'?'接续规则与当版不同，需核对':'已找到读写规则'):g.state==='partial'?'未见 '+g.missing.join('、'):g.state==='missing'?'未见工作区入口':'暂时无法核对'
  const handshake=(stamp,version)=>stamp?time(stamp,true)+(version?' · '+version+(version!==h.active?'，请重连':''):' · 版本未知'):'未观察到'
  const status={
    '运行版本':h.version,'已选版本':h.active===h.version?'一致':h.active+' · 请重新打开',
    '工作区':h.root,'本地记录':h.records+' 条','资料库容量':(h.bytes/1024/1024).toFixed(2)+' MiB'}
  const links={
    [g.file||'AGENTS.md']:guideStatus,
    '方法':m.missing.length?'缺少 '+m.missing.join('、'):'内置 '+m.bundled+' 项 · 工作区 '+m.workspace+' 项',
    '项目配置':configStatus[c.state],
    'MCP 握手':handshake(h.lastMcp,h.lastMcpVersion),
    '宿主事件':h.lastHost?handshake(h.lastHost,h.lastHostVersion):c.hooks?'已配置，尚未收到':'尚未收到',
  }
  const table=rows=>'<dl>'+Object.entries(rows).map(([k,v])=>`<dt>${H(k)}</dt><dd>${H(v)}</dd>`).join('')+'</dl>'
  main.innerHTML=header('设置','称呼和偏好在下一次读取时生效。程序更新不会改写个人记录。')+
    `<div class="columns"><section class="prefs"><h2>个人偏好</h2>
    ${[['assistant','AI 的名字','未设置'],['owner','怎么称呼你','未设置'],['preference','沟通与工作偏好','暂未填写'],['theme','桌面外观','自动'],['capture','允许自动摘录','未开启']].map(([k,title,d])=>{
      const value=k==='theme'?({auto:'跟随时间',day:'日间',night:'夜间'}[v[k]||'auto']):k==='capture'?(h.capture==='selected'?'允许 · 仅在宿主接通时':'不自动摘录'):v[k]||d
      return `<button data-pref="${k}" class="setting"><b>${title}</b><span>${H(value)}</span>${I('next',16)}</button>`
    }).join('')}<button class="setting" data-pref="focus"><b>当前工作</b><span>${H(get(v.focus)?.title||'未置顶')}</span>${I('next')}</button>
    ${feed.available||feed.enabled?`<h2>本机交稿</h2>
    <button class="setting" data-source-switch="${feed.enabled?'on':'off'}"><b>收录 ${H(feed.project)} 每日研究</b><span>${feed.enabled?'已开启':'已关闭'}</span>${I('next',16)}</button>
    <p>打开工作台、返回窗口或新会话连接时，检查「${H(feed.project)} / 数据 / 每日研究」最近 14 个日期目录。新稿只收进本机。关闭后保留已经收录的版本。</p>
    ${feed.enabled?action('查看新稿','refresh','data-cmd="newReports"','soft'):''}`:''}
    <h2>本地记录</h2>
    <p>在本机保存资料库和可读记录。备份内有作品的留版、预览和意见，未留版的大文件仍在原工程里。</p>
    ${action('备份并导出文字','download','data-cmd="backup"')}<p id="backupResult" class="muted"></p><p>摘录只在宿主事件已接入并通过信任审查后生效。只取一个短句作为查找线索，来源不代表批准，不收集完整聊天、附件或工具输出。</p>
    <p>手动修订会保留旧版本。“撤回”会让记录退出当前判断，历史仍可追溯。请勿写入凭据和敏感信息。</p>
    </section>
    <aside><h3>本机状态</h3>${table(status)}
    <h3>接续检查</h3>${table(links)}
    <p class="muted">这里核对入口关键词和接入回执。握手、宿主事件显示最近一次记录，无法代表当前会话。</p>
    ${c.hooks&&!h.lastHost?'<p>如需自动摘录，请在 Codex 的 Hooks 中核对并信任 GlowOS 的三项事件。</p>':''}${action('重新检查','refresh','data-cmd="scan"')}</aside></div>`
}
async function render(){
  const token=++viewSeq
  observer?.disconnect();cleanup?.();cleanup=null
  const label=route==='work'?workLabel(get(param)||{title:'工作'}):pages[route]
  document.title=/^GlowOS(?: · |$)/.test(label)?label:label+' · GlowOS'
  main.dataset.route=route
  const mount=async impl=>{
    const instance=await impl(main,{route,param,isCurrent:()=>viewSeq===token,go,modal,get,refresh})
    if(token!==viewSeq){instance?.();return}
    cleanup=instance
  }
  if(['home','collection','chronicle'].includes(route))await mount(mountFolio)
  if(route==='sequence')await mount(mountSequence)
  if(route==='piece')await mount(mountViewer)
  if(route==='memory')nowView()
  if(route==='work')await detailView(token)
  if(route==='library')projectList()
  if(route==='time')await timeView(token)
  if(route==='methods')await methodView(token)
  if(route==='settings')await settings(token)
  if(route==='map'){main.innerHTML='';cleanup=mountAtlas(main,{works:data.works,focusWork:data.prefs.values.focus,onOpen:id=>go('work',id)})}
  if(viewSeq===token){
    main.dataset.route=route
    if(['memory','time','map','methods'].includes(route)){
      const tabs=document.createElement('div');tabs.className='more-tabs'
      tabs.innerHTML=Object.entries({memory:'近况',time:'时间线',map:'地图',methods:'方法'}).map(([k,t])=>`<button data-go="${k}" ${route===k?'aria-current="page"':''}>${t}</button>`).join('')
      main.prepend(tabs)
    }
    const f=document.createElement('footer')
    f.innerHTML=localState()+`<span>${data.health.records} 条记录</span>${action('刷新目录','refresh','data-cmd="scan"','icon')}`
    if(['home','collection','chronicle','piece','sequence'].includes(route))
      f.innerHTML=`<button class="status" data-go="settings"><i></i>保存在本机</button><button class="flat-action" data-go="memory">打开工作记录 ${I('right',15)}</button>`
    main.append(f)
  }
}
async function refresh(force=false){
  const fresh=await call('summary')
  const changed=displayed!==fresh.health.revision
  if(!force&&!changed)return
  data=fresh;displayed=data.health.revision
  if(!force && el('dialog').open){
    toast('其他窗口有新内容。当前输入已保留。')
    el('dialog').dataset.stale='1'
    return
  }
  if(!force&&route==='piece'&&cleanup?.update){await cleanup.update();return}
  if(!force&&route==='collection'&&main.querySelector('input')?.value)return
  nav();await render()
}
let abort
async function watch(){
  while(true){
    try{
      abort=new AbortController()
      const change=await call('watch',{revision:displayed},abort.signal)
      if(change.revision!==displayed)await refresh()
      if(loading){loading=false;toast('已重新连接')}
    } catch(e){
      if(e.name==='AbortError')continue
      if(!loading){loading=true;toast('连接暂停，请确认本地工作台仍在运行')}
      await new Promise(resolve=>setTimeout(resolve,4500))
    }
  }
}
const commands={
  async backup(){
    const b=main.querySelector('[data-cmd="backup"]'),r=el('backupResult')
    b.disabled=true;r.textContent='正在核对备份…'
    try{
      const result=await call('backup')
      r.textContent='已核对 '+result.count+' 条记录，保存在 '+result.directory+'。'
      const copyPath=document.createElement('button')
      copyPath.className='link';copyPath.textContent='复制目录';copyPath.onclick=()=>copy(result.directory)
      r.append(copyPath)
    }catch(e){r.textContent=errorText(e)}
    finally{b.disabled=false}
  },
  async theme(){await pref('theme',isDark()?'day':'night')},
  async scan(){const result=await call('rescan');await refresh(true);toast(result.changed?`已更新 ${result.changed} 个目录`:'目录已是最新')},
  async reload(){await refresh(true)},
  async newReports(){await checkReports(true)},
  find:()=>['home','collection','chronicle'].includes(route)?go('collection',{query:''}):modal.find(),
  notesearch:()=>modal.find(),
  publish:()=>addPiece({works:activeWorks(),go,refresh}),
  new:()=>modal.newWork(route==='work'&&get(param)?.category==='project'?param:''),
  write:()=>modal.write({work:route==='work'?param:route==='time'&&scope?scope:data.prefs.values.focus||'inbox'}),
  brief:()=>modal.brief(param),compose:()=>modal.compose(param),
  async focus(){await pref('focus',data.prefs.values.focus===param?'':param);toast(data.prefs.values.focus?'已设为当前工作':'已取消置顶')},
  path:()=>copy(data.health.root.replaceAll('\\','/')+'/'+get(param).folder),
  async more(){
    const token=viewSeq
    if(!more)return
    const rest=await call('timeline',{...period(),before:more,kind:filter,work:scope,limit:30})
    if(token===viewSeq){events.push(...rest.items);more=rest.before;drawDates()}
  },
  async reset(){filter=at=scope='';knownMode=false;await render()}
}
document.addEventListener('click',async e=>{
  const target=e.target.closest('button')
  if(!target||target.disabled||target.closest('dialog')&&target.hasAttribute('data-form-action'))return
  const d=target.dataset
  try {
    if(d.story)go('sequence',{piece:d.story})
    else if(d.piece)go('piece',openMeta(d))
    else if(d.go)go(d.go)
    else if(d.trace)await modal.trace(d.trace,period())
    else if(d.read)await modal.brief(d.read)
    else if(d.receipts)await modal.receipts(d.receipts)
    else if(d.work)go('work',d.work)
    else if(d.history)go('time',d.history)
    else if(d.entry)await modal.record(d.entry,period())
    else if(d.sourceSwitch){
      const current=d.sourceSwitch==='on'
      const result=await call('local_reports',{action:current?'disable':'enable',expected:current})
      await refresh(true)
      toast(current?'已停止自动收录，旧稿保留':result.attached?'已收录 '+result.attached+' 份本机稿件':'已开启本机收稿')
    }
    else if(d.pref)await modal.pref(d.pref)
    else if(d.method)await modal.method(d.method)
    else if(d.doc)await modal.document(d.id,d.doc,d.line,d.sha,d.section,d.offset,d.locate)
    else if(d.cmd&&Object.hasOwn(commands,d.cmd))await commands[d.cmd]()
  }catch(ex){fail(ex)}
})
document.addEventListener('keydown',e=>{
  if(el('dialog').open||e.isComposing)return
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();commands.find();return}
  if(e.target.matches('textarea,input,select')||e.ctrlKey||e.metaKey||e.altKey)return
  if(e.key==='/'){e.preventDefault();commands.find()}
  if(e.key==='n'){e.preventDefault();commands.write()}
  if(route==='home'&&['ArrowLeft','ArrowRight'].includes(e.key))main.querySelector('[data-step="'+(e.key==='ArrowLeft'?'-1':'1')+'"]')?.click()
  if(route==='memory'&&['ArrowLeft','ArrowRight'].includes(e.key))main.querySelector(e.key==='ArrowLeft'?'[data-cmd="story-prev"]':'[data-cmd="story-next"]')?.click()
})
el('dialog').addEventListener('close',()=>{
  if(el('dialog').dataset.stale){delete el('dialog').dataset.stale;refresh(true).catch(fail)}
})
let checkedAt=0,checking=false
async function checkReports(notify=false){
  if(checking||!notify&&(document.hidden||Date.now()-checkedAt<15000))return
  checkedAt=Date.now()
  checking=true
  try{
    const result=await call('local_reports',{action:'sync'})
    if(result.attached)await refresh()
    if(notify){
      const problem=result.issues?.[0]
      const status=result.unavailable?'请核对本机研究目录':result.attached?'已收录 '+result.attached+' 份新稿':'没有新稿'
      toast(status+(problem?' · '+problem.day+' '+problem.reason:''))
    }
  }catch(e){if(notify)throw e}
  finally{checking=false}
}
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){checkReports().then(()=>refresh()).catch(fail)}
})
window.addEventListener('focus',()=>{if(data?.health)checkReports().catch(fail)})
window.addEventListener('popstate',e=>{
  go(e.state?.route||'home',e.state?.param||'',false).then(()=>{if(e.state?.scroll)scrollTo(0,e.state.scroll)})
})
async function start(){
  const q=new URLSearchParams(location.search)
  if(Object.hasOwn(pages,q.get('view'))&&q.get('view')!=='search')route=q.get('view')
  param=q.get('work')||''
  if(route==='sequence')param={piece:q.get('id'),index:+q.get('from')||0}
  if(route==='piece')param={piece:q.get('id'),version:q.get('edition'),asset:q.get('asset'),resume:true}
  history.replaceState({...history.state,route,param},'')
  await refresh(true)
  watch()
  checkReports().catch(fail)
}
start().catch(e=>{main.innerHTML=empty(errorText(e)+'。请从本地“打开 GlowOS”重新进入。')})
