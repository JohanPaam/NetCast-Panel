-- v2.3.7 : lissage du débit des relais TS (segments complets étalés dans le temps au lieu d'une rafale)
INSERT INTO settings (key, value) VALUES ('ts_pacing', 'true') ON CONFLICT (key) DO NOTHING;
