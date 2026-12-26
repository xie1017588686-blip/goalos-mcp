// The studio is a projection of existing task records. No independent activity ledger.
const $ = id => document.getElementById(id);
const zh = document.documentElement.lang.startsWith('zh');
const t = (cn,en) => zh ? cn : en;
const words = {
  home:t('工作室','Studio'), workbench:t('工作台','Workbench'), projects:t('全部项目','Projects'),
  all:t('查看全部','See all'),recent:t('最近项目','Recent projects'),team:t('协作工位','Team'),
  pending:t('需要关注','Needs attention'),search:t('搜索项目和工单','Search projects & tasks'),
  new:t('新项目','New project'), close:t('关闭','Close'),back:t('返回','Back'),settings:t('工作室设置','Studio settings'),
  review:t('待验收','In review'),blocked:t('受阻','Blocked'),waiting:t('等前置任务','Waiting'),
  active:t('进行中','Active'),done:t('已完成','Complete'), archived:t('已归档','Archived'),
  queued:t('排队中','Queued'),unconfirmed:t('进程待核实','Unconfirmed'),running:t('执行中','Running'),
};
for (const node of document.querySelectorAll('[data-label]')) {
  node.title = words[node.dataset.label];
  node.setAttribute('aria-label',node.title);
}
for (const node of document.querySelectorAll('[data-word]')) node.textContent = words[node.dataset.word];
const make = (tag, cls='', text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
const btn = (cls, click, text)=>Object.assign(make('button',cls,text),{type:'button',onclick:click});
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use = document.createElementNS(svg.namespaceURI,'use');
  use.setAttribute('href','#'+name);
  svg.append(use);
  return svg;
}
function pref(key,value) {
  try {
    if (value === undefined) return localStorage.getItem('atelier.'+key);
    localStorage.setItem('atelier.'+key,value);
  } catch { /* Private windows can still run this session. */ }
}
const query = new URLSearchParams(location.search);
let lighting = ['day','night','auto'].includes(query.get('light')) ? query.get('light') : pref('light') || 'auto';
let nickname = (pref('name') || '').slice(0,12);
let quiet = pref('quiet') === 'on';
let snapshot, tasks, workers, alerts, live, activeScopes, previous, timer, controller;
const dialog = document.querySelector('dialog');
const pane = $('inside');
let activePanel = '';
let disconnected = false;
const positions = new Map();
function ambience() {
  const now=new Date(), hour=now.getHours();
  const night=lighting==='auto' ? hour<6 || hour>=19 : lighting==='night';
  const root=document.documentElement;
  root.dataset.scene = night ? 'night' : 'day';
  root.classList.toggle('still',quiet || document.hidden || !!workers?.some(w=>w.gpu));
  $('light').querySelector('use').setAttribute('href',night?'#moon':'#sun');
  const greeting = hour<6 || hour>=18 ? t('晚上好','Good evening') : hour<12 ? t('早上好','Good morning') : t('下午好','Good afternoon');
  $('hello').textContent = greeting+(nickname ? t('，',', ')+nickname : '');
  $('date').textContent = now.toLocaleDateString(zh?'zh-CN':'en-US',{weekday:'long',month:'long',day:'numeric'});
}
const open = (name, title, back) => {
  activePanel=name;
  $('caption').textContent=title;
  $('back').hidden=!back;
  $('back').onclick=back || null;
  pane.replaceChildren();
  if(!dialog.open) dialog.showModal();
  dialog.scrollTop=0;
};
const close = () => dialog.close();
$('close').onclick=close;
dialog.onclose=()=>{activePanel='';};
dialog.onclick=e=>{
  if(e.target!==dialog) return;
  const r=dialog.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) close();
};

