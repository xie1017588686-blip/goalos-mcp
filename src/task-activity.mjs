import { taskBriefFile } from './workspace.mjs';
import { controllerClaims, diskBoardPosts } from './board.mjs';
import { taskRoutes } from './seat-routes.mjs';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { matchLayoutFile, workspaceRoots } from './config.mjs';
import { artifactStatus, verdictPattern, verdictState } from './review-evidence.mjs';
import { fileText, securePath, TEXT_LIMIT } from './ui/fs-api.mjs';

const parts = line => line.split(/[|｜]/).map(s=>s.trim());
const cleanFile = s => s?.replace(/^《|》$/g,'').trim();
const fileIn = text => text.match(/《([^《》]+\.md)》/i)?.[1];
const seatPattern = '[\\p{L}\\p{N}_-]+';
const receipt = new RegExp('^('+seatPattern+')(接单|交稿|回稿|回传|阻塞|退役|签收)[｜|：:](.*)$','u');

const planHeading = /^(?:(当前|现行|最新|本轮)\s*)?(?:执行步骤|任务步骤|步骤|执行计划|任务计划|实施计划|计划|任务清单|工作清单|执行顺序|steps|plan|checklist)$/iu;
const englishPlan = /^(current|latest)\s+(steps|plan|checklist)$/i;
// An imported document can restart its headings at any level. Its "Current
// plan" belongs to the quoted document until the next signed work record.
export const quotedDocument = /^(?:#{1,6}\s+|(?=[^：:\n]{1,32}[：:]\s*$))(?:引用|摘录|旧资料|旧记录|历史资料|历史引用|示例|quoted\b|example\b|archived (?:copy|document)\b)/iu;
export const historicalHeading = /^(?:历史|旧(?:版|任务|步骤|计划|清单)|往期|已归档|归档|工位|子(?:任务|工位)|history\b|historical\b|old\b|archived\b|worker\b|subtask\b)/iu;
const historicalPlan = /^(?:历史|旧版?|往期|归档|(?:archived|historical|old)\s+)\s*(.+)$/iu;
const planRow = /^\s{0,3}(?:(\d+)[.、)）]\s*|([①-⑳])\s*|[-*+]\s+)(?:\[([ xX])\]\s*)?(\S.*)$/u;
const signedRecord = /^(?:#{1,6}\s+)?(\d{4}-\d\d-\d\dT\S+)\s+·\s+(.+)$/u;

function taskPlans(source, text, { brief = false, controllers = new Set(), truncated = false } = {}) {
  const plans = [], headings = [];
  let record = null, plan = null, fence = '', goalLine = '', quoted = false;
  function open(section, anchor, authority, named = false) {
    plan = { source, section, anchor, authority, named, time: record?.time ?? null, goalLine, steps: [] };
    plans.push(plan);
  }
  if (brief) open('', '', 'brief');
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence) continue;
    const signed = line.match(signedRecord);
    if (signed && Number.isFinite(Date.parse(signed[1]))) {
      const author = signed[2].split(/\s+→/u)[0].trim().replace(/^@/u, '');
      const controller = controllers.has(author) ||
        /^(?:controller|主控)(?:\s*\([^)]*\))?$|(?:\s+主控|[（(][^）(),，]*主控[）)])$/iu.test(author);
      record = { time: signed[1], controller };
      quoted = false;
      headings.length = 0;
      plan = null;
      goalLine = '';
      continue;
    }
    if (line.trim() === '<!-- goalos:actor worker -->' || quotedDocument.test(line.trim())) quoted = true;
    if (quoted) { plan = null; continue; }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/u);
    if (heading) {
      const [, marks, title] = heading;
      const section = title.replace(/[：:]\s*$/u, '').trim();
      const planName = section.match(historicalPlan)?.[1] ?? section;
      const named = planName.match(planHeading) ?? planName.match(englishPlan);
      while (headings.at(-1)?.level >= marks.length) headings.pop();
      const historical = historicalHeading.test(section) || headings.at(-1)?.historical;
      headings.push({ level: marks.length, historical });
      plan = null;
      const explicit = named?.[1] && named[1] !== '本轮';
      if (named) {
        const authority = historical || (record && !record.controller) ? 'history'
          : brief ? 'brief'
          : explicit && (record || (!truncated && marks.length <= 2)) ? 'current'
          : record?.controller ? 'controller' : 'history';
        open(section, line, authority, true);
      } else if (brief && marks.length === 1 && !historical && !record) {
        open(section, line, 'brief');
      }
      continue;
    }
    if ((brief || record?.controller || !record && !truncated) && !headings.at(-1)?.historical &&
        /^\s*(?:[-*]\s+)?(?:当前目标|阶段决策(?:[（(][^）)]*[）)])?)[：:]/u.test(line)) {
      goalLine = line;
      if (plan) plan.goalLine = line;
    }
    if (!plan || !line.trim()) continue;
    const step = line.match(planRow);
    if (step && (step[1] || step[2] || step[3] !== undefined || plan.named)) {
      const [, number, circled, mark, title] = step;
      plan.steps.push({ source, section: plan.section, anchor: line, ...(!truncated && { line:index + 1 }), number: number ?? circled ?? '',
        checked: mark === undefined ? null : mark !== ' ', title: title.trim() });
    } else if (plan.steps.length) {
      plan = null;
    }
  }
  return plans;
}

