-- 3.21.0 — espace client : test de connexion, rappels d'expiration complétés, reprise de lecture entre appareils

-- Reprise de lecture : une position par line et par film / épisode
CREATE TABLE IF NOT EXISTS line_progress (
  line_id    INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  kind       VARCHAR(8) NOT NULL,            -- movie | episode
  item_id    INTEGER NOT NULL,
  pos        INTEGER NOT NULL DEFAULT 0,     -- secondes
  dur        INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, kind, item_id)
);
CREATE INDEX IF NOT EXISTS idx_line_progress_time ON line_progress(updated_at);

-- Test de connexion : résultats gardés pour le support (20 derniers par line)
CREATE TABLE IF NOT EXISTS line_speedtests (
  id         BIGSERIAL PRIMARY KEY,
  line_id    INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  level      VARCHAR(8) NOT NULL,            -- ok | limit | bad | none
  mbps       NUMERIC(8,1),
  latency_ms NUMERIC(8,1),
  results    JSONB NOT NULL DEFAULT '[]'::jsonb  -- [{ server_id, latency_ms, mbps, error }]
);
CREATE INDEX IF NOT EXISTS idx_line_speedtests ON line_speedtests(line_id, created_at DESC);

-- Rappels d'expiration : un envoi par palier ET par date de fin (un renouvellement change la date : les paliers repartent de zéro)
CREATE TABLE IF NOT EXISTS line_reminder_log (
  line_id  INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  tier     INTEGER NOT NULL,                 -- jours avant la fin (0 = le jour de l'expiration)
  exp_date TIMESTAMPTZ NOT NULL,
  ok       BOOLEAN NOT NULL DEFAULT true,
  push     INTEGER NOT NULL DEFAULT 0,       -- appareils notifiés
  error    TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, tier, exp_date)
);
CREATE INDEX IF NOT EXISTS idx_line_reminder_time ON line_reminder_log(sent_at DESC);
-- reprise de l'ancien journal (une seule fois) : les rappels déjà envoyés pour l'abonnement en cours ne repartent pas
INSERT INTO line_reminder_log (line_id, tier, exp_date, sent_at)
SELECT m.line_id, substring(m.kind from 8)::int, l.exp_date, m.sent_at
  FROM line_mail_log m JOIN lines l ON l.id = m.line_id
 WHERE m.kind ~ '^expiry-[0-9]+$' AND l.exp_date IS NOT NULL AND l.exp_date > m.sent_at AND m.sent_at > now() - interval '60 days'
   AND NOT EXISTS (SELECT 1 FROM line_reminder_log)
ON CONFLICT DO NOTHING;

-- Notifications push de l'espace client : un abonnement peut appartenir à une line (et non à un utilisateur du panel)
ALTER TABLE push_subscriptions ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS line_id INTEGER REFERENCES lines(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_push_line ON push_subscriptions(line_id);

INSERT INTO settings (key, value) VALUES
 ('client_speedtest_enabled', 'false'),
 ('client_resume_sync',       'false'),
 ('expiry_mail_day_of',       'true'),
 ('expiry_mail_trials',       'false'),
 ('expiry_push_enabled',      'true'),
 ('expiry_mail_subject_0',    '"Votre abonnement {panel} expire aujourd''hui"'),
 ('expiry_mail_body_0',       '"<p>Bonjour {name},</p><p>Votre abonnement <b>{username}</b> expire aujourd''hui ({exp_date}).</p><p>Pour continuer sans interruption : <a href=\"{renew_url}\">renouveler mon abonnement</a>.</p>"')
ON CONFLICT (key) DO NOTHING;
-- paliers par défaut 7, 3 et 1 jours : seulement si les rappels n'ont jamais été activés ni réglés (valeur d'origine 30 et 7)
UPDATE settings SET value = '[7, 3, 1]' WHERE key = 'expiry_mail_days' AND value = '[30, 7]'::jsonb
   AND EXISTS (SELECT 1 FROM settings WHERE key = 'expiry_mail_enabled' AND value = 'false'::jsonb);
