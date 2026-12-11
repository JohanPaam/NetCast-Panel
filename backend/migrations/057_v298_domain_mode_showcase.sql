-- v2.9.8 : (1) mode d'un domaine sur un edge : 'serve' = diffusion (flux), 'proxy' = relais vers le main (espace client, API Xtream, panel, site vitrine)
--          (2) site vitrine : fichiers dans DATA_DIR/showcase (réglages showcase_enabled / showcase_domain)
ALTER TABLE domains ADD COLUMN IF NOT EXISTS mode VARCHAR(16) NOT NULL DEFAULT 'serve';
