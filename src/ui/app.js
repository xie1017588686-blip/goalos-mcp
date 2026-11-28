const words = {
  zh: {
    workbench: '工作台', connecting: '连接中', live: '实时', reconnecting: '重连中', project: '项目', menu: '菜单',
    navigation: '工作台导航', overview: '总览', collaboration: '协作与工位', files: '全部文件', lessons: '正反例', cleanup: '清理归档',
    theme: '暗 / 亮', copyHandoff: '复制接班口令', controller: '主控', noController: '暂无主控', readOnly: '只读',
    parked: '交班备忘', noProject: '暂无项目', loading: '加载中…', noOverview: '未找到总览文档', recentBoard: '看板动态',
    openBoard: '查看看板', workers: '工位', noWorkers: '暂无工位', board: '协作看板', noMessages: '暂无消息',
    all: '全部', dispatches: '派单交差', ownerNotes: '所有者批注', artifacts: '产物', issues: '异常',
    ownerInput: '给主控留言或批注…', send: '发送', sent: '留言已发送', copied: '已复制', copyFailed: '复制失败',
    copyPath: '复制路径', close: '关闭', prev: '← 上一张', next: '下一张 →', imageComparison: '图片对比',
    root: '项目目录', runtime: '运行目录', externalRoot: '工作目录', folder: '文件夹', emptyFolder: '此目录暂无可浏览文件',
    download: '下载原文件', previewUnavailable: '无法预览此文件', log: '日志', noLog: '暂无日志', refreshing: '自动刷新',
    stop: '停止工位', stopConfirm: '停止这个工位？', stoppedNotice: '工位已停止', unavailableStop: '此工位由另一个进程管理',
    candidates: '清理候选', protected: '受保护的文件', manifests: '归档清单', archiveEmpty: '暂无归档', noItems: '暂无条目',
    when_it_happens: '触发场景', bad_example: '反例', good_example: '正例', check_how: '检查方法',
    scope_limit: '适用范围', evidence_path: '证据路径', noLessons: '暂无正反例',
    running: '运行中', queued: '排队中', completed: '已完成', failed: '失败', stopped: '已停止',
    verified: '已验证', unverified: '待验证', deprecated: '已停用',
    owner: '所有者', worker: '工位', system: '系统', executor: '执行', verifier: '核验', note: '留言',
    dispatch: '派单', worker_done: '交差', worker_error: '工位异常', worker_stopped: '停止工位',
    owner_note: '所有者批注', controller_claim: '接班', artifact: '产物', error: '异常', warning: '警告',
    forbidden: '没有权限访问', missing: '未找到文件或记录', tooLarge: '超过预览大小限制', conflict: '工位已结束或由另一个进程管理',
    requestFailed: '操作失败，请重试', stopFailed: '系统未能终止工位进程',
    elapsed: '已用时', progress: '清单进度', waitingOutput: '等待日志输出',
    edit: '编辑', save: '保存', cancel: '取消', newDocument: '+ 新建文档', saved: '已保存', filename: '文件名',
    markdown: 'Markdown 正文', fileExists: '该文件已存在，请换一个文件名', invalidFilename: '请输入不含目录的文件名',
    documentChanged: '文档已有更新。请先复制当前草稿，再重新打开文档。',
    checkboxChanged: '该行已变更，请重新打开文档',
    manageSections: '管理分区', sectionName: '分区名称', sectionPath: '项目内相对路径', sectionView: '视图',
    sectionFiles: '文件', sectionGallery: '画廊', createFolder: '创建文件夹', addSection: '+ 添加分区',
    moveUp: '上移', moveDown: '下移', remove: '移除', invalidSections: '请填写有效的分区名称和目录',
  },
  en: {
    workbench: 'Workbench', connecting: 'Connecting', live: 'Live', reconnecting: 'Reconnecting', project: 'Project', menu: 'Menu',
    navigation: 'Workbench navigation', overview: 'Overview', collaboration: 'Collaboration', files: 'All files', lessons: 'Lessons', cleanup: 'Cleanup & archives',
    theme: 'Dark / Light', copyHandoff: 'Copy handoff prompt', controller: 'Controller', noController: 'No controller', readOnly: 'Read only',
    parked: 'Handoff notes', noProject: 'No projects', loading: 'Loading…', noOverview: 'Overview document unavailable', recentBoard: 'Recent activity',
    openBoard: 'Open board', workers: 'Workers', noWorkers: 'No workers', board: 'Shared board', noMessages: 'No messages',
    all: 'All', dispatches: 'Dispatch & delivery', ownerNotes: 'Owner notes', artifacts: 'Artifacts', issues: 'Issues',
    ownerInput: 'Leave a note for the controller…', send: 'Send', sent: 'Note sent', copied: 'Copied', copyFailed: 'Could not copy',
    copyPath: 'Copy path', close: 'Close', prev: '← Previous', next: 'Next →', imageComparison: 'Image comparison',
    root: 'Project folder', runtime: 'Runtime folder', externalRoot: 'Working folder', folder: 'Folder', emptyFolder: 'No browsable files in this folder',
    download: 'Download file', previewUnavailable: 'Preview unavailable', log: 'Log', noLog: 'No log output yet', refreshing: 'Auto-refreshing',
    stop: 'Stop worker', stopConfirm: 'Stop this worker?', stoppedNotice: 'Worker stopped', unavailableStop: 'This worker belongs to another process',
    candidates: 'Cleanup candidates', protected: 'Protected files', manifests: 'Archive manifests', archiveEmpty: 'No archives', noItems: 'No items',
    when_it_happens: 'Trigger', bad_example: 'Bad example', good_example: 'Good example', check_how: 'How to check',
    scope_limit: 'Applies to', evidence_path: 'Evidence path', noLessons: 'No lessons',
    running: 'Running', queued: 'Queued', completed: 'Completed', failed: 'Failed', stopped: 'Stopped',
    verified: 'Verified', unverified: 'Unverified', deprecated: 'Deprecated',
    owner: 'Owner', worker: 'Worker', system: 'System', executor: 'Executor', verifier: 'Verifier', note: 'Note',
    dispatch: 'Dispatch', worker_done: 'Delivery', worker_error: 'Worker error', worker_stopped: 'Worker stopped',
    owner_note: 'Owner note', controller_claim: 'Handoff', artifact: 'Artifact', error: 'Error', warning: 'Warning',
    forbidden: 'Access denied', missing: 'File or record not found', tooLarge: 'File exceeds the preview limit',
    conflict: 'The worker finished or belongs to another process', requestFailed: 'Action failed. Try again.',
    stopFailed: 'Could not terminate the worker process',
    elapsed: 'Elapsed time', progress: 'Checklist progress', waitingOutput: 'Waiting for log output',
    edit: 'Edit', save: 'Save', cancel: 'Cancel', newDocument: '+ New document', saved: 'Saved', filename: 'Filename',
    markdown: 'Markdown content', fileExists: 'A file with that name already exists', invalidFilename: 'Enter a filename without a folder',
    documentChanged: 'This document changed. Copy your draft before reopening it.',
    checkboxChanged: 'This line changed. Reopen the document.',
    manageSections: 'Manage sections', sectionName: 'Section name', sectionPath: 'Path relative to the project', sectionView: 'View',
    sectionFiles: 'Files', sectionGallery: 'Gallery', createFolder: 'Create folder', addSection: '+ Add section',
    moveUp: 'Move up', moveDown: 'Move down', remove: 'Remove', invalidSections: 'Enter a valid name and folder for each section',
  },
};

