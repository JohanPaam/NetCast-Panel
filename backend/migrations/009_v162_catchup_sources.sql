-- v1.6.2 : catch-up par stream en heures + serveur d'enregistrement
ALTER TABLE streams ADD COLUMN IF NOT EXISTS tv_archive_hours INTEGER NOT NULL DEFAULT 0;
ALTER TABLE streams ADD COLUMN IF NOT EXISTS tv_archive_server_id INTEGER;
UPDATE streams SET tv_archive_hours = tv_archive_duration * 24 WHERE tv_archive_duration > 0 AND tv_archive_hours = 0;
