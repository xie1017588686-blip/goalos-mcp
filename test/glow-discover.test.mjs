import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  discoverReferences, discoverRepositories, referencedRepositories,
} from '../src/glow/discover.mjs';
import { discoveryMain } from '../bin/glow-discover.mjs';

const NOW = Date.UTC(2026, 11, 16);
const LARGE = 2_000_000_000;
const RESP = (payload, status = 200, headers = {}) =>
  Response.json(payload, { status, headers });
const repo = (id, name = 'actual/repo-' + id, stars = 1000) =>
  ({ id, full_name: name, private: false, stargazers_count: stars });
const search = (items, total = items.length, incomplete = false) =>
  RESP({ items, total_count: total, incomplete_results: incomplete });
const firstHundred = Array.from({ length: 100 }, (_, index) => repo(index + 1, undefined, 1000 - index));

function api(routes) {
  const hits = [];
  return { hits, request: async (url, options) => {
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal('authorization' in options.headers, false);
    hits.push(url);
    assert.ok(hits.length <= routes.length, 'unexpected network call');
    return routes[hits.length - 1](url);
  } };
}

test('local usage reads neither a snapshot nor the network', async () => {
  const mock = api([]);
  const usage = await discoveryMain(['--resume', '/missing.json'], mock.request);
  assert.deepEqual(usage.topics, ['agents', 'research', 'marketing']);
  assert.equal(mock.hits.length, 0);
  await assert.rejects(discoveryMain(['--public', '--topic', 'invented query'], mock.request), /agents/);
  await assert.rejects(discoveryMain(['--public', '--seed', 'owner/repo'], mock.request), /引用发现|references/);
  assert.equal(mock.hits.length, 0);
});

test('search first page remains useful and a larger scan partitions the API result cap', async () => {
  const mock = api([url => {
    assert.equal(url.pathname, '/search/repositories');
    assert.equal(url.searchParams.get('q'), 'topic:ai-agent is:public archived:false stars:0..*');
    assert.equal(url.searchParams.get('sort'), 'stars');
    assert.equal(url.searchParams.get('order'), 'desc');
    assert.equal(url.searchParams.get('per_page'), '100');
    return search(firstHundred, 4421);
  }]);
  const initial = await discoverRepositories({ request: mock.request, maxRequests: 1, now: NOW });
  assert.equal(initial.repositories.length, 100);
  assert.equal(initial.repositories[0].stars, 1000);
  assert.equal(initial.coverage.pending, 2);
  assert.deepEqual(initial.checkpoint.pending, [
    { lo: 902, hi: LARGE, page: 1 }, { lo: 0, hi: 901, page: 1 },
  ]);
  const follow = api([url => {
    assert.match(url.searchParams.get('q'), /stars:902\.\.\*$/);
    return search(firstHundred.slice(0, 99));
  }, url => {
    assert.match(url.searchParams.get('q'), /stars:0\.\.901$/);
    return search([firstHundred[99], repo(101, 'small/find', 900)]);
  }]);
  const next = await discoverRepositories({ prior: initial, request: follow.request, now: NOW });
  assert.deepEqual(next.repositories.map(row => row.name), ['small/find']);
  assert.equal(next.coverage.complete, true);
  assert.equal(next.coverage.seen, 101);
});

test('paging resumes with a stable ID even when the same repository is renamed', async () => {
  const mock = api([() => search(firstHundred, 101)]);
  const initial = await discoverRepositories({ topic: 'marketing', request: mock.request,
    maxRequests: 1, now: NOW });
  const follow = api([url => {
    assert.equal(url.searchParams.get('q'), 'topic:marketing is:public archived:false stars:0..*');
    assert.equal(url.searchParams.get('page'), '2');
    return search([repo(2, 'moved/current-name', 900)], 101);
  }]);
  const next = await discoverRepositories({ topic: 'marketing', prior: initial,
    request: follow.request, now: NOW });
  assert.deepEqual(next.repositories, [{
    id: 2, name: 'moved/current-name', stars: 900, url: 'https://github.com/moved/current-name',
    change: 'renamed', previousName: 'actual/repo-2',
  }]);
  assert.equal(next.coverage.seen, 100);
  assert.equal(next.coverage.complete, true);
  const restarted = api([url => {
    assert.equal(url.searchParams.get('page'), '1');
    return search([repo(2, 'moved/current-name', 1500)]);
  }]);
  const later = await discoverRepositories({ topic: 'marketing', prior: next,
    request: restarted.request, restart: true, now: NOW + 3600 });
  assert.deepEqual(later.repositories, []);
  assert.equal(later.coverage.seen, 100);
});

