import { appendNavigation, inputHistory } from './navigation-view.js';

const make = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

function button(text, click, cls) {
  const control = make('button', cls, text);
  control.type = 'button';
  control.onclick = click;
  return control;
}

function clean(text) {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '').trim();
}

function eventSummary(entry) {
  return clean(entry.preview ?? entry.text).split(/[｜。\r\n]/u, 1)[0];
}

function eventTime(entry) {
  const time = make('time', 'overview-time', entry.localTime?.slice(5) ?? '');
  if (entry.time) {
    time.dateTime = entry.time;
    time.textContent = new Date(entry.time).toLocaleString(document.documentElement?.lang || undefined, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }
  return time;
}

function goalText(text) {
  return clean(text || '').replace(/^(?:-\s*)?(?:当前目标|阶段决策(?:[（(][^）)]*[）)])?|目标|(?:current )?goal)\s*[：:｜|]\s*/iu,'')
    .replace(/\s+/g,' ').replace(/[。.!！]+$/u,'');
}

function appendHandoff(goal, item, { t, fold, source }, cover = goal) {
  const current = item.collaboration.overview.goal;
  const { brief, reviews = [], partial } = item.continuity ?? {};
  const { assignment, decisions = [] } = item.snapshot ?? item.continuity ?? {};
  const links = make('div','sw-goal-links');
  for (const file of new Set([item.snapshot?.goal?.source, current?.source, brief?.source])) {
    if (!file || !Object.hasOwn(item.files,file)) continue;
    const evidence = file === item.snapshot?.goal?.source ? item.snapshot.goal : {source:file};
    const link = button(file,()=>source(evidence),'sw-evidence');
    const title = file === brief?.source ? t('查看原任务书','Open original brief') : t('查看目标原文','Open goal source');
    link.title = title;
    link.setAttribute('aria-label',title+' · '+file);
    links.append(link);
  }
  if (partial) links.append(make('small','',t('记录不全，请核对原件','Partial history · check originals')));
  if (links.children.length) cover.append(links);

  function note(entry, caption, hint) {
    const row = button('',()=>source(entry),'sw-note');
    const label = make('span','sw-note-label',caption);
    if (hint) label.append(make('small','',hint));
    row.title = t('查看原文','Open source')+' · '+entry.source;
    row.append(label,make('span','sw-note-copy',clean(entry.text)+(entry.partial?'…':'')));
    return row;
  }
  const known = entry => entry?.text && Object.hasOwn(item.files,entry.source);
  const repeated = new Set([goalText(current?.title),goalText(current?.description),goalText(item.snapshot?.goal?.text),goalText(item.snapshot?.criteria?.text)]);
  const changes = decisions.filter(entry=>known(entry) && !repeated.has(goalText(entry.text)));
  const feedback = reviews.filter(known);
  const decision = entry => note(entry,t('变更与留言','Changes and notes'));
  const review = entry => note(entry,t('以往反馈','Past feedback'),t('可能已修正','May be resolved'));
  if (known(assignment)) goal.append(note(assignment,item.snapshot ? t('派单依据','Assignment') : t('最早定向留言','First addressed note')));
  if (changes.length) goal.append(decision(changes[0]));
  if (feedback.length) goal.append(review(feedback[0]));
  const older = [...changes.slice(1).map(decision), ...feedback.slice(1).map(review)];
  if (older.length) {
    const history = fold('handoff','sw-reference',false);
    history.append(make('summary','sw-summary',t('更早的记录','Earlier notes')+' · '+older.length),...older);
    goal.append(history);
  }
  const rules = (item.controller_rules ?? []).filter(rule=>rule.tier==='project' && rule.text);
  if (rules.length) {
    const box = fold('rules','sw-reference',false);
    box.append(make('summary','sw-summary',t('项目规则','Project rules')+' · '+rules.length));
    for (const rule of rules) {
      const copy = make('div','sw-rule');
      if (rule.label) copy.append(make('small','',rule.label));
      copy.append(make('div','',rule.text+(rule.truncated?'…':'')));
      box.append(copy);
    }
    goal.append(box);
  }
}


