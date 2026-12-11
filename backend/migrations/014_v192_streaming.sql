-- v1.9.2 : segments HLS 4 s (compromis latence / stabilité), taille d'analyse FFmpeg réglable
UPDATE settings SET value = '4' WHERE key = 'hls_segment_duration' AND value = '2';
INSERT INTO settings (key, value) VALUES ('stream_probesize_mb', '0') ON CONFLICT (key) DO NOTHING;
