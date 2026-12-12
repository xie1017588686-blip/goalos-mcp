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
    time.textContent = new Date(entry.time).toLocaleString(document.documentElement.lang, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }
  return time;
}

function goalText(text) {
  return clean(text || '').replace(/^(?:-\s*)?(?:当前目标|阶段决策(?:[（(][^）)]*[）)])?|目标|(?:current )?goal)\s*[：:｜|]\s*/iu,'')
    .replace(/\s+/g,' ').replace(/[。.!！]+$/u,'');
}

function appendHandoff(goal, item, { t, fold, source }) {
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
  if (links.children.length) goal.append(links);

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
    const match = seat => !selected || selected === seat;
    const face = id => make('span','portrait face'+(faces.get(id) ?? 1));
    const source = e => showDocument(e.source,e.anchor);
    function pick(id) { selected = selected === id ? '' : id; draw(item,faces); }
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
    const goalNote = item.snapshot?.goal;
    goal.append(make('small','',t('当前目标','Current goal')),make('h2','',goalText(goalNote?.text) || ov.goal?.title || item.task));
    if (!goalNote && ov.goal?.description && ov.goal.description !== ov.goal.title) {
      const description = clean(ov.goal.description);
      const at = description.indexOf(ov.goal.title);
      const desc = (at < 0 ? description : description.slice(at + ov.goal.title.length)).replace(/^[\s，：:。—]+/u,'');
      if (desc) { const copy = make('p','',desc); copy.title = desc; goal.append(copy); }
    }
    if (item.snapshot) appendNavigation(goal,item,{t,fold,source,preview});
    appendHandoff(goal,item,{t,fold,source});
    page.append(goal);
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
    page.append(live);
    const history = inputHistory(item,{t,fold});
    if (history) page.append(history);
    const steps = ov.checklistSteps || [];
    const scoped = steps.filter(s=>!s.seat || match(s.seat));
    const progress = ov.completion;
    const issues = ov.issues.map(id=>records.get(id)).filter(e=>e && match(activity.runs?.find(r=>r.id===e.workerId)?.seat ?? e.author));
    {
      const box = fold('plan','sw-box sw-plan',true);
      const head = make('summary','sw-summary');
      if (progress) {
        const dial = make('i','sw-dial');
        dial.style.setProperty('--done', (100 * progress.completed / progress.total)+'%');
        const fraction = progress.completed+' / '+progress.total;
        head.append(dial,make('strong','',t('当前计划 '+fraction+' 项可核验步骤已完成','Current plan · '+fraction+' verifiable steps complete')));
      } else {
        head.append(make('strong','',t(steps.length?'当前计划':'当前步骤',steps.length?'Current plan':'Current steps')));
      }
      if (issues.length) head.append(make('small','sw-issue',t(issues.length+' 项遇阻',issues.length+' blocked')));
      box.append(head);
      if (ov.plan) box.append(button(ov.plan.section || ov.plan.source,()=>showDocument(ov.plan.source,ov.plan.anchor),'sw-evidence'));
      if (!progress) box.append(make('p','sw-empty', t('当前没有可核验的步骤','No verifiable current steps')));
      for (const e of issues) box.append(row(eventSummary(e),'',e.author,'blocked',()=>source(e)));
      const completed = scoped.filter(step=>step.complete);
      const done = fold('completed','sw-pending',completed.length===scoped.length);
      done.append(make('summary','sw-summary',t('已完成','Completed') + ' · ' + completed.length));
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
        const title = (step.number ? step.number + ' ' : '') + clean(step.title);
        const evidence = step.evidence ?? (step.output && item.files[step.output] ? {source:step.output} : step);
        const mark = step.complete ? 'done' : ['blocked','returned','reopened','missing','recheck','failed','no_receipt'].includes(step.state) ? 'blocked' : step.state;
        (step.complete ? done : box).append(row(title,status,step.seat,mark,()=>source(evidence)));
      }
      if (completed.length) box.append(done);
      if (ov.historicalPlans?.length) {
        const history = fold('historical-plans','sw-pending',false);
        history.append(make('summary','sw-summary',t('历史记录中的清单','Plans in the historical record')));
        for (const plan of ov.historicalPlans) history.append(button(
          [plan.section,plan.source].filter(Boolean).join(' · '),()=>showDocument(plan.source,plan.anchor),'sw-evidence'));
        box.append(history);
      }
      page.append(box);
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
    page.append(...cards.slice(0,2));
    if (cards.length > 2) {
      const extra = fold('lines','sw-extra',false);
      extra.append(make('summary','sw-summary',t('其他工作线','More workstreams') + ' · ' + (cards.length-2)),...cards.slice(2));
      page.append(extra);
    }
    const team = make('section','sw-team');
    team.append(sectionTitle(t('团队','Team')));
    const lead = actors.find(a=>a.role==='controller');
    if (lead) {
      const card = button('',()=>pick(lead.id),'sw-box sw-lead');
      const copy = make('span','sw-copy'); copy.append(make('strong','',t('协调员','Coordinator')+' · '+lead.name));
      const last = records.get(lead.recent);
      if (lead.assignment || last) copy.append(make('small','',lead.assignment || eventSummary(last)));
      card.append(face(lead.id),copy); team.append(card);
    }
    const rail = make('div','sw-rail');
    for (const id of ['',...actors.map(a=>a.id)]) {
      const b=button('',()=>pick(id),'sw-person');
      b.title=id || t('全部','All'); b.setAttribute('aria-pressed',String(selected===id));
      b.append(id ? face(id) : make('b','sw-all','◎'),make('small','',id || t('全部','All')));
      if (ov.active.some(r=>r.seat===id && r.state==='running')) b.dataset.running='true';
      rail.append(b);
    }
    team.append(rail);page.append(team);
    const lastReport=records.get(collaboration.panel.lastReport);
    const foot=make('nav','sw-links');
    if (lastReport && match(lastReport.author)) foot.append(button(t('最近回传','Latest report'),()=>source(lastReport),''));
    foot.append(button(t('过程动态','Activity'),()=>showContext('timeline'),''),button(t('任务原件','Originals'),()=>showContext('docs'),''));
    page.append(foot);root.replaceChildren(page);
  };
}
