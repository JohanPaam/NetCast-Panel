-- v2.3.17 : sortie MPEG-TS imposée aux restreamers
INSERT INTO settings (key, value) VALUES ('restreamer_force_ts', 'true') ON CONFLICT (key) DO NOTHING;
