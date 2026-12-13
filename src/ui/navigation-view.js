const make = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className:cls, textContent:text });
const link = (text, click) => Object.assign(make('button','sw-evidence',text), { type:'button', onclick:click });

const reasons = {
  pointer_conflict:['版本记录冲突','Version records disagree'],
  snapshot_changed:['归档内容已变','Archived content changed'],
  source_changed:['送审原件已变','Submitted original changed'],
  review_invalid:['验收记录待复核','Review needs checking'],
  unverifiable:['无法核对当版','Version could not be verified'],
  scan_limit:['有原文超出扫描范围','Part of the original was not scanned'],
  excerpt_limit:['摘录有省略','Excerpts are incomplete'],
  unconfirmed_address:['只找到点名，派单待核','Addressed note found, assignment unconfirmed'],
  invalid_record:['记录不完整','Incomplete record'],
  ambiguous_order:['记录先后待核','Order of events unclear'],
};
const phases = {
  waiting:['等待条件','Waiting'], blocked:['遇阻','Blocked'], handoff:['交班备注','Handoff note'],
  recovered:['已恢复','Resumed'], working:['进行中','Working'], review:['待验收','Awaiting review'],
  done:['已完成','Done'],
};

const verdicts = {
  open:['待主控核实','Awaiting controller review'],
  adopted:['已采纳 · 未复验','Adopted · awaiting recheck'],
  deferred:['暂缓处理','Deferred'],
  dismissed:['未采纳','Dismissed'],
  resolved:['已复验通过','Retest passed'],
};

