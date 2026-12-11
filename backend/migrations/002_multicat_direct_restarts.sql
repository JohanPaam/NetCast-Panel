-- Multi-catégories, direct source, historique des redémarrages, clé TMDB par défaut

-- Catégories multiples (category_id reste la catégorie principale = première du tableau, pour l'API Xtream)
ALTER TABLE streams ADD COLUMN IF NOT EXISTS category_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE movies  ADD COLUMN IF NOT EXISTS category_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE series  ADD COLUMN IF NOT EXISTS category_ids INTEGER[] NOT NULL DEFAULT '{}';
UPDATE streams SET category_ids = ARRAY[category_id] WHERE category_id IS NOT NULL AND category_ids = '{}';
UPDATE movies  SET category_ids = ARRAY[category_id] WHERE category_id IS NOT NULL AND category_ids = '{}';
UPDATE series  SET category_ids = ARRAY[category_id] WHERE category_id IS NOT NULL AND category_ids = '{}';
CREATE INDEX IF NOT EXISTS idx_streams_category_ids ON streams USING gin (category_ids);
CREATE INDEX IF NOT EXISTS idx_movies_category_ids  ON movies  USING gin (category_ids);
CREATE INDEX IF NOT EXISTS idx_series_category_ids  ON series  USING gin (category_ids);
CREATE INDEX IF NOT EXISTS idx_bouquets_stream_ids ON bouquets USING gin (stream_ids);
CREATE INDEX IF NOT EXISTS idx_bouquets_movie_ids  ON bouquets USING gin (movie_ids);
CREATE INDEX IF NOT EXISTS idx_bouquets_series_ids ON bouquets USING gin (series_ids);

-- Direct source : le client lit l'URL source directement (pas de proxy / pas de serveur)
ALTER TABLE movies   ADD COLUMN IF NOT EXISTS direct_source BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE episodes ADD COLUMN IF NOT EXISTS direct_source BOOLEAN NOT NULL DEFAULT FALSE;

-- Historique des redémarrages (compteur 24h)
CREATE TABLE IF NOT EXISTS stream_restarts (
  id         BIGSERIAL PRIMARY KEY,
  stream_id  INTEGER NOT NULL REFERENCES streams(id) ON DELETE CASCADE,
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stream_restarts ON stream_restarts(stream_id, created_at DESC);

-- Clé TMDB par défaut si aucune n'est configurée
-- (clé TMDB par défaut retirée en 2.3 : chaque installation renseigne sa propre clé via l'assistant / Paramètres)
