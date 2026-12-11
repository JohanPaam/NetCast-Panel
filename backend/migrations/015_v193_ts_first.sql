-- v1.9.3 : le format TS (MPEG-TS continu) devient le format par défaut des lecteurs.
-- Les applications Xtream prennent le PREMIER format de allowed_output_formats : avec m3u8 en tête, elles lisaient en HLS
-- (segments) -> chargements permanents et flux entrelacés non désentrelacés par le lecteur.
ALTER TABLE lines ALTER COLUMN allowed_outputs SET DEFAULT '{ts,m3u8}';
UPDATE lines SET allowed_outputs = ARRAY['ts'] || array_remove(allowed_outputs, 'ts') WHERE 'ts' = ANY(allowed_outputs) AND allowed_outputs[1] <> 'ts';
UPDATE lines SET allowed_outputs = '{ts,m3u8}' WHERE allowed_outputs = '{}' OR allowed_outputs IS NULL;
-- segments HLS : retour à 2 s (les lecteurs HLS démarrent plus vite ; les lecteurs TS n'y touchent pas)
UPDATE settings SET value = '2' WHERE key = 'hls_segment_duration' AND value = '4';
UPDATE settings SET value = '0' WHERE key = 'stream_probesize_mb' AND value = '5';
