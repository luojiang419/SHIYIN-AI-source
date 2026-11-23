CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  brand_id TEXT NOT NULL DEFAULT 'default',
  account_id TEXT,
  actor TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  priority INTEGER NOT NULL DEFAULT 5,
  payload_json TEXT NOT NULL,
  result_json TEXT,
  error TEXT,
  progress REAL NOT NULL DEFAULT 0,
  progress_text TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  dedupe_key TEXT,
  created_at INTEGER NOT NULL,
  available_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  cancel_requested INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX jobs_status ON jobs(status, priority, created_at);
CREATE INDEX jobs_available ON jobs(status, available_at);
CREATE UNIQUE INDEX jobs_dedupe ON jobs(brand_id, coalesce(account_id, ''), kind, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('queued','running');

CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  units REAL NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  ref TEXT,
  created_at INTEGER NOT NULL,
  day TEXT NOT NULL
);
CREATE INDEX usage_account_day ON usage_events(account_id, day, kind);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  actor TEXT NOT NULL,
  actor_name TEXT,
  ip TEXT,
  action TEXT NOT NULL,
  target TEXT,
  status INTEGER,
  detail_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX audit_time ON audit_events(created_at);
