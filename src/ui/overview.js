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


export function overviewView({ t, label, showDocument, showContext }) {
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
    goal.append(make('small','','GOAL'),make('h2','',ov.goal?.title || item.task));
    if (ov.goal?.description && ov.goal.description !== ov.goal.title) {
      const description = clean(ov.goal.description);
      const at = description.indexOf(ov.goal.title);
      const desc = (at < 0 ? description : description.slice(at + ov.goal.title.length)).replace(/^[\s，：:。—]+/u,'');
      if (desc) { const copy = make('p','',desc); copy.title = desc; goal.append(copy); }
    }
    page.append(goal);
    const running = ov.active.filter(r=>r.state==='running' && match(r.seat));
    const live = make('section','sw-box sw-live');
    live.append(sectionTitle('Running',running.length));
    for (const run of running) {
      const actor = actors.find(a=>a.id===run.seat), update = records.get(run.latest);
      live.append(row(actor?.assignment || run.seat, update ? eventSummary(update) : t('进程已确认运行','Process running'),run.seat,'running',update && (()=>source(update))));
    }
    if (!running.length) {
      const uncertain = ov.uncertain.filter(r=>match(r.seat)).length;
      live.append(make('p','sw-empty',uncertain ? t('暂无确认运行的工位 · '+uncertain+' 个进程待核实',uncertain+' processes unconfirmed') : t('暂无工位运行','No confirmed running workers')));
    }
    page.append(live);
    const steps = ov.checklistSteps || [];
    const scoped = steps.filter(s=>match(s.seat));
    const outputs = (activity.outputs || []).filter(o=>match(o.seat));
    const useSteps = steps.length > 0;
    const units = useSteps ? scoped : outputs;
    const done = units.filter(s=>useSteps ? s.checked === true : s.state === 'accepted');
    const issues = ov.issues.map(id=>records.get(id)).filter(e=>e && match(activity.runs?.find(r=>r.id===e.workerId)?.seat ?? e.author));
    if (units.length || issues.length) {
      const box = fold('plan','sw-box sw-plan',true);
      const head = make('summary','sw-summary');
      const dial = make('i','sw-dial');
      dial.style.setProperty('--done', (units.length ? 100*done.length/units.length : 0)+'%');
      head.append(dial,make('strong','',useSteps ? t(done.length+' / '+units.length+' 项原单步骤已勾选',done.length+' / '+units.length+' checklist steps') : t(done.length+' / '+units.length+' 项交付已验收',done.length+' / '+units.length+' reviewed')));
      if (issues.length) head.append(make('small','sw-issue',t(issues.length+' 项遇阻',issues.length+' blocked')));
      box.append(head);
      for (const e of issues) box.append(row(eventSummary(e),'',e.author,'blocked',()=>source(e)));
      const pending = units.filter(s=>!done.includes(s));
      const remainder = fold('pending','sw-pending',false);
      remainder.append(make('summary','sw-summary',t('未完成','Remaining') + ' · ' + pending.length));
      for (const s of units) {
        const title = clean(s.title || s.file);
        const [first,...rest] = title.split(/[：:，。；\n]/u);
        const host = done.includes(s) || !done.length ? box : remainder;
        host.append(row(first || title,rest.filter(Boolean).join('，'),s.seat,done.includes(s)?'done':'pending',
          s.source || s.file && item.files[s.file] ? ()=>showDocument(s.source || s.file) : null));
      }
      if (done.length && pending.length) box.append(remainder);
      page.append(box);
    }
    const cards = [];
    for (const actor of actors.filter(a=>a.role !== 'controller' && match(a.id))) {
      const last = records.get(actor.recent) || records.get(actor.work);
      const assigned = (activity.outputs || []).filter(o=>o.seat===actor.id);
      if (!actor.assignment && !last && !assigned.length) continue;
      const line = fold('line-'+actor.id,'sw-box sw-line',false);
      const head = make('summary','sw-summary');
      const active = running.some(r=>r.seat===actor.id);
      const title = actor.assignment || actor.name;
      head.append(make('i','sw-pin'+(active?' moving':'')),make('strong','',title));
      if (assigned.length) head.append(make('small','sw-fraction',assigned.filter(o=>o.state==='accepted').length+'/'+assigned.length));
      line.append(head);
      if (last) line.append(button(clean(last.text),()=>source(last),'sw-evidence'));
      for (const o of assigned) line.append(row(o.title || o.file,label(o.state),null,o.state==='accepted'?'done':'pending',item.files[o.file]?()=>showDocument(o.file):null));
      const card = make('section','sw-workline');
      card.append(line);
      const now = make('div','sw-now');
      now.append(actor.assignment ? chip(actor.id) : make('b','','Now'),make('span','',last ? eventSummary(last) : label(actor.runtime || 'recorded')));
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
