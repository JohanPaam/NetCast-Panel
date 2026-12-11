-- v2.3.24 : quota quotidien de demandes, activation par événement des e-mails clients
INSERT INTO settings (key, value) VALUES ('client_requests_per_day', '10') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES
  ('client_mail_received_enabled', 'true'), ('client_mail_acknowledged_enabled', 'true'), ('client_mail_in_progress_enabled', 'true'),
  ('client_mail_bug_fixed_enabled', 'true'), ('client_mail_processed_enabled', 'true'), ('client_mail_added_enabled', 'true'), ('client_mail_unavailable_enabled', 'true')
ON CONFLICT (key) DO NOTHING;
-- saison / épisode en texte libre (« Complet VF », « S2 partie 1 »…), comme sur l'ancien espace client
ALTER TABLE client_requests ALTER COLUMN season TYPE TEXT USING season::text;
ALTER TABLE client_requests ALTER COLUMN episode TYPE TEXT USING episode::text;
