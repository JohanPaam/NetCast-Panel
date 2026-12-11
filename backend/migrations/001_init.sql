-- ============================================================
--  IPTV Panel — Schéma PostgreSQL 16
--  Convention : snake_case, timestamps en UTC, soft-delete via status
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ------------------------------------------------------------
-- Comptes du panel : SuperAdmin / Admin / Reseller / Sub-Reseller
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL PRIMARY KEY,
  username        VARCHAR(64) UNIQUE NOT NULL,
  email           VARCHAR(255),
  password_hash   TEXT NOT NULL,                       -- argon2id
  role            VARCHAR(16) NOT NULL DEFAULT 'reseller'
                  CHECK (role IN ('superadmin','admin','reseller','subreseller')),
  parent_id       INTEGER REFERENCES users(id) ON DELETE SET NULL, -- revendeur parent
  credits         NUMERIC(12,2) NOT NULL DEFAULT 0,
  totp_secret     TEXT,                                -- chiffré (AES-256-GCM)
  totp_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  status          VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','banned')),
  allowed_ips     TEXT[] DEFAULT '{}',                 -- whitelist personnelle (vide = pas de restriction)
  notes           TEXT,
  last_login_at   TIMESTAMPTZ,
  last_login_ip   INET,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_parent ON users(parent_id);

