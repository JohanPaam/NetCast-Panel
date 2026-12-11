-- Multi-serveurs (relais maître), scan/mapping des sources, serveur forcé par line, 2FA obligatoire, backups, load balancing

-- Streams : relais entre serveurs + infos/mapping des sources
ALTER TABLE streams ADD COLUMN IF NOT EXISTS relay_map    JSONB NOT NULL DEFAULT '{}'::jsonb;  -- {"<server_id>": <master_server_id>} : ce serveur prend le flux depuis le maître
ALTER TABLE streams ADD COLUMN IF NOT EXISTS sources_info JSONB NOT NULL DEFAULT '[]'::jsonb;  -- résultat du scan de chaque source
ALTER TABLE streams ADD COLUMN IF NOT EXISTS source_maps  JSONB NOT NULL DEFAULT '{}'::jsonb;  -- {"<source_idx>": {"video": <stream index>, "audio": [<idx>...], "subtitle": [<idx>...]}}
ALTER TABLE streams ADD COLUMN IF NOT EXISTS scanned_at   TIMESTAMPTZ;

-- Lines : serveur de connexion forcé
ALTER TABLE lines ADD COLUMN IF NOT EXISTS forced_server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL;

-- Utilisateurs : 2FA obligatoire
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_required BOOLEAN NOT NULL DEFAULT FALSE;

-- Historique des sauvegardes
CREATE TABLE IF NOT EXISTS backups (
  id          SERIAL PRIMARY KEY,
  filename    VARCHAR(255) NOT NULL,
  size_bytes  BIGINT,
  status      VARCHAR(16) NOT NULL DEFAULT 'ok',   -- ok, error
  remote      BOOLEAN NOT NULL DEFAULT FALSE,      -- envoyé sur le serveur distant
  message     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Jobs d'import XUI
CREATE TABLE IF NOT EXISTS migration_jobs (
  id          SERIAL PRIMARY KEY,
  source      VARCHAR(32) NOT NULL,                -- xui_sql, xui_mysql
  status      VARCHAR(16) NOT NULL DEFAULT 'running',
  stats       JSONB NOT NULL DEFAULT '{}'::jsonb,
  errors      JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

INSERT INTO settings (key, value) VALUES
 ('lb_mode',                 '"clients"'),      -- clients | bandwidth | order | round_robin
 ('hls_segment_duration',    '2'),
 ('backup_enabled',          'false'),
 ('backup_interval_minutes', '360'),
 ('backup_keep_local',       '10'),
 ('backup_remote_enabled',   'false'),
 ('backup_remote_host',      '""'),
 ('backup_remote_port',      '22'),
 ('backup_remote_user',      '""'),
 ('backup_remote_password',  '""'),
 ('backup_remote_path',      '"/backups/iptv-panel"'),
 ('probe_timeout_seconds',   '40'),
 ('quality_recheck_minutes', '3')
ON CONFLICT (key) DO NOTHING;
-- segments de 2 s par défaut pour un démarrage rapide (si la valeur était encore celle d'origine)
UPDATE settings SET value = '2' WHERE key = 'hls_segment_duration' AND value = '4';
