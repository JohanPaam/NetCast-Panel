// 3.21.0 — espace client : verdict du test de connexion, rappel d'expiration à envoyer, reprise de lecture, contrôles d'accès
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { speedVerdict, cleanMeasure, reminderDue, uniqDays, progressState, cleanProgress, nextEpisode, continueList } from '../src/lib/clientRules.js';

test.after(() => setTimeout(() => process.exit(), 50));
const DAY = 86400e3, NOW = Date.parse('2030-03-10T12:00:00Z');
const src = (p) => fs.readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), 'utf8');

test('test de connexion : verdict en clair', () => {
  assert.deepEqual(speedVerdict([]), { level: 'none', mbps: null, latency_ms: null, advice: 'retry' });
  assert.equal(speedVerdict([{ error: 'timeout' }, { mbps: 0 }]).level, 'none');
  assert.deepEqual(speedVerdict([{ mbps: 48.2, latency_ms: 22 }]), { level: 'ok', mbps: 48.2, latency_ms: 22, advice: 'none' });
  assert.equal(speedVerdict([{ mbps: 10, latency_ms: 30 }]).level, 'ok');
  assert.deepEqual(speedVerdict([{ mbps: 7, latency_ms: 40 }]), { level: 'limit', mbps: 7, latency_ms: 40, advice: 'wifi_or_mobile' });
  assert.deepEqual(speedVerdict([{ mbps: 2.5, latency_ms: 60 }]), { level: 'bad', mbps: 2.5, latency_ms: 60, advice: 'wifi' });
  assert.equal(speedVerdict([{ mbps: 30, latency_ms: 400 }]).advice, 'vpn', 'bon débit mais forte latence : VPN ou réseau mobile');
  // on juge sur le meilleur serveur, les serveurs en erreur sont ignorés
  assert.equal(speedVerdict([{ mbps: 3, latency_ms: 20 }, { error: 'x' }, { mbps: 25, latency_ms: 35 }]).mbps, 25);
});
test('test de connexion : les mesures reçues du navigateur sont bornées', () => {
  assert.deepEqual(cleanMeasure({ latency_ms: 12.34, mbps: 55.55 }), { latency_ms: 12.3, mbps: 55.6, error: null });
  assert.deepEqual(cleanMeasure({ latency_ms: -1, mbps: 'abc' }), { latency_ms: null, mbps: null, error: null });
  assert.equal(cleanMeasure({ mbps: 1e12 }).mbps, 10000);
  assert.equal(cleanMeasure({ error: 'x'.repeat(500) }).error.length, 80);
});

const L = (daysLeft, extra = {}) => ({ exp_date: new Date(NOW + daysLeft * DAY).toISOString(), email: 'client@example.test', enabled: true, is_trial: false, ...extra });
test('rappel d\'expiration : quel palier envoyer', () => {
  assert.equal(reminderDue(L(10), {}, NOW), null, 'trop tôt');
  assert.deepEqual(reminderDue(L(6.5), {}, NOW), { tier: 7, days_left: 7 });
  assert.deepEqual(reminderDue(L(2.2), { sent: [7] }, NOW), { tier: 3, days_left: 3 });
  assert.deepEqual(reminderDue(L(0.5), { sent: [7, 3] }, NOW), { tier: 1, days_left: 1 });
  assert.deepEqual(reminderDue(L(-0.2), { sent: [7, 3, 1] }, NOW), { tier: 0, days_left: 0 }, 'le jour de l\'expiration');
  assert.equal(reminderDue(L(-0.2), { dayOf: false }, NOW), null);
  assert.equal(reminderDue(L(-3), {}, NOW), null, 'expirée depuis plusieurs jours : plus rien');
});
test('rappel d\'expiration : un seul envoi par palier, jamais de retour en arrière', () => {
  assert.equal(reminderDue(L(6), { sent: [7] }, NOW), null);
  assert.equal(reminderDue(L(2), { sent: [3] }, NOW), null);
  assert.equal(reminderDue(L(5), { sent: [3] }, NOW), null, 'un palier plus proche est déjà parti');
  assert.equal(reminderDue(L(-0.1), { sent: [0] }, NOW), null);
  // panel arrêté plusieurs jours : seul le palier le plus proche part, pas les trois
  assert.deepEqual(reminderDue(L(0.8), { sent: [] }, NOW), { tier: 1, days_left: 1 });
  // renouvellement : la date de fin change, les paliers déjà envoyés ne comptent plus (sent est lu pour la nouvelle date)
  assert.deepEqual(reminderDue(L(6), { sent: [] }, NOW), { tier: 7, days_left: 6 });
});
test('rappel d\'expiration : qui n\'est pas prévenu', () => {
  assert.equal(reminderDue(L(2, { email: '' }), {}, NOW), null, 'sans e-mail');
  assert.equal(reminderDue(L(2, { enabled: false }), {}, NOW), null, 'line désactivée');
  assert.equal(reminderDue(L(2), { optOut: true }, NOW), null, 'client désinscrit');
  assert.equal(reminderDue(L(2, { is_trial: true }), {}, NOW), null, 'essai');
  assert.deepEqual(reminderDue(L(2, { is_trial: true }), { trials: true }, NOW), { tier: 3, days_left: 2 });
  assert.equal(reminderDue({ email: 'a@example.test', enabled: true }, {}, NOW), null, 'sans date de fin');
  assert.deepEqual(uniqDays([3, '7', 3, 0, -1, 'x', 1, 9999]), [7, 3, 1]);
  assert.deepEqual(reminderDue(L(20), { days: [30, 7] }, NOW), { tier: 30, days_left: 20 }, 'paliers personnalisés');
});