test('an incomplete or unexpectedly short search response leaves its page pending', async () => {
  const pending = api([() => search([], 101, true)]);
  const first = await discoverRepositories({ request: pending.request, now: NOW });
  assert.equal(first.unavailable[0].reason, 'incomplete');
  assert.deepEqual(first.checkpoint.pending, [{ lo: 0, hi: LARGE, page: 1 }]);
  const second = api([() => search([repo(1)], 102)]);
  const retry = await discoverRepositories({ prior: first, request: second.request, now: NOW });
  assert.equal(retry.unavailable[0].reason, 'incomplete-page');
  assert.deepEqual(retry.repositories, []);
  assert.deepEqual(retry.checkpoint.pending, first.checkpoint.pending);
});

test('one exact star tier partitions by date and reads all reachable pages in a dense one-day tie', async () => {
  const today = NOW / 86_400_000;
  const checkpoint = { pending: [{ lo: 15, hi: 15, page: 1 }], seen: [], gaps: [] };
  const prior = { schema: 1, lane: 'search', topic: 'research', checkpoint };
  const pageAt = page => Array.from({ length: 100 },
    (_, index) => repo(100 * (page - 1) + 1 + index, undefined, 15));
  const whole = api([() => search(pageAt(1), 1012)]);
  const split = await discoverRepositories({ topic: 'research', prior,
    request: whole.request, maxRequests: 1, now: NOW });
  const [newer, older] = split.checkpoint.pending;
  assert.equal(newer.from, older.to + 1);
  assert.equal(newer.to, today);
  assert.equal(older.from, 0);
  const oneDay = { ...prior, checkpoint: { ...checkpoint,
    pending: [{ lo: 15, hi: 15, from: today, to: today, page: 8 }] } };
  const remaining = api([8, 9, 10].map(page => url => {
    assert.match(url.searchParams.get('q'), /created:2026-12-16\.\.2026-12-16$/);
    assert.equal(url.searchParams.get('page'), String(page));
    return search(pageAt(page), 1012);
  }));
  const last = await discoverRepositories({ topic: 'research', prior: oneDay,
    request: remaining.request, maxRequests: 4, now: NOW });
  assert.equal(last.requests, 3);
  assert.equal(last.repositories.length, 300);
  assert.equal(last.coverage.gaps, 1);
  assert.equal(last.coverage.complete, false);
  assert.equal(last.unavailable[0].reason, 'search-cap-tie');
});

test('rate-limit headers leave the frontier unchanged until the announced retry point', async () => {
  const mock = api([() => RESP({ message: 'rate limited' }, 429, { 'retry-after': '150' })]);
  const initial = await discoverRepositories({ request: mock.request, now: NOW });
  const retryAt = Date.parse(initial.checkpoint.retryAt);
  assert.equal(retryAt, NOW + 150_000);
  const before = await discoverRepositories({ prior: initial, request: api([]).request, now: NOW + 1000 });
  assert.deepEqual(before.checkpoint, initial.checkpoint);
  assert.equal(before.requests, 0);
  const after = await discoverRepositories({
    prior: before, request: api([() => search([repo(1)])]).request, now: retryAt + 1,
  });
  assert.equal(after.repositories[0].id, 1);
  assert.equal(after.checkpoint.retryAt, null);
});

