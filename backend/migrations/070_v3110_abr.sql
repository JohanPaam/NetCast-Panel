-- 3.11.0 : qualité adaptative (HLS multi-débits) par stream, pour les sources qui proposent plusieurs qualités
ALTER TABLE streams ADD COLUMN IF NOT EXISTS abr BOOLEAN NOT NULL DEFAULT false;
