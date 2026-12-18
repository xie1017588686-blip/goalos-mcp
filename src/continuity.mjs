import { diskBoardPosts } from './board.mjs';
import { verdictPattern, verdictState } from './review-evidence.mjs';
import { historicalHeading, quotedDocument, taskDocument, taskPlanSet } from './task-activity.mjs';
export { controllerClaims } from './board.mjs';

// Excerpts and source anchors, never permissions or delivery verdicts.
const signature = /^(?:#{1,6}\s+)?(\d{4}-\d\d-\d\dT\S+)\s+·\s+(.+)$/u;
const directive = /^(?:[-*]\s+)?@[\p{L}\p{N}_-]+[\s：:]/u;
const labels = [
  ['goal', /^(?:当前目标|Current goal)\s*[：:｜|]/iu],
  ['acceptance', /^(?:验收变更|Acceptance change)\s*[：:｜|]/iu],
  ['decision', /^(?:阶段决策(?:[（(][^）)]*[）)])?|Owner\s*修正|Decision|Owner correction)\s*[：:｜|]/iu],
  ['review', /^(?:待复验|Recheck)\s*[：:｜|]/iu],
  ['handoff', /^(?:交班|Handoff)\s*[·：:｜|]/iu],
];
const label = line => labels.find(([, re]) => re.test(line.replace(/^[-*]\s+/, '')))?.[0];
const phaseMarker = /^<!-- goalos:phase (waiting|blocked|recovered) -->$/;
const stamp = note => Date.parse(note?.time) || 0;
const newest = (a, b) => stamp(b) - stamp(a);

function excerpt(source, raw, time, kind, line, limit = 480) {
  const value = raw.trim();
  const text = value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
  return { source, text, kind, anchor: text.split(/\r?\n/, 1)[0].slice(0, 160),
    ...(line && { line }), ...(time && { time }), ...(value.length > text.length && { partial: true }) };
}

