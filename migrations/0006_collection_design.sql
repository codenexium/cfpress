-- Per-gallery design settings: layout, columns, gap, aspect ratio, captions,
-- hover treatment, lightbox behaviour, custom CSS, and AI style metadata.
-- Stored as a JSON document so new knobs can ship without another migration.

ALTER TABLE galleries ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';

-- Blog list design lives in the settings table; seed it so the admin form has a
-- stable key to read and write. Defaults are applied by the schema when empty.
INSERT INTO settings (key, value, updated_at) VALUES ('blog_list', '{}', 0)
ON CONFLICT(key) DO NOTHING;
