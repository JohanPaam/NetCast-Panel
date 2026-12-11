-- v2.3 : ajout simplifié d'un serveur edge (clé SSH collée) + limites de charge (0 = illimité)
ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssh_key TEXT;             -- clé privée SSH, chiffrée (lib/crypto.js)
ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssh_key_passphrase TEXT;  -- passphrase de la clé, chiffrée
ALTER TABLE servers ADD COLUMN IF NOT EXISTS max_clients INTEGER NOT NULL DEFAULT 0;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS max_bandwidth_mbps INTEGER NOT NULL DEFAULT 0;
-- les colonnes existaient déjà (001) avec un défaut de 1000 : les nouveaux serveurs sont désormais illimités par défaut
ALTER TABLE servers ALTER COLUMN max_clients SET DEFAULT 0;
ALTER TABLE servers ALTER COLUMN max_bandwidth_mbps SET DEFAULT 0;