// Preserve the useful lines below a heading. Don't cross a record, another
// instruction, a Markdown quote, or a code block while reconstructing the note.
function paragraph(lines, start) {
  let value = lines[start].trim();
  for (let i = start + 1; i < lines.length && value.length <= 480; i++) {
    const next = lines[i].trim();
    if (!next || /^(?:#|>|<!--|`{3,}|~{3,})/u.test(next) || signature.test(next) ||
        label(next) || directive.test(next) || verdictPattern.test(next)) break;
    value += '\n' + next;
  }
  return value;
}

export function taskContinuity(item, previousLeads = []) {
  const out = { brief: null, assignment: null, dispatch: null, addressed: null,
    goal: null, criteria: null, checkpoint: null, hold: null, pending: [],
    decisions: [], reviews: [], gaps: [], partial: false };
  const gap = (source, reason) => {
    if (!out.gaps.some(g => g.source === source && g.reason === reason)) out.gaps.push({ source, reason });
    out.partial = true;
  };
  const read = name => {
    const doc = taskDocument(item, name);
    if (doc.clipped) gap(name, 'scan_limit');
    return doc;
  };
  const leads = new Set([...previousLeads, item.controller?.seat, item.controller?.engine, item.controller?.controller_id].filter(Boolean));
  const isLead = name => leads.has(name) || /^(?:主控|总控|controller|coordinator|reviewer|独审|verifier)$/iu.test(name);
  const isOwner = name => /^(?:owner|用户)$/iu.test(name);
  const brief = read(item.brief_file);
  const process = read(item.process_file);
  const board = read(item.board_file);
  if (brief.parts[0]?.trim()) out.brief = excerpt(brief.name, brief.parts[0], null, 'brief', 1, 1400);
  const { plan } = taskPlanSet(brief, process, leads);
  for (const step of plan?.steps ?? []) {
    if (step.checked !== false) continue;
    if (out.pending.length === 8) { gap(step.source, 'excerpt_limit'); break; }
    out.pending.push(excerpt(step.source, step.anchor, plan.time, 'unchecked', step.line));
  }

  const decisions = new Map();
  let legacy, progress;
  function decision(note) {
    // Don't let four short owner updates flush the latest acceptance change.
    const bucket = decisions.get(note.kind) ?? [];
    decisions.set(note.kind, bucket);
    bucket.unshift(note);
    bucket.sort(newest);
    if (bucket.length > 4) gap(bucket.pop().source, 'excerpt_limit');
  }
  function review(note) {
    out.reviews.unshift(note);
    out.reviews.sort(newest);
    if (out.reviews.length > 4) gap(out.reviews.splice(3, 1)[0].source, 'excerpt_limit');
  }
  function checkpoint(note, phase) {
    const row = { ...note, phase };
    const before = out.checkpoint;
    if (before && before.phase !== phase && (!before.time || !row.time ||
        (stamp(before) === stamp(row) && before.source !== row.source))) gap(note.source, 'ambiguous_order');
    if (!before || stamp(row) >= stamp(before)) out.checkpoint = row;
    if (phase !== 'handoff' && (!progress || stamp(row) >= stamp(progress))) progress = row;
  }
  function addressed(note, knownSource, owner) {
    out.addressed ??= note;
    // Older workbench messages don't declare whether an @ is a request or
    // just a question. Keep this fallback separate from typed dispatches.
    if (out.addressed === note && knownSource && !/[?？]$/u.test(note.text)) legacy = note;
    else if (owner && !/[?？]$/u.test(note.text)) decision({ ...note, kind: 'owner_note' });
  }
  function postEntry(name, post, line) {
    if (post.verified_worker || !['controller', 'owner'].includes(post.sender_role)) return;
    const note = excerpt(name, post.post_text, post.created_at, post.kind, line);
    if (post.kind === 'dispatch') {
      // Runner launch notices report a worker ID, not the assignment itself.
      if (post.worker_id) return;
      out.assignment ??= note;
      if (!out.dispatch || stamp(note) >= stamp(out.dispatch)) out.dispatch = note;
    } else if (post.kind === 'review') {
      const verdict = post.post_text.match(verdictPattern);
      const state = post.review_outcome ?? (verdict && verdictState(verdict[1]));
      if (state === 'returned' || state === 'reopened') {
        review({ ...note, ...(post.submission_id && { submission_id: post.submission_id }) });
      }
    } else if (['handoff', 'waiting', 'blocked', 'recovered'].includes(post.kind)) {
      checkpoint(note, post.kind);
    } else {
      const kind = label(note.text);
      if (kind === 'handoff') checkpoint(note, 'handoff');
      else if (kind === 'review') review(note);
      else if (kind || post.sender_role === 'owner' || ['decision', 'acceptance', 'goal'].includes(post.kind)) {
        decision({ ...note, kind: kind ?? (post.sender_role === 'owner' ? 'owner_note' : post.kind) });
      } else if (directive.test(note.text)) addressed({ ...note, kind: 'addressed' }, true, false);
    }
  }
  // A project can delegate decisions to someone with an unfamiliar title.
  // Expose a bounded index into the originals. Labels do not elevate a speaker.
  const other = new Map();
  for (const doc of [board, process]) {
    const { name } = doc;
    for (const [part, text] of doc.parts.entries()) {
      const lines = text.split(/\r?\n/);
      const posts = doc === board ? diskBoardPosts(lines) : new Map();
      const headings = [];
      let time, author, fence, phase;
      let canRead = part === 0, preamble = false, quoted = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        const lineNo = part === 0 ? i + 1 : undefined;
        const post = posts.get(i);
        if (post) {
          if (!fence && !headings.at(-1)?.history) postEntry(name, post, lineNo);
          i += post.post_text.split('\n').length;
          canRead = false;
          continue;
        }
        const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
        if (marker) {
          if (!fence) fence = marker;
          else if (marker.startsWith(fence)) fence = null;
          continue;
        }
        if (fence || !line || line.startsWith('>')) continue;
        const header = line.match(signature);
        if (header && Number.isFinite(Date.parse(header[1]))) {
          [, time, author] = header;
          canRead = isLead(author) || isOwner(author);
          if (!canRead) {
            const entry=other.get(name) ?? {document:name,records:0,speakers:[]};
            entry.records++;
            if (/^[\p{L}\p{N}_ -]{1,36}$/u.test(author))
              entry.speakers=[author,...entry.speakers.filter(a=>a!==author)].slice(0,5);
            other.set(name,entry);
          }
          quoted = false;
          headings.length = 0;
          phase = undefined;
          continue;
        }
        if (line.startsWith('<!-- goalos:post ')) gap(name, 'invalid_record');
        if (line === '<!-- goalos:actor worker -->') { canRead = false; continue; }
        if (quotedDocument.test(line)) quoted = true;
        if (!canRead || quoted) continue;
        const heading = line.match(/^(#{1,6})\s+(.+)/u);
        if (heading) {
          const level = heading[1].length;
          while (headings.at(-1)?.level >= level) headings.pop();
          headings.push({ level, history: historicalHeading.test(heading[2]) || headings.at(-1)?.history });
        }
        if (headings.at(-1)?.history) continue;
        if (line.startsWith('<!--')) {
          if (doc === process && time) phase = line.match(phaseMarker)?.[1];
          continue;
        }
        const note = (kind, body = paragraph(lines, i)) => excerpt(name, body, time, kind, lineNo);
        if (phase) {
          checkpoint(note('progress'), phase);
          phase = undefined;
        }
        const kind = label(line);
        const verdict = line.match(verdictPattern);
        if (kind === 'handoff') checkpoint(note(kind), 'handoff');
        else if (kind === 'review') review(note('review'));
        else if (verdict && verdictState(verdict[1]) !== 'accepted') review(note('review', line));
        else if (kind) decision(note(kind));
        else if (doc === board && directive.test(line)) {
          addressed(note('addressed', line), !!author || !preamble, isOwner(author));
        } else if (isOwner(author)) decision(note('owner_note', line));
        if (!heading) preamble = true;
      }
    }
  }

  if (other.size) out.other_records=[...other.values()];
  // Linked receipts were independently resolved against the original board.
  // A review in an omitted region still has a usable source reference.
  if (board.clipped || (out.addressed && !legacy && !out.assignment)) {
    for (const receipt of item.return_receipts ?? []) {
      for (const post of receipt.reviews ?? []) {
        if (post.board_path !== item.files[item.board_file] || !post.submission_id ||
            !['returned', 'reopened'].includes(post.review_outcome)) continue;
        if (out.reviews.some(r => r.submission_id === post.submission_id && r.time === post.created_at)) continue;
        review({ ...excerpt(board.name, post.post_text, post.created_at, 'review', post.seq), submission_id: post.submission_id });
      }
    }
  }
  if (!out.assignment) {
    out.assignment = legacy ?? null;
    if (out.addressed && !legacy) gap(board.name, 'unconfirmed_address');
  }
  if (progress && progress.phase !== 'recovered') out.hold = progress;
  out.goal = decisions.get('goal')?.[0] ?? null;
  out.criteria = decisions.get('acceptance')?.[0] ?? null;
  const buckets = [...decisions.values()];
  const distinct = buckets.map(list => list[0]);
  const rest = buckets.flatMap(list => list.slice(1)).sort(newest);
  const ordered = [...distinct, ...rest];
  out.decisions = ordered.slice(0, 4).sort(newest);
  for (const omitted of ordered.slice(4)) gap(omitted.source, 'excerpt_limit');
  for (const entry of [out.brief, out.assignment, out.dispatch, out.addressed, out.checkpoint, out.hold,
    ...out.pending, ...out.decisions, ...out.reviews]) if (entry?.partial) gap(entry.source, 'excerpt_limit');
  return out;
}
