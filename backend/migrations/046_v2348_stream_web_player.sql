-- Compatibilité lecteur web par chaîne : auto (détection), off (incompatible : « Appli uniquement »), on (forcée)
ALTER TABLE streams ADD COLUMN IF NOT EXISTS web_player VARCHAR(8) NOT NULL DEFAULT 'auto';
