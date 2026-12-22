-- 3.20.0 — format de sortie imposé par serveur ('' = automatique, 'ts', 'm3u8') et mode événement
ALTER TABLE servers ADD COLUMN IF NOT EXISTS forced_output VARCHAR(8) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS events (
  id                SERIAL PRIMARY KEY,
  name              VARCHAR(120) NOT NULL,
  starts_at         TIMESTAMPTZ NOT NULL,
  ends_at           TIMESTAMPTZ NOT NULL,
  prestart_minutes  INTEGER NOT NULL DEFAULT 10,      -- chaînes démarrées N minutes avant le début
  revert_minutes    INTEGER NOT NULL DEFAULT 15,      -- retour à l'état d'avant N minutes après la fin
  stream_ids        INTEGER[] NOT NULL DEFAULT '{}',  -- chaînes à démarrer et à garder allumées
  stream_server_ids INTEGER[] NOT NULL DEFAULT '{}',  -- serveurs sur lesquels les démarrer (vide = serveurs habituels de la chaîne)
  line_ids          INTEGER[] NOT NULL DEFAULT '{}',  -- lines à activer pendant l'événement
  server_ids        INTEGER[] NOT NULL DEFAULT '{}',  -- serveurs à activer dans la répartition de charge
  state             VARCHAR(16) NOT NULL DEFAULT 'planned',  -- planned | prestart | running | ending | done | cancelled
  snapshot          JSONB NOT NULL DEFAULT '{}'::jsonb,       -- ce que l'événement a changé (et doit remettre)
  journal           JSONB NOT NULL DEFAULT '[]'::jsonb,       -- actions faites, dans l'ordre
  ending_since      TIMESTAMPTZ,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_events_state ON events(state);
