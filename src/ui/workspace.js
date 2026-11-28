import { appendedLines, movement, boardPosts } from './board-events.mjs';
import {activityControls} from './activity.js';
const el = id => document.getElementById(id);
const make = (tag, cls, value) => { const e=document.createElement(tag); e.className=cls; e.textContent=value ?? ''; return e; };
const words = {
  zh:{projects:'项目',workspace:'工作区',graph:'协作图',docs:'任务原件',team:'工位协作',board:'留言板',original:'打开原件 ↗',message:'消息传递',online:'本机已连接',offline:'正在连接本机',controller:'主控',worker:'工位',noTask:'这个项目还没有任务记录。',quiet:'本任务还没有留言。',noFiles:'本任务还没有 Markdown 原件。',none:'尚无主控或工位记录',active:'在途',done:'已结束',fromBoard:'留言记录',noController:'主控未登记'},
  en:{projects:'Projects',workspace:'Workspace',graph:'Team graph',docs:'Documents',team:'Team activity',board:'Message board',original:'Open document ↗',message:'Message delivery',online:'Connected locally',offline:'Connecting',controller:'Controller',worker:'Worker',noTask:'This project has no task records.',quiet:'No messages for this task yet.',noFiles:'No Markdown documents for this task.',none:'No controller or worker records',active:'Working',done:'Finished',fromBoard:'On the board',noController:'No controller recorded'}
};
let w=words.zh, stream, state, selectedProject, selectedFile, pane='board', previousBoard, previousScope, lastNodes='';
const expanded = new Set();
let navigationKey='', feedKey='', faceMap=new Map();
let nodes=new Map(), connections=[];
const recipients=row=>[...new Set([...row.text.matchAll(/(?:^|\s|[｜|])@([\p{L}\p{N}_-]+)/gu)].map(m=>m[1]))];
function showMessage(text) {
  el('message-search').value='';el('message-from').value='';el('message-to').value='';
  showPane('board');
  if(state)render(state);
  const row=[...el('feed').querySelectorAll('.chat-row')].findLast(r=>r.dataset.text?.includes(text));
  if(row){row.querySelector('details').open=true;requestAnimationFrame(()=>row.scrollIntoView({block:'center'}));}
  else showPane('docs',boardName(currentItem()));
}
const controls=activityControls({showDocument:f=>showPane('docs',f),showBoard:()=>showPane('board'),showMessage});
function open(scope, doc) {
  stream?.close(); previousBoard=null; selectedFile=doc;
  const query=new URLSearchParams();
  if(scope) query.set('scope',scope);
  if(doc) query.set('document',doc);
  const source=stream=new EventSource('/api/workspace/events?'+query);
  source.onerror=()=>{if(stream===source)controls.offline();};
  source.addEventListener('snapshot',ev=>{if(stream===source) render(JSON.parse(ev.data))});
}
function showPane(next, doc) {
  pane=next;
  document.querySelector('.page').classList.toggle('live-layout',next==='live');
  el('overview-view').hidden=!['overview','live'].includes(next);
  el('progress').hidden=['overview','live'].includes(next)||!currentItem();
  el('composer').hidden=next!=='board'||!currentItem();
  el('board-view').hidden=next!=='board';
  el('graph-view').hidden=!['graph','live'].includes(next);
  el('doc-view').hidden=next!=='docs';
  for(const name of ['overview','board','graph','docs']) el(name+'-tab').setAttribute('aria-pressed',String(next===name||(next==='live'&&name==='graph')));
  el('live-toggle').textContent=next==='live'?(w===words.zh?'收起概览':'Hide overview'):(w===words.zh?'同步看概览':'Show overview');
  const item=currentItem();
  if(next==='docs' && item) {
    const file=doc ?? (selectedFile && item.files[selectedFile] ? selectedFile : boardName(item) ?? Object.keys(item.files)[0]);
    if(file && (file!==selectedFile || !state.text)) { el('body').textContent='';open(item.scope,file); }
  } else requestAnimationFrame(layout);
}
const boardName=item=>Object.keys(item?.files??{}).find(f=>/^(留言板|board)\.md$/i.test(f));
const currentItem=()=>state?.item && state.item.project===selectedProject ? state.item : null;
function opts(select, rows, value) {
  select.replaceChildren(...rows.map(([key,label])=>new Option(label,key,false,key===value)));
  select.disabled=!rows.length;
}
function drawNodes(item, lines) {
  const seats=new Map((item?.activity?.members??[]).filter(m=>!m.controller).map(m=>[m.name,m.state]));
  const ctrl=item?.controller?.engine;
  if(item?.activity?.edges.some(e=>e.from==='Owner') && !seats.has('Owner'))seats.set('Owner','board');
  const signature=JSON.stringify([selectedProject,item?.scope,ctrl,[...seats],[...faceMap]]);
  if(signature===lastNodes) return;
  lastNodes=signature;nodes=new Map();el('links').replaceChildren();
  const grid=el('nodes');grid.replaceChildren();
  if(!item || (!seats.size && !ctrl)) {grid.append(make('p','empty',item?w.none:w.noTask));return;}
  const left=make('div','column'),right=make('div','column');grid.append(left,right);
  function card(parent,id,label,role,face) {
    const b=make('button','agent');b.type='button';
    const avatar=make('span','portrait face'+face);
    b.append(avatar,make('b','',label),make('small','',role)); parent.append(b);nodes.set(id,avatar);
    b.onclick=()=>{const m=item.activity?.members.find(m=>m.name===id||(!id&&m.controller));if(m?.brief)showMessage(m.brief);else el('members').click();};
  }
  card(left,'',ctrl??w.controller,ctrl?w.controller:w.noController,0);
  for(const [seat,status] of seats) card(right,seat,seat,seat==='Owner'?'Owner':w===words.zh?({running:'执行中',queued:'排队',accepted:'已验收',submitted:'已交稿',blocked:'阻塞',retired:'已退役',ended:'进程已结束',failed:'执行失败',recorded:'有派单记录',ack:'已签收'}[status]??status):status,faceMap.get(seat)??1);
  requestAnimationFrame(layout);
}
function layout() {
  const base=el('particles').getBoundingClientRect();if(!base.width) return;
  const point=n=>{const r=n.getBoundingClientRect();return [r.left+r.width/2-base.left,r.top+r.height/2-base.top]};
  connections=[];const wires=[];
  const item=currentItem(), edges=new Map();
  for(const edge of item?.activity?.edges??[]){
    const resolve=name=>name===item.controller?.engine||name==='主控'?'':name;
    const from=resolve(edge.from),to=resolve(edge.to);
    if(from!==to && nodes.has(from)&&nodes.has(to))edges.set(JSON.stringify([from,to]),{from,to,edge});
  }
  for(const {from,to,edge} of edges.values()){
    const a=point(nodes.get(from)),b=point(nodes.get(to)),dx=b[0]-a[0],dy=b[1]-a[1];
    const wire=make('button','wire');wire.type='button';wire.title=edge.from+' → '+edge.to;
    wire.setAttribute('aria-label',wire.title);wire.onclick=()=>showMessage(edge.line);
    Object.assign(wire.style,{left:a[0]+'px',top:a[1]+'px',width:Math.hypot(dx,dy)+'px',transform:'rotate('+Math.atan2(dy,dx)+'rad)'});
    wires.push(wire);connections.push({a,b,...edge,returning:to===''});
  }
  el('links').replaceChildren(...wires);
  el('try-motion').disabled=!connections.length || matchMedia('(prefers-reduced-motion: reduce)').matches;
}
function pulse(link,index,preview=false) {
  if(!link || !['graph','live'].includes(pane) || (document.hidden && !preview) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const {a,b}=link;
  for(let k=0;k<3;k++) {
    const dot=make('i','light');el('particles').append(dot);
    if(link.returning) dot.style.background='#67a184';
    const transform=(p)=>'translate('+p[0]+'px,'+p[1]+'px) scale('+(1-.18*k)+')';
    const anim=dot.animate([{transform:transform(a),opacity:0},{offset:.13,opacity:1},{offset:.86,opacity:1},{transform:transform(b),opacity:0}],{duration:730,delay:index*170+k*70,easing:'ease-in-out',fill:'both'});
    anim.onfinish=anim.oncancel=()=>dot.remove();
  }
}
function setMenu(opened) {
  el('sidebar').classList.toggle('open',opened);
  el('menu').setAttribute('aria-expanded',String(opened));
  el('scrim').hidden=!opened;
}
function renderNav(projects, item) {
  const key=JSON.stringify([projects.map(p=>[p.name,p.tasks.map(t=>t.scope)]),[...expanded],item?.scope,selectedProject]);
  if(key===navigationKey)return;
  navigationKey=key;
  const groups=projects.map(p=>{
    const group=make('div','project-group');
    const btn=make('button','project-button');
    btn.setAttribute('aria-expanded',String(expanded.has(p.name)));
    btn.append(make('i','chevron'),make('i','folder'),make('span','nav-label',p.name));
    btn.onclick=()=>{
      if(expanded.has(p.name))expanded.delete(p.name);
      else expanded.add(p.name);
      if(!p.tasks.length) {
        selectedProject=p.name; previousBoard=null; showPane('board'); setMenu(false); render(state);
      } else renderNav(projects,currentItem());
    };
    group.append(btn);
    if(expanded.has(p.name)) for(const task of p.tasks) {
      const link=make('button','task-link');link.title=task.name;
      link.append(make('span','nav-label',task.name));
      if(task.scope===item?.scope)link.setAttribute('aria-current','page');
      link.onclick=()=>{
        selectedProject=p.name;setMenu(false);showPane('overview');
        open(task.scope);
      };
      group.append(link);
    }
    return group;
  });
  el('projects').replaceChildren(...groups);
}
function assignFaces(item, posts, lines) {
  const names=new Set(item?.workers?.map(r=>r.name));
  for(const line of lines){const m=movement(line);if(m)names.add(m.seat);}
  for(const row of posts)if(row.author)names.add(row.author);
  const ctrl=item?.controller?.engine?.toLowerCase();
  const map=new Map();
  const used=new Set([0]);
  for(const name of [...names].sort()) {
    if(ctrl && (name.toLowerCase()===ctrl || name.toLowerCase().startsWith(ctrl+'（'))) {map.set(name,0);continue;}
    let hash=0;
    for(const character of name)hash=(hash*31+character.codePointAt(0))>>>0;
    let face=1+hash%9;
    for(let n=0;n<9 && used.has(face);n++)face=1+face%9;
    used.add(face);map.set(name,face);
  }
  return map;
}
function drawFeed(item,posts,board) {
  const area=el('board-view'), oldScope=area.dataset.scope;
  const search=el('message-search'),from=el('message-from'),to=el('message-to');
  if(oldScope!==item?.scope){search.value='';from.value='';to.value='';}
  const zh=w===words.zh;
  search.placeholder=zh?'搜索留言':'Search messages';search.setAttribute('aria-label',search.placeholder);
  function choices(select,title,names){
    const current=select.value;
    const values=[...new Set(names)].filter(Boolean);
    const signature=JSON.stringify([title,values]);
    if(select.dataset.items!==signature){
      opts(select,[['',title],...values.map(v=>[v,v])],values.includes(current)?current:'');
      select.dataset.items=signature;select.setAttribute('aria-label',title);
    }
  }
  choices(from,zh?'所有发言人':'All senders',posts.map(p=>p.author));
  choices(to,zh?'所有被提及者':'All mentions',posts.flatMap(recipients));
  const query=search.value.trim().toLowerCase();
  const filtered=!!(query||from.value||to.value);
  if(filtered)posts=posts.filter(p=>(!from.value||p.author===from.value) && (!to.value||recipients(p).includes(to.value)) && (!query||[p.text,p.author].join(' ').toLowerCase().includes(query)));
  const key=JSON.stringify([item?.scope,board,Object.keys(item?.files??{}),item?.controller?.engine,[...faceMap],query,from.value,to.value]);
  if(key===feedKey)return;
  const opened=new Set(oldScope===item?.scope ? [...area.querySelectorAll('details[open]')].map(d=>d.dataset.key) : []);
  const follow=!oldScope || oldScope!==item?.scope || area.scrollHeight-area.clientHeight-area.scrollTop<70;
  area.dataset.scope=item?.scope??'';
  feedKey=key;
  const rows=[];
  if(item?.board_partial)rows.push(make('p','stamp',w===words.zh?'当前显示最近留言':'Showing recent messages'));
  let previousDay='';
  const duplicates=new Map();
  for(const row of posts) {
    const date=row.time?new Date(row.time):null;
    const dated=date && Number.isFinite(date.getTime());
    const day=dated?date.toLocaleDateString(document.documentElement.lang,{month:'long',day:'numeric'}):'';
    if(day && previousDay!==day){rows.push(make('div','stamp',day));previousDay=day;}
    const article=make('article','chat-row'), content=make('div','chat-content');
    article.dataset.text=row.text;
    const avatar=row.author?make('span','portrait face'+faceMap.get(row.author)):make('i','unsigned');
    const byline=make('div','byline');
    byline.append(make('b','',row.author??(w===words.zh?'未署名':'Unsigned')));
    const to=row.text.match(/^\s*@([\p{L}\p{N}_-]+)\s/u)?.[1] || row.text.match(/[｜|]\s*@([\p{L}\p{N}_-]+)\s*$/u)?.[1];
    if(to)byline.append(make('span','post-to','→ @'+to));
    if(dated)byline.append(make('time','',date.toLocaleTimeString(document.documentElement.lang,{hour:'2-digit',minute:'2-digit'})));
    const bubble=make('div','bubble');
    for(const part of row.text.split(/(《[^《》\n]+》|[\p{L}\p{N}_-]+\.md\b|@[\p{L}\p{N}_-]+)/u)){
      const file=part.replace(/^《|》$/g,'');
      if(Object.hasOwn(item.files,file)){const b=make('button','file-link',part);b.onclick=()=>showPane('docs',file);bubble.append(b);}
      else bubble.append(part.startsWith('@')?make('span','mention',part):document.createTextNode(part));
    }
    const detail=make('details','post-detail');
    const identity=JSON.stringify([row.time,row.author,row.time?'':row.text]);
    const index=duplicates.get(identity)??0;
    duplicates.set(identity,index+1);
    detail.dataset.key=identity+index;
    detail.open=opened.has(detail.dataset.key);
    const summary=make('summary','post-head');
    const preview=make('span','post-preview',row.text);
    const fold=make('span','post-fold');
    fold.append(make('span','more',w===words.zh?'展开':'Expand'),make('span','less',w===words.zh?'收起':'Collapse'));
    byline.append(fold);summary.append(byline,preview);detail.append(summary,bubble);
    content.append(detail); article.append(avatar,content); rows.push(article);
  }
  el('feed').replaceChildren(...(rows.length?rows:[make('p','empty',filtered?(zh?'没有匹配的留言。':'No matching messages.'):item?w.quiet:w.noTask)]));
  if(follow && pane==='board' && !filtered)requestAnimationFrame(()=>{area.scrollTop=area.scrollHeight});
}
function render(next) {
  state=next;w=words[next.lang]??words.zh;
  document.documentElement.lang=next.lang==='en'?'en':'zh-CN';
  document.querySelectorAll('[data-i]').forEach(n=>n.textContent=w[n.dataset.i]);
  el('try-motion').textContent=next.lang==='en'?'Replay last connection':'重看最近传递';
  const projects=state.projects;
  if(!projects.some(p=>p.name===selectedProject)) {
    selectedProject=state.item?.project??projects[0]?.name;expanded.add(selectedProject);
  }
  const item=currentItem();
  el('crumb').textContent=selectedProject??w.workspace;el('title').textContent=item?.task??selectedProject??w.workspace;
  renderNav(projects,item);
  el('live-toggle').textContent=pane==='live'?(next.lang==='en'?'Hide overview':'收起概览'):(next.lang==='en'?'Show overview':'同步看概览');
  const recent=item?.activity?.edges.at(-1);
  el('graph-message').hidden=!recent;
  if(recent){el('graph-direction').textContent=recent.from+' → '+recent.to;el('graph-text').textContent=recent.line;}
  if(previousScope!==item?.scope)el('particles').replaceChildren();
  const board=item?.board??'',lines=board.split(/\r?\n/);
  const delta=previousScope===item?.scope?appendedLines(previousBoard,board):[];
  previousBoard=board;previousScope=item?.scope;
  const posts=boardPosts(board);
  faceMap=assignFaces(item,posts,lines);
  const avatars=(item?.activity?.members??[]).map(m=>m.controller?0:faceMap.get(m.name)??1).slice(0,4);
  el('members').replaceChildren(...avatars.map(face=>make('span','portrait face'+face)));
  el('members').append(make('small','member-count',String(item?.activity?.members.length??0)));
  drawNodes(item,lines);layout();
  delta.map(line=>connections.findLast(c=>c.line===line)).filter(Boolean).slice(-10).forEach((link,i)=>pulse(link,i));
  drawFeed(item,posts,board);
  el('open-board').disabled=!boardName(item);
  const files=Object.keys(item?.files??{}); opts(el('files'),files.map(f=>[f,f]),selectedFile??boardName(item));
  el('body').textContent=!item?w.noTask:selectedFile&&!Object.hasOwn(item.files,selectedFile)
    ? (w===words.zh?'原件已移走或改名：':'File moved or renamed: ')+selectedFile
    : next.text??item.board??w.noFiles;
  controls.render(next,item,faceMap);
}
el('files').onchange=()=>showPane('docs',el('files').value);
el('open-board').onclick=()=>showPane('docs',boardName(currentItem()));
for(const id of ['message-search','message-from','message-to'])el(id).oninput=()=>{if(state)render(state);};
el('try-motion').onclick=()=>{
  const link=connections.at(-1);
  if(!link)return;
  pulse(link,0,true);
};
el('docs-tab').onclick=()=>showPane('docs');el('graph-tab').onclick=()=>showPane('graph');
el('live-toggle').onclick=()=>showPane(pane==='live'?'graph':'live');
el('board-tab').onclick=()=>showPane('board');
el('overview-tab').onclick=()=>showPane('overview');
el('menu').onclick=()=>setMenu(!el('sidebar').classList.contains('open'));
el('scrim').onclick=()=>setMenu(false);
document.addEventListener('keydown',event=>{if(event.key==='Escape')setMenu(false)});
new ResizeObserver(layout).observe(el('nodes'));
const initial=new URLSearchParams(location.search);
showPane(['board','graph','docs','live'].includes(initial.get('view')) ? initial.get('view') : 'overview');
open(initial.get('scope'));
