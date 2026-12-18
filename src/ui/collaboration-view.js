import { relationshipGraph } from './relationship-graph.js';

const node = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
function button(text, handler, cls = '') {
  const control = node('button', cls, text);
  control.type = 'button';
  control.onclick = handler;
  return control;
}
const eventNames = {
  dispatch: ['派单', 'Assignment'], reply_run: ['处理留言', 'Board follow-up'],
  message: ['留言', 'Message'], reply: ['回复', 'Reply'], ack: ['签收', 'Acknowledged'],
  progress: ['进展', 'Progress'], blocked: ['遇阻', 'Blocked'], recovered: ['恢复', 'Recovered'],
  submitted: ['回传', 'Submitted'], accepted: ['验收通过', 'Accepted'], returned: ['退回', 'Returned'],
  review: ['验收记录', 'Review record'], run_end: ['进程结束', 'Process ended'], timeout: ['等待超时', 'Wait timed out'],
};
const phaseNames = { working: ['推进中','In progress'], waiting: ['等待','Waiting'], blocked: ['遇阻','Blocked'],
  recovered: ['已恢复','Recovered'], review: ['待审阅','Ready for review'] };
const runtimeNames = {
  received:['已收件 · 待验收','Received · awaiting review'], reopened:['已重开','Reopened'],
  partial_delivery:['部分已交稿','Partially submitted'], recheck:['原件待复验','Recheck file'],
  running:['执行中','Working'], queued:['排队','Queued'], ended:['进程已结束','Process ended'],
  recorded:['已登记','On record'], ack:['已签收','Acknowledged'], accepted:['已验收','Accepted'],
  submitted:['待验收','Awaiting review'], blocked:['遇阻','Blocked'], stopped:['已停止','Stopped'],
  returned:['待返修','Returned'], failed:['执行失败','Failed'], unconfirmed:['运行待核实','Unconfirmed'],
  no_receipt:['未交稿','No submission'], missing:['缺交付原件','Missing artifact'], retired:['已退役','Retired'],
};

function setOptions(select, names, value) {
  select.replaceChildren(...names.map(([id, text]) => new Option(text, id, false, id === value)));
}

function eventTime(event) {
  const time = node('time', 'collab-time');
  if (event.time) {
    time.dateTime = event.time;
    time.textContent = new Date(event.time).toLocaleString(document.documentElement.lang, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } else if (event.localTime) time.textContent = event.localTime.slice(5);
  return time;
}

function compactText(text) {
  return text.replace(/\[([^\]\r\n]+)\]\([^)\r\n]+\)/g, '$1')
    .replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, '$1$2').replace(/\s+/g, ' ').trim();
}

function identity(author, faces) {
  return author ? node('span', 'portrait face' + (faces.get(author) ?? 1)) : node('span', 'event-unsigned');
}

