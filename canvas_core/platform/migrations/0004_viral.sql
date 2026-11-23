CREATE TABLE dict_entries (
  brand_id TEXT NOT NULL DEFAULT 'default',
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  parent TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(brand_id,kind,value)
);

CREATE TABLE viral_cases (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  source TEXT NOT NULL CHECK(source IN ('manual','import','platform_work')),
  import_key TEXT,
  work_ref TEXT,
  title TEXT NOT NULL,
  sku TEXT,
  category TEXT NOT NULL,
  sub_category TEXT,
  channel TEXT NOT NULL,
  price_band TEXT,
  image_type TEXT,
  launched_at TEXT,
  period TEXT,
  media_json TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  audience_json TEXT NOT NULL,
  consumer_json TEXT NOT NULL,
  label TEXT NOT NULL CHECK(label IN ('hit','potential','normal','poor')),
  label_source TEXT NOT NULL CHECK(label_source IN ('manual','rule')),
  sales_percentile REAL,
  features_json TEXT,
  feature_version TEXT,
  feature_tags TEXT,
  embedding BLOB,
  analysis_status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX viral_cases_cat ON viral_cases(brand_id,category,channel,label);
CREATE UNIQUE INDEX viral_case_import_line ON viral_cases(brand_id,import_key) WHERE import_key IS NOT NULL;
CREATE UNIQUE INDEX viral_case_sku ON viral_cases(brand_id,sku,channel,period)
  WHERE deleted_at IS NULL AND sku IS NOT NULL AND sku<>'';

CREATE TABLE case_imports (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  file_name TEXT NOT NULL,
  mapping_json TEXT NOT NULL,
  total INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  report_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE scoring_models (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  brand_id TEXT NOT NULL DEFAULT 'default',
  status TEXT NOT NULL CHECK(status IN ('draft','active','retired')),
  config_json TEXT NOT NULL,
  feature_version TEXT NOT NULL,
  prompt_versions_json TEXT NOT NULL,
  calibration_json TEXT,
  backtest_json TEXT,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  PRIMARY KEY(brand_id,id,version)
);
CREATE UNIQUE INDEX scoring_model_active ON scoring_models(brand_id) WHERE status='active';

CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  account_id TEXT NOT NULL,
  work_id TEXT,
  media_sha TEXT NOT NULL,
  media_ext TEXT NOT NULL,
  style_ref TEXT,
  cache_key TEXT NOT NULL,
  job_id TEXT,
  usage_id INTEGER,
  context_json TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version INTEGER NOT NULL,
  trigger TEXT NOT NULL CHECK(trigger IN ('manual','auto','agent','admin')),
  status TEXT NOT NULL,
  overall REAL,
  grade TEXT,
  probability REAL,
  confidence TEXT,
  percentile REAL,
  dimensions_json TEXT,
  features_json TEXT,
  similar_json TEXT,
  suggestions_json TEXT,
  llm_meta_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX assessments_account ON assessments(brand_id,account_id,created_at);
CREATE INDEX assessments_work ON assessments(brand_id,account_id,work_id);
CREATE INDEX assessments_score ON assessments(brand_id,model_id,model_version,overall);
CREATE INDEX assessments_cache ON assessments(brand_id,account_id,cache_key,status,created_at);