function cover(project) {
  const frame=make('span','cover');
  const art=make('i','a'+project.art);
  frame.append(art);
  if (project.cover) {
    const img=make('img');
    img.alt=''; img.loading='lazy'; img.decoding='async';
    img.onerror=()=>img.remove();
    img.src='/api/atelier/cover?id='+encodeURIComponent(project.cover);
    frame.append(img);
  }
  return frame;
}
function stateOf(task) {
  if (task.state==='review'||task.state==='blocked') return task.state;
  if(activeScopes.has(task.scope)) return 'running';
  return task.waiting ? 'waiting' : task.state;
}
function reason(task) {
  return ({
    retest:t('待复测','Retest'),stale:t('证据变动','Evidence changed'),
    dependency:t('依据失效','Check dependencies'),awaiting_result:t('待结果','Awaiting results'),
    awaiting_review:t('待复核','Review results'),feedback:t('反馈待核','Check feedback'),
  })[task.recheck_reason] || t('状态待核','Check status');
}
function primaryTask(p) {
  return p.tasks.find(task=>['review','blocked'].includes(task.state))
    || p.tasks.find(task=>task.recheck) || p.tasks.find(task=>stateOf(task)==='running') || p.tasks.find(task=>task.state==='active') || p.tasks[0];
}
function taskLink(task, title, subtitle, state=stateOf(task), view='overview') {
  const link=make('a','tasklink');
  link.href='/?'+new URLSearchParams({scope:task.scope,view});
  const label=make('span');
  link.dataset.state=state;
  label.append(make('strong','',title),make('small','',subtitle));
  link.append(make('i','dot'),label,icon('arrow'));
  return link;
}
function projectInfo(p,back) {
  open('project',p.name,back);
  pane.dataset.id=p.id;
  pane.append(cover(p));
  if(!p.tasks.length) pane.append(make('p','empty',t('还没有工单','No tasks yet')));
  for (const task of p.tasks) pane.append(taskLink(task,task.name,words[stateOf(task)]));
}
function listing(focus=false) {
  open('list',words.projects);
  const input=make('input'), results=make('div');
  input.type='search';
  input.placeholder=words.search;
  input.setAttribute('aria-label',words.search);
  pane.append(input,results);
  const render=()=>{
    const q=input.value.trim().toLowerCase();
    results.replaceChildren();
    for(const p of snapshot.projects) {
      const matched=q ? p.tasks.filter(task=>task.name.toLowerCase().includes(q)) : [];
      if(!p.name.toLowerCase().includes(q) && !matched.length) continue;
      const item=btn('entry',()=>projectInfo(p,()=>{listing();pane.firstChild.value=input.value;pane.firstChild.oninput();}));
      const copy=make('span');
      copy.append(make('strong','',p.name),make('small','',t(p.tasks.length+' 张工单',p.tasks.length+' tasks')));
      item.append(cover(p),copy,icon('arrow'));
      results.append(item);
      if(q) for(const task of matched) results.append(taskLink(task,task.name,words[stateOf(task)]));
    }
    if(!results.children.length) results.append(make('p','empty',t('没有找到项目','No projects found')));
  };
  input.oninput=render; render();
  if(focus) input.focus();
}
function attention() {
  open('pending',words.pending);
  if (!alerts.length) pane.append(make('p','empty',t('暂无需要关注的工单。','No tasks need attention.')));
  for(const task of alerts) pane.append(taskLink(task,task.name,task.project+' · '+words[task.state]+(task.recheck?' · '+reason(task):'')));
}
function team() {
  open('team',words.team);
  if(!workers.length) pane.append(make('p','empty',t('暂无运行或排队中的工位。','No running or queued workers.')));
  for(const w of workers) {
    const task=tasks.get(w.scope);
    pane.append(taskLink(task,w.name+' · '+words[w.state],task.project+' / '+task.name,w.state,'members'));
  }
}
function field(form, label, value='', options) {
  const line=make('label','',label);
  const input=make(options?'select':'input');
  if (options) for (const [id,name] of Object.entries(options)) input.add(new Option(name,id));
  input.value=value;
  line.append(input); form.append(line);
  return input;
}
function settings(){
  open('settings',words.settings);
  const form=make('form');
  const name=field(form,t('怎么称呼你','Display name'),nickname);
  name.maxLength=8;
  const light=field(form,t('工作室光线','Lighting'),lighting,{
    auto:t('跟随本地时间','Local time'),day:t('日光','Daylight'),night:t('夜灯','Night')});
  const motion=field(form,t('动效','Motion'),quiet?'on':'off',{
    off:t('自动 · GPU 工位占用时静止','Auto · pause for GPU jobs'),on:t('始终静止','Always still')});
  form.append(make('p','',t('只保存在当前浏览器。','Saved in this browser only.')),make('button','primary',t('完成','Done')));
  form.onsubmit=e=>{
    e.preventDefault();
    nickname=name.value.trim(); lighting=light.value; quiet=motion.value==='on';
    pref('name',nickname); pref('light',lighting); pref('quiet',motion.value);
    ambience(); close();
  };
  pane.append(form);
}
function newProject(){
  open('new',words.new);
  if(snapshot.needsInit || snapshot.readOnly){
    pane.append(make('p','',snapshot.readOnly?t('工作区处于只读模式。','Read-only workspace.'):t('请先初始化工作区。','Initialize a workspace first.')));
    const link=make('a','primary',words.workbench); link.href='/?view=learning';pane.append(link);
    return;
  }
  const form=make('form');
  const project=field(form,t('项目名称','Project'));
  const task=field(form,t('第一张工单','First task'));
  const line=make('label','',t('想做点什么？','What would you like to make?'));
  const goal=make('textarea'); goal.rows=4; goal.maxLength=2400;
  line.append(goal);
  for(const input of [project,task]) {input.required=true;input.maxLength=80;}
  const hint=make('p','',t('只创建项目和工单文件。工位授权与派单由主控另行处理。','Creates files only. No worker authorization or dispatch.'));
  const save=make('button','primary',t('建立项目','Create project'));
  form.append(line,hint,save);
  form.onsubmit=async e=>{
    e.preventDefault();
    if(save.disabled)return;
    const title=project.value.trim(), name=task.value.trim();
    if(!title||!name||title.startsWith('.')||name.startsWith('.')||snapshot.projects.some(p=>p.name.toLowerCase()===title.toLowerCase())){
      hint.textContent=t('请填写新的项目名称和工单名称。','Choose a new project name and a task name.');return;
    }
    save.disabled=true;
    try{
      const res=await fetch('/api/workspace/init',{method:'POST',
        headers:{'Content-Type':'application/json','x-goalos-token':document.querySelector('meta[name=goalos-token]').content},
        body:JSON.stringify({mode:'new_task',newProject:true,project:title,task:name,goal:goal.value,authorize:false})});
      if(!res.ok)throw Error('create');
      if(form.isConnected)close();
      await refresh();
      const created=snapshot.projects.find(p=>p.name===title);
      if(created && !dialog.open)projectInfo(created);
    }catch{
      hint.textContent=t('创建未确认，请检查工作区与名称。','Creation not confirmed. Check the workspace and names.');
    }finally{save.disabled=false;}
  };
  pane.append(form); project.focus();
}
function draw(data) {
  snapshot=data;
  workers=data.workers;
  live=workers.filter(w=>w.state==='running');
  activeScopes=new Set(live.map(w=>w.scope));
  // Keep the three most visible placeholders distinct even if their ID hashes collide.
  const used=new Set();
  for(const p of data.projects){
    let art=parseInt(p.id.slice(-2),16)%4;
    if(!p.cover){
      if(used.size===4)used.clear();
      while(used.has(art))art=(art+1)%4;
      used.add(art);
    }
    p.art=art;
  }
  tasks=new Map();
  for(const p of data.projects)for(const task of p.tasks)tasks.set(task.scope,{...task,project:p.name});
  alerts=[...tasks.values()].filter(task=>task.recheck||['review','blocked'].includes(task.state));
  const reviews=alerts.filter(task=>task.state==='review').length;
  const n=data.projects.length;
  const status=[];
  if(reviews)status.push(t(reviews+' 项待验收',reviews+' in review'));
  const blocked=alerts.filter(x=>x.state==='blocked').length;
  if(blocked) status.push(t(blocked+' 项受阻',blocked+' blocked'));
  const check=alerts.filter(x=>x.recheck).length;
  if(check) status.push(t(check+' 项待跟进',check+' tasks to revisit'));
  if(live.length)status.push(t(live.length+' 个工位在工作',live.length+' running'));
  $('summary').textContent=status.join(t('，',', ')) ||
    (n?t('工作室里有 '+n+' 个项目。',n+' projects in your studio.'):t('从第一个想法开始。','Start with an idea.'));
  $('bellBtn').classList.toggle('notify',!!alerts.length);
  const action=$('action');
  action.firstChild.textContent=alerts.length?t('查看工单','View tasks'):live.length?words.team:n?t('浏览项目','Browse projects'):words.new;
  action.onclick=alerts.length?attention:live.length?team:n?()=>listing():newProject;
  const desks=$('desks'), room=document.querySelector('.room');
  desks.replaceChildren(); room.replaceChildren();
  // Slot order is presentation only. Prefer to keep each live worker at the same desk.
  const available = new Set(['write','media','art']);
  const featured = live.slice(0,3);
  for (const w of featured) {
    const key=w.scope+'|'+w.name;
    if (available.has(positions.get(key))) {
      w.slot=positions.get(key); available.delete(w.slot);
    }
  }
  positions.clear();
  for(const w of featured){
    if(!w.slot){
      w.slot=available.values().next().value;
      available.delete(w.slot);
    }
    positions.set(w.scope+'|'+w.name,w.slot);
    room.append(make('i','occupied '+w.slot));
    const tag=make('a','desk '+w.slot);
    const task=tasks.get(w.scope);
    tag.href='/?'+new URLSearchParams({scope:w.scope,view:'members'});
    tag.title=[w.name,task.project,task.name].join(' · ');
    tag.dataset.state='running';
    tag.append(make('i','dot'),make('span','',w.name)); desks.append(tag);
  }
  const cards=$('cards');
  cards.replaceChildren();
  for(const p of data.projects.slice(0,3)){
    const card=btn('project',()=>projectInfo(p));
    const label=make('span','name');
    label.append(make('b','',p.name),icon('arrow'));
    const task=primaryTask(p), status=make('span','meta');
    if(task){
      status.dataset.state=stateOf(task);
      status.append(make('i','dot'),make('span','',(task.recheck?reason(task):words[status.dataset.state])+' · '+task.name));
    } else status.append(make('span','',t('暂无工单','No tasks yet')));
    card.append(cover(p),label,status); cards.append(card);
  }
  if(!n)cards.append(btn('empty',newProject,t('＋ 创建第一个项目','＋ Start a project')));
  ambience();
  if(dialog.open){
    const scroll=dialog.scrollTop;
    if(activePanel==='team')team();
    if(activePanel==='pending')attention();
    if(activePanel==='list')pane.firstChild.oninput();
    if(activePanel==='project'){
      const p=data.projects.find(p=>p.id===pane.dataset.id);
      if(p)projectInfo(p,$('back').onclick);else close();
    }
    dialog.scrollTop=scroll;
  }
}
function offline(){
  disconnected=true;
  $('desks').replaceChildren();
  document.querySelector('.room').replaceChildren();
  $('cards').replaceChildren();
  $('bellBtn').classList.remove('notify');
  if(dialog.open && !['new','settings'].includes(activePanel)) close();
  $('summary').textContent=t('暂时无法连接工作室。','Studio is offline.');
  $('action').firstChild.textContent=t('重新连接','Reconnect');
  $('action').onclick=refresh;
}
async function refresh(){
  clearTimeout(timer);
  controller?.abort();
  if(document.hidden)return;
  const request=controller=new AbortController();
  const timeout=setTimeout(()=>request.abort(),12000);
  try{
    const response=await fetch('/api/atelier',{signal:request.signal});
    if(!response.ok)throw Error('offline');
    const raw=await response.text();
    if(controller!==request||document.hidden)return;
    if(disconnected||raw!==previous)draw(JSON.parse(raw));else ambience();
    previous=raw; disconnected=false;
  }catch{if(controller===request&&!document.hidden)offline();}
  finally{
    clearTimeout(timeout);
    if(controller===request&&!document.hidden)timer=setTimeout(refresh,workers?.some(w=>w.gpu)?30000:10000);
  }
}
function pause(){
  clearTimeout(timer);
  controller?.abort(); controller=null;
  document.documentElement.classList.add('still');
}
document.addEventListener('visibilitychange',()=>document.hidden?pause():refresh());
window.addEventListener('pagehide',pause);
window.addEventListener('pageshow',event=>{if(event.persisted)refresh();});
$('home').onclick=()=>{close();window.scrollTo(0,0);refresh();};
$('light').onclick=settings;
function ready(fn){return ()=>snapshot&&!disconnected?fn():refresh();}
$('team').onclick=ready(team);
$('folder').onclick=$('browse').onclick=ready(listing);
$('search').onclick=ready(()=>listing(true));
$('add').onclick=ready(newProject);
$('bellBtn').onclick=ready(attention);
document.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!dialog.open){
    event.preventDefault(); $('search').click();
  }
});
ambience();
refresh();