// Keep the panel and the controller on the same plan, including signatures
// from earlier controllers. A file larger than the scan budget is explicitly
// incomplete. Cap both bytes and line count (a very short line can repeat).
export function taskDocument(item, name) {
  if (!name || !Object.hasOwn(item.files, name)) return { name, parts: [] };
  const file = securePath([item.directory], item.files[name]);
  const size = lstatSync(file).size;
  const budget = 8 * TEXT_LIMIT;
  const limit = 100_000;
  const head = fileText(file, size > budget ? budget / 2 : budget, 'head');
  let end = -1;
  for (let n = 0; n < limit; n++) {
    end = head.indexOf('\n', end + 1);
    if (end < 0) break;
  }
  if (end < 0 && size <= budget) return { name, parts: [head] };
  const tail = size > budget ? fileText(file, budget / 2, 'tail') : head.slice(end + 1);
  let start = tail.length;
  for (let n = 0; n < limit; n++) {
    start = tail.lastIndexOf('\n', start - 1);
    if (start <= 0) break;
  }
  const prefix = end < 0 ? head.lastIndexOf('\n') : end;
  return { name, parts: [head.slice(0, Math.max(0, prefix)), tail.slice(start + 1)], clipped: true };
}

export function taskPlanSet(briefDoc, processDoc, controllers) {
  // The tail of a clipped brief might be nested in an archived section.
  // Only dated, signed updates can establish a new plan in a process tail.
  const briefPlans = briefDoc.parts.length
    ? taskPlans(briefDoc.name, briefDoc.parts[0], { brief: true, controllers }) : [];
  const processPlans = processDoc.parts.flatMap((part, index) =>
    taskPlans(processDoc.name, part, { controllers, truncated: index > 0 }));
  return { briefPlans, processPlans, plan: activePlan(briefPlans, processPlans) };
}

