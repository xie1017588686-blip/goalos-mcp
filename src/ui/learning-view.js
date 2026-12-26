const make = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

const copy = {
  zh: {
    recorded: n => `记录 ${n} 次`,
    title: '经验与自动学习',
    running: '后台学习运行中',
    idle: '学习空闲',
    pendingTag: n => `待确认 ${n} 条`,
    autoLearn: '自动闭环学习',
    autoLearnHint: '验收完成、交班或聊天纠偏时后台异步复盘',
    idleObserver: '后台空闲增量扫盘',
    idleObserverHint: m => `无活跃工位且停手 ${m} 分钟后，自动扫描本地过程与文件增量`,
    engineLabel: '学习引擎',
    engineAuto: '自动复用可用引擎 (auto)',
    runNow: '立即复盘一轮',
    runningNow: '正在启动…',
    readOnlyNote: '当前为只读看板，配置与审核操作已锁定。',
    configPath: '配置文件',
    pendingTitle: '待确认经验草案',
    pendingSub: '后台学习产出的草案不会擅自生效；可在主控聊天中确认，也可在此直接拍板与选范围。',
    noPending: '当前没有待确认的经验草案。',
    libraryTitle: '经验库',
    runsTitle: '最近学习运行记录',
    noRuns: '尚无后台学习运行记录。',
    noItems: '当前筛选下暂无经验记录。',
    noEvidence: '本单未核实该原件',
    approve: '确认生效',
    reject: '作废',
    restore: '恢复生效',
    deprecate: '停用',
    scopeLabel: '生效范围',
    scopes: { task: '本任务', project: '本项目', common: '通用' },
    roles: { controller: '主控', executor: '执行', verifier: '核验', research: '研究', all: '全角色' },
    triggers: {
      acceptance: '主控验收',
      chat_correction: '聊天纠偏',
      mid_task_pitfall: '中途踩坑',
      park: '交班收口',
      idle_observer: '空闲扫盘',
      ui_manual: '手动复盘',
      cli_manual: 'CLI 复盘',
      manual: '手动触发',
    },
    statuses: { running: '运行中', done: '产出草案', no_new_lesson: '无新教训', failed: '失败' },
    filters: {
      relevant: '本任务相关',
      verified: '全部已生效',
      common: '通用',
      project: '本项目',
      task: '本任务',
      unverified: '待复验',
      deprecated: '已停用',
    },
    fields: {
      rationale: '作用',
      when: '触发时机',
      bad: '避免做法',
      good: '推荐做法',
      check: '自检方式',
      limit: '适用边界',
      evidence: '原件证据',
    },
    savedConfig: '配置已写入 config.json 并生效。',
    startedRun: '已启动后台只读复盘，跑完后会自动回传主控并刷新页面。',
    skippedRun: r => `本轮跳过：${r}`,
    initTitle: '尚未初始化 GoalOS 工作区',
    initDesc: '你可以选择按默认规范新建工作区，或绑定已有文件夹写入 JSON 配置。确认前不会自动改动磁盘。',
    initPathLabel: '工作区根目录',
    initScaffold: '按默认规范初始化',
    initBind: '仅绑定已有目录',
    initDone: '工作区已初始化，正在刷新…',
  },
  en: {
    recorded: n => `Recorded ${n} times`,
    title: 'Learnings & Auto-Learning',
    running: 'Learning running',
    idle: 'Idle',
    pendingTag: n => `${n} pending review`,
    autoLearn: 'Auto closed-loop learning',
    autoLearnHint: 'Runs asynchronously on acceptance, park, or chat correction trigger',
    idleObserver: 'Background idle delta scan',
    idleObserverHint: m => `Scan local process/file deltas automatically after ${m} min idle with no active workers`,
    engineLabel: 'Engine',
    engineAuto: 'Auto-select available engine (auto)',
    runNow: 'Review this round',
    runningNow: 'Starting…',
    readOnlyNote: 'Read-only mode: toggles and review actions are disabled.',
    configPath: 'Config file',
    pendingTitle: 'Pending Review Candidates',
    pendingSub: 'Candidates never activate silently. Confirm them in controller chat or right here with a final scope.',
    noPending: 'No pending learning candidates.',
    libraryTitle: 'Lessons Library',
    runsTitle: 'Recent Learning Runs',
    noRuns: 'No learning runs recorded yet.',
    noItems: 'No lessons match this filter.',
    noEvidence: 'No verified source in this task',
    approve: 'Approve',
    reject: 'Reject',
    restore: 'Restore',
    deprecate: 'Deprecate',
    scopeLabel: 'Scope',
    scopes: { task: 'This task', project: 'Project', common: 'Common' },
    roles: { controller: 'Controller', executor: 'Executor', verifier: 'Verifier', research: 'Research', all: 'All roles' },
    triggers: {
      acceptance: 'Acceptance',
      chat_correction: 'Chat correction',
      mid_task_pitfall: 'Mid-task pitfall',
      park: 'Handoff park',
      idle_observer: 'Idle scan',
      ui_manual: 'Manual run',
      cli_manual: 'CLI run',
      manual: 'Manual',
    },
    statuses: { running: 'Running', done: 'Candidates ready', no_new_lesson: 'No new lesson', failed: 'Failed' },
    filters: {
      relevant: 'Relevant',
      verified: 'All verified',
      common: 'Common',
      project: 'Project',
      task: 'This task',
      unverified: 'Unverified',
      deprecated: 'Deprecated',
    },
    fields: {
      rationale: 'Purpose',
      when: 'When',
      bad: 'Avoid',
      good: 'Do instead',
      check: 'Verify by',
      limit: 'Boundary',
      evidence: 'Evidence',
    },
    savedConfig: 'Saved to config.json.',
    startedRun: 'Background read-only review started. Results will notify the controller and refresh here.',
    skippedRun: r => `Skipped: ${r}`,
    initTitle: 'GoalOS Workspace Not Initialized',
    initDesc: 'Choose default workspace scaffolding or bind an existing folder into config.json.',
    initPathLabel: 'Workspace root',
    initScaffold: 'Initialize default workspace',
    initBind: 'Bind existing folder',
    initDone: 'Workspace initialized. Refreshing…',
  },
};

