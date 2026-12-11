-- 1.1.14 : numéro d'appareil des abonnements MAC / Enigma2 (celui de la liste « MAG Devices » / « Enigma Devices » de XUI),
-- distinct de l'identifiant de la line. Repris à l'import, attribué à la suite pour les appareils créés dans le panel.
ALTER TABLE lines ADD COLUMN IF NOT EXISTS device_id INTEGER;
CREATE INDEX IF NOT EXISTS lines_device_id_idx ON lines (device_id) WHERE device_id IS NOT NULL;
