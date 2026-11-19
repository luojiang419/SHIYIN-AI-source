CREATE TABLE launch_results (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  account_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  media_sha TEXT NOT NULL,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  sku TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL,
  category TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  audience_json TEXT NOT NULL,
  consumer_json TEXT NOT NULL,
  label TEXT NOT NULL,
  label_source TEXT NOT NULL,
  case_id TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(brand_id,account_id,work_id,channel,period_start,period_end)
);
CREATE INDEX launch_results_work ON launch_results(brand_id,account_id,work_id);

CREATE TABLE launched_works (
  brand_id TEXT NOT NULL DEFAULT 'default',
  account_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  assessment_id TEXT REFERENCES assessments(id),
  marked_by TEXT NOT NULL,
  marked_at INTEGER NOT NULL,
  PRIMARY KEY(brand_id,account_id,work_id)
);

CREATE TABLE brand_dna_reports (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  category TEXT NOT NULL,
  channel TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE feedback_imports (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  report_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'preview',
  created_at INTEGER NOT NULL
);
