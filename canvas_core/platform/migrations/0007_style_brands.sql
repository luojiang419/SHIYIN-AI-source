CREATE TABLE style_brands (
  brand_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (brand_id,id),
  UNIQUE (brand_id,name_key)
);

INSERT INTO style_brands(brand_id,id,name,name_key,created_by,created_at,updated_at)
SELECT brand_id,'default','默认品牌','默认品牌','migration',0,0 FROM (
  SELECT brand_id FROM style_sources
  UNION SELECT brand_id FROM style_templates
  UNION SELECT 'default'
);

ALTER TABLE style_sources ADD COLUMN style_brand_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE style_templates ADD COLUMN style_brand_id TEXT NOT NULL DEFAULT 'default';
CREATE INDEX style_source_brand ON style_sources(brand_id,style_brand_id,created_at);
CREATE INDEX style_template_brand ON style_templates(brand_id,style_brand_id,status,sort,id);
