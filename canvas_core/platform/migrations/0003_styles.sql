CREATE TABLE analysis_cache (
  key TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  schema_version TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE analysis_failures (
  id INTEGER PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  schema_version TEXT NOT NULL,
  model TEXT,
  raw_response TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE style_sources (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  media_json TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE style_templates (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  category TEXT,
  tags_json TEXT NOT NULL,
  cover_sha TEXT,
  status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
  current_version INTEGER NOT NULL DEFAULT 0,
  source_id TEXT REFERENCES style_sources(id),
  draft_json TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  use_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX style_template_catalog ON style_templates(brand_id,status,category,sort,id);

CREATE TABLE style_template_versions (
  template_id TEXT NOT NULL REFERENCES style_templates(id),
  brand_id TEXT NOT NULL DEFAULT 'default',
  version INTEGER NOT NULL,
  analysis_json TEXT NOT NULL,
  compiled_json TEXT NOT NULL,
  public_json TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  model TEXT,
  published_by TEXT,
  published_at INTEGER,
  change_note TEXT,
  PRIMARY KEY (template_id,version)
);

CREATE TABLE style_usage (
  id INTEGER PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  template_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  account_id TEXT NOT NULL,
  work_ref TEXT NOT NULL,
  surface TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(template_id,version) REFERENCES style_template_versions(template_id,version),
  UNIQUE(brand_id,account_id,work_ref)
);
CREATE INDEX style_usage_tpl ON style_usage(template_id,created_at);
