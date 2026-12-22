-- 3.19.0 — alertes Discord : désactivées par défaut ; chaque type est coché, avec son seuil, pour le jour où elles sont activées.
INSERT INTO settings (key, value) VALUES
 ('alerts_enabled', 'false'), ('alerts_webhook', '""'), ('alerts_remind_hours', '6'), ('alerts_min_minutes', '2'),
 ('alerts_on_limit', 'true'), ('alerts_limit_pct', '85'), ('alerts_cpu_pct', '90'), ('alerts_cpu_minutes', '5'),
 ('alerts_on_offline', 'true'), ('alerts_offline_minutes', '3'),
 ('alerts_on_stream', 'true'), ('alerts_stream_minutes', '5'),
 ('alerts_on_disk', 'true'), ('alerts_disk_gb', '10'), ('alerts_disk_pct', '10'),
 ('alerts_on_ssl', 'true'), ('alerts_ssl_days', '14'),
 ('alerts_on_backup', 'true'), ('alerts_backup_days', '2'),
 ('alerts_on_update', 'true')
ON CONFLICT (key) DO NOTHING;
