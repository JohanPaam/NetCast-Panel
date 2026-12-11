-- v1.1.3 : stockage des archives catch-up (local par serveur / SFTP distant) et charge CPU du réencodage
INSERT INTO settings (key, value) VALUES
 ('archive_storage',       '"local"'),  -- local | sftp
 ('archive_dir_by_server', '""'),       -- surcharges par serveur : « 3=/data/archive, 5=/mnt/d2/archive »
 ('archive_sftp_host',     '""'),
 ('archive_sftp_port',     '22'),
 ('archive_sftp_user',     '""'),
 ('archive_sftp_password', '""'),
 ('archive_sftp_path',     '"/"'),      -- dossier distant (doit exister)
 ('archive_cpu',           '"normal"')  -- normal | low | min
ON CONFLICT (key) DO NOTHING;
