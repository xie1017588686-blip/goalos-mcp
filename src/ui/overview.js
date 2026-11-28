const make=(tag,cls,text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
const issues=new Set(['returned','blocked','failed','stopped','no_receipt','missing','unconfirmed']);
function button(text,fn,cls='action-link'){
  const b=make('button',cls,text);b.type='button';b.onclick=fn;return b;
}
function shortName(name){return name?.replace(/[（(](?:接任主控|执行工位)[）)]$/,'')||'';}
function timeOf(iso){return iso?new Date(iso).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hour12:false}):'';}
function reason(o){
  if(o.state==='missing')return o.file;
  const text=(o.reason||'').replace(/^.*?(阻塞|退回)[｜|]\s*/,'').replace(/^《[^》]+》\s*/,'');
  return text||o.excerpt||'';
}
export function overviewView({t,label,showMessage,showDocument,feedback}){
  let scope='',filter='',opened=new Set();
  return function draw(item,faces,readOnly){
    const root=document.getElementById('overview-view');
    if(item?.scope!==scope){scope=item?.scope;filter='';opened.clear();root.scrollTop=0;}
    if(!item){root.replaceChildren(make('p','empty',t('选择一张任务查看进度。','Select a task.')));return;}
    const a=item.activity;
    if(!a.members.some(m=>m.name===filter))filter='';
    const results=a.outputs.filter(o=>!filter||o.seat===filter||o.history?.some(e=>shortName(e.who).toLowerCase()===filter.toLowerCase()));
    const members=a.members.filter(m=>!filter||m.name===filter);
    const passed=results.filter(o=>o.state==='accepted').length;
    const page=make('div','desk');
    const avatar=(name)=>make('i','portrait face'+(faces.get(name)??(a.members.find(m=>m.name===name)?.controller?0:1)));
    function disclosure(key,title,cls){
      const box=make('details',cls);box.open=opened.has(key);
      const top=make('summary','fold-title');top.append(title,make('i','caret'));box.append(top);
      box.ontoggle=()=>{if(box.isConnected){if(box.open)opened.add(key);else opened.delete(key);}};
      return box;
    }
    function heading(title,count){
      const h=make('h3','section-title',title);if(count!==undefined)h.append(make('span','mini-count',String(count)));return h;
    }
    const flagged=results.filter(o=>issues.has(o.state));
    const active=members.filter(m=>m.state==='running');
    const pendingReview=results.filter(o=>o.state==='submitted').length;
    const decision=results.length===1 && results[0].history?.findLast(e=>e.kind==='accepted');
    const title=make('div','desk-heading'),hero=make('section','summary-sheet');
    const cleanDone=results.length && results.length===passed && !a.partial;
    hero.dataset.tone=flagged.length?'attention':active.length?'running':cleanDone?'complete':'neutral';
    const headline=flagged.length?t(flagged.length+' 项交付需要处理',flagged.length+' deliveries need attention')
      : active.length?t(active.map(m=>m.name).join('、')+' 执行中',active.length+' seats working')
      : cleanDone && decision?t(results[0].seat+'已交稿，'+shortName(decision.who)+' 已验收',results[0].seat+' delivered · accepted by '+shortName(decision.who))
      : cleanDone?t('本轮交付已完成','Delivery complete'):pendingReview?t(pendingReview+' 项交付等候验收',pendingReview+' awaiting review'):t('任务进度','Task progress');
    title.append(make('h2','',headline));
    if(results.length)title.append(make('span','fraction',t(a.partial?'可核实 ':'已完成 ',a.partial?'Visible ':'Completed ')+passed+' / '+results.length));
    hero.append(title);
    if(results.length){const track=make('div','segment-track');track.setAttribute('aria-hidden','true');for(const o of results)track.append(make('i','seg-'+o.state));hero.append(track);}
    if(filter)hero.append(make('p','goal-sentence',t('当前成员 · ','Member · ')+filter));
    else if(a.goal)hero.append(make('p','goal-sentence',a.goal.match(/^.*?[。！？](?=.|$)/u)?.[0]||a.goal));
    page.append(hero);
    let bar;
    if(a.members.length){
      bar=make('div','team-filter');
      const choose=(name)=>{filter=name;draw(item,faces,readOnly);};
      const all=button(t('全部','All'),()=>choose(''),'seat-pill');all.setAttribute('aria-pressed',String(!filter));bar.append(all);
      for(const m of a.members){
        const chip=button('',()=>choose(m.name),'seat-pill');chip.prepend(avatar(m.name),document.createTextNode(m.name));
        chip.setAttribute('aria-pressed',String(filter===m.name));bar.append(chip);
      }
    }
    const words={dispatch:t('派单','Assigned'),running:t('接单','Acknowledged'),submitted:t('交稿','Submitted'),blocked:t('报告阻塞','Blocked'),accepted:t('验收通过','Accepted'),returned:t('退回','Returned')};
    function outputRow(o){
      const title=make('div','work-summary');
      const name=o.title.replace(/\.md$/i,'');
      const iconClass=o.state==='running'?'spin':o.state==='accepted'?'mark-ok':issues.has(o.state)?'mark-issue':'mark-idle';
      title.append(make('i','state-icon '+iconClass),make('strong','work-name',name));
      const owner=make('span','owner-chip');if(o.seat)owner.append(avatar(o.seat),document.createTextNode(o.seat));title.append(owner);
      const box=disclosure('output:'+o.seat+':'+(o.file||o.title),title,'work-row delivery');
      const line=make('div','work-line');line.append(make('span','state-label s-'+o.state,label(o.state)));
      const lastReview=o.history?.findLast(e=>e.kind==='accepted'||e.kind==='returned');
      if(lastReview && ['accepted','returned'].includes(o.state))line.append(make('span','reviewer',shortName(lastReview.who)+t(o.state==='accepted'?' 验收':' 退回',o.state==='accepted'?' reviewed':' returned')));
      const detail=reason(o);if(detail)line.append(make('span','result-preview',detail));
      box.firstChild.firstChild.append(line);
      const body=make('div','work-detail');
      if(o.excerpt)body.append(make('p','source-excerpt',o.excerpt));
      for(const e of o.history||[]){
        const evt=make('div','work-event');
        evt.append(make('span','event-label',words[e.kind]||label(e.kind)),button(e.who||o.seat,()=>showMessage(e.line)),make('time','event-time',timeOf(e.time)));
        body.append(evt);
      }
      const actions=make('div','row-tools');
      if(item.files[o.file])actions.append(button(t('打开原稿','Open file'),()=>showDocument(o.file)));
      if(o.last)actions.append(button(t('看回执','Receipt'),()=>showMessage(o.last)));
      if(!readOnly && issues.has(o.state) && a.members.find(m=>m.name===o.seat)?.selectable)actions.append(button(t('反馈给工位','Reply to seat'),()=>feedback(o.seat)));
      body.append(actions);box.append(body);return box;
    }
    for(const [name,subset] of [[t('正在执行','Running'),results.filter(o=>o.state==='running')],[t('需要处理','Needs attention'),flagged],[t('等待接续','Pending'),results.filter(o=>!issues.has(o.state)&&!['running','accepted'].includes(o.state))],[t('已完成','Completed'),results.filter(o=>o.state==='accepted')]]){
      if(!subset.length)continue;
      const group=make('section','work-group');group.append(heading(name,subset.length));
      const list=make('div','work-list');for(const o of subset)list.append(outputRow(o));
      group.append(list);page.append(group);
    }
    const uncovered=members.filter(m=>!m.controller && (!results.some(o=>o.seat===m.name)||((m.state==='running'||issues.has(m.state)) && !results.some(o=>o.seat===m.name && o.state===m.state))));
    if(uncovered.length){
      const group=make('section','work-group');group.append(heading(t('工位动态','Seat activity')));
      for(const m of uncovered){
        const row=make('div','seat-update');row.append(avatar(m.name),make('b','',m.name),make('span','',label(m.state)));
        if(m.reason||m.last)row.append(make('span','result-preview',m.reason||m.last));
        if(m.receipt||m.last)row.append(button(t('看回执','Receipt'),()=>showMessage(m.receipt||m.last)));
        group.append(row);
      }
      page.append(group);
    }
    if(a.takeover && (!filter||shortName(a.takeover.who).toLowerCase()===filter.toLowerCase())){
      const e=a.takeover;const row=button('',()=>showMessage(e.line),'handover');
      row.append(avatar(a.members.find(m=>m.controller)?.name),make('span','',shortName(e.who)+' '+t('已接任主控','took over as controller')),make('time','',timeOf(e.time)),make('i','caret'));
      page.append(row);
    }
    const steps=(a.steps||[]).filter(s=>!filter||s.seat===filter||shortName(s.author).toLowerCase()===filter.toLowerCase()||s.title.includes('@'+filter));
    if(steps.length){
      const title=heading(t('原单步骤','Assignment steps'),steps.length);
      const box=disclosure('steps',title,'steps-fold');const ol=make('ul','step-list');
      for(const s of steps){
        const li=make('li','');
        const icon=s.deliveryState ? (issues.has(s.deliveryState)?'mark-issue':s.deliveryState==='accepted'?'mark-ok':'mark-idle') : s.checked?'mark-ok':'mark-idle';
        li.append(make('span','step-number',s.number?s.number+'.':''),make('i',icon),make('span','',s.title));
        if(s.deliveryState)li.append(make('small','state-label s-'+s.deliveryState,label(s.deliveryState)));
        ol.append(li);
      }
      box.append(ol);for(const f of new Set(steps.map(s=>s.source)))box.append(button(f,()=>showDocument(f)));
      page.append(box);
    }
    if(!results.length && !uncovered.length && !steps.length && !a.takeover)page.append(make('p','empty',t('还没有可核对的分工记录。','No recorded assignments.')));
    if(bar){const team=make('section','team-section');team.append(heading(t('团队','Team'),a.members.length),bar);page.append(team);}
    root.replaceChildren(page);
  };
}
