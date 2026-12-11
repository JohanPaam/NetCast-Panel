-- v2.3.25 : plateforme / type de bug en texte long (import de l'ancien site : « Crunchyroll, Crunchyroll Amazon Channel »…)
ALTER TABLE client_requests ALTER COLUMN platform TYPE TEXT;
ALTER TABLE client_requests ALTER COLUMN bug_type TYPE TEXT;
ALTER TABLE client_requests ALTER COLUMN username TYPE TEXT;
