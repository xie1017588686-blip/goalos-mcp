import { resourceView } from './resource-view.js';
import { collaborationView } from './collaboration-view.js';
import { activityControls } from './activity.js';
import { dialogueView } from './dialogue-view.js';
import { learningView } from './learning-view.js';
import { effectiveBadgeKey, postTaskState, projectView } from './project-view.js';

const el = id => document.getElementById(id);
const make = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const words = {
  zh: { filterBoard:'搜索与筛选', projects: '活跃工单', workspace: '工作区', graph: '关系图', docs: '任务原件', board: '聊天板', timeline: '过程动态',
    overview: '概览', members: '成员', learning: '经验', resources:'资源', project: '项目总览', back: '返回', live: '实时', reconnecting: '正在重连', openBoard: '打开留言板原件',
    searchNav: '搜索工单', historyToggle: n => `以往工单 (${n})`, otherProjects: n => `其他项目 (${n})`,
    closeTask: '结单收起', reactivateTask: '重新激活', waitingTag: name => `等 ${name}`,
    noTask: '这个项目还没有任务记录。', noFiles: '本任务还没有 Markdown 原件。', noSearchHit: '没有匹配的项目或工单。' },
  en: { filterBoard:'Search and filters', projects: 'Work orders', workspace: 'Workspace', graph: 'Graph', docs: 'Originals', board: 'Chat board', timeline: 'Timeline',
    overview: 'Overview', members: 'Members', learning: 'Learnings', resources:'Resources', project: 'Project overview', back: 'Back', live: 'Live', reconnecting: 'Reconnecting', openBoard: 'Open original board',
    searchNav: 'Search tasks', historyToggle: n => `History (${n})`, otherProjects: n => `Other projects (${n})`,
    closeTask: 'Close to history', reactivateTask: 'Reactivate', waitingTag: name => `Wait ${name}`,
    noTask: 'This project has no task records.', noFiles: 'No Markdown documents for this task.', noSearchHit: 'No matching projects or tasks.' },
};
const expanded = new Set();
const expandedHistory = new Set();
let showOtherProjects = false;
let navQuery = '';
let seededExpanded = false;
let stream, state, selectedProject, selectedScope, selectedFile, displayedFile;
let contextMode = 'overview';
let primaryView = 'overview';
let connected = false;
let navigationKey = '';
let subscriptionView;
const payloadView = () => contextMode === 'resources' ? 'overview' : ['overview','graph'].includes(contextMode) ? contextMode : 'detail';
let documentAnchor = '';
let renderedFile, renderedText, renderedAnchor, renderedScope;
let learningKey = '';
const resources = resourceView(el('resource-view'));

const currentItem = () => state?.item && state.item.project === selectedProject && state.item.scope === selectedScope ? state.item : null;
const boardName = item => item?.board_file && Object.hasOwn(item.files ?? {}, item.board_file)
  ? item.board_file : Object.keys(item?.files ?? {}).find(file => /^(留言板|board)\.md$/i.test(file));
const processName = item => item?.process_file && Object.hasOwn(item.files ?? {}, item.process_file)
  ? item.process_file : Object.keys(item?.files ?? {}).find(file => /^(过程|process)\.md$/i.test(file));
