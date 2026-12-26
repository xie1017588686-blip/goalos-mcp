import {call,H,I,selection,el,toast,errorText,copy} from './pieces.js'
import {stateName,typeName,md,shortDate,img,loadPictures} from './folio.js'
import {mountPages,comparePages} from './pages.js'
import {mountVisual,canRead,bestAsset,bestPeer,compatible} from './visual.js'

const unit={image:'图片',video:'试片',text:'正文',html:'文稿',audio:'声音',model:'模型',source:'工程位置',document:'PDF',report:'研报'}
const stamps=a=>a.angles?'可旋转':unit[a.kind]
const lnk=(p,a)=>({piece:p.id,asset:a.id,version:p.versions.find(v=>v.assets.some(x=>x.id===a.id)).id,stamp:a.stamp})
const drafts=new Map()
function findVersion(p,id){return p.versions.find(v=>v.assets.some(a=>a.id===id))}
const personal=note=>note.origin==='ui'?'你':'AI'
const readableAnchor=x=>x?.line?x.heading+' · 第 '+x.line+' 行':x?.time!=null?'第 '+(+x.time.toFixed(2))+' 秒':x?.frame!=null?'转台 · 第 '+(x.frame+1)+' 帧':x?.x!=null?'画面标注':'整份作品'
const inputField=(n,label,placeholder='',required=false)=>`<label>${label}<input name="${n}" placeholder="${H(placeholder)}" maxlength="${n==='path'?650:110}" ${required?'required':''}></label>`