test('reprise : à reprendre, terminé, à peine commencé', () => {
  assert.equal(progressState(30, 6000), 'none');
  assert.equal(progressState(600, 6000), 'resume');
  assert.equal(progressState(5399, 6000), 'resume');
  assert.equal(progressState(5400, 6000), 'done', '90 %');
  assert.equal(progressState(600, 0), 'resume', 'durée inconnue');
});
test('reprise : positions reçues du lecteur', () => {
  assert.deepEqual(cleanProgress({ kind: 'movie', id: '12', pos: 100.7, dur: 5000 }), { kind: 'movie', id: 12, pos: 100, dur: 5000 });
  assert.deepEqual(cleanProgress({ kind: 'episode', id: 3, pos: 9000, dur: 3000 }), { kind: 'episode', id: 3, pos: 3000, dur: 3000 });
  for (const bad of [{ kind: 'live', id: 1, pos: 1 }, { kind: 'movie', id: 0, pos: 1 }, { kind: 'movie', id: 1, pos: -5 }, { kind: 'movie', id: 1, pos: 'x' }, { kind: 'movie', id: 1, pos: 1e9 }, null]) assert.equal(cleanProgress(bad), null);
});
test('reprise : épisode suivant et rangée « Continuer à regarder »', () => {
  const eps = [{ id: 13, season: 2, episode: 1 }, { id: 11, season: 1, episode: 1 }, { id: 12, season: 1, episode: 2 }];
  assert.equal(nextEpisode(eps, 11).id, 12); assert.equal(nextEpisode(eps, 12).id, 13, 'saison suivante'); assert.equal(nextEpisode(eps, 13), null); assert.equal(nextEpisode(eps, 99), null);
  const at = (h) => new Date(NOW - h * 3600e3).toISOString();
  const rows = [
    { kind: 'movie', id: 1, pos: 1200, dur: 6000, at: at(5) },                 // à reprendre
    { kind: 'movie', id: 2, pos: 5900, dur: 6000, at: at(1) },                 // terminé : absent
    { kind: 'movie', id: 3, pos: 20, dur: 6000, at: at(2) },                   // à peine commencé : absent
    { kind: 'episode', id: 12, series_id: 7, pos: 2500, dur: 2600, at: at(3) }, // terminé → épisode suivant
    { kind: 'episode', id: 11, series_id: 7, pos: 300, dur: 2600, at: at(30) }, // plus ancien, même série : ignoré
    { kind: 'episode', id: 21, series_id: 8, pos: 700, dur: 2600, at: at(4) },  // à reprendre
    { kind: 'episode', id: 31, series_id: 9, pos: 2590, dur: 2600, at: at(6) }, // dernier épisode terminé : absent
  ];
  const list = continueList(rows, { 7: eps, 8: [{ id: 21, season: 1, episode: 1 }], 9: [{ id: 31, season: 1, episode: 1 }] });
  assert.deepEqual(list.map((x) => `${x.kind}:${x.id}${x.next ? ':suivant' : ''}`), ['episode:13:suivant', 'episode:21', 'movie:1']);
  assert.equal(continueList(rows, {}, 1).length, 1);
});

test('contrôles d\'accès : le client ne voit que ses données, le revendeur que ses lines', () => {
  const player = src('routes/clientPlayer.js'), portal = src('routes/clientPortal.js'), lines = src('routes/lines.js');
  // reprise : toutes les routes passent par clientAuth et ne lisent / écrivent que req.line.id (jamais un numéro de line reçu)
  const prog = player.slice(player.indexOf('// ---------- reprise de lecture (3.21.0)'), player.indexOf('// ---------- fin reprise de lecture'));
  assert.ok(prog.length > 200, 'bloc reprise trouvé');
  for (const r of prog.match(/app\.(get|post|delete)\('[^']+',[^\n]*/g)) assert.match(r, /preHandler: clientAuth/, r.slice(0, 50));
  assert.doesNotMatch(prog, /body\??\.line_id|query\??\.line_id|params\??\.line_id/);
  assert.match(prog, /req\.line\.id/);
  // test de connexion : démarrage et résultat réservés au client connecté ; la route de mesure exige un jeton
  const speed = portal.slice(portal.indexOf('// ---------- test de connexion (3.21.0)'), portal.indexOf('// ---------- fin test de connexion'));
  assert.ok(speed.length > 200, 'bloc test de connexion trouvé');
  assert.match(speed, /app\.post\('\/speedtest\/start', \{ preHandler: clientAuth/);
  assert.match(speed, /app\.post\('\/speedtest\/result', \{ preHandler: clientAuth/);
  const mes = player.slice(player.indexOf('// ---------- test de connexion : mesure (3.21.0)'), player.indexOf('// ---------- fin mesure')); assert.match(mes, /app\.get\('\/speedtest\/:token\/data'/); assert.equal((mes.match(/await speedToken\(req\.params\.token\)/g) || []).length, 2, 'ping et data exigent le jeton');
  assert.doesNotMatch(speed, /host|private_ip/, 'aucune adresse interne renvoyée au client');
  // côté panel : résultats et journal des rappels passent par la line « à portée » de l'utilisateur (revendeur = ses lines)
  assert.match(lines, /app\.get\('\/:id\/speedtests', \{ preHandler: auth \}, async \(req, reply\) => \{\s*const line = await scopedLine\(app, req, req\.params\.id\)/);
  assert.match(lines, /app\.get\('\/reminders\/log', \{ preHandler: auth \}[\s\S]{0,200}scopeUserIds/);
});
