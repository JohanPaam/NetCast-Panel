-- v2.3.22 : compression des archives catch-up (globale + par flux), archiveur séparé
ALTER TABLE streams ADD COLUMN IF NOT EXISTS tv_archive_quality TEXT;
INSERT INTO settings (key, value) VALUES ('archive_quality', '"off"') ON CONFLICT (key) DO NOTHING;
