-- v2.8.0 : mode par serveur sur chaque flux : { "<server_id>": "active" | "on_demand" } (absent = non diffusé par ce serveur)
ALTER TABLE streams ADD COLUMN IF NOT EXISTS server_modes JSONB NOT NULL DEFAULT '{}';
