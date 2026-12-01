const markdown = text => text.trim().replace(/\*\*([^*]+)\*\*|`([^`]+)`/g, '$1$2');

export function overviewGoal(source, goal) {
  const lines = source?.split(/\r?\n/) ?? [];
  const stage = lines.map(line => line.match(/^\s*(?:[-*]\s+)?(?:当前目标|阶段决策(?:[（(][^）)]*[）)])?)[：:]\s*(.+)$/u)).filter(Boolean).at(-1);
  const stated = lines.map(line => line.match(/^\s*(?:[-*]\s+)?(?:共同目的|目标|Goal)[：:｜|]\s*(.+)$/iu)).filter(Boolean).at(-1);
  const text = stage?.[1] ?? stated?.[1] ?? goal;
  if (typeof text !== 'string' || !text.trim() || /^\s*\d+[.、)]\s*\[/u.test(text)) return null;
  const title = stage?.[1]?.match(/\*\*([^*]+)\*\*/)?.[1] ?? text.match(/^.{1,110}?(?=[。！？])/u)?.[0] ?? text.slice(0, 110);
  return { title: markdown(title), description: markdown(text), fromProcess: !!(stage || stated) };
}

export function taskOverview(activity, events, goal) {
  const checklists = new Map();
  for (const step of activity.steps ?? []) {
    if (step.checked === null) continue;
    const key = JSON.stringify([step.source, step.section]);
    if (!checklists.has(key)) checklists.set(key, { file: step.source, steps: new Map() });
    const group = checklists.get(key);
    const id = step.number || step.title;
    const previous = group.steps.get(id);
    if (!previous || previous.title === step.title) group.steps.set(id, step);
  }
  const checklist = [...checklists.values()][0];
  const tracked = activity.outputs ?? [];
  const steps = [...checklist?.steps.values() ?? []];
  const completion = tracked.length
    ? { basis: 'delivery', completed: tracked.filter(output => output.state === 'accepted').length,
      total: tracked.length, partial: !!activity.partial }
    : steps.length ? { basis: 'checklist', completed: steps.filter(step => step.checked === true).length,
      total: steps.length, source: checklist.file } : null;

  const runs = new Map((activity.runs ?? []).map(run => [run.id, run]));
  const recentBySeat = new Map();
  const blocked = new Map();
  const waits = new Map();
  for (const entry of events) {
    if (entry.kind === 'timeout' && entry.workerId) waits.set(entry.workerId, entry);
    if (!entry.author) continue;
    if (['progress','blocked','recovered'].includes(entry.kind)) recentBySeat.set(entry.author, entry);
    const key = JSON.stringify([entry.author, entry.step ?? null]);
    if (entry.kind === 'blocked') blocked.set(key, entry);
    if (entry.kind === 'recovered') blocked.delete(key);
  }
  const active = [...runs.values()].filter(run => run.state === 'running' || run.state === 'queued').map(run => {
    const recent = recentBySeat.get(run.seat);
    return { ...run, latest: recent?.time && Date.parse(recent.time) >= Date.parse(run.startedAt) ? recent.id : null };
  });
  const uncertain = [...runs.values()].filter(run => run.state === 'unconfirmed');
  const issues = [...blocked.values(), ...[...waits.values()].filter(event =>
    ['running','queued','unconfirmed'].includes(runs.get(event.workerId)?.state))].map(entry => entry.id);
  return { goal, completion, checklistSteps: steps, active, uncertain, issues,
    recent: Object.fromEntries([...recentBySeat].map(([name, event]) => [name, event.id])) };
}