const dialogue = dialogueView({ openDocument: file => showPane('docs', file) });
const learning = learningView(el('learning-view'), {
  openDocument: (file, anchor) => showPane('docs', file, anchor),
  onWorkspaceInitialized: () => open(),
});
const projectPanel = projectView(el('project-view'), {
  openTask(projectName, scope) {
    selectedProject = projectName;
    setMenu(false);
    open(scope);
    showPane('overview');
  },
  onUpdated: () => open(selectedScope, contextMode === 'docs' ? selectedFile : undefined),
});
const collaboration = collaborationView(el('collaboration-view'), {
  openDocument: (file, anchor) => showPane('docs', file, anchor),
  readOnly: () => state?.readOnly !== false,
  async designate(member_worker_id) {
    const scope = selectedScope;
    const response = await fetch('/api/controller/member',{method:'POST',headers:{'Content-Type':'application/json',
      'x-goalos-token':document.querySelector('meta[name="goalos-token"]').content},body:JSON.stringify({scope,member_worker_id})});
    if (!response.ok) throw new Error((await response.json()).error);
    if (selectedScope === scope) open(scope);
  },
});
function preview(scope, version, file) {
  const modal = el('published');
  const content = el('published-content');
  const more = el('published-more');
  const zh = state.lang === 'zh';
  const abort = new AbortController();
  let offset = 0;
  modal.dataset.version = version;
  modal.dataset.scope = scope;
  modal.dataset.sha256 = file.sha256;
  modal.onclose = () => abort.abort();
  el('published-close').textContent = zh ? '关闭' : 'Close';
  el('published-close').onclick = () => modal.close();
  el('published-title').textContent = file.source;
  el('published-version').textContent = version+' · SHA-256 '+file.sha256;
  content.textContent = zh ? '核对中…' : 'Checking…';
  more.textContent = zh ? '加载更多' : 'Load more';
  more.hidden = true;
  const load = async () => {
    more.disabled = true;
    try {
      const query = new URLSearchParams({scope,version,path:file.path,offset});
      const route=version==='source'?'citation':'published';
      if(version==='source') query.set('sha256',file.sha256);
      const response = await fetch('/api/workspace/'+route+'?'+query, { signal:abort.signal });
      const page = await response.json();
      if (!response.ok || page.sha256 !== file.sha256 || page.version !== version) throw new Error();
      if (!offset) content.replaceChildren();
      content.append(page.text);
      offset = page.next_offset;
      more.hidden = offset === null;
    } catch {
      if (abort.signal.aborted) return;
      content.textContent = zh ? '当版无法核对或无法预览，请返回概览查看。' : 'This version could not be verified or previewed. Check the overview.';
      more.hidden = true;
    }
    more.disabled = false;
  };
  more.onclick = load;
  modal.showModal();
  load();
}

const controls = activityControls({
  preview,
  showDocument: (file, anchor) => showPane('docs', file, anchor),
  showBoard: () => showPane('board'),
  showContext: mode => showPane(mode),
  showMessage(text) {
    const item = currentItem();
    const entry = item?.collaboration?.events.findLast(event => event.text.includes(text));
    if (!entry || entry.source === boardName(item)) {
      showPane('board');
      if (dialogue.focus(entry?.id ?? text)) return;
    }
    if (entry) {
      showPane('timeline');
      collaboration.focusEvent(entry.id);
    } else if (item) showPane('docs', boardName(item));
  },
});

function open(scope, doc, anchor) {
  stream?.close();
  selectedScope = scope;
  selectedFile = doc;
  const query = new URLSearchParams();
  subscriptionView = payloadView();
  query.set('view', subscriptionView);
  if (scope) query.set('scope', scope);
  if (doc) query.set('document', doc);
  if (doc && anchor) query.set('anchor', anchor);
  const source = stream = new EventSource('/api/workspace/events?' + query);
  source.onerror = () => {
    if (stream !== source) return;
    connected = false;
    updateConnection();
    controls.offline();
  };
  source.addEventListener('snapshot', event => {
    if (stream !== source) return;
    const next = JSON.parse(event.data);
    if (!selectedScope && next.item) selectedScope = next.item.scope;
    const changedScope = state?.item?.scope !== next.item?.scope;
    if (changedScope && next.item) {
      if (!selectedProject) selectedProject = next.item.project;
      expanded.add(next.item.project);
      if (contextMode !== 'docs') el('assignment-view').scrollTop = 0;
    }
    state = next;
    connected = true;
    displayedFile = doc;
    if (next.needsInit && !next.projects?.length && contextMode === 'overview') {
      contextMode = primaryView = 'learning';
    }
    render();
    if (contextMode === 'docs' && !selectedFile && currentItem()) showPane('docs');
  });
}