-- Historique des crédits (achat/vente/attribution)
CREATE TABLE IF NOT EXISTS credit_logs (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  amount      NUMERIC(12,2) NOT NULL,                  -- + ou -
  balance     NUMERIC(12,2) NOT NULL,                  -- solde après opération
  reason      VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------
-- Serveurs (Main / Edge)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS servers (
  id              SERIAL PRIMARY KEY,
  name            VARCHAR(64) NOT NULL,
  type            VARCHAR(8) NOT NULL DEFAULT 'edge' CHECK (type IN ('main','edge')),
  host            VARCHAR(255) NOT NULL,               -- IP/hostname public (URL des flux)
  http_port       INTEGER NOT NULL DEFAULT 80,
  https_port      INTEGER NOT NULL DEFAULT 443,
  ssh_host        VARCHAR(255),
  ssh_port        INTEGER DEFAULT 22,
  ssh_user        VARCHAR(64) DEFAULT 'root',
  ssh_password    TEXT,                                -- chiffré
  ssh_private_key TEXT,                                -- chiffré
  agent_token     TEXT,                                -- token d'auth de l'agent edge
  max_clients     INTEGER NOT NULL DEFAULT 1000,
  max_bandwidth_mbps INTEGER NOT NULL DEFAULT 1000,
  weight          INTEGER NOT NULL DEFAULT 1,          -- load balancing pondéré
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  status          VARCHAR(16) NOT NULL DEFAULT 'offline' CHECK (status IN ('online','offline','installing','error')),
  last_seen_at    TIMESTAMPTZ,
  stats           JSONB NOT NULL DEFAULT '{}'::jsonb,  -- cpu, ram, net_in, net_out, clients, uptime, ffmpeg_version
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Historique de charge (rétention courte, pour graphes dashboard)
CREATE TABLE IF NOT EXISTS server_stats (
  id          BIGSERIAL PRIMARY KEY,
  server_id   INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  cpu         REAL, ram_used BIGINT, ram_total BIGINT,
  net_in_bps  BIGINT, net_out_bps BIGINT,
  clients     INTEGER, streams_running INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_server_stats_time ON server_stats(server_id, created_at DESC);

-- ------------------------------------------------------------
-- Profils de transcodage FFmpeg
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS transcode_profiles (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(64) UNIQUE NOT NULL,
  description TEXT,
  -- Arguments FFmpeg entre l'input et l'output (ex: -c:v libx264 -preset veryfast -b:v 2500k -c:a aac)
  ffmpeg_args TEXT NOT NULL DEFAULT '-c copy',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO transcode_profiles (name, description, ffmpeg_args) VALUES
 ('Copy (no transcode)', 'Remux uniquement, 0 CPU', '-c copy'),
 ('H264 720p 2.5M', 'Transcodage 720p', '-c:v libx264 -preset veryfast -tune zerolatency -vf scale=-2:720 -b:v 2500k -maxrate 2800k -bufsize 5000k -g 50 -c:a aac -b:a 128k -ac 2'),
 ('H264 1080p 5M', 'Transcodage 1080p', '-c:v libx264 -preset veryfast -tune zerolatency -vf scale=-2:1080 -b:v 5000k -maxrate 5500k -bufsize 10000k -g 50 -c:a aac -b:a 160k -ac 2'),
 ('Audio AAC only', 'Copie vidéo, réencode audio en AAC', '-c:v copy -c:a aac -b:a 128k -ac 2')
ON CONFLICT (name) DO NOTHING;

-- ------------------------------------------------------------
-- Catégories (live / movie / series)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS categories (
  id          SERIAL PRIMARY KEY,
  type        VARCHAR(8) NOT NULL CHECK (type IN ('live','movie','series')),
  name        VARCHAR(128) NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  parent_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  UNIQUE(type, name)
);

-- ------------------------------------------------------------
-- Streams Live
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS streams (
  id                  SERIAL PRIMARY KEY,
  name                VARCHAR(255) NOT NULL,
  category_id         INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  sources             TEXT[] NOT NULL,                 -- URLs sources (failover dans l'ordre)
  source_type         VARCHAR(16) NOT NULL DEFAULT 'auto' CHECK (source_type IN ('auto','hls','mpegts','rtmp','rtsp','udp','file')),
  logo                TEXT,
  epg_channel_id      VARCHAR(255),                    -- id XMLTV mappé
  epg_source_id       INTEGER,                         -- FK ajoutée plus bas
  transcode_profile_id INTEGER REFERENCES transcode_profiles(id) ON DELETE SET NULL,
  custom_ffmpeg_args  TEXT,                            -- override du profil
  on_demand           BOOLEAN NOT NULL DEFAULT TRUE,   -- démarré à la 1ère demande, arrêté sans client
  server_ids          INTEGER[] NOT NULL DEFAULT '{}', -- serveurs autorisés à diffuser (vide = tous)
  stream_order        INTEGER NOT NULL DEFAULT 0,
  enabled             BOOLEAN NOT NULL DEFAULT TRUE,
  tv_archive_duration INTEGER NOT NULL DEFAULT 0,      -- catchup (jours), 0 = off
  user_agent          VARCHAR(255),
  http_headers        JSONB DEFAULT '{}'::jsonb,
  read_native         BOOLEAN NOT NULL DEFAULT TRUE,   -- -re pour fichiers
  -- état runtime (répliqué depuis Redis pour affichage)
  status              VARCHAR(16) NOT NULL DEFAULT 'stopped' CHECK (status IN ('stopped','starting','running','error','no_source')),
  current_source_idx  INTEGER NOT NULL DEFAULT 0,
  pid                 INTEGER,
  server_id           INTEGER REFERENCES servers(id) ON DELETE SET NULL, -- serveur qui l'exécute
  bitrate_kbps        INTEGER DEFAULT 0,
  codec_info          JSONB DEFAULT '{}'::jsonb,       -- résultat ffprobe (video/audio codec, résolution)
  clients             INTEGER NOT NULL DEFAULT 0,
  restart_count       INTEGER NOT NULL DEFAULT 0,
  last_error          TEXT,
  started_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_streams_cat ON streams(category_id);
CREATE INDEX IF NOT EXISTS idx_streams_name_trgm ON streams USING gin (name gin_trgm_ops);

-- ------------------------------------------------------------
-- VOD : films
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS movies (
  id              SERIAL PRIMARY KEY,
  name            VARCHAR(255) NOT NULL,
  category_id     INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  source          TEXT NOT NULL,                       -- chemin local ou URL
  container       VARCHAR(8) NOT NULL DEFAULT 'mp4',   -- extension exposée à l'API
  tmdb_id         INTEGER,
  imdb_id         VARCHAR(16),
  year            INTEGER,
  plot            TEXT,
  poster          TEXT,
  backdrop        TEXT,
  rating          REAL,
  duration_secs   INTEGER,
  genre           VARCHAR(255),
  director        VARCHAR(255),
  cast_list       TEXT,
  trailer         VARCHAR(255),
  tmdb_data       JSONB DEFAULT '{}'::jsonb,
  server_ids      INTEGER[] NOT NULL DEFAULT '{}',
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  added_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_movies_cat ON movies(category_id);
CREATE INDEX IF NOT EXISTS idx_movies_name_trgm ON movies USING gin (name gin_trgm_ops);

-- ------------------------------------------------------------
-- VOD : séries / épisodes
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS series (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(255) NOT NULL,
  category_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  tmdb_id       INTEGER,
  year          INTEGER,
  plot          TEXT,
  poster        TEXT,
  backdrop      TEXT,
  rating        REAL,
  genre         VARCHAR(255),
  cast_list     TEXT,
  director      VARCHAR(255),
  release_date  DATE,
  tmdb_data     JSONB DEFAULT '{}'::jsonb,
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_series_name_trgm ON series USING gin (name gin_trgm_ops);

CREATE TABLE IF NOT EXISTS episodes (
  id            SERIAL PRIMARY KEY,
  series_id     INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  season        INTEGER NOT NULL DEFAULT 1,
  episode       INTEGER NOT NULL DEFAULT 1,
  title         VARCHAR(255),
  source        TEXT NOT NULL,
  container     VARCHAR(8) NOT NULL DEFAULT 'mp4',
  plot          TEXT,
  still         TEXT,
  duration_secs INTEGER,
  air_date      DATE,
  rating        REAL,
  server_ids    INTEGER[] NOT NULL DEFAULT '{}',
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(series_id, season, episode)
);

-- Jobs d'import massif (M3U / CSV / scan de dossier)
CREATE TABLE IF NOT EXISTS import_jobs (
  id          SERIAL PRIMARY KEY,
  type        VARCHAR(16) NOT NULL,                    -- m3u, csv, folder
  target      VARCHAR(8) NOT NULL,                     -- live, movie, series
  status      VARCHAR(16) NOT NULL DEFAULT 'pending',  -- pending, running, done, error
  total       INTEGER DEFAULT 0,
  processed   INTEGER DEFAULT 0,
  matched     INTEGER DEFAULT 0,
  errors      JSONB DEFAULT '[]'::jsonb,
  options     JSONB DEFAULT '{}'::jsonb,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

-- ------------------------------------------------------------
-- EPG
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS epg_sources (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(128) NOT NULL,
  url           TEXT NOT NULL,                         -- http(s):// ou file://, .xml ou .xml.gz
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  refresh_hours INTEGER NOT NULL DEFAULT 12,
  last_fetch_at TIMESTAMPTZ,
  last_status   VARCHAR(255),
  channels_count INTEGER DEFAULT 0,
  programmes_count INTEGER DEFAULT 0
);
ALTER TABLE streams DROP CONSTRAINT IF EXISTS streams_epg_source_fk;
ALTER TABLE streams ADD CONSTRAINT streams_epg_source_fk
  FOREIGN KEY (epg_source_id) REFERENCES epg_sources(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS epg_channels (
  id            SERIAL PRIMARY KEY,
  source_id     INTEGER NOT NULL REFERENCES epg_sources(id) ON DELETE CASCADE,
  channel_id    VARCHAR(255) NOT NULL,
  display_name  VARCHAR(255),
  icon          TEXT,
  UNIQUE(source_id, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_epg_channels_name_trgm ON epg_channels USING gin (display_name gin_trgm_ops);

CREATE TABLE IF NOT EXISTS epg_programmes (
  id          BIGSERIAL PRIMARY KEY,
  source_id   INTEGER NOT NULL REFERENCES epg_sources(id) ON DELETE CASCADE,
  channel_id  VARCHAR(255) NOT NULL,
  start_at    TIMESTAMPTZ NOT NULL,
  stop_at     TIMESTAMPTZ NOT NULL,
  title       TEXT,
  description TEXT,
  lang        VARCHAR(8),
  category    VARCHAR(128)
);
CREATE INDEX IF NOT EXISTS idx_epg_prog_lookup ON epg_programmes(source_id, channel_id, start_at);
CREATE INDEX IF NOT EXISTS idx_epg_prog_stop ON epg_programmes(stop_at);

-- ------------------------------------------------------------
-- Bouquets
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bouquets (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(128) UNIQUE NOT NULL,
  stream_ids  INTEGER[] NOT NULL DEFAULT '{}',
  movie_ids   INTEGER[] NOT NULL DEFAULT '{}',
  series_ids  INTEGER[] NOT NULL DEFAULT '{}',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Packages (offres vendues par les revendeurs : durée + bouquets + coût crédits)
CREATE TABLE IF NOT EXISTS packages (
  id              SERIAL PRIMARY KEY,
  name            VARCHAR(128) UNIQUE NOT NULL,
  duration_days   INTEGER NOT NULL DEFAULT 30,
  max_connections INTEGER NOT NULL DEFAULT 1,
  credits_cost    NUMERIC(12,2) NOT NULL DEFAULT 1,
  bouquet_ids     INTEGER[] NOT NULL DEFAULT '{}',
  is_trial        BOOLEAN NOT NULL DEFAULT FALSE,
  enabled         BOOLEAN NOT NULL DEFAULT TRUE
);

-- ------------------------------------------------------------
-- Lines (abonnements)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lines (
  id                SERIAL PRIMARY KEY,
  username          VARCHAR(64) UNIQUE NOT NULL,
  password          VARCHAR(64) NOT NULL,              -- en clair (protocole Xtream l'exige dans l'URL)
  line_type         VARCHAR(8) NOT NULL DEFAULT 'm3u' CHECK (line_type IN ('m3u','mac','enigma2')),
  mac_address       VARCHAR(17) UNIQUE,                -- pour Stalker/MAG
  owner_id          INTEGER REFERENCES users(id) ON DELETE SET NULL, -- revendeur propriétaire
  package_id        INTEGER REFERENCES packages(id) ON DELETE SET NULL,
  bouquet_ids       INTEGER[] NOT NULL DEFAULT '{}',
  max_connections   INTEGER NOT NULL DEFAULT 1,
  exp_date          TIMESTAMPTZ,                       -- NULL = illimité
  is_trial          BOOLEAN NOT NULL DEFAULT FALSE,
  enabled           BOOLEAN NOT NULL DEFAULT TRUE,
  admin_enabled     BOOLEAN NOT NULL DEFAULT TRUE,     -- désactivation par un admin (le reseller ne peut pas réactiver)
  is_restreamer     BOOLEAN NOT NULL DEFAULT FALSE,    -- autorise plusieurs IP / bypass anti-restream
  allowed_ips       TEXT[] DEFAULT '{}',
  allowed_user_agents TEXT[] DEFAULT '{}',
  forced_country    VARCHAR(2),                        -- si non NULL : seul ce pays est autorisé
  blocked_isps_bypass BOOLEAN NOT NULL DEFAULT FALSE,
  allowed_outputs   TEXT[] NOT NULL DEFAULT '{m3u8,ts}',
  notes             TEXT,
  reseller_notes    TEXT,
  last_active_at    TIMESTAMPTZ,
  last_ip           INET,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lines_owner ON lines(owner_id);
CREATE INDEX IF NOT EXISTS idx_lines_exp ON lines(exp_date);

-- Journal d'activité des lines (connexions)
CREATE TABLE IF NOT EXISTS line_activity (
  id            BIGSERIAL PRIMARY KEY,
  line_id       INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  stream_type   VARCHAR(8),                            -- live, movie, series
  stream_id     INTEGER,
  server_id     INTEGER,
  ip            INET,
  country       VARCHAR(2),
  isp           VARCHAR(255),
  user_agent    VARCHAR(255),
  container     VARCHAR(8),
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ,
  bytes_sent    BIGINT DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_line_activity_line ON line_activity(line_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_line_activity_time ON line_activity(started_at DESC);

-- ------------------------------------------------------------
-- Sécurité
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS blocked_ips (
  id          SERIAL PRIMARY KEY,
  ip          CIDR NOT NULL UNIQUE,
  reason      VARCHAR(255),
  auto        BOOLEAN NOT NULL DEFAULT FALSE,          -- bloqué automatiquement (flood / brute-force)
  expires_at  TIMESTAMPTZ,                             -- NULL = permanent
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_ip_whitelist (
  id          SERIAL PRIMARY KEY,
  ip          CIDR NOT NULL UNIQUE,
  label       VARCHAR(128),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS blocked_isps (
  id          SERIAL PRIMARY KEY,
  pattern     VARCHAR(255) NOT NULL,                   -- nom ISP/ASN (match insensible à la casse), ex: "AS16276", "DigitalOcean"
  reason      VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS blocked_user_agents (
  id          SERIAL PRIMARY KEY,
  pattern     VARCHAR(255) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Journal d'audit (actions du panel)
CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      VARCHAR(64) NOT NULL,
  target_type VARCHAR(32),
  target_id   INTEGER,
  details     JSONB DEFAULT '{}'::jsonb,
  ip          INET,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at DESC);

-- Journal système (streams, ffmpeg, agents)
CREATE TABLE IF NOT EXISTS system_logs (
  id          BIGSERIAL PRIMARY KEY,
  level       VARCHAR(8) NOT NULL DEFAULT 'info',
  source      VARCHAR(32) NOT NULL,                    -- stream, server, epg, import, auth, security
  message     TEXT NOT NULL,
  meta        JSONB DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_logs_time ON system_logs(created_at DESC);

-- ------------------------------------------------------------
-- Paramètres globaux (clé/valeur)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
  key         VARCHAR(64) PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES
 ('panel_name',            '"IPTV Panel"'),
 ('tmdb_api_key',          '""'),
 ('tmdb_language',         '"fr-FR"'),
 ('hls_segment_duration',  '4'),
 ('hls_list_size',         '6'),
 ('on_demand_idle_timeout','60'),
 ('stream_restart_delay',  '5'),
 ('stream_max_restarts',   '0'),
 ('max_failed_logins',     '10'),
 ('auto_ban_minutes',      '60'),
 ('block_vpn',             'false'),
 ('block_datacenter_asn',  'true'),
 ('admin_ip_whitelist_enabled','false'),
 ('default_user_agent',    '"IPTV-Panel/1.0"'),
 ('ffmpeg_path',           '"/usr/bin/ffmpeg"'),
 ('ffprobe_path',          '"/usr/bin/ffprobe"'),
 ('timezone',              '"Europe/Paris"')
ON CONFLICT (key) DO NOTHING;

-- Trigger updated_at
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','servers','streams','movies','series','lines'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_updated ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_updated BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;
