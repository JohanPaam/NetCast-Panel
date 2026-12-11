-- v1.5 "NetCast" : restrictions revendeurs, tickets, radios, watch URLs (inbox VOD), thèmes, access code, rétention des logs

-- Revendeurs : bouquets autorisés, essais, serveur forcé par défaut
ALTER TABLE users ADD COLUMN IF NOT EXISTS allowed_bouquet_ids INTEGER[] NOT NULL DEFAULT '{}';   -- vide = tous
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_trial BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trials_per_day INTEGER NOT NULL DEFAULT 0;              -- 0 = illimité
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_duration_hours INTEGER NOT NULL DEFAULT 24;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_max_connections INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS forced_server_id INTEGER;
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme VARCHAR(32);

-- Radios (section dédiée) + désentrelacement
ALTER TABLE streams ADD COLUMN IF NOT EXISTS is_radio BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE streams ADD COLUMN IF NOT EXISTS deinterlace BOOLEAN NOT NULL DEFAULT false;
UPDATE streams SET is_radio = true WHERE notes ILIKE 'Radio%' AND is_radio = false;
CREATE INDEX IF NOT EXISTS idx_streams_radio ON streams(is_radio) WHERE is_radio;

-- Tickets admin <-> revendeurs
CREATE TABLE IF NOT EXISTS tickets (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject     VARCHAR(255) NOT NULL,
  status      VARCHAR(16) NOT NULL DEFAULT 'open',      -- open | answered | closed
  priority    VARCHAR(16) NOT NULL DEFAULT 'normal',    -- low | normal | high
  last_reply_by INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id          SERIAL PRIMARY KEY,
  ticket_id   INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  message     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ticket_messages ON ticket_messages(ticket_id, id);

-- Pages web surveillées (films en direct source) + boîte de réception
CREATE TABLE IF NOT EXISTS watch_urls (
  id           SERIAL PRIMARY KEY,
  url          TEXT NOT NULL,
  label        VARCHAR(128),
  target       VARCHAR(16) NOT NULL DEFAULT 'movie',   -- movie | series | both
  category_id  INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  depth        INTEGER NOT NULL DEFAULT 3,
  auto_add     BOOLEAN NOT NULL DEFAULT false,         -- true = ajout direct avec titre deviné + TMDB
  enabled      BOOLEAN NOT NULL DEFAULT true,
  last_scan_at TIMESTAMPTZ,
  last_found   INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS vod_inbox (
  id           SERIAL PRIMARY KEY,
  watch_url_id INTEGER REFERENCES watch_urls(id) ON DELETE CASCADE,
  url          TEXT NOT NULL UNIQUE,
  guessed_name VARCHAR(255),
  is_episode   BOOLEAN NOT NULL DEFAULT false,
  status       VARCHAR(16) NOT NULL DEFAULT 'pending',   -- pending | added | ignored
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO settings (key, value) VALUES
 ('panel_access_code',        '""'),
 ('log_retention_days',       '14'),
 ('activity_retention_days',  '30'),
 ('audit_retention_days',     '90'),
 ('restart_log_retention_days','3'),
 ('watch_urls_minutes',       '30'),
 ('deinterlace_profile_id',   'null'),
 ('panel_theme',              '"indigo"')
ON CONFLICT (key) DO NOTHING;
UPDATE settings SET value = '"NetCast"' WHERE key = 'panel_name' AND value IN ('"IPTV Panel"', '""');

-- Profils de désentrelacement (50i -> 50p) : le flux est réencodé, les demi-trames deviennent des images pleines
INSERT INTO transcode_profiles (name, description, ffmpeg_args)
SELECT 'Désentrelacement 50i → 50p (x264, CPU)', 'bwdif send_field : 25i devient 50p fluide. CPU : ~1 cœur par flux 1080p.', '-vf bwdif=mode=send_field:parity=auto:deint=all -c:v libx264 -preset veryfast -tune zerolatency -b:v 4500k -maxrate 5000k -bufsize 8000k -g 50 -c:a aac -b:a 160k'
WHERE NOT EXISTS (SELECT 1 FROM transcode_profiles WHERE name LIKE 'Désentrelacement%x264%');
INSERT INTO transcode_profiles (name, description, ffmpeg_args)
SELECT 'Désentrelacement 50i → 50p (NVENC, GPU NVIDIA)', 'bwdif + h264_nvenc : quasi sans CPU.', '-vf bwdif=mode=send_field:parity=auto:deint=all -c:v h264_nvenc -preset p4 -tune ll -b:v 4500k -maxrate 5000k -bufsize 8000k -g 50 -c:a aac -b:a 160k'
WHERE NOT EXISTS (SELECT 1 FROM transcode_profiles WHERE name LIKE 'Désentrelacement%NVENC%');
INSERT INTO transcode_profiles (name, description, ffmpeg_args)
SELECT 'Désentrelacement 50i → 50p (QSV, Intel)', 'bwdif + h264_qsv.', '-vf bwdif=mode=send_field:parity=auto:deint=all,format=nv12 -c:v h264_qsv -preset veryfast -b:v 4500k -maxrate 5000k -bufsize 8000k -g 50 -c:a aac -b:a 160k'
WHERE NOT EXISTS (SELECT 1 FROM transcode_profiles WHERE name LIKE 'Désentrelacement%QSV%');
UPDATE settings SET value = to_jsonb((SELECT id FROM transcode_profiles WHERE name LIKE 'Désentrelacement%x264%' LIMIT 1)) WHERE key = 'deinterlace_profile_id' AND value = 'null';
