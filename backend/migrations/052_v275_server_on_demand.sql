-- v2.7.5 : on-demand par serveur (edge) : tous les flux y démarrent à la demande et s'arrêtent sans spectateur
ALTER TABLE servers ADD COLUMN IF NOT EXISTS on_demand BOOLEAN NOT NULL DEFAULT false;