const icons = {
  overview: 'M4 3h11l3 3v15H4z M8 10h6m-6 4h6m-6 4h4',
  collaboration: 'M3 5h18v12H9l-4 4v-4H3z M7 9h10m-10 4h7',
  folder: 'M3 6h6l2 3h10v11H3z',
  gallery: 'M3 4h18v16H3z M3 16l5-5 4 4 4-6 5 6 M8 8h.01',
  lessons: 'M3 5h6a3 3 0 0 1 3 3v12a3 3 0 0 0-3-3H3z M21 5h-6a3 3 0 0 0-3 3v12a3 3 0 0 1 3-3h6z',
  cleanup: 'M4 9h16v12H4z M3 4h18v5H3z M10 13h4',
  copy: 'M8 8h12v13H8z M16 4H4v13',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
};
const $ = id => document.getElementById(id);
const imageFile = name => /\.(?:png|jpe?g|webp|gif|avif|svg)$/i.test(name);
const textFile = name => /\.(?:md|markdown|json|jsonl|m?js|cjs|ts|tsx|jsx|py|log|txt|html|css|yaml|yml|csv|toml|xml|sh|ps1)$/i.test(name);
const markdownFile = name => /\.m(?:d|arkdown)$/i.test(name);
let language = document.documentElement.lang === 'en' ? 'en' : 'zh';
let languagePreference = localStorage.getItem('goalos-language');
if (['zh', 'en'].includes(languagePreference)) language = languagePreference;
let theme = localStorage.getItem('goalos-theme') === 'light' ? 'light' : 'dark';
let connection = 'connecting';
let snapshot;
let route;
let filter = 'all';
let currentLoad;
let workerId;
let stopPending = false;
let logTimer;
let gallery = [];
let imageIndex = 0;
let toastTimer;
const t = key => words[language][key] ?? key;
const project = () => snapshot?.projects.find(p => p.id === route?.project);
const belongs = scope => scope?.split('/')[0] === route?.project;
const active = worker => worker.status === 'running' || worker.status === 'queued';
const controllerForProject = () => snapshot.controllers.find(row => row.scope === route.project) ??
  snapshot.controllers.find(row => belongs(row.scope));
const token = document.querySelector('meta[name="goalos-token"]').content;

function node(tag, className, ...children) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  item.append(...children);
  return item;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const stroke = document.createElementNS(svg.namespaceURI, 'path');
  for (const [key, value] of Object.entries({
    d: icons[name], fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  })) stroke.setAttribute(key, value);
  svg.append(stroke);
  return svg;
}

function button(label, action, className, symbol) {
  const item = node('button', className);
  item.type = 'button';
  if (symbol) item.append(icon(symbol));
  item.append(node('span', '', label));
  item.addEventListener('click', action);
  return item;
}

function empty(key) { return node('p', 'empty', t(key)); }

function requestError(error) {
  return t(({ 403: 'forbidden', 404: 'missing', 409: 'conflict', 413: 'tooLarge', 503: 'stopFailed' })[error.status] ?? 'requestFailed');
}

async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw Object.assign(new Error('Request failed'), { status: response.status });
  return response.json();
}

function post(url, body) {
  return request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GoalOS-Token': token }, body: JSON.stringify(body) });
}

function fileUrl(action, { project, section = '', path = '' }, raw = false) {
  const params = new URLSearchParams({ project, section, path });
  if (raw) params.set('raw', '1');
  return `/api/fs/${action}?${params}`;
}

function flash(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2400);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); flash(t('copied')); }
  catch { flash(t('copyFailed')); }
}

function stamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function getRoute() {
  const params = new URLSearchParams(location.hash.slice(1));
  const id = params.get('project');
  const target = snapshot.projects.find(item => item.id === id) ?? snapshot.projects[0];
  const view = params.get('view');
  return {
    project: target?.id ?? '', view: ['overview', 'collaboration', 'files', 'lessons', 'cleanup'].includes(view) ? view : 'overview',
    section: params.get('section') ?? '', path: params.get('path') ?? '',
    kind: params.get('kind') === 'file' ? 'file' : 'directory', anchor: params.get('anchor') ?? '',
  };
}

function navigate(next) {
  const target = { project: route.project, view: 'overview', section: '', path: '', kind: 'directory', anchor: '', ...next };
  const hash = new URLSearchParams(Object.entries(target).filter(([, value]) => value)).toString();
  if (location.hash !== `#${hash}`) history.pushState(null, '', `#${hash}`);
  applyRoute(target);
  window.scrollTo(0, 0);
  if (target.anchor) jumpToAnchor(target.anchor);
}

function applyRoute(next) {
  if (route?.project !== next.project) {
    filter = 'all';
    $('note').value = '';
    if ($('drawer').open) $('drawer').close();
  }
  route = next;
  toggleMenu(false);
  renderSidebar();
  renderPresence();
  renderPage();
}

