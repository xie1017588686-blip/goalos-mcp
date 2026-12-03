const make = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

const copy = {
  zh: {
    activeTitle: '活跃工单',
    historyTitle: n => `以往与已完结工单 (${n})`,
    depsTitle: '工单依赖链',
    noActive: '当前项目暂无活跃工单。可以从下方以往工单重新激活，或由主控接班新开单。',
    noHistory: '暂无以往工单。',
    searchPlaceholder: '筛选本项目的历史工单…',
    openTask: '进入工单',
    closeTask: '结单收起',
    reactivate: '重新激活',
    editDeps: '设置依赖',
    saveDeps: '保存依赖',
    cancel: '取消',
    depsPlaceholder: '填写前置工单名，多个用逗号分隔（留空清除）',
    waitingPrefix: '等 ',
    depSatisfied: '已完结',
    depPending: '未完结',
    states: {
      running: '运行中',
      active: '进行中',
      review: '待验收',
      blocked: '阻塞',
      waiting: '等待前置',
      done: '已完结',
      archived: '以往工单',
    },
    stats: (active, waiting, history) => `进行中 ${active}${waiting ? ` · 等待前置 ${waiting}` : ''} · 以往 ${history}`,
    updatedOk: '工单状态已更新。',
    readOnly: '只读模式下不可修改工单状态。',
  },
  en: {
    activeTitle: 'Active Work Orders',
    historyTitle: n => `History & Completed (${n})`,
    depsTitle: 'Dependency Chain',
    noActive: 'No active work orders in this project. Reactivate one from history or claim a task as controller.',
    noHistory: 'No historical work orders.',
    searchPlaceholder: 'Filter historical work orders…',
    openTask: 'Open task',
    closeTask: 'Close to history',
    reactivate: 'Reactivate',
    editDeps: 'Dependencies',
    saveDeps: 'Save',
    cancel: 'Cancel',
    depsPlaceholder: 'Upstream task names separated by commas (blank to clear)',
    waitingPrefix: 'Waiting: ',
    depSatisfied: 'Done',
    depPending: 'Pending',
    states: {
      running: 'Running',
      active: 'Active',
      review: 'In review',
      blocked: 'Blocked',
      waiting: 'Waiting',
      done: 'Done',
      archived: 'History',
    },
    stats: (active, waiting, history) => `${active} active${waiting ? ` · ${waiting} waiting` : ''} · ${history} history`,
    updatedOk: 'Work order updated.',
    readOnly: 'Read-only mode: state changes are disabled.',
  },
};

function tokenHeader() {
  return document.querySelector('meta[name="goalos-token"]')?.content ?? '';
}

