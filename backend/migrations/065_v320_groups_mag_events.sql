-- 3.2.0 : groupes d'utilisateurs (droits communs) et événements envoyés aux boîtiers MAG.
CREATE TABLE IF NOT EXISTS user_groups (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(64) NOT NULL UNIQUE,
  description VARCHAR(255),
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,   -- toutes les clés, true / false
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES user_groups(id) ON DELETE SET NULL;
-- copie des droits du groupe sur l'utilisateur : chaque lecture d'un compte les a sans jointure (tenue à jour par les routes /users/groups)
ALTER TABLE users ADD COLUMN IF NOT EXISTS group_permissions JSONB;

CREATE TABLE IF NOT EXISTS mag_events (
  id           BIGSERIAL PRIMARY KEY,
  line_id      INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  event        VARCHAR(32) NOT NULL,                 -- send_msg, reboot, reload_portal, update_channels
  msg          TEXT,
  status       VARCHAR(12) NOT NULL DEFAULT 'pending', -- pending, sent, confirmed
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at      TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS mag_events_pending_idx ON mag_events (line_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS mag_events_time_idx ON mag_events (created_at DESC);
