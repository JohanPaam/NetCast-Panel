-- v2.9.23 : emplacement de chaque service pour un domaine d'edge : { client:'edge'|'main', showcase:'edge'|'main', api:'edge'|'main', panel:'main' }
ALTER TABLE domains ADD COLUMN IF NOT EXISTS placement JSONB;
-- valeurs déduites de l'ancien mode
UPDATE domains SET placement = CASE mode
  WHEN 'proxy' THEN '{"client":"main","showcase":"main","api":"main","panel":"main"}'::jsonb
  WHEN 'host'  THEN '{"client":"edge","showcase":"edge","api":"main","panel":"main"}'::jsonb
  ELSE '{"client":"edge","showcase":"edge","api":"edge","panel":"main"}'::jsonb END
WHERE placement IS NULL AND server_id IN (SELECT id FROM servers WHERE type <> 'main');
