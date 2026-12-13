// 3.16.0 — EPG gardé sur la durée du catch-up, import sans perte des programmes passés, replay et sous-titres du lecteur web.
import test from 'node:test';
import assert from 'node:assert/strict';
import { epgKeepDays, archiveHours, replaceOldProgrammes } from '../src/lib/epgWindow.js';
import { archiveRanges, replayCovered, replayRefusal, chooseSegments, replayPlaylist } from '../src/lib/replay.js';
import { shiftVtt, replayDays, programmesOfDay } from '../../frontend/client/watch/pure.js';

test('conservation de l\'EPG : plus longue durée de catch-up + 1 jour, 2 jours au minimum', () => {
  assert.equal(epgKeepDays(0), 2);          // aucune chaîne en catch-up : comme avant
  assert.equal(epgKeepDays(null), 2);
  assert.equal(epgKeepDays(24), 2);
  assert.equal(epgKeepDays(30), 3);         // 30 h = 2 jours entamés + 1
  assert.equal(epgKeepDays(120), 6);        // 5 jours + 1
  assert.equal(epgKeepDays(168), 8);
  assert.equal(archiveHours({ tv_archive_hours: 120, tv_archive_duration: 5 }), 120);
  assert.equal(archiveHours({ tv_archive_hours: 0, tv_archive_duration: 3 }), 72);
  assert.equal(archiveHours(null), 0);
});

// PostgreSQL embarqué (dépendance de développement) : absent d'une installation de production → test ignoré
let PGlite = null; try { ({ PGlite } = await import('@electric-sql/pglite')); } catch {}
test('import EPG : les programmes passés sont gardés, sans doublon', { skip: PGlite ? false : 'PostgreSQL embarqué non installé (npm ci sans --omit=dev)' }, async () => {
  const db = new PGlite();
  await db.query('CREATE TABLE epg_programmes (id BIGSERIAL PRIMARY KEY, source_id INTEGER NOT NULL, channel_id VARCHAR(255) NOT NULL, start_at TIMESTAMPTZ NOT NULL, stop_at TIMESTAMPTZ NOT NULL, title TEXT)');
  const base = Date.now(); const h = (n) => new Date(base + n * 3600e3); // même instant de référence pour l'ancien et le nouvel import
  const add = (src, ch, from, to, title) => db.query('INSERT INTO epg_programmes (source_id, channel_id, start_at, stop_at, title) VALUES ($1,$2,$3,$4,$5)', [src, ch, h(from), h(to), title]);
  // avant l'import : 4 jours de passé pour tf1, un programme en cours, du futur ; une chaîne que la source ne fournira plus ; une autre source
  await add(1, 'tf1', -96, -95, 'J-4'); await add(1, 'tf1', -50, -49, 'J-2'); await add(1, 'tf1', -26, -25, 'hier, ancien titre');
  await add(1, 'tf1', -1, 1, 'en cours, ancien'); await add(1, 'tf1', 5, 6, 'futur, ancien');
  await add(1, 'retiree', -30, -29, 'passé gardé'); await add(1, 'retiree', 3, 4, 'futur retiré');
  await add(2, 'tf1', -96, -95, 'autre source');
  const lastOld = (await db.query('SELECT COALESCE(max(id), 0) AS id FROM epg_programmes')).rows[0].id;
  // la source fournit tf1 à partir d'hier seulement
  await add(1, 'tf1', -26, -25, 'hier'); await add(1, 'tf1', -1, 1, 'en cours'); await add(1, 'tf1', 5, 6, 'futur');
  await replaceOldProgrammes(db, 1, lastOld);
  const titles = async (src, ch) => (await db.query('SELECT title FROM epg_programmes WHERE source_id=$1 AND channel_id=$2 ORDER BY start_at', [src, ch])).rows.map((r) => r.title);
  assert.deepEqual(await titles(1, 'tf1'), ['J-4', 'J-2', 'hier', 'en cours', 'futur']); // passé gardé, pas de doublon, titres de la source
  assert.deepEqual(await titles(1, 'retiree'), ['passé gardé']);
  assert.deepEqual(await titles(2, 'tf1'), ['autre source']);
  // un second import identique ne change rien
  const last2 = (await db.query('SELECT max(id) AS id FROM epg_programmes')).rows[0].id;
  await add(1, 'tf1', -26, -25, 'hier'); await add(1, 'tf1', -1, 1, 'en cours'); await add(1, 'tf1', 5, 6, 'futur');
  await replaceOldProgrammes(db, 1, last2);
  assert.deepEqual(await titles(1, 'tf1'), ['J-4', 'J-2', 'hier', 'en cours', 'futur']);
  await db.close();
});

