-- 3.9.4 : résumés journaliers de line_activity pour les pages Audience (la table brute compte des millions de lignes).
-- Remplis en tâche de fond par services/activityRollup.js ; aucune donnée brute n'est modifiée.
CREATE TABLE IF NOT EXISTS activity_daily (
  day         DATE NOT NULL,
  line_id     INTEGER NOT NULL,
  stream_type VARCHAR(8),
  ip          INET,
  country     VARCHAR(2),
  user_agent  VARCHAR(255),
  sessions    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_daily_day_idx ON activity_daily (day, line_id);
CREATE TABLE IF NOT EXISTS activity_heat (
  day      DATE NOT NULL,
  hour     SMALLINT NOT NULL,
  line_id  INTEGER NOT NULL,
  sessions INTEGER NOT NULL,
  seconds  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_heat_day_idx ON activity_heat (day);
CREATE TABLE IF NOT EXISTS activity_streams (
  day       DATE NOT NULL,
  stream_id INTEGER NOT NULL,
  line_id   INTEGER NOT NULL,
  ip        INET,
  sessions  INTEGER NOT NULL,
  seconds   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_streams_idx ON activity_streams (stream_id, day);
CREATE INDEX IF NOT EXISTS activity_streams_day_idx ON activity_streams (day);
CREATE TABLE IF NOT EXISTS activity_rollup_days (day DATE PRIMARY KEY, built_at TIMESTAMPTZ NOT NULL DEFAULT now());
