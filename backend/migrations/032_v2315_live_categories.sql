-- v2.3.15 : catégorie principale des chaînes = une catégorie LIVE existante (les apps masquent une chaîne dont category_id
-- ne figure pas dans get_live_categories : catégorie supprimée, id d'une catégorie film/série après import…)
UPDATE streams s SET category_ids = COALESCE((SELECT array_agg(x ORDER BY array_position(s.category_ids, x)) FROM unnest(s.category_ids) x JOIN categories c ON c.id = x AND c.type = 'live'), '{}')
 WHERE s.system_key IS NULL AND EXISTS (SELECT 1 FROM unnest(s.category_ids) x WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = x AND c.type = 'live'));
UPDATE streams s SET category_id = CASE WHEN cardinality(category_ids) > 0 THEN category_ids[1] ELSE NULL END
 WHERE s.system_key IS NULL AND (category_id IS DISTINCT FROM (CASE WHEN cardinality(category_ids) > 0 THEN category_ids[1] ELSE NULL END));