test('replay : programme couvert ou non par l\'archive', () => {
  const T = 1_800_000_000; const now = (T + 4 * 3600) * 1000; const ms = (s) => (T + s) * 1000;
  // archive : 1 h continue, un trou de 30 min, puis 1 h
  const times = []; for (let s = 0; s < 3600; s += 60) times.push(T + s); for (let s = 5400; s < 9000; s += 60) times.push(T + s);
  const ranges = archiveRanges(times, 60);
  assert.deepEqual(ranges, [{ start: T, end: T + 3600 }, { start: T + 5400, end: T + 9000 }]);
  assert.equal(replayCovered(ms(0), ms(3600), ranges, now), true);       // entièrement enregistré
  assert.equal(replayCovered(ms(600), ms(3500), ranges, now), true);
  assert.equal(replayCovered(ms(3600), ms(5400), ranges, now), false);   // dans le trou
  assert.equal(replayCovered(ms(1800), ms(5400), ranges, now), false);   // à moitié enregistré
  assert.equal(replayCovered(ms(-7200), ms(-3600), ranges, now), false); // avant le début de l'archive
  assert.equal(replayCovered(ms(0), ms(3300), archiveRanges(times.filter((t) => t !== T + 120), 60), now), true); // une minute manquante : toléré
  // programme en cours : jugé sur la partie déjà diffusée
  assert.equal(replayCovered(ms(5400), ms(20000), ranges, ms(9000)), true);
  assert.equal(replayCovered(ms(8990), ms(20000), ranges, ms(9000)), false); // commencé il y a 10 secondes
  assert.equal(replayCovered(ms(0), ms(3600), [], now), false);
});

test('replay : contrôle d\'accès', () => {
  const now = Date.UTC(2026, 11, 13, 12); const H = 3600e3; const stream = { id: 7 };
  const ok = { status: 'Active', inBouquet: true, stream, hours: 120, now };
  assert.equal(replayRefusal(ok), null);                                                        // liste des programmes
  assert.equal(replayRefusal({ ...ok, start: now - 3 * H, stop: now - 2 * H }), null);          // lecture
  assert.equal(replayRefusal({ ...ok, start: now - H, stop: now + H }), null);                  // programme en cours
  assert.deepEqual(replayRefusal({ ...ok, status: 'Expired' }), { code: 403, error: 'Abonnement expiré' });
  assert.equal(replayRefusal({ ...ok, status: 'Disabled' }).code, 403);
  assert.equal(replayRefusal({ ...ok, status: 'Banned', start: now - 3 * H, stop: now - 2 * H }).code, 403);
  assert.deepEqual(replayRefusal({ ...ok, inBouquet: false }), { code: 403, error: 'Chaîne hors de votre abonnement' });
  assert.equal(replayRefusal({ ...ok, inBouquet: false, start: now - 3 * H, stop: now - 2 * H }).code, 403);
  assert.equal(replayRefusal({ ...ok, hours: 0 }).code, 404);                                   // chaîne sans catch-up
  assert.equal(replayRefusal({ ...ok, stream: null }).code, 404);                               // chaîne désactivée ou inconnue
  assert.equal(replayRefusal({ ...ok, start: now - 200 * H, stop: now - 199 * H }).code, 404);  // plus ancien que le catch-up
  assert.equal(replayRefusal({ ...ok, start: now + H, stop: now + 2 * H }).code, 400);          // pas encore commencé
  assert.equal(replayRefusal({ ...ok, start: now - 2 * H, stop: now - 3 * H }).code, 400);      // fin avant le début
  assert.equal(replayRefusal({ ...ok, start: now - 30 * H, stop: now - 2 * H }).code, 400);     // plus de 24 h
  assert.equal(replayRefusal({ ...ok, start: NaN, stop: now }).code, 400);
});