export function appendNavigation(goal, item, { t, fold, source, preview }) {
  const { current, statement, pending, criteria, checkpoint, gaps, feedback } = item.snapshot;
  function field(parent, name, value, tone = '') {
    const row = make('div','sw-fact'+(tone ? ' sw-'+tone : ''));
    const body = make('div','sw-fact-body');
    if (value) body.append(make('span','',value));
    row.append(make('strong','',name),body);
    parent.append(row);
    return body;
  }
  const reason = key => t(...(reasons[key] ?? ['需核对原件','Check original']));
  const phase = key => t(...(phases[key] ?? ['待核','Unconfirmed']));
  const note = e => link(e.text+(e.partial ? '…' : ''),()=>source(e));
  const currentTitle = t('正式交付','Current delivery');
  if (current.status === 'current') {
    const body = field(goal,currentTitle);
    const mark = make('small','sw-version',current.version.slice(0,10));
    mark.title = current.version;
    body.append(mark);
    for (const file of current.files) {
      const control = file.previewable
        ? link(file.source,()=>preview(item.scope,current.version,file))
        : make('span','',file.source+t(' · 无文本预览',' · No text preview'));
      control.title = 'SHA-256 '+file.sha256;
      body.append(control);
    }
  } else if (current.status === 'needs_review') {
    field(goal,currentTitle,t('待复验','Recheck required')+' · '+reason(current.reason),'alert');
  } else field(goal,currentTitle,t('尚未登记正式版本','No version registered'));

  const reviewing = statement?.state === 'review' && !statement.stale;
  const reviewFiles = reviewing ? statement.evidence.filter(e=>e.sha256) : [];
  if (reviewFiles.length) {
    const body=field(goal,t('复验材料','Review materials'),t('仅供核对，未据此定稿','For inspection only · no approval granted'));
    const seen=new Set();
    for (const e of reviewFiles) {
      if (seen.has(e.source)) continue;
      seen.add(e.source);
      body.append(link(e.source,()=>preview(item.scope,'source',e)));
    }
  }

  if (criteria) field(goal,t('验收变更','Acceptance change')).append(note(criteria));
  const held = ['waiting','blocked'].includes(checkpoint?.phase);
  if (checkpoint) field(goal,phase(checkpoint.phase),null,held ? 'alert' : '').append(note(checkpoint));
  if (statement) {
    const title = t('主控判断','Controller assessment')+' · '+phase(statement.state);
    const plan = fold(statement.stale ? 'prior-statement' : 'statement','sw-reference sw-statement',!statement.stale);
    plan.append(make('summary','sw-summary',statement.stale
      ? t('依据有变，重核后再继续','Evidence changed, recheck before continuing')+' · '+t('旧判断','Last assessment') : title));
    if (statement.goal) field(plan,t('目标','Goal'),statement.goal);
    if (statement.acceptance) field(plan,t('验收依据','Acceptance criteria'),statement.acceptance);
    if (statement.task_notes_only) field(plan,t('依据范围','Coverage'),
      t('只引用了工单记录，无法据此发现未引用的交付物被替换。','Only task notes cited. A change to an uncited output can go undetected.'),'alert');
    if (statement.remaining) field(plan,t('待解事项','Remaining'),statement.remaining);
    if (statement.next_action) field(plan,statement.stale ? t('原计划','Prior plan') : t('下一步','Next action'),statement.next_action);
    const remainingEvidence = statement.evidence.filter(e=>!reviewFiles.includes(e));
    if (remainingEvidence.length) {
      const body = field(plan,t('依据','Evidence'));
      for (const e of remainingEvidence) body.append(link(e.source,()=>e.sha256 ? preview(item.scope,'source',e) : source(e)));
    }
    if (statement.stale) plan.className += ' sw-stale';
    goal.append(plan);
  } else if (!held) field(goal,t('验收与待解','Criteria and gaps'),t('主控尚未登记，请核对任务书。','No assessment recorded. Check the task brief.'));

  const exp=item.snapshot.experiments;
  if(exp) {
    const parts=[
      [exp.retests,'待复测','retest'],[exp.stale,'证据变动','evidence changed'],
      [exp.dependencies,'依据失效','dependency changed'],[exp.pending_reviews,'待复核','review'],
      [exp.pending_results,'待结果','pending'],[exp.withdrawn,'已撤回','withdrawn'],
    ].filter(([n])=>n).map(([n,cn,en])=>n+' '+t(cn,en));
    field(goal,t('试验交接','Experiments'),parts.join(' · ')||t('暂无待办','No open items'),exp.open?'alert':'');
  }
  if (feedback !== undefined) {
    const { total, open, stale, items = [] } = feedback ?? {};
    const count = total ? t('待处理 '+open+' 条 · 共 '+total+' 条',open+' open · '+total+' total')
      + (stale ? t(' · 其中 '+stale+' 条需重核',' · '+stale+' to recheck') : '') : t('尚无记录','None recorded');
    const body = field(goal,t('试用反馈','Trial feedback'),count,open ? 'alert' : '');
    if (total) body.append(make('small','',t('反馈不改变授权或交付验收状态。','Feedback does not grant access or approve a delivery.')));
    for (const [index,entry] of items.entries()) {
      const verdict = t(...(Object.hasOwn(verdicts,entry.verdict) ? verdicts[entry.verdict] : verdicts.open));
      const status = entry.stale ? t('依据已变 · 需重核','Evidence changed · recheck')
        : entry.revisit_due ? t('重看条件已满足','Ready to revisit') : entry.verdict === 'resolved' ? t('主控记录 · 已复验通过','Controller reports retest passed') : verdict;
      const row = fold('feedback-'+(entry.id ?? index),'sw-more sw-feedback',false);
      const head = make('summary','sw-summary');
      head.append(make('span','sw-note-label',status),make('span','sw-note-copy',entry.observation));
      row.append(head);
      field(row,t('试用意见','Observation'),entry.observation);
      field(row,entry.stale ? t('主控原判','Prior verdict') : t('主控判定','Controller verdict'),
        verdict+(entry.reason ? ' · '+entry.reason : ''));
      body.append(row);
    }
  }
  if (pending.length) {
    const body = field(goal,t('原单未勾选','Unchecked on plan'));
    if (reviewing) body.append(make('small','',t('已有待验材料，请对照原件核实完成情况。','Review evidence is available. Check the originals before inferring completion.')));
    body.append(note(pending[0]));
    if (pending.length > 1) {
      const rest = fold('pending','sw-more',false);
      rest.append(make('summary','sw-summary',t('其余 ','More · ')+(pending.length-1)),...pending.slice(1).map(note));
      body.append(rest);
    }
  }
  if (gaps.length) {
    const body = field(goal,t('记录缺口','Record gaps'),null,'alert');
    for (const gap of gaps) body.append(gap.source ? link(reason(gap.reason)+' · '+gap.source,()=>source(gap))
      : make('span','',reason(gap.reason)));
  }
}

