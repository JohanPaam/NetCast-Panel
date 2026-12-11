-- v1.4 : arrêt manuel des streams, catch-up (archive), API admin Xtream/XUI, index de performance, watch folder

-- Un stream arrêté par un admin ne doit pas être relancé par les lecteurs / le boot
ALTER TABLE streams ADD COLUMN IF NOT EXISTS admin_stopped BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE streams ADD COLUMN IF NOT EXISTS notes TEXT;

-- Clés API (API admin compatible XUI.ONE / Xtream Codes legacy)
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_key VARCHAR(64) UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_allowed_ips TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS notes TEXT;

-- Lines : champs XUI supplémentaires
ALTER TABLE lines ADD COLUMN IF NOT EXISTS is_isplock BOOLEAN NOT NULL DEFAULT false;   -- verrouille la line sur le 1er ISP vu
ALTER TABLE lines ADD COLUMN IF NOT EXISTS isp_lock_asn VARCHAR(32);
ALTER TABLE lines ADD COLUMN IF NOT EXISTS bypass_ua BOOLEAN NOT NULL DEFAULT false;    -- ignore la liste des User-Agents bloqués
ALTER TABLE lines ADD COLUMN IF NOT EXISTS contact VARCHAR(255);
ALTER TABLE lines ADD COLUMN IF NOT EXISTS created_by INTEGER;

-- Index de performance (plusieurs centaines de milliers de lines)
CREATE INDEX IF NOT EXISTS idx_lines_auth ON lines(username, password);
CREATE INDEX IF NOT EXISTS idx_lines_mac ON lines(mac_address) WHERE mac_address IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lines_last_active ON lines(last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_lines_enabled_exp ON lines(enabled, admin_enabled, exp_date);
CREATE INDEX IF NOT EXISTS idx_lines_username_trgm ON lines USING gin (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_line_activity_open ON line_activity(id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_streams_enabled_order ON streams(enabled, stream_order, id) WHERE system_key IS NULL;
CREATE INDEX IF NOT EXISTS idx_episodes_series ON episodes(series_id, season, episode);
CREATE INDEX IF NOT EXISTS idx_movies_enabled ON movies(enabled, id);
CREATE INDEX IF NOT EXISTS idx_users_api_key ON users(api_key) WHERE api_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_credit_logs_user ON credit_logs(user_id, created_at DESC);

INSERT INTO settings (key, value) VALUES
 ('api_access_code',        '""'),      -- XUI : http://host/<code>/?api_key=...  (vide = /api.php uniquement)
 ('api_enabled',            'true'),
 ('archive_dir',            '""'),      -- vide = <DATA_DIR>/archive
 ('archive_segment_seconds','60'),
 ('watch_folder_enabled',   'false'),
 ('watch_folder_path',      '""'),
 ('watch_folder_category_id', 'null'),
 ('watch_folder_minutes',   '15'),
 ('line_auth_cache_seconds','120'),
 ('expiring_soon_days',     '7')
ON CONFLICT (key) DO NOTHING;
