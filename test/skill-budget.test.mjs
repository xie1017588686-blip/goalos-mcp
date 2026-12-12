import assert from 'node:assert/strict';
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveControllerContext, resolveRoleSkills } from '../src/skills.mjs';
import { createFixture } from './fixtures.mjs';

function rule(root, name, text) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

test('worker text counts separators and truncation markers without splitting UTF-8', t => {
  const { root } = createFixture(t);
  const first = rule(root, 'first.md', 'a'.repeat(6138));
  const second = rule(root, 'second.md', '🌱');
  const third = rule(root, 'third.md', 'Last rule.');
  const config = { skills: { useBuiltin: false, extraPaths: [first, second, third] } };
  const exact = resolveRoleSkills(config);
  assert.equal(exact.text, 'a'.repeat(6138) + '\n\n🌱');
  assert.equal(Buffer.byteLength(exact.text), 6144);
  assert.deepEqual(exact.sources.map(source => !!source.truncated), [false, false, true]);

  writeFileSync(first, 'First');
  const mixed = '界🌱'.repeat(1000);
  writeFileSync(second, mixed);
  const clipped = resolveRoleSkills(config);
  assert.equal(clipped.text, 'First\n\n' + '界🌱'.repeat(876) + '\n...');
  assert.ok(Buffer.byteLength(clipped.text) <= 6144);
  assert.deepEqual(clipped.sources.map(source => !!source.truncated), [false, true, true]);
});

test('controller rules share the byte budget without repeating the built-in skill or losing project rules', t => {
  const { root, projectRoot } = createFixture(t);
  const shared = rule(root, 'shared/controller.md', '🌱界'.repeat(90000));
  rule(projectRoot, 'local.md', '\uFEFF---\nname: example\n---\nKeep originals.');
  rule(projectRoot, '.goalos/skills/controller.md', 'Check the output.');
  const config = { skills: {
    extraPaths: [path.dirname(shared), shared],
    byProject: { sample: { all: 'local.md', controller: 'local.md' } },
  } };
  const { sources, rules } = resolveControllerContext(config, { projectName: 'sample', projectDir: projectRoot });
  assert.deepEqual(sources.map(s => s.tier), ['builtin', 'external', 'project', 'project']);
  assert.deepEqual(rules.map(r => r.label), sources.slice(1).map(s => s.label));
  assert.ok(sources.every(s => s.path && !('text' in s)));
  assert.ok(rules.every(r => !('path' in r)));
  assert.equal(sources[1].truncated, true);
  assert.equal(rules[0].truncated, true);
  assert.match(rules[0].text, /^(?:🌱界)+🌱?\n\.\.\.$/u);
  assert.deepEqual(rules.slice(1).map(r => r.text), ['Keep originals.', 'Check the output.']);
  assert.ok(Buffer.byteLength(rules.map(r => r.text).join('\n\n')) <= 6144);
});

test('configured private rules stay separate from automatic project discovery', t => {
  const { root, projectRoot } = createFixture(t);
  const external = rule(root, 'external.md', 'Shared.');
  const selected = rule(root, 'selected.md', 'Selected.');
  rule(projectRoot, 'skills/goalos-controller/SKILL.md', 'Project.');
  const config = { workspaceRoot: projectRoot, skills: {
    useBuiltin: false, extraPaths: [external], byProject: { sample: { controller: selected } },
  } };
  const options = { projectId: 'sample', projectDir: projectRoot };
  const full = resolveControllerContext(config, options);
  assert.deepEqual(full.rules.map(r => r.text), ['Shared.', 'Selected.', 'Project.']);
  assert.ok(full.rules.every(r => !r.label.includes(root)));
  const local = resolveControllerContext(config, { ...options, includeConfigured: false });
  assert.deepEqual(local.rules, [{ tier: 'project', label: 'skills/goalos-controller/SKILL.md', text: 'Project.' }]);
  assert.equal(local.sources.length, 1);
});

test('controller rules reject linked directories, hard links and blocked path components', t => {
  const { root, projectRoot } = createFixture(t);
  rule(root, 'other/goalos-controller/SKILL.md', 'Outside the project.');
  const linked = path.join(projectRoot, '.goalos');
  symlinkSync(path.join(root, 'other'), path.join(projectRoot, 'skills'), 'junction');
  mkdirSync(path.join(linked, 'skills'), { recursive: true });
  linkSync(rule(root, 'unrelated.md', 'Unrelated.'), path.join(linked, 'skills/controller.md'));
  const blocked = rule(root, 'credentials/controller.md', 'Blocked.');
  const config = { skills: { useBuiltin: false, extraPaths: [blocked] } };
  assert.deepEqual(resolveControllerContext(config, { projectDir: projectRoot }), { sources: [], rules: [] });
});

test('a skipped oversized header still points to the right configured source', t => {
  const { projectRoot } = createFixture(t);
  rule(projectRoot, 'first.md', '---\nheader: ' + 'x'.repeat(530000) + '\n---\nCheck details.');
  rule(projectRoot, 'second.md', 'Read both rules.');
  const config = { skills: { useBuiltin: false, byProject: { sample: ['first.md', 'second.md'] } } };
  const { sources, rules } = resolveControllerContext(config, { projectDir: projectRoot, projectId: 'sample' });
  assert.equal(sources.length, 2);
  assert.equal(sources[0].truncated, true);
  assert.notEqual(sources[0].label, sources[1].label);
  assert.deepEqual(rules, [{ tier: 'project', label: sources[1].label, text: 'Read both rules.' }]);
});