export function collaborationView(root, { openDocument, readOnly, designate }) {
  let scope, model, graph, lang, faces, item, activeMode, signature, openGraphEvent;
  let expanded, selected, member, inspectedMember, memberQuery, query, category, from, to, follow, visibleCount, filtersOpen;
  const tr = (zh, english) => lang === 'en' ? english : zh;
  const label = kind => tr(...eventNames[kind]);
  const preview = entry => entry.kind === 'run_end' && entry.exitCode !== null
    ? tr('退出码 ', 'Exit code ') + entry.exitCode : compactText(entry.preview ?? entry.text);
  const heading = title => node('h2', '', title);
  const actorName = id => id === 'all' ? tr('全体', 'Everyone') : id ?? tr('署名未记录', 'No signature');
  const draft = old => {
    if (scope === old) return;
    scope = old;
    expanded = new Set();
    selected = member = query = category = from = to = '';
    inspectedMember = memberQuery = '';
    follow = true;
    filtersOpen = false;
    visibleCount = 50;
  };

  function eventHeader(entry) {
    const header = node('header', 'event-header');
    const people = node('div', 'event-people');
    const author = node('strong', '', actorName(entry.author));
    if (entry.signedBy) author.title = entry.signedBy;
    people.append(author);
    for (const recipient of entry.recipients) people.append(node('span', 'event-recipient', actorName(recipient)));
    const meta = node('div', 'event-meta');
    meta.append(node('span', 'event-number', '#' + entry.number), eventTime(entry));
    header.append(people, meta);
    return header;
  }

  function details(entry) {
    const wrap = node('div', 'event-detail');
    const raw = node('p', 'event-body');
    const parts = entry.text.split(/(`[^`\r\n]+`|\*\*[^*\r\n]+\*\*|《[^《》\r\n]+》|\[[^\]\r\n]+\]\([^)\r\n]+\))/gu);
    const linked = new Set();
    for (const part of parts) {
      const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/u);
      const file = link?.[2] ?? part.replace(/^[《`]|[》`]$/g, '');
      if (entry.files.includes(file)) {
        linked.add(file);
        raw.append(button(link?.[1] ?? file, () => openDocument(file), 'event-link'));
      }
      else if (part.startsWith('`') && part.endsWith('`')) raw.append(node('code', '', file));
      else if (part.startsWith('**') && part.endsWith('**')) raw.append(node('strong', '', part.slice(2, -2)));
      else raw.append(document.createTextNode(part));
    }
    wrap.append(raw);
    const actions = node('div', 'event-actions');
    const request = model.byId.get(entry.replyTo);
    if (request) actions.append(button(tr('原留言', 'Original message') + ' #' + request.number,
      () => openGraphEvent(request.id), 'event-link'));
    if (entry.source && item.files[entry.source]) actions.append(button(
      tr('打开原件', 'Open original') + ' · ' + entry.source, () => openDocument(entry.source, entry.anchor), 'event-link'));
    for (const file of entry.files.filter(name => !linked.has(name))) {
      actions.append(button(file, () => openDocument(file), 'event-link'));
    }
    if (entry.shortened) actions.append(node('span', '', tr('原件中有完整正文', 'Full text in the original')));
    if (actions.childElementCount) wrap.append(actions);
    return wrap;
  }

  function listItem(entry) {
    const article = node('article', 'timeline-event');
    article.dataset.kind = entry.kind;
    article.dataset.event = entry.id;
    const face = identity(entry.author, faces);
    const body = node('div', 'event-content');
    const disclosure = node('details', 'event-fold');
    disclosure.open = expanded.has(entry.id);
    disclosure.ontoggle = () => {
      if (!disclosure.isConnected) return;
      if (disclosure.open) {
        expanded.add(entry.id);
        if (disclosure.children.length === 1) disclosure.append(details(entry));
      } else expanded.delete(entry.id);
    };
    const summary = node('summary', 'event-summary');
    const desc = node('div', 'event-description');
    desc.append(node('span', 'event-tag', label(entry.kind)),
      node('span', 'event-preview', preview(entry)));
    summary.append(eventHeader(entry), desc);
    disclosure.append(summary);
    if (disclosure.open) disclosure.append(details(entry));
    body.append(disclosure);
    article.append(face, body);
    return article;
  }

  function incoming(entry) {
    return !member || entry.author === member || entry.recipients.includes(member) || entry.recipients.includes('all');
  }

  function timeline() {
    const main = node('section', 'collab-panel timeline-panel');
    main.setAttribute('aria-label', tr('协作时间线', 'Activity timeline'));
    const tools = node('div', 'timeline-tools');
    const search = node('input', 'timeline-search');
    search.type = 'search';
    search.placeholder = tr('搜索记录', 'Search activity');
    search.setAttribute('aria-label', search.placeholder);
    search.value = query;
    const filter = node('select', 'timeline-filter');
    filter.setAttribute('aria-label', tr('事件类型', 'Event type'));
    setOptions(filter, [['', tr('全部事件', 'All events')], ...Object.keys(eventNames)
      .filter(key => model.events.some(entry => entry.kind === key)).map(key => [key, label(key)])], category);
    const senders = node('select', 'timeline-filter');
    const recipients = node('select', 'timeline-filter');
    senders.setAttribute('aria-label', tr('发送人', 'Sender'));
    recipients.setAttribute('aria-label', tr('收件人', 'Recipient'));
    const options = ids => [...new Set(ids.filter(Boolean))].map(id => [id, actorName(id)]);
    setOptions(senders, [['', tr('全部发送人', 'All senders')], ...options(model.events.map(entry => entry.author))], from);
    setOptions(recipients, [['', tr('全部收件人', 'All recipients')], ...options(model.events.flatMap(entry => entry.recipients))], to);
    const list = node('div', 'timeline-list');
    const filters = node('details', 'filter-popover');
    filters.open = filtersOpen;
    filters.ontoggle = () => { if (filters.isConnected) filtersOpen = filters.open; };
    const filterTitle = node('summary', 'follow-button', tr('筛选', 'Filters'));
    const choices = node('div', 'filter-options');
    choices.append(filter, senders, recipients);
    filters.append(filterTitle, choices);
    const order = button(follow ? tr('跟随最新', 'Following latest') : tr('跟随已暂停', 'Follow paused'), () => {
      follow = !follow;
      order.setAttribute('aria-pressed', String(follow));
      order.textContent = follow ? tr('跟随最新', 'Following latest') : tr('跟随已暂停', 'Follow paused');
      if (follow) list.scrollTop = list.scrollHeight;
    }, 'follow-button');
    order.setAttribute('aria-pressed', String(follow));
    tools.append(search, filters, order);
    const focusedMember = node('div', 'member-filter');
    if (member) focusedMember.append(node('span', '', actorName(member)),
      button(tr('清除工位筛选', 'Clear member filter'), () => { member = ''; paint(); }, 'event-link'));
    else focusedMember.hidden = true;
    function showMatches() {
      const needle = query.trim().toLowerCase();
      const matches = model.events.filter(entry => incoming(entry) && (!category || entry.kind === category) &&
        (!from || entry.author === from) && (!to || entry.recipients.includes(to)) &&
        (!needle || [entry.text, entry.author, ...entry.recipients].join(' ').toLowerCase().includes(needle)));
      const entries = matches.slice(-visibleCount).map(listItem);
      if (matches.length > entries.length) entries.unshift(button(tr('显示更早记录', 'Show earlier activity'), () => {
        const previous = list.scrollHeight;
        visibleCount += 50;
        showMatches();
        list.scrollTop += list.scrollHeight - previous;
      }, 'event-link earlier-events'));
      if (model.partial) entries.unshift(node('p', 'collab-note', tr('更早记录在任务原件里。', 'Older activity is in the original documents.')));
      list.replaceChildren(...(entries.length ? entries : [node('p', 'collab-empty', tr('暂无匹配记录', 'No matching activity'))]));
      filterTitle.dataset.filtered = String(!!(category || from || to));
    }
    search.oninput = () => { query = search.value; showMatches(); };
    filter.onchange = () => { category = filter.value; showMatches(); };
    senders.onchange = () => { from = senders.value; showMatches(); };
    recipients.onchange = () => { to = recipients.value; showMatches(); };
    showMatches();
    main.append(tools, focusedMember, list);
    return main;
  }

  function roster() {
    const rail = node('aside', 'collab-panel roster-panel');
    const top = node('div', 'collab-panel-heading');
    const people = model.actors.filter(actor => actor.role !== 'owner' && actor.role !== 'historical');
    const active = model.overview?.active ?? [];
    const blocked = new Set((model.overview?.issues ?? []).map(id => {
      const entry = model.byId.get(id) ?? model.overview.earlierEvidence?.find(event => event.id === id);
      return item.activity?.runs?.find(run => run.id === entry?.workerId)?.seat ?? entry?.author;
    }));
    const latestRun = actor => active.find(run => run.seat === actor.id) ?? item.activity?.runs?.find(run => run.seat === actor.id);
    const stateFor = actor => {
      if (blocked.has(actor.id)) return 'blocked';
      const run = latestRun(actor);
      return run?.state === 'completed' ? actor.runtime ?? 'ended' : run?.state ?? actor.runtime;
    };
    const inspect = people.find(actor => actor.id === inspectedMember);
    if (inspect) {
      const run = latestRun(inspect);
      top.append(heading(inspect.name), button(tr('全部成员','All members'),()=>{
        inspectedMember = '';
        paint();
      },'event-link'));
      rail.append(top);
      if (inspect.workerId && inspect.role !== 'controller') {
        const choose = button(tr('设为本单主控','Make task coordinator'), async () => {
          choose.disabled = true;
          try { await designate(inspect.workerId); }
          catch (error) { status.textContent = error.message; choose.disabled = false; }
        },'member-promote');
        choose.disabled = readOnly();
        if (choose.disabled) choose.title = tr('只读预览','Read-only preview');
        rail.append(choose);
      }
      const status = node('div','member-detail-state');
      if (runtimeNames[stateFor(inspect)]) status.append(node('strong','',tr(...runtimeNames[stateFor(inspect)])));
      if (run?.startedAt) status.append(node('span','',tr('启动','Started')),eventTime({time:run.startedAt}));
      if (run?.endedAt) status.append(node('span','',tr('结束','Ended')),eventTime({time:run.endedAt}));
      if (phaseNames[inspect.reportedPhase?.phase]) status.append(node('span','',tr('最近回报 · ','Last report · ') + tr(...phaseNames[inspect.reportedPhase.phase])), eventTime(inspect.reportedPhase));
      if (inspect.assignment) rail.append(node('p','member-assignment',compactText(inspect.assignment)));
      if (inspect.model) status.append(node('span','',inspect.model));
      if (status.childElementCount) rail.append(status);
      const list = node('div','member-history');
      list.append(...model.events.filter(event => event.author === inspect.id || event.recipients.includes(inspect.id))
        .slice(-12).reverse().map(listItem));
      rail.append(list);
      return rail;
    }
    const search = node('input', 'timeline-search roster-search');
    search.type = 'search';
    search.placeholder = tr('搜索成员', 'Search members');
    search.setAttribute('aria-label', search.placeholder);
    search.value = memberQuery;
    top.append(heading(tr('任务成员', 'Task members')), search);
    rail.append(top);
    const groupOf = actor => actor.role === 'controller' ? 'controller'
      : blocked.has(actor.id) || active.some(run => run.seat === actor.id) ? 'active' : 'other';
    const groups = [
      ['controller', tr('主控', 'Coordinator')], ['active', tr('正在推进', 'Active work')],
      ['other', tr('其他工位', 'Other members')],
    ];
    const list = node('div', 'roster-list');
    rail.append(list);
    function showMatches() {
      list.replaceChildren();
      const term = memberQuery.trim().toLowerCase();
      const found = people.filter(actor => [actor.id, actor.model, actor.assignment].some(value => value?.toLowerCase().includes(term)));
      for (const [group, title] of groups) {
        const matches = found.filter(actor => groupOf(actor) === group);
        if (!matches.length) continue;
        const section = node('section', 'roster-section');
        section.dataset.group = group;
        const titleRow = node('h3', 'roster-group', title);
        titleRow.append(node('span', '', String(matches.length)));
        section.append(titleRow, ...matches.map(addActor));
        list.append(section);
      }
      if (!found.length) list.append(node('p', 'collab-empty', term
        ? tr('没有匹配的成员', 'No matching members') : tr('暂无工位记录', 'No member activity')));
    }
    search.oninput = () => { memberQuery = search.value; showMatches(); };
    showMatches();
    function addActor(actor) {
      const recent = model.byId.get(model.overview?.recent[actor.id] ?? actor.work ?? actor.recent);
      const card = button('', () => {
        inspectedMember = actor.id;
        paint();
      }, 'roster-card');
      const head = node('div', 'roster-head');
      const body = node('div', 'roster-card-body');
      head.append(node('strong', 'roster-name', actor.name));
      const runtime = stateFor(actor);
      if (runtimeNames[runtime]) {
        const state = node('span', 'roster-runtime', tr(...runtimeNames[runtime]));
        state.dataset.state = runtime;
        head.append(state);
      }
      const meta = node('div', 'roster-meta');

      if (phaseNames[actor.reportedPhase?.phase]) body.append(node('small','roster-model',tr('最近回报 · ','Last report · ') + tr(...phaseNames[actor.reportedPhase.phase])));
      if (recent) meta.append(eventTime(recent));
      body.append(head);
      if (actor.assignment && !recent) body.append(node('p', 'roster-assignment', compactText(actor.assignment)));
      if (recent) {
        const update = (recent.brief || preview(recent)).replace(/\(?\bwrk_\w+\)?/gu,'').trim();
        const first = update.split(/[。\n]/u)[0];
        const parts = first.split(/[｜|]/u);
        const summary = parts.length > 1 && /第\s*\d+\s*(?:项|岗)|进展|交阅/u.test(parts[0]) ? parts.slice(1).join(' · ') : first;
        const last = node('p', 'roster-excerpt', summary);
        last.dataset.kind = recent.kind;
        body.append(last);
      }
      card.append(identity(actor.id, faces), body, meta);
      card.setAttribute('aria-label', tr('查看工位记录', 'View member activity') + ' · ' + actor.name);
      return card;
    }
    return rail;
  }

  function paint() {
    if (!item) {
      root.replaceChildren(node('p', 'collab-empty', tr('请选择一张任务。', 'Select a task.')));
      return;
    }
    const view = root.querySelector('.timeline-panel');
    const memberView = root.querySelector('.roster-panel');
    const restoreMemberSearch = memberView?.querySelector('.roster-search') === document.activeElement;
    const memberScroll = memberView?.scrollTop ?? 0;
    const searchHasFocus = document.activeElement === view?.querySelector('.timeline-search');
    const searchPosition = searchHasFocus ? document.activeElement.value.length : 0;
    const list = view?.querySelector('.timeline-list');
    const scroll = list?.scrollTop ?? 0;
    const wasAtLatest = !list || list.scrollHeight - list.clientHeight - scroll < 45;
    if (activeMode === 'graph') {
      graph ??= relationshipGraph({ tr, label, eventTime, avatar: author => identity(author, faces), preview, openEvent: id => openGraphEvent(id) });
      if (!graph.panel.isConnected) root.replaceChildren(graph.panel);
      graph.update(model);
      return;
    }
    const panel = activeMode === 'members' ? roster() : timeline();
    root.replaceChildren(panel);
    if (activeMode === 'members') {
      panel.scrollTop = memberScroll;
      if (restoreMemberSearch) panel.querySelector('.roster-search')?.focus({ preventScroll: true });
    }

    if (activeMode === 'timeline') {
      const nextList = panel.querySelector('.timeline-list');
      nextList.scrollTop = follow && wasAtLatest && !searchHasFocus ? nextList.scrollHeight : scroll;
      if (searchHasFocus) {
        const search = panel.querySelector('.timeline-search');
        search.focus({ preventScroll: true });
        search.setSelectionRange(searchPosition, searchPosition);
      }
    }
  }

  return {
    render(next, mode, language, pictures, openEvent) {
      const changedScope = scope !== next?.scope;
      if (changedScope) draft(next?.scope);
      if (graph && (changedScope || mode !== 'graph' || lang !== language)) {
        graph.destroy();
        graph = undefined;
      }
      if (!expanded) draft(null);

      item = next;
      lang = language;
      faces = pictures;
      activeMode = mode;

      openGraphEvent = openEvent;
      if (mode === 'hidden') {
        signature = undefined;
        return;
      }
      const data = item?.collaboration ?? { actors: [], events: [], partial: false };
      const key = JSON.stringify([scope, mode, language, data]);
      if (key === signature) return;
      signature = key;
      const events = data.events.map((entry, index) => ({ ...entry, number: index + 1 }));
      model = { ...data, events, byId: new Map(events.map(entry => [entry.id, entry])) };
      paint();
    },
    focusEvent(id) {
      if (!model?.byId.has(id)) return false;
      member = category = query = from = to = '';
      follow = false;
      expanded.add(id);
      visibleCount = model.events.length;
      paint();
      const row = [...root.querySelectorAll('[data-event]')].find(entry => entry.dataset.event === id);
      row?.scrollIntoView({ block: 'nearest' });
      return !!row;
    },
  };
}
