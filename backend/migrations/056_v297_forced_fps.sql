-- v2.9.7 : cadence d'images déclarée / forcée par flux (NULL = auto). Affichage + étiquette qualité ; imposée en sortie (-r) quand le flux est réencodé.
ALTER TABLE streams ADD COLUMN IF NOT EXISTS forced_fps INTEGER;
