-- 2.3 : première installation guidée (assistant) — mot de passe temporaire à changer, langue du panel
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
-- Installations existantes : l'assistant est considéré comme terminé (createAdmin.js le passe à false sur une installation neuve)
INSERT INTO settings (key, value) VALUES
 ('setup_done',      'true'),
 ('panel_language',  '"fr"')
ON CONFLICT (key) DO NOTHING;
