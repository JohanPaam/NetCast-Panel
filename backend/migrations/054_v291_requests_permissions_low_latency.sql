-- v2.9.1 : (1) regroupement des demandes d'ajout par identifiant TMDB
--          (2) permissions granulaires par utilisateur du panel
--          (3) mode « faible latence » activable par le client (espace client)

-- (1) Index de regroupement tmdb_id + kind (ajout film / série)
CREATE INDEX IF NOT EXISTS idx_client_requests_tmdb ON client_requests(tmdb_id, kind)
  WHERE tmdb_id IS NOT NULL AND kind IN ('add_movie','add_series');

-- (1) Un groupe TMDB = une seule demande côté panel : on aligne les statuts des demandes existantes d'un même groupe
--     sur la décision admin la plus récente (un statut choisi par l'admin l'emporte sur « en attente ») (aucune demande n'est supprimée).
UPDATE client_requests r
SET status = s.status, status_changed_at = COALESCE(s.status_changed_at, r.status_changed_at), admin_note = COALESCE(r.admin_note, s.admin_note), updated_at = now()
FROM (
  SELECT DISTINCT ON (tmdb_id, kind) tmdb_id, kind, status, status_changed_at, admin_note
  FROM client_requests
  WHERE tmdb_id IS NOT NULL AND kind IN ('add_movie','add_series')
  ORDER BY tmdb_id, kind, (status <> 'pending') DESC, status_changed_at DESC NULLS LAST, updated_at DESC NULLS LAST, id DESC
) s
WHERE r.tmdb_id = s.tmdb_id AND r.kind = s.kind AND r.status <> s.status;

-- (2) Permissions granulaires (JSONB, ex. {"streams_restart":true,"streams_sources":true})
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}';

-- (3) Mode faible latence choisi par le client
ALTER TABLE lines ADD COLUMN IF NOT EXISTS low_latency_mode BOOLEAN NOT NULL DEFAULT FALSE;
