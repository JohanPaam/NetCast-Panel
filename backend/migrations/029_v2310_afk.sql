-- v2.3.10 : anti-AFK (durée maximale d'une connexion, 0 = désactivé)
INSERT INTO settings (key, value) VALUES ('max_connection_hours', '0') ON CONFLICT (key) DO NOTHING;
