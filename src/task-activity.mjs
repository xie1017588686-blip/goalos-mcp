import { taskRoutes } from './seat-routes.mjs';
import { fileText, securePath } from './ui/fs-api.mjs';

const parts = line => line.split(/[|｜]/).map(s=>s.trim());
const cleanFile = s => s?.replace(/^《|》$/g,'').trim();
const fileIn = text => text.match(/《([^《》]+\.md)》/i)?.[1];
const seatPattern = '[\\p{L}\\p{N}_-]+';
const receipt = new RegExp('^('+seatPattern+')(接单|交稿|回稿|回传|阻塞|退役|签收)[｜|：:](.*)$','u');

// Display the author's list in its own order. Only explicit checkmarks carry a completion claim.
export function planSteps(source, text, isBrief=false) {
  const rows=[];
  const byStep=new Map();
  let inPlan=isBrief, fence='', section='', author='';
  for(const line of text.split(/\r?\n/)){
    const marker=line.match(/^\s*(`{3,}|~{3,})/);
    if(marker){if(!fence)fence=marker[1];else if(marker[1].startsWith(fence))fence='';continue;}
    if(fence)continue;
    const signed=line.match(/^\d{4}-\d\d-\d\dT\S+ · (.+)$/);
    if(signed){author=signed[1];inPlan=false;continue;}
    const heading=line.match(/^#{1,6}\s+(.+)/);
    if(heading){
      section=heading[1].trim();
      inPlan=/步骤|执行计划|任务清单|工作清单|分工|实施计划|执行顺序|任务书|\b(steps|plan|assignments|brief|checklist)\b/i.test(heading[1]);
      continue;
    }
    if(!inPlan)continue;
    const step=line.match(/^\s{0,3}(?:(\d+)[.、)）]\s*|[-*]\s+(?=\[[ xX]\]))(?:\[([ xX])\]\s*)?(\S.*)$/u);
    if(step){
      const row={source,section,number:step[1]||'',checked:step[2]===undefined?null:step[2]!==' ',title:step[3].trim(),author};
      const key=JSON.stringify([author,section,row.number,row.title]);
      const prior=byStep.get(key);
      if(prior && author && row.checked!==null)prior.checked=row.checked;
      else {rows.push(row);byStep.set(key,row);}
    }
  }
  return rows;
}

// The ledger stays in Markdown. Counts use distinct promised outputs, never number of messages or processes.
export function taskActivity(item, brief='', routes=[]) {
  const seats=new Map(), outputs=new Map(), edges=[];
  const member=name=>{
    if(!seats.has(name))seats.set(name,{name,brief:'',last:'',state:'recorded',selectable:false});
    return seats.get(name);
  };
  const controller=item.controller?.seat ?? item.controller?.engine;
  if(controller)Object.assign(member(controller),{controller:true,state:'controller'});
  const jobs=new Map();
  for(const job of item.workers??[]) {
    if(!jobs.has(job.name))jobs.set(job.name,job);
    member(job.name);
  }
  let goal='', signed='', time='', owner=false, takeover=null;
  const bound=new Map();
  const log=(o,kind,who,line)=>{(o.history??=[]).push({kind,who,time,line});};
  function add(file, title, seat, check) {
    if(!file || !seat || !title)return;
    if(!outputs.has(file))outputs.set(file,{file,title,seat,check,state:'pending',last:''});
    member(seat);
  }
  function declaration(line) {
    const [tag,seat,file,check,...title]=parts(line);
    if((tag==='交付项'||tag==='Deliverable') && seat && file && check) {
      add(cleanFile(file),title.join(' · ')||file,seat.replace(/^@/,''),check==='交稿'||check==='submit'?'submit':'review');
    }
    const g=line.match(/^(?:共同目的|目标|Goal)[｜|：:]\s*(.+)$/i);
    if(g)goal=g[1];
  }
  let checklist=false;
  for(const line of brief.split(/\r?\n/)){
    declaration(line);
    if(/^#{1,6}\s/.test(line))checklist=/^#{1,6}\s*(交付(?:项|清单|物)|Deliverables)\s*$/i.test(line);
    const check=checklist && line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
    if(check){
      const file=fileIn(check[2])??check[2].match(/`([^`]+\.md)`/i)?.[1];
      const seat=check[2].match(/@([\p{L}\p{N}_-]+)/u)?.[1]??'';
      const id=file??check[2];
      if(!outputs.has(id)){
        outputs.set(id,{file:file??'',title:check[2],seat,check:'review',state:check[1].trim()?'accepted':'pending',last:''});
        if(seat)member(seat);
      }
    }
  }
  for(const line of (item.board??'').split(/\r?\n/)) {
    const head=line.match(/^(\d{4}-\d\d-\d\dT\S+) · (.+)$/);
    if(head){time=head[1];signed=head[2];owner=/^(?:owner|用户)$/i.test(signed);continue;}
    if(signed && /^接任结果[｜|]|^takeover[｜|]/i.test(line))takeover={who:signed,time,line};
    if(signed==='controller'){
      const run=line.match(/^(?:已通过 .+? 派发工位“([^”]+)”|Dispatched (\S+)) \((wrk_\w+)\)/);
      if(run){
        const seat=run[1]||run[2],file=fileIn(line);
        bound.set(run[3],{seat,file});
        if(file){add(file,file,seat,'review');if(outputs.get(file).seat===seat)log(outputs.get(file),'dispatch',seat,line);}
      }
    }
    const ended=line.match(/\((wrk_\w+)\).*?(?:退出码|exit code)/i);
    if(ended && (signed==='controller'||signed===bound.get(ended[1])?.seat)){
      const run=bound.get(ended[1]);if(run)run.ended=true;
    }
    if(!owner)declaration(line);
    const mention=line.match(/^\s*(?:-\s*)?@([\p{L}\p{N}_-]+)[\s：:]+(.+)$/u);
    if(mention){
      const [,to,body]=mention;
      const from=owner?'Owner':!signed||/主控|controller|coordinator/i.test(signed)?(controller||'主控'):signed;
      edges.push({from,to,line});
      if(!owner && (!signed||from===controller||/^(?:主控|controller)$/i.test(from))){
        const seat=member(to);
        if(!seat.brief)seat.brief=body;
        // Legacy single-output briefs which explicitly name the file being written.
        const file=body.match(/(?:撰写|写(?:一份)?(?:短稿|初稿)?|交付)\s*《([^《》]+\.md)》/u)?.[1];
        if(file){add(file,file,to,'review');if(outputs.get(file).seat===to)log(outputs.get(file),'dispatch',to,line);}
      }
      continue;
    }
    const got=line.match(receipt);
    if(got){
      const [,name,verb,body]=got, s=member(name);
      s.state=({接单:'running',签收:'running',交稿:'submitted',回稿:'submitted',回传:'submitted',阻塞:'blocked',退役:'retired'})[verb];
      s.last=line;
      const recipient=body.match(/(?:^|\s|[｜|])@([\p{L}\p{N}_-]+)/u)?.[1];
      const target=recipient || controller;
      if(target && (s.state==='submitted' || (s.state==='running' && recipient)))edges.push({from:name,to:target,line});
      const openRuns=[...bound.values()].filter(r=>r.seat===name&&!r.ended);
      for(const o of outputs.values()){
        if(o.seat!==name)continue;
        const named=fileIn(body)??parts(body).map(cleanFile).find(f=>outputs.has(f));
        const linked=named || (openRuns.length===1 ? openRuns[0].file : '');
        const related=linked ? linked===o.file : [...outputs.values()].filter(x=>x.seat===name).length===1;
        if(!related)continue;
        log(o,s.state,name,line);
        if(s.state==='submitted' && o.file){
          o.state=o.check==='submit' && Object.hasOwn(item.files,o.file)?'accepted':'submitted';
        } else if(['running','blocked'].includes(s.state) && o.state!=='accepted')o.state=s.state;
        o.last=line;
      }
      continue;
    }
    const verdict=line.match(/^(?:主控验收|独审验收|验收|Review)[｜|](通过|退回|accepted|returned)[｜|](.+)$/i);
    const reviewer=!signed || /主控|独审|controller|coordinator|verifier|reviewer/i.test(signed) || signed===controller;
    if(verdict && reviewer && !owner){
      const file=fileIn(verdict[2])??cleanFile(parts(verdict[2])[0]);
      const o=outputs.get(file);
      if(o){o.state=/通过|accepted/i.test(verdict[1])?'accepted':'returned';o.last=line;log(o,o.state,signed||parts(line)[0],line);}
    }
  }
  for(const o of outputs.values()){
    if(['accepted','submitted'].includes(o.state)&&o.file&&!Object.hasOwn(item.files,o.file))o.state='missing';
  }
  const lines=(item.board??'').split(/\r?\n/);
  for(const s of seats.values()){
    const job=jobs.get(s.name);
    const terminalReceipt=job?.worker_id && lines.findLast(line=>
      line.includes('('+job.worker_id+')') && /退出码|exit code/i.test(line));
    if(job && ['running','queued','failed','stopped','unconfirmed'].includes(job.status) &&
        !['retired','submitted','blocked'].includes(s.state))s.state=job.status;
    if(job?.status==='completed' && ['running','recorded'].includes(s.state))s.state='ended';
    if(!job && s.state==='running')s.state='ack';
    const assigned=[...outputs.values()].filter(o=>o.seat===s.name);
    const executionFailed=job && ['failed','stopped','unconfirmed'].includes(job.status);
    if(executionFailed && s.state!=='retired'){
      s.state=job.status;
      const exitReason=job.error_message || terminalReceipt || '';
      s.reason=/阻塞[｜|：:]/.test(s.last)?[s.last,exitReason].filter(Boolean).join(' · '):exitReason;
      s.receipt=terminalReceipt||'';
    }
    for(const o of assigned){
      const ownsRun=assigned.length===1 || (!!o.file && bound.get(job?.worker_id)?.file===o.file);
      if(ownsRun && ['running','blocked','pending'].includes(o.state)){
        if(executionFailed || (job?.status==='completed' && !['blocked','retired'].includes(s.state))){
          o.state=executionFailed?job.status:'no_receipt';
          o.reason=s.reason||'';
          if(terminalReceipt)o.last=terminalReceipt;
        }else if(o.state==='running' && !job)o.state='ack';
      }
      if(o.state==='returned'||o.state==='blocked')o.reason=o.last;
    }
    if(assigned.length===1 && ['missing','returned','no_receipt'].includes(assigned[0].state) && !executionFailed){
      s.state=assigned[0].state;s.last=assigned[0].last;
    }
    if(assigned.length && assigned.every(o=>o.state==='accepted') && !['running','queued','retired'].includes(s.state))s.state='accepted';
    for(const o of assigned)if(o.state==='pending' && (assigned.length===1 || (!!o.file && bound.get(job?.worker_id)?.file===o.file)) && ['running','queued','failed','blocked','ack'].includes(s.state))o.state=s.state;
    s.brief ||= job?.prompt_preview||'';
    const route=routes.find(r=>r.seat===s.name && r.engine);
    s.selectable=routes.length>0 && s.state!=='retired' && (s.controller===true || !!route);
    s.delivery=route?'worker':'board';
  }
  return {goal,takeover, members:[...seats.values()],outputs:[...outputs.values()],edges,partial:!!item.board_partial};
}

export function readActivity(ctx,item) {
  const file=Object.keys(item.files).find(n=>/^(任务书|brief)(?:[-_].*)?\.md$/i.test(n));
  const brief=file?fileText(securePath([ctx.config.workspaceRoot],item.files[file])):'';
  const routes=taskRoutes(ctx,item.scope,item.directory);
  const pids=new Map(ctx.db.prepare("SELECT worker_id,pid FROM workers WHERE scope=? AND status='running'").all(item.scope)
    .map(row=>[row.worker_id,row.pid]));
  const workers=item.workers.map(job=>{
    if(job.status!=='running')return job;
    const pid=pids.get(job.worker_id);
    if(pid){try{process.kill(pid,0);return job;}catch{/* keep uncertain jobs out of the running count */}}
    return {...job,status:'unconfirmed'};
  });
  const activity=taskActivity({...item,workers},brief,routes);
  activity.runs=workers.map(job=>({
    id:job.worker_id, seat:job.name, state:job.status, startedAt:job.started_at, endedAt:job.ended_at,
  }));
  const processFile=Object.keys(item.files).find(n=>/^(过程|process)\.md$/i.test(n));
  activity.steps=file?planSteps(file,brief,true):[];
  if(processFile)activity.steps.push(...planSteps(processFile,fileText(securePath([ctx.config.workspaceRoot],item.files[processFile]),512*1024,'tail')));
  for(const step of activity.steps){
    const deliver=step.title.match(/(?:交付|提交|补交|交稿|deliver|submit)\s*[《`]([^》`\n]+\.md)[》`]/i);
    if(!deliver)continue;
    const output=activity.outputs.find(o=>o.file===deliver[1]);
    if(output){step.output=output.file;step.seat=output.seat;step.deliveryState=output.state;}
  }
  const runtime=new Map(ctx.db.prepare('SELECT * FROM member_runtime WHERE scope=?').all(item.scope).map(r=>[r.actor_id,r]));
  const archived=new Map();
  for(const line of (item.process||'').split(/\r?\n/)){
    const [tag,seat,id,model,effort,assignment]=parts(line);
    if(tag==='岗位实录' && seat && id)archived.set(seat,{actor_id:id,model,effort,assignment});
  }
  for(const m of activity.members){
    const job=workers.find(w=>w.name===m.name);
    const id=m.controller?item.controller?.controller_id:job?.worker_id;
    const receipt=archived.get(m.name);
    const meta=runtime.get(id)??((!id||receipt?.actor_id===id)?receipt:null);
    const short=m.brief?.split(/(?<=[。！？])\s*|\n/).map(s=>s.trim())
      .find(s=>/撰写|负责|独立写|实现|制作|调查|编写|核实|^write |^implement |^verify /i.test(s));
    m.model=meta?.model||null;m.effort=meta?.effort||null;
    m.assignment=meta?.assignment || short || m.brief?.split(/[。！？\n]/)[0] || '';
  }
  const firstParagraph=text=>text.split(/\r?\n/).find(line=>line.trim() && !/^\s*(#|[-*]|\d{4}-\d\d-\d\dT|岗位实录[｜|])/.test(line))?.trim()||'';
  if(!activity.goal)activity.goal=firstParagraph(brief || (processFile?fileText(securePath([ctx.config.workspaceRoot],item.files[processFile]),4096,'head'):''));
  for(const o of activity.outputs){
    if(!Object.hasOwn(item.files,o.file) || !['submitted','accepted','returned'].includes(o.state))continue;
    try{o.excerpt=firstParagraph(fileText(securePath([ctx.config.workspaceRoot],item.files[o.file]),2048,'head')).slice(0,360);}
    catch{o.excerpt='';}
  }
  return activity;
}
