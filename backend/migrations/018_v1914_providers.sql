-- v1.9.14 : Stream Providers (playlists M3U de partenaires / restreamers), copie pure des flux, préchargement par type de line
CREATE TABLE IF NOT EXISTS providers (
  id             SERIAL PRIMARY KEY,
  name           VARCHAR(128) NOT NULL,
  url            TEXT NOT NULL,
  user_agent     VARCHAR(255),
  enabled        BOOLEAN NOT NULL DEFAULT true,
  notes          TEXT,
  last_fetch_at  TIMESTAMPTZ,
  last_error     TEXT,
  channels_count INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS provider_channels (
  id           SERIAL PRIMARY KEY,
  provider_id  INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  name         VARCHAR(255) NOT NULL,
  url          TEXT NOT NULL,
  group_name   VARCHAR(255),
  logo         TEXT,
  tvg_id       VARCHAR(128),
  status       VARCHAR(8) NOT NULL DEFAULT 'unknown',   -- unknown | ok | down
  probe        JSONB,
  probed_at    TIMESTAMPTZ,
  stream_id    INTEGER REFERENCES streams(id) ON DELETE SET NULL,
  removed      BOOLEAN NOT NULL DEFAULT false,
  seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_id, url)
);
CREATE INDEX IF NOT EXISTS provider_channels_provider_idx ON provider_channels (provider_id, group_name);

-- Flux entrelacés : copie pure (le lecteur désentrelace), plus d'analyse/réencodage automatique
UPDATE streams SET deinterlace_mode = 'off', deinterlace = false WHERE deinterlace_mode <> 'off' OR deinterlace = true;

-- Préchargement (rafale initiale TS) en secondes, par type de line 
INSERT INTO settings (key, value) VALUES ('client_prebuffer_seconds', '3'), ('restreamer_prebuffer_seconds', '10') ON CONFLICT (key) DO NOTHING;
