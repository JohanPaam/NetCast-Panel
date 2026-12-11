-- v1.9 : e-mail (SMTP) + envoi du Bilan, notifications push (PWA), domaines individuels (propriétaire, approbation, SSL, HTTPS forcé), domaine admin

-- E-mail des abonnés (le Bilan est envoyé à cette adresse) ; reprise de « contact » quand c'est un e-mail
ALTER TABLE lines ADD COLUMN IF NOT EXISTS email VARCHAR(255);
UPDATE lines SET email = contact WHERE email IS NULL AND contact ~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$';

-- Abonnements Web Push (PWA) par utilisateur du panel
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

-- Domaines individuels
CREATE TABLE IF NOT EXISTS domains (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(253) NOT NULL UNIQUE,
  server_id     INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  owner_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- NULL = domaine du panel (admin)
  status        VARCHAR(16) NOT NULL DEFAULT 'approved',           -- pending | approved | rejected
  ssl_enabled   BOOLEAN NOT NULL DEFAULT false,                    -- certificat Let's Encrypt souhaité
  ssl_status    VARCHAR(16) NOT NULL DEFAULT 'none',               -- none | pending | ok | error
  ssl_info      JSONB,                                             -- expires, serial, subject, issuer, sans
  ssl_error     TEXT,
  force_https   BOOLEAN NOT NULL DEFAULT false,                    -- 301 http -> https pour ce domaine
  is_admin      BOOLEAN NOT NULL DEFAULT false,                    -- domaine réservé au panel admin (main)
  note          VARCHAR(255),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at   TIMESTAMPTZ,
  approved_by   INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_domains_server ON domains(server_id, status);
CREATE INDEX IF NOT EXISTS idx_domains_owner ON domains(owner_id);

-- Reprise des domaines déjà déclarés sur les serveurs (approuvés, SSL si un certificat est connu)
INSERT INTO domains (name, server_id, owner_id, status, ssl_enabled, ssl_status, approved_at)
SELECT d, s.id, NULL, 'approved', (s.ssl_status IS NOT NULL AND s.ssl_status LIKE 'OK%'), CASE WHEN s.ssl_status LIKE 'OK%' THEN 'ok' ELSE 'none' END, now()
FROM servers s, unnest(COALESCE(s.domains, '{}')) AS d
ON CONFLICT (name) DO NOTHING;

INSERT INTO settings (key, value) VALUES
 ('smtp_host',          '""'),
 ('smtp_port',          '587'),
 ('smtp_secure',        'false'),
 ('smtp_user',          '""'),
 ('smtp_password',      '""'),
 ('smtp_from',          '""'),
 ('smtp_from_name',     '""'),
 ('wrapped_mail_subject','"Votre Bilan {year} sur {panel} 🎬"'),
 ('admin_domain',       '""'),
 ('ssl_renew_days',     '30'),
 ('push_vapid_public',  '""'),
 ('push_vapid_private', '""'),
 ('reseller_domains_enabled', 'true')
ON CONFLICT (key) DO NOTHING;
ALTER TABLE lines ADD COLUMN IF NOT EXISTS wrapped_sent_at TIMESTAMPTZ;
