-- v1.9.21 : taille du tmpfs HLS par serveur (Mo), appliquée via le helper (remount à chaud)
ALTER TABLE servers ADD COLUMN IF NOT EXISTS hls_tmpfs_mb INTEGER;
