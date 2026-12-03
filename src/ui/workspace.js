import { collaborationView } from './collaboration-view.js';
import { activityControls } from './activity.js';
import { dialogueView } from './dialogue-view.js';
import { learningView } from './learning-view.js';

const el = id => document.getElementById(id);
const make = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const words = {
  zh: { filterBoard:'搜索与筛选', projects: '项目', workspace: '工作区', graph: '关系图', docs: '原件', board: '聊天板', timeline: '过程动态',
    overview: '概览', members: '成员', learning: '经验', back: '返回', live: '实时', reconnecting: '正在重连', openBoard: '打开留言板原件',
    noTask: '这个项目还没有任务记录。', noFiles: '本任务还没有 Markdown 原件。' },
  en: { filterBoard:'Search and filters', projects: 'Projects', workspace: 'Workspace', graph: 'Graph', docs: 'Originals', board: 'Chat board', timeline: 'Timeline',
    overview: 'Overview', members: 'Members', learning: 'Learnings', back: 'Back', live: 'Live', reconnecting: 'Reconnecting', openBoard: 'Open original board',
    noTask: 'This project has no task records.', noFiles: 'No Markdown documents for this task.' },
};
const expanded = new Set();
let stream, state, selectedProject, selectedScope, selectedFile, displayedFile;
let contextMode = 'overview';
let primaryView = 'overview';
let connected = false;
let navigationKey = '';
let subscriptionView;
const payloadView = () => ['overview','graph'].includes(contextMode) ? contextMode : 'detail';
let documentAnchor = '';
let renderedFile, renderedText;
let learningKey = '';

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
const controls = activityControls({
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

function open(scope, doc) {
  stream?.close();
  selectedScope = scope;
  selectedFile = doc;
  const query = new URLSearchParams();
  subscriptionView = payloadView();
  query.set('view', subscriptionView);
  if (scope) query.set('scope', scope);
  if (doc) query.set('document', doc);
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
  if (['overview','board','members','graph','learning'].includes(next)) primaryView = next;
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
      open(item.scope, file);
      el('body').textContent = '';
    }
  }
  if (selectedScope && subscriptionView !== payloadView()) {
    open(selectedScope, next === 'docs' ? selectedFile : undefined);
    return;
  }
  render();
}

function setMenu(opened) {
  el('sidebar').classList.toggle('open', opened);
  el('menu').setAttribute('aria-expanded', String(opened));
  el('scrim').hidden = !opened;
}

function renderNav(projects, item) {
  const key = JSON.stringify([projects.map(project => [project.name, project.tasks.map(task => task.scope)]),
    [...expanded], item?.scope, selectedProject]);
  if (key === navigationKey) return;
  navigationKey = key;
  const groups = projects.map(project => {
    const group = make('div', 'project-group');
    const control = make('button', 'project-button');
    control.setAttribute('aria-expanded', String(expanded.has(project.name)));
    control.append(make('i', 'chevron'), make('i', 'folder'), make('span', 'nav-label', project.name));
    control.onclick = () => {
      if (expanded.has(project.name)) expanded.delete(project.name);
      else expanded.add(project.name);
      if (!project.tasks.length) {
        stream?.close();
        selectedProject = project.name;
        selectedScope = selectedFile = undefined;
        setMenu(false);
        showPane('overview');
      } else renderNav(projects, currentItem());
    };
    group.append(control);
    if (expanded.has(project.name)) for (const task of project.tasks) {
      const link = make('button', 'task-link');
      link.title = task.name;
      link.append(make('span', 'nav-label', task.name));
      if (task.scope === item?.scope) link.setAttribute('aria-current', 'page');
      link.onclick = () => {
        selectedProject = project.name;
        setMenu(false);
        open(task.scope);
        showPane('overview');
      };
      group.append(link);
    }
    return group;
  });
  el('projects').replaceChildren(...groups);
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

function renderDocument(text, empty) {
  const body = el('body');
  if (!documentAnchor && renderedFile === selectedFile && renderedText === text) return;
  renderedFile = selectedFile;
  renderedText = text;
  const start = documentAnchor ? text?.lastIndexOf(documentAnchor) : -1;
  if (!(start >= 0)) {
    body.textContent = text ?? empty;
    return;
  }
  const match = make('mark', 'document-target', documentAnchor);
  body.replaceChildren(document.createTextNode(text.slice(0, start)), match,
    document.createTextNode(text.slice(start + documentAnchor.length)));
  if (contextMode === 'docs') requestAnimationFrame(() => match.scrollIntoView({ block: 'center' }));
  documentAnchor = '';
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
  if (awaiting) button.textContent = zh ? `${awaiting} 项待验收` : `${awaiting} awaiting review`;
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

function render() {
  if (!state) return;
  const language = state.lang ?? 'zh';
  const labels = words[language] ?? words.zh;
  document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
  document.querySelectorAll('[data-i]').forEach(element => { element.textContent = labels[element.dataset.i]; });
  const projects = state.projects;
  const item = currentItem();
  el('crumb').textContent = selectedProject ?? labels.workspace;
  el('title').textContent = item?.task ?? selectedProject ?? labels.workspace;
  renderDelivery(item, language);
  renderLearningBadge(state.learning, language);
  renderNav(projects, item);
  el('project-workspace').dataset.view = contextMode;
  for (const tab of el('task-tabs').querySelectorAll('[data-view]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.view === primaryView));
  }
  updateConnection();
  el('context-title').textContent = labels[contextMode];
  el('context-toolbar').hidden = !['docs','timeline'].includes(contextMode);
  el('progress').hidden = true;
  el('assignment-view').hidden = contextMode !== 'overview';
  el('doc-view').hidden = contextMode !== 'docs';
  el('collaboration-view').hidden = !['timeline', 'graph', 'members'].includes(contextMode);
  el('learning-view').hidden = contextMode !== 'learning';
  el('composer').hidden = !item;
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
      el('body').textContent = '';
    }
  }
  const faces = portraits(item);
  const members = item?.activity?.members ?? [];
  el('members').replaceChildren(...members.slice(0, 4).map(member => make('span', 'portrait face' + (faces.get(member.name) ?? 1))));
  el('members').hidden = !members.length;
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

el('files').onchange = () => showPane('docs', el('files').value);
el('delivery-status').onclick = () => showPane('overview');
el('learning-status').onclick = () => showPane('learning');
el('context-back').onclick = () => showPane(primaryView);
for (const tab of el('task-tabs').querySelectorAll('[data-view]')) tab.onclick = () => showPane(tab.dataset.view);
el('menu').onclick = () => setMenu(!el('sidebar').classList.contains('open'));
el('scrim').onclick = () => setMenu(false);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  setMenu(false);
  if (contextMode !== primaryView) showPane(primaryView);
});
const initial = new URLSearchParams(location.search);
const views = new Map([['overview', 'overview'], ['board', 'board'], ['graph', 'graph'], ['members', 'members'], ['learning', 'learning'], ['docs', 'docs'], ['live', 'graph']]);
const requestedView = initial.get('view');
if (views.has(requestedView)) {
  contextMode = views.get(requestedView);
  if (contextMode !== 'docs') primaryView = contextMode;
}
open(initial.get('scope'));
