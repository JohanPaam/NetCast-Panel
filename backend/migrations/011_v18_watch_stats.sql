-- v1.8 : statistiques de visionnage par line (cumuls compacts, indépendants de la rétention des logs) + « Bilan » (wrapped)

-- Temps regardé / lancements par (line, type, contenu, mois)
--   kind : live (stream) | movie (film) | series (série, cumul de ses épisodes)
CREATE TABLE IF NOT EXISTS line_watch_stats (
  line_id    INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  kind       VARCHAR(8) NOT NULL,
  item_id    INTEGER NOT NULL,
  month      DATE NOT NULL,                      -- 1er jour du mois
  seconds    BIGINT NOT NULL DEFAULT 0,          -- temps de lecture passé par le panel (live, VOD relayée)
  launches   INTEGER NOT NULL DEFAULT 0,         -- nombre de lancements (VOD direct source : seul signal disponible)
  last_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, kind, item_id, month)
);
CREATE INDEX IF NOT EXISTS idx_lws_month ON line_watch_stats(month, kind);
CREATE INDEX IF NOT EXISTS idx_lws_item ON line_watch_stats(kind, item_id, month);

-- Répartition horaire (heure locale du serveur) par line et par mois
CREATE TABLE IF NOT EXISTS line_watch_hours (
  line_id  INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  month    DATE NOT NULL,
  hour     SMALLINT NOT NULL,
  seconds  BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (line_id, month, hour)
);
-- Jours actifs (secondes par jour) : jours d'activité, jour record, jour de semaine préféré
CREATE TABLE IF NOT EXISTS line_watch_days (
  line_id  INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  day      DATE NOT NULL,
  seconds  BIGINT NOT NULL DEFAULT 0,
  launches INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (line_id, day)
);

INSERT INTO settings (key, value) VALUES
 ('watch_stats_enabled',     'true'),
 ('vod_count_launches',      'true'),   -- films / épisodes en direct source : URL du panel (redirection 302) pour compter les lancements
 ('wrapped_public_enabled',  'true'),   -- lien public partageable /wrapped/<jeton>
 ('wrapped_link_days',       '60')
ON CONFLICT (key) DO NOTHING;

-- Reprise de l'historique encore présent dans line_activity (sessions terminées) : on part avec ce qu'on a
INSERT INTO line_watch_stats (line_id, kind, item_id, month, seconds, launches, last_at)
SELECT a.line_id,
       CASE a.stream_type WHEN 'live' THEN 'live' WHEN 'movie' THEN 'movie' ELSE 'series' END,
       CASE WHEN a.stream_type = 'series' THEN COALESCE(e.series_id, a.stream_id) ELSE a.stream_id END,
       date_trunc('month', a.started_at)::date,
       SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(a.ended_at, a.started_at + interval '10 minutes') - a.started_at))))::bigint,
       COUNT(*) FILTER (WHERE a.stream_type <> 'live'),
       MAX(a.started_at)
FROM line_activity a LEFT JOIN episodes e ON a.stream_type = 'series' AND e.id = a.stream_id
WHERE a.stream_id IS NOT NULL AND a.line_id IN (SELECT id FROM lines)
GROUP BY 1, 2, 3, 4
ON CONFLICT (line_id, kind, item_id, month) DO NOTHING;
INSERT INTO line_watch_days (line_id, day, seconds, launches)
SELECT a.line_id, a.started_at::date,
       SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(a.ended_at, a.started_at + interval '10 minutes') - a.started_at))))::bigint,
       COUNT(*) FILTER (WHERE a.stream_type <> 'live')
FROM line_activity a WHERE a.line_id IN (SELECT id FROM lines) GROUP BY 1, 2
ON CONFLICT (line_id, day) DO NOTHING;
INSERT INTO line_watch_hours (line_id, month, hour, seconds)
SELECT a.line_id, date_trunc('month', a.started_at)::date, EXTRACT(HOUR FROM a.started_at)::smallint,
       SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(a.ended_at, a.started_at + interval '10 minutes') - a.started_at))))::bigint
FROM line_activity a WHERE a.line_id IN (SELECT id FROM lines) GROUP BY 1, 2, 3
ON CONFLICT (line_id, month, hour) DO NOTHING;
