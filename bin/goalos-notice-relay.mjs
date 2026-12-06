#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createNoticeRelay } from '../src/github-notice-relay.mjs';

try {
  const configFile = path.resolve(process.argv[2]);
  const config = JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535 || !config.database) {
    throw new Error('Relay requires a port and an independent SQLite path.');
  }
  const server = createNoticeRelay({ config, databasePath: path.resolve(path.dirname(configFile), config.database) });
  server.on('error', () => {
    console.error('Notice relay could not listen.');
    process.exitCode = 1;
  });
  server.listen(config.port, '127.0.0.1', () => {
    console.log(JSON.stringify({ state: 'online', port: server.address().port }));
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { server.close(); server.closeAllConnections(); });
  }
} catch {
  console.error('Notice relay configuration or database could not be loaded.');
  process.exitCode = 1;
}
