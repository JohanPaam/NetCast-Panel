-- 3.23.0 — base ASN « ip2asn » : la version contrôlée par le main est gardée ici pour que chaque edge reprenne exactement la même.
-- Le contenu (une dizaine de Mo, déjà compressé) est exclu des sauvegardes : le main le republie à partir de son fichier. Rejouable sans effet.
CREATE TABLE IF NOT EXISTS geo_bases (
  name VARCHAR(32) PRIMARY KEY,
  sha256 CHAR(64) NOT NULL,
  size INTEGER NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}',
  data BYTEA,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
