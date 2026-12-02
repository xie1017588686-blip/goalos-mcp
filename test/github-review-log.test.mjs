import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { apiRemote, digest, init, poll, validatePolicy } from '../src/github-messaging.mjs';

const createdAt = '2026-12-03T00:00:00.000Z';
const artifact = 'Simulation-only review subject\n';
const review = {
  projectId: 'test-project', id: 'test-continuity', version: 'v1',
  ref: 'fixture:subject/v1', sha256: digest(artifact),
};

function binding(sourceThread, sourceGeneration, pair) {
  return validatePolicy({
    repo: 'example/fixture', branch: 'main', project: 'Test Project', scope: 'test-project/fixture',
    task: 'FIXTURE', sender: 'fixture-reviewer', recipient: 'goalos', intervalSeconds: 10, grants: [],
    inbox: `reviews/${review.projectId}/${review.id}/events.jsonl`,
    outbox: 'messaging/outbox/goalos/FIXTURE', review, sourceThread, sourceGeneration,
    reviewerPublicKey: pair.publicKey.export({ format: 'pem', type: 'spki' }),
  });
}

function envelope(policy, privateKey, sequence, increment = {}, type = 'review_increment') {
  const payload = JSON.stringify({
    project_id: review.projectId, review_id: review.id, task_id: policy.task,
    reviewer: policy.sender, source_thread: policy.sourceThread, source_generation: policy.sourceGeneration,
    event_id: `observation-${sequence}`, sequence, created_at: createdAt,
    artifact_ref: review.ref, artifact_version: review.version, artifact_hash: review.sha256,
    finding: `observation ${sequence}`, decision: 'follow up', evidence_refs: [`${review.ref}#${sequence}`],
    ...increment,
  });
  const message = { schema_version: 1, message_id: `fixture-event-${sequence}`, task_id: policy.task,
    from: policy.sender, to: policy.recipient, type, created_at: createdAt, payload, payload_hash: digest(payload) };
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(message).sort(([a], [b]) => a < b ? -1 : 1)));
  return JSON.stringify({ ...message, signature: sign(null, Buffer.from(canonical), privateKey).toString('base64') });
}

function simulatedGitHub(policy) {
  const snapshots = new Map();
  const receipts = new Map();
  let unavailable = false;
  let blockedCommit;
  const api = async ([url, _method, target], input) => {
    if (url === '--method') {
      if (unavailable) throw Error('fixture network interruption');
      assert.equal(_method, 'PUT');
      const id = target.split('/').at(-1);
      assert.ok(!receipts.has(id));
      receipts.set(id, JSON.parse(input).content);
      return { commit: { sha: `receipt-${id}` } };
    }
    if (url.includes('/contents/')) {
      const id = url.split('/').at(-1).split('?')[0];
      if (!receipts.has(id)) throw Object.assign(Error('fixture missing'), { status: 404 });
      return { content: receipts.get(id) };
    }
    if (url.includes('path='+encodeURIComponent(policy.outbox))) return [{ sha: 'existing-receipt' }];
    if (url.includes('/commits?')) {
      assert.ok(url.includes('path='+encodeURIComponent(policy.inbox)));
      return [...snapshots.keys()].reverse().map(sha => ({ sha }));
    }
    if (url.includes('/commits/')) {
      const sha = url.split('/').at(-1).split('?')[0];
      if (sha === blockedCommit) throw Error('fixture history interrupted');
      return { files: [
        { filename: `${policy.inbox}.unrelated`, status: 'added', sha: 'ignored' },
        { filename: policy.inbox, status: snapshots.get(sha) === null ? 'removed' : 'modified', sha },
      ] };
    }
    const content = Buffer.from(snapshots.get(url.split('/').at(-1)));
    return { size: content.length, encoding: 'base64', content: content.toString('base64') };
  };
  return {
    append: (commit, text) => snapshots.set(commit, text),
    interruptWrites: (state) => { unavailable = state; },
    interruptHistoryAt: (commit) => { blockedCommit = commit; },
    remote: apiRemote(policy, api),
    receipt: (id) => JSON.parse(Buffer.from(receipts.get(`${id}.json`), 'base64')),
    errors: () => [...receipts.values()].map(body=>JSON.parse(Buffer.from(body,'base64')))
      .filter(receipt=>receipt.error_code).map(receipt=>receipt.error_code),
    count: () => receipts.size,
  };
}