test('replay : fichiers choisis et playlist', () => {
  const files = [0, 60, 120, 180, 240].map((s) => ({ t: (1_800_000_000 + s) * 1000 }));
  const start = (1_800_000_000 + 90) * 1000;
  const chosen = chooseSegments(files, start, start + 100_000, 60_000);
  assert.deepEqual(chosen.map((x) => x.t / 1000 - 1_800_000_000), [60, 120, 180]);
  const m3u = replayPlaylist(chosen, 60_000, start, (x) => `${x.t / 1000}.ts`);
  assert.match(m3u, /^#EXTM3U\n/); assert.match(m3u, /#EXT-X-START:TIME-OFFSET=30\.0,PRECISE=YES/); assert.match(m3u, /#EXT-X-ENDLIST\n$/);
  assert.equal(m3u.match(/#EXT-X-DISCONTINUITY/g).length, 2);
  assert.deepEqual(m3u.split('\n').filter((l) => l.endsWith('.ts')), ['1800000060.ts', '1800000120.ts', '1800000180.ts']);
  assert.deepEqual(chooseSegments(files, start + 3600e3, start + 7200e3, 60_000), []);
});

test('sous-titres : décalage du WebVTT (reprise de lecture)', () => {
  const vtt = 'WEBVTT\n\n00:00:05.000 --> 00:00:07.500\nDéjà passé\n\n00:09:58.000 --> 00:10:03.000 line:80%\nÀ cheval\n\n1\n01:00:00.000 --> 01:00:02.250\n<i>Plus tard</i>\nsur deux lignes\n';
  assert.equal(shiftVtt(vtt, 0).trim(), vtt.trim());
  const out = shiftVtt(vtt, -600);
  assert.match(out, /^WEBVTT\n\n/);
  assert.ok(!out.includes('Déjà passé'));
  assert.ok(out.includes('00:00:00.000 --> 00:00:03.000 line:80%\nÀ cheval'));
  assert.ok(out.includes('1\n00:50:00.000 --> 00:50:02.250\n<i>Plus tard</i>\nsur deux lignes'));
  assert.ok(shiftVtt('WEBVTT\r\n\r\n00:05.000 --> 00:06.000\r\nCourt\r\n', 10).includes('00:00:15.000 --> 00:00:16.000\nCourt'));
});

test('replay : jours proposés selon la durée de catch-up', () => {
  const now = new Date(2026, 11, 13, 15, 0).getTime();
  const days = replayDays(120, now);
  assert.equal(days.length, 6); // aujourd'hui + 5 jours (le dernier en partie)
  assert.deepEqual(days.map((d) => d.key).slice(0, 2), ['2026-12-13', '2026-12-12']);
  assert.equal(days.at(-1).key, '2026-12-08');
  assert.equal(replayDays(24, now).length, 2);
  assert.equal(replayDays(10, now).length, 1);
  const progs = [{ start: new Date(2026, 11, 12, 23, 30).toISOString() }, { start: new Date(2026, 11, 13, 0, 10).toISOString() }];
  assert.equal(programmesOfDay(progs, '2026-12-12').length, 1);
  assert.deepEqual(programmesOfDay(progs, '2026-12-01'), []);
});