test('reference parser accepts GitHub outbound repository links and skips examples and navigation', () => {
  const body = [
    '[a](https://github.com/Case/Name)', 'https://github.com/case/name/issues/5',
    '<https://github.com/another/external-project>', '[self](https://github.com/root/seed/blob/main/README.md)',
    '[topic](https://github.com/topics/something)', 'https://github.com.evil.example/bad/repo',
    'https://github.com@evil.example/bad/repo', 'https://evil.example/query?https://github.com/no/repo',
    '<!-- https://github.com/no/comment -->', '![image](https://github.com/no/button)',
    '`https://github.com/no/inline`', '```bash', 'https://github.com/no/fenced', '```',
    'https://github.com/yes/after-fence', '~~~~sample', 'https://github.com/no/tilde', '~~~~',
    'https://github.com/yes/after-tilde', '~~~sample', 'https://github.com/no/unclosed',
  ].join('\n');
  assert.deepEqual(referencedRepositories(body, 'root/seed'), {
    targets: ['another/external-project', 'Case/Name', 'yes/after-fence', 'yes/after-tilde'],
    truncated: false,
  });
});

test('bare attributions remain separate suggestions and never schedule a lookup', async () => {
  const body = [
    'MIT-licensed Codex skill (outside-lab/first-client-finder, 128★/17 forks)',
    '开源项目：other-org/table-repair。', 'See the project root/seed',
    'unrelated docs/README.md or 2026/07 or container/io',
    'the source link [source](https://github.com/third/real)',
    'GitHub https://outside.example/fake/demo',
    'GitHub: `ignore/demo`', '<!-- repository private/hint -->',
    'project third/real', 'example: install as an example foo/command',
    '```', 'repository code/fenced', '```',
  ].join('\n');
  const mock = api([() => RESP(repo(60,'root/seed')), () => RESP({number: 447,body})]);
  const out = await discoverReferences({seeds:['root/seed#447'], request:mock.request, now:NOW});
  assert.deepEqual(out.references.map(i => i.target),['third/real']);
  assert.deepEqual(out.mentions.map(i=>i.target).sort(), ['other-org/table-repair','outside-lab/first-client-finder']);
  assert.ok(out.mentions.every(i=>i.status==='text-only'&&i.source.endsWith('/issues/447')&&i.revision));
  assert.equal(mock.hits.length,2);
});

test('scope of text attribution excludes source paths, examples, commands and markup', async () => {
  const body = [
    'Originally derived from Tiny-Lab/first-order.',
    'Adapted from tiny-lab/FIRST-ORDER, with timestamps added.',
    'The repository is owner-two/other-order.',
    '借鉴自：小组。原始项目：team-three/graph-match。',
    'e.g. repository fake/first',
    '示例。开源项目：fake/second。',
    '    repository fake/indented',
    '<pre>\nrepository fake/html-block\n</pre>',
    '<span aria-label="original repository fake/html-attribute">source</span>',
    'Read [repository fake/label](https://example.org/elsewhere).',
    'Read [repository fake/ref-label][citation].',
    'Use git clone path, then open project fake/instructions.',
    'The tool is not based on fake/contradicted and was never inspired by fake/denial.',
    '不是借鉴自：fake/chinese-denial。',
    'Existing repository docs/Method.md and the archived project 2026/12.',
    'Open the repository other/some/nested/path.',
    'Check repository repo/command.git.',
    'Check repository ftp://fake/from-url.example/something.',
    'Contact our GitHub repository root/seed.',
  ].join('\n');
  const mock = api([() => RESP(repo(60, 'root/seed')), () => RESP({ number: 447, body })]);
  const r = await discoverReferences({ seeds: ['root/seed#447'], request: mock.request, now: NOW });
  assert.deepEqual(r.mentions.map(item => item.target),
    ['owner-two/other-order', 'team-three/graph-match', 'Tiny-Lab/first-order']);
  assert.deepEqual(r.references, []);
  assert.deepEqual(r.checkpoint.entries[0].targets, []);
  assert.equal(r.mentions[0].parentId, 60);
  assert.equal(r.mentions[0].seed, 'root/seed#447');
  const noMore = await discoverReferences({ prior: r, request: api([]).request, now: NOW });
  assert.equal(noMore.requests, 0);
  assert.deepEqual(noMore.mentions, []);
});

