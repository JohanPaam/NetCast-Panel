-- 3.22.0 — règles d'accès. Rejouable sans effet.
-- user-agents bloqués : deux modes. Les règles existantes restent en « contient » (aucun changement de comportement).
ALTER TABLE blocked_user_agents ADD COLUMN IF NOT EXISTS mode VARCHAR(8) NOT NULL DEFAULT 'contains';
UPDATE blocked_user_agents SET pattern = btrim(pattern) WHERE pattern <> btrim(pattern);
-- historique des connexions : ASN de chaque connexion (0 = recherché mais inconnu de la base ; vide = connexion d'avant cette version)
ALTER TABLE line_activity ADD COLUMN IF NOT EXISTS asn INTEGER;
-- motifs ISP / ASN nettoyés : « as14061 », « AS 14061 », « 14061 » → « AS14061 » ; espaces autour d'un nom retirés
UPDATE blocked_isps SET pattern = 'AS' || ltrim(regexp_replace(pattern, '\D', '', 'g'), '0')
 WHERE pattern ~* '^\s*(as)?\s*\d{1,10}\s*$' AND pattern ~ '[1-9]'
   AND pattern <> 'AS' || ltrim(regexp_replace(pattern, '\D', '', 'g'), '0');
UPDATE blocked_isps SET pattern = btrim(pattern) WHERE pattern <> btrim(pattern);
-- liste d'autorisation : seules les formes « AS… » sont nettoyées
UPDATE access_allowlist SET value = 'AS' || ltrim(regexp_replace(value, '\D', '', 'g'), '0')
 WHERE value ~* '^\s*as\s*\d{1,10}\s*$' AND value ~ '[1-9]'
   AND value <> 'AS' || ltrim(regexp_replace(value, '\D', '', 'g'), '0');
UPDATE access_allowlist SET value = btrim(value) WHERE value <> btrim(value);
