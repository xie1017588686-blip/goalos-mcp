import { lstatSync } from 'node:fs';
import path from 'node:path';
import { collaboration, referencedFiles } from '../collaboration.mjs';
import { overviewGoal } from '../task-overview.mjs';
import { fileText, securePath } from './fs-api.mjs';

const processLimit = 131072;
const nestedMarkdown = /^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*(?:\/[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*)+\.md$/iu;

// The overview and graph subscribe to projections. History and original documents are opened on demand.
export function panelSnapshot(item, view) {
  if (!item || !['overview','graph'].includes(view)) return item;
  const { overview, panel, events, actors, partial } = item.collaboration;
  const ids = view === 'graph' ? new Set(panel.transfers) : new Set([panel.lastReport,
    ...actors.flatMap(a => [a.recent,a.work]), ...overview.issues, ...overview.active.map(run => run.latest),
    ...events.filter(event => ['progress','blocked','recovered'].includes(event.kind)).slice(-3).map(event => event.id)]);
  const compact = event => ({ ...event, text: event.text.slice(0, 240), preview: event.preview?.slice(0, 160) });
  const boardName = Object.keys(item.files).find(name => /^(board|留言板)\.md$/i.test(name));
  return { project: item.project, task: item.task, scope: item.scope, files: Object.fromEntries(Object.keys(item.files).map(name => [name,true])),
    activity: { goal: item.activity.goal, partial: item.activity.partial, steps: item.activity.steps,
      runs: item.activity.runs?.map(({id,seat,state,startedAt,endedAt}) => ({id,seat,state,startedAt,endedAt})),
      members: item.activity.members.map(({name,state,controller,model,effort,assignment,brief,selectable,delivery}) => ({name,state,controller,model,effort,assignment,brief,selectable,delivery})),
      outputs: item.activity.outputs.map(({file,title,seat,state}) => ({file,title,seat,state})) },
    collaboration: { actors, partial, overview: { ...overview, earlierEvidence: overview.earlierEvidence?.map(compact) },
      panel: { ...panel, boardCount: events.filter(event => event.source === boardName).length },
      events: events.filter(event => ids.has(event.id)).map(compact) } };
}

export function readCollaboration(ctx, item) {
  const names = Object.keys(item.files);
  const process = names.find(name => /^(过程|process)\.md$/i.test(name));
  const board = names.find(name => /^(留言板|board)\.md$/i.test(name));
  const original = process && securePath([ctx.config.workspaceRoot], item.files[process]);
  const processText = original ? fileText(original, processLimit, 'tail') : '';
  // A note can link an original below this task. Neither a URL nor traversal grants a new read.
  for (const name of referencedFiles(item.board + '\n' + processText).filter(file => nestedMarkdown.test(file)).slice(-60)) {
    try {
      const file = securePath([item.directory], path.resolve(item.directory, name));
      if (lstatSync(file).isFile()) item.files[name] = file;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code) && error.status !== 403) throw error;
    }
  }
  const followups = ctx.db.prepare('SELECT worker_id, seat, hash FROM board_delivery WHERE scope=? AND worker_id IS NOT NULL').all(item.scope);
  const source = original ? fileText(original, 8192, 'head') : '';
  const goal = overviewGoal(source, item.activity.goal);
  const claims = ctx.db.prepare("SELECT sender, text, created_at FROM board_messages WHERE scope=? AND kind='controller_claim' ORDER BY seq").all(item.scope)
    .map(row => ({time:row.created_at, name:item.workers.find(worker => worker.worker_id === row.sender)?.name ??
      row.text.match(/^(?:Controller claimed by (.+?) \(|(.+?)（)/u)?.slice(1).find(Boolean)}));
  return collaboration(item, processText, { board, process, claims,
    partial: item.board_partial || !!(original && lstatSync(original).size > processLimit),
    goal: goal && { ...goal, source: goal.fromProcess ? process : null } },
  new Map(followups.map(run => [run.worker_id, run])));
}