function tokenHeader() {
  return document.querySelector('meta[name="goalos-token"]')?.content ?? '';
}

async function postApi(route, payload) {
  const res = await fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goalos-token': tokenHeader() },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function filteredLessons(data, filter) {
  const verified = data.verified ?? [];
  switch (filter) {
    case 'relevant': return verified.filter(i => i.relevant_to_scope);
    case 'verified': return verified;
    case 'common': return verified.filter(i => i.scope_level === 'common');
    case 'project': return verified.filter(i => i.scope_level === 'project' && i.project === data.target_project);
    case 'task': return verified.filter(i => i.scope_level === 'task' && i.project === data.target_project && i.task_scope === data.scope);
    case 'unverified': return data.unverified ?? [];
    case 'deprecated': return data.deprecated ?? [];
    default: return [];
  }
}

export function learningView(container, { openDocument, onWorkspaceInitialized } = {}) {
  let data = null;
  let currentScope = null;
  let currentItem = null;
  let language = 'zh';
  let filter = 'relevant', offset = 0;
  let feedback = '';
  let feedbackTone = 'info';
  let busy = false;
  let fetchSeq = 0;

  function setFeedback(text, tone = 'info') {
    feedback = text;
    feedbackTone = tone;
    draw();
  }

  async function refresh(scope, item, lang) {
    if (scope !== undefined && currentScope !== scope) { currentScope = scope; offset = 0; }
    if (item !== undefined) currentItem = item;
    if (lang) language = lang;
    const seq = ++fetchSeq;
    if (data && data.scope !== currentScope) {
      data = null;
      container.replaceChildren();
    }
    const q = new URLSearchParams({filter,offset:String(offset)});
    if (currentScope) q.set('scope', currentScope);
    try {
      const res = await fetch('/api/learning/overview?' + q);
      if (!res.ok) return;
      const next = await res.json();
      if (seq !== fetchSeq) return;
      data = next; offset = next.page?.offset ?? 0;
      draw();
    } catch { /* ignore transient network error */ }
  }

  function renderEvidence(file, t) {
    const row = make('div', 'lrn-field');
    row.append(make('dt', '', t.fields.evidence));
    const dd = make('dd');
    const scope = data.scope;
    const canOpen = () => file && scope && currentItem?.scope === scope && currentScope === scope
      && Object.hasOwn(currentItem.files ?? {}, file);
    if (canOpen() && openDocument) {
      const link = make('button', 'action-link', file);
      link.type = 'button';
      link.onclick = () => { if (canOpen()) openDocument(file); };
      dd.append(link);
    } else {
      dd.textContent = t.noEvidence;
    }
    row.append(dd);
    return row;
  }

  function renderFields(item, t, includeRationale = false) {
    const dl = make('dl', 'lrn-fields');
    const rows = [
      ...(includeRationale && item.rationale ? [[t.fields.rationale, item.rationale]] : []),
      [t.fields.when, item.when_it_happens],
      [t.fields.bad, item.bad_example],
      [t.fields.good, item.good_example],
      [t.fields.check, item.check_how],
      [t.fields.limit, item.scope_limit],
    ];
    for (const [label, value] of rows) {
      const wrap = make('div', 'lrn-field');
      wrap.append(make('dt', '', label), make('dd', '', value));
      dl.append(wrap);
    }
    dl.append(renderEvidence(item.evidence_file, t));
    return dl;
  }

  function renderOnboarding(t) {
    const box = make('section', 'lrn-card lrn-onboarding');
    box.append(make('h3', 'lrn-section-title', t.initTitle), make('p', 'lrn-muted', t.initDesc));
    const form = make('div', 'lrn-init-form');
    const label = make('label', 'lrn-input-label', t.initPathLabel);
    const input = make('input', 'lrn-text-input');
    input.type = 'text';
    input.value = data.workspace_root || '';
    input.disabled = data.read_only || busy;
    label.append(input);
    const actions = make('div', 'lrn-actions');
    const runInit = async mode => {
      busy = true;
      draw();
      try {
        await postApi('/api/workspace/init', { mode, workspace_root: input.value.trim(), lang: language });
        setFeedback(t.initDone, 'ok');
        onWorkspaceInitialized?.();
      } catch (err) {
        setFeedback(err.message, 'error');
      } finally {
        busy = false;
        await refresh();
      }
    };
    const btnScaffold = make('button', 'lrn-btn lrn-btn-primary', t.initScaffold);
    btnScaffold.type = 'button';
    btnScaffold.disabled = data.read_only || busy;
    btnScaffold.onclick = () => runInit('scaffold');
    const btnBind = make('button', 'lrn-btn', t.initBind);
    btnBind.type = 'button';
    btnBind.disabled = data.read_only || busy;
    btnBind.onclick = () => runInit('bind');
    actions.append(btnScaffold, btnBind);
    form.append(label, actions);
    box.append(form);
    return box;
  }

  function renderControls(t) {
    const bar = make('section', 'lrn-card lrn-controls');
    const head = make('div', 'lrn-controls-head');
    const left = make('div', 'lrn-status-wrap');
    const dot = make('span', 'lrn-dot');
    let statusText = t.idle;
    if (data.status?.running) {
      dot.dataset.state = 'running';
      const src = t.triggers[data.status.active_run?.trigger_source] ?? data.status.active_run?.trigger_source ?? '';
      statusText = src ? `${t.running} · ${src}` : t.running;
    } else if (data.pending?.length) {
      dot.dataset.state = 'pending';
      statusText = t.pendingTag(data.pending.length);
    } else {
      dot.dataset.state = 'idle';
    }
    left.append(dot, make('strong', '', statusText));
    if (data.status?.latest_run?.summary && !data.status?.running) {
      left.append(make('span', 'lrn-muted lrn-summary-inline', data.status.latest_run.summary));
    }

    const runBtn = make('button', 'lrn-btn lrn-btn-primary', busy ? t.runningNow : t.runNow);
    runBtn.type = 'button';
    runBtn.disabled = data.read_only || busy || !currentScope;
    runBtn.onclick = async () => {
      if (!currentScope) return;
      busy = true;
      draw();
      try {
        const res = await postApi('/api/learning/trigger', { scope: currentScope, force: true });
        if (res.status === 'started' || res.status === 'queued') {
          setFeedback(t.startedRun, 'ok');
        } else {
          setFeedback(t.skippedRun(res.reason || res.status), 'info');
        }
      } catch (err) {
        setFeedback(err.message, 'error');
      } finally {
        busy = false;
        await refresh();
      }
    };
    head.append(left, runBtn);
    bar.append(head);

    const toggles = make('div', 'lrn-toggles');

    const mkToggle = ({ checked, title, hint, onChange }) => {
      const label = make('label', 'lrn-toggle');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(checked);
      input.disabled = data.read_only || busy;
      input.onchange = () => onChange(input.checked);
      const track = make('span', 'lrn-switch');
      const textWrap = make('span', 'lrn-toggle-copy');
      textWrap.append(make('b', '', title), make('small', '', hint));
      label.append(input, track, textWrap);
      return label;
    };

    const updateConfig = async patch => {
      busy = true;
      draw();
      try {
        const res = await postApi('/api/learning/config', patch);
        data.auto_learn = res.auto_learn;
        setFeedback(t.savedConfig, 'ok');
      } catch (err) {
        setFeedback(err.message, 'error');
      } finally {
        busy = false;
        await refresh();
      }
    };

    toggles.append(
      mkToggle({
        checked: data.auto_learn?.enabled !== false,
        title: t.autoLearn,
        hint: t.autoLearnHint,
        onChange: enabled => updateConfig({ enabled }),
      }),
      mkToggle({
        checked: data.auto_learn?.idleObserver === true,
        title: t.idleObserver,
        hint: t.idleObserverHint(data.auto_learn?.idleMinutes ?? 10),
        onChange: idleObserver => updateConfig({ idleObserver }),
      }),
    );

    const metaRow = make('div', 'lrn-meta-row');
    const engineWrap = make('label', 'lrn-inline-select');
    engineWrap.append(make('span', '', t.engineLabel));
    const sel = document.createElement('select');
    sel.disabled = data.read_only || busy;
    sel.append(new Option(t.engineAuto, 'auto', false, data.auto_learn?.engine === 'auto'));
    for (const eng of data.engines ?? []) {
      sel.append(new Option(eng, eng, false, data.auto_learn?.engine === eng));
    }
    sel.onchange = () => updateConfig({ engine: sel.value });
    engineWrap.append(sel);
    metaRow.append(engineWrap, make('span', 'lrn-config-path', `${t.configPath}: ${data.config_path || ''}`));
    bar.append(toggles, metaRow);

    if (data.read_only) {
      bar.append(make('p', 'lrn-feedback', t.readOnlyNote));
    } else if (feedback) {
      const msg = make('p', 'lrn-feedback', feedback);
      msg.dataset.tone = feedbackTone;
      bar.append(msg);
    }
    return bar;
  }

  function renderPending(t) {
    const sec = make('section', 'lrn-section');
    const header = make('div', 'lrn-section-head');
    header.append(
      make('h3', 'lrn-section-title', `${t.pendingTitle} (${data.pending?.length ?? 0})`),
      make('small', 'lrn-muted', t.pendingSub),
    );
    sec.append(header);

    if (!data.pending?.length) {
      sec.append(make('p', 'lrn-empty', t.noPending));
      return sec;
    }

    for (const cand of data.pending) {
      const card = make('article', 'lrn-card lrn-pending-card');
      const top = make('div', 'lrn-card-head');
      const titleBox = make('div', 'lrn-card-title');
      titleBox.append(make('strong', '', cand.pattern));
      const tags = make('div', 'lrn-tags');
      tags.append(
        make('span', 'lrn-badge lrn-badge-warn', `${t.scopeLabel}: ${t.scopes[cand.suggested_scope] ?? cand.suggested_scope}`),
        make('span', 'lrn-badge', t.roles[cand.role] ?? cand.role),
      );
      if (cand.project_name || cand.task_name) {
        tags.append(make('span', 'lrn-badge', [cand.project_name, cand.task_name].filter(Boolean).join(' / ')));
      }
      top.append(titleBox, tags);
      card.append(top, renderFields(cand, t, true));

      const footer = make('div', 'lrn-card-actions');
      const scopePick = make('label', 'lrn-inline-select');
      scopePick.append(make('span', '', t.scopeLabel));
      const scopeSelect = document.createElement('select');
      scopeSelect.disabled = data.read_only || busy;
      for (const lvl of ['task', 'project', 'common']) {
        scopeSelect.append(new Option(t.scopes[lvl], lvl, false, lvl === cand.suggested_scope));
      }
      scopePick.append(scopeSelect);

      const approveBtn = make('button', 'lrn-btn lrn-btn-primary', t.approve);
      approveBtn.type = 'button';
      approveBtn.disabled = data.read_only || busy;
      approveBtn.onclick = async () => {
        busy = true;
        draw();
        try {
          const approval = await postApi('/api/learning/review', {
            candidate_id: cand.candidate_id,
            action: 'approve',
            target_scope: scopeSelect.value,
          });
          if(approval.recorded?.snapshot_warning) snapshotWarning();
          else setFeedback(`${t.approve} · ${cand.pattern}`, 'ok');
        } catch (err) {
          setFeedback(err.message, 'error');
        } finally {
          busy = false;
          await refresh();
        }
      };

      const rejectBtn = make('button', 'lrn-btn lrn-btn-danger', t.reject);
      rejectBtn.type = 'button';
      rejectBtn.disabled = data.read_only || busy;
      rejectBtn.onclick = async () => {
        busy = true;
        draw();
        try {
          await postApi('/api/learning/review', { candidate_id: cand.candidate_id, action: 'reject' });
          setFeedback(`${t.reject}: ${cand.pattern}`, 'info');
        } catch (err) {
          setFeedback(err.message, 'error');
        } finally {
          busy = false;
          await refresh();
        }
      };

      footer.append(scopePick, approveBtn, rejectBtn);
      card.append(footer);
      sec.append(card);
    }
    return sec;
  }

  function snapshotWarning() {
    setFeedback(language==='en' ? 'Saved in the database. Retry only the JSON export with learning_snapshot.'
      : '数据库已保存。JSON 快照未写入，只需用 learning_snapshot 重试导出。', 'error');
  }

  function renderLibrary(t) {
    const sec = make('section', 'lrn-section');
    const head = make('div', 'lrn-section-head');
    const list = filteredLessons(data, filter);
    head.append(make('h3', 'lrn-section-title', `${t.libraryTitle} (${data.page?.total ?? list.length})`));
    const pills = make('div', 'lrn-pills');
    for (const key of ['relevant', 'verified', 'common', 'project', 'task', 'unverified', 'deprecated']) {
      const btn = make('button', 'lrn-pill', t.filters[key]);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(filter === key));
      btn.onclick = () => { filter = key; offset = 0; refresh(); };
      pills.append(btn);
    }
    if (data.page?.total > 120) {
      const button = (label, start) => {
        const btn=make('button','lrn-pill',label);
        btn.type='button';
        btn.disabled=start==null || start<0;
        btn.onclick=()=>{offset=start;refresh();};
        pills.append(btn);
      };
      button(language==='en'?'Previous':'上一页',offset-120);
      button(language==='en'?'Next':'下一页',data.page.next_offset);
    }
    head.append(pills);
    sec.append(head);

    if (!list.length) {
      sec.append(make('p', 'lrn-empty', t.noItems));
      return sec;
    }

    for (const item of list) {
      const card = make('article', 'lrn-card');
      const top = make('div', 'lrn-card-head');
      const titleBox = make('div', 'lrn-card-title');
      titleBox.append(make('strong', '', item.pattern));
      const tags = make('div', 'lrn-tags');
      tags.append(
        make('span', 'lrn-badge lrn-badge-scope', t.scopes[item.scope_level] ?? item.scope_level),
        make('span', 'lrn-badge', item.project_label || item.project),
        make('span', 'lrn-badge', t.roles[item.role] ?? item.role),
        make('span', 'lrn-badge', t.recorded(item.hit_count)),
      );
      if(item.needs_recheck) tags.append(make('span','lrn-badge',language==='en'?'Source needs rechecking':'依据待复核'));
      top.append(titleBox, tags);
      card.append(top, renderFields(item, t, false));

      if (!data.read_only && item.id) {
        const footer = make('div', 'lrn-card-actions');
        const mutateEntry = async patch => {
          busy = true;
          draw();
          try {
            const saved=await postApi('/api/learning/entry', { id: item.id, scope: currentScope, ...patch });
            if(saved.item?.snapshot_warnings?.length) snapshotWarning();
            else setFeedback(t.savedConfig, 'ok');
          } catch (err) {
            setFeedback(err.message, 'error');
          } finally {
            busy = false;
            await refresh();
          }
        };
        if (!item.needs_recheck && item.verified_status !== 'verified') {
          const btn = make('button', 'lrn-btn lrn-btn-primary', item.verified_status === 'deprecated' ? t.restore : t.approve);
          btn.type = 'button';
          btn.disabled = busy;
          btn.onclick = () => mutateEntry({ verified_status: 'verified' });
          footer.append(btn);
        }
        if (item.verified_status !== 'deprecated') {
          const btn = make('button', 'lrn-btn', t.deprecate);
          btn.type = 'button';
          btn.disabled = busy;
          btn.onclick = () => mutateEntry({ verified_status: 'deprecated' });
          footer.append(btn);
        }
        footer.append(make('small', 'lrn-time', fmtTime(item.updated_at)));
        card.append(footer);
      }
      sec.append(card);
    }
    return sec;
  }

  function renderRuns(t) {
    const details = make('details', 'lrn-runs');
    const summary = make('summary', 'lrn-section-title', `${t.runsTitle} (${data.runs?.length ?? 0})`);
    details.append(summary);
    if (!data.runs?.length) {
      details.append(make('p', 'lrn-empty', t.noRuns));
      return details;
    }
    const list = make('div', 'lrn-runs-list');
    for (const run of data.runs) {
      const row = make('div', 'lrn-run-row');
      const meta = make('div', 'lrn-tags');
      meta.append(
        make('span', `lrn-badge lrn-run-${run.status}`, t.statuses[run.status] ?? run.status),
        make('span', 'lrn-badge', t.triggers[run.trigger_source] ?? run.trigger_source),
        make('span', 'lrn-badge', run.project_label || run.project),
      );
      if (run.engine) meta.append(make('span', 'lrn-badge', run.engine));
      const desc = make('div', 'lrn-run-desc', run.error_message || run.summary || '-');
      const time = make('small', 'lrn-time', fmtTime(run.finished_at || run.started_at));
      row.append(meta, desc, time);
      list.append(row);
    }
    details.append(list);
    return details;
  }

  function draw() {
    if (!data) return;
    const t = copy[language] ?? copy.zh;
    const wrap = make('div', 'lrn-shell');
    if (data.needs_init) wrap.append(renderOnboarding(t));
    wrap.append(renderControls(t), renderPending(t), renderLibrary(t), renderRuns(t));
    container.replaceChildren(wrap);
  }

  return {
    refresh,
    setContext(scope, item, lang) {
      currentScope = scope;
      currentItem = item;
      if (lang) language = lang;
    },
  };
}
