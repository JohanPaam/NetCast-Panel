-- 3.4.0 : lien dédié au lecteur web (flux non entrelacé lancé à la demande pour les chaînes dont le flux principal est entrelacé)
ALTER TABLE streams ADD COLUMN IF NOT EXISTS web_source TEXT;
