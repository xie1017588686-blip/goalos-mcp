import { lstatSync } from 'node:fs';
import { diskBoardPosts } from './board.mjs';
import { verdictPattern, verdictState } from './review-evidence.mjs';
import { fileText, securePath } from './ui/fs-api.mjs';

// These are excerpts to check, never a new source of authority or a verdict.
// The raw board tail still drives the live feed. Don't turn its first line into
// the original assignment when a long conversation rolls past the tail.
const scanBytes = 128 * 1024;
const signature = /^(?:#{1,6}\s+)?(\d{4}-\d\d-\d\dT\S+)\s+·\s+(.+)$/u;
const directive = /^(?:[-*]\s+)?@[\p{L}\p{N}_-]+[\s：:]/u;
const change = /^(?:[-*]\s+)?(?:当前目标|阶段决策(?:[（(][^）)]*[）)])?|验收变更|Owner\s*修正|Current goal|Decision|Owner correction|Acceptance change)\s*[：:｜|]/iu;
const retry = /^(?:[-*]\s+)?(?:待复验|Recheck)\s*[：:｜|]/iu;

function excerpt(source, raw, time, limit = 480) {
  const value = raw.trim();
  const text = value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
  return { source, text, anchor: text.split(/\r?\n/, 1)[0].slice(0, 160),
    ...(time && { time }), ...(value.length > text.length && { partial: true }) };
}

export function controllerClaims(ctx, item) {
  const seats = new Map((item.workers ?? []).map(w => [w.worker_id, w.name]));
  return ctx.db.prepare("SELECT sender, text, created_at FROM board_messages WHERE scope=? AND kind='controller_claim' ORDER BY seq")
    .all(item.scope).map(row => {
      const engine = row.text.match(/^(?:Controller claimed by (.+?) \(|(.+?)（)/u)?.slice(1).find(Boolean);
      return { time: row.created_at, id: row.sender, engine, name: seats.get(row.sender) ?? engine };
    });
}

export function taskContinuity(item, previousLeads = []) {
  const out = { brief: null, assignment: null, decisions: [], reviews: [], partial: false };
  function windows(name, limit = scanBytes) {
    if (!name || !Object.hasOwn(item.files, name)) return [];
    const file = securePath([item.directory], item.files[name]);
    const size = lstatSync(file).size;
    if (size <= limit) return [fileText(file, limit)];
    out.partial = true;
    const head = fileText(file, limit / 2, 'head');
    const end = head.lastIndexOf('\n');
    return [end > 0 ? head.slice(0, end) : head.replace(/\uFFFD$/, ''), fileText(file, limit / 2, 'tail')];
  }
  const [brief] = windows(item.brief_file, 8192);
  if (brief?.trim()) out.brief = excerpt(item.brief_file, brief, null, 1400);

  const leads = new Set([...previousLeads, item.controller?.seat, item.controller?.engine, item.controller?.controller_id].filter(Boolean));
  const isLead = name => leads.has(name) || /^(?:主控|总控|controller|coordinator|reviewer|独审|verifier)$/iu.test(name);
  const isOwner = name => /^(?:owner|用户)$/iu.test(name);
  const decisions = [], reviews = [];
  let boardClipped = false;
  for (const name of [item.board_file, item.process_file]) {
    const board = name === item.board_file;
    const parts = windows(name);
    if (board && parts.length > 1) boardClipped = true;
    for (const [part, text] of parts.entries()) {
      const lines = text.split(/\r?\n/);
      const posts = board ? diskBoardPosts(lines) : new Map();
      let time, author, fence;
      // An unlabelled suffix may start inside a worker message.
      let canRead = part === 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        const post = posts.get(i);
        if (post) {
          i += post.post_text.split('\n').length; // Skip the body and encoded footer, including quoted headers.
          if (post.verified_worker || !['controller', 'owner'].includes(post.sender_role)) continue;
          const note = excerpt(name, post.post_text, post.created_at);
          if (post.kind === 'review') {
            const verdict = post.post_text.match(verdictPattern);
            const state = post.review_outcome ?? (verdict && verdictState(verdict[1]));
            if (state === 'returned' || state === 'reopened') {
              reviews.push({ ...note, ...(post.submission_id && { submission_id: post.submission_id }) });
            }
          } else if (!out.assignment && part === 0 && directive.test(note.text)) out.assignment = note;
          else if (post.sender_role === 'owner' || change.test(note.text)) decisions.push(note);
          continue;
        }
        const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
        if (marker) {
          if (!fence) fence = marker;
          else if (marker.startsWith(fence)) fence = null;
          continue;
        }
        if (fence || !line || line.startsWith('<!--')) continue;
        const header = line.match(signature);
        if (header) {
          [, time, author] = header;
          canRead = isLead(author) || isOwner(author);
          continue;
        }
        if (!canRead) continue;
        const verdict = line.match(verdictPattern);
        // The workbench addresses its first instruction as Owner. A suffix
        // following a gap cannot establish which instruction came first.
        if (board && !out.assignment && part === 0 && directive.test(line)) {
          out.assignment = excerpt(name, line, time, 1000);
        } else if (isOwner(author) || change.test(line)) decisions.push(excerpt(name, line, time));
        else if (retry.test(line) || (verdict && verdictState(verdict[1]) !== 'accepted')) {
          reviews.push(excerpt(name, line, time));
        }
      }
    }
  }
  // A linked review can fall between the two read windows. Reuse the
  // receipts already resolved for this board, without a second history scan.
  if (boardClipped) {
    const known = new Set(reviews.map(r => r.submission_id + '/' + r.time));
    for (const receipt of item.return_receipts ?? []) {
      for (const post of receipt.reviews ?? []) {
        if (post.board_path !== item.files[item.board_file] || !post.submission_id ||
            !['returned', 'reopened'].includes(post.review_outcome)) continue;
        const key = post.submission_id + '/' + post.created_at;
        if (known.has(key)) continue;
        known.add(key);
        reviews.push({ ...excerpt(item.board_file, post.post_text, post.created_at), submission_id: post.submission_id });
      }
    }
  }
  // Keep the first return visible alongside recent corrections, even after several retries.
  function select(notes, keepFirst) {
    const ordered = notes.reverse().sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0));
    if (ordered.length <= 4) return ordered;
    out.partial = true;
    return keepFirst ? [...ordered.slice(0, 3), ordered.at(-1)] : ordered.slice(0, 4);
  }
  out.decisions = select(decisions, false);
  out.reviews = select(reviews, true);
  if ([out.brief, out.assignment, ...out.decisions, ...out.reviews].some(n => n?.partial)) out.partial = true;
  return out;
}
