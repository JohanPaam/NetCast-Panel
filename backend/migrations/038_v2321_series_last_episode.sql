-- v2.3.21 : une série remonte en tête de liste dans les apps dès qu'on lui ajoute des épisodes
ALTER TABLE series ADD COLUMN IF NOT EXISTS last_episode_at TIMESTAMPTZ;
UPDATE series s SET last_episode_at = COALESCE((SELECT max(e.added_at) FROM episodes e WHERE e.series_id = s.id), s.updated_at, s.added_at) WHERE last_episode_at IS NULL;
CREATE OR REPLACE FUNCTION series_touch_on_episode() RETURNS TRIGGER AS $$
BEGIN
  UPDATE series SET last_episode_at = now(), updated_at = now() WHERE id = NEW.series_id;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_episodes_touch_series ON episodes;
CREATE TRIGGER trg_episodes_touch_series AFTER INSERT ON episodes FOR EACH ROW EXECUTE FUNCTION series_touch_on_episode();
CREATE INDEX IF NOT EXISTS idx_series_last_episode ON series(last_episode_at DESC);
