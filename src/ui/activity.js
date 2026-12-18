import {overviewView} from './overview.js';
const $ = id => document.getElementById(id);
const node = (tag,text,cls='') => Object.assign(document.createElement(tag),{textContent:text,className:cls});
const labels = {
  received:['已收件 · 待验收','Received · awaiting review'], reopened:['已重开','Reopened'],
  partial_delivery:['部分已交稿','Partially submitted'], recheck:['原件待复验','Recheck file'],
  pending:['待接单','Pending'],recorded:['有派单记录','On record'],controller:['接任主控','Controller'],
  queued:['排队中','Queued'],running:['执行中','Working'],ack:['已签收','Acknowledged'],submitted:['已交稿 · 待核验','Submitted · awaiting review'],
  accepted:['已完成','Accepted'],returned:['需返修','Returned'],missing:['缺少原件','Missing file'],blocked:['有阻塞回执','Blocked'],
  failed:['执行失败','Failed'],stopped:['已停止','Stopped'],retired:['已退役','Retired'],ended:['进程已结束','Process ended'],
  unconfirmed:['运行状态待核实','Unconfirmed process'],no_receipt:['已退出 · 未交稿','Exited without delivery']
};
export function activityControls({showDocument,showMessage,showBoard,showContext,preview}) {
  let item, en=false, readOnly=true, health='offline', sending=false, starting=false, previousScope,signature='';
  let faces=new Map(), reachable=true;
  const t=(zh,english)=>en?english:zh;
  const label=key=>labels[key]?.[Number(en)]??key;
  const token=document.querySelector('meta[name="goalos-token"]').content;
  const http=async (url,body)=>{
    const response=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','x-goalos-token':token},body:JSON.stringify(body)});
    if(!response.ok)throw new Error((await response.json()).error??response.status);
    return response.json();
  };
  function syncSend() {
    const target=item?.activity?.members.find(m=>m.name===$('recipient').value && m.selectable);
    $('send').disabled=readOnly||sending||!reachable||!target||!$('message').value.trim()||(target.delivery==='worker' && health!=='online');
  }
  function paintHealth() {
    const button=$('watch-start');
    button.dataset.state=reachable?health:'offline';
    $('connection').textContent=!reachable?t('工作台连接中断','Workbench disconnected'):
      readOnly?t('只读预览','Read-only preview'):
      health==='online'?t('派单监听在线','Watcher online'):health==='starting'?t('正在启动监听','Starting watcher'):
      health==='degraded'?t('监听扫描异常','Scan failed'):t('监听离线 · 重新启动','Watcher offline · Start');
    button.disabled=readOnly||!reachable||starting||['online','starting'].includes(health);
    syncSend();
  }
  async function probe() {
    try {const result=await http('/api/watcher');health=result.state;readOnly=result.readOnly;reachable=true;}
    catch {reachable=false;}
    paintHealth();
  }
  setInterval(()=>{if(!document.hidden)probe();},2500);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)probe();});
  $('watch-start').onclick=async()=>{
    starting=true;paintHealth();
    try {await http('/api/watcher/start',{});} catch(error){$('send-feedback').textContent=error.message;}
    finally {starting=false;await probe();}
  };
  $('message').oninput=syncSend;
  $('recipient').onchange=()=>{
    $('send-feedback').textContent=$('recipient').selectedOptions[0]?.dataset.mode==='board'?
      t('写入主控留言板，等主控读取。','Posts to the controller board for pickup.'):'';
    syncSend();
  };
  $('composer').onsubmit=async event=>{
    event.preventDefault();
    if($('send').disabled)return;
    const scope=item.scope; sending=true;syncSend();
    try {
      await http('/api/board/post',{scope,recipient:$('recipient').value,text:$('message').value});
      if(scope===item?.scope){$('message').value='';$('send-feedback').textContent=t('已写入留言板','Posted to the board');}
    } catch(error){if(scope===item?.scope)$('send-feedback').textContent=error.message;}
    finally {sending=false;syncSend();}
  };
  function marked(text, action) {
    const button=node('button',text,'source-link');button.type='button';button.onclick=action;return button;
  }
  function roster() {
    const list=$('roster-list');list.replaceChildren();
    for(const m of item?.activity?.members??[]){
      const row=node('article','','member-row');
      row.append(node('span','','portrait face'+(m.controller?0:faces.get(m.name)??1)));
      const body=node('div','');
      const unknown=t('未记录','Not recorded');
      const fields=node('dl','','member-fields');
      const position=m.controller?t('项目主控','Controller'):m.name;
      for(const [key,value] of [
        [t('职位','Role'),position],[t('模型','Model'),m.model||unknown],
        [t('模型强度','Reasoning effort'),m.effort||unknown],
        [t('分工','Assignment'),m.assignment||(m.controller?t('接任本单，按原任务验收并接续。','Review the original delivery and take over the task.'):unknown)]
      ])fields.append(node('dt',key),node('dd',value));
      body.append(node('strong',m.controller?m.name:position),node('small',label(m.state)),fields);
      if(m.brief)body.append(marked(t('查看派单','Open assignment'),()=>{$('roster').close();showMessage(m.brief);}));
      row.append(body);list.append(row);
    }
    if(!list.children.length)list.append(node('p',t('本单还没有成员记录。','No members recorded.')));
  }
  $('members').onclick=()=>{roster();$('roster').showModal();};
  $('close-roster').onclick=()=>$('roster').close();
  const overview=overviewView({t,label,showDocument,showContext,preview});
  function render(next,nextItem,faceMap) {
    item=nextItem;faces=faceMap;en=next.lang==='en';readOnly=next.readOnly;
    const a=item?.activity??{members:[],outputs:[],goal:''};
    if(previousScope!==item?.scope){
      previousScope=item?.scope;$('send-feedback').textContent='';$('message').value='';
      $('recipient').replaceChildren();$('progress').open=false;
      if($('roster').open)$('roster').close();
    }
    $('members').setAttribute('aria-label',t('查看任务成员','Show task members'));
    $('roster-title').textContent=t('本单成员','Task members');$('close-roster').textContent=t('关闭','Close');
    $('message').placeholder=t('给所选岗位留言…','Message the selected seat…');
    $('message').setAttribute('aria-label',t('留言','Message'));$('send').textContent=t('发送','Send');
    const events=item?.collaboration?.events;
    const process=events?.filter(event=>['progress','blocked','recovered'].includes(event.kind));
    const changed=JSON.stringify([item?.scope,a,events?.at(-1),item?.collaboration?.panel?.lastReport,process,
      item?.collaboration?.overview,item?.continuity,item?.controller_rules,item?.snapshot,en,readOnly]);
    if(changed!==signature){
      signature=changed;
      const prev=$('recipient').value;
      const options=[new Option(t('选择 @谁','Select @recipient'),'')];
      for(const member of a.members.filter(m=>m.selectable)){
        const op=new Option('@'+member.name,member.name);op.dataset.mode=member.delivery;options.push(op);
      }
      $('recipient').replaceChildren(...options);
      if(options.some(op=>op.value===prev))$('recipient').value=prev;
      $('recipient').disabled=readOnly||options.length===1;
      $('message').disabled=readOnly||options.length===1;
      if(readOnly||options.length===1)$('send-feedback').textContent=readOnly?t('只读预览','Read-only'):t('本单没有可投递的岗位。','No eligible seat for this task.');
      else if(!prev)$('send-feedback').textContent='';
      const running=a.members.filter(m=>m.state==='running');
      const blocked=a.members.filter(m=>['blocked','failed','missing','returned','no_receipt','unconfirmed','stopped','recheck','reopened'].includes(m.state));
      $('running-count').className=running.length?'is-running':'';
      $('running-count').textContent=t('进行中 ','Running ')+running.length;
      const accepted=a.outputs.filter(o=>o.state==='accepted').length;
      const count=a.outputs.length?(a.partial?t('当前可核实 ','Visible '):'')+accepted+' / '+a.outputs.length+t(' 项已完成',' complete'):t('尚无可核对的交付清单','No deliverable list');
      $('completed-count').textContent=count+(blocked.length?' · '+blocked.length+t(' 个岗位异常',' seats need attention'):'');
      overview(item,faces);
      const panel=$('progress-content');panel.replaceChildren();
      if(a.goal)panel.append(node('p',a.goal,'goal-text'));
      for(const m of running){
        const row=node('div','','run-row');
        row.append(node('i','','spin'),node('b','@'+m.name),node('span',m.last||m.brief||label(m.state)));panel.append(row);
      }
      for(const m of blocked){
        const row=node('div','','run-row');
        row.append(node('b','@'+m.name),node('small',label(m.state)),node('span',m.last||''));
        panel.append(row);
      }
      for(const o of a.outputs){
        const row=node('div','','output-row');
        row.append(node('small',label(o.state)),node('b',o.title));
        if(o.seat)row.append(node('span','@'+o.seat));
        if(item.files[o.file])row.append(marked(t('打开原稿','Open file'),()=>showDocument(o.file)));
        if(o.last)row.append(marked(t('看回执','Receipt'),()=>showMessage(o.last)));
        panel.append(row);
      }
      if($('roster').open)roster();
    }
    paintHealth();
  }
  probe();
  return {render, probe, offline:()=>{reachable=false;paintHealth();}};
}
