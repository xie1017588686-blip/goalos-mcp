import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureRuntimeLayout, loadConfig } from './config.mjs';

const LEARNING_SCHEMA = `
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
  scope_level TEXT NOT NULL DEFAULT 'project',
  task_scope TEXT NOT NULL DEFAULT '',
  project_name TEXT NOT NULL DEFAULT '',
  UNIQUE(project, role, pattern, scope_level, task_scope)
);
CREATE INDEX IF NOT EXISTS idx_learnings_project ON learnings(project, role, updated_at DESC);
`;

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
  prompt_lessons TEXT,
  exit_code INTEGER,
  error_message TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workers_scope ON workers(scope, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workers_status ON workers(status, gpu_lock);

CREATE TABLE IF NOT EXISTS controller_return_hosts (
  scope TEXT PRIMARY KEY REFERENCES controllers(scope),
  controller_id TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  host_kind TEXT NOT NULL,
  host_target TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS worker_return_bindings (
  worker_id TEXT PRIMARY KEY REFERENCES workers(worker_id),
  proof_sha256 TEXT NOT NULL UNIQUE,
  source_board TEXT NOT NULL,
  controller_id TEXT,
  host_kind TEXT,
  host_target TEXT
);
CREATE TABLE IF NOT EXISTS worker_returns (
  submission_id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES worker_return_bindings(worker_id),
  board_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivery_state TEXT NOT NULL,
  delivery_detail TEXT,
  received_at TEXT,
  received_by TEXT
);
CREATE TABLE IF NOT EXISTS worker_notice_targets (
  submission_id TEXT PRIMARY KEY REFERENCES worker_returns(submission_id),
  controller_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_returns_worker ON worker_returns(worker_id, created_at);

${LEARNING_SCHEMA}

CREATE TABLE IF NOT EXISTS learning_cursors (
  scope TEXT PRIMARY KEY,
  board_lines INTEGER NOT NULL DEFAULT 0,
  process_hash TEXT NOT NULL DEFAULT '',
  files_hash TEXT NOT NULL DEFAULT '',
  last_run_id TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_runs (
  run_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  project TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  context_note TEXT NOT NULL DEFAULT '',
  engine TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  candidate_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_learning_runs_scope ON learning_runs(scope, started_at DESC);

CREATE TABLE IF NOT EXISTS learning_candidates (
  candidate_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  project TEXT NOT NULL,
  project_name TEXT NOT NULL DEFAULT '',
  task_name TEXT NOT NULL DEFAULT '',
  suggested_scope TEXT NOT NULL DEFAULT 'project',
  role TEXT NOT NULL DEFAULT 'all',
  pattern TEXT NOT NULL,
  when_it_happens TEXT NOT NULL,
  bad_example TEXT NOT NULL,
  good_example TEXT NOT NULL,
  check_how TEXT NOT NULL,
  scope_limit TEXT NOT NULL,
  evidence_path TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review',
  decided_scope TEXT,
  decision_note TEXT,
  notified_at TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_learning_candidates_status ON learning_candidates(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_candidates_scope ON learning_candidates(scope, status);

CREATE TABLE IF NOT EXISTS learning_notice_delivery (
  candidate_id TEXT PRIMARY KEY REFERENCES learning_candidates(candidate_id),
  state TEXT NOT NULL DEFAULT 'pending',
  detail TEXT,
  controller_id TEXT,
  claimed_at TEXT,
  host_target TEXT,
  attempted_at TEXT
);

CREATE TABLE IF NOT EXISTS status_notice_feeds (
  channel TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  origin TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  cursor INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS status_notices (
  channel TEXT NOT NULL REFERENCES status_notice_feeds(channel),
  event_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY(channel,event_id),
  UNIQUE(channel,seq)
);

CREATE TABLE IF NOT EXISTS task_meta (
  scope TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'active',
  depends_on TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
`;

function needsScopeKey(db) {
  const unique = db.prepare("SELECT name FROM pragma_index_list('learnings') WHERE origin='u'").all();
  return unique.some(index => db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
    .all(index.name).map(col => col.name).join(',') === 'project,role,pattern');
}

function migrateLearningsTable(db) {
  if (!needsScopeKey(db) && db.prepare("SELECT 1 FROM pragma_table_info('workers') WHERE name='prompt_lessons'").get()) return;
  // Serialize first startup by the board watcher and MCP. SQLite cannot drop a UNIQUE constraint in place.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (needsScopeKey(db)) rebuildLearnings(db);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('workers') WHERE name='prompt_lessons'").get()) {
      db.exec('ALTER TABLE workers ADD COLUMN prompt_lessons TEXT');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function rebuildLearnings(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(learnings)').all().map(c => c.name));
  if (!cols.has('scope_level')) {
    db.exec("ALTER TABLE learnings ADD COLUMN scope_level TEXT NOT NULL DEFAULT 'project'");
    db.exec("UPDATE learnings SET scope_level = 'common' WHERE project = 'common'");
  }
  if (!cols.has('task_scope')) {
    db.exec("ALTER TABLE learnings ADD COLUMN task_scope TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.has('project_name')) {
    db.exec("ALTER TABLE learnings ADD COLUMN project_name TEXT NOT NULL DEFAULT ''");
  }
  db.exec('ALTER TABLE learnings RENAME TO learnings_legacy; DROP INDEX IF EXISTS idx_learnings_project');
  db.exec(LEARNING_SCHEMA);
  const fields = db.prepare('PRAGMA table_info(learnings)').all().map(c => c.name);
  if (db.prepare('PRAGMA table_info(learnings_legacy)').all().length !== fields.length) {
    throw new Error('Unexpected legacy learning columns; migration rolled back.');
  }
  const names = fields.join(', ');
  db.exec(`INSERT INTO learnings (${names}) SELECT ${names} FROM learnings_legacy;
    DROP TABLE learnings_legacy`);
}

function migrateLearningNoticeTable(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(learning_notice_delivery)').all().map(column => column.name));
  if (!columns.has('host_target')) db.exec('ALTER TABLE learning_notice_delivery ADD COLUMN host_target TEXT');
  if (!columns.has('attempted_at')) db.exec('ALTER TABLE learning_notice_delivery ADD COLUMN attempted_at TEXT');
}

export function openDb(config) {
  ensureRuntimeLayout(config);
  const dbPath = path.join(config.runtimeRoot, 'state', 'workbench.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA_SQL);
    migrateLearningsTable(db);
    migrateLearningNoticeTable(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createContext(explicitConfigPath) {
  const config = loadConfig(explicitConfigPath);
  const db = openDb(config);
  const learningProcesses = new Set();
  return {
    config,
    db,
    activeProcesses: new Map(),
    gpuQueues: new Map(),
    learningInFlight: new Map(),
    learningPending: new Map(),
    learningProcesses,
    close() {
      for (const timer of this.returnObservers?.values() ?? []) clearInterval(timer);
      for (const child of learningProcesses) {
        try { child.kill(); } catch {}
      }
      learningProcesses.clear();
      db.close();
    },
  };
}
