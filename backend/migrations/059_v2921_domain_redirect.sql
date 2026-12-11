-- v2.9.21 : redirection 301 d'un domaine vers un autre (ex. ancien.exemple.com → nouveau.exemple.com)
ALTER TABLE domains ADD COLUMN IF NOT EXISTS redirect_to VARCHAR(255);
