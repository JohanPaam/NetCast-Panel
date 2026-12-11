-- v2.7.0 : status des services (moniteurs ping / TCP / HTTP affichés dans l'espace client)
CREATE TABLE IF NOT EXISTS monitors (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'ping',            -- ping | tcp | http
  target TEXT NOT NULL,                          -- IP / domaine (ping, tcp) ou URL (http)
  port INTEGER,                                  -- tcp
  interval_secs INTEGER NOT NULL DEFAULT 60,
  timeout_ms INTEGER NOT NULL DEFAULT 5000,
  enabled BOOLEAN NOT NULL DEFAULT true,
  public BOOLEAN NOT NULL DEFAULT true,          -- visible dans l'espace client
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  last_ok BOOLEAN, last_latency_ms INTEGER, last_error TEXT, last_checked_at TIMESTAMPTZ, status_since TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS monitor_checks (
  id BIGSERIAL PRIMARY KEY,
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ok BOOLEAN NOT NULL,
  latency_ms INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_monitor_checks_mon_at ON monitor_checks(monitor_id, at DESC);
