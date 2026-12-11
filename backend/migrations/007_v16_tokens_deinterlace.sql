-- v1.6 : mode de désentrelacement (auto / 50p / 25p), liens à jeton unique pour restreamers, rétention serveurs stats
ALTER TABLE streams ADD COLUMN IF NOT EXISTS deinterlace_mode VARCHAR(8) NOT NULL DEFAULT 'off';  -- off | auto | field (50p) | frame (25p)
UPDATE streams SET deinterlace_mode = 'auto' WHERE deinterlace = true AND deinterlace_mode = 'off';
ALTER TABLE lines ADD COLUMN IF NOT EXISTS token_mode BOOLEAN NOT NULL DEFAULT false;              -- liens /play/<token>/ uniquement
ALTER TABLE line_activity ADD COLUMN IF NOT EXISTS token VARCHAR(48);
CREATE INDEX IF NOT EXISTS idx_line_activity_ip ON line_activity(ip);
CREATE INDEX IF NOT EXISTS idx_line_activity_stream ON line_activity(stream_type, stream_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_server_stats_server_time ON server_stats(server_id, created_at);
INSERT INTO settings (key, value) VALUES
 ('play_token_ttl_seconds', '90'),          -- délai pour démarrer la lecture après émission du jeton
 ('server_stats_retention_days', '30'),
 ('deinterlace_detect_seconds', '6')
ON CONFLICT (key) DO NOTHING;
