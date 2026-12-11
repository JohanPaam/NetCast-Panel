-- v2.9.17 : rôle fonctionnel d'un domaine : any (tous usages) | xtream (connexion lecteurs / liens M3U) | admin (panel admin) |
--           client (espace client) | showcase (site vitrine) | reseller (domaine d'un revendeur)
ALTER TABLE domains ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'any';
UPDATE domains SET kind='admin' WHERE is_admin AND kind='any';
UPDATE domains SET kind='client' WHERE kind='any' AND name = (SELECT btrim(value #>> '{}', '"') FROM settings WHERE key='client_portal_domain');
UPDATE domains SET kind='showcase' WHERE kind='any' AND name = (SELECT btrim(value #>> '{}', '"') FROM settings WHERE key='showcase_domain');
UPDATE domains SET kind='xtream' WHERE kind='any' AND ('http://' || name = (SELECT btrim(value #>> '{}', '"') FROM settings WHERE key='player_public_url') OR 'https://' || name = (SELECT btrim(value #>> '{}', '"') FROM settings WHERE key='player_public_url'));
UPDATE domains SET kind='reseller' WHERE kind='any' AND owner_id IS NOT NULL;
