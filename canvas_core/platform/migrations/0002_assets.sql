CREATE TABLE asset_categories (
  id TEXT NOT NULL,
  brand_id TEXT NOT NULL DEFAULT 'default',
  library_id TEXT NOT NULL DEFAULT 'public',
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'image',
  sort INTEGER NOT NULL DEFAULT 0,
  spec_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (brand_id,id)
);
CREATE UNIQUE INDEX asset_category_default ON asset_categories(brand_id,spec_key) WHERE spec_key IS NOT NULL;
CREATE UNIQUE INDEX asset_category_name ON asset_categories(brand_id,name) WHERE deleted_at IS NULL;

CREATE TABLE asset_items (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  category_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('approved','pending','rejected','archived')),
  owner_account_id TEXT NOT NULL,
  media_sha TEXT NOT NULL,
  ext TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  name TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  phash TEXT NOT NULL,
  submit_note TEXT,
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(brand_id,category_id) REFERENCES asset_categories(brand_id,id)
);
CREATE INDEX asset_items_cat ON asset_items(brand_id,category_id,status,created_at);
CREATE INDEX asset_items_owner ON asset_items(brand_id,owner_account_id,status);
CREATE INDEX asset_items_sha ON asset_items(brand_id,media_sha,ext,status);
CREATE UNIQUE INDEX asset_items_public_sha ON asset_items(brand_id,media_sha) WHERE status='approved';

CREATE TABLE platform_media_refs (
  brand_id TEXT NOT NULL DEFAULT 'default',
  subject_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  ext TEXT NOT NULL,
  account_id TEXT,
  visibility TEXT NOT NULL CHECK(visibility IN ('public','private','admin')),
  PRIMARY KEY(brand_id,subject_id,sha)
);
CREATE INDEX platform_media_ref_lookup ON platform_media_refs(brand_id,sha,ext,visibility);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  brand_id TEXT NOT NULL DEFAULT 'default',
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX platform_notifications_account ON notifications(brand_id,account_id,created_at);
