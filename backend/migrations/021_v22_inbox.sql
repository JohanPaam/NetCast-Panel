-- v2.2 : boîte VOD — lien vers l'élément créé, bouquets par défaut, motif d'exclusion des fichiers techniques
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS added_id INTEGER;
ALTER TABLE vod_inbox ADD COLUMN IF NOT EXISTS added_kind VARCHAR(8);
INSERT INTO settings (key, value) VALUES ('inbox_movie_bouquets', 'null'), ('inbox_series_bouquets', 'null'),
  ('inbox_ignore_pattern', '"^(playlist|index|master|stream|chunklist)[^/]*\\.m3u8$|maintenance|mise.?[aà].?jour|\\bmaj\\b|\\bupdate\\b|\\bsample\\b|\\btrailer\\b|\\btest\\b|\\bbande.?annonce\\b"')
  ON CONFLICT (key) DO NOTHING;
-- les éléments en attente qui correspondent au motif sont ignorés
UPDATE vod_inbox SET status = 'ignored' WHERE status = 'pending' AND (guessed_name ~* 'playlist|maintenance|mise.?[aà].?jour|\mmaj\M|\mupdate\M|\msample\M|\mtrailer\M' OR url ~* '(playlist|index|master|chunklist)[^/]*\.m3u8(\?|$)');
