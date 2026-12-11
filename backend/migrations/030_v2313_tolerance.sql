-- v2.3.13 : tolérance des sources (chien de garde, délai réseau)
INSERT INTO settings (key, value) VALUES ('stall_timeout_seconds', '45'), ('source_read_timeout_seconds', '20') ON CONFLICT (key) DO NOTHING;
