-- v2.6.1 : horodatages de la pub (recalage sur le direct)
ALTER TABLE ads ADD COLUMN IF NOT EXISTS pts_start NUMERIC(12,3);
ALTER TABLE ads ADD COLUMN IF NOT EXISTS pts_end NUMERIC(12,3);
