-- v2.4.5 : liens HTTP des films / épisodes : espaces encodés (%20) à l'enregistrement (boîte VOD, import massif, saisie manuelle)
CREATE OR REPLACE FUNCTION vod_source_encode_spaces() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.source IS NOT NULL AND NEW.source ~* '^https?://' AND position(' ' in NEW.source) > 0 THEN
    NEW.source := replace(NEW.source, ' ', '%20');
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_movies_source_spaces ON movies;
CREATE TRIGGER trg_movies_source_spaces BEFORE INSERT OR UPDATE OF source ON movies FOR EACH ROW EXECUTE FUNCTION vod_source_encode_spaces();
DROP TRIGGER IF EXISTS trg_episodes_source_spaces ON episodes;
CREATE TRIGGER trg_episodes_source_spaces BEFORE INSERT OR UPDATE OF source ON episodes FOR EACH ROW EXECUTE FUNCTION vod_source_encode_spaces();
UPDATE movies SET source = replace(source, ' ', '%20') WHERE source ~* '^https?://' AND position(' ' in source) > 0;
UPDATE episodes SET source = replace(source, ' ', '%20') WHERE source ~* '^https?://' AND position(' ' in source) > 0;
