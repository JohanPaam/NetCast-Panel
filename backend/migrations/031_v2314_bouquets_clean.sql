-- v2.3.14 : retire des bouquets les identifiants de streams / films / séries supprimés (comptes faux, entrées fantômes)
UPDATE bouquets b SET stream_ids = COALESCE((SELECT array_agg(x ORDER BY array_position(b.stream_ids, x)) FROM unnest(b.stream_ids) x WHERE EXISTS (SELECT 1 FROM streams s WHERE s.id = x)), '{}')
 WHERE EXISTS (SELECT 1 FROM unnest(b.stream_ids) x WHERE NOT EXISTS (SELECT 1 FROM streams s WHERE s.id = x));
UPDATE bouquets b SET movie_ids = COALESCE((SELECT array_agg(x ORDER BY array_position(b.movie_ids, x)) FROM unnest(b.movie_ids) x WHERE EXISTS (SELECT 1 FROM movies m WHERE m.id = x)), '{}')
 WHERE EXISTS (SELECT 1 FROM unnest(b.movie_ids) x WHERE NOT EXISTS (SELECT 1 FROM movies m WHERE m.id = x));
UPDATE bouquets b SET series_ids = COALESCE((SELECT array_agg(x ORDER BY array_position(b.series_ids, x)) FROM unnest(b.series_ids) x WHERE EXISTS (SELECT 1 FROM series s WHERE s.id = x)), '{}')
 WHERE EXISTS (SELECT 1 FROM unnest(b.series_ids) x WHERE NOT EXISTS (SELECT 1 FROM series s WHERE s.id = x));