test('the review log appends one signed observation at a time and survives a receipt outage', async t => {
  const pair = generateKeyPairSync('ed25519');
  const p = binding('simulation-original-thread', 1, pair);
  const github = simulatedGitHub(p);
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  init(db);
  const first = envelope(p, pair.privateKey, 1);
  const second = envelope(p, pair.privateKey, 2);

  github.append('empty', '');
  github.append('event-one', first+'\n');
  github.interruptWrites(true);
  await assert.rejects(poll(db, p, github.remote), /fixture network interruption/);
  assert.equal(db.prepare('SELECT state FROM gh_transport_messages WHERE message_id=?').get('fixture-event-1').state, 'completed');

  github.interruptWrites(false);
  github.append('event-two', `${first}\n${second}\n`);
  await poll(db, p, github.remote);
  await poll(db, p, github.remote);
  assert.equal(github.count(), 4);
  assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_reviews').get().n, 2);
  const completed = github.receipt('fixture-event-2-completed');
  assert.equal(completed.source_commit, 'event-two');
  assert.equal(completed.sequence, 2);
  assert.equal(completed.event_hash, digest(second));
  assert.equal(completed.artifact_hash, digest(artifact));
  assert.equal(completed.processing_status, 'completed');
  assert.equal(completed.result, 'indexed_for_controller');
});

test('fresh SQLite connection replays a history scan that stopped before the cursor advanced', async t => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'goalos-review-log-'));
  const database = path.join(temporary,'review.sqlite');
  t.after(()=>{ rmSync(database,{force:true}); rmdirSync(temporary); });
  const pair = generateKeyPairSync('ed25519');
  const p = binding('simulation-original-thread', 1, pair);
  const github = simulatedGitHub(p);
  const first = envelope(p, pair.privateKey, 1)+'\n';
  const second = envelope(p, pair.privateKey, 2)+'\n';
  github.append('first', first);
  github.append('second', first+second);
  github.append('third', first+second+envelope(p, pair.privateKey, 3)+'\n');
  github.interruptHistoryAt('third');

  let db = new DatabaseSync(database);
  try {
    init(db);
    await assert.rejects(poll(db,p,github.remote),/fixture history interrupted/);
    assert.equal(github.count(),0);
    assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_reviews').get().n,2);
  } finally { db.close(); }

  github.interruptHistoryAt(undefined);
  db = new DatabaseSync(database);
  try {
    await poll(db,p,github.remote);
    assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_reviews').get().n,3);
    assert.deepEqual(github.errors(),[]);
    assert.equal(github.count(),6);
    assert.equal(github.receipt('fixture-event-1-completed').source_commit,'first');
    assert.equal(github.receipt('fixture-event-3-completed').source_commit,'third');
  } finally { db.close(); }
});

