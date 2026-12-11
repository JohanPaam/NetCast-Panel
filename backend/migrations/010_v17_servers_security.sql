-- v1.7 : serveurs (IP privée, timeshift only, proxied, GeoIP), sécurité avancée, user-agent par défaut
ALTER TABLE servers ADD COLUMN IF NOT EXISTS private_ip VARCHAR(64);
ALTER TABLE servers ADD COLUMN IF NOT EXISTS timeshift_only BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS proxied BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS geoip_countries TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE servers ADD COLUMN IF NOT EXISTS geoip_priority VARCHAR(8) NOT NULL DEFAULT 'low';   -- low | high
ALTER TABLE servers ADD COLUMN IF NOT EXISTS geo_lb BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS network_speed_mbps INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS https_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssl_info JSONB;

UPDATE settings SET value = '"VLC/3.0.20 LibVLC/3.0.20"' WHERE key = 'default_user_agent' AND value = '"IPTV-Panel/1.0"';
INSERT INTO settings (key, value) VALUES
 ('sec_match_subnet',            'false'),  -- deux IP du même /24 comptent comme la même IP
 ('sec_logout_on_ip_change',     'true'),   -- session du panel invalidée si l'IP change
 ('sec_restrict_same_ip',        'false'),  -- toutes les connexions d'une line doivent venir de la même IP
 ('sec_disallow_2nd_ip',         'false'),  -- refuse une 2e IP …
 ('sec_disallow_if_conns_lte',   '1'),      -- … pour les lines ayant au plus N connexions
 ('sec_block_hosting',           'false'),  -- = block_datacenter_asn
 ('sec_block_vpn',               'false'),  -- = block_vpn
 ('sec_flood_limit',             '40'),     -- requêtes lecteurs max …
 ('sec_flood_seconds',           '2'),      -- … par fenêtre de N s (par IP)
 ('sec_auth_flood_limit',        '30'),     -- échecs d'authentification lecteurs max …
 ('sec_auth_flood_seconds',      '10'),     -- … par fenêtre de N s
 ('sec_auth_flood_sleep',        '1'),      -- ralentissement (s) des réponses après dépassement
 ('sec_flood_ip_exclusions',     '[]'),     -- IP/CIDR exemptées
 ('sec_mac_bruteforce',          '10'),     -- MAC inconnues depuis une IP avant ban
 ('sec_user_bruteforce',         '10'),     -- identifiants inconnus depuis une IP avant ban
 ('sec_bruteforce_seconds',      '300'),    -- fenêtre du compteur
 ('sec_max_login_attempts',      '20'),     -- panel : échecs avant ban (remplace max_failed_logins)
 ('sec_max_downloads',           '2')       -- VOD simultanées par line
ON CONFLICT (key) DO NOTHING;

-- Langue EPG préférée par chaîne (filtre les programmes multi-langues du XMLTV)
ALTER TABLE streams ADD COLUMN IF NOT EXISTS epg_lang VARCHAR(8);

-- Avancé : ports additionnels, RTMP, interface réseau
ALTER TABLE servers ADD COLUMN IF NOT EXISTS rtmp_port INTEGER NOT NULL DEFAULT 1935;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS http_ports VARCHAR(128) NOT NULL DEFAULT '';
ALTER TABLE servers ADD COLUMN IF NOT EXISTS https_ports VARCHAR(128) NOT NULL DEFAULT '';
ALTER TABLE servers ADD COLUMN IF NOT EXISTS network_interface VARCHAR(32) NOT NULL DEFAULT '';
