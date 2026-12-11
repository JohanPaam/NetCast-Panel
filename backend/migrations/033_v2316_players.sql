-- v2.3.16 : URL publique des lecteurs
INSERT INTO settings (key, value) VALUES ('player_public_url', '""')
ON CONFLICT (key) DO NOTHING;
