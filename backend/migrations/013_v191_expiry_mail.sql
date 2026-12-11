-- v1.9.1 : rappels d'expiration par e-mail (30 j / 7 j avant), option notifications push, journal des envois
CREATE TABLE IF NOT EXISTS line_mail_log (
  line_id  INTEGER NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
  kind     VARCHAR(32) NOT NULL,          -- expiry-30 | expiry-7 | wrapped-2026 …
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, kind)
);
INSERT INTO settings (key, value) VALUES
 ('notify_push_enabled',  'true'),
 ('expiry_mail_enabled',  'false'),
 ('expiry_mail_days',     '[30, 7]'),
 ('expiry_mail_subject',  '"Votre abonnement {panel} expire dans {days} jours"'),
 ('expiry_mail_body',     '"<p>Bonjour,</p><p>Votre abonnement <b>{username}</b> arrive à expiration le <b>{exp_date}</b>, soit dans <b>{days} jour(s)</b>.</p><p>Pour continuer à profiter de vos chaînes, films et séries sans interruption, pensez à le renouveler avant cette date.</p><p>À bientôt,<br>L’équipe {panel}</p>"')
ON CONFLICT (key) DO NOTHING;