function renderSidebar() {
  const picker = $('project');
  picker.replaceChildren(...snapshot.projects.map(({ id }) => {
    const option = node('option', '', id);
    option.value = id;
    return option;
  }));
  picker.disabled = !project();
  picker.value = route.project;
  $('handoff').disabled = !project();

  const nav = $('nav');
  nav.replaceChildren();
  const add = (view, symbol, label, section = '') => {
    const item = button(label, () => navigate({ view, section }), 'nav-item', symbol);
    const sectionMatches = section ? route.section === section : !(project()?.sections.some(s => s.id === route.section));
    if (view === route.view && (view !== 'files' || sectionMatches)) item.setAttribute('aria-current', 'page');
    nav.append(item);
  };
  add('overview', 'overview', t('overview'));
  add('collaboration', 'collaboration', t('collaboration'));
  const sections = project()?.sections ?? [];
  if (sections.length || (project() && !snapshot.read_only)) nav.append(node('hr', 'nav-separator'));
  for (const section of sections) add('files', section.view === 'gallery' ? 'gallery' : 'folder', section.label, section.id);
  if (project() && !snapshot.read_only) nav.append(button(t('manageSections'), manageSections, 'nav-item manage-sections', 'settings'));
  add('files', 'folder', t('files'));
  nav.append(node('hr', 'nav-separator'));
  add('lessons', 'lessons', t('lessons'));
  add('cleanup', 'cleanup', t('cleanup'));
}

function status(value) {
  return node('span', `status ${value}`, node('i', 'dot'), t(value));
}

function renderConnection() {
  $('connection').classList.toggle('live', connection === 'live');
  $('connection').lastElementChild.textContent = t(connection);
}

function progressBar(progress, compact = false) {
  const group = node('span', compact ? 'progress compact' : 'progress');
  if (!progress?.total) return group;
  const label = `${progress.done}/${progress.total} · ${progress.pct}%`;
  const meter = node('progress', '');
  meter.max = progress.total;
  meter.value = progress.done;
  meter.setAttribute('aria-label', t('progress'));
  group.append(meter, node('span', '', label));
  return group;
}

function elapsed(seconds = 0) {
  const unit = value => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return `${hours ? hours + ':' : ''}${unit(Math.floor(seconds / 60) % 60)}:${unit(seconds % 60)}`;
}

function workerActivity(worker) {
  const output = worker.latest_line || (worker.status === 'running' ? t('waitingOutput') : '');
  const latest = node('span', 'latest-line', output);
  latest.title = output;
  const clock = node('span', 'elapsed', elapsed(worker.elapsed_sec));
  clock.title = t('elapsed');
  const activity = node('span', 'worker-activity', clock, latest);
  activity.dataset.workerActivity = worker.worker_id;
  return activity;
}

function renderPresence() {
  const controller = controllerForProject();
  const badge = node('span', 'controller', icon('collaboration'), t('controller'), node('strong', '', controller?.controller_id ?? t('noController')));
  if (controller) badge.title = `${controller.scope} · ${controller.engine}`;
  const focused = $('presence').contains(document.activeElement) ? document.activeElement.dataset.workerPill : '';
  const pills = snapshot.workers.filter(row => belongs(row.scope) && active(row)).map(row => {
    const pill = button(row.name, () => openDrawer(row.worker_id), `pill ${row.status}`);
    pill.dataset.workerPill = row.worker_id;
    pill.prepend(node('i', 'dot'));
    pill.append(node('span', 'pill-status', t(row.status)), workerActivity(row));
    return pill;
  });
  $('presence').replaceChildren(badge, ...pills, progressBar(project()?.progress, true));
  if (focused) pills.find(pill => pill.dataset.workerPill === focused)?.focus({ preventScroll: true });
  if (snapshot.read_only) $('presence').append(node('span', 'pill', t('readOnly')));
  const notes = snapshot.park_notes.filter(row => belongs(row.scope));
  $('park').hidden = !notes.length;
  $('park').replaceChildren(node('strong', '', t('parked')), node('ul', '', ...notes.slice(0, 3).map(row => node('li', '', row.reason))));
  $('composer').hidden = route.view !== 'collaboration' || !route.project || snapshot.read_only;
  if ($('drawer').open) renderDrawer();
}

function feed(rows) {
  if (!rows.length) return empty('noMessages');
  return node('div', 'feed', ...rows.map(row => {
    const author = row.sender === row.sender_role ? t(row.sender) : row.sender;
    const item = node('article', 'message', node('header', '', node('strong', '', author),
      node('span', '', t(row.kind)), node('span', '', row.scope), node('time', '', stamp(row.created_at))), node('p', '', row.text));
    if (row.artifact_id) {
      const name = row.artifact_path?.split(/[\\/]/).at(-1) ?? t('artifact');
      const url = `/api/artifact/${encodeURIComponent(row.artifact_id)}`;
      const label = row.artifact_caption || name;
      if (imageFile(name)) {
        const images = snapshot.artifacts.filter(art => belongs(art.scope) && imageFile(art.path))
          .map(art => ({ label: art.caption || art.path.split(/[\\/]/).at(-1), url: `/api/artifact/${encodeURIComponent(art.artifact_id)}` }));
        if (!images.some(image => image.url === url)) images.unshift({ label, url });
        item.append(button(label, () => showImages(images, url), 'text-button'));
      } else {
        const link = node('a', '', label);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        item.append(link);
      }
    }
    return item;
  }));
}

function boardRows() { return snapshot.messages.filter(row => belongs(row.scope)).toReversed(); }

function overviewFeed() {
  return node('section', 'unit', node('div', 'section-heading', node('h2', '', t('recentBoard')),
    button(t('openBoard'), () => navigate({ view: 'collaboration' }), 'text-button')), feed(boardRows().slice(0, 5)));
}

const boardFilters = {
  all: () => true,
  dispatches: row => ['dispatch', 'worker_done'].includes(row.kind),
  ownerNotes: row => row.sender_role === 'owner' && row.kind !== 'worker_stopped',
  artifacts: row => row.artifact_id || row.kind === 'artifact',
  issues: row => /error|fail|warning|stopped/.test(row.kind),
};

function collaboration() {
  const workers = snapshot.workers.filter(row => belongs(row.scope));
  const cards = workers.map(row => {
    const card = button('', () => openDrawer(row.worker_id), 'worker');
    card.replaceChildren(node('div', 'row', node('strong', '', row.name), status(row.status)),
      node('span', 'muted', [row.engine, row.scope, row.gpu_lock].filter(Boolean).join(' · ')), workerActivity(row));
    return card;
  });
  const filters = node('div', 'filters');
  const messages = node('div', '');
  for (const key of Object.keys(boardFilters)) {
    const item = button(t(key), () => {
      filter = key;
      for (const sibling of filters.children) sibling.setAttribute('aria-pressed', String(sibling === item));
      messages.replaceChildren(feed(boardRows().filter(boardFilters[key])));
    });
    item.setAttribute('aria-pressed', String(filter === key));
    filters.append(item);
  }
  messages.append(feed(boardRows().filter(boardFilters[filter])));
  return [node('h1', '', t('collaboration')), node('h2', 'section-heading', t('workers')),
    cards.length ? node('div', 'workers', ...cards) : empty('noWorkers'),
    node('section', 'unit', node('h2', 'section-heading', t('board')), filters, messages)];
}

