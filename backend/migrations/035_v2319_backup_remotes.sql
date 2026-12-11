-- v2.3.19 : sauvegardes distantes multiples (SFTP) avec rétention par serveur
CREATE TABLE IF NOT EXISTS backup_remotes (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  host           TEXT NOT NULL,
  port           INT NOT NULL DEFAULT 22,
  username       TEXT,
  password       TEXT,                      -- chiffré (lib/crypto.js)
  path           TEXT NOT NULL DEFAULT '/backups/iptv-panel',
  retention_days INT NOT NULL DEFAULT 30,   -- 0 = illimité
  enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  last_status    TEXT,                      -- ok | error
  last_error     TEXT,
  last_run_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- La reprise de l'ancien serveur SFTP unique (settings backup_remote_*) est faite au démarrage par
-- services/backup.js (le mot de passe doit être chiffré) ; marqueur : setting backup_remotes_migrated.
INSERT INTO settings (key, value) VALUES ('backup_remotes_migrated', 'false') ON CONFLICT (key) DO NOTHING;
