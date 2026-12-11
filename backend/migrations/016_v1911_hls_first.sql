-- v1.9.11 : retour au HLS (m3u8) en tête comme avant la 1.9.2 (réglable : Paramètres → Streaming → Format par défaut des lecteurs)
INSERT INTO settings (key, value) VALUES ('player_default_format', '"hls"') ON CONFLICT (key) DO NOTHING;
ALTER TABLE lines ALTER COLUMN allowed_outputs SET DEFAULT '{m3u8,ts}';
UPDATE lines SET allowed_outputs = ARRAY['m3u8'] || array_remove(allowed_outputs, 'm3u8') WHERE 'm3u8' = ANY(allowed_outputs) AND allowed_outputs[1] <> 'm3u8';