function lessons() {
  const rows = snapshot.learnings.filter(row => row.project === route.project || row.project === 'common');
  return [node('h1', '', t('lessons')), ...(rows.length ? rows.map(row => {
    const fields = ['when_it_happens', 'bad_example', 'good_example', 'check_how', 'scope_limit', 'evidence_path'];
    return node('details', 'lesson', node('summary', '', row.pattern, status(row.verified_status)),
      node('dl', '', ...fields.flatMap(key => [node('dt', '', t(key)), node('dd', '', row[key])])));
  }) : [empty('noLessons')])];
}

async function cleanup(current, signal) {
  const data = await request(`/api/cleanup?${new URLSearchParams({ scope: current.project })}`, { signal });
  const paths = rows => rows.length ? node('ul', 'paths', ...rows.map(item => node('li', '',
    node('code', '', item.path), item.reason ? node('small', '', item.reason) : ''))) : empty('noItems');
  const archives = data.manifests.map(row => node('details', 'archive',
    node('summary', '', `${row.batch_name} · ${stamp(row.staged_at)}`), node('p', '', row.reason),
    node('ul', 'paths', ...(row.items ?? []).map(item => node('li', '', node('code', '', item.original_path), node('small', '', `→ ${item.staged_path}`))))));
  return [node('h1', '', t('cleanup')), node('h2', '', t('candidates')), paths(data.candidates),
    node('section', 'unit', node('h2', '', t('protected')), paths(data.protected)),
    node('section', 'unit', node('h2', 'section-heading', t('manifests')), ...(archives.length ? archives : [empty('archiveEmpty')]))];
}

function sectionRoot(id) {
  return project()?.sections.find(item => item.id === id);
}

function rootOptions() {
  const { root, allowed_cwds: allowed } = project();
  return [['', t('root'), root], ...allowed.flatMap((item, i) => item === root ? [] : [[`@cwd-${i}`, t('externalRoot'), item]]),
    ['@runtime', t('runtime')]];
}

const slashPath = value => value.replaceAll('\\', '/');
const parentPath = value => value.split('/').slice(0, -1).join('/');
const joinPath = (base, name) => base ? `${base}/${name}` : name;

function resolveSegments(base, relative) {
  const parts = base ? base.split('/') : [];
  for (const segment of relative.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join('/');
}

function relativeTarget(destination, source) {
  const [name, anchor] = destination.split('#');
  const relative = slashPath(decodeURIComponent(name.split('?')[0]));
  if (!relative || /^(?:\/|\w+:)/.test(relative)) return null;
  const base = { project: source.project, view: 'files', section: source.section, kind: 'file', anchor: decodeURIComponent(anchor ?? '') };
  const local = resolveSegments(parentPath(source.path), relative);
  if (local !== null) return { ...base, path: local };
  const absolute = resolveSegments(parentPath(slashPath(source.absolute_path)), relative);
  if (absolute === null) return null;
  for (const [section, , path] of rootOptions()) {
    if (!path) continue;
    const prefix = slashPath(path).replace(/\/$/, '') + '/';
    if (absolute.startsWith(prefix)) return { ...base, section, path: absolute.slice(prefix.length) };
  }
  return null;
}

function jumpToAnchor(anchor) { document.getElementById(`md-${anchor}`)?.scrollIntoView(); }

function markdownLink(label, url, source, image) {
  if (/^(?:https?:|mailto:)/i.test(url)) {
    if (image) return document.createTextNode(label);
    const link = node('a', '', label);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  const link = node('a', '', label);
  try {
    if (url.startsWith('#') && !image) {
      link.href = url;
      link.addEventListener('click', event => { event.preventDefault(); jumpToAnchor(decodeURIComponent(url.slice(1))); });
      return link;
    }
    const target = relativeTarget(url, source);
    if (!target) return document.createTextNode(label);
    link.href = `#${new URLSearchParams(target)}`;
    if (image && imageFile(target.path)) {
      const preview = node('img', '');
      preview.src = fileUrl('read', target, true);
      preview.alt = label;
      preview.loading = 'lazy';
      link.replaceChildren(preview);
    }
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(target);
    });
    return link;
  } catch { return document.createTextNode(label); }
}

