// Local lexical recall. Only the topic and trigger can establish relevance:
// a word in an exception or a negative example is not a positive match.
const stop = new Set((
  'a an and are as at be by do during for from if in is it of on or the this to when with ' +
  'task work project file current check use using before after only please should new goalos ' +
  '任务 工作 项目 当前 本次 本轮 进行 需要 请先 确认 检查 验收 执行 处理 时候 如何 是否 一个 我们 这个'
).split(' '));

function terms(text) {
  const out = new Set();
  for (const token of text.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|[a-z0-9]+/gu) ?? []) {
    if (/^[a-z0-9]/.test(token)) {
      if (token.length > 1 && !stop.has(token) && !/^\d+$/.test(token)) out.add(token);
    } else {
      const chars = [...token];
      for (let i = 1; i < chars.length; i++) {
        const pair = chars[i - 1] + chars[i];
        if (!stop.has(pair)) out.add(pair);
      }
    }
  }
  return out;
}

function overlap(query, field) {
  let n = 0;
  for (const word of field) if (query.has(word)) n++;
  return n;
}

const specificity = { task: 3, project: 2, common: 1 };

export function rankLessons(rows, text, limit) {
  const query = terms(text);
  if (!query.size) return [];
  // Adjacent Han pairs make a long brief look much longer than a word-based
  // query. Treat repeated topic evidence in a Han assignment separately.
  const han = word => /^\p{Script=Han}/u.test(word);
  const hanQuery = [...query].filter(han).length >= query.size / 3;
  const heading = terms(text.split('\n', 1)[0]);
  const ranked = [];
  for (const row of rows) {
    const title = terms(row.pattern);
    const trigger = terms(row.when_it_happens);
    const topic = new Set([...title, ...trigger]);
    const matches = overlap(query, topic);
    const titleHits = overlap(query, title);
    const triggerHits = overlap(query, trigger);
    const titleCoverage = titleHits / (title.size || 1);
    const triggerCoverage = triggerHits / (trigger.size || 1);
    const coverage = Math.max(titleCoverage, triggerCoverage);
    if (!matches) continue;
    const headingHits = overlap(heading, title);
    const complete = coverage === 1 || query.size === 1;
    if (!complete && matches < 2) continue;
    if (query.size > 20 && coverage <= 0.5 && matches / query.size < 0.5) {
      // With Han text accept several overlapping pairs, or support from
      // both the first line of the request and the rest of the topic.
      if (!hanQuery || (matches < 3 && !overlap(heading, topic))) continue;
    }
    const score = headingHits / (title.size || 1) + matches / Math.sqrt(topic.size) + titleCoverage + triggerCoverage;
    ranked.push({ row, score, topic });
  }
  ranked.sort((a, b) => b.score - a.score
    || specificity[b.row.scope_level] - specificity[a.row.scope_level]
    || b.row.updated_at.localeCompare(a.row.updated_at) || b.row.id - a.row.id);

  const chosen = [];
  const seen = new Set();
  const deferred = [];
  for (const candidate of ranked) {
    const { row, topic } = candidate;
    // Different advice or limits may contradict each other. Only collapse exact copies.
    const key = JSON.stringify([row.pattern, row.when_it_happens, row.scope_limit,
      row.good_example, row.bad_example, row.check_how]);
    if (seen.has(key)) continue;
    seen.add(key);
    const repeated = chosen.some(other => {
      const shared = overlap(other.topic, topic);
      return shared >= 0.8 * (other.topic.size + topic.size - shared);
    });
    if (repeated) deferred.push(candidate);
    else chosen.push(candidate);
    if (chosen.length >= limit) break;
  }
  return chosen.concat(deferred).slice(0, limit).map(item => item.row);
}
