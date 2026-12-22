// 3.20.0 — mode événement (décisions pures) et format de sortie imposé par serveur
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eventPhase, eventDecision, claim, release, revertAction, validateEvent, DRAIN_MAX_MS } from '../src/lib/eventRules.js';
import { serverOutput, resolveOutput } from '../src/services/lineAuth.js';

test.after(() => setTimeout(() => process.exit(), 50));
const MIN = 60e3, T = Date.parse('2030-06-01T20:00:00Z');
const EV = (state = 'planned', extra = {}) => ({ state, starts_at: new Date(T).toISOString(), ends_at: new Date(T + 120 * MIN).toISOString(), prestart_minutes: 10, revert_minutes: 15, ...extra });

test('événement : phases d\'après l\'heure', () => {
  assert.equal(eventPhase(EV(), T - 11 * MIN), 'planned');
  assert.equal(eventPhase(EV(), T - 10 * MIN), 'prestart');
  assert.equal(eventPhase(EV(), T), 'running');
  assert.equal(eventPhase(EV(), T + 120 * MIN), 'running', 'fin passée, mais dans le délai de 15 min');
  assert.equal(eventPhase(EV(), T + 135 * MIN), 'ending');
  assert.equal(eventPhase(EV('planned', { revert_minutes: 0 }), T + 120 * MIN), 'ending');
});

test('événement : avant, pré-démarrage, en cours, fin', () => {
  assert.deepEqual(eventDecision(EV(), T - 60 * MIN), { phase: 'planned', steps: [], next: 'planned' });
  assert.deepEqual(eventDecision(EV(), T - 5 * MIN), { phase: 'prestart', steps: ['start_streams', 'keepalive'], next: 'prestart' });
  assert.deepEqual(eventDecision(EV('prestart'), T - 4 * MIN).steps, ['keepalive'], 'les chaînes ne sont pas redémarrées à chaque passage');
  assert.deepEqual(eventDecision(EV('prestart'), T), { phase: 'running', steps: ['activate', 'keepalive'], next: 'running' });
  assert.deepEqual(eventDecision(EV('running'), T + 30 * MIN), { phase: 'running', steps: ['keepalive'], next: 'running' });
  assert.deepEqual(eventDecision(EV('running'), T + 125 * MIN).steps, ['keepalive'], 'pendant le délai après la fin, tout reste en place');
  assert.deepEqual(eventDecision(EV('running'), T + 135 * MIN), { phase: 'ending', steps: ['revert'], next: 'ending' });
  assert.deepEqual(eventDecision(EV('ending'), T + 200 * MIN).steps, ['revert'], 'la fin continue jusqu\'à ce que tout soit remis');
  for (const s of ['done', 'cancelled']) assert.deepEqual(eventDecision(EV(s), T + 30 * MIN).steps, []);
});

test('événement : redémarrage du panel au milieu — ni perdu ni rejoué', () => {
  // état « en cours » relu en base après le redémarrage : seulement le maintien, aucune activation refaite
  assert.deepEqual(eventDecision(EV('running'), T + 40 * MIN).steps, ['keepalive']);
  // panel arrêté pendant le pré-démarrage, relancé après le début : rattrapage complet, une seule fois
  assert.deepEqual(eventDecision(EV('planned'), T + 5 * MIN), { phase: 'running', steps: ['start_streams', 'activate', 'keepalive'], next: 'running' });
  // panel arrêté pendant tout l'événement : rien n'est fait après coup
  assert.deepEqual(eventDecision(EV('planned'), T + 500 * MIN), { phase: 'ending', steps: ['missed'], next: 'done' });
  // panel arrêté entre le pré-démarrage et la fin : les chaînes démarrées sont rendues
  assert.deepEqual(eventDecision(EV('prestart'), T + 500 * MIN), { phase: 'ending', steps: ['revert'], next: 'ending' });
  // début repoussé après le pré-démarrage (bouton, modification) : pas de retour en arrière
  assert.deepEqual(eventDecision(EV('prestart'), T - 60 * MIN).steps, ['keepalive']);
});

test('événement : boutons Démarrer / Terminer / Prolonger (ils ne changent que les dates)', () => {
  const now = T - 300 * MIN;
  assert.equal(eventDecision(EV('planned', { starts_at: new Date(now).toISOString() }), now).next, 'running', 'Démarrer maintenant');
  assert.equal(eventDecision(EV('running', { ends_at: new Date(T + 10 * MIN).toISOString(), revert_minutes: 0 }), T + 10 * MIN).next, 'ending', 'Terminer maintenant');
  assert.equal(eventDecision(EV('running', { ends_at: new Date(T + 150 * MIN).toISOString() }), T + 140 * MIN).next, 'running', 'Prolonger de 30 min');
});

test('événement : chevauchement — la ressource reste active jusqu\'à la fin du dernier', () => {
  // A active la line 7 (désactivée avant) et le serveur 3
  const a = claim([7, 8], [7], []); assert.deepEqual(a, [7], 'la line 8 était déjà activée : A n\'en est pas responsable');
  // B commence pendant A et veut aussi la line 7 : elle est déjà activée, mais par A → B en hérite
  const b = claim([7, 9], [9], [a]); assert.deepEqual(b, [7, 9]);
  // A finit le premier : la line 7 est encore utilisée par B → gardée
  assert.deepEqual(release(a, [b]), { now: [], kept: [7] });
  // B finit : plus personne, tout ce dont il est responsable est remis
  assert.deepEqual(release(b, []), { now: [7, 9], kept: [] });
  // ordre inverse : B finit avant A
  assert.deepEqual(release(b, [a]), { now: [9], kept: [7] }); assert.deepEqual(release(a, []), { now: [7], kept: [] });
  assert.deepEqual(claim([1, 2], [], []), [], 'rien changé, rien à remettre');
});

