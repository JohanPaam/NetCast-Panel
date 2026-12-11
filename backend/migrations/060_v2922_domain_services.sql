-- v2.9.22 : services autorisés par domaine (NULL = tout). Valeurs : client, showcase, api, panel
ALTER TABLE domains ADD COLUMN IF NOT EXISTS services JSONB;