function showPane(next, doc, anchor) {
  if (['overview','board','members','graph','learning','resources'].includes(next)) primaryView = next;
  contextMode = next;
  documentAnchor = anchor ?? '';
  const item = currentItem();
  if (next === 'learning') {
    learning.refresh(selectedScope, item, state?.lang ?? 'zh');
  }
  if (next === 'docs' && item) {
    const files = Object.keys(item.files);
    const file = doc ?? (files.includes(selectedFile) ? selectedFile : processName(item) ?? boardName(item) ?? files[0]);
    if (file && file !== selectedFile) {
      open(item.scope, file, documentAnchor);
      el('body').textContent = '';
    }
  }
  if (selectedScope && subscriptionView !== payloadView()) {
    open(selectedScope, next === 'docs' ? selectedFile : undefined, documentAnchor);
    return;
  }
  render();
}

function setMenu(opened) {
  el('sidebar').classList.toggle('open', opened);
  syncMenu();
  el('scrim').hidden = !opened;
}

function renderTaskButton(project, task, item, labels) {
  const link = make('button', 'task-link' + (task.active ? '' : ' is-history') + (task.waiting_on?.length ? ' has-dep' : ''));
  link.title = task.waiting_on?.length ? `${task.name} (${labels.waitingTag(task.waiting_on.join(', '))})` : task.name;
  const key = effectiveBadgeKey(task);
  const dot = make('span', `nav-dot st-${key}`);
  const copyWrap = make('span', 'nav-task-copy');
  copyWrap.append(make('span', 'nav-label', task.name));
  if (task.waiting_on?.length) {
    copyWrap.append(make('span', 'nav-dep-sub', '↳ ' + labels.waitingTag(task.waiting_on[0])));
  }
  link.append(dot, copyWrap);
  if (task.scope === item?.scope && contextMode !== 'project') link.setAttribute('aria-current', 'page');
  link.onclick = () => {
    selectedProject = project.name;
    setMenu(false);
    open(task.scope);
    showPane('overview');
  };
  return link;
}

function renderProjectGroup(project, item, labels, query) {
  const group = make('div', 'project-group');
  const tint = state.projects.indexOf(project) % 5;
  group.dataset.tint = tint;
  const activeTasks = project.tasks.filter(t => t.active);
  const historyTasks = project.tasks.filter(t => !t.active);
  const isExpanded = Boolean(query) || expanded.has(project.name);

  const control = make('button', 'project-button');
  control.title = labels.project+' · '+project.name;
  if (contextMode === 'project' && selectedProject === project.name) control.setAttribute('aria-current', 'page');
  control.append(make('i', 'folder'), make('span', 'nav-label', project.name));
  if (activeTasks.length > 0) control.append(make('small', 'nav-count', String(activeTasks.length)));
  const toggle = make('button','project-fold');
  toggle.setAttribute('aria-expanded',String(isExpanded));
  toggle.setAttribute('aria-label',project.name+' · '+(isExpanded ? (state.lang==='en'?'Collapse':'收起') : (state.lang==='en'?'Expand':'展开')));
  toggle.append(make('i','chevron'));
  toggle.disabled = Boolean(query);
  toggle.onclick = () => {
    if (isExpanded) expanded.delete(project.name);
    else expanded.add(project.name);
    renderNav(state.projects,currentItem(),labels);
  };
  control.onclick = () => {
    expanded.add(project.name);
    selectedProject = project.name;
    setMenu(false);
    showPane('project');
  };
  const line = make('div','project-heading');
  line.append(toggle,control);
  group.append(line);

  if (isExpanded) {
    if (query) {
      const matched = project.tasks.filter(t => t.name.toLowerCase().includes(query) || project.name.toLowerCase().includes(query));
      for (const task of matched) group.append(renderTaskButton(project, task, item, labels));
    } else {
      for (const task of activeTasks) group.append(renderTaskButton(project, task, item, labels));
      if (historyTasks.length > 0) {
        const histOpen = expandedHistory.has(project.name) || historyTasks.some(t => t.scope === item?.scope);
        const toggle = make('button', 'nav-history-toggle');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', String(histOpen));
        toggle.append(make('i', 'chevron'), make('span', '', labels.historyToggle(historyTasks.length)));
        toggle.onclick = () => {
          if (expandedHistory.has(project.name)) expandedHistory.delete(project.name);
          else expandedHistory.add(project.name);
          renderNav(state.projects, currentItem(), labels);
        };
        group.append(toggle);
        if (histOpen) {
          for (const task of historyTasks) group.append(renderTaskButton(project, task, item, labels));
        }
      }
    }
  }
  return group;
}