function plannedOutput(title) {
  const pattern = /(?:交付|提交|补交|交稿|deliver|submit)\s*(?:[《`]([^》`]+)[》`]|\[[^\]]+\]\(([^)]+)\))/giu;
  const files = new Set([...title.matchAll(pattern)].map(([, quoted, linked]) => quoted ?? linked));
  return files.size === 1 ? [...files][0] : null;
}

function registerPlanFiles(item, steps) {
  const available = new Set();
  for (const file of new Set(steps.map(step => plannedOutput(step.title)))) {
    if (!file || /[\\:\r\n]/u.test(file) || file.split('/').some(part => !part || part.startsWith('.'))) continue;
    try {
      const original = securePath([item.directory], path.resolve(item.directory, file));
      if (!lstatSync(original).isFile()) continue;
      available.add(file);
      if (/\.md$/iu.test(file)) item.files[file] = original;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code) && error.status !== 403) throw error;
    }
  }
  return available;
}

function activePlan(briefPlans, processPlans) {
  const brief = briefPlans.findLast(plan => plan.authority === 'brief' && plan.steps.length);
  const candidates = processPlans.filter(plan => plan.authority === 'current' || !brief && plan.authority === 'controller');
  return candidates.reduce((previous, plan) =>
    previous?.time && plan.time && Date.parse(previous.time) > Date.parse(plan.time) ? previous : plan, null) ?? brief;
}

function structuredEvidence(receipts, file, seat, since, inOrder) {
  const current = receipts.find(receipt => receipt.original?.artifact_relative_path === file &&
    (!seat || seat === receipt.worker_name) && inOrder(receipt.worker_id) && since(receipt.original.created_at));
  if (!current) return null;
  const review = current.reviews?.findLast(post => post.review_outcome || verdictPattern.test(post.post_text ?? ''));
  const post = review ?? current.original;
  const verdict = review?.post_text.match(verdictPattern);
  return {
    kind: review?.review_outcome ?? (verdict ? verdictState(verdict[1]) : current.received_at ? 'received' : 'submitted'),
    time: review?.created_at ?? current.original.created_at,
    original: current.original, workerId: current.worker_id,
    line: post.post_text?.split(/\r?\n/u)[0],
    seat: current.worker_name,
  };
}

function projectDeliveries(item, plan, activity, available, board) {
  const { outputs } = activity;
  const steps = plan?.steps ?? [];
  const files = steps.map(step => plannedOutput(step.title));
  const cutoff = Date.parse(plan?.time);
  const since = time => !Number.isFinite(cutoff) || Date.parse(time) >= cutoff;
  const receipts = (item.return_receipts ?? []).filter(receipt =>
    receipt.scope === item.scope && receipt.delivery_state !== 'board_write_unknown')
    .sort((a, b) => Date.parse(b.original?.created_at) - Date.parse(a.original?.created_at) ||
      (b.original?.seq ?? 0) - (a.original?.seq ?? 0));
  const verified = new Map();
  // Handoff workers are newest first. A follow-up can submit a revised file
  // without naming it in the dispatch text. Older runs cannot cover a new order.
  const runOrder = new Map(item.workers.map((job, index) => [job.worker_id, index]));
  function delivery(file, linked, planned) {
    const history = (linked?.history ?? []).filter(entry => entry.explicit !== false && since(entry.time));
    const start = history.findLastIndex(entry => entry.kind === 'dispatch' && entry.runId);
    const runId = history[start]?.runId;
    const structured = structuredEvidence(receipts, file, linked?.seat, since, id =>
      !runId || id === runId || runOrder.get(id) < runOrder.get(runId));
    if (!structured && (!linked || !planned)) return null;
    const legacy = history.slice(start + 1)
      .findLast(entry => ['submitted', 'accepted', 'returned', 'reopened'].includes(entry.kind));
    // Only a linked review can approve an identified submission. A newer
    // versionless return or conflicting submission can still flag a recheck.
    const review = structured ?? legacy;
    const conflict = structured?.kind === 'accepted' && legacy && legacy.kind !== 'accepted'
      && Date.parse(legacy.time) > Date.parse(structured.time);
    const evidence = review ?? history.findLast(entry => ['dispatch', 'running', 'blocked'].includes(entry.kind));
    let deliveryState = 'pending', integrity;
    if (review) {
      deliveryState = planned && ['submitted', 'received', 'accepted'].includes(review.kind) && !available.has(file)
        ? 'missing' : review.kind;
      // Check only the current accepted original. Keep the verdict on the board as history.
      if (deliveryState === 'accepted') {
        const original = structured?.original;
        integrity = original?.submission_id || original?.artifact_sha256
          ? artifactStatus(item.directory, original) : 'untracked';
        if (integrity === 'missing') deliveryState = 'missing';
        else if (conflict || (integrity !== 'match' && integrity !== 'untracked')) deliveryState = 'recheck';
      }
    } else if (evidence) {
      deliveryState = linked.runId ? linked.state : ({running:'ack', blocked:'blocked'})[evidence.kind] ?? 'pending';
    }
    if (structured) verified.set(file, structured);
    const anchor = evidence?.line?.slice(0, 180);
    return { output: file, seat: structured?.seat ?? linked?.seat, deliveryState, ...(integrity && { integrity }),
      state: deliveryState, evidence: board && anchor ? { source: board, anchor } : null };
  }

  const covered = new Set();
  activity.steps = steps.map((step, index) => {
    const file = files[index];
    const state = step.checked === null ? 'unverified' : step.checked ? 'checked' : 'pending';
    if (!file || files.indexOf(file) !== files.lastIndexOf(file)) return { ...step, state };
    const output = outputs.find(o => o.file === file);
    const result = delivery(file, output, true);
    if (!result) return { ...step, state };
    covered.add(file);
    if (output && result.evidence && result.seat) {
      output.state = result.state;
      if (result.integrity) output.integrity = result.integrity;
    } else if (result.evidence && result.seat) {
      outputs.push({ file, title: step.title, seat: result.seat, check: 'review',
        state: result.state, integrity: result.integrity, last: result.evidence.anchor });
    }
    return { ...step, ...result };
  });

  // A declared deliverable can stand alone without a checklist. Never invent steps for it.
  for (const output of outputs) {
    if (output.file && !covered.has(output.file)) {
      const result = delivery(output.file, output, false);
      if (result) {
        output.state = result.state;
        if (result.integrity) output.integrity = result.integrity;
      } else if (output.state === 'accepted' && output.history?.some(entry => entry.kind === 'accepted')) {
        output.integrity = 'untracked';
      }
    }
    if (verified.has(output.file)) output.last = verified.get(output.file).line ?? '';
    if (output.state === 'recheck' || output.state === 'missing') {
      const member = activity.members.find(m => m.name === output.seat);
      if (member?.state === 'accepted') member.state = output.state;
    }
  }
  // Use the same resolved versions for delivery and member views. Keep process
  // health independent. A later message to a seat need not replace an order.
  for (const member of activity.members) {
    if (member.controller || ['retired', 'blocked', 'failed', 'unconfirmed', 'stopped'].includes(member.state)) continue;
    const job = item.workers.find(w => w.name === member.name);
    if (job && job.status !== 'completed') continue;
    const assigned = outputs.filter(o => o.seat === member.name);
    if (!assigned.some(o => verified.has(o.file))) continue;
    const attention = ['missing','recheck','returned','reopened','blocked','failed','stopped','unconfirmed']
      .map(state => assigned.find(o => o.state === state)).find(Boolean);
    const state = attention?.state ?? (assigned.every(o => o.state === 'accepted') ? 'accepted'
      : assigned.some(o => !['accepted','received','submitted'].includes(o.state)) ? 'partial_delivery'
      : assigned.some(o => o.state === 'submitted') ? 'submitted' : 'received');
    const evidence = attention ?? assigned.find(o => o.state === state) ?? assigned.find(o => verified.has(o.file));
    member.state = state;
    member.last = evidence?.last ?? '';
  }
}

// The ledger stays in Markdown. Counts use distinct promised outputs, never number of messages or processes.
export function taskActivity(item, brief='', routes=[], available) {
  const seats=new Map(), outputs=new Map(), edges=[];
  const hasOutput=file=>Object.hasOwn(item.files,file) || available?.has(file);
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
  const log=(o,kind,who,line,explicit=true,runId)=>{(o.history??=[]).push({kind,who,time,line,explicit,runId});};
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
  const lines = (item.board ?? '').split(/\r?\n/);
  const posts = diskBoardPosts(lines);
  let linkedEnd = 0;
  for (const [index, line] of lines.entries()) {
    // Structured submissions and reviews are resolved by ID later. Their
    // free-form prose can quote obsolete receipts or another version's verdict.
    const post = posts.get(index);
    if (post?.submission_id && ['review','submission'].includes(post.kind)) {
      linkedEnd = index + post.post_text.split('\n').length;
    }
    if (index < linkedEnd) continue;
    const head=line.match(/^(\d{4}-\d\d-\d\dT\S+) · (.+)$/);
    if(head){time=head[1];signed=head[2];owner=/^(?:owner|用户)$/i.test(signed);continue;}
    if(signed && /^接任结果[｜|]|^takeover[｜|]/i.test(line))takeover={who:signed,time,line};
    if(signed==='controller'){
      const run=line.match(/^(?:已通过 .+? 派发工位“([^”]+)”|Dispatched (\S+)) \((wrk_\w+)\)/);
      if(run){
        const seat=run[1]||run[2],file=fileIn(line);
        bound.set(run[3],{seat,file});
        if (file) {
          add(file,file,seat,'review');
          const output = outputs.get(file);
          if (output.seat === seat) {
            output.state = 'pending';
            log(output,'dispatch',seat,line,true,run[3]);
          }
        }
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
        const related=linked ? linked===o.file : s.state!=='submitted' && [...outputs.values()].filter(x=>x.seat===name).length===1;
        if(!related)continue;
        log(o,s.state,name,line,!!linked);
        if(s.state==='submitted' && o.file){
          o.state=o.check==='submit' && hasOutput(o.file)?'accepted':'submitted';
        } else if(['running','blocked'].includes(s.state) && o.state!=='accepted')o.state=s.state;
        o.last=line;
      }
      continue;
    }
    const verdict=line.match(verdictPattern);
    const reviewer=!signed || /主控|独审|controller|coordinator|verifier|reviewer/i.test(signed) || signed===controller;
    if(verdict?.[2] && reviewer && !owner){
      const file=fileIn(verdict[2])??cleanFile(parts(verdict[2])[0]);
      const o=outputs.get(file);
      if(o){
        o.state=verdictState(verdict[1]);
        o.last=line;log(o,o.state,signed||parts(line)[0],line);
      }
    }
  }
  for(const o of outputs.values()){
    if(['accepted','submitted'].includes(o.state)&&o.file&&!hasOutput(o.file))o.state='missing';
  }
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
      if(o.file && bound.get(job?.worker_id)?.file===o.file)o.runId=job.worker_id;
      const ownsRun=assigned.length===1 || !!o.runId;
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
  const names=Object.keys(item.files);
  const known=name=>Object.hasOwn(item.files,name) ? name : undefined;
  const file=known(item.brief_file) ?? taskBriefFile(ctx.config, names);
  const roots=workspaceRoots(ctx.config);
  const briefDoc=taskDocument(item,file);
  const brief=briefDoc.parts[0] ?? '';
  const processFile=known(item.process_file) ?? matchLayoutFile(ctx.config,'process',names);
  const board=known(item.board_file) ?? matchLayoutFile(ctx.config,'board',names);
  const controllers=new Set([item.controller?.seat,item.controller?.engine,item.controller?.controller_id,
    ...controllerClaims(ctx,item).flatMap(lead=>[lead.id,lead.engine,lead.name])].filter(Boolean));
  const processDoc=taskDocument(item,processFile);
  const {briefPlans,processPlans,plan}=taskPlanSet(briefDoc,processDoc,controllers);
  const available=registerPlanFiles(item,plan?.steps ?? []);
  const routes=taskRoutes(ctx,item.scope,item.directory);
  const pids=new Map(ctx.db.prepare("SELECT worker_id,pid FROM workers WHERE scope=? AND status='running'").all(item.scope)
    .map(row=>[row.worker_id,row.pid]));
  const workers=item.workers.map(job=>{
    if(job.status!=='running')return job;
    const pid=pids.get(job.worker_id);
    if(pid){try{process.kill(pid,0);return job;}catch{/* keep uncertain jobs out of the running count */}}
    return {...job,status:'unconfirmed'};
  });
  const activity=taskActivity({...item,workers},brief,routes,available);
  if(briefDoc.clipped || processDoc.clipped)activity.partial=true;
  activity.runs=workers.map(job=>({
    id:job.worker_id, seat:job.name, state:job.status, startedAt:job.started_at, endedAt:job.ended_at,
  }));
  projectDeliveries({...item,workers},plan,activity,available,board);
  activity.plan=plan?{source:plan.source,section:plan.section,anchor:plan.anchor}:null;
  activity.historicalPlans=[...briefPlans,...processPlans].filter(previous=>previous!==plan && previous.steps.length)
    .map(({source,section,anchor})=>({source,section,anchor}));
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
  const briefGoal=brief.match(/(?:^|[。]\s*)(?:共同目的|目标|Goal)[：:｜|]\s*([^\r\n。]+)/imu)?.[1]
    ?? firstParagraph(brief);
  activity.goal=briefGoal || activity.goal;
  activity.goalDocument=plan?.goalLine ? {source:plan.source,text:plan.goalLine}
    : file ? {source:file,text:'',fallback:activity.goal} : null;
  for(const o of activity.outputs){
    if(!Object.hasOwn(item.files,o.file) || !['submitted','accepted','returned'].includes(o.state))continue;
    try{o.excerpt=firstParagraph(fileText(securePath(roots,item.files[o.file]),2048,'head')).slice(0,360);}
    catch{o.excerpt='';}
  }
  return activity;
}
