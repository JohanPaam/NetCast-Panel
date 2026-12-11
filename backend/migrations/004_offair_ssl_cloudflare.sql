-- Vidéos off-air (streams système), domaines / SSL par serveur, Cloudflare, réglages de lecture

ALTER TABLE streams ADD COLUMN IF NOT EXISTS system_key VARCHAR(32) UNIQUE;   -- offair_down, offair_banned, offair_expired, offair_expiring, offair_2ndip
ALTER TABLE servers ADD COLUMN IF NOT EXISTS domains TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssl_status VARCHAR(255);
ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssl_updated_at TIMESTAMPTZ;

INSERT INTO settings (key, value) VALUES
 ('offair_down_enabled',     'false'), ('offair_down_url',     '""'),
 ('offair_banned_enabled',   'false'), ('offair_banned_url',   '""'),
 ('offair_expired_enabled',  'false'), ('offair_expired_url',  '""'),
 ('offair_expiring_enabled', 'false'), ('offair_expiring_url', '""'), ('offair_expiring_days', '3'),
 ('offair_2ndip_enabled',    'false'), ('offair_2ndip_url',    '""'),
 ('cloudflare_enabled',      'false'),
 ('ssl_email',               '""'),
 ('ts_initial_burst_kb',     '2048'),
 ('hls_legacy_compat',       'true')
ON CONFLICT (key) DO NOTHING;
