import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createContext } from '../src/db.mjs';

export const fixturePrefix = '.goalos-test-';
export const scope = 'sample/task';

export function createFixture(t, { engines = {}, lang } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), fixturePrefix));
  const projectRoot = path.join(root, 'sample');
  const configPath = path.join(root, 'config.json');
  let ctx;

  t.after(() => {
    try {
      ctx?.close();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  });

  mkdirSync(projectRoot);
  writeFileSync(configPath, JSON.stringify({
    lang,
    workspaceRoot: '.',
    runtimeRoot: 'runtime',
    projects: {
      sample: {
        root: 'sample',
        docs: 'sample/docs.md',
        playbook: 'sample/playbook.md',
        workerRules: 'sample/worker-rules.md',
        allowedCwds: ['sample'],
      },
    },
    engines,
    gpuLocks: ['shared'],
    ui: { port: 0 },
  }));

  return {
    root,
    projectRoot,
    configPath,
    openContext() {
      ctx ??= createContext(configPath);
      return ctx;
    },
    closeContext() {
      ctx?.close();
      ctx = undefined;
    },
  };
}

export const lesson = {
  pattern: 'Wait for the completion receipt',
  when_it_happens: 'A worker is finishing a task',
  bad_example: 'Assume dispatch means completion',
  good_example: 'Read the completion receipt',
  check_how: 'Check the board for the worker ID',
  scope_limit: 'Applies to dispatched work',
  evidence_path: 'notes/receipt.md',
};
