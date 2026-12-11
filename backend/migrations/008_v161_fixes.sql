-- v1.6.1 : le catch-up importé d'un autre panel n'est plus activé à l'insu de l'admin ; garde-fous disque ; retour automatique sur la source principale
UPDATE streams SET tv_archive_duration = 0 WHERE tv_archive_duration > 0 AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.target_type = 'streams' AND a.target_id = streams.id AND a.details::text LIKE '%tv_archive_duration%');
INSERT INTO settings (key, value) VALUES
 ('archive_min_free_gb',      '5'),     -- en dessous : plus d'enregistrement catch-up, purge des plus anciens segments
 ('source_failback_minutes',  '5'),     -- tous les N min, un stream tombé sur une source secondaire re-teste la source 1 et y revient
 ('hls_min_free_mb',          '300')
ON CONFLICT (key) DO NOTHING;
