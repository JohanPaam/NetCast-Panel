-- v2.3.5 : option de journalisation des lectures hors bouquet
INSERT INTO settings (key, value) VALUES ('log_out_of_bouquet', 'true') ON CONFLICT (key) DO NOTHING;
