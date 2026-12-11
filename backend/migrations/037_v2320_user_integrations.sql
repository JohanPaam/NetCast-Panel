-- v2.3.20 : intégrations propres à un revendeur
ALTER TABLE users ADD COLUMN IF NOT EXISTS integrations JSONB NOT NULL DEFAULT '{}';
