-- v2.3.19 : SMTP et gabarit de rappel d'expiration propres à chaque revendeur / sous-revendeur
-- Clés : smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password (chiffré AES-GCM via lib/crypto.js), smtp_from, smtp_from_name,
--        expiry_mail_enabled, expiry_mail_days, expiry_mail_subject, expiry_mail_body
ALTER TABLE users ADD COLUMN IF NOT EXISTS mail_settings JSONB NOT NULL DEFAULT '{}';
