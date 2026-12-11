-- v2.3.26 : préférences e-mail du client (quels changements de statut de ses demandes il souhaite recevoir)
ALTER TABLE lines ADD COLUMN IF NOT EXISTS mail_prefs JSONB NOT NULL DEFAULT '{}';
