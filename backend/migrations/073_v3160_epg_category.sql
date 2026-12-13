-- 3.16.0 — la catégorie des programmes EPG était enregistrée précédée de « null » (« nullTéléfilm »).
-- L'import est corrigé ; ceci répare les programmes déjà en base. Rejouable sans effet.
UPDATE epg_programmes SET category = NULLIF(substr(category, 5), '') WHERE category LIKE 'null%';