function renderNav(projects, item, labels = words[state?.lang ?? 'zh']) {
  if (!seededExpanded && projects.length) {
    seededExpanded = true;
    for (const p of projects) if (p.has_active) expanded.add(p.name);
  }
  const q = navQuery.trim().toLowerCase();
  const key = JSON.stringify([
    projects.map(p => [p.name, p.active_count, p.history_count, p.tasks.map(t => [t.scope, t.state, t.running_workers, t.waiting_on])]),
    [...expanded], [...expandedHistory], showOtherProjects, q, item?.scope, selectedProject, contextMode, state?.lang,
  ]);
  if (key === navigationKey) return;
  navigationKey = key;

  if (q) {
    const matchingProjects = projects.filter(p =>
      p.name.toLowerCase().includes(q) || p.tasks.some(t => t.name.toLowerCase().includes(q))
    );
    if (!matchingProjects.length) {
      el('projects').replaceChildren(make('p', 'nav-empty', labels.noSearchHit));
      return;
    }
    el('projects').replaceChildren(...matchingProjects.map(p => renderProjectGroup(p, item, labels, q)));
    return;
  }

  const activeProjects = projects.filter(p => p.has_active);
  const otherProjects = projects.filter(p => !p.has_active);
  const nodes = activeProjects.map(p => renderProjectGroup(p, item, labels, ''));

  if (otherProjects.length > 0) {
    const otherOpen = showOtherProjects || otherProjects.some(p => p.name === selectedProject);
    const toggle = make('button', 'nav-other-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(otherOpen));
    toggle.append(make('i', 'chevron'), make('span', '', labels.otherProjects(otherProjects.length)));
    toggle.onclick = () => {
      showOtherProjects = !showOtherProjects;
      renderNav(projects, currentItem(), labels);
    };
    nodes.push(toggle);
    if (otherOpen) {
      for (const p of otherProjects) nodes.push(renderProjectGroup(p, item, labels, ''));
    }
  }

  el('projects').replaceChildren(...nodes);
}

function portraits(item) {
  const pictures = new Map();
  for (const person of item?.collaboration?.actors ?? []) {
    let hash = 0;
    for (const character of person.id) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
    pictures.set(person.id, person.role === 'controller' ? 0 : 1 + hash % 9);
  }
  return pictures;
}

function locateQuote() {
  el('body').querySelector('.document-target')?.scrollIntoView({ block:'center' });
}

function renderDocument(text, empty) {
  const body = el('body');
  const jump = el('locate-quote');
  const changed = renderedFile !== selectedFile || renderedScope !== selectedScope;
  const reposition = changed || renderedAnchor !== documentAnchor;
  if (!reposition && renderedText === text) return;
  renderedScope = selectedScope;
  renderedFile = selectedFile;
  renderedAnchor = documentAnchor;
  renderedText = text;
  const start = documentAnchor && text ? text.lastIndexOf(documentAnchor) : -1;
  const zh = state.lang !== 'en';
  jump.hidden = !documentAnchor;
  jump.disabled = start < 0;
  if (start < 0) {
    jump.textContent = zh ? '未找到引用' : 'Quote not found';
    body.textContent = text ?? empty;
    if (reposition) el('doc-view').scrollTop = 0;
    return;
  }
  const repeated = text.indexOf(documentAnchor) !== start;
  jump.textContent = repeated ? (zh ? '定位到末次匹配' : 'Last match') : (zh ? '回到引用' : 'Find quote');
  const match = make('mark', 'document-target', documentAnchor);
  body.replaceChildren(document.createTextNode(text.slice(0, start)), match,
    document.createTextNode(text.slice(start + documentAnchor.length)));
  if (reposition) requestAnimationFrame(locateQuote);
}

function renderDelivery(item, language) {
  const button = el('delivery-status');
  button.hidden = !item;
  if (!item) return;
  const outputs = item.activity.outputs;
  const accepted = outputs.filter(output => output.state === 'accepted').length;
  const awaiting = outputs.filter(output => output.state === 'submitted').length;
  const submitted = item.collaboration?.panel?.hasSubmission ?? item.collaboration?.events.some(event => event.kind === 'submitted');
  const zh = language === 'zh';
  const overview = item.collaboration?.overview;
  const steps = overview?.checklistSteps ?? [];
  if (steps.length) {
    const pendingReview = steps.filter(step => ['submitted', 'received'].includes(step.state)).length;
    const returned = steps.filter(step => ['returned', 'reopened'].includes(step.state)).length;
    const recheck = steps.filter(step => step.state === 'recheck').length;
    const untracked = steps.filter(step => step.integrity === 'untracked').length;
    const missing = steps.filter(step => step.state === 'missing').length;
    const states = [];
    if (recheck) states.push(zh ? recheck+' 项待复验' : recheck+' to recheck');
    if (untracked) states.push(zh ? untracked+' 项仅有历史验收' : untracked+' accepted on record only');
    if (returned) states.push(zh ? returned+' 项待返修' : returned+' for revision');
    if (missing) states.push(zh ? missing+' 项缺件' : missing+' missing');
    if (pendingReview) states.push(zh ? pendingReview+' 项待验收' : pendingReview+' awaiting review');
    const progress = overview.completion;
    if (progress) states.push(zh ? '步骤 '+progress.completed+'/'+progress.total : 'Steps '+progress.completed+'/'+progress.total);
    button.textContent = states.join(' · ') || (zh ? '当前步骤待核实' : 'Current steps unverified');
    return;
  }
  const recheck = outputs.filter(output => output.state === 'recheck').length;
  const untracked = outputs.filter(output => output.integrity === 'untracked').length;
  if (recheck) button.textContent = zh ? `${recheck} 项待复验` : `${recheck} to recheck`;
  else if (awaiting) button.textContent = zh ? `${awaiting} 项待验收` : `${awaiting} awaiting review`;
  else if (untracked) button.textContent = zh ? `${untracked} 项仅有历史验收` : `${untracked} accepted on record only`;
  else if (outputs.length) button.textContent = zh ? `验收 ${accepted}/${outputs.length}` : `Reviewed ${accepted}/${outputs.length}`;
  else if (submitted) button.textContent = zh ? '有回传 · 验收未登记' : 'Submission recorded · no review';
  else button.textContent = zh ? '验收未登记' : 'Review not recorded';
}

function updateConnection() {
  const label = el('task-live');
  const local = words[state?.lang] ?? words.zh;
  label.textContent = connected ? local.live : local.reconnecting;
  label.dataset.connected = String(connected);
}

function renderLearningBadge(badge, language) {
  const pill = el('learning-status');
  const countEl = el('learning-count');
  const zh = language === 'zh';
  const pending = badge?.pending_count ?? 0;
  const running = Boolean(badge?.running);
  countEl.textContent = running ? '•' : (pending ? String(pending) : '');
  pill.hidden = !running && !pending;
  pill.dataset.state = running ? 'running' : pending ? 'pending' : 'idle';
  if (running) pill.textContent = zh ? '学习中…' : 'Learning…';
  else if (pending) pill.textContent = zh ? `待确认 ${pending} 条经验` : `${pending} lessons pending`;
}

function findTaskMeta(projects, scope) {
  if (!scope) return null;
  for (const p of projects ?? []) {
    const found = p.tasks.find(t => t.scope === scope);
    if (found) return found;
  }
  return null;
}

function renderTaskStateBtn(projects, item, labels) {
  const btn = el('task-state-btn');
  const meta = item && contextMode !== 'project' ? findTaskMeta(projects, item.scope) : null;
  btn.hidden = !meta || state?.readOnly !== false;
  if (btn.hidden) return;
  btn.textContent = meta.active ? labels.closeTask : labels.reactivateTask;
  btn.dataset.active = String(meta.active);
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await postTaskState({ scope: meta.scope, state: meta.active ? 'done' : 'active' });
      open(selectedScope, contextMode === 'docs' ? selectedFile : undefined);
    } finally {
      btn.disabled = false;
    }
  };
}

