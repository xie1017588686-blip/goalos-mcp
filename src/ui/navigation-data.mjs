import path from 'node:path';
import { canPreviewPublished } from '../deliverables.mjs';

// Task document names have already been resolved by the workspace. A handoff
// note or a skill record cannot add documents or grant new filesystem access.
export const localName = name => typeof name === 'string' && !!name && !path.win32.isAbsolute(name)
  && !name.includes(':') && !name.split(/[\\/]/).some(part => !part || part === '.' || part === '..');
export const excerpt = text => String(text ?? '').replace(/(^|[\s("'=\x60：，、（《]|:(?!\/\/)|<(?!\/[\w-]+>))(?:[a-z]:)?[\\/][^\s"'\x60<>，。）》)]+/giu, '$1[…]');

export function documentNote(files, entry) {
  if (!entry || !localName(entry.source) || !Object.hasOwn(files,entry.source)) return null;
  const { source, text, anchor, partial } = entry;
  return { source, text:excerpt(text),
    ...(anchor && excerpt(anchor) === anchor && { anchor }),
    ...(partial && { partial:true }) };
}

// Only attach the visible title when the recorded version still matches.
// Historical details are available to the controller through learning_history.
export function lessonTitles(ctx, item) {
  const titles = new Map();
  const lookup = ctx.db.prepare(`SELECT pattern FROM learnings WHERE id=? AND updated_at=?
    AND verified_status='verified' AND project IN (?, 'common') AND (scope_level!='task' OR task_scope=?)`);
  for (const worker of item.snapshot?.worker_inputs ?? []) {
    for (const { id, updated_at } of worker.lessons ?? []) {
      const key = id+'@'+updated_at;
      if (titles.has(key)) continue;
      const row = lookup.get(id, updated_at, item.project_id, item.scope);
      titles.set(key, row ? excerpt(row.pattern) : null);
    }
  }
  return titles;
}

function workerInputs(inputs, audits, titles) {
  const byWorker = new Map(audits.map(a=>[a.worker_id,a]));
  return inputs.map(input => {
    const { worker_id, name, lessons } = input;
    const audit = byWorker.get(worker_id);
    const record = {
      worker_id, name:excerpt(name),
      lessons: Array.isArray(lessons) ? lessons.map(({ id, updated_at })=>({ id, updated_at, title:titles?.get(id+'@'+updated_at) })) : null,
    };
    if (!audit) return record;
    const { role, role_source, assembled_at, input_sent_at, skills, reads } = audit;
    // The worker audit is a dispatch-time record. Never re-resolve today's
    // rules, forward prompt text or show a personal skill's name.
    return { ...record, role, role_source, assembled_at, input_sent_at,
      skills:skills.map(({ id, tier, label, mode, sha256, included_bytes, truncated }) => ({
        id, tier, label:tier !== 'external' && localName(label) ? label : '', mode, sha256, included_bytes, truncated,
      })),
      reads:reads.map(({ skill_id, reference_id, sha256, read_at }) => ({ skill_id, reference_id, sha256, read_at })),
    };
  });
}

export function navigationData({ snapshot, scope, files }, audits = [], titles) {
  if (!snapshot || snapshot.scope !== scope) return null;
  const { goal, criteria, assignment, checkpoint, decisions = [], pending = [], gaps = [], current, statement, worker_inputs = [] } = snapshot;
  const note = entry => documentNote(files,entry);
  const notes = entries => entries.map(note).filter(Boolean);
  const check = note(checkpoint);
  const status = current?.status ?? 'none';
  return {
    goal:goal?.kind === 'brief' ? null : note(goal), criteria:note(criteria), assignment:note(assignment), checkpoint:check && { ...check, phase:checkpoint.phase },
    decisions:notes(decisions), pending:notes(pending),
    gaps:gaps.map(({ source, reason })=>({ source:note({ source })?.source, reason })),
    current:{ status, version:current?.version, reason:current?.reason,
      files:status === 'current' ? current.files.filter(f=>localName(f.path) && localName(f.source))
        .map(({ source, path, sha256, bytes })=>({ source, path, sha256, bytes, previewable:canPreviewPublished(path) })) : [] },
    statement:statement && {
      goal:excerpt(statement.goal), acceptance:excerpt(statement.acceptance), remaining:excerpt(statement.remaining),
      next_action:excerpt(statement.next_action), state:statement.state, stale:!!statement.stale,
      evidence:(statement.evidence ?? []).map(({document,anchor,sha256})=>
        note({source:document,anchor}) ?? (localName(document) && /^[a-f0-9]{64}$/.test(sha256)
          ? {source:document,path:document,sha256} : null)).filter(Boolean),
    },
    worker_inputs:workerInputs(worker_inputs,audits,titles),
  };
}
