const node = (tag, text) => Object.assign(document.createElement(tag), {textContent:text ?? ''});
const date = value => new Date(value).toLocaleString();
const zhLabels = {
  compute:'计算环境', engine:'引擎', seat:'岗位', search:'搜索', production:'制作', knowledge:'知识', business:'业务',
  'Role catalog · query':'按岗位查询技能目录', 'Local Markdown · find':'在本地 Markdown 原件中检索', 'Worker engine':'工位执行引擎',
  'GoalOS MCP host only':'仅指运行 GoalOS MCP 的环境',
  task:'本任务', project:'项目共享', runtime:'当前环境', builtin:'内置', skill:'技能', configured:'已配置', route:'岗位路由',
  worked:'成功', partial:'部分可用', failed:'失败', controller:'主控', research:'研究', executor:'执行', verifier:'审核',
};

export function resourceView(root) {
  let key, request;
  function show(scope, language) {
    const next = JSON.stringify([scope,language]);
    if (key === next) return;
    key = next;
    request?.abort();
    root.replaceChildren();
    if (!scope) return;
    request = new AbortController();
    const { signal } = request;
    const zh = language === 'zh';
    const label = value => zh && Object.hasOwn(zhLabels,value) ? zhLabels[value] : value;
    const title = node('h2',zh ? '已知资源' : 'Known resources');
    const form = node('form');
    const search = node('input');
    search.type = 'search';
    search.maxLength = 200;
    search.placeholder = zh ? '搜索名称、用途或分类' : 'Search name, operation or category';
    search.setAttribute('aria-label',search.placeholder);
    const submit = node('button', zh ? '查询' : 'Search');
    const refresh = node('button', zh ? '刷新' : 'Refresh');
    refresh.type = 'button';
    form.append(search,submit,refresh);
    const hint = node('p',zh ? '只列出已知资源。使用记录来自本任务的报告，权限和费用需单独核实。'
      : 'This list is open-ended. Reports are task-specific. Check permissions and costs independently.');
    const list = node('div');
    list.setAttribute('aria-live','polite');
    root.append(title,hint,form,list);

    async function get(args) {
      const url = new URLSearchParams({scope,...args});
      const res = await fetch('/api/workspace/resources?' + url, {signal});
      if (!res.ok) throw new Error(zh ? '未能读取资源，请刷新。' : 'Unable to read resources. Refresh to retry.');
      return res.json();
    }
    const who = r => [label(r.role),r.actor,r.engine,r.environment].join(' · ');
    const status = r => [label(r.outcome),date(r.observed_at),
      r.outcome !== 'worked' && r.last_worked ? (zh ? '上次成功 ' : 'Last success ') + date(r.last_worked) : ''].filter(Boolean).join(' · ');
    function row(item) {
      const card = node('details');
      const header = node('summary');
      const latest = item.reports[0];
      header.append(node('small',label(item.category) + ' · ' + label(item.source)),node('strong',item.name),
        node('span',label(item.operation)),node('small',latest ? who(latest) + ' · ' + status(latest)
          + (item.more_actors ? (zh ? ' 等，展开看各岗位' : ' and others') : '') : (zh ? '暂无本任务使用报告' : 'No reports for this task')));
      const body = node('div');
      card.append(header,body);
      let loaded = false;
      card.ontoggle = async () => {
        if (!card.open || loaded) return;
        loaded = true;
        try {
          const {item:detail} = await get({id:item.id});
          if (signal.aborted) return;
          const unknown = zh ? '待核实' : 'Unknown';
          body.append(node('p',(zh ? '入口 · ' : 'Method · ') + [label(detail.method),detail.skill_id].filter(Boolean).join(' · ')),
            node('p',(zh ? '权限 · ' : 'Access · ') + (detail.access ?? unknown)),
            node('p',(zh ? '费用 · ' : 'Cost · ') + (detail.cost ?? unknown)));
          if (detail.trace) {
            const event = detail.trace.event === 'skill_opened' ? (zh ? '已打开技能' : 'Skill opened') : (zh ? '已发送输入' : 'Input sent');
            body.append(node('p',[event,detail.trace.name,detail.trace.engine,date(detail.trace.at)].join(' · ')));
          }
          if (detail.reports.length) body.append(node('h3',zh ? '各环境与岗位的最近报告' : 'Latest reports by environment and actor'));
          for (const r of detail.reports) body.append(node('p',who(r) + ' · ' + status(r)));
          if (detail.more_actors) body.append(node('small',zh ? '仅显示最近 30 组' : 'Latest 30 groups shown'));
          if (detail.recent.length) body.append(node('h3',zh ? '最近记录（最多 20 条）' : 'Recent observations (up to 20)'));
          for (const r of detail.recent) body.append(node('small',who(r) + ' · ' + status(r)), node('p',r.evidence));
        } catch (error) {
          if (!signal.aborted) body.textContent = error.message;
        }
      };
      return card;
    }
    let generation = 0;
    async function page(offset = 0, query = search.value) {
      const current = ++generation;
      list.textContent = zh ? '读取中…' : 'Loading…';
      try {
        const data = await get({query,offset});
        if (signal.aborted || generation !== current) return;
        list.replaceChildren(node('p',data.environment + ' · ' + data.total + (zh ? ' 项' : ' entries')), ...data.items.map(row));
        const move = (text, target) => {
          const button = node('button',text);
          button.onclick = () => { root.scrollTop = 0; page(target,query); };
          list.append(button);
        };
        if (offset > 0) move(zh ? '上一页' : 'Previous',Math.max(0,offset-20));
        if (data.next_offset !== null) move(zh ? '下一页' : 'Next',data.next_offset);
      } catch (error) {
        if (!signal.aborted && generation === current) list.textContent = error.message;
      }
    }
    form.onsubmit = event => { event.preventDefault(); page(); };
    refresh.onclick = () => page();
    page();
  }
  return {show};
}
