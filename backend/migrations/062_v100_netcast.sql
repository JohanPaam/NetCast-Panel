-- NetCast 1.0.0 : nom du panel par défaut
UPDATE settings SET value = '"NetCast"' WHERE key = 'panel_name' AND value IN ('"IPTV Panel"', '""');
