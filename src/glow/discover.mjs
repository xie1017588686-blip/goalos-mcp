import { createHash } from 'node:crypto';

const API = 'https://api.github.com';
const TOPIC_QUERIES = Object.freeze({
  agents: 'topic:ai-agent',
  research: 'topic:deep-research',
  marketing: 'topic:marketing',
});
export const discoveryTopics = Object.freeze(Object.keys(TOPIC_QUERIES));
export const defaultReferenceSeeds = Object.freeze([
  'openclaw/openclaw',
  'openai/skills',
]);

const MAX_STARS = 2_000_000_000;
const DAY = 86_400_000;
const PAGE_SIZE = 100;
const SEARCH_CAP = 1000;
const MAX_REQUESTS = 8;
const MAX_RESPONSE = 4 * 1024 * 1024;
const MAX_SEEDS = 128;
const MAX_TARGETS = 120;
const NAME = /^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d_.-]{1,100}$/i;
const SHA = /^[a-f\d]{40}(?:[a-f\d]{24})?$/i;
const reserved = new Set([
  'about', 'apps', 'collections', 'contact', 'customer-stories', 'enterprise', 'events', 'explore',
  'features', 'issues', 'login', 'marketplace', 'new', 'notifications', 'orgs', 'pricing', 'pulls',
  'readme', 'search', 'security', 'settings', 'site', 'sponsors', 'topics', 'trending', 'users',
]);
const documentPath = /^(?:(?:[a-z\d_][a-z\d_.-]{0,79})\/){0,12}[a-z\d_][a-z\d_.-]{0,79}\.(?:md|mdx|rst|adoc|txt)$/i;
const jsonHeaders = Object.freeze({
  accept: 'application/vnd.github+json', 'user-agent': 'GlowOS-discovery/1',
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function integer(value, min, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function repositoryName(value) {
  return typeof value === 'string' && NAME.test(value) &&
    !['.', '..'].includes(value.split('/')[1]) &&
    !reserved.has(value.split('/')[0].toLowerCase());
}

function repo(data) {
  assert(data?.private === false && integer(data.id, 1) &&
    repositoryName(data.full_name) && integer(data.stargazers_count, 0, MAX_STARS),
  'GitHub 仓库元数据不完整');
  return { id: data.id, name: data.full_name, stars: data.stargazers_count,
    url: 'https://github.com/' + data.full_name };
}

function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function makeBudget(request, maxRequests, now, previousRetryAt) {
  assert(typeof request === 'function', '缺少公开请求入口');
  assert(integer(maxRequests, 1, MAX_REQUESTS), '一次请求数须为 1 至 8');
  assert(integer(now, DAY, Date.UTC(9999, 0, 1)), '无效的观察时间');
  assert(previousRetryAt == null || timestamp(previousRetryAt), '复查时间无效');
  const retryAt = previousRetryAt && Date.parse(previousRetryAt) > now ? previousRetryAt : null;
  return { request, now, left: maxRequests, used: 0, retryAt };
}

function retryAt(headers, now) {
  const reset = headers.get('x-ratelimit-reset');
  const after = headers.get('retry-after');
  const seconds = typeof after === 'string' && /^\d{1,8}$/.test(after) ? Number(after) : 0;
  const epoch = typeof reset === 'string' && /^\d{1,10}$/.test(reset) ? Number(reset) * 1000 : 0;
  return new Date(Math.max(now + Math.max(60, seconds) * 1000, epoch)).toISOString();
}

async function boundedJson(response) {
  const length = Number(response.headers.get('content-length'));
  assert(!Number.isFinite(length) || length <= MAX_RESPONSE, 'GitHub 响应超过读取上限');
  const reader = response.body?.getReader();
  assert(reader, 'GitHub 响应无正文');
  const chunks = [];
  let lengthRead = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      lengthRead += value.byteLength;
      assert(lengthRead <= MAX_RESPONSE, 'GitHub 响应超过读取上限');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function get(route, budget, params) {
  assert(budget.left > 0 && !budget.retryAt, '本次请求预算已用完');
  const url = new URL(API);
  url.pathname = route;
  if (params) url.search = new URLSearchParams(params).toString();
  budget.left--;
  budget.used++;
  const response = await budget.request(url, {
    method: 'GET', credentials: 'omit', redirect: 'error', headers: jsonHeaders,
    signal: AbortSignal.timeout(8000),
  });
  const headers = response.headers;
  const status = response.status;
  let rateLimited = status === 429 || headers.get('x-ratelimit-remaining') === '0' ||
    (status === 403 && headers.has('retry-after'));
  try {
    if (!response.ok) {
      if (status === 403 && !rateLimited) {
        const body = await boundedJson(response).catch(() => null);
        rateLimited = typeof body?.message === 'string' && /rate.limit/i.test(body.message);
      } else {
        await response.body?.cancel().catch(() => {});
      }
      throw Object.assign(new Error('GitHub 公开资源不可用'), { status,
        code: rateLimited ? 'rate-limit' : 'http' });
    }
    return await boundedJson(response);
  } finally {
    if (rateLimited) budget.retryAt = retryAt(headers, budget.now);
  }
}

function fault(error) {
  return { status: Number.isInteger(error.status) ? error.status : null,
    reason: error.code || (error.name === 'TimeoutError' ? 'timeout' : 'unavailable') };
}

function date(day) {
  return new Date(day * DAY).toISOString().slice(0, 10);
}

function segment(lo = 0, hi = MAX_STARS) {
  return { lo, hi, page: 1 };
}

function readSegment(s) {
  assert(integer(s?.lo, 0, MAX_STARS) && integer(s.hi, s.lo, MAX_STARS) &&
    integer(s.page, 1, SEARCH_CAP / PAGE_SIZE), '星数或分页断点无效');
  const copy = { lo: s.lo, hi: s.hi, page: s.page };
  if (s.from != null || s.to != null) {
    assert(s.lo === s.hi && integer(s.from, 0, 3_000_000) &&
      integer(s.to, s.from, 3_000_000), '创建日断点无效');
    copy.from = s.from;
    copy.to = s.to;
  }
  return copy;
}

function splitSegment(current, rows, today) {
  const { lo, hi } = current;
  if (lo < hi) {
    // The last item on page one often gives a more useful boundary than the
    // numeric midpoint. Fall back on later pages or when the sample is absent.
    const last = current.page === 1 && rows.at(-1)?.stars;
    const split = integer(last, lo, hi - 1) ? last : Math.floor((lo + hi) / 2);
    return [segment(split + 1, hi), segment(lo, split)];
  }
  const { from = 0, to = today } = current;
  if (from === to) return [];
  const middle = Math.floor((from + to) / 2);
  return [{ ...segment(lo, hi), from: middle + 1, to },
    { ...segment(lo, hi), from, to: middle }];
}

function searchState(prior, topic, restart) {
  if (prior == null) return { pending: [segment()], seen: new Map(), gaps: [] };
  assert(prior.schema === 1 && prior.lane === 'search' && prior.topic === topic,
    '搜索快照与主题不符');
  const checkpoint = prior.checkpoint;
  assert(Array.isArray(checkpoint?.pending) && Array.isArray(checkpoint.seen) &&
    Array.isArray(checkpoint.gaps), '搜索快照缺少断点');
  const seen = new Map();
  for (const entry of checkpoint.seen) {
    assert(Array.isArray(entry) && entry.length === 2 && integer(entry[0], 1) &&
      repositoryName(entry[1]) && !seen.has(entry[0]), '搜索快照含无效仓库身份');
    seen.set(entry[0], entry[1]);
  }
  const pending = checkpoint.pending.map(readSegment);
  const gaps = checkpoint.gaps.map(readSegment);
  return { pending: restart ? [segment()] : pending, seen,
    gaps: restart ? [] : gaps, retryAt: checkpoint.retryAt };
}

function readSearchPage(data, part) {
  assert(integer(data?.total_count, 0) && typeof data.incomplete_results === 'boolean' &&
    Array.isArray(data.items) && data.items.length <= PAGE_SIZE, 'GitHub 分页响应无效');
  if (data.incomplete_results) throw Object.assign(new Error('GitHub 搜索覆盖不全'), { code: 'incomplete' });
  const rows = data.items.map(repo);
  assert(rows.every((r, index) => r.stars >= part.lo && r.stars <= part.hi &&
    (!index || r.stars <= rows[index - 1].stars)), 'GitHub 返回的星数排序或范围无效');
  return rows;
}

function observeRepositories(rows, seen, returned) {
  for (const row of rows) {
    const known = seen.get(row.id);
    if (known === row.name) continue;
    const before = returned.get(row.id);
    const previousName = before ? before.previousName : known;
    returned.set(row.id, { ...row, ...(previousName && previousName !== row.name
      ? { change: 'renamed', previousName } : { change: 'new' }) });
    seen.set(row.id, row.name);
  }
}

export async function discoverRepositories({
  topic = 'agents', prior, restart = false, maxRequests = 4, request = fetch, now = Date.now(),
} = {}) {
  assert(Object.hasOwn(TOPIC_QUERIES, topic), '请选择 agents、research 或 marketing');
  const state = searchState(prior, topic, restart);
  const budget = makeBudget(request, maxRequests, now, state.retryAt);
  const returned = new Map(), unavailable = [];
  while (state.pending.length && budget.left && !budget.retryAt) {
    const current = state.pending[0];
    const starRange = current.lo + '..' + (current.hi === MAX_STARS ? '*' : current.hi);
    const created = current.from == null ? '' : ' created:' + date(current.from) + '..' + date(current.to);
    let page, rows;
    try {
      page = await get('/search/repositories', budget, {
        q: TOPIC_QUERIES[topic] + ' is:public archived:false stars:' + starRange + created,
        sort: 'stars', order: 'desc', per_page: PAGE_SIZE, page: current.page,
      });
      rows = readSearchPage(page, current);
    } catch (error) {
      unavailable.push({ segment: current, ...fault(error) });
      break;
    }
    if (page.total_count > SEARCH_CAP) {
      const split = splitSegment(current, rows, Math.floor(now / DAY));
      state.pending.shift();
      if (split.length) {
        // Even an oversized search returns a useful ranked first page.
        // Save it so a one-request pass still brings back discoveries.
        if (current.page === 1) observeRepositories(rows, state.seen, returned);
        state.pending.unshift(...split);
        continue;
      }
      // A tie can still exceed the API cap within a single creation day.
      // Read every reachable page, then keep the unresolved remainder as a gap.
      if (current.page < SEARCH_CAP / PAGE_SIZE) {
        if (rows.length !== PAGE_SIZE) {
          state.pending.unshift(current);
          unavailable.push({ segment: current, reason: 'incomplete-page' });
          break;
        }
        state.pending.unshift({ ...current, page: current.page + 1 });
      } else {
        state.gaps.push(current);
        unavailable.push({ segment: current, reason: 'search-cap-tie' });
      }
    } else {
      const hasMore = current.page * PAGE_SIZE < page.total_count;
      if (hasMore && rows.length !== PAGE_SIZE) {
        unavailable.push({ segment: current, reason: 'incomplete-page' });
        break;
      }
      if (hasMore) {
        state.pending[0] = { ...current, page: current.page + 1 };
      } else {
        state.pending.shift();
      }
    }
    observeRepositories(rows, state.seen, returned);
  }
  const repositories = [...returned.values()].sort((a, b) => b.stars - a.stars || a.id - b.id);
  return { schema: 1, lane: 'search', topic, checked: new Date(now).toISOString(),
    repositories, references: [], unavailable, requests: budget.used,
    coverage: { pending: state.pending.length, gaps: state.gaps.length, seen: state.seen.size,
      basis: 'live-search-index', complete: state.pending.length === 0 && state.gaps.length === 0 },
    checkpoint: { pending: state.pending, seen: [...state.seen], gaps: state.gaps, retryAt: budget.retryAt } };
}

function parseSeed(value) {
  assert(typeof value === 'string' && value.length <= 350, '请提供已核对的公开仓库来源');
  const m = /^([^#:]+)(?:(#)([1-9]\d{0,9})|(:)([^#:]+))?$/.exec(value);
  assert(m && repositoryName(m[1]), '来源须为 owner/repo、owner/repo#123 或 owner/repo:公开文档路径');
  const kind = m[2] ? 'issue' : m[4] ? 'document' : 'readme';
  if (kind === 'document') assert(documentPath.test(m[5]) &&
    !m[5].split('/').some(part => part === '..' || part.startsWith('.') ||
      /^(?:auth|credentials?|secrets?|tokens?|private)(?:[._-]|$)/i.test(part)),
  '请提供仓库内可阅读的公开文档路径');
  return { key: m[1].toLowerCase() + value.slice(m[1].length), name: m[1],
    kind, issue: m[3] && Number(m[3]), path: m[5] };
}

function visibleReferenceText(body) {
  // Fenced snippets, comments and inline code can mention sample URLs.
  // Exclude those, media targets and common GitHub site-navigation routes.
  return body.replace(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]{0,3}\1[\x20\t]*$|(?![\s\S]))/gm, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/(`+)[^\n]*?\1/g, ' ')
    .replace(/!\[[^\]]*\]\([^\n)]*\)/g, ' ');
}

function linkedRepositories(visible, ownName) {
  const links = new Map();
  for (const match of visible.matchAll(/https:\/\/github\.com\/[a-z\d._~/%#?=&+;-]+/ig)) {
    // A text match in the path, query, or userinfo of another URL is not a link.
    if (match.index && /[\w%/:.@?=&-]/.test(visible[match.index - 1])) continue;
    const url = new URL(match[0].replace(/[.;]+$/, ''));
    const parts = url.pathname.replace(/\/$/, '').split('/').slice(1);
    if (parts.length > 2 && !['blob', 'tree', 'issues', 'pull', 'releases', 'wiki', 'commit', 'discussions', 'actions'].includes(parts[2])) continue;
    const name = parts.slice(0, 2).join('/').replace(/\.git$/i, '');
    if (!repositoryName(name) || name.toLowerCase() === ownName.toLowerCase()) continue;
    if (!links.has(name.toLowerCase())) links.set(name.toLowerCase(), name);
  }
  return links;
}

function referenceList(links) {
  const all = [...links.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), 'en'));
  return { targets: all.slice(0, MAX_TARGETS), truncated: all.length > MAX_TARGETS };
}

export function referencedRepositories(body, ownName) {
  return referenceList(linkedRepositories(visibleReferenceText(body), ownName));
}

const exampleLine = /\be\.g\.(?=\s|$)|\b(?:examples?|sample (?:project|repo(?:sitory)?)|placeholders?|say we|suppose|dummy)\b|例如|举例|示例|假设/i;
const shellInstruction = /\b(?:git clone|npm install|pip install|go install|cargo install|docker pull|docker run)[ \t]/i;
const sourceCues = [
  /\b(?:github(?:[ \t]+(?:repo(?:sitory)?|project))?|repo(?:sitory)?|project|(?:codex[ \t]+)?skill|plugin|library)[ \t]*(?:\b(?:named|called|is)[ \t]+|[:：=（(][ \t]*|[ \t]+)/,
  /\b(?:adapted from|based on|inspired by|derived from|ported from|originally from|credit(?:s)? to)[ \t]+/,
  /(?:开源项目|原始项目|源自|借鉴自|改编自|仓库|GitHub项目)[ \t]*[:：]?[ \t]*/,
].map(pattern => pattern.source).join('|');
const taggedRepository = /\b([a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100})(?=$|[ \t),.;，、。）】；])/;
const sourceAttribution = new RegExp('(?:' + sourceCues + ')' + taggedRepository.source, 'ig');
const negatedAttribution = /(?:\b(?:never|unrelated|not|isn't|wasn't|aren't)(?:[ \t]+(?:the|truly|actually|really))?|未|并非|不是)[ \t]*$/i;
const pathPrefixes = new Set([
  'app', 'assets', 'bin', 'build', 'config', 'container', 'data', 'dist', 'doc', 'docs',
  'etc', 'examples', 'home', 'images', 'lib', 'node', 'npm', 'public', 'scripts', 'src',
  'static', 'templates', 'test', 'tests', 'tmp', 'tools', 'usr', 'var', 'vendor',
]);
const fileSuffix = /\.(?:mdx?|rst|adoc|txt|ya?ml|toml|jsonl?|ini|log|csv|pdf|svg|png|jpe?g|webp|[cm]?js|[cm]?tsx?|jsx|py|sh|ps1|exe|git)$/i;

function textAttributions(visible, ownName, linked) {
  const found = new Map();
  const textOnly = visible
    .replace(/<(pre|code|script|style)\b[^>]*>[\s\S]*?(?:<\/\1[ \t]*>|$)/gi, '\0')
    .replace(/<\/?[a-z][^>\r\n]{0,512}>/gi, '\0')
    .replace(/!?\[[^\]\r\n]{0,250}\][ \t]*\([^\r\n)]{1,600}\)/g, '\0')
    .replace(/!?\[[^\]\r\n]{0,250}\][ \t]*\[[^\]\r\n]{0,250}\]/g, '\0')
    .replace(/\b[a-z][a-z\d+.-]{1,16}:\/\/[^\s<>()[\]，、。；]{1,1500}/gi, '\0');
  for (const line of textOnly.split(/\r?\n/)) {
    if (/^(?: {4}|\t|[ \t]*>|[ \t]*\$[ \t])/.test(line) ||
      /^[ \t]*(?:npm|pip|cargo|git|go install|docker)(?:[ \t]|$)/i.test(line) ||
      shellInstruction.test(line) || exampleLine.test(line)) continue;
    for (const match of line.matchAll(sourceAttribution)) {
      if (negatedAttribution.test(line.slice(Math.max(0, match.index - 30), match.index))) continue;
      const name = match[1].replace(/\.+$/, '');
      if (!repositoryName(name)) continue;
      const id = name.toLowerCase();
      const [owner, project] = id.split('/');
      if (id === ownName.toLowerCase() || linked.has(id) || pathPrefixes.has(owner) ||
        fileSuffix.test(project) || (/^\d+$/.test(owner) && /^\d+$/.test(project))) continue;
      if (!found.has(id)) found.set(id, name);
    }
  }
  return referenceList(found);
}

function encodedName(name) {
  return name.split('/').map(encodeURIComponent).join('/');
}

function referenceState(prior, seeds, restart) {
  assert(Array.isArray(seeds) && seeds.length <= MAX_SEEDS, '公开来源数量超过上限');
  const entries = new Map();
  let usage;
  if (prior != null) {
    const checkpoint = prior.checkpoint;
    assert(prior.schema === 1 && prior.lane === 'references' &&
      Array.isArray(checkpoint?.entries) && checkpoint.entries.length <= MAX_SEEDS,
    '引用快照无效');
    usage = checkpoint.retryAt;
    for (const row of checkpoint.entries) {
      const seed = parseSeed(row?.key);
      assert(!entries.has(seed.key) && typeof row.pending === 'boolean', '引用断点无效');
      const saved = { seed, pending: restart || row.pending };
      if (row.id != null) {
        assert(integer(row.id, 1) && repositoryName(row.name), '引用断点缺少仓库身份');
        Object.assign(saved, { id: row.id, name: row.name,
          ready: !restart && row.pending && row.ready === true });
      }
      if (row.revision != null) {
        assert(typeof row.revision === 'string' && SHA.test(row.revision) &&
          Array.isArray(row.targets) && row.targets.length <= MAX_TARGETS &&
          row.targets.every(repositoryName) && typeof row.truncated === 'boolean',
        '引用断点中的观察记录无效');
        Object.assign(saved, { revision: row.revision, targets: [...row.targets], truncated: row.truncated });
      }
      entries.set(seed.key, saved);
    }
  }
  for (const value of (prior == null && seeds.length === 0 ? defaultReferenceSeeds : seeds)) {
    const seed = parseSeed(value);
    const existing = entries.get(seed.key);
    if (existing) existing.pending = true;
    else entries.set(seed.key, { seed, pending: true });
  }
  assert(entries.size <= MAX_SEEDS, '本次跟踪来源已满，请另开引用快照');
  return { entries, retryAt: usage };
}

async function sourceDocument(seed, name, budget) {
  const route = '/repos/' + encodedName(name);
  const home = 'https://github.com/' + name;
  if (seed.kind === 'issue') {
    const data = await get(route + '/issues/' + seed.issue, budget);
    assert(data?.number === seed.issue && (data.body == null || typeof data.body === 'string'),
      '议题原文无效');
    const body = data.body ?? '';
    return { body, source: home + (data.pull_request ? '/pull/' : '/issues/') + seed.issue,
      revision: createHash('sha256').update(body).digest('hex') };
  }
  const data = await get(route + (seed.kind === 'readme' ? '/readme' :
    '/contents/' + seed.path.split('/').map(encodeURIComponent).join('/')), budget);
  assert(data?.type === 'file' && data.encoding === 'base64' &&
    typeof data.content === 'string' && typeof data.sha === 'string' && SHA.test(data.sha) &&
    typeof data.html_url === 'string' && data.html_url.startsWith(home + '/blob/'),
  '公开文档无可复查的正文');
  const url = new URL(data.html_url);
  assert(!url.search && !url.hash && !/[\s\\]/.test(data.html_url), '公开文档链接无效');
  const encoded = data.content.replace(/\r?\n/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  assert(bytes.toString('base64') === encoded, '公开文档内容编码不完整');
  const revision = createHash(data.sha.length === 40 ? 'sha1' : 'sha256')
    .update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert(revision === data.sha.toLowerCase(), '公开文档内容与来源摘要不匹配');
  return { body: bytes.toString('utf8'), source: url.href, revision };
}

function serializeEntry(entry) {
  const { seed, pending, id, name, ready, revision, targets, truncated } = entry;
  return { key: seed.key, pending, ...(id != null && { id, name, ...(ready && { ready }) }),
    ...(revision && { revision, targets, truncated }) };
}

export async function discoverReferences({
  seeds = [], prior, restart = false, maxRequests = 4, request = fetch, now = Date.now(),
} = {}) {
  const state = referenceState(prior, seeds, restart);
  const budget = makeBudget(request, maxRequests, now, state.retryAt);
  const references = [], textOnly = [], unavailable = [], sources = [];
  for (const entry of state.entries.values()) {
    if (!budget.left || budget.retryAt) break;
    if (!entry.pending) continue;
    const { seed } = entry;
    try {
      // Check visibility and canonical spelling before making a content request.
      // A known numeric ID allows a later refresh to follow repo renames.
      let name = entry.name;
      if (!entry.ready) {
        const endpoint = entry.id != null ? '/repositories/' + entry.id : '/repos/' + encodedName(seed.name);
        const observed = repo(await get(endpoint, budget));
        assert(entry.id == null || entry.id === observed.id, '仓库身份发生冲突');
        entry.id = observed.id;
        entry.name = observed.name;
        entry.ready = true;
        name = observed.name;
      }
      if (!budget.left || budget.retryAt) break;
      const { body, source, revision } = await sourceDocument(seed, name, budget);
      const visible = visibleReferenceText(body);
      const linked = linkedRepositories(visible, name);
      const { targets, truncated } = referenceList(linked);
      const mentions = textAttributions(visible, name, linked);
      const before = new Set(entry.targets?.map(target => target.toLowerCase()));
      const present = new Set(targets.map(target => target.toLowerCase()));
      const evidence = { parentId: entry.id, parent: name, source, seed: seed.key, revision };
      sources.push({ ...evidence,
        change: entry.revision === revision ? 'unchanged' : entry.revision ? 'changed' : 'new',
        candidates: targets.length, truncated, ...(mentions.truncated && { mentionsTruncated: true }) });
      for (const target of targets) references.push({ ...evidence, target, status: 'unverified',
        change: before.has(target.toLowerCase()) ? 'retained' : 'new' });
      for (const target of mentions.targets) textOnly.push({ ...evidence, target, status: 'text-only' });
      if (!truncated && !entry.truncated) {
        for (const target of entry.targets ?? []) {
          if (!present.has(target.toLowerCase())) references.push({ parentId: entry.id, parent: name,
            target, source, seed: seed.key, revision, status: 'unverified', change: 'absent' });
        }
      }
      Object.assign(entry, { pending: false, ready: false, revision, targets, truncated });
    } catch (error) {
      if (error.status === 404 || !error.status) entry.ready = false;
      unavailable.push({ seed: seed.key, ...fault(error) });
    }
  }
  const entries = [...state.entries.values()];
  // Try uncovered sources first on resume when a failing source consumed budget.
  const attempted = new Set(unavailable.map(item => item.seed));
  const order = [...entries.filter(entry => !attempted.has(entry.seed.key)),
    ...entries.filter(entry => attempted.has(entry.seed.key))];
  const pending = entries.filter(entry => entry.pending).length;
  const alreadyLinked = new Set(entries.flatMap(entry => entry.targets ?? [])
    .map(name => name.toLowerCase()));
  return { schema: 1, lane: 'references', checked: new Date(now).toISOString(),
    repositories: [], references, mentions: textOnly.filter(item => !alreadyLinked.has(item.target.toLowerCase())),
    sources, unavailable, requests: budget.used,
    coverage: { pending, tracked: entries.length, basis: 'explicit-seeds', complete: pending === 0 },
    checkpoint: { entries: order.map(serializeEntry), retryAt: budget.retryAt } };
}