export async function postTaskState(payload) {
  const res = await fetch('/api/task/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goalos-token': tokenHeader() },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export function effectiveBadgeKey(task) {
  if (task.running_workers > 0) return 'running';
  if (task.state === 'blocked') return 'blocked';
  if (task.state === 'review') return 'review';
  if (task.waiting) return 'waiting';
  return task.state || 'archived';
}

export function projectView(container, { openTask, onUpdated } = {}) {
  let historyFilter = '';
  let editingScope = null;
  let feedback = '';
  let feedbackTone = 'info';
  let busy = false;
  let lastArgs = null;

  function renderDependencyFlow(project, t) {
    const withDeps = project.tasks.filter(task => task.dependencies?.length > 0);
    if (!withDeps.length) return null;
    const sec = make('section', 'pj-section');
    sec.append(make('h3', 'lrn-section-title', `${t.depsTitle} (${withDeps.length})`));
    const flow = make('div', 'pj-flow');
    for (const task of withDeps) {
      const row = make('div', 'pj-flow-row');
      const upstream = make('div', 'pj-flow-upstream');
      for (const dep of task.dependencies) {
        const chip = make('button', `pj-dep-node ${dep.satisfied ? 'is-done' : 'is-pending'}`);
        chip.type = 'button';
        chip.append(
          make('span', 'pj-dep-mark', dep.satisfied ? '✓' : '…'),
          make('span', '', dep.name),
          make('small', '', dep.satisfied ? t.depSatisfied : t.depPending),
        );
        if (dep.scope) chip.onclick = () => openTask?.(dep.project || project.name, dep.scope);
        else chip.disabled = true;
        upstream.append(chip);
      }
      const arrow = make('span', 'pj-flow-arrow', '→');
      const targetKey = effectiveBadgeKey(task);
      const target = make('button', `pj-dep-node pj-dep-target st-${targetKey}`);
      target.type = 'button';
      target.append(
        make('span', '', task.name),
        make('small', '', t.states[targetKey] ?? task.state),
      );
      target.onclick = () => openTask?.(project.name, task.scope);
      row.append(upstream, arrow, target);
      flow.append(row);
    }
    sec.append(flow);
    return sec;
  }

  function render(project, language = 'zh', readOnly = false) {
    lastArgs = { project, language, readOnly };
    const t = copy[language] ?? copy.zh;
    if (!project) {
      container.replaceChildren();
      return;
    }

    const activeTasks = project.tasks.filter(task => task.active);
    const historyTasks = project.tasks.filter(task => !task.active);
    const waitingCount = activeTasks.filter(task => task.waiting).length;

    const shell = make('div', 'pj-shell');
    const hero = make('section', 'lrn-card pj-hero');
    hero.append(make('p', 'pj-stats', t.stats(activeTasks.length, waitingCount, historyTasks.length)));
    if (readOnly) hero.append(make('p', 'lrn-feedback', t.readOnly));
    else if (feedback) {
      const msg = make('p', 'lrn-feedback', feedback);
      msg.dataset.tone = feedbackTone;
      hero.append(msg);
    }
    shell.append(hero);

    const depFlow = renderDependencyFlow(project, t);
    if (depFlow) shell.append(depFlow);

    // Active work orders
    const activeSec = make('section', 'lrn-section');
    activeSec.append(make('h3', 'lrn-section-title', `${t.activeTitle} (${activeTasks.length})`));
    if (!activeTasks.length) {
      activeSec.append(make('p', 'lrn-empty', t.noActive));
    } else {
      for (const task of activeTasks) {
        const card = make('article', 'lrn-card pj-task-card');
        const key = effectiveBadgeKey(task);
        const head = make('div', 'lrn-card-head');
        const left = make('div', 'pj-task-title');
        const dot = make('span', `nav-dot st-${key}`);
        const nameBtn = make('button', 'pj-task-link', task.name);
        nameBtn.type = 'button';
        nameBtn.onclick = () => openTask?.(project.name, task.scope);
        left.append(dot, nameBtn);

        const tags = make('div', 'lrn-tags');
        tags.append(make('span', `lrn-badge pj-state st-${key}`, t.states[key] ?? task.state));
        if (task.waiting_on?.length) {
          tags.append(make('span', 'lrn-badge lrn-badge-warn', t.waitingPrefix + task.waiting_on.join(', ')));
        }
        if (task.controller_engine) {
          tags.append(make('span', 'lrn-badge', task.controller_engine));
        }
        head.append(left, tags);
        card.append(head);

        if (task.dependencies?.length) {
          const depLine = make('div', 'pj-dep-inline');
          for (const dep of task.dependencies) {
            const pill = make('button', `pj-dep-pill ${dep.satisfied ? 'is-done' : 'is-pending'}`,
              `${dep.satisfied ? '✓ ' : '… '}${dep.name}`);
            pill.type = 'button';
            if (dep.scope) pill.onclick = () => openTask?.(dep.project || project.name, dep.scope);
            else pill.disabled = true;
            depLine.append(pill);
          }
          card.append(depLine);
        }

        const actions = make('div', 'lrn-card-actions');
        const openBtn = make('button', 'lrn-btn lrn-btn-primary', t.openTask);
        openBtn.type = 'button';
        openBtn.onclick = () => openTask?.(project.name, task.scope);
        actions.append(openBtn);

        if (!readOnly) {
          const sel = document.createElement('select');
          sel.className = 'pj-state-select';
          sel.disabled = busy;
          for (const st of ['active', 'review', 'blocked', 'done']) {
            sel.append(new Option(t.states[st], st, false, st === task.state));
          }
          sel.onchange = async () => {
            busy = true;
            try {
              await postTaskState({ scope: task.scope, state: sel.value });
              feedback = t.updatedOk;
              feedbackTone = 'ok';
              onUpdated?.();
            } catch (err) {
              feedback = err.message;
              feedbackTone = 'error';
            } finally {
              busy = false;
              if (lastArgs) render(lastArgs.project, lastArgs.language, lastArgs.readOnly);
            }
          };

          const depBtn = make('button', 'lrn-btn', t.editDeps);
          depBtn.type = 'button';
          depBtn.disabled = busy;
          depBtn.onclick = () => {
            editingScope = editingScope === task.scope ? null : task.scope;
            render(project, language, readOnly);
          };

          const closeBtn = make('button', 'lrn-btn', t.closeTask);
          closeBtn.type = 'button';
          closeBtn.disabled = busy;
          closeBtn.onclick = async () => {
            busy = true;
            try {
              await postTaskState({ scope: task.scope, state: 'done' });
              feedback = t.updatedOk;
              feedbackTone = 'ok';
              onUpdated?.();
            } catch (err) {
              feedback = err.message;
              feedbackTone = 'error';
            } finally {
              busy = false;
              if (lastArgs) render(lastArgs.project, lastArgs.language, lastArgs.readOnly);
            }
          };
          actions.append(sel, depBtn, closeBtn);
        }
        card.append(actions);

        if (editingScope === task.scope && !readOnly) {
          const form = make('div', 'pj-dep-editor');
          const input = make('input', 'lrn-text-input');
          input.type = 'text';
          input.placeholder = t.depsPlaceholder;
          input.value = (task.depends_on ?? []).join(', ');
          const saveBtn = make('button', 'lrn-btn lrn-btn-primary', t.saveDeps);
          saveBtn.type = 'button';
          saveBtn.onclick = async () => {
            busy = true;
            try {
              await postTaskState({ scope: task.scope, depends_on: input.value });
              editingScope = null;
              feedback = t.updatedOk;
              feedbackTone = 'ok';
              onUpdated?.();
            } catch (err) {
              feedback = err.message;
              feedbackTone = 'error';
            } finally {
              busy = false;
              if (lastArgs) render(lastArgs.project, lastArgs.language, lastArgs.readOnly);
            }
          };
          const cancelBtn = make('button', 'lrn-btn', t.cancel);
          cancelBtn.type = 'button';
          cancelBtn.onclick = () => { editingScope = null; render(project, language, readOnly); };
          form.append(input, saveBtn, cancelBtn);
          card.append(form);
        }

        activeSec.append(card);
      }
    }
    shell.append(activeSec);

    // History section (collapsed by default)
    const histDetails = make('details', 'lrn-runs pj-history');
    if (historyFilter) histDetails.open = true;
    histDetails.append(make('summary', 'lrn-section-title', t.historyTitle(historyTasks.length)));
    if (!historyTasks.length) {
      histDetails.append(make('p', 'lrn-empty', t.noHistory));
    } else {
      const search = make('input', 'lrn-text-input pj-hist-search');
      search.type = 'search';
      search.placeholder = t.searchPlaceholder;
      search.value = historyFilter;
      search.oninput = () => {
        historyFilter = search.value;
        render(project, language, readOnly);
      };
      const q = historyFilter.trim().toLowerCase();
      const filtered = q ? historyTasks.filter(item => item.name.toLowerCase().includes(q)) : historyTasks;
      const list = make('div', 'pj-hist-list');
      for (const task of filtered) {
        const row = make('div', 'pj-hist-row');
        const link = make('button', 'pj-hist-link', task.name);
        link.type = 'button';
        link.onclick = () => openTask?.(project.name, task.scope);
        const right = make('div', 'pj-hist-actions');
        right.append(make('span', 'lrn-badge', t.states[task.state] ?? task.state));
        if (!readOnly) {
          const btn = make('button', 'lrn-btn', t.reactivate);
          btn.type = 'button';
          btn.disabled = busy;
          btn.onclick = async () => {
            busy = true;
            try {
              await postTaskState({ scope: task.scope, state: 'active' });
              feedback = t.updatedOk;
              feedbackTone = 'ok';
              onUpdated?.();
            } catch (err) {
              feedback = err.message;
              feedbackTone = 'error';
            } finally {
              busy = false;
              if (lastArgs) render(lastArgs.project, lastArgs.language, lastArgs.readOnly);
            }
          };
          right.append(btn);
        }
        row.append(link, right);
        list.append(row);
      }
      histDetails.append(search, list);
    }
    shell.append(histDetails);

    container.replaceChildren(shell);
  }

  return { render };
}
