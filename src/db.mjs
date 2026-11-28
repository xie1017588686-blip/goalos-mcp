import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureRuntimeLayout, loadConfig } from './config.mjs';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS board_route_init (scope TEXT, seat TEXT, PRIMARY KEY(scope,seat));
CREATE TABLE IF NOT EXISTS board_delivery (scope TEXT, seat TEXT, hash TEXT, state TEXT, worker_id TEXT,
  PRIMARY KEY(scope,seat,hash));
CREATE TABLE IF NOT EXISTS member_runtime (
  scope TEXT NOT NULL, actor_id TEXT NOT NULL, model TEXT, effort TEXT, assignment TEXT,
  PRIMARY KEY(scope,actor_id)
);
CREATE TABLE IF NOT EXISTS watch_service (
  id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, pid INTEGER NOT NULL,
  state TEXT NOT NULL, tick INTEGER NOT NULL, error TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS controllers (
  scope TEXT PRIMARY KEY,
  controller_id TEXT NOT NULL,
  engine TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  claimed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS park_notes (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  controller_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_park_notes_scope ON park_notes(scope, created_at DESC);

CREATE TABLE IF NOT EXISTS artifacts (
  artifact_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  worker_id TEXT,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT,
  caption TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_scope ON artifacts(scope, created_at DESC);

CREATE TABLE IF NOT EXISTS board_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  sender TEXT NOT NULL,
  sender_role TEXT NOT NULL DEFAULT 'controller',
  kind TEXT NOT NULL DEFAULT 'note',
  text TEXT NOT NULL,
  artifact_id TEXT REFERENCES artifacts(artifact_id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_scope_seq ON board_messages(scope, seq);

CREATE TABLE IF NOT EXISTS workers (
  worker_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  name TEXT NOT NULL,
  engine TEXT NOT NULL,
  cwd TEXT NOT NULL,
  session_id TEXT,
  gpu_lock TEXT,
  status TEXT NOT NULL,
  pid INTEGER,
  log_path TEXT NOT NULL,
  prompt_preview TEXT NOT NULL DEFAULT '',
  exit_code INTEGER,
  error_message TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workers_scope ON workers(scope, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workers_status ON workers(status, gpu_lock);

CREATE TABLE IF NOT EXISTS learnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  role TEXT NOT NULL,
  pattern TEXT NOT NULL,
  when_it_happens TEXT NOT NULL,
  bad_example TEXT NOT NULL,
  good_example TEXT NOT NULL,
  check_how TEXT NOT NULL,
  scope_limit TEXT NOT NULL,
  evidence_path TEXT NOT NULL,
  verified_status TEXT NOT NULL DEFAULT 'unverified',
  hit_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  UNIQUE(project, role, pattern)
);
CREATE INDEX IF NOT EXISTS idx_learnings_project ON learnings(project, role, updated_at DESC);
`;

export function openDb(config) {
  ensureRuntimeLayout(config);
  const dbPath = path.join(config.runtimeRoot, 'state', 'workbench.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);
  return db;
}

export function createContext(explicitConfigPath) {
  const config = loadConfig(explicitConfigPath);
  const db = openDb(config);
  return {
    config,
    db,
    activeProcesses: new Map(),
    gpuQueues: new Map(),
    close() {
      db.close();
    },
  };
}
