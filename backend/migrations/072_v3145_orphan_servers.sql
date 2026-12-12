-- v3.14.5 : retire partout les numéros de serveurs qui n'existent plus dans la table servers.
-- Sans effet si tout est propre (rejouable) ; exécuté aussi à chaque suppression de serveur (serverService.removeServers).
UPDATE streams s SET server_ids = ARRAY(SELECT x FROM unnest(s.server_ids) WITH ORDINALITY u(x, o) WHERE x IN (SELECT id FROM servers) ORDER BY o)
 WHERE EXISTS (SELECT 1 FROM unnest(s.server_ids) x WHERE x NOT IN (SELECT id FROM servers));
-- modes par serveur : { "<id serveur>": mode }
UPDATE streams s SET server_modes = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(s.server_modes) e(k, v) WHERE k IN (SELECT id::text FROM servers))
 WHERE EXISTS (SELECT 1 FROM jsonb_object_keys(s.server_modes) k WHERE k NOT IN (SELECT id::text FROM servers));
-- relais : { "<id serveur>": <id serveur source> } — retiré si la destination ou la source a disparu
UPDATE streams s SET relay_map = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(s.relay_map) e(k, v)
                                   WHERE k IN (SELECT id::text FROM servers) AND (v #>> '{}') IN (SELECT id::text FROM servers))
 WHERE EXISTS (SELECT 1 FROM jsonb_each(s.relay_map) e(k, v) WHERE k NOT IN (SELECT id::text FROM servers) OR (v #>> '{}') NOT IN (SELECT id::text FROM servers));
UPDATE streams SET tv_archive_server_id = NULL WHERE tv_archive_server_id IS NOT NULL AND tv_archive_server_id NOT IN (SELECT id FROM servers);
UPDATE movies m SET server_ids = ARRAY(SELECT x FROM unnest(m.server_ids) WITH ORDINALITY u(x, o) WHERE x IN (SELECT id FROM servers) ORDER BY o)
 WHERE EXISTS (SELECT 1 FROM unnest(m.server_ids) x WHERE x NOT IN (SELECT id FROM servers));
UPDATE episodes e SET server_ids = ARRAY(SELECT x FROM unnest(e.server_ids) WITH ORDINALITY u(x, o) WHERE x IN (SELECT id FROM servers) ORDER BY o)
 WHERE EXISTS (SELECT 1 FROM unnest(e.server_ids) x WHERE x NOT IN (SELECT id FROM servers));
UPDATE lines SET forced_server_id = NULL WHERE forced_server_id IS NOT NULL AND forced_server_id NOT IN (SELECT id FROM servers);
UPDATE users SET forced_server_id = NULL WHERE forced_server_id IS NOT NULL AND forced_server_id NOT IN (SELECT id FROM servers);