function render() {
  if (!state) return;
  const language = state.lang ?? 'zh';
  const labels = words[language] ?? words.zh;
  document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
  document.querySelectorAll('[data-i]').forEach(element => { element.textContent = labels[element.dataset.i]; });
  el('nav-search').placeholder = labels.searchNav;
  const projects = state.projects;
  const item = currentItem();
  const isProjectView = contextMode === 'project';
  const activeProjectObj = projects.find(p => p.name === selectedProject) ?? projects[0] ?? null;
  el('crumb').textContent = isProjectView ? labels.project : (selectedProject ?? labels.workspace);
  el('crumb').classList.toggle('is-link', !isProjectView && Boolean(selectedProject));
  el('title').textContent = isProjectView ? (activeProjectObj?.name ?? labels.workspace) : (item?.task ?? selectedProject ?? labels.workspace);
  renderTaskStateBtn(projects, item, labels);
  const published = el('published');
  const current = item?.snapshot?.current;
  if (published.open && (published.dataset.scope !== item?.scope || (published.dataset.version === 'source'
      ? item.snapshot?.statement?.stale || !item.snapshot?.statement?.evidence?.some(e=>e.sha256===published.dataset.sha256)
      : current?.status !== 'current' || current.version !== published.dataset.version))) published.close();
  const build = state.build;
  el('running-build').textContent = build ? 'v'+build.version+' · '+(build.commit || (language === 'zh' ? '提交号未知' : 'Unknown commit')) : '';
  renderDelivery(isProjectView ? null : item, language);
  el('delivery-status').title = el('delivery-status').textContent;
  el('title').title=el('title').textContent;
  syncMenu();
  el('originals').hidden = !item || isProjectView;
  el('crumb').disabled = isProjectView || !selectedProject;
  renderLearningBadge(state.learning, language);
  renderNav(projects, item, labels);
  el('project-workspace').dataset.view = contextMode;
  el('workspace-toolbar').hidden = isProjectView;
  for (const tab of el('task-tabs').querySelectorAll('[data-view]')) {
    const active = tab.dataset.view === primaryView;
    if (active && tab.getAttribute('aria-pressed') !== 'true') {
      const tabs = el('task-tabs');
      const rect = tab.getBoundingClientRect(), bar = tabs.getBoundingClientRect();
      if (rect.left < bar.left || rect.right > bar.right) tabs.scrollLeft += rect.left - bar.left;
    }
    tab.setAttribute('aria-pressed', String(active));
  }
  updateConnection();
  el('context-title').textContent = labels[contextMode];
  el('context-toolbar').hidden = !['docs','timeline'].includes(contextMode);
  el('progress').hidden = true;
  el('assignment-view').hidden = contextMode !== 'overview';
  el('doc-view').hidden = contextMode !== 'docs';
  el('collaboration-view').hidden = !['timeline', 'graph', 'members'].includes(contextMode);
  el('resource-view').hidden = contextMode !== 'resources';
  resources.show(contextMode === 'resources' ? item?.scope : null, language);
  el('learning-view').hidden = contextMode !== 'learning';
  el('project-view').hidden = !isProjectView;
  el('composer').hidden = !item || isProjectView;
  if (isProjectView) {
    projectPanel.render(activeProjectObj, language, state.readOnly !== false);
  }
  if (contextMode === 'learning') {
    const nextLearningKey = JSON.stringify([selectedScope, state.learning, state.needsInit, state.readOnly, language]);
    if (nextLearningKey !== learningKey) {
      learningKey = nextLearningKey;
      learning.refresh(selectedScope, item, language);
    } else {
      learning.setContext(selectedScope, item, language);
    }
  }
  const files = Object.keys(item?.files ?? {});
  el('files').replaceChildren(...files.map(file => new Option(file, file, false, file === selectedFile)));
  el('files').disabled = !files.length;
  if (contextMode === 'docs') {
    if (selectedFile === displayedFile) renderDocument(item && state.text, item ? labels.noFiles : labels.noTask);
    else {
      renderedFile = renderedText = undefined;
      el('locate-quote').hidden = true;
      el('body').textContent = '';
    }
  }
  const faces = portraits(item);
  const members = item?.activity?.members ?? [];
  el('members').replaceChildren(...members.slice(0, 4).map(member => make('span', 'portrait face' + (faces.get(member.name) ?? 1))));
  el('members').hidden = isProjectView || !members.length;
  const chatCount = item?.collaboration?.panel?.boardCount ?? dialogue.render(item, language, faces);
  el('board-count').textContent = chatCount || '';
  el('actors-count').textContent = item?.collaboration?.actors.filter(person => person.role !== 'owner' && person.role !== 'historical').length || '';
  collaboration.render(item, ['timeline','graph','members'].includes(contextMode) ? contextMode : 'hidden', language, faces, id => {
    const entry = item?.collaboration?.events.find(event => event.id === id);
    if (contextMode === 'graph' && entry) return showPane('docs', entry.source, entry.anchor);
    if (entry?.source === boardName(item)) {
      showPane('board');
      if (dialogue.focus(id)) return;
    }
    showPane('timeline');
    collaboration.focusEvent(id);
  });
  controls.render(state, item, faces);
}

