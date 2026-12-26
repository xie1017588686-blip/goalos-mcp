import {H,I,el,call,time,short,stamp,kinds,semantic,semanticGlyph,origins,stateLabel,selection,action,toast,workButton,row,empty,errorText,copy} from './pieces.js'
const btn=(name,text,icon,cl='soft')=>action(text,icon,'data-form-action="'+name+'"',cl)
const save=(text='保存记录')=>`<div class="formfoot">${btn('cancel','取消','','link')}<button class="primary" type="submit">${text} ${I('check',17)}</button></div>`
const field=(label,name,value='',hint='',limit=1200,opts='')=>`<label>${label}${limit<200?`<input name="${name}" value="${H(value)}" maxlength="${limit}" placeholder="${H(hint)}" ${opts}>`:`<textarea name="${name}" maxlength="${limit}" rows="${limit>3000?4:2}" placeholder="${H(hint)}" ${opts}>${H(value)}</textarea>`}</label>`
const pick=(label,name,options,value)=>`<label>${label}<select name="${name}">${selection(options,value)}</select></label>`
const sub=(title,value)=>value?`<section class="passage"><h3>${H(title)}</h3><p>${H(value)}</p></section>`:''
const compactRecord=r=>`<button type="button" data-entry="${r.id}" class="mini">${I('link')}<span>${H(kinds[r.kind])} · ${H(r.title)}</span>${I('next',16)}</button>`
function dateInput(value){
  if(!value)return ''
  return new Date(Date.parse(value)+8*3600000).toISOString().slice(0,16)
}
export function dialogs({get,titles,summary,refresh,go}){
  const box=el('dialog')
  let epoch=0,searchTimer,searchId=0,stack=[]
  box.addEventListener('close',()=>{stack=[]})
  box.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.isComposing){e.preventDefault();box.close()}})
  function show(title,content,{submit,actions={},className='',focus}={}){
    epoch++
    if(box.open){
      stack.push({form:box.firstElementChild,click:box.onclick,cls:box.className,scroll:box.scrollTop,focus:document.activeElement})
      if(stack.length>20)stack.shift()
    }else stack=[]
    box.className=className
    box.innerHTML=`<form><div class="dialogbar">${stack.length?btn('stack','返回','left','icon'):''}<h2 id="dialogTitle">${H(title)}</h2>${btn('cancel','关闭','x','icon')}</div><div class="dialogbody">${content}<div id="warning" role="alert" hidden></div></div></form>`
    if(!box.open)box.showModal()
    box.scrollTop=0
    const form=box.querySelector('form')
    if(focus)form.querySelector(focus)?.focus()
    const report=e=>{if(el('warning')){el('warning').textContent=errorText(e);el('warning').hidden=false;el('warning').scrollIntoView({block:'nearest'})}}
    box.onclick=async e=>{
      const t=e.target.closest('button[data-form-action]')
      if(!t)return
      const name=t.dataset.formAction
      if(name==='cancel'){box.close();return}
      if(name==='stack'){
        const old=stack.pop()
        if(!old)return
        box.replaceChildren(old.form);box.className=old.cls;box.onclick=old.click;box.scrollTop=old.scroll
        old.focus?.focus({preventScroll:true});return
      }
      try{await actions[name]?.(form,t)}catch(ex){report(ex)}
    }
    form.onsubmit=async e=>{
      e.preventDefault()
      if(!submit||form.dataset.busy)return
      const button=form.querySelector('[type="submit"]')
      form.dataset.busy='yes'
      if(button)button.disabled=true
      try{await submit(Object.fromEntries(new FormData(form)),form)}catch(ex){report(ex)}
      finally{delete form.dataset.busy;if(button)button.disabled=false}
    }
    return form
  }
  async function saved(text){
    delete box.dataset.stale
    box.close()
    await refresh(true)
    toast(text)
  }
  function newWork(parent){
    const options={'':'独立工作',...Object.fromEntries(summary().works.filter(w=>w.present&&w.category==='project').map(w=>[w.id,w.title]))}
    show('新建工作',field('名称','title','','给这项工作起个名字',120,'required')+pick('归属项目','parent',options,parent)+'<p class="help">保存在本地资料库，不创建文件夹，也不派工。</p>'+save('打开工作'),{
      focus:'[name="title"]',submit:async input=>{
        const w=await call('new_work',input)
        await saved('已打开工作')
        go('work',w.id)
      }})
  }
  async function write({work='inbox',prior,kind,body='',link}={}){
    const choices=titles()
    if(!Object.hasOwn(choices,work))work='inbox'
    const type=kind||prior?.kind||'note'
    const remove=type==='withdraw'
    const copyOld=prior&&(!kind||kind===prior.kind)
    const k={...kinds};if(!remove)delete k.withdraw
    const versionMap=new Map(summary().works.map(w=>[w.id,w.expected]))
    const head=prior?'修订「'+prior.title+'」':link?'补充「'+link.title+'」':'记一笔'
    const disabled=prior||link
    const note=prior?'这会新增一版，旧记录和理由仍可查。':link?'原记录保持不变。':'只写值得以后翻回来的事。请勿填写密码等敏感信息。'
    const form=show(remove?'撤回一条记录':head,`<p class="help">${note}</p>
      <div class="pair">${disabled?`<label>工作<input readonly value="${H(choices[work])}"></label>`:pick('工作','work',choices,work)}
      ${remove?'<label>类型<input readonly value="撤回"></label>':pick('类型','kind',k,type)}</div>
      ${field('标题','title',remove?'撤回 · '+prior.title:copyOld?prior.title:'','这次确定了什么？',140,'required')}
      ${field(remove?'撤回原因':'内容','body',copyOld?prior.body:body,remove?'写清原因，便于复查。':'简短写下目标、决定、证据或原话。',12000,remove?'required':'')}
      ${remove?'':`<details ${prior||['reject','change','hold','decision'].includes(type)?'open':''} id="why"><summary>理由、保留项与下一步</summary>
      ${field('提出人或决定人','author',copyOld?prior.author:'','有明确出处才署名，未知留空',70)}
      ${field('原因','reason',copyOld?prior.reason:'','没说过的原因留空',1600)}
      ${field('仍然有效','keep',copyOld?prior.keep:'','已经认可的部分')}
      ${field('下一步','next',copyOld?prior.next:'','重看条件或后续验证')}</details>
      <details><summary>来源与时间</summary>${field('出处','source',copyOld?prior.source:'','文件名、章节或对话位置',460)}
      <div class="pair"><label>发生时间<input type="datetime-local" name="occurred"></label><label>生效时间<input type="datetime-local" name="effective"></label></div><p class="help">北京时间，留空按本次记录时间。未来的计划请用生效时间。</p></details>`}
      ${save(remove?'确认撤回':prior?'保存修订':'保存记录')}`,{
      focus:remove?'[name="body"]':'[name="title"]',
      submit:async(input,form)=>{
        const target=input.work||work
        const x={...input,work:target,kind:input.kind||type,expected:versionMap.get(target)||0}
        for(const key of ['occurred','effective'])if(x[key])x[key]+=':00+08:00'
        if(prior){x.replaces=prior.id;x.refs=prior.refs||[]}
        if(link)x.refs=[link.id]
        try{await call('remember',x)}catch(e){
          if(e.status===409){
            const shown=(await call('recall',{work:target})).expected
            const latest=await call('timeline',{work:target,limit:3})
            form.dataset.acknowledge=String(shown)
            form.dataset.work=target
            const warning=el('warning')
            warning.hidden=false
            warning.innerHTML=`<strong>${H(e.message)}</strong><p>该工作的最近记录</p>${latest.items.map(r=>`<p>${H(r.title)}　${H(r.body)}</p>`).join('')}${prior?'请复制草稿，核对当前版本后再修订。':btn('retry','已核对，以新记录追加','check')}`
            warning.scrollIntoView({block:'nearest'})
            return
          }throw e
        }
        await saved('记录已保存')
      },actions:{retry:async form=>{
        const target=form.elements.work?.value||work
        if(form.dataset.work===target)versionMap.set(target,Number(form.dataset.acknowledge))
        form.requestSubmit()
      }}
    })
    if(form.elements.kind)form.elements.kind.onchange=()=>{if(['reject','change','hold','decision'].includes(form.elements.kind.value))el('why').open=true}
  }
  async function record(id,period={}){
    const r=await call('open_record',{id,...period}),w=get(r.work)
    const current=!period.at&&!period.known&&r.state==='current'&&!r.after&&!r.partialEdit
    const source=r.source||''
    const conversation=source.match(/^codex:\/\/threads\/([\da-f-]{36})(?:#turn-([\da-f-]{36}))?$/i)
    const path=source.startsWith(w?.folder+'/')?source.slice(w.folder.length+1).split('（')[0]:''
    const file=w?.documents.includes(path)
    const sections=(label,rows)=>rows?.length?`<section class="refs"><h3>${label}</h3>${rows.map(compactRecord).join('')}</section>`:''
    const ip=r.interpretation
    const evidence=ip?`<p class="muted">${H(ip.lane==='reference'?'仅作参考，不能当作正式决定':'当时的原话摘录')}</p>
       <blockquote class="original-quote">“${H(ip.quote)}”</blockquote>
       ${ip.validity?sub('适用时间',ip.validity.label+'，到期后仍需按当前授权判断。'):''}${ip.reading?sub('AI 的理解',ip.reading):''}${ip.caution?sub('适用范围',ip.caution):''}
       ${current?btn('correct','只改这一处','pen','soft'):''}`:''
    show((ip?semantic[ip.kind]||'原话':kinds[r.kind])+'　·　'+(stateLabel[r.state]||origins[r.origin]),`<button type="button" class="link" data-work="${r.work}">${I('book',16)}${H(short(r.workTitle))} ${I('next',14)}</button>
      <h1>${H(r.title)}</h1><p class="byline">${H(time(r.occurred,true))}　记录来源 · ${origins[r.origin]}</p>
      ${r.author||['decision','change','reject','hold'].includes(r.kind)?`<p class="byline attribution">${r.kind==='quote'?'发言人':'决定或提议人'} · ${H(r.author||'尚未核实')}${r.author?'（按记录署名）':''}</p>`:''}
      ${r.needsReview?'<p class="annotated">原先的依据有变化，下面是当时的记录。使用前请重新核对。</p>':''}
      ${r.partialEdit?`<p class="annotated">这条记录有部分更新。仍然有效的原文为“${H(r.partialEdit.remaining||'无')}”。</p>${r.partialEdit.changes.map(x=>viewLine({id:x.by},'改了这一项',x.topic,x.previous)).join('')}` :''}
      ${evidence||(!r.body?'':`<p class="bodycopy ${r.kind==='quote'?'quote':''}">${H(r.body)}</p>`)}
      ${r.frame?block('当时的 AI 方案',r.frame.checks.map(c=>`<p>${H(c)}</p>`).join('')+sub('边界',r.frame.avoid)):''}
      ${sub('为什么',r.reason)}${sub('仍然有效',r.keep)}${sub('下一步',r.next)}
      ${r.previous||r.after?action('对照前后版本','layers',`data-trace="${r.id}"`,'compareButton'):''}
      ${sections('替代了',r.previous?[r.previous]:[])}${sections(r.replacedBy?'后来改为':'待生效的变更',r.after?[r.after]:[])}
      ${sections('依据',r.references)}${sections('哪些记录引用了它',r.citedBy)}
      ${source?`<div class="source"><h3>出处</h3>${conversation?`<p>Codex 对话${conversation[2]?' · 已定位到这一轮':''}</p>`:`<p>${H(source)}</p>`}${file?action('查看本地原件','note',`data-id="${w.id}" data-doc="${H(path)}"`,'link'):btn('source',conversation?'复制对话位置':'复制出处','copy','link')}</div>`:''}
      <details><summary>时间与记录编号</summary><dl><dt>发生</dt><dd>${H(time(r.occurred,true))}</dd><dt>生效</dt><dd>${H(time(r.effective,true))}</dd><dt>录入</dt><dd>${H(time(r.recorded,true))}</dd></dl><code>${r.id}</code></details>
      <div class="formfoot">${current?btn('remove','撤回','back','link danger'):''}${btn('copy','复制','copy','link')}
      ${!period.at?btn('add','另记一条','add')+(current&&!ip&&r.kind!=='quote'?btn('edit','修订','pen','primary'):''):btn('today','查看现在','time','primary')}</div>`,
      {className:'reader',actions:{correct:()=>quickFix(r),edit:()=>write({work:r.work,prior:r}),add:()=>write({work:r.work,link:r}),remove:()=>write({work:r.work,prior:r,kind:'withdraw'}),copy:()=>copy([r.title,r.body,r.reason,r.keep,r.next].filter(Boolean).join('\n')),source:()=>copy(source),today:()=>record(r.id)}})
  }
  async function trace(id,period={}){
    const series=await call('trace',{id,...period})
    const trim=arr=>arr.map(r=>{
      const label=({current:'当前版',planned:'待生效',past:'已替代',withdrawn:'已撤回'})[r.state]
      return `<section class="edition ed-${r.state}"><div class="editiontop"><span>${I(r.state==='current'?'pin':'clock',16)}${label}</span><time>${time(r.occurred,true)}</time></div>
        <h2>${H(r.title)}</h2><p class="byline">${kinds[r.kind]}　${H(r.author||origins[r.origin])}</p>
        ${r.body?`<p class="bodycopy">${H(r.body)}</p>`:''}
        ${sub('为什么',r.reason)}${sub('仍然有效',r.keep)}${sub('下一步',r.next)}
        ${r.effective!==r.occurred?`<p class="help">生效于 ${time(r.effective,true)}</p>`:''}
        <button type="button" class="link" data-entry="${r.id}">查看记录与依据 ${I('right',16)}</button></section>`
    }).join('')
    show('前后版本 · '+short(get(series.work).title),
      `<p class="help">${period.at?'查看截至 '+time(series.at,true)+' 的变化。':'按实际替代顺序排列，其他决定不受影响。'}</p>
        ${series.before?action('更早版本','left',`data-trace="${series.before}"`,'soft'):''}
        <div class="editions">${trim(series.items)}</div>
        ${series.after?action('后续版本','right',`data-trace="${series.after}"`,'soft'):''}`,{className:'reader wide'})
  }
  async function documentRead(work,document,line,sha256,section,from,locate){
    if(locate){
      const positions=await call('open_document',{work,document,locate,sha256,offset:Number(from||0)})
      const links=positions.items.map(p=>`<button type="button" class="relatedsource" data-doc="${H(document)}" data-id="${H(work)}" data-line="${p.line}" data-offset="${p.offset}" data-sha="${positions.sha256}"><b>第 ${p.line} 行</b><span>从位置 ${p.offset} 附近阅读</span></button>`).join('')
      show('对照原件',`<p class="help">${H(positions.path)} · 按原文顺序列出，先核对前后条件和后续更正。</p>${links}${positions.nextOffset?btn('next','下一页','right'):''}`,
        {className:'reader',actions:{next:()=>documentRead(work,document,null,positions.sha256,null,positions.nextOffset,locate)}})
      return
    }
    const first=await call('open_document',{work,document,sha256,offset:Number(from||0),limit:4800})
    let offset=first.nextOffset
    const readable=!line&&!first.offset&&!offset&&/\.md$/i.test(first.path||document)&&!first.text.includes('```')
    const headings=[]
    function readingCopy(text){
      // Preserve exact source text separately, never turn workspace markup into executable HTML.
      return text.split(/\r?\n/).map((part,i)=>{
        if(!part.trim())return ''
        const m=part.match(/^(#{1,4})\s+(.+)/)
        if(m){
          headings.push({i,text:m[2]})
          const type=m[1].length===1?'h1':'h2'
          return `<${type} data-part="${i}">${H(m[2])}</${type}>`
        }
        if(part.startsWith('「')&&part.endsWith('」'))return `<blockquote>${H(part)}</blockquote>`
        return `<p>${H(part)}</p>`
      }).join('')
    }
    const exact=line?first.text.split('\n').map((s,i)=>i+first.line===+line?'<mark>'+H(s)+'</mark>':H(s)).join('\n'):H(first.text)
    const label=first.source?.title||(readable&&section?'阅读成果':document)
    const form=show(label,`<div class="origin-line"><span>${H(first.source?first.path:section?document:(get(work).folder||'工作区'))}　·　本地原件${first.offset?'　从第 '+first.line+' 行附近开始，前文未展示':''}</span>${readable?btn('switch','原始文本','note','link'):''}</div>
      ${readable?`<article class="reading-copy" id="original">${readingCopy(first.text)}</article>`:''}
      ${first.warning?'<p class="help">'+H(first.warning)+'</p>':''}
      <pre id="${readable?'rawText':'original'}" ${readable?'hidden':''}>${exact}</pre><div class="formfoot">${first.offset?btn('begin','从头阅读','book','link'):''}${btn('copy','复制原件路径','copy','link')}${offset?btn('more','继续阅读','book'):''}</div>`,{className:'reader wide',actions:{
      begin:()=>documentRead(work,document,null,first.sha256),
      copy:()=>copy([summary().health.root.replaceAll('\\','/'),first.path||[get(work).folder,document].filter(Boolean).join('/')].filter(Boolean).join('/')),
      switch:(_,button)=>{
        const art=form.querySelector('.reading-copy'),raw=form.querySelector('pre')
        art.hidden=!art.hidden
        raw.hidden=!art.hidden
        button.textContent=art.hidden?'阅读排版':'原始文本'
        box.scrollTop=0
      },
      more:async(_,button)=>{
        button.disabled=true
        try{
          const result=await call('open_document',{work,document,offset,sha256:first.sha256,limit:12000})
          offset=result.nextOffset
          form.querySelector('pre').append(result.text)
          if(!offset)button.hidden=true
        }finally{button.disabled=false}
      }
    }})
    const jump=section&&headings.find(h=>h.text===section)
    if(jump&&jump.i>5){
      const title=form.querySelector('[data-part="'+jump.i+'"]')
      box.scrollTop=title.offsetTop-form.querySelector('.dialogbar').offsetHeight-22
    }
    form.querySelector('mark')?.scrollIntoView({block:'center'})
  }
  async function method(id){
    const item=await call('methods',{id})
    show(item.name,`<p class="help">${H(item.group)}　·　${item.sha256.slice(0,12)} </p><pre>${H(item.text)}</pre>`,{className:'reader wide'})
  }
  async function pref(name){
    const v=await call('preferences')
    const label={assistant:'AI 的名字',owner:'怎么称呼你',preference:'沟通与工作偏好',theme:'桌面外观',capture:'保留对话线索',focus:'当前工作'}[name]
    const value=v.values[name]||''
    const sel={theme:{auto:'跟随时间',day:'日间',night:'夜间'},capture:{selected:'只摘录明确的改向或否决短句',off:'关闭自动摘录'},focus:{'':'不置顶',...titles()}}[name]
    const change=await call('preference_history',{name})
    show(label,(sel?pick(label,'value',sel,value):field(label,'value',value,'',name==='preference'?1400:42))+
      (name==='capture'?'<p class="help">仅作用于已启用的宿主事件。关闭后不再自动摘录，手动记录继续可用。</p>':'')+
      (change.items.length?`<details><summary>历史版本</summary>${change.items.map(c=>`<p>${time(c.recorded,true)} · ${origins[c.origin]}<br>${H(sel?.[c.value]||c.value||'清空')}</p>`).join('')}</details>`:'')+save('保存'),{
        focus:'[name="value"]',submit:async({value})=>{
          await call('set_preference',{name,value,expected:v.versions[name]||0})
          await saved('已更新')
        }})
  }
function find(){
    const form=show('搜索',`<label class="fieldsearch">${I('search')}<input type="search" autocomplete="off" placeholder="记得几个字就行，试试项目、原话或理由" id="q"></label><div id="matches"></div>`,{className:'finder',focus:'#q'})
    const handle=++searchId
    const input=form.querySelector('#q')
    const initial=()=>{el('matches').innerHTML=`<h3>最近查阅线索</h3>${summary().recent.slice(0,5).map(r=>row(r)).join('')||empty('可以搜索磁盘工作和本地记录。')}`}
    initial()
    input.oninput=()=>{
      clearTimeout(searchTimer)
      const query=input.value.trim()
      if(!query)return initial()
      searchTimer=setTimeout(async()=>{
        try{
          const res=await call('search',{query,limit:22})
          if(searchId!==handle||input.value.trim()!==query||!el('matches'))return
          const works=res.matches.slice(0,5).map(a=>get(a.id)).filter(Boolean)
          const block=s=>{
            const cases=s.practice,showWhole=!!(s.untrusted&&(cases||(!s.passages&&s.total<4800)))
            const label=cases?({tested:'已试用',retired:'已停用',candidate:'待验证'}[cases.status]+' · '+cases.reviewed):
              s.passages?s.passages+' 处命中':'第 '+s.line+' 行'
            return '<button type="button" class="relatedsource" data-doc="'+H(s.document)+'" data-id="'+H(s.work)+'" data-sha="'+H(s.sha256)+
              '" data-line="'+(showWhole?'':s.line)+'" data-offset="'+(showWhole||s.passages?0:s.offset)+'" data-locate="'+(!showWhole&&s.passages?H(query):'')+
              '"><b>'+H(get(s.work)?.title==='未归类的想法'?'工作区':get(s.work)?.title)+' · '+H(s.title||s.document)+' · '+H(label)+
              '</b><span>'+H(s.replacedBy?.length?'有后续更正，请同时查阅相关条目。':s.excerpt)+'</span></button>'
          }
          const sources=(res.sources||[]).map(block).join('')
          const unread=res.sourceScan?.unread?.length
          const coverage=unread?'<p class="help">有 '+unread+' 份候选原件尚未查到内容，需另核原件。</p>':''
          el('matches').innerHTML=coverage+`${res.items.length?'<h3>相关记录</h3>'+res.items.slice(0,5).map(r=>row(r)).join(''):''}${sources?'<h3>原件中的线索</h3>'+sources:''}${works.length?'<h3>相关工作</h3>'+works.map(workButton).join(''):''}${res.items.length>5?'<h3>更多记录</h3>'+res.items.slice(5).map(r=>row(r)).join(''):''}`||empty('没有匹配的内容。可以试试另一个说法。','search')
          const list=el('matches')
          const seen=new Set((res.sources||[]).map(s=>s.work+'@'+s.document))
          const offer=entry=>{
            if(!entry?.next)return
            const button=document.createElement('button')
            button.className='relatedsource'
            button.type='button'
            button.textContent='继续查项目原件'
            list.append(button)
            button.onclick=async()=>{
              button.disabled=true
              try{
                const more=await call('search',{query,limit:22,...entry.next})
                if(handle!==searchId||input.value.trim()!==query||list!==el('matches'))return
                const rows=(more.sources||[]).filter(s=>s.untrusted&&!seen.has(s.work+'@'+s.document))
                const next=more.sourceScan?.projects?.[0]
                button.remove()
                for(const r of rows){
                  seen.add(r.work+'@'+r.document)
                  list.insertAdjacentHTML('beforeend',block(r))
                }
                if(!rows.length||more.sourceScan?.unread?.length){
                  const hint=document.createElement('p')
                  hint.className='help'
                  hint.textContent=more.sourceScan?.unread?.length?'这一页有原件尚未核到。':'本页没有新的匹配。'
                  list.append(hint)
                }
                offer(next)
              }catch(e){button.disabled=false;toast(errorText(e))}
            }
          }
          offer(res.sourceScan?.projects?.[0])
        }catch(e){toast(errorText(e))}
      },130)
    }
    form.onsubmit=e=>{e.preventDefault();el('matches').querySelector('button')?.click()}
  }
  function summaryHtml(page){
    return `<div class="brief"><h3>${H(short(page.work.title))}</h3>${page.items.map(r=>`<button type="button" class="briefrow" data-entry="${r.id}"><span>${kinds[r.kind]}　${origins[r.origin]}${stateLabel[r.state]?' · '+stateLabel[r.state]:''}</span><b>${H(r.title)}</b><p>${H(r.body||r.reason||r.next)}</p></button>`).join('')||empty('还没有形成接续记录。') }<p class="help">${page.partial?'这里仅显示部分线索。':''}历史内容不能代替当前授权。</p></div>`
  }
  const textPage=p=>[p.work.title,...p.items.map(r=>[kinds[r.kind],stateLabel[r.state]||'',origins[r.origin],r.title,r.body,r.reason,r.keep,r.next,r.id].filter(Boolean).join(' · ')),p.note].join('\n')
  const viewLine=(item,label,text,note)=>`<button type="button" class="briefPart" data-entry="${H(item.id)}">${I(semanticGlyph[item.kind]||'book',18)}<span>${label?`<em>${H(label)}</em>`:''}<b>${H(text)}</b>${note?`<small>${H(note)}</small>`:''}</span>${I('next',15)}</button>`
  const block=(heading,content)=>content?`<section class="briefBlock"><h3>${H(heading)}</h3>${content}</section>`:''
  function quickFix(r){
    const p=r.interpretation,expected=get(r.work)?.expected??0
    const choices=Object.fromEntries(Object.entries(semantic).filter(([k])=>k!=='context'&&k!=='uncertain'))
    const start=Object.hasOwn(choices,p.kind)?p.kind:'interest'
    const form=show('只改「'+p.topic+'」',`
      <p class="help">这次只更正这一项，其他约定和过去的版本都会保留。</p>
      <label>这句话应该怎么理解<select name="kind">${selection(choices,start)}</select></label>
      <label>改成<textarea name="text" rows="3" maxlength="180" required>${H(p.quote)}</textarea></label>
      ${save('保存更正')}`,{focus:'textarea',submit:async input=>{
        await call('correct_point',{...input,id:r.id,expected})
        await saved('已更正这一处，其他约定保持原样')
      }})
    form.querySelector('textarea').select()
  }
  async function receipts(work){
    const page=await call('returns',{work,action:'inspect',limit:18})
    const type={delivery:'交付',blocker:'阻塞',learning:'学习',progress:'进展'}
    const why={use:'已采用',dismiss:'本阶段不适用',defer:'暂缓判断'}
    function items(rows){
      return rows.map(r=>`<article class="arrival"><strong>${H(r.title)}</strong><p class="muted">${type[r.category]}　${time(r.received,true)}　${H(why[r.resolution]||(r.state==='past'?'之前阶段':r.priority==='background'?'已记录':'等待当前接手者判断'))}</p>
      ${r.summary?`<p>${H(r.summary)}</p>`:''}${r.impact?`<p>${H(r.impact)}</p>`:''}${r.reason?`<p>判断依据　${H(r.reason)}</p>`:''}${r.keep?`<p>保留　${H(r.keep)}</p>`:''}
      ${r.evidence?`<details><summary>查看依据</summary><p>${H(r.evidence)}</p></details>`:''}</article>`).join('')
    }
    const earlier=items(page.history)
    show('工作回传',`<h1>${H(workName(work))}</h1>
      <p class="muted">${H(page.phaseLabel)}　${page.owner==='none'?'结果保存在工作下':'随当前接手的会话继续'}</p>
      ${block('正在等的事',page.pendingJobs.map(j=>`<p>${H(j.title)}　${j.status==='blocked'?'有阻塞':j.awaited?'等待交付':'后台进行中'}</p>`).join(''))}
      ${block('需要先处理',items(page.urgent))}
      ${block('由接手者判断',items(page.review))}
      ${earlier?`<details><summary>已处理及后台记录</summary><div id="oldArrivals">${earlier}</div>${page.nextBefore?btn('more','查看更多','clock'):''}</details>`:''}
      ${!page.pending&&!page.urgent.length&&!page.review.length?'<p class="muted">当前没有待处理的回传。</p>':''}
      ${page.changes.length?`<details><summary>接手与处理经过</summary>${page.changes.map(c=>`<p>${time(c.occurred,true)}　${H(({take:'继续工作',phase:'切换阶段',resolve:'处理来件',release:'暂时结束'})[c.kind]||'工作变化')}　${H(c.reason||c.label)}</p>`).join('')}</details>`:''}`,
      {className:'reader',actions:{more:async (form,button)=>{
        const more=await call('returns',{work,action:'inspect',before:page.nextBefore,limit:18})
        form.querySelector('#oldArrivals').insertAdjacentHTML('beforeend',items(more.history))
        page.nextBefore=more.nextBefore
        if(!more.nextBefore)button.remove()
      }}})
  }
  const workName=id=>short(get(id)?.title||'工作')
  async function brief(work){
    const b=await call('brief',{work,limit:16})
    const hp=b.handoff
    const part=r=>viewLine(r,semantic[r.kind]||'记录',r.reading||r.quote,[r.reading?'“'+r.quote+'”':r.topic,r.validity?.label].filter(Boolean).join(' · '))
    const plain=r=>viewLine(r,r.needsReview?'依据已变':kinds[r.kind],r.title,r.body||r.reason||r.note||(r.pointer?'打开完整记录核对':r.next))
    const plan=b.reading?.status==='assistant'&&(!b.latest||b.reading.time>=b.latest.time)?b.reading:null
    const j=b.judgment,project=b.projectPurpose,goal=b.goal
    const change=j&&['check-scope','recheck'].includes(j.status)
    const verdict=j&&({propose:'待验证的想法',open:'还需要核实',change:'换了做法',keep:'保留原方案',stop:'已停下',recheck:'依据变了','check-scope':'需要重新核对范围'})[j.status]
    const field=goal?.inputScope
    const label=field==='workspace'?'在工作台写下':field==='host'?'已核对当时原话，含义由 AI 整理':'摘自提交片段，整段原话未核对'
    const copyPoint=r=>[semantic[r.kind]||'记录',r.quote].join('　')
    const m=b.milestones,s=m?.latest,c=b.capabilities,o=m?.oldest
    const statuses={pending:'本版待验',regressed:'原来可用，本版未过',gap:'还缺证据',verified:'本版复验通过',recheck:'依据有变',paused:'实验暂缓',replaced:'已有替代'}
    const here=s?.state==='observed',previous=s&&(here?s.summary:'原结论需要重新核实')
    const track=c?.version&&[(c.active===c.version?'已采用':'候选')+' · '+c.version,
      (c.counts.verified||0)+' / '+c.total+' 项已复验',c.counts.replaced?c.counts.replaced+' 项已有替代':'',
      c.ready?'登记范围已核齐':'还有未通过或待核项'].filter(Boolean).join('　')
    const summaryLines=[s&&('上次做到　'+s.topic+'　'+previous),
      here&&'适用条件　'+s.applies,here&&'仍有例外　'+s.exception,here&&s.next&&'接下来　'+s.next,
      o&&('待核 '+m.open+' 项，最早一项　'+o.question+'　'+o.trigger),track,
      ...((c?.focus||[]).map(v=>statuses[v.status]+'　'+v.title))].filter(Boolean)
    const keepReading=(s||track)?`<section class="briefBlock checkpointView"><h3>上次做到哪里</h3>
      ${s?viewLine(s,s.topic,previous,here?s.lesson:'打开小结核对当时条件'):''}
      ${here?`<div class="checkpointTail"><p><b>适用</b>${H(s.applies)}</p><p><b>例外</b>${H(s.exception)}</p>
        ${s.next?'<p><b>接着看</b>'+H(s.next)+'</p>':''}
        <button class="link" type="button" data-entry="${H(s.proof)}">查看当时的依据 ${I('right',14)}</button></div>`:''}
      ${o?viewLine({id:o.id.split(':')[0]},'待核 '+m.open+' 项 · 最早一项'+(o.state==='recheck'?' · 原依据有变':''),o.question,o.trigger):''}
      ${track?`<p class="checkpointTrack">${H(track)}</p>
        ${(c.focus||[]).map(v=>{
          const detail='<span>'+H(v.title)+'</span><em>'+H(statuses[v.status])+'</em>'
          return v.proof?'<button type="button" class="checkpointFeature" data-entry="'+H(v.proof)+'" title="查看实测">'+detail+I('next',15)+'</button>':
            '<div class="checkpointFeature">'+detail+'</div>'
        }).join('')}
        ${c.total>c.focus.length?'<small>共 '+c.total+' 项，先列最需要核对的 '+c.focus.length+' 项。</small>':''}`:''}
      </section>`:''
    const text=[b.work.title,goal&&'这次想做到　'+(goal.body||goal.title),goal&&label,...summaryLines,
      ...b.active.filter(r=>r.id!==goal?.id).map(copyPoint),
      ...(b.boundaries?.items||[]).map(x=>'原有限制，仍需核对　'+(x.quote||'用 open_record 查 '+x.id)),
      project&&'项目用途，供核对　'+project.quote,
      j&&'AI 判断 · '+verdict,change?j.note:j?.finding,
      !change&&j?.selected&&'拟采用　'+j.selected,
      b.next&&'记录的下一步　'+b.next,
      b.references.length?'仅作参考':'',...b.references.map(copyPoint),
      b.priorDecisions.length?'更早的决定，需核对是否仍适用':'',...b.priorDecisions.map(r=>r.body||r.title),
      b.partial||b.moreCarry||b.nextReviewOffset?'这里只是摘要，继续前核对原件和当前要求。':''].filter(Boolean).join('\n')
    const purposeView=goal?`<button class="purposeLine" type="button" data-entry="${H(goal.id)}">
      <small>这次想做到</small><strong>${H(goal.body||goal.title)}</strong><span>${H(label)} ${I('right',14)}</span></button>`:''
    const reference=project?`<button type="button" class="projectLine" data-doc="${H(project.document)}" data-id="${H(project.sourceWork)}">
      <small>项目用途 · 仅供核对</small><span>${H(project.quote)}</span>${I('next',16)}</button>`:''
    const judgmentView=j?`<section class="briefBlock decisionLine"><h3>${H(verdict)}</h3>
      ${change?`<p>${H(j.note)}</p>`:`${j.status==='change'?`<p class="previousChoice">原先打算　${H(j.candidate)}</p>`:''}
      ${j.finding?`<p>${H(j.finding)}</p>`:''}
      ${j.selected?`<p><b>现在的做法</b>　${H(j.selected)}</p>`:j.status==='propose'||j.status==='open'?`<p>${H(j.next||j.probe)}</p>`:''}
      ${j.purposeReview?.scope==='subtask'?`<p class="annotated">这一步还没解决　${H(j.purposeReview.miss)}</p>`:''}`}
      <div><button type="button" class="link" data-entry="${H(j.id)}">看判断记录 ${I('right',14)}</button>
      ${j.proof?`<button type="button" class="link" data-entry="${H(j.proof)}">看核验依据 ${I('right',14)}</button>`:''}</div></section>`:''
    const primary=b.active.filter(x=>x.lane!=='pause'&&!['goal','request'].includes(x.kind))
    const purpose=b.active.filter(x=>['goal','request'].includes(x.kind)&&x.id!==goal?.id)
    const test=b.checkpoint
    const observation=test?.observed?block('上一次试下来',
      viewLine(test,test.status==='partial'?'还缺一些依据':'当时的观察',test.question,test.observed)+
      (test.expected?'<p>原先预期　'+H(test.expected)+'</p>':'')+
      (test.scope?'<p>适用范围　'+H(test.scope)+'</p>':'')):''
    show('接着看',`<h1>${H(workName(work))}</h1>
      ${purposeView}${keepReading}${reference}
      ${block('暂时不做',b.active.filter(x=>x.lane==='pause').map(part).join(''))}
      ${judgmentView}
      ${b.reading?.status==='recheck'?'<p class="annotated">原计划依赖的决定变了，需重新核对。</p>':''}
      ${plan?`<article class="briefBlock"><h3>AI 对这次工作的理解</h3><p>${H(plan.purpose)}</p><p>${H(plan.result)}</p><ul>${plan.checks.map(v=>`<li>${H(v)}</li>`).join('')}</ul>${plan.avoid?`<p>${H(plan.avoid)}</p>`:''}</article>`:''}
      ${b.next?block('下一步',`<p>${H(b.next)}</p>`):''}
      ${observation}
      ${block('已定和保留',primary.map(part).join(''))}
      ${block(goal?'其他要求':'这次想做到',purpose.map(part).join(''))}
      ${block('想法和参考',b.references.map(part).join(''))}
      ${b.boundaries?block('仍要留意的限制',`<p>${H(b.boundaries.note)}</p>`+b.boundaries.items.map(x=>viewLine(x,'核对后再用','原先的约定',x.quote||'内容较长，打开原记录核对')).join('')):''}
      ${block('需要重新核对',b.reviewAgain.filter(x=>!b.boundaries?.items.some(r=>r.id===x.id)).map(plain).join(''))}
      ${b.priorDecisions.length?`<details><summary>此前的决定和驳回</summary>${b.priorDecisions.map(plain).join('')}</details>`:''}
      ${b.results.length?`<details><summary>最近一次交件或核对</summary>${b.results.map(plain).join('')}</details>`:''}
      ${b.priorResults?`<details><summary>早些时候的稿件和验证</summary><p>${H(b.priorResults.note)}</p>${b.priorResults.items.map(plain).join('')}</details>`:''}
      ${hp&&(hp.generation||hp.pending||hp.counts.review||hp.counts.urgent)?`<button type="button" data-receipts="${work}" class="mini">${I('layers')}工作回传 · ${H(hp.phaseLabel)} ${I('next')}</button>`:''}
      ${b.priorGoals?.length?`<details><summary>旧目标，待核对</summary>${b.priorGoals.map(x=>viewLine(x,'未关联原话',time(x.time,true),'查看这条记录')).join('')}</details>`:''}
      ${!b.active.length&&!b.references.length&&!goal&&!project&&!j&&!b.priorGoals?.length&&!b.results.length&&!b.priorDecisions.length?empty('这项工作还没有记录。先打开原件，或记下一句目标。','book'):''}
      <div class="formfoot"><button type="button" data-work="${work}" class="link">进入工作 ${I('right')}</button>${btn('copy','复制摘要','copy','primary')}</div>`,
      {className:'reader wide',actions:{copy:()=>copy(text)}})
  }
  async function compose(work){
    const form=show('整理一句话',field('用平常的话说说想做什么','query','','例如，精简旧会话，别影响明天的工作。',16000,'required')+`<p class="help">本地查找关联资料和风险，不保存这段输入。最后的取舍由接手的模型结合原话判断。</p>
      <button type="submit" class="primary">整理线索 ${I('compose')}</button><div id="composeResult"></div>`,{focus:'textarea',className:'reader',submit:async({query})=>{
      const result=await call('compose',{work,query})
      const extracted=result.clauses.filter(x=>x.quantities?.length).slice(0,10).map(x=>['第 '+x.id+' 处',x.text])
      const text=[query,...extracted.map(([k,v])=>k+' · '+v),textPage(result.evidence),...(result.evidence.sources||[]).map(s=>s.path+(s.passages?' '+s.passages+' 处命中，按原查询列位置':' 第'+s.line+'行 ')+s.excerpt+'\nopen_document '+JSON.stringify({work:s.work,document:s.document,sha256:s.sha256,...(s.passages?{locate:query}:{offset:s.offset,limit:s.limit})})),...result.checks,result.instruction].join('\n\n')
      el('composeResult').innerHTML=`<h3>${extracted.length?'需要保留的数字和日期':'回看这件事'}</h3>${extracted.map(([k,v])=>sub(k,v)).join('')}<h3>试用时核对</h3>${result.checks.map(x=>`<p>${H(x)}</p>`).join('')}${btn('copy','复制给接手的 AI','copy','soft')}${summaryHtml(result.evidence)}${(result.evidence.sources||[]).map(s=>`<button type="button" class="relatedsource" data-doc="${H(s.document)}" data-id="${H(s.work)}" data-sha="${s.sha256}" data-line="${s.line}" data-offset="${s.passages?0:s.offset}" data-locate="${s.passages?H(query):''}"><b>${H(s.document)} · ${s.passages?s.passages+" 处命中":"第 "+s.line+" 行"}</b><span>${H(s.excerpt)}</span></button>`).join('')}`
      form.querySelector('[data-form-action="copy"]').onclick=()=>copy(text)
    }})
  }
  return {find,newWork,write,pref,record,trace,document:documentRead,method,brief,compose,receipts}
}
