-- v2.1 : thème clair par défaut (les utilisateurs qui ont choisi un thème sombre le gardent), détail des redémarrages (source), failback 1 min
UPDATE settings SET value = '"clair"' WHERE key = 'panel_theme' AND value = '"indigo"';
ALTER TABLE stream_restarts ADD COLUMN IF NOT EXISTS source_idx INTEGER;
ALTER TABLE stream_restarts ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE stream_restarts ADD COLUMN IF NOT EXISTS next_source_idx INTEGER;
ALTER TABLE stream_restarts ADD COLUMN IF NOT EXISTS uptime_s INTEGER;
UPDATE settings SET value = '1' WHERE key = 'source_failback_minutes' AND value = '5';
UPDATE users SET theme = NULL;  -- tout le monde découvre le nouveau thème clair (re-sélectionnable dans Profil)
