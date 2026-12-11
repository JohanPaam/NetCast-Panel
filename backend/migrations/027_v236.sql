-- v2.3.6 : journalisation des changements de qualité désactivable par stream
ALTER TABLE streams ADD COLUMN IF NOT EXISTS log_quality_changes BOOLEAN NOT NULL DEFAULT true;