function inline(text, source) {
  const pieces = [];
  const tokens = /`([^`]+)`|(!?)\[([^\]]*)\]\(<?([^>\s)]+)>?(?:\s+"[^"]*")?\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let from = 0;
  for (const match of text.matchAll(tokens)) {
    pieces.push(text.slice(from, match.index));
    if (match[1]) pieces.push(node('code', '', match[1]));
    else if (match[4]) pieces.push(markdownLink(match[3], match[4], source, match[2] === '!'));
    else if (match[5]) pieces.push(node('strong', '', match[5]));
    else pieces.push(node('em', '', match[6]));
    from = match.index + match[0].length;
  }
  pieces.push(text.slice(from));
  return pieces;
}

function markdown(text, source, onToggle) {
  const body = node('article', 'prose');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
  const list = /^\s*([-+*]|\d+\.)\s+(.*)$/;
  const fence = /^\s*(`{3,}|~{3,})(.*)$/;
  const divider = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(part => part.trim());
  const table = i => lines[i]?.includes('|') && lines[i + 1]?.includes('|') && cells(lines[i + 1]).every(cell => /^:?-{3,}:?$/.test(cell));
  const opensBlock = i => !lines[i]?.trim() || heading.test(lines[i]) || fence.test(lines[i]) || list.test(lines[i]) ||
    /^\s*>/.test(lines[i]) || divider.test(lines[i]) || table(i);

  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const title = line.match(heading);
    const code = line.match(fence);
    const bullet = line.match(list);
    if (!line.trim()) { i++; continue; }
    if (title) {
      const text = title[2].replace(/\s+#+\s*$/, '');
      const label = node(`h${title[1].length}`, '', ...inline(text, source));
      label.id = `md-${label.textContent.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-')}`;
      body.append(label);
      i++;
    } else if (code) {
      const content = [];
      const end = new RegExp(`^\\s*${code[1][0]}{${code[1].length},}\\s*$`);
      i++;
      while (i < lines.length && !end.test(lines[i])) content.push(lines[i++]);
      if (i < lines.length) i++;
      body.append(node('pre', '', node('code', '', content.join('\n'))));
    } else if (table(i)) {
      const header = node('tr', '', ...cells(line).map(cell => node('th', '', ...inline(cell, source))));
      const rows = [];
      i += 2;
      while (lines[i]?.includes('|') && lines[i].trim()) {
        rows.push(node('tr', '', ...cells(lines[i++]).map(cell => node('td', '', ...inline(cell, source)))));
      }
      body.append(node('div', 'table-wrap', node('table', '', node('thead', '', header), node('tbody', '', ...rows))));
    } else if (divider.test(line)) {
      body.append(node('hr', 'nav-separator'));
      i++;
    } else if (bullet) {
      const ordered = bullet[1].endsWith('.');
      const items = node(ordered ? 'ol' : 'ul', '');
      if (ordered) items.start = parseInt(bullet[1], 10);
      for (let next; (next = lines[i]?.match(list)) && next[1].endsWith('.') === ordered; i++) {
        const task = next[1] !== '+' && next[2].match(/^\[([ xX])\](.*)$/);
        const item = node('li', task ? 'checklist-item' : '');
        if (task) {
          const index = i;
          const check = node('input', '');
          check.type = 'checkbox';
          check.checked = task[1] !== ' ';
          check.disabled = !onToggle;
          check.dataset.lineIndex = index;
          const label = node('span', '', ...inline(task[2].trimStart(), source));
          check.setAttribute('aria-label', label.textContent || t('progress'));
          if (onToggle) check.addEventListener('change', () => onToggle(check, index));
          item.append(check, label);
        } else item.append(...inline(next[2], source));
        items.append(item);
      }
      body.append(items);
    } else if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      body.append(node('blockquote', '', node('p', '', ...inline(quote.join(' '), source))));
    } else {
      const paragraph = [lines[i++].trim()];
      while (i < lines.length && !opensBlock(i)) paragraph.push(lines[i++].trim());
      body.append(node('p', '', ...inline(paragraph.join(' '), source)));
    }
  }
  return body;
}

function fileHeading(current, path, action) {
  const section = sectionRoot(current.section);
  const opts = rootOptions();
  const rootLabel = section?.label ?? opts.find(option => option[0] === current.section)?.[1] ?? t('root');
  const crumb = node('div', 'crumbs', button(rootLabel, () => navigate({ ...current, path: '', kind: 'directory' }), 'text-button'));
  const parts = path ? path.split('/') : [];
  parts.forEach((part, index) => {
    const at = parts.slice(0, index + 1).join('/');
    crumb.append(node('span', '', '/'), index === parts.length - 1 ? node('span', '', part) :
      button(part, () => navigate({ ...current, path: at, kind: 'directory' }), 'text-button'));
  });
  const bar = node('div', 'filebar');
  if (parts.length) bar.append(crumb);
  if (!section) {
    const picker = node('select', '');
    picker.setAttribute('aria-label', t('root'));
    if (current.section === '@overview') opts.push(['@overview', rootLabel]);
    for (const [id, title, path] of opts) {
      const option = node('option', '', id.startsWith('@cwd-') ? `${title} · ${slashPath(path).split('/').at(-1)}` : title);
      option.value = id;
      picker.append(option);
    }
    picker.value = current.section;
    picker.addEventListener('change', () => navigate({ view: 'files', section: picker.value }));
    bar.append(picker);
  }
  const title = node('div', 'page-heading', node('h1', '', section?.label ?? t('files')));
  if (action) title.append(action);
  return [title, ...(bar.childElementCount ? [bar] : [])];
}

function fileTarget(current) {
  return { project: current.project, section: current.section, path: current.path };
}

function labeled(label, control) {
  return node('label', 'field', node('span', '', label), control);
}

function documentEditor(current, { content = '', create = false, version, cancel, done }) {
  const editingRoute = route;
  const form = node('form', 'document-editor');
  const textarea = node('textarea', '');
  textarea.value = content;
  textarea.spellcheck = false;
  const filename = node('input', '');
  if (create) {
    filename.required = true;
    form.append(labeled(t('filename'), filename));
  }
  const save = node('button', 'primary', t('save'));
  save.type = 'submit';
  const back = button(t('cancel'), cancel);
  const errorText = node('p', 'form-error');
  errorText.setAttribute('role', 'status');
  form.append(labeled(t('markdown'), textarea), node('div', 'form-actions', back, save), errorText);
  form.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!save.disabled) form.requestSubmit();
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const target = fileTarget(current);
    if (create) {
      const name = filename.value.trim();
      if (!name || /[\\/]/.test(name)) { errorText.textContent = t('invalidFilename'); return; }
      target.path = joinPath(current.path, /\.md$/i.test(name) ? name : name + '.md');
    }
    save.disabled = back.disabled = textarea.readOnly = filename.readOnly = true;
    errorText.textContent = '';
    try {
      await post('/api/fs/write', { ...target, content: textarea.value, create, version });
      if (form.isConnected && route === editingRoute) done(target);
      flash(t('saved'));
    } catch (error) {
      errorText.textContent = error.status === 409 ? t(create ? 'fileExists' : 'documentChanged') : requestError(error);
    } finally { save.disabled = back.disabled = textarea.readOnly = filename.readOnly = false; }
  });
  return { form, focus: () => (create ? filename : textarea).focus() };
}

