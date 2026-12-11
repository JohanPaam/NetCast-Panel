-- 3.12.0 : listes d'ASN datacenter / VPN téléchargées (X4BNet/lists_vpn), partagées par tous les serveurs ; réglages par line
CREATE TABLE IF NOT EXISTS asn_lists (kind VARCHAR(12) NOT NULL, asn BIGINT NOT NULL, name TEXT, PRIMARY KEY (kind, asn));
ALTER TABLE lines ADD COLUMN IF NOT EXISTS allow_datacenter BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE lines ADD COLUMN IF NOT EXISTS allow_vpn BOOLEAN NOT NULL DEFAULT false;
