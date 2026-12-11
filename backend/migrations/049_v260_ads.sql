-- v2.6.0 : pubs (insertion de spots .ts dans les chaînes live sans réencodage)
CREATE TABLE IF NOT EXISTS ads (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  original_name TEXT,
  status TEXT NOT NULL DEFAULT 'preparing',      -- preparing | ready | error
  error TEXT,
  duration NUMERIC(8,2),                          -- secondes
  size BIGINT,
  video_codec TEXT, audio_codec TEXT, width INTEGER, height INTEGER,
  seg_dur INTEGER,                                -- durée HLS utilisée pour la découpe
  segments JSONB NOT NULL DEFAULT '[]',           -- durées des segments (s)
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ad_schedules (
  id SERIAL PRIMARY KEY,
  ad_id INTEGER NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  name TEXT,
  targets JSONB NOT NULL DEFAULT '{"mode":"all","ids":[]}',  -- mode: all | streams | categories
  kind TEXT NOT NULL DEFAULT 'daily',             -- once | daily | interval
  at_time TEXT,                                   -- daily : HH:MM (fuseau du panel)
  days INTEGER[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}', -- daily : jours (0 = dimanche)
  interval_minutes INTEGER,                       -- interval
  start_at TIMESTAMPTZ,                           -- once : date ; interval : début de fenêtre (optionnel)
  end_at TIMESTAMPTZ,                             -- interval : fin de fenêtre (optionnel)
  restreamers BOOLEAN NOT NULL DEFAULT true,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_run_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ad_runs (
  id SERIAL PRIMARY KEY,
  ad_id INTEGER REFERENCES ads(id) ON DELETE SET NULL,
  ad_name TEXT,
  schedule_id INTEGER REFERENCES ad_schedules(id) ON DELETE SET NULL,
  targets JSONB,
  stream_count INTEGER NOT NULL DEFAULT 0,
  stream_ids INTEGER[] NOT NULL DEFAULT '{}',
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ad_runs_created ON ad_runs(created_at DESC);
