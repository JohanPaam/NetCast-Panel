-- 3.8.0 : enregistrements (un programme en direct ou déjà diffusé devient un film de la bibliothèque)
CREATE TABLE IF NOT EXISTS recordings (
  id SERIAL PRIMARY KEY,
  stream_id INTEGER REFERENCES streams(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  plot TEXT,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',          -- waiting | recording | complete | failed
  category_ids INTEGER[] NOT NULL DEFAULT '{}',
  bouquet_ids INTEGER[] NOT NULL DEFAULT '{}',
  server_id INTEGER,
  file TEXT,
  size BIGINT NOT NULL DEFAULT 0,
  movie_id INTEGER REFERENCES movies(id) ON DELETE SET NULL,
  error TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recordings_status_idx ON recordings (status, start_at);
