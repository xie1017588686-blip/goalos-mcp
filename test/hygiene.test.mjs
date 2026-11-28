import assert from 'node:assert/strict';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixturePrefix } from './fixtures.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const testRoot = path.join(repoRoot, 'test');
// Release-specific names stay outside the public source tree.
const forbiddenStrings = [
  repoRoot.replaceAll('\\', '/').replace(/\/$/, ''),
  ...(process.env.GOALOS_PRIVATE_MARKERS ?? '').split('|').filter(Boolean),
].map(value => value.replaceAll('\\', '/').toLowerCase());

test('package has zero runtime dependencies', () => {
  const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.dependencies ?? {}, {});
  assert.deepEqual(manifest.optionalDependencies ?? {}, {});
  assert.deepEqual(manifest.peerDependencies ?? {}, {});
});

function containsPrivateText(bytes) {
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(bytes);
  } else {
    text = bytes.toString('utf8');
  }
  const normalized = text.replaceAll('\\', '/').toLowerCase();
  return forbiddenStrings.some(value => normalized.includes(value));
}

function scanRepository(waitForFixtures) {
  const matches = [];
  let fixturesPresent = false;

  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (waitForFixtures && directory === testRoot && entry.name.startsWith(fixturePrefix)) {
          fixturesPresent = true;
          continue;
        }
        visit(target);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const bytes = entry.isSymbolicLink() ? readlinkSync(target, { encoding: 'buffer' }) : readFileSync(target);
        if (containsPrivateText(bytes)) matches.push(path.relative(repoRoot, target));
      }
    }
  }

  visit(repoRoot);
  return { matches: matches.sort(), fixturesPresent };
}

test('every non-.git file is free of private local paths, project names, and usernames', async () => {
  const deadline = Date.now() + 10000;
  // Parallel suites can hold SQLite locks until their temporary directories are removed.
  while (true) {
    const { matches, fixturesPresent } = scanRepository(Date.now() < deadline);
    assert.deepEqual(matches, [], 'Private text found in repository files');
    if (!fixturesPresent) return;
    await delay(50);
  }
});
