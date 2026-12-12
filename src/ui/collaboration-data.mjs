import { lstatSync } from 'node:fs';
import path from 'node:path';
import { collaboration, referencedFiles } from '../collaboration.mjs';
import { overviewGoal } from '../task-overview.mjs';
import { matchLayoutFile, workspaceRoots } from '../config.mjs';
import { fileText, securePath } from './fs-api.mjs';
import { controllerClaims } from '../continuity.mjs';
import { seatDuties } from '../seat-duties.mjs';

const processLimit = 131072;
export const EVIDENCE_TEXT_LIMIT = 4 * 1024 * 1024;
const nestedMarkdown = /^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*(?:\/[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*)+\.md$/iu;

// Only task documents are navigation targets. Never send skill paths or external rules to the browser.
function overviewContext({ files, continuity, controller_rules = [] }) {
  const localName = name => typeof name === 'string' && !path.win32.isAbsolute(name) && !name.split(/[\\/]/).includes('..');
  const excerpt = text => text.replace(/(^|[\s("'=\x60：，、（《]|:(?!\/\/)|<(?!\/[\w-]+>))(?:[a-z]:)?[\\/][^\s"'\x60<>，。）》)]+/giu, '$1[…]');
  const note = entry => {
    if (!entry || !localName(entry.source) || !Object.hasOwn(files,entry.source)) return null;
    const { source, text, anchor, partial } = entry;
    return { source, text:excerpt(text),
      ...(anchor && excerpt(anchor) === anchor && { anchor }),
      ...(partial && { partial:true }) };
  };
  const notes = entries => (entries ?? []).map(note).filter(Boolean);
  const rules = controller_rules.filter(rule => rule.tier === 'project' && rule.text?.trim())
    .map(({ tier, label, text, truncated }) => ({
      tier, label:localName(label) ? label : '', text:excerpt(text.slice(0,640).replace(/[\uD800-\uDBFF]$/u,'')),
      ...((truncated || text.length > 640) && { truncated:true }),
    }));
  return {
    ...(continuity && { continuity: {
      brief:note(continuity.brief), assignment:note(continuity.assignment),
      decisions:notes(continuity.decisions), reviews:notes(continuity.reviews), partial:!!continuity.partial,
    } }),
    ...(rules.length && { controller_rules:rules }),
  };
}

// The overview and graph subscribe to projections. History and original documents are opened on demand.
export function panelSnapshot(item, view) {
  if (!item) return item;
  if (!['overview','graph'].includes(view)) {
    const { skills_loaded, controller_rules, continuity, ...detail } = item;
    return detail;
  }
  const { overview, panel, events, actors, partial } = item.collaboration;
  const ids = view === 'graph' ? new Set(panel.transfers) : new Set([panel.lastReport,
    ...actors.flatMap(a => [a.recent,a.work]), ...overview.issues, ...overview.active.map(run => run.latest),
    ...events.filter(event => ['progress','blocked','recovered'].includes(event.kind)).slice(-3).map(event => event.id)]);
  const compact = event => ({ ...event, text: event.text.slice(0, 240), preview: event.preview?.slice(0, 160) });
  const boardName = item.board_file ?? Object.keys(item.files).find(name => /^(board|留言板)\.md$/i.test(name));
  return { project: item.project, task: item.task, scope: item.scope, files: Object.fromEntries(Object.keys(item.files).map(name => [name,true])),
    ...(view === 'overview' && overviewContext(item)),
    activity: { goal: item.activity.goal, partial: item.activity.partial, steps: item.activity.steps,
      runs: item.activity.runs?.map(({id,seat,state,startedAt,endedAt}) => ({id,seat,state,startedAt,endedAt})),
      members: item.activity.members.map(({name,state,controller,model,effort,assignment,brief,selectable,delivery}) => ({name,state,controller,model,effort,assignment,brief,selectable,delivery})),
      outputs: item.activity.outputs.map(({file,title,seat,state,integrity}) => ({file,title,seat,state,...(integrity && {integrity})})) },
    collaboration: { actors, partial, overview: { ...overview, earlierEvidence: overview.earlierEvidence?.map(compact) },
      panel: { ...panel, boardCount: events.filter(event => event.source === boardName).length },
      events: events.filter(event => ids.has(event.id)).map(compact) } };
}

export function readCollaboration(ctx, item) {
  const names = Object.keys(item.files);
  const known = name => Object.hasOwn(item.files, name) ? name : undefined;
  const process = known(item.process_file) ?? matchLayoutFile(ctx.config, 'process', names);
  const board = known(item.board_file) ?? matchLayoutFile(ctx.config, 'board', names);
  const original = process && securePath(workspaceRoots(ctx.config), item.files[process]);
  const processText = original ? fileText(original, processLimit, 'tail') : '';
  const boardText = item.board_partial && board
    ? fileText(securePath([item.directory], item.files[board]), EVIDENCE_TEXT_LIMIT, 'tail') : (item.board ?? '');
  // A note can link an original below this task. Neither a URL nor traversal grants a new read.
  const nested = referencedFiles((item.board ?? '') + '\n' + processText).filter(file => nestedMarkdown.test(file));
  const briefRefs = item.board_partial ? referencedFiles(boardText + '\n' + processText).filter(file => nestedMarkdown.test(file)) : nested;
  const nestedBriefs = new Set(briefRefs.filter(name => /(?:^|\/)(?:取证)?任务书\.md$/u.test(name)));
  for (const dir of new Set(briefRefs.map(name => path.posix.dirname(name)))) {
    nestedBriefs.add(dir + '/任务书.md');
    nestedBriefs.add(dir + '/取证任务书.md');
  }
  for (const name of new Set([...nested.slice(-60), ...nestedBriefs])) {
    try {
      const file = securePath([item.directory], path.resolve(item.directory, name));
      if (lstatSync(file).isFile()) item.files[name] = file;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code) && error.status !== 403) throw error;
    }
  }
  const followups = ctx.db.prepare('SELECT worker_id, seat, hash FROM board_delivery WHERE scope=? AND worker_id IS NOT NULL').all(item.scope);
  const source = item.activity.goalDocument;
  const goal = source && overviewGoal(source.text, source.fallback);
  const claims = controllerClaims(ctx, item).map(({ time, name }) => ({ time, name }));
  const mainBrief = known(item.brief_file) ?? matchLayoutFile(ctx.config, 'brief', names);
  const briefs = [...new Set([mainBrief, ...nestedBriefs])]
    .filter(name => name && known(name)).map(name => ({
      file: name, text: fileText(securePath([item.directory], item.files[name]), processLimit, 'head'),
    }));
  const replyRuns = new Map(followups.map(run => [run.worker_id, run]));
  const duties = seatDuties({ source: board, board: boardText, workers: item.workers ?? [], briefs, claims, replyRuns });
  return collaboration(item, processText, { board, process, claims, duties,
    partial: item.board_partial || !!(original && lstatSync(original).size > processLimit),
    goal: goal && { ...goal, source: source.source } },
  replyRuns);
}
