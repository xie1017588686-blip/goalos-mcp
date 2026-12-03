// Only board messages with a known direction animate. Edits and reconnects just refresh the view.
export function appendedLines(before, after) {
  if (before == null || !after || before === after) return [];
  if (after.startsWith(before)) return after.slice(before.length).trim().split(/\r?\n/);
  const old = before.split(/\r?\n/).filter(Boolean);
  const next = after.split(/\r?\n/).filter(Boolean);
  // The handoff API supplies a bounded tail. Match complete lines when it rolls forward.
  if (before.length < 4000) return [];
  for (let n = Math.min(old.length, next.length); n >= 2; n--) {
    if (old.slice(-n).every((line, i) => line === next[i + 1])) return next.slice(n + 1);
  }
  return [];
}
export function movement(line) {
  const to = line.match(/^\s*(?:-\s*)?@([\p{L}\p{N}_-]+)[\s：:]/u);
  if (to) return { seat: to[1], returning: false };
  const from = line.match(/^\s*([\p{L}\p{N}_-]{1,40}?)(?:交稿|回稿|回传)(?:[｜|：:\s]|$)/u) ??
    line.match(/^\s*([\w-]+)\s+(?:delivered|submitted)\b/i);
  return from ? { seat: from[1], returning: true } : null;
}
export function boardPosts(board) {
  const rows = [];
  let post;
  for (const line of (board ?? '').split(/\r?\n/)) {
    if (/^<!-- goalos:post [A-Za-z0-9_-]+ -->$/.test(line)) continue;
    const head = line.match(/^(\d{4}-\d{2}-\d{2}T\S+) · (.+)$/);
    if (head) {
      post = { author: head[2], time: head[1], text: '' };
      rows.push(post);
    } else if (/^主控复核[｜|]/.test(line)) {
      post = undefined;
      rows.push({ author: '主控', text: line });
    } else if (post) {
      post.text += line + '\n';
    } else if (line.trim() && !/^#/.test(line)) {
      const receipt = line.match(/^([\p{L}\p{N}_-]+?)(?:接单|交稿|回稿|回传)[｜|：:]/u);
      rows.push({ author: receipt?.[1], text: line });
    }
  }
  for (const row of rows) row.text = row.text.trim();
  return rows.filter(row => row.text);
}
