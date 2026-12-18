import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findWorkspaceItem } from '../src/workspace.mjs';
import { readHandoff } from '../src/handoff.mjs';
import { createFixture } from './fixtures.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

test('authorized layout resolves one exact release independently of revision order and rejects changed proof', t => {
  const fixture = createFixture(t);
  const ctx = fixture.openContext();
  const parent = path.join(fixture.projectRoot, 'docs', 'tasks', 'layout-probe');
  const other = path.join(path.dirname(parent), 'legacy');
  mkdirSync(other, { recursive: true });
  writeFileSync(path.join(other, 'CURRENT.md'), 'legacy');
  const put = (rel, text) => {
    const file = path.join(parent, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const official = '交付/正式/report--amber.md';
  const active = '实验/进行中/report--r999.md';
  const history = '历史/已替代/report--draft.md';
  const draft = 'A historical draft';
  const final = 'Plain text of the final report';
  put('CURRENT.md', 'Registered current entry');
  put(official, final);
  put(active, 'An unaccepted replacement');
  put(history, draft);
  put('缓存/replay.bin', 'cache');
  const { scope } = findWorkspaceItem(ctx.config, 'layout-probe');
  const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
  const receipt = {
    scope, path: official, work: 'report', revision: 'amber', sha256: digest(final),
    acceptance_ref: 'signed local verdict',
    delivery: { state: 'sent', ref: 'existing transport receipt', audience: 'Owner review' },
  };
  const pin = (proof, override) => {
    const json = JSON.stringify(proof);
    put('证据/交付回执.json', json);
    config.boardRoutes = [{ taskDirectory: parent, workspaceLayout: 'v1', workspaceReceiptSha256: override ?? digest(json) }];
    writeFileSync(fixture.configPath, JSON.stringify(config));
  };

  assert.equal(readHandoff(ctx, { scope }).workspace_layout, undefined);
  pin(receipt);
  const lookup = () => readHandoff(ctx, { scope }).workspace_layout;
  assert.equal(lookup().official.delivery.state, 'sent');
  assert.equal(lookup().official.path, official);
  assert.deepEqual(lookup().files.filter(x => x.path === active).map(x => x.status), ['active']);
  assert.equal(readHandoff(ctx, { scope, document: official }).text, final);
  assert.equal(readHandoff(ctx, { scope, document: history }).text, draft);
  assert.throws(() => readHandoff(ctx, { scope, document: '缓存/replay.bin' }), /Unknown task document/);
  assert.throws(() => readHandoff(ctx, { scope, document: '证据/交付回执.json' }), /Unknown task document/);
  assert.equal(readHandoff(ctx, { keyword: 'legacy' }).workspace_layout, undefined);
  assert.equal(readHandoff(ctx, { scope, document: 'CURRENT.md' }).text, 'Registered current entry');

  put('交付/正式/report--r1000.md', 'ambiguous');
  assert.equal(lookup().official.reason, 'multiple_official_entries');
  assert.throws(() => readHandoff(ctx, { scope, document: official }), /multiple_official_entries/);
  renameSync(path.join(parent, '交付/正式/report--r1000.md'), path.join(parent, '实验/进行中/report--r1000.md'));
  pin({ ...receipt, scope: 'wrong/scope' });
  assert.equal(lookup().official.reason, 'receipt_identity_mismatch');
  pin({ ...receipt, revision: 'draft' });
  assert.equal(lookup().official.reason, 'receipt_identity_mismatch');
  pin({ ...receipt, delivery: { state: 'sent' } });
  assert.equal(lookup().official.reason, 'invalid_delivery_receipt');
  pin({ ...receipt, delivery: { state: 'not_sent' } });
  assert.equal(lookup().official.delivery.state, 'not_sent');
  pin(receipt, '0'.repeat(64));
  assert.equal(lookup().official.reason, 'receipt_changed');
  pin(receipt);
  put(official, 'Bytes changed after the original approval');
  assert.equal(lookup().official.reason, 'artifact_changed');
  assert.throws(() => readHandoff(ctx, { scope, document: official }), /artifact_changed/);
  config.boardRoutes = [];
  writeFileSync(fixture.configPath, JSON.stringify(config));
  assert.equal(readHandoff(ctx, { scope }).workspace_layout, undefined);
  assert.throws(() => readHandoff(ctx, { scope, document: official }), /Unknown task document/);
});