function documentPanel(current, file, links) {
  const panel = node('section', 'document');
  const source = { ...current, ...file };
  const writable = !snapshot.read_only && file.editable && /\.md$/i.test(file.path);
  function preview(focusIndex, focusEdit = false) {
    const bar = node('div', 'document-actions', ...links);
    const meter = progressBar(file.progress);
    if (meter.childElementCount) bar.append(meter);
    if (writable) bar.append(button(t('edit'), edit, 'document-edit'));
    panel.replaceChildren(bar, markdown(file.text, source, writable ? toggle : undefined));
    if (!bar.childElementCount) bar.remove();
    if (focusIndex !== undefined) panel.querySelector(`[data-line-index="${focusIndex}"]`)?.focus({ preventScroll: true });
    if (focusEdit) panel.querySelector('.document-edit')?.focus({ preventScroll: true });
  }
  function edit() {
    const editor = documentEditor(current, {
      content: file.text,
      version: file.version,
      cancel: () => preview(undefined, true),
      done: () => renderPage(),
    });
    panel.replaceChildren(editor.form);
    editor.focus();
  }
  async function toggle(check, lineIndex) {
    const checked = check.checked;
    const checks = [...panel.querySelectorAll('input[type="checkbox"]')];
    const edit = panel.querySelector('.document-edit');
    for (const item of checks) item.disabled = true;
    edit.disabled = true;
    try {
      const result = await post('/api/fs/toggle-checkbox', {
        ...fileTarget(current), line_index: lineIndex, checked, version: file.version,
      });
      file.text = result.content;
      file.progress = result.progress;
      file.version = result.version;
      if (panel.isConnected) preview(document.activeElement === document.body ? lineIndex : undefined);
    } catch (error) {
      check.checked = !checked;
      flash(error.status === 409 ? t('checkboxChanged') : requestError(error));
    } finally {
      for (const item of checks) item.disabled = false;
      edit.disabled = false;
    }
  }
  preview();
  return panel;
}

function taskCard(entry, target) {
  const card = button('', () => navigate(target), 'task-card');
  card.replaceChildren(node('div', 'task-title', icon('overview'), node('strong', '', entry.title)),
    node('small', 'task-path', target.path));
  if (entry.excerpt) card.append(node('span', 'task-excerpt', entry.excerpt));
  if (entry.progress) card.append(progressBar(entry.progress));
  return card;
}

function manageSections() {
  const dialog = $('sections-dialog');
  const current = project();
  const prefix = slashPath(current.root).replace(/\/$/, '') + '/';
  const sections = current.sections.map(section => {
    const folder = slashPath(section.path);
    return { ...section, view: section.view ?? 'files', path: folder.startsWith(prefix) ? folder.slice(prefix.length) : folder };
  });
  const list = node('div', 'section-list');
  const fieldset = node('fieldset', '');
  const form = node('form', 'sections-form', fieldset);
  const errorText = node('p', 'form-error');
  errorText.setAttribute('role', 'status');
  function renderRows(focusIndex, action) {
    list.replaceChildren(...sections.map((section, index) => {
      const label = node('input', '');
      label.value = section.label;
      label.required = true;
      label.addEventListener('input', () => { section.label = label.value; });
      const folder = node('input', '');
      folder.value = section.path;
      folder.required = true;
      folder.addEventListener('input', () => { section.path = folder.value; });
      const view = node('select', '');
      for (const [name, key] of [['files', 'sectionFiles'], ['gallery', 'sectionGallery']]) {
        const option = node('option', '', t(key));
        option.value = name;
        view.append(option);
      }
      view.value = section.view;
      view.addEventListener('change', () => { section.view = view.value; });
      const create = node('input', '');
      create.type = 'checkbox';
      create.checked = section.createDir ?? false;
      create.addEventListener('change', () => { section.createDir = create.checked; });
      const move = (offset, key) => {
        const adjacent = index + offset;
        const control = button(t(key), () => {
          [sections[index], sections[adjacent]] = [sections[adjacent], sections[index]];
          renderRows(adjacent, key);
        }, 'move-section');
        control.dataset.action = key;
        control.disabled = adjacent < 0 || adjacent >= sections.length;
        return control;
      };
      const remove = button(t('remove'), () => {
        sections.splice(index, 1);
        renderRows(Math.min(index, sections.length - 1));
        if (!sections.length) add.focus();
      }, 'text-button danger');
      return node('div', 'section-row', labeled(t('sectionName'), label), labeled(t('sectionPath'), folder),
        labeled(t('sectionView'), view), node('div', 'section-options',
          node('label', 'inline-field', create, t('createFolder')), move(-1, 'moveUp'), move(1, 'moveDown'), remove));
    }));
    const row = list.children[focusIndex];
    const control = action && row?.querySelector(`[data-action="${action}"]:not(:disabled)`);
    (control || row?.querySelector('input'))?.focus();
  }
  const add = button(t('addSection'), () => {
    sections.push({ id: `section-${crypto.randomUUID().slice(0, 8)}`, label: '', path: '', view: 'files', createDir: true });
    renderRows(sections.length - 1);
  }, 'text-button');
  const save = node('button', 'primary', t('save'));
  save.type = 'submit';
  fieldset.append(list, add, node('div', 'form-actions', button(t('cancel'), () => dialog.close()), save));
  form.append(errorText);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (fieldset.disabled) return;
    fieldset.disabled = true;
    errorText.textContent = '';
    try {
      const updated = await post('/api/project/sections', { project: current.id, sections });
      if (route.project === current.id) {
        project().sections = updated.sections;
        refreshSections();
      }
      dialog.close();
      flash(t('saved'));
    } catch (error) { errorText.textContent = error.status === 400 ? t('invalidSections') : requestError(error); }
    finally { fieldset.disabled = false; }
  });
  $('sections-body').replaceChildren(form);
  renderRows();
  dialog.showModal();
}

function refreshSections() {
  if (route.view === 'files' && route.section && !route.section.startsWith('@') && !sectionRoot(route.section)) {
    navigate({ view: 'files' });
    return;
  }
  renderSidebar();
  if (route.view === 'files' && !$('view').querySelector('.document-editor')) renderPage();
}