export async function addPiece({works,go,refresh,piece}){
  const box=el('dialog')
  const choices=works?.filter(w=>w.present&&w.id!=='inbox'&&(w.folder||w.parent)).sort((a,b)=>a.project.localeCompare(b.project,'zh-CN')||a.title.localeCompare(b.title,'zh-CN'))
  const list=Object.fromEntries((choices||[]).map(w=>[w.id,w.project===w.title?w.title:w.project+' / '+w.title]))
  const title=piece?'给「'+piece.title+'」增加版本':'收录作品'
  const shortcut=await call('preferences')
  box.className='add-piece'
  box.innerHTML=`<form><div class="dialogbar"><h2 id="dialogTitle">${H(title)}</h2><button type="button" data-close class="icon" aria-label="关闭">${I('x')}</button></div>
  <div class="dialogbody">
    ${piece?'':`<label>放在哪项工作下<select name="work"><option value="">从原件所在的项目收录</option>${selection(list,shortcut.values.focus||'')}</select></label>
    <div class="paired-input">${inputField('title','作品名称','例如，人物定妆',true)}<label>类型<select name="type">${selection(typeName,'art')}</select></label></div>`}
    ${inputField('path','本机原件','项目名/文件夹/文件名',true)}
    <small class="upload-summary">工作区内的图像、音视频、Markdown、TXT、研报 JSON、PDF、GLB。保留原文件，不上传。</small>
    <div class="paired-input">${inputField('versionTitle','版本名称',piece?'修订稿':'首稿',true)}<label>状态<select name="state">${selection({current:'现行',review:'待审',draft:'试作',prior:'早期版本',replay:'离线回放'},piece?'review':'current')}</select></label></div>
    <label>${piece?'改了什么，为什么改':'作品简介'}<textarea name="note" rows="3" maxlength="350"></textarea></label>
    <label class="human-check"><input name="freeze" type="checkbox" checked>为小图和正文留一份本机副本</label>
    <small class="upload-summary">单件不超过 3 MiB，总额 64 MiB。大文件和额度以外的作品只登记原件位置与校验信息。</small>
    <p role="alert" hidden></p><div class="formfoot"><button class="soft" type="button" data-close>取消</button><button class="primary" type="submit">${piece?'增加版本':'收录到作品集'}</button></div>
  </div></form>`
  box.onclick=e=>{if(e.target.closest('[data-close]'))box.close()}
  box.showModal()
  const form=box.querySelector('form')
  form.onsubmit=async e=>{
    e.preventDefault()
    const f=Object.fromEntries(new FormData(form))
    const path=f.path.trim().replaceAll('\\','/')
    const note=form.querySelector('[role=alert]'),button=form.querySelector('[type=submit]')
    const label=button.textContent
    button.disabled=true;button.textContent='正在核对原件…';note.hidden=true
    try{
      const result=await call('publish',{...(piece?{work:piece.work,piece:piece.id,expectedRevision:piece.revision}:{work:f.work,title:f.title,type:f.type,summary:f.note}),
        versionTitle:f.versionTitle,state:f.state,note:f.note,select:f.state==='current',assets:[{title:f.versionTitle,path,freeze:!!f.freeze,...(/\.json$/i.test(path)&&{kind:'report'})}]})
      box.close()
      delete box.dataset.stale
      await refresh()
      await go('piece',{piece:result.id,version:result.version})
    }catch(err){note.textContent=errorText(err);note.hidden=false}
    finally{button.disabled=false;button.textContent=label}
  }
}
export async function mountViewer(main,{param:params,go,isCurrent,refresh}){
  let piece
  try{piece=await call('portfolio',{piece:params.piece})}catch(e){
    if(isCurrent())main.innerHTML=`<section class="empty-studio"><h1>没有找到这件作品</h1><p>${H(errorText(e))}</p><button data-go="home" class="primary">回作品集</button></section>`
    return
  }
  if(!isCurrent())return
  document.title=piece.title+' · GlowOS'
  const all=piece.versions.flatMap(v=>v.assets)
  const lookup=id=>all.find(a=>a.id===id)
  const last=params.resume&&piece.places.find(x=>
    (!params.asset||x.asset===params.asset)&&(!params.version||findVersion(piece,x.asset)?.id===params.version))
  let asset=lookup(params.asset||last?.asset)
  let version=findVersion(piece,asset?.id)||piece.versions.find(v=>v.id===(params.version||piece.current))||piece.versions.find(v=>v.id===piece.current)
  if(!asset)asset=bestAsset(piece,version)
  let compare=params.compare&&bestPeer(piece,asset,version)
  let anchor=params.anchor||params.line&&{line:params.line}||params.frame!=null&&{frame:params.frame}||last?.anchor||{}
  let panel='versions',inFocus=false,seq=0,dispose,activeNote,focusedText='',noteTarget=asset,positionText='',position={},submitting=false,refreshNo=0
  const $=q=>main.querySelector(q)
  const assets=()=>version.assets.filter(a=>a.kind!=='source'||a.angles)
  const bodyFor=()=>noteTarget&&drafts.get(piece.id+'/'+noteTarget.id)
  const hasComments=()=>piece.comments.filter(c=>c.status!=='resolved').length
  const option=a=>findVersion(piece,a.id).title+' · '+a.title
  main.innerHTML=`<div class="inspector"><div class="view-head"><div class="return-title">
    <button class="icon" data-v="back" aria-label="返回作品集">${I('left',21)}</button><h1>${H(piece.title)}</h1>
    </div><div class="view-actions"><button data-v="compare">${I('compare',17)} <span>版本对照</span></button>
    <button data-v="chat">${I('message',17)} <span>写意见</span></button><button data-v="focus" aria-label="专注查看" title="专注查看">${I('expand')}</button></div>
  </div><div class="view-body">
    <div class="work-display"><div class="version-head"></div><div class="work-stage"></div><div class="strip"></div></div>
    <aside class="scene-side"><div class="scene-tabs"></div><div class="side-body"></div></aside>
  </div></div>`
  const stage=$('.work-stage'),container=$('.inspector'),side=$('.side-body'),strip=$('.strip')
  const updateParams=()=>{
    Object.assign(params,{piece:piece.id,asset:asset.id,version:version.id,compare:!!compare,resume:false,anchor})
    delete params.line;delete params.frame
    const url=new URL(location.href)
    url.searchParams.set('asset',asset.id);url.searchParams.set('edition',version.id)
    history.replaceState({...history.state,route:'piece',param:params},'',url)
  }
  function updateTabs(){
    const count=hasComments()
    $('.scene-tabs').innerHTML=Object.entries({versions:'版本',comments:'意见'+(count?' '+count:''),...(piece.links.length&&{bridges:'关联'})})
      .map(([id,text])=>`<button data-tab="${id}" aria-pressed="${id===panel}">${H(text)}</button>`).join('')
  }
  function updateStrip(){
    const arr=assets()
    strip.hidden=arr.length<=1||!!compare
    if(strip.hidden){strip.innerHTML='';return}
    strip.innerHTML=arr.map(a=>`<button title="${H(a.title)}" aria-pressed="${a.id===asset.id}" data-art="${a.id}" class="${a.kind==='image'||a.angles?'art-thumb':'file-thumb'}">${a.kind==='image'||a.angles?
      img(piece.id,a.id,a.title,'',a.angles?0:undefined):I(a.kind==='video'?'play':a.kind==='model'?'rotate':'note',18)}
      <span>${H(a.title)}</span></button>`).join('')
    loadPictures(strip)
    const active=strip.querySelector('[aria-pressed=true]')
    if(active)strip.scrollLeft=Math.max(0,active.offsetLeft-strip.offsetLeft-30)
  }
  function versionHeader(){
    const choices=Object.fromEntries(piece.versions.map(v=>[v.id,(v.id===piece.current?'当前 · ':'')+v.title]))
    let content=`<div class="one-version"><select title="切换版本" aria-label="切换版本" data-select-ver>${selection(choices,version.id)}</select>
      <span class="work-caption">${H(asset.title)}</span>${asset.angles?'<small>'+asset.angles+' 视角</small>':''}</div>`
    if(compare){
      const selects=(next,attr,title)=>`<label>${title}<select aria-label="${title}" ${attr}>${selection(Object.fromEntries(all.filter(a=>a.id===next.id||compatible(next,a)).map(a=>[a.id,option(a)])),next.id)}</select></label>`
      content=`<div class="two-versions">${selects(compare,'data-peer','对照')}${selects(asset,'data-selected','当前查看')}</div>`
    }
    $('.version-head').innerHTML=content
    const button=$('[data-v=compare]')
    button.hidden=!bestPeer(piece,asset,version)
    button.setAttribute('aria-pressed',String(!!compare))
    button.querySelector('span').textContent=compare?'退出对照':'版本对照'
    if(compare){
      const choose=(b,c)=>{if(!compatible(b,c)){toast('请选择不同的可对照原件');versionHeader();return}jump(c.id,{},b)}
      $('[data-peer]').onchange=e=>choose(lookup(e.target.value),asset)
      $('[data-selected]').onchange=e=>choose(compare,lookup(e.target.value))
    }else $('[data-select-ver]').onchange=e=>chooseVersion(e.target.value)
  }
  function infoSection(title,text){
    return text?`<section class="edit-note"><h3>${H(title)}</h3><p>${H(text)}</p></section>`:''
  }
  function versionsPanel(){
    const sorted=[...piece.versions].sort((a,b)=>(b.id===piece.current)-(a.id===piece.current)||b.date.localeCompare(a.date))
    const other=compare&&findVersion(piece,compare.id)
    const selected=other&&other.id!==version.id
    const foot=`<details class="source-fold"><summary>原件与出处</summary>
      <p>${H(asset.path)}</p><button class="flat-action" data-v="copy-path">${I('copy',14)} 复制位置</button>
      ${version.source?'<p>依据　'+H(version.source)+'</p>':''}<p>${asset.frozen?'已在本机留版。':asset.angles?'本机保存轻量转台。':'链接到原件。'}</p>
      <button class="flat-action" data-v="inspect">${I('refresh',14)} 核对原件</button><p class="source-result" role="status"></p>
      <button class="flat-action" data-work="${piece.work}">查看这项工作的记录 ${I('right',14)}</button>
    </details>`
    side.innerHTML=`<div class="version-notes">
      <div class="spot-status"><span data-state="${version.state}">${H(stateName[version.state])}</span><time>${md(version.date)}</time></div>
      <h2>${H(version.title)}</h2><p class="version-note">${H(version.note||piece.summary)}</p>
      ${selected?infoSection('对照 · '+other.title,other.note):''}
      ${infoSection('版本说明',version.reason)}
      ${infoSection('保留与待办',version.keep)}
      ${selected?infoSection('当时的取舍',other.reason):''}
    </div>
    <div class="versions-title"><h3>${piece.versions.length>1?'其他版本':'本版内容'}</h3><button data-v="more-version" aria-label="增加版本">${I('add',14)} 增加</button></div>
    <div class="version-list">
    ${sorted.length>1?sorted.filter(v=>v.id!==version.id).map(v=>`<button data-version="${v.id}"><span><b>${H(v.title)}</b><small>${H(stateName[v.state])}${v.id===piece.current?' · 当前':''}　${shortDate(v.date)}</small></span>${I('next',15)}</button>`).join(''):
      version.assets.map(a=>`<button data-art="${a.id}" ${a.id===asset.id?'aria-current="page"':''}><span>${H(a.title)}<small>${H(stamps(a))}</small></span>${I('next',15)}</button>`).join('')}
    </div>
    ${piece.links.length?`<button class="more-bridges" data-tab="bridges">${I('link',16)} 顺着这件作品看 ${I('right',16)}</button>`:''}
    ${foot}`
  }
  function relations(){
    const order=[...piece.links].sort((a,b)=>Number(b.from.asset===asset.id)-Number(a.from.asset===asset.id))
    side.innerHTML=`<div class="related-column">${order.map(entry=>{
      const dest=entry.to
      return `<article><button class="back-ref" data-link-origin="${piece.links.indexOf(entry)}">${H(entry.from.title)}</button>
        <button class="link-destination" data-link-index="${piece.links.indexOf(entry)}">${I(dest.text?'book':'open',16)}<span>${H(dest.title)}</span></button>
        ${dest.text?'<blockquote>'+H(dest.text)+'</blockquote>':''}<p>${H(entry.reason)}</p></article>`
    }).join('')}</div>`
  }
  function noteHtml(c){
    const target=lookup(c.asset),v=findVersion(piece,c.asset)
    const reply=c.replies.at(-1)
    return `<article class="remark" data-note="${c.id}"><div><small>${H(personal(c))} · ${md(c.recorded)}</small><small>${H(c.stateLabel)}</small></div>
      <button class="note-anchor" data-comment="${c.id}">${I('pin',13)} ${H(v.title+' · '+readableAnchor(c.anchor))}</button>
      ${c.anchor.text?'<blockquote>'+H(c.anchor.text)+'</blockquote>':''}
      <p>${H(c.body)}</p>
      ${c.replies.map(r=>`<section class="comment-reply"><button data-reply="${r.id}">${H(personal(r))} · ${H(lookup(r.asset)?.title||target.title)} ${I('open',12)}</button><p>${H(r.body)}</p></section>`).join('')}
      <button class="review-button" data-close-remark="${c.id}">${c.status==='resolved'?'重新提出':'这处可以了'} ${I(c.status==='resolved'?'back':'check',14)}</button>
      ${reply&&c.status==='answered'&&compatible(target,lookup(reply.asset))?`<button data-compare-reply="${c.id}" class="review-button">对照回应 ${I('compare',14)}</button>`:''}
      </article>`
  }
  function commentsPanel(){
    const target=noteTarget
    const choose=compare?`<section class="comment-target"><h3>给哪一份写意见？</h3>${[compare,asset].map((a,i)=>`<button aria-pressed="${a===target}" data-for="${a.id}"><span>${i?'当前查看':'对照'}</span><b>${H(option(a))}</b>${a===target?I('check',15):''}</button>`).join('')}</section>`:''
    if(!target){
      side.innerHTML=choose+'<div class="opinion-list">'+piece.comments.map(noteHtml).join('')+'</div>'
      return
    }
    const draft=bodyFor()
    if(draft){position=draft.position;positionText=draft.positionText;focusedText=draft.focusedText}
    const current=piece.comments.filter(r=>r.asset===target.id)
    const other=piece.comments.filter(r=>r.asset!==target.id)
    side.innerHTML=`${choose}<form class="say-form"><b>${H(target.title)}</b><span class="say-position">${H(positionText||readableAnchor(position))}</span>
      <p class="chosen-text" ${focusedText?'':'hidden'}>${H(focusedText)}</p>
      <textarea maxlength="1300" rows="4" aria-label="对这一版的意见" placeholder="哪里还想改，直接说就好。" required>${H(draft?.body||'')}</textarea>
      <div><button type="button" data-v="whole">谈整份作品</button><button type="submit" class="primary">留下意见</button></div>
      <small>意见留在这一版，接着做的人能读到。</small>
    </form>
    <div class="opinion-list">${current.map(noteHtml).join('')}${other.length?'<h3>同件作品的其他意见</h3>':''}${other.map(noteHtml).join('')}</div>`
    const form=$('.say-form'),field=form.querySelector('textarea')
    const hold=()=>{
      const key=piece.id+'/'+target.id
      if(field.value.trim())drafts.set(key,{body:field.value,position,positionText,focusedText})
      else drafts.delete(key)
    }
    field.oninput=hold
    form.onsubmit=async e=>{
      e.preventDefault()
      if(submitting||!field.value.trim())return
      const a=target,spot=position
      const button=form.querySelector('[type=submit]')
      button.disabled=true;submitting=true
      try{
        const result=await call('feedback',{...lnk(piece,a),anchor:spot,body:field.value,request:crypto.randomUUID()})
        drafts.delete(piece.id+'/'+a.id)
        focusedText='';activeNote=result.id
        await pull(true)
        toast('意见已留在这一版')
      }catch(e){toast(errorText(e))}
      finally{button.disabled=false;submitting=false}
    }
    if(activeNote){
      const node=side.querySelector('[data-note="'+activeNote+'"]')
      if(node){node.classList.add('active-note');if(node.offsetTop>side.clientHeight)side.scrollTop=node.offsetTop-14}
      activeNote=''
    }
  }
  function showPanel(key,where=false){
    panel=key;side.scrollTop=0;updateTabs()
    if(panel==='comments')commentsPanel()
    else if(panel==='bridges'&&piece.links.length)relations()
    else versionsPanel()
    if(where&&matchMedia('(max-width:920px)').matches)$('.scene-side').scrollIntoView({block:'start'})
  }
  function changeFocus(on){
    inFocus=on;container.classList.toggle('only-view',on)
    const focus=$('[data-v=focus]')
    focus.innerHTML=I(on?'x':'expand');focus.title=on?'退出专注':'专注查看';focus.setAttribute('aria-label',focus.title)
    document.body.classList.toggle('view-only',on)
  }
  function speak(where,quote,selected=asset){
    noteTarget=selected
    if(inFocus)changeFocus(false)
    const existing=bodyFor()
    if(!existing){
      position=where;positionText=readableAnchor(where)
      focusedText=String(quote||'').slice(0,150)
    }
    showPanel('comments',true)
    if(existing&&quote)toast('先保留了正在输入的意见。')
    $('.say-form textarea')?.focus({preventScroll:true})
  }
  const bridge=ref=>{
    const target=ref.to
    go('piece',{piece:target.piece,version:target.version,asset:target.asset,anchor:target})
  }
  async function draw(){
    const token=++seq
    dispose?.();dispose=null
    updateParams();versionHeader();updateStrip()
    const original=asset,current=version
    noteTarget=compare?null:asset;position=anchor||{};positionText='';focusedText=''
    showPanel(panel)
    const valid=()=>isCurrent()&&seq===token
    const tasks={piece,asset:original,edition:current,before:compare,anchor,valid,jump,link:bridge,comment:speak,
      section:anchor?.section,showNotes:id=>{if(inFocus)changeFocus(false);activeNote=id;noteTarget=lookup(piece.comments.find(c=>c.id===id)?.asset)||asset;showPanel('comments',true)},
      setAnchor:(where,label)=>{
        if(!valid()||bodyFor())return
        anchor=where;params.anchor=where
        if(panel==='comments'&&(focusedText||compare&&noteTarget!==asset))return
        position=where;positionText=label
        if(panel==='comments'&&$('.say-position'))$('.say-position').textContent=label
      },
      store:where=>{
        if(compare||!valid())return
        piece.places=[{asset:original.id,anchor:where},...piece.places.filter(x=>x.asset!==original.id)]
        call('position',{...lnk(piece,original),anchor:where}).catch(e=>{if(valid())toast(errorText(e))})
      }}
    stage.innerHTML='<div class="opening">正在翻到这一页…</div>'
    try{
      const fn=canRead(asset)?compare?comparePages:mountPages:mountVisual
      const stop=await fn(stage,tasks)
      if(!valid()){stop?.();return}
      dispose=stop
      if(!compare&&!canRead(asset))tasks.store(position)
    }catch(e){
      if(valid())stage.innerHTML=`<div class="media-error">${I('folder',25)}<h3>这一份暂时无法显示</h3><p>${H(errorText(e))}</p><button data-tab="versions">核对原件与出处</button></div>`
    }
  }
  function jump(id,where={},versus=null){
    const a=lookup(id)
    if(!a)return
    asset=a;version=findVersion(piece,id);anchor=where||{};compare=versus
    panel='versions'
    draw().catch(e=>toast(errorText(e)))
    if(matchMedia('(max-width:920px)').matches)container.scrollIntoView({block:'start'})
  }
  const chooseVersion=id=>{
    const v=piece.versions.find(q=>q.id===id)
    if(v){
      const a=bestAsset(piece,v)
      jump(a.id,canRead(a)?piece.places.find(p=>p.asset===a.id)?.anchor||{}:{})
    }
  }
  async function accept(id){
    const c=piece.comments.find(r=>r.id===id),res=c.status==='resolved'
    const target=lookup(c.replies.at(-1)?.asset||c.asset)
    await call('feedback',{...lnk(piece,target),comment:id,expectedReply:c.last,status:res?'reopen':'resolved',
      body:res?'这处仍需修改。':'这处可以了。',anchor:c.replies.at(-1)?.anchor||c.anchor})
    await pull(true)
    toast(res?'已重新提出':'已确认这一处')
  }
  async function inspect(){
    const result=await call('portfolio',{piece:piece.id,asset:asset.id,inspect:true})
    const out=$('.source-result')
    if(out)out.textContent=({same:'与登记时完全一致。',moved:'文件时间或身份变化，内容校验一致。',changed:'原件内容已变化。请登记新版本后对照。',unavailable:'原件已移动或不可用。',locator:'此处仅记录了工程位置。'})[result.status]
  }
  async function click(event){
    const b=event.target.closest('button')
    if(!b||b.disabled)return
    const d=b.dataset
    try{
      if(d.tab)showPanel(d.tab,true)
      if(d.version)chooseVersion(d.version)
      if(d.art)jump(d.art)
      if(d.linkIndex!=null)bridge(piece.links[+d.linkIndex])
      if(d.linkOrigin!=null){const entry=piece.links[+d.linkOrigin].from;jump(entry.asset,entry)}
      if(d.comment){const c=piece.comments.find(c=>c.id===d.comment);jump(c.asset,c.anchor)}
      if(d.reply){
        const reply=piece.comments.flatMap(c=>c.replies).find(r=>r.id===d.reply)
        if(reply)jump(reply.asset,reply.anchor)
      }
      if(d.closeRemark)await accept(d.closeRemark)
      if(d.compareReply){const c=piece.comments.find(c=>c.id===d.compareReply);jump(c.replies.at(-1).asset,{},lookup(c.asset))}
      if(d.v==='back'){if(history.state?.fromGallery)history.back();else go('home')}
      if(d.v==='compare'){
        compare=compare?null:bestPeer(piece,asset,version)
        if(compare?.angles&&asset.angles&&(!anchor?.frame||anchor.frame===0))anchor={frame:Math.floor(asset.angles/2)}
        panel='versions';await draw()
      }
      if(d.for){
        const a=lookup(d.for)
        if(a&&(a===asset||a===compare)){
          const film=stage.querySelectorAll('video,audio')[a===asset?1:0]
          const spot=film?{time:film.currentTime}:a.angles&&anchor?.frame!=null?{frame:anchor.frame%a.angles}:{}
          speak(spot,'',a)
        }
      }
      if(d.v==='chat'){
        if(compare){if(inFocus)changeFocus(false);noteTarget=null;focusedText='';showPanel('comments',true)}
        else speak(position,position?.selection)
      }
      if(d.v==='focus')changeFocus(!inFocus)
      if(d.v==='copy-path')await copy(asset.path)
      if(d.v==='more-version')await addPiece({piece,refresh,go})
      if(d.v==='inspect')await inspect()
      if(d.v==='whole'){
        focusedText='';position={};positionText='整份作品'
        const held=bodyFor()
        if(held){held.position=position;held.positionText=positionText;held.focusedText=''}
        commentsPanel()
      }
    }catch(e){toast(errorText(e))}
  }
  const key=e=>{
    if(el('dialog').open||e.target.matches('textarea,input,select')||e.isComposing)return
    if(e.key==='Escape'&&inFocus)changeFocus(false)
    if(e.key==='Escape'&&compare){compare=null;draw()}
    if(e.key==='f'&&!e.ctrlKey&&!e.altKey&&!e.metaKey)changeFocus(!inFocus)
    if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
      if(e.defaultPrevented||compare||asset.angles||canRead(asset)||e.target.closest('video,audio'))return
      const list=assets(),i=list.findIndex(a=>a.id===asset.id)+(e.key==='ArrowRight'?1:-1)
      if(list[i])jump(list[i].id)
    }
  }
  async function pull(force=false){
    const request=++refreshNo
    const fresh=await call('portfolio',{piece:piece.id})
    if(request!==refreshNo||!isCurrent())return
    if(fresh.revision!==piece.revision){
      const b=$('[data-fresh]')||document.createElement('button')
      const latest=fresh.published?.version||fresh.versions.at(-1)?.id||fresh.current
      b.className='inbox-fresh';b.dataset.fresh='1';b.textContent='查看新稿'
      b.title=fresh.versions.find(v=>v.id===latest)?.title||'查看新稿'
      b.onclick=()=>go('piece',{piece:piece.id,version:latest})
      if(!b.isConnected)$('.view-head').append(b)
    }
    if(!force&&JSON.stringify(fresh.comments)===JSON.stringify(piece.comments))return
    piece.comments=fresh.comments
    updateTabs();dispose?.update?.()
    if(panel==='comments'){
      if(!force&&(submitting||bodyFor())){
        const list=$('.opinion-list')
        if(list)list.innerHTML=piece.comments.map(noteHtml).join('')
      }else commentsPanel()
    }
  }
  container.addEventListener('click',click)
  window.addEventListener('keydown',key)
  const close=()=>{seq++;dispose?.();container.removeEventListener('click',click);window.removeEventListener('keydown',key);document.body.classList.remove('view-only')}
  close.update=pull
  await draw()
  return close
}
