-- Boîte VOD : élément dont l'épisode existe déjà sous un autre lien (même série + saison + numéro, ou même nom de fichier)
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS existing_episode_id INTEGER;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS existing_source TEXT;