test('a direct reference already tracked elsewhere suppresses the matching text-only suggestion', async () => {
  const mock = api([
    () => RESP(repo(60, 'root/seed')),
    () => RESP({ number: 1, body: 'Original project: known/linked. Inspired by small/fresh.' }),
    () => RESP(repo(61, 'other/seed')),
    () => RESP({ number: 2, body: '[canonical source](https://github.com/Known/Linked)' }),
  ]);
  const open = await discoverReferences({ seeds: ['root/seed#1', 'other/seed#2'], request: mock.request, now: NOW });
  assert.deepEqual(open.references.map(item => item.target), ['Known/Linked']);
  assert.deepEqual(open.mentions.map(item => item.target), ['small/fresh']);
  const refresh = api([
    url => {
      assert.equal(url.pathname, '/repositories/60');
      return RESP(repo(60, 'root/seed'));
    },
    () => RESP({ number: 1, body: 'Original project: known/linked. Inspired by small/fresh.' }),
  ]);
  const later = await discoverReferences({ seeds: ['root/seed#1'], prior: open, request: refresh.request, now: NOW });
  assert.deepEqual(later.mentions.map(item => item.target), ['small/fresh']);
  assert.deepEqual(later.references, []);
  assert.equal(later.requests, 2);
});

test('a one-request reference pass resumes at the already checked public seed body', async () => {
  const mock = api([url => {
    assert.equal(url.pathname, '/repos/Root/Seed');
    return RESP(repo(40, 'root/seed'));
  }]);
  const first = await discoverReferences({ seeds: ['Root/Seed#447'], request: mock.request,
    maxRequests: 1, now: NOW });
  assert.equal(first.checkpoint.entries[0].ready, true);
  assert.equal(first.coverage.pending, 1);
  const second = api([url => {
    assert.equal(url.pathname, '/repos/root/seed/issues/447');
    return RESP({ number: 447, body: '[candidate](https://github.com/small/idea)' });
  }]);
  const next = await discoverReferences({ prior: first, request: second.request,
    maxRequests: 1, now: NOW });
  assert.equal(next.coverage.complete, true);
  assert.equal(next.references[0].parentId, 40);
  assert.equal(next.references[0].target, 'small/idea');
  assert.equal(next.references[0].source, 'https://github.com/root/seed/issues/447');
  assert.equal(next.references[0].status, 'unverified');
  assert.equal(next.references[0].change, 'new');
  assert.match(next.references[0].revision, /^[0-9a-f]{64}$/);
  const settle = await discoverReferences({ prior: next, request: api([]).request, now: NOW });
  assert.equal(settle.requests, 0);
});

test('retrying references retains failed evidence and verifies canonical repository renames by ID', async () => {
  const starter = api([() => RESP(repo(40, 'root/seed')), () => RESP({
    number: 447, body: '[candidate](https://github.com/small/idea)',
  })]);
  const first = await discoverReferences({ seeds: ['root/seed#447'], request: starter.request, now: NOW });
  const refresh = api([url => {
    assert.equal(url.pathname, '/repositories/40');
    return RESP(repo(40, 'newroot/seed'));
  }, url => {
    assert.equal(url.pathname, '/repos/newroot/seed/issues/447');
    return RESP({ number: 447, pull_request: {}, body: 'https://github.com/different/idea' });
  }]);
  const next = await discoverReferences({ prior: first, request: refresh.request, restart: true, now: NOW });
  assert.deepEqual(next.references.map(row => [row.target, row.change]),
    [['different/idea', 'new'], ['small/idea', 'absent']]);
  assert.equal(next.references[0].source, 'https://github.com/newroot/seed/pull/447');
  const failed = api([() => RESP({}, 404)]);
  const restart = await discoverReferences({ prior: next, request: failed.request, restart: true, now: NOW });
  assert.deepEqual(restart.checkpoint.entries[0].targets, ['different/idea']);
  assert.equal(restart.coverage.pending, 1);
  assert.equal(restart.unavailable[0].status, 404);
  assert.equal(restart.references.length, 0);
});

