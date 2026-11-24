ALTER TABLE style_brands ADD COLUMN copy_rules TEXT NOT NULL DEFAULT '';
ALTER TABLE style_brands ADD COLUMN tone TEXT NOT NULL DEFAULT '';
ALTER TABLE style_brands ADD COLUMN story TEXT NOT NULL DEFAULT '';
ALTER TABLE style_brands ADD COLUMN visual_direction TEXT NOT NULL DEFAULT '';
ALTER TABLE viral_cases ADD COLUMN style_brand_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE brand_dna_reports ADD COLUMN style_brand_id TEXT NOT NULL DEFAULT 'default';
CREATE INDEX viral_cases_style_brand ON viral_cases(brand_id,style_brand_id,feature_version);
CREATE TABLE material_runs (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, account_id TEXT NOT NULL, prompt TEXT NOT NULL, model TEXT NOT NULL,
    usage_id INTEGER REFERENCES usage_events(id),
    style_json TEXT NOT NULL, category_id TEXT NOT NULL, created_at INTEGER NOT NULL,
    result_json TEXT, media_sha TEXT
);
CREATE TABLE material_settings (brand_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE INDEX material_runs_owner ON material_runs(brand_id, account_id, created_at);