export function overviewView({ t, label, showDocument, showContext, preview }) {
  let scope, selected = '';
  const closed = new Set();
  function fold(key, cls, initial) {
    const box = make('details',cls);
    box.open = closed.has(key) ? !initial : initial;
    box.ontoggle = () => {
      if (box.isConnected) box.open === initial ? closed.delete(key) : closed.add(key);
    };
    return box;
  }
  return function draw(item, faces) {
    const root = document.getElementById('overview-view');
    if (scope !== item?.scope) {
      scope = item?.scope;
      selected = '';
      closed.clear();
      root.parentElement.scrollTop = 0;
    }
    if (!item) { root.replaceChildren(make('p','empty',t('选择一张任务','Select a task'))); return; }
    const page = make('article','swarm-overview');
    const { activity, collaboration } = item;
    const ov = collaboration.overview;
    const actors = collaboration.actors.filter(a => !['historical','owner'].includes(a.role));
    const records = new Map([...(ov.earlierEvidence || []), ...collaboration.events].map(e => [e.id,e]));
    if (!actors.some(a=>a.id===selected)) selected = '';
    const main = make('div','task-main');
    const rail = make('div','task-rail');
    page.append(main,rail);
    const match = seat => !selected || selected === seat;
    const face = id => make('span','portrait face'+(faces.get(id) ?? 1));
    const source = e => showDocument(e.source,e.anchor);
    function pick(id) {
      selected = selected === id ? '' : id;
      draw(item,faces);
      // On narrow screens the team is below the plan. Bring filter results back into view.
      const target = root.querySelector?.(selected ? '.clear-seat' : '.sw-plan > summary');
      target?.focus({ preventScroll:true });
      target?.scrollIntoView({ block:'nearest' });
    }
    function chip(id) {
      const b = button('',()=>pick(id),'sw-seat');
      b.append(face(id),make('span','',id));
      return b;
    }
    function row(title, sub, id, state, click) {
      const r = make('div','sw-row');
      const copy = click ? button('',click,'sw-copy') : make('div','sw-copy');
      copy.append(make('strong','',title));
      if (sub) copy.append(make('small','',sub));
      const dot = make('i','sw-mark'); dot.dataset.state = state;
      r.append(dot,copy);
      if (id) r.append(chip(id));
      return r;
    }
    function sectionTitle(name,count) {
      const h = make('h3','sw-heading',name);
      if (count !== undefined) h.append(make('small','',String(count)));
      return h;
    }
    const goal = make('section','sw-box sw-goal');
    const cover = make('div','goal-cover');
    const goalNote = item.snapshot?.goal;
    cover.append(make('small','',t('当前目标','Current goal')),make('h2','',goalText(goalNote?.text) || ov.goal?.title || item.task));
    if (!goalNote && ov.goal?.description && ov.goal.description !== ov.goal.title) {
      const description = clean(ov.goal.description);
      const at = description.indexOf(ov.goal.title);
      const desc = (at < 0 ? description : description.slice(at + ov.goal.title.length)).replace(/^[\s，：:。—]+/u,'');
      if (desc) { const copy = make('p','',desc); copy.title = desc; cover.append(copy); }
    }
    goal.append(cover);
    const snap = item.snapshot;
    if (snap) {
      const urgent = snap.current.status==='needs_review' || snap.gaps.length || snap.statement?.stale ||
        ['waiting','blocked'].includes(snap.checkpoint?.phase) || snap.feedback?.open;
      const context = fold('handoff-'+(urgent?'warning':'normal'),'goal-details',!!urgent);
      const summary = make('summary','sw-summary',t('验收与交接','Review & handoff'));
      const badge = urgent ? t('需要核对','Check required') :
        snap.current.status==='current' ? t('已登记正式版','Version registered') :
        snap.statement?.state==='review' ? t('待验收','In review') : t('未登记正式版','No official version');
      summary.append(make('small',urgent?'warning':'',badge));
      context.append(summary);
      appendNavigation(context,item,{t,fold,source,preview});
      appendHandoff(context,item,{t,fold,source},cover);
      goal.append(context);
    } else appendHandoff(goal,item,{t,fold,source},cover);
    main.append(goal);
    if (selected) {
      const clear = button(t('筛选成员 · ','Member · ')+selected+'  ×',()=>pick(selected),'clear-seat');
      clear.title=t('清除成员筛选','Clear member filter');
      main.append(clear);
    }
    const running = ov.active.filter(r=>r.state==='running' && match(r.seat));
    const live = make('section','sw-box sw-live');
    live.append(sectionTitle(t('运行中','Running'),running.length));
    for (const run of running) {
      const actor = actors.find(a=>a.id===run.seat), update = records.get(run.latest);
      live.append(row(actor?.assignment || run.seat, update ? eventSummary(update) : t('进程已确认运行','Process running'),run.seat,'running',update && (()=>source(update))));
    }
    if (!running.length) {
      const uncertain = ov.uncertain.filter(r=>match(r.seat)).length;
      live.append(make('p','sw-empty',uncertain ? t('暂无确认运行的工位 · '+uncertain+' 个进程待核实',uncertain+' processes unconfirmed') : t('暂无工位运行','No confirmed running workers')));
    }
    if (running.length || ov.uncertain.length) main.append(live);
    const history = inputHistory(item,{t,fold});

    const steps = ov.checklistSteps || [];
    const scoped = steps.filter(s=>!s.seat || match(s.seat));
    const progress = ov.completion;
    const issues = ov.issues.map(id=>records.get(id)).filter(e=>e && match(activity.runs?.find(r=>r.id===e.workerId)?.seat ?? e.author));
    {
      const box = fold('plan','sw-box sw-plan',true);
      const head = make('summary','sw-summary');
      head.append(make('strong','',t('执行计划','Execution plan')));
      if (progress?.total) {
        const amount=make('small','step-count',(selected ? t('全单 ','All ') : '')+progress.completed+' / '+progress.total);
        amount.title=t('可核验步骤完成数','Completed verifiable steps');
        head.append(amount);
      }
      if (issues.length) head.append(make('small','sw-issue',t(issues.length+' 项遇阻',issues.length+' blocked')));
      box.append(head);
      const tools = make('div','plan-tools');
      if (progress?.total) {
        const meter = make('progress','step-meter');
        meter.max = progress.total;
        meter.value = progress.completed;
        meter.setAttribute('aria-label',t('全单可核验步骤','All verifiable steps'));
        tools.append(meter,make('b','',Math.round(100 * progress.completed / progress.total)+'%'));
      }
      if (ov.plan) tools.append(button(t('查看原单','Source'),()=>showDocument(ov.plan.source,ov.plan.anchor),'sw-evidence'));
      if (tools.children.length) box.append(tools);
      if (selected && !scoped.length && progress) box.append(make('p','sw-empty',t('未找到该成员对应的步骤','No steps for this member')));
      if (!progress) box.append(make('p','sw-empty', t('当前没有可核验的步骤','No verifiable current steps')));
      for (const e of issues) box.append(row(eventSummary(e),'',e.author,'blocked',()=>source(e)));
      const completed = scoped.filter(step=>step.complete);
      const done = fold('completed','sw-pending',completed.length===scoped.length);
      done.append(make('summary','sw-summary',t('已完成','Completed') + ' · ' + completed.length));
      const compact = scoped.length > 7;
      for (const step of scoped) {
        const status = {
          accepted: step.integrity === 'untracked'
            ? t('历史验收通过 · 当版内容未核对','Accepted on record · current file unchecked')
            : t('主控验收通过','Review accepted'),
          recheck: step.integrity === 'changed'
            ? t('原件已变更 · 待复验','File changed · review again')
            : t('无法核对原件 · 待复验','File could not be verified · review again'),
          checked: t('原单已勾选','Marked on the plan'),
          received: t('主控已收件 · 待验收','Controller received · awaiting review'),
          pending: t('待完成','Pending'), reopened: t('已重开','Reopened'), unverified: t('未列核验状态','No recorded status'),
        }[step.state] ?? label(step.state);
        const title = clean(step.title);
        const evidence = step.evidence ?? (step.output && item.files[step.output] ? {source:step.output} : step);
        const mark = step.complete ? 'done' : ['blocked','returned','reopened','missing','recheck','failed','no_receipt'].includes(step.state) ? 'blocked' : step.state;
        const entry=row(title,status,step.seat,mark,()=>source(evidence));
        entry.dataset.phase = step.state;
        if (step.state === "accepted" && step.integrity !== "untracked") entry.dataset.verified = "true";
        entry.title = [step.number,title,status].filter(Boolean).join(' · ');
        if (!step.seat) entry.append(make('span','no-assignee',''));
        (compact && step.complete ? done : box).append(entry);
      }
      if (compact && completed.length) box.append(done);
      if (ov.historicalPlans?.length) {
        const history = fold('historical-plans','sw-pending',false);
        history.append(make('summary','sw-summary',t('历史记录中的清单','Plans in the historical record')));
        for (const plan of ov.historicalPlans) history.append(button(
          [plan.section,plan.source].filter(Boolean).join(' · '),()=>showDocument(plan.source,plan.anchor),'sw-evidence'));
        box.append(history);
      }
      main.append(box);
    }
    const cards = [];
    for (const actor of actors.filter(a=>a.role !== 'controller' && match(a.id))) {
      const last = records.get(actor.recent) || records.get(actor.work);
      const assigned = (activity.outputs || []).filter(o=>o.seat===actor.id);
      const selectedDuty = selected === actor.id && Object.hasOwn(actor, 'duty');
      if (!actor.assignment && !last && !assigned.length && !actor.duty && !selectedDuty) continue;
      const line = fold('line-'+actor.id,'sw-box sw-line',false);
      const head = make('summary','sw-summary');
      const active = running.some(r=>r.seat===actor.id);
      const title = actor.assignment || actor.name;
      head.append(make('i','sw-pin'+(active?' moving':'')),make('strong','',title));
      if (assigned.length) head.append(make('small','sw-fraction',assigned.filter(o=>o.state==='accepted').length+'/'+assigned.length));
      line.append(head);
      if (last) line.append(button(clean(last.text),()=>source(last),'sw-evidence'));
      for (const o of assigned) {
        const status = o.integrity === 'untracked' ? t('仅有历史验收','Accepted on record only') : label(o.state);
        line.append(row(o.title || o.file,status,null,o.state==='accepted'?'done':'pending',item.files[o.file]?()=>showDocument(o.file):null));
      }
      const card = make('section','sw-workline');
      card.append(line);
      if (actor.duty) {
        const duty = button(actor.duty.text,()=>source(actor.duty),'sw-evidence');
        duty.title = t('查看职责原文','Open responsibility evidence');
        card.append(duty);
      } else if (Object.hasOwn(actor,'duty')) {
        card.append(make('div','sw-now',t('职责待识别','Responsibility unverified')));
      }
      const now = make('div','sw-now');
      now.append(actor.assignment ? chip(actor.id) : make('b','',t('现况','Now')),make('span','',last ? eventSummary(last) : label(actor.runtime || 'recorded')));
      card.append(now); cards.push(card);
    }
    if (cards.length) {
      const streams=fold('lines','sw-box workstreams',!!selected);
      streams.append(make('summary','sw-summary',t('岗位与交付','Assignments & files')+' · '+cards.length),...cards);
      main.append(streams);
    }
    if (history) main.append(history);
    function heading(title, action, mode) {
      const h=sectionTitle(title);
      h.append(button(action,()=>showContext(mode),'see-all'));
      return h;
    }
    const team=make('section','sw-box team-panel');
    team.append(heading(t('协作成员','Team'),t('查看成员','Members'),'members'));
    const rows=make('div','team-rows');
    for (const actor of actors) {
      const active = ov.active.some(r=>r.seat===actor.id && r.state==='running');
      const lead = actor.role==='controller';
      const status = active ? 'running' : actor.runtime || 'recorded';
      const untracked = activity.outputs?.some(o=>o.seat===actor.id && o.integrity==='untracked');
      const state = lead ? t('主控','Lead') : status==='accepted' && untracked
        ? t('历史验收','On record') : label(status);
      const select=button('',()=>pick(actor.id),'team-row');
      select.title=t('筛选该成员','Filter by member')+' · '+actor.name;
      select.setAttribute('aria-pressed',String(selected===actor.id));
      const copy=make('span','team-info');
      copy.append(make('strong','',actor.name));
      const info=lead ? t('任务协调与验收','Coordination and review') :
        actor.duty?.text || actor.assignment || actor.model;
      if (info) copy.append(make('small','',info));
      const pill=make('span','seat-state',state);
      pill.dataset.phase=lead?'controller':status;
      select.append(face(actor.id),copy,pill);
      rows.append(select);
    }
    if(!actors.length) rows.append(make('p','sw-empty',t('还没有派单记录','No assignments yet')));
    team.append(rows);
    rail.append(team);

    const feed=make('section','sw-box latest-panel');
    feed.append(heading(t('最近动态','Recent activity'),t('全部动态','Timeline'),'timeline'));
    const updates=collaboration.events.filter(e=>match(e.author)).slice(-5).reverse();
    for (const e of updates) {
      const link=button('',()=>source(e),'update-row');
      const meta=make('span','update-meta');
      meta.append(make('strong','',e.author || t('未署名','Unsigned')),eventTime(e));
      link.dataset.kind=e.kind;
      const text=clean(e.preview || e.text);
      link.title=text;
      link.append(meta,make('span','update-text',text));
      feed.append(link);
    }
    if (!updates.length) feed.append(make('p','sw-empty',t('暂无动态','No activity yet')));
    rail.append(feed);
    const lastReport=records.get(collaboration.panel.lastReport);
    const foot=make('div','sw-links');
    if (lastReport && match(lastReport.author)) foot.append(button(t('最近回传','Latest report'),()=>source(lastReport),''));
    foot.append(button(t('过程动态','Activity'),()=>showContext('timeline'),''),button(t('任务原件','Originals'),()=>showContext('docs'),''));
    main.append(foot);root.replaceChildren(page);
  };
}
