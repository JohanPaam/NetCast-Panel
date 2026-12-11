-- v2.9.3 : moyens de contact structurés par line (téléphone, WhatsApp, Telegram, Signal, Discord, Instagram, Snapchat, autre)
ALTER TABLE lines ADD COLUMN IF NOT EXISTS contacts JSONB NOT NULL DEFAULT '{}';
-- reprise de l'ancien champ libre « contact » : numéro → téléphone, sinon → autre (le champ contact est conservé pour l'API XUI)
UPDATE lines SET contacts = jsonb_build_object(CASE WHEN contact ~ '^[+0-9][0-9 .()/-]{5,}$' THEN 'phone' ELSE 'other' END, contact)
WHERE contact IS NOT NULL AND btrim(contact) <> '' AND contacts = '{}'::jsonb;
