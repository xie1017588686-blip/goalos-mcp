// Compare two trusted checkouts using disposable runtimes. Only a local stdin
// recorder runs as the worker. Never execute the input assignments.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const [baseline, dataset] = process.argv.slice(2);
if (!baseline || !dataset) throw new Error('Expected baseline checkout and JSON dataset');
const { lessons, tasks } = JSON.parse(readFileSync(dataset, 'utf8'));
const scope = 'replay/probe';

async function replay(root) {
  const { createContext } = await import(new URL('src/db.mjs', root));
  const { dispatchWorker } = await import(new URL('src/runner.mjs', root));
  const { recordLearning, selectInjectedLearnings } = await import(new URL('src/learning.mjs', root));
  const dir = mkdtempSync(path.join(tmpdir(), 'goalos-replay-'));
  let ctx;
  try {
    const config = path.join(dir, 'config.json');
    const recorder = path.join(dir, 'record.mjs');
    const capture = path.join(dir, 'capture.txt');
    mkdirSync(path.join(dir, 'project'));
    writeFileSync(recorder, "import fs from 'node:fs';fs.writeFileSync(process.argv[2], fs.readFileSync(0));");
    writeFileSync(config, JSON.stringify({
      lang: 'en', workspaceRoot: '.', runtimeRoot: 'runtime',
      autoLearn: { enabled: false }, skills: { useBuiltin: false },
      projects: { replay: { root: 'project', allowedCwds: ['project'] } },
      engines: { capture: { command: process.execPath, argsPrefix: [recorder, capture], mode: 'generic' } },
    }));
    ctx = createContext(config);
    const ids = new Map();
    for (const { key, ...lesson } of lessons) {
      const result = recordLearning(ctx, { ...lesson, scope });
      assert(!result.merged && !ids.has(result.item.id), 'Use noncolliding rows for the shared replay bank');
      ids.set(result.item.id, key);
    }
    const results = [];
    // Rotate the recency order to expose sensitivity to insertion order. All
    // rows have equal write counts. The first rotation also checks real stdin.
    const update = ctx.db.prepare('UPDATE learnings SET updated_at=? WHERE id=?');
    for (let offset = 0; offset < ids.size; ++offset) {
      let n = 0;
      for (const id of ids.keys()) update.run(new Date(1000 * ((n++ + offset) % ids.size)).toISOString(), id);
      for (const { name, prompt, expected, role = 'executor' } of tasks) {
        const rows = selectInjectedLearnings(ctx, { scope, text: prompt, role });
        const selected = rows.map(r => ids.get(r.id));
        const hits = expected.filter(k => selected.includes(k)).length;
        const result = { name, offset, selected, hits, wanted: expected.length };
        if (offset === 0) {
          rmSync(capture, { force: true });
          const worker = dispatchWorker(ctx, { scope, role, engine: 'capture', prompt });
          for (let i = 0; i < 500 && ctx.activeProcesses.size; i++) await delay(10);
          const state = ctx.db.prepare('SELECT * FROM workers WHERE worker_id=?').get(worker.worker_id);
          assert.equal(state.exit_code, 0);
          const input = readFileSync(capture, 'utf8');
          assert(input.endsWith(prompt.trim() + '\n'));
          const block = input.split('--- Task ---')[0].match(/--- Verified Lessons ---[\s\S]*?--- End Verified Lessons ---/)?.[0] ?? '';
          assert.equal(block.split('\n').filter(l => l.startsWith('- [')).length, rows.length);
          for (const row of rows) assert(block.includes(row.pattern));
          if (state.prompt_lessons) assert.deepEqual(JSON.parse(state.prompt_lessons).map(i => i.id), rows.map(r => r.id));
          result.chars = block.length;
        }
        results.push(result);
      }
    }
    return results;
  } finally {
    ctx?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const before = await replay(pathToFileURL(path.resolve(baseline) + path.sep));
const after = await replay(new URL('../', import.meta.url));
console.log(JSON.stringify({ before, after }));