test('a clean reader can verify the artifact and continue after a compact checkpoint', t => {
  const folder = mkdtempSync(path.join(tmpdir(),'goalos-review-resume-'));
  const pair = generateKeyPairSync('ed25519');
  const p = binding('simulation-original-thread',1,pair);
  const docs = {
    'README.md':'Read brief.md and current.md. Verify the artifact. Read events after checkpoint_sequence.\n',
    'brief.md':`Verify the contents of the fixture. Link the evidence.\nartifact_hash: ${review.sha256}\n`,
    'current.md':`artifact_hash: ${review.sha256}\ncheckpoint_sequence: 1\nCheckpoint: observation 1.\n`,
    'events.jsonl':envelope(p,pair.privateKey,1)+'\n'+envelope(p,pair.privateKey,2,{decision:'recheck the new evidence'})+'\n',
  };
  t.after(()=>{
    for(const name of Object.keys(docs))rmSync(path.join(folder,name),{force:true});
    rmdirSync(folder);
  });
  for(const [name,text] of Object.entries(docs))writeFileSync(path.join(folder,name),text,'utf8');
  const reader = `
    import assert from 'node:assert/strict';
    import { createHash } from 'node:crypto';
    import { readFileSync } from 'node:fs';
    const read = name => readFileSync(name,'utf8');
    assert.match(read('README.md'),/Read brief.md and current.md/);
    const brief = read('brief.md');
    const current = read('current.md');
    const sha = createHash('sha256').update(process.argv[1]).digest('hex');
    for(const text of [brief,current])assert.ok(text.includes('artifact_hash: '+sha));
    const checkpoint = Number(current.match(/checkpoint_sequence: (\\d+)/)[1]);
    const events = read('events.jsonl').trimEnd().split('\\n').map(line=>JSON.parse(JSON.parse(line).payload));
    for(const [index,event] of events.entries()) {
      assert.equal(event.sequence,index+1);
      assert.equal(event.artifact_hash,sha);
    }
    assert.ok(events.length>=checkpoint);
    console.log(JSON.stringify(events.slice(checkpoint).map(({sequence,decision})=>({sequence,decision}))));
  `;
  const output=execFileSync(process.execPath,['--input-type=module','-e',reader,'--',artifact],{
    cwd:folder,encoding:'utf8',windowsHide:true,
  });
  assert.deepEqual(JSON.parse(output),[{sequence:2,decision:'recheck the new evidence'}]);
});

test('a rewrite, missing line, wrong thread or executable envelope leaves the accepted prefix intact', async t => {
  const pair = generateKeyPairSync('ed25519');
  const p = binding('simulation-original-thread', 1, pair);
  const github = simulatedGitHub(p);
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  init(db);
  const first = envelope(p, pair.privateKey, 1)+'\n';
  const validNext = envelope(p, pair.privateKey, 2)+'\n';
  github.append('valid-one', first);
  github.append('rewrite', first.replace('follow up','replace'));
  github.append('removed', null);
  github.append('incorrect-sequence', first+envelope(p, pair.privateKey, 3)+'\n');
  github.append('incorrect-thread', first+envelope(p, pair.privateKey, 2,{source_thread:'different'})+'\n');
  github.append('incorrect-generation', first+envelope(p, pair.privateKey, 2,{source_generation:2})+'\n');
  github.append('incorrect-revision', first+envelope(p, pair.privateKey, 2,{artifact_hash:digest('wrong')})+'\n');
  github.append('incorrect-signature', first+envelope(p,generateKeyPairSync('ed25519').privateKey,2)+'\n');
  github.append('executable', first+envelope(p, pair.privateKey, 2,{},'task')+'\n');
  github.append('partial-batch', first+validNext+'{broken}\n');
  await poll(db, p, github.remote);
  assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_reviews').get().n, 1);
  assert.deepEqual(github.errors(), ['review_log_rewritten','review_log_removed','review_sequence_gap',
    'invalid_review','unbound_review_generation','unbound_review_version','unregistered_envelope','unsupported_operation','invalid_json']);

  const replacement = generateKeyPairSync('ed25519');
  const newBinding = binding('simulation-replacement-thread', 2, replacement);
  github.append('replacement', first+envelope(newBinding, replacement.privateKey, 2,{decision:'resume from observation 1'})+'\n');
  await poll(db, newBinding, github.remote);
  assert.equal(db.prepare('SELECT count(*) n FROM gh_transport_reviews').get().n, 2);
  assert.equal(github.receipt('fixture-event-2-completed').sequence, 2);
});