async function fileListing(current, signal) {
  const { path, entries, editable } = await request(fileUrl('list', current), { signal });
  const createArea = node('div', 'create-document');
  const create = editable && !snapshot.read_only ? button(t('newDocument'), () => {
    const editor = documentEditor({ ...current, path }, {
      create: true,
      cancel: () => { createArea.replaceChildren(); create.disabled = false; create.focus(); },
      done: target => navigate({ ...current, ...target, kind: 'file' }),
    });
    create.disabled = true;
    createArea.replaceChildren(editor.form);
    editor.focus();
  }) : null;
  const rows = fileHeading(current, path, create);
  if (create) rows.push(createArea);
  const visual = sectionRoot(current.section)?.view === 'gallery';
  const images = entries.filter(entry => entry.type === 'file' && imageFile(entry.name)).map(entry => {
    const target = { ...current, path: joinPath(path, entry.name) };
    return { label: entry.name, url: fileUrl('read', target, true) };
  });
  const tasks = entries.filter(entry => entry.title).map(entry =>
    taskCard(entry, { ...current, path: joinPath(path, entry.name), kind: 'file' }));
  const otherAssets = visual ? entries.filter(entry => entry.type === 'file' && !entry.title && !imageFile(entry.name)) : [];
  if (images.length || otherAssets.length) {
    const tiles = images.map(({ label, url }) => {
      const thumbnail = node('img', '');
      thumbnail.src = url;
      thumbnail.alt = '';
      thumbnail.loading = 'lazy';
      const item = button(label, () => showImages(images, url));
      item.prepend(thumbnail);
      return item;
    });
    for (const { name } of otherAssets) {
      tiles.push(button(name, () => navigate({ ...current, path: joinPath(path, name), kind: 'file' }), 'asset-tile', 'overview'));
    }
    rows.push(node('div', 'gallery', ...tiles));
  }
  if (tasks.length) rows.push(node('div', 'task-grid', ...tasks));
  const others = entries.filter(entry => entry.type === 'directory' || (!visual && !entry.title && !imageFile(entry.name)));
  if (others.length) rows.push(node('div', 'filelist', ...others.map(entry => {
    const directory = entry.type === 'directory';
    const item = button(entry.name, () => navigate({ ...current, path: joinPath(path, entry.name), kind: entry.type }),
      'file-row', directory ? 'folder' : 'overview');
    if (directory) item.append(node('span', 'muted', t('folder')));
    return item;
  })));
  if (!entries.length) rows.push(empty('emptyFolder'));
  return { rows, images };
}

function downloadFile(current) {
  const link = node('a', '', t('download'));
  link.href = fileUrl('read', current, true);
  link.download = current.path.split('/').at(-1);
  return link;
}

async function fileView(current, signal) {
  if (current.kind !== 'file') return (await fileListing(current, signal)).rows;
  if (imageFile(current.path)) {
    const folder = { ...current, path: parentPath(current.path), kind: 'directory' };
    const { rows, images } = await fileListing(folder, signal);
    const url = fileUrl('read', current, true);
    if (images.some(image => image.url === url)) showImages(images, url);
    return rows;
  }
  const file = textFile(current.path) ? await request(fileUrl('read', current), { signal }) : null;
  const folder = parentPath(current.path);
  const rows = fileHeading(current, folder);
  const section = sectionRoot(current.section);
  const links = [downloadFile(current)];
  if (!folder) links.unshift(button(`← ${section?.label ?? t('files')}`, () =>
    navigate({ ...current, path: '', kind: 'directory', anchor: '' }), 'text-button'));
  if (file) links.push(button(t('copyPath'), () => copy(file.absolute_path), 'text-button', 'copy'));
  if (file && markdownFile(file.path)) return [...rows.slice(1), documentPanel(current, file, links)];
  rows.push(node('div', 'document-actions', ...links));
  if (!file) rows.push(empty('previewUnavailable'));
  else {
    const lines = node('code', '');
    for (const line of file.text.split(/\r?\n/)) lines.append(node('span', '', line));
    rows.push(node('pre', 'code-lines', lines));
  }
  return rows;
}

async function overview(current, signal) {
  const recent = node('div', '');
  recent.id = 'overview-feed';
  const section = '@overview';
  let body;
  try {
    const file = await request(fileUrl('read', { ...current, section }), { signal });
    body = documentPanel({ ...current, section }, file, []);
  } catch (error) {
    if (signal.aborted) throw error;
    body = node('div', '', node('h1', '', t('overview')), empty(error.status === 404 ? 'noOverview' :
      ({ 403: 'forbidden', 413: 'tooLarge' }[error.status] ?? 'requestFailed')));
  }
  recent.append(overviewFeed());
  return [body, recent];
}

async function renderPage() {
  currentLoad?.abort();
  const load = new AbortController();
  currentLoad = load;
  const { signal } = load;
  const view = $('view');
  const current = route;
  if (!project()) { view.replaceChildren(empty('noProject')); return; }
  const pages = { overview, collaboration, files: fileView, lessons, cleanup };
  try {
    const rows = await pages[current.view](current, signal);
    if (signal.aborted) return;
    view.replaceChildren(...rows);
    if (current.anchor) jumpToAnchor(current.anchor);
  } catch (error) {
    if (!signal.aborted) view.replaceChildren(node('h1', '', sectionRoot(current.section)?.label ?? t(current.view)),
      ...(current.view === 'files' ? fileHeading(current, current.path).slice(1) : []), node('p', 'empty', requestError(error)));
  }
}

function showImages(images, url) {
  if (!images.length) return;
  gallery = images;
  imageIndex = Math.max(0, images.findIndex(image => image.url === url));
  if (!$('lightbox').open) $('lightbox').showModal();
  renderImage();
}

function renderImage() {
  const { label, url } = gallery[imageIndex];
  $('image').src = url;
  $('image').alt = label;
  $('image-caption').textContent = label;
  $('image-index').textContent = `${imageIndex + 1} / ${gallery.length}`;
  $('prev').disabled = gallery.length < 2;
  $('next').disabled = gallery.length < 2;
}

function shiftImage(offset) {
  imageIndex = (imageIndex + offset + gallery.length) % gallery.length;
  renderImage();
}

function currentWorker() { return snapshot?.workers.find(row => row.worker_id === workerId); }

function renderDrawer() {
  const worker = currentWorker();
  if (!worker) { $('drawer').close(); return; }
  $('drawer-title').textContent = worker.name;
  $('drawer-meta').replaceChildren(status(worker.status), ` · ${worker.engine} · ${worker.scope}`);
  $('stop').hidden = snapshot.read_only || !active(worker);
  $('stop').disabled = stopPending || !worker.stoppable;
  $('stop').title = worker.stoppable ? '' : t('unavailableStop');
  $('log-state').textContent = active(worker) ? t('refreshing') : t('log');
}

async function refreshLog(id, signal) {
  const log = $('worker-log');
  try {
    const { lines } = await request(`/api/worker/${encodeURIComponent(id)}/log?tail=120`, { signal });
    if (signal.aborted) return;
    const pinned = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
    const text = lines.join('\n') || t('noLog');
    if (log.textContent !== text) log.textContent = text;
    if (pinned) log.scrollTop = log.scrollHeight;
  } catch (error) {
    if (!signal.aborted) log.textContent = error.status === 404 ? t('noLog') : requestError(error);
  }
}