test('événement : on ne remet que ce qu\'il a changé et que personne n\'a touché ; les lecteurs ne sont pas coupés', () => {
  assert.equal(revertAction({ stillOn: false, touchedByHand: false }), 'skip', 'déjà désactivée par quelqu\'un');
  assert.equal(revertAction({ stillOn: true, touchedByHand: true, viewers: 0 }), 'leave', 'modifiée à la main : laissée');
  assert.equal(revertAction({ stillOn: true, touchedByHand: false }), 'revert', 'serveur : retiré tout de suite');
  assert.equal(revertAction({ stillOn: true, touchedByHand: false, viewers: 3, waitedMs: 5 * MIN, gentle: true }), 'wait', 'line avec lecteurs : on attend');
  assert.equal(revertAction({ stillOn: true, touchedByHand: false, viewers: 0, waitedMs: 5 * MIN, gentle: true }), 'revert', 'plus de lecteur : désactivée');
  assert.equal(revertAction({ stillOn: true, touchedByHand: false, viewers: 3, waitedMs: DRAIN_MAX_MS, gentle: true }), 'revert', '2 h : fin de l\'attente');
});

test('événement : contrôle de la fiche', () => {
  const ok = { name: 'Finale', starts_at: new Date(T).toISOString(), ends_at: new Date(T + 120 * MIN).toISOString(), prestart_minutes: 10, revert_minutes: 15, stream_ids: [1] };
  assert.equal(validateEvent(ok, T - 1), null);
  assert.match(validateEvent({ ...ok, name: ' ' }, T - 1), /Nom/);
  assert.match(validateEvent({ ...ok, ends_at: ok.starts_at }, T - 1), /après le début/);
  assert.match(validateEvent(ok, T + 500 * MIN), /déjà passée/);
  assert.match(validateEvent({ ...ok, ends_at: new Date(T + 72 * 3600e3).toISOString() }, T - 1), /48 heures/);
  assert.match(validateEvent({ ...ok, prestart_minutes: -5 }, T - 1), /0 à 240/);
  assert.match(validateEvent({ ...ok, stream_ids: [] }, T - 1), /au moins/);
  assert.match(validateEvent({ ...ok, starts_at: 'demain' }, T - 1), /Dates/);
});

test('événements : toutes les routes sont réservées aux administrateurs', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../src/routes/events.js', import.meta.url)), 'utf8');
  assert.match(src, /const admin = app\.requireRole\('admin'\)/);
  const routes = src.match(/app\.(get|post|put|delete)\((`|')[^,]+,[^\n]*/g) || [];
  assert.ok(routes.length >= 6, `${routes.length} routes trouvées`);
  for (const r of routes) assert.match(r, /\{ preHandler: admin \}/, r.slice(0, 60));
});

test('sortie imposée par serveur : combinaisons line / serveur / restreamer / format demandé', () => {
  const both = { allowed_outputs: ['m3u8', 'ts'] }, onlyTs = { allowed_outputs: ['ts'] }, onlyHls = { allowed_outputs: ['m3u8'] }, none = { allowed_outputs: [] };
  const auto = { forced_output: '' }, ts = { forced_output: 'ts' }, hls = { forced_output: 'm3u8' };
  // serveur automatique : rien ne change
  for (const l of [both, onlyTs, onlyHls, none]) for (const e of ['ts', 'm3u8']) assert.equal(serverOutput(l, auto, e), e);
  assert.equal(serverOutput(both, undefined, 'ts'), 'ts'); assert.equal(serverOutput(both, { forced_output: 'mp4' }, 'ts'), 'ts', 'valeur inconnue ignorée');
  // serveur imposé, line sans restriction : le lecteur reçoit le format du serveur
  assert.equal(serverOutput(both, ts, 'm3u8'), 'ts'); assert.equal(serverOutput(both, hls, 'ts'), 'm3u8');
  assert.equal(serverOutput(none, ts, 'm3u8'), 'ts'); assert.equal(serverOutput(both, ts, 'ts'), 'ts'); assert.equal(serverOutput(both, hls, 'm3u8'), 'm3u8');
  // la restriction de la line passe avant celle du serveur (ext = format déjà décidé par la line)
  assert.equal(serverOutput(onlyHls, ts, resolveOutput(onlyHls, 'ts')), 'm3u8'); assert.equal(serverOutput(onlyHls, ts, 'm3u8'), 'm3u8');
  assert.equal(serverOutput(onlyTs, hls, resolveOutput(onlyTs, 'm3u8')), 'ts'); assert.equal(serverOutput(onlyTs, hls, 'ts'), 'ts');
  // restreamer : toujours .ts, quel que soit le serveur
  assert.equal(serverOutput(both, hls, 'ts', true), 'ts'); assert.equal(serverOutput(both, ts, 'ts', true), 'ts');
});
