-- v1.9.13 : segments HLS de 6 s (seg_time 6, list 6, delete_threshold 4, premier segment 2 s) = 36 s de fenêtre pour les lecteurs
UPDATE settings SET value = '6' WHERE key = 'hls_segment_duration' AND value IN ('2', '"2"');