test('README and named document references preserve blob provenance with no target requests', async () => {
  const body = 'Research from [another lab](https://github.com/small/lab/releases/latest).';
  const bytes = Buffer.from(body);
  const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  const read = (url, suffix) => {
    assert.ok(url.pathname.endsWith(suffix));
    return RESP({ type: 'file', encoding: 'base64', content: bytes.toString('base64'),
      sha, html_url: 'https://github.com/root/seed/blob/main/' +
      (suffix === '/readme' ? 'README.md' : 'docs/method.md') });
  };
  const mock = api([
    () => RESP(repo(40, 'root/seed')), url => read(url, '/readme'),
    () => RESP(repo(40, 'root/seed')), url => read(url, '/contents/docs/method.md'),
  ]);
  const first = await discoverReferences({ seeds: ['root/seed', 'root/seed:docs/method.md'],
    request: mock.request, now: NOW });
  assert.deepEqual(first.references.map(row => row.target), ['small/lab', 'small/lab']);
  assert.equal(first.sources[1].revision, sha);
  assert.equal(first.sources[1].source, 'https://github.com/root/seed/blob/main/docs/method.md');
  assert.equal(first.requests, 4);
});

test('a partial or inconsistent blob stops the source, while another checked source can advance', async () => {
  const mock = api([
    () => RESP(repo(40, 'root/seed')),
    () => RESP({ type: 'file', encoding: 'base64', content: 'YQ==', sha: '0'.repeat(40),
      html_url: 'https://github.com/root/seed/blob/main/README.md' }),
    () => RESP(repo(50, 'other/seed')),
    () => RESP({ number: 1, body: 'https://github.com/real/candidate' }),
  ]);
  const r = await discoverReferences({ seeds: ['root/seed', 'other/seed#1'], request: mock.request, now: NOW });
  assert.deepEqual(r.unavailable.map(row => row.seed), ['root/seed']);
  assert.deepEqual(r.references.map(row => row.target), ['real/candidate']);
  assert.equal(r.coverage.pending, 1);
  assert.equal(r.checkpoint.entries.at(-1).key, 'root/seed');
});

test('invalid seeds, forged query fields and private replies do not produce content requests', async () => {
  const noNetwork = api([]);
  for (const bad of ['https://github.com/root/seed', 'root/seed:../../../auth.json',
    'root/seed:docs/auth.md', 'root/seed:docs/%2e%2e/foo.md', 'root/seed:docs/x.md?evil',
    'root/seed@other.test', 'root/seed#0']) {
    await assert.rejects(discoverReferences({ seeds: [bad], request: noNetwork.request, now: NOW }), /来源|文档/);
  }
  await assert.rejects(discoverRepositories({ prior: {
    schema: 1, lane: 'search', topic: 'agents', checkpoint: {
      pending: [{ lo: '1 is:private', hi: LARGE, page: 1 }], gaps: [], seen: [],
    },
  }, request: noNetwork.request, now: NOW }), /断点/);
  const privateRepo = api([() => RESP({ ...repo(40, 'root/seed'), private: true })]);
  const result = await discoverReferences({ seeds: ['root/seed'], request: privateRepo.request, now: NOW });
  assert.equal(result.requests, 1);
  assert.deepEqual(result.sources, []);
  assert.deepEqual(result.references, []);
});

test('a UTF-8 stdout checkpoint can resume the correct search lane and topic through CLI options', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'glow-discover-test-'));
  const file = path.join(folder, '公开快照.json');
  t.after(async () => {
    await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(folder);
  });
  const starter = api([() => search(firstHundred, 101)]);
  const prior = await discoveryMain(['--public', '--topic', 'research', '--requests', '1'], starter.request);
  await writeFile(file, '\uFEFF' + JSON.stringify(prior) + '\n', 'utf8');
  const next = api([url => {
    assert.match(url.searchParams.get('q'), /^topic:deep-research /);
    assert.equal(url.searchParams.get('page'), '2');
    return search([repo(101, 'fresh/read', 800)], 101);
  }]);
  const r = await discoveryMain(['--public', '--resume', file], next.request);
  assert.equal(r.topic, 'research');
  assert.equal(r.repositories[0].name, 'fresh/read');
  assert.equal(r.coverage.complete, true);
});
