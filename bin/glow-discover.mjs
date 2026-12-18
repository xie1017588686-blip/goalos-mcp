import path from 'node:path';
import { open, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  defaultReferenceSeeds, discoverReferences, discoverRepositories, discoveryTopics,
} from '../src/glow/discover.mjs';

const MAX_SNAPSHOT = 16 * 1024 * 1024;
const localPath = value => !/^[\\/]{2}|^\\\?\\|[\u0000-\u001f]/.test(value);
const prohibitedLocation = /(?:^|[\\/])(?:auth(?:\.json)?|credentials?|密钥|secrets?|tokens?|\.env|login data|cookies?|user data)(?:[\\/]|$)/i;

async function loadSnapshot(filename) {
  const message = '--resume 需要本工具生成的本地 JSON 快照（最多 16 MiB）';
  try {
    if (!localPath(filename) || path.extname(filename).toLowerCase() !== '.json' ||
      prohibitedLocation.test(filename)) throw new Error(message);
    const resolved = await realpath(path.resolve(filename));
    if (!localPath(resolved) || prohibitedLocation.test(resolved)) throw new Error(message);
    const file = await open(resolved, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SNAPSHOT) throw new Error(message);
      const buffer = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw new Error(message);
      return JSON.parse(buffer.subarray(0, offset).toString('utf8').replace(/^\uFEFF/, ''));
    } finally {
      await file.close();
    }
  } catch {
    throw new Error(message);
  }
}

export const discoveryUsage = Object.freeze({
  search: 'node bin/glow-discover.mjs --public --topic agents [--resume previous.json]',
  references: 'node bin/glow-discover.mjs --public --lane references [--seed owner/repo#123] [--resume previous.json]',
  options: '--requests 1..8 限制本次网络请求数，默认 4。--restart 从第一段重新查或复查已有来源，保留已知身份。',
  topics: discoveryTopics,
  seedExamples: defaultReferenceSeeds,
});

export async function discoveryMain(rawArgs, request = fetch) {
  const { values } = parseArgs({
    args: rawArgs,
    options: {
      public: { type: 'boolean' }, help: { type: 'boolean' },
      lane: { type: 'string' }, topic: { type: 'string' },
      resume: { type: 'string' }, seed: { type: 'string', multiple: true },
      requests: { type: 'string' }, restart: { type: 'boolean' },
    },
  });
  if (values.help || !values.public) return discoveryUsage;
  const prior = values.resume == null ? undefined : await loadSnapshot(values.resume);
  const lane = values.lane ?? prior?.lane ?? 'search';
  if (!['search', 'references'].includes(lane)) throw new Error('请选择 search 或 references');
  if (values.requests != null && !/^[1-8]$/.test(values.requests)) {
    throw new Error('--requests 须为 1 至 8');
  }
  if (values.restart && prior == null) throw new Error('--restart 需要 --resume');
  const shared = { prior, restart: values.restart,
    maxRequests: values.requests == null ? undefined : Number(values.requests), request };
  if (lane === 'references') {
    if (values.topic != null) throw new Error('引用发现使用 --seed');
    return discoverReferences({ ...shared, seeds: values.seed });
  }
  if (values.seed?.length) throw new Error('追加来源请同时选 --lane references');
  return discoverRepositories({ ...shared, topic: values.topic ?? prior?.topic });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const report = await discoveryMain(process.argv.slice(2));
    console.log(JSON.stringify(report));
    if (report.unavailable?.length && report.coverage?.complete !== true) process.exitCode = 2;
  } catch (error) {
    console.error('GlowOS · ' + error.message);
    process.exitCode = 1;
  }
}