el('locate-quote').onclick = locateQuote;
el('files').onchange = () => showPane('docs', el('files').value);
el('delivery-status').onclick = () => showPane('overview');
el('learning-status').onclick = () => showPane('learning');
el('crumb').onclick = () => { if (selectedProject && contextMode !== 'project') showPane('project'); };
el('nav-search').oninput = () => { navQuery = el('nav-search').value; if (state) renderNav(state.projects, currentItem()); };
el('context-back').onclick = () => showPane(primaryView);
for (const tab of el('task-tabs').querySelectorAll('[data-view]')) tab.onclick = () => showPane(tab.dataset.view);
el('originals').onclick = () => showPane('docs');
const narrow = matchMedia('(max-width: 800px)');
function syncMenu() {
  const desktop = !narrow.matches;
  const on = desktop ? !document.body.classList.contains('rail-hidden') : el('sidebar').classList.contains('open');
  el('sidebar').inert = !on;
  el('menu').setAttribute('aria-expanded',String(on));
  el('menu').title = state?.lang==='en' ? 'Toggle sidebar' : '展开或收起项目栏';
}
el('menu').onclick = () => {
  if (narrow.matches) setMenu(!el('sidebar').classList.contains('open'));
  else { document.body.classList.toggle('rail-hidden'); syncMenu(); }
};
narrow.addEventListener('change',()=>setMenu(false));
syncMenu();
document.querySelector('.nav-search-wrap kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
el('scrim').onclick = () => setMenu(false);
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k') {
    event.preventDefault();
    document.body.classList.remove('rail-hidden');
    setMenu(narrow.matches);
    el('nav-search').focus();
    el('nav-search').select();
    return;
  }
  if (event.key !== 'Escape') return;
  if (event.target===el('nav-search') && navQuery) {
    el('nav-search').value='';
    el('nav-search').oninput();
    return;
  }
  setMenu(false);
  if (contextMode !== primaryView) showPane(primaryView);
});
const initial = new URLSearchParams(location.search);
const views = new Map([['overview', 'overview'], ['board', 'board'], ['graph', 'graph'], ['members', 'members'], ['learning', 'learning'], ['resources','resources'], ['project', 'project'], ['docs', 'docs'], ['live', 'graph']]);
const requestedView = initial.get('view');
if (views.has(requestedView)) {
  contextMode = views.get(requestedView);
  if (contextMode !== 'docs') primaryView = contextMode;
}
open(initial.get('scope'));