let logLoad;
function openDrawer(id) {
  workerId = id;
  const drawer = $('drawer');
  drawer.showModal();
  renderDrawer();
  $('worker-log').textContent = t('loading');
  logLoad = new AbortController();
  const { signal } = logLoad;
  const poll = async () => {
    await refreshLog(id, signal);
    if (!signal.aborted && currentWorker() && active(currentWorker())) logTimer = setTimeout(poll, 850);
  };
  poll();
}

function setLanguage() {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  document.title = `GoalOS · ${t('workbench')}`;
  for (const item of document.querySelectorAll('[data-i18n]')) item.textContent = t(item.dataset.i18n);
  $('connection').lastElementChild.removeAttribute('data-i18n');
  $('nav').setAttribute('aria-label', t('navigation'));
  $('menu').setAttribute('aria-label', t('menu'));
  $('lightbox').setAttribute('aria-label', t('imageComparison'));
  for (const close of document.querySelectorAll('.close')) close.setAttribute('aria-label', t('close'));
  $('theme').textContent = t('theme');
  $('note').placeholder = t('ownerInput');
  $('handoff').prepend(icon('copy'));
  renderConnection();
  if (snapshot) { renderSidebar(); renderPresence(); renderPage(); }
}

function toggleMenu(open) {
  $('sidebar').classList.toggle('open', open);
  $('menu').setAttribute('aria-expanded', String(open));
}

function accept(next) {
  const previous = snapshot;
  snapshot = next;
  if (!route || !project()) { applyRoute(getRoute()); return; }
  const beforeProject = previous.projects.find(item => item.id === route.project);
  const afterProject = project();
  renderPresence();
  const workerStates = state => JSON.stringify(state.workers.filter(row => belongs(row.scope))
    .map(({ worker_id, status }) => [worker_id, status]));
  const workersChanged = workerStates(next) !== workerStates(previous);
  if (route.view === 'collaboration') {
    if (next.head_seq !== previous.head_seq || workersChanged) renderPage();
    else {
      const byId = new Map(next.workers.map(worker => [worker.worker_id, worker]));
      for (const activity of $('view').querySelectorAll('[data-worker-activity]')) {
        const worker = byId.get(activity.dataset.workerActivity);
        if (worker) activity.replaceWith(workerActivity(worker));
      }
    }
  }
  if (JSON.stringify(beforeProject?.sections) !== JSON.stringify(afterProject.sections)) refreshSections();
  else if (route.view === 'files' && route.kind === 'directory' &&
    (beforeProject?.files_revision !== afterProject.files_revision || beforeProject?.progress?.done !== afterProject.progress?.done ||
      beforeProject?.progress?.total !== afterProject.progress?.total) && !$('view').querySelector('.document-editor')) renderPage();
  if (route.view === 'overview' && next.head_seq !== previous.head_seq) $('overview-feed')?.replaceChildren(overviewFeed());
  if (route.view === 'lessons' && JSON.stringify(next.learnings) !== JSON.stringify(previous.learnings)) renderPage();
  if (route.view === 'cleanup' && (next.head_seq !== previous.head_seq || workersChanged)) renderPage();
}

$('project').addEventListener('change', event => navigate({ project: event.target.value }));
$('menu').addEventListener('click', () => toggleMenu(!$('sidebar').classList.contains('open')));
$('language').addEventListener('click', () => {
  language = language === 'zh' ? 'en' : 'zh';
  languagePreference = language;
  localStorage.setItem('goalos-language', languagePreference);
  setLanguage();
});
$('theme').addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('goalos-theme', theme);
  document.documentElement.dataset.theme = theme;
});
$('handoff').addEventListener('click', () => {
  const scope = controllerForProject()?.scope ?? route.project;
  copy(language === 'zh' ? `接手 ${scope} 的 GoalOS 主控。先调用 handoff 读取交班备忘、在途工位和项目规则。` :
    `Take over as GoalOS controller for ${scope}. Call handoff to read the notes, active workers, and project rules.`);
});
$('composer').addEventListener('submit', async event => {
  event.preventDefault();
  const projectId = route.project;
  const scope = controllerForProject()?.scope ?? projectId;
  const note = $('note');
  const text = note.value.trim();
  if (!text) return;
  const send = event.submitter ?? $('composer').querySelector('button');
  send.disabled = true;
  try {
    await post('/api/board/post', { scope, text });
    if (route.project === projectId && note.value.trim() === text) note.value = '';
    flash(t('sent'));
  } catch (error) { flash(requestError(error)); }
  finally { send.disabled = false; }
});
$('stop').addEventListener('click', async () => {
  const worker = currentWorker();
  if (stopPending || !worker?.stoppable || !active(worker) || !confirm(t('stopConfirm'))) return;
  stopPending = true;
  renderDrawer();
  try {
    const stopped = await post(`/api/worker/${encodeURIComponent(worker.worker_id)}/stop`, { scope: worker.scope });
    Object.assign(worker, stopped, { stoppable: false });
    renderPresence();
    if (route.view === 'collaboration') renderPage();
    if (workerId === worker.worker_id) $('log-state').textContent = t('stoppedNotice');
  } catch (error) { if (workerId === worker.worker_id) $('log-state').textContent = requestError(error); }
  finally { stopPending = false; $('stop').disabled = !currentWorker()?.stoppable; }
});
$('drawer').addEventListener('close', () => { logLoad?.abort(); clearTimeout(logTimer); workerId = undefined; });
for (const dialog of [$('drawer'), $('lightbox'), $('sections-dialog')]) {
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());
}
$('prev').addEventListener('click', () => shiftImage(-1));
$('next').addEventListener('click', () => shiftImage(1));
$('lightbox').addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    shiftImage(event.key === 'ArrowLeft' ? -1 : 1);
  }
});
window.addEventListener('popstate', () => { if (snapshot) applyRoute(getRoute()); });

document.documentElement.dataset.theme = theme;
setLanguage();
$('view').replaceChildren(empty('loading'));
const events = new EventSource('/api/events');
events.addEventListener('snapshot', event => {
  const next = JSON.parse(event.data);
  if (!['zh', 'en'].includes(languagePreference) && next.lang !== language) {
    language = next.lang;
    setLanguage();
  }
  connection = 'live';
  renderConnection();
  accept(next);
});
events.onerror = () => {
  connection = 'reconnecting';
  renderConnection();
  if (!snapshot) $('view').replaceChildren(empty('reconnecting'));
};
