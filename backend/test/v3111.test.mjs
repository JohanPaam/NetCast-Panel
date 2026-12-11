import test from 'node:test';
import assert from 'node:assert/strict';
import { splitVolume, parseEpisode, detectEpisode } from '../src/services/tmdbService.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('splitVolume : le volume en fin de nom devient la saison', () => {
  assert.deepEqual(splitVolume('Les Contes de la Crypte-Vol 10'), { series: 'Les Contes de la Crypte', season: 10 });
  assert.deepEqual(splitVolume('Nom - Volume 2'), { series: 'Nom', season: 2 });
  assert.deepEqual(splitVolume('Nom Saison 4'), { series: 'Nom', season: 4 });
  assert.deepEqual(splitVolume('Nom (Tome 3)'), { series: 'Nom', season: 3 });
  assert.deepEqual(splitVolume('Nom Vol.7'), { series: 'Nom', season: 7 });
  for (const plain of ['Mr Robot', 'Volume', 'Vol 1', 'Révolution 2', 'Les 100']) assert.equal(splitVolume(plain).season, null, plain);
});

test('import : les volumes d\'une même série tombent dans la même série, une saison par volume', () => {
  const a = parseEpisode('Les Contes de la Crypte-Vol 1 S01E02.mkv'), b = parseEpisode('Les Contes de la Crypte-Vol 12 S01E02.mkv');
  assert.deepEqual([a.series, a.season, a.episode], ['Les Contes de la Crypte', 1, 2]);
  assert.deepEqual([b.series, b.season, b.episode], ['Les Contes de la Crypte', 12, 2]);
  assert.deepEqual((({ series, season, episode }) => [series, season, episode])(parseEpisode('Les Contes de la Crypte-Vol 3 E03')), ['Les Contes de la Crypte', 3, 3]);
  const d = detectEpisode('/vod/Les Contes de la Crypte-Vol 5/E02.mkv'); assert.deepEqual([d.series, d.season, d.episode], ['Les Contes de la Crypte', 5, 2]);
  // inchangé : série normale, vraie saison dans le fichier, dossier de saison
  assert.deepEqual((({ series, season, episode }) => [series, season, episode])(parseEpisode('Mr.Robot.S02E05.1080p.mkv')), ['Mr Robot', 2, 5]);
  assert.deepEqual((({ series, season }) => [series, season])(parseEpisode('Nom Vol 2 S03E01')), ['Nom', 3]);
  const e = detectEpisode('/vod/Mr.Robot/S01/S01.E01.mkv'); assert.deepEqual([e.series, e.season, e.episode], ['Mr Robot', 1, 1]);
});
