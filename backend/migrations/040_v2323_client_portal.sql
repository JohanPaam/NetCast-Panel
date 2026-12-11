-- v2.3.23 : Espace client (portail abonné) — demandes d'ajout de films / séries, signalements de bugs, e-mails automatiques
-- Clés settings : client_portal_* (hébergement / affichage), client_mail_* (e-mails : accusé de réception + un gabarit par statut)

CREATE TABLE IF NOT EXISTS client_requests (
  id                SERIAL PRIMARY KEY,
  line_id           INTEGER REFERENCES lines(id) ON DELETE CASCADE,
  username          VARCHAR(64) NOT NULL,
  email             VARCHAR(255),
  kind              VARCHAR(16) NOT NULL CHECK (kind IN ('add_movie','add_series','bug_channel','bug_movie','bug_series','bug_device','other')),
  title             VARCHAR(255),
  tmdb_id           INTEGER,
  poster            TEXT,
  year              INTEGER,
  season            INTEGER,
  episode           INTEGER,
  platform          VARCHAR(64),
  stream_id         INTEGER,
  channel_name      VARCHAR(255),
  bug_type          VARCHAR(32),
  description       TEXT,
  status            VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','acknowledged','in_progress','bug_fixed','processed','added','unavailable')),
  admin_note        TEXT,
  owner_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- lines.owner_id au moment de la création (périmètre revendeur)
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  status_changed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_client_requests_line ON client_requests(line_id);
CREATE INDEX IF NOT EXISTS idx_client_requests_status ON client_requests(status);
CREATE INDEX IF NOT EXISTS idx_client_requests_owner ON client_requests(owner_id);
CREATE INDEX IF NOT EXISTS idx_client_requests_created ON client_requests(created_at DESC);

-- ---- Portail : hébergement / affichage ----
INSERT INTO settings (key, value) VALUES
  ('client_portal_enabled', 'true'),
  ('client_portal_domain', '""'),
  ('client_portal_notice', '""'),
  ('client_portal_renew_url', '""'),
  ('client_portal_contact_email', '""'),
  ('client_portal_logo_url', '""'),
  ('client_mail_enabled', 'true'),
  ('client_mail_admin_notify', '""')
ON CONFLICT (key) DO NOTHING;

-- ---- Gabarits e-mail (HTML simple inséré dans le cadre e-mail du panel). Variables :
--      {panel} {username} {title} {kind_label} {status_label} {note} {portal_url} {exp_date} {days} {contact}
INSERT INTO settings (key, value) VALUES
  ('client_mail_received_subject', to_jsonb($t$Nous avons bien reçu votre demande : {title}$t$::text)),
  ('client_mail_received_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Nous avons bien reçu votre demande (<b>{kind_label}</b>) concernant <b>{title}</b>. Elle est en attente de traitement par notre équipe.</p>
<p>Vous serez prévenu par e-mail à chaque changement de statut. Vous pouvez aussi suivre l'avancement de vos demandes depuis votre espace client :</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Accéder à mon espace client</a></p>
<p style="color:#7f83a8;font-size:13px">Merci de votre confiance,<br>L'équipe {panel}</p>$t$::text)),

  ('client_mail_acknowledged_subject', to_jsonb($t$Votre demande « {title} » a été prise en charge$t$::text)),
  ('client_mail_acknowledged_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Bonne nouvelle : votre demande (<b>{kind_label}</b>) concernant <b>{title}</b> a été prise en charge par notre équipe.</p>
<p>Nouveau statut : <b>{status_label}</b>.</p>
<p>{note}</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Suivre ma demande</a></p>
<p style="color:#7f83a8;font-size:13px">L'équipe {panel}</p>$t$::text)),

  ('client_mail_in_progress_subject', to_jsonb($t$Votre demande « {title} » est en cours de traitement$t$::text)),
  ('client_mail_in_progress_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Votre demande (<b>{kind_label}</b>) concernant <b>{title}</b> est actuellement <b>en cours de traitement</b>. Nous faisons le nécessaire au plus vite.</p>
<p>{note}</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Suivre ma demande</a></p>
<p style="color:#7f83a8;font-size:13px">L'équipe {panel}</p>$t$::text)),

  ('client_mail_bug_fixed_subject', to_jsonb($t$Le problème signalé « {title} » est réglé$t$::text)),
  ('client_mail_bug_fixed_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Le problème que vous nous avez signalé (<b>{kind_label}</b>) concernant <b>{title}</b> est maintenant <b>réglé</b>.</p>
<p>Si vous constatez encore un dysfonctionnement, n'hésitez pas à nous faire un nouveau signalement depuis votre espace client.</p>
<p>{note}</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Accéder à mon espace client</a></p>
<p style="color:#7f83a8;font-size:13px">Merci pour votre aide,<br>L'équipe {panel}</p>$t$::text)),

  ('client_mail_processed_subject', to_jsonb($t$Votre demande « {title} » a été traitée$t$::text)),
  ('client_mail_processed_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Votre demande (<b>{kind_label}</b>) concernant <b>{title}</b> a été <b>traitée</b>.</p>
<p>{note}</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Accéder à mon espace client</a></p>
<p style="color:#7f83a8;font-size:13px">L'équipe {panel}</p>$t$::text)),

  ('client_mail_added_subject', to_jsonb($t${title} est disponible sur {panel}$t$::text)),
  ('client_mail_added_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Vous l'aviez demandé : <b>{title}</b> est maintenant disponible sur <b>{panel}</b>. Bon visionnage !</p>
<p>Si vous ne le voyez pas encore dans votre application, pensez à actualiser votre liste (ou à relancer l'application).</p>
<p>{note}</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Faire une nouvelle demande</a></p>
<p style="color:#7f83a8;font-size:13px">L'équipe {panel}</p>$t$::text)),

  ('client_mail_unavailable_subject', to_jsonb($t${title} n'est pas encore disponible$t$::text)),
  ('client_mail_unavailable_body', to_jsonb($t$<p>Bonjour <b>{username}</b>,</p>
<p>Nous n'avons malheureusement pas pu ajouter <b>{title}</b> pour le moment : ce contenu n'est pas encore disponible.</p>
<p>Nous gardons votre demande en mémoire et vous préviendrons dès que la situation évolue.</p>
<p>{note}</p>
<p><a href="{portal_url}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Accéder à mon espace client</a></p>
<p style="color:#7f83a8;font-size:13px">Merci de votre compréhension,<br>L'équipe {panel}</p>$t$::text))
ON CONFLICT (key) DO NOTHING;
