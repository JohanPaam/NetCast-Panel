-- Portée d'un ISP / ASN bloqué : normal = lines normales seulement (restreamers et « contournement ISP » exemptés), all = toutes les lines
ALTER TABLE blocked_isps ADD COLUMN IF NOT EXISTS scope VARCHAR(8) NOT NULL DEFAULT 'normal';
