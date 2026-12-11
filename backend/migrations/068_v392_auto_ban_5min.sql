-- 3.9.2 : ban automatique de 5 minutes au lieu de 60 (seulement si la valeur d'origine n'a pas été changée)
UPDATE settings SET value = '5'::jsonb, updated_at = now() WHERE key = 'auto_ban_minutes' AND value IN ('60'::jsonb, '"60"'::jsonb);