const roleNames = {
  executor:['执行','Executor'], verifier:['核验','Verifier'], research:['研究','Research'],
};
const roleOrigins = {
  explicit:['明确指定','Explicit assignment'], route:['路由配置','Route setting'],
  resume:['接续工位','Resumed worker'], seat:['沿用本单岗位','Prior seat'],
  standard:['按岗位名匹配','Seat name'], default:['默认执行','Default role'],
};

export function inputHistory(item, { t, fold }) {
  const inputs = item.snapshot?.worker_inputs;
  if (!inputs?.length) return null;
  const history = fold('inputs','sw-box sw-inputs',false);
  history.append(make('summary','sw-summary',t('工位派单记录','Worker assignments')+' · '+inputs.length),
    make('p','sw-empty',t('组装、送入工位和按需展开都有各自的记录。是否实际采用，请核对过程和成品。',
      'Assembly, delivery and opening a reference are separate events. Check the work log and result for evidence of use.')));
  const date = iso => new Date(iso).toLocaleString(undefined, { hour12:false });
  for (const run of inputs) {
    const row = fold('input-'+run.worker_id,'sw-input',false);
    const heading = make('summary','sw-summary');
    const role = roleNames[run.role];
    heading.append(make('strong','',(run.name || run.worker_id)+(role ? ' · '+t(...role) : '')),
      make('small','',run.assembled_at ? date(run.assembled_at) : t('无组装记录','Assembly unknown')));
    row.append(heading);
    if (run.assembled_at) {
      const sent = run.input_sent_at ? t('已送入工位','Input sent')+' '+date(run.input_sent_at) : t('送入工位未确认','Input delivery unconfirmed');
      row.append(make('p','',t(...(roleOrigins[run.role_source] ?? ['角色来源未知','Role source unknown']))+' · '+sent));
      for (const skill of run.skills) {
        const tier = { builtin:t('内置','Built-in'), project:t('项目','Project'), external:t('外部','External') }[skill.tier];
        const mode = skill.mode === 'available' ? t('可查询','Discoverable') : skill.mode === 'catalog' ? t('仅目录','Catalog only')
          : t('已组装 ','Assembled ')+skill.included_bytes+' B'+(skill.truncated ? t(' · 有截断',' · Truncated') : '');
        const title = [tier,skill.label,mode].filter(Boolean).join(' · ');
        const record = make('div','sw-input-detail',title);
        if (skill.sha256) record.title = 'SHA-256 '+skill.sha256;
        const reads = run.reads.filter(r=>r.skill_id===skill.id);
        if (!reads.length) record.append(make('small','',t('无展开记录','No on-demand opens recorded')));
        for (const read of reads) {
          const text = (read.reference_id ? t('展开参考资料','Reference opened') : t('展开技能正文','Skill opened'))+' · '+date(read.read_at);
          const event = make('small','',text);
          event.title = 'SHA-256 '+read.sha256;
          record.append(event);
        }
        row.append(record);
      }
    }
    const lessons = run.lessons;
    row.append(make('p','',!lessons ? t('经验选入情况未知','Lesson selection unknown')
      : t('组装的经验','Lessons included')+' · '+lessons.length));
    for (const lesson of lessons ?? []) {
      const detail = make('div','sw-input-detail','#'+lesson.id+' · '+(lesson.title || t('当版标题未核实','Version title unavailable')));
      detail.append(make('small','',lesson.updated_at));
      row.append(detail);
    }
    history.append(row);
  }
  return history;
}
