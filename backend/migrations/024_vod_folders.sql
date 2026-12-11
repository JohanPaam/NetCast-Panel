-- v2.3 : dossiers VOD surveillés sur n'importe quel serveur (main ou edge) + boîte VOD alimentée par des fichiers locaux
CREATE TABLE IF NOT EXISTS vod_folders (
  id            SERIAL PRIMARY KEY,
  server_id     INTEGER NOT NULL,
  path          TEXT NOT NULL,
  kind          VARCHAR(16) NOT NULL DEFAULT 'auto',   -- 'movies' | 'series' | 'auto'
  direct_source BOOLEAN NOT NULL DEFAULT false,
  auto_add      BOOLEAN NOT NULL DEFAULT false,
  category_ids  INTEGER[] NOT NULL DEFAULT '{}',
  enabled       BOOLEAN NOT NULL DEFAULT true,
  last_scan_at  TIMESTAMPTZ,
  last_count    INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (server_id, path)
);
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS folder_id INTEGER;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS server_id INTEGER;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS file_path TEXT;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS file_size BIGINT;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS season INTEGER;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS episode INTEGER;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS series_name VARCHAR(255);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vod_inbox_server_file ON vod_inbox (server_id, file_path) WHERE file_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vod_inbox_folder ON vod_inbox (folder_id);
INSERT INTO settings (key, value) VALUES ('vod_folders_minutes', '30') ON CONFLICT (key) DO NOTHING;
