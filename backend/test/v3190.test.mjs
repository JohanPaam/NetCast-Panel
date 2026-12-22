// 3.19.0 — alertes : décision (alerter, rappeler, résolu), regroupement des flux ; capacité : état et marges
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAlert, groupEvents, capacityState, diskLow } from '../src/lib/alertRules.js';
import { validWebhook } from '../src/services/discordStatus.js';
import { alertsTick, notifyAlert, _test_hold } from '../src/services/alerts.js';
import { _test_set } from '../src/lib/settings.js';
import { redis } from '../src/lib/redis.js';

test.after(() => setTimeout(() => process.exit(), 50));
const MIN = 60e3, H = 3600e3;

test('alerte : une par problème, après le délai minimum', () => {
  const o = { delayMs: 5 * MIN, remindMs: 6 * H };
  let r = decideAlert(null, true, 0, o); assert.equal(r.action, 'none'); assert.equal(r.state.since, 0);
  r = decideAlert(r.state, true, 4 * MIN, o); assert.equal(r.action, 'none', 'pas encore 5 min');
  r = decideAlert(r.state, true, 5 * MIN, o); assert.equal(r.action, 'alert');
  const alerted = r.state;
  for (const t of [6, 7, 60, 359]) assert.equal(decideAlert(alerted, true, t * MIN, o).action, 'none', `pas de seconde alerte à ${t} min`);
});

test('alerte : à-coup ignoré, sans message « résolu »', () => {
  const o = { delayMs: 5 * MIN };
  const r = decideAlert(null, true, 0, o);
  assert.deepEqual(decideAlert(r.state, false, 2 * MIN, o), { action: 'none', state: null });
  // le problème revient : le délai repart de zéro
  const again = decideAlert(null, true, 3 * MIN, o); assert.equal(again.state.since, 3 * MIN);
  assert.equal(decideAlert(again.state, true, 6 * MIN, o).action, 'none');
});

test('alerte : rappel au plus toutes les N heures, puis résolu', () => {
  const o = { delayMs: 0, remindMs: 6 * H };
  let r = decideAlert(null, true, 0, o); assert.equal(r.action, 'alert', 'délai 0 : alerte immédiate');
  assert.equal(decideAlert(r.state, true, 6 * H - 1, o).action, 'none');
  r = decideAlert(r.state, true, 6 * H, o); assert.equal(r.action, 'remind');
  assert.equal(decideAlert(r.state, true, 7 * H, o).action, 'none', 'le rappel repousse le suivant');
  assert.equal(decideAlert(r.state, true, 12 * H, o).action, 'remind');
  assert.deepEqual(decideAlert(r.state, false, 13 * H, o), { action: 'resolved', state: null });
  assert.equal(decideAlert(null, false, 14 * H, o).action, 'none', 'un seul « résolu »');
  assert.equal(decideAlert({ since: 0, alerted: 1, sent: 1 }, true, 99 * H, { remindMs: 0 }).action, 'none', 'rappels désactivés');
});

test('flux : plus de 5 en même temps = un seul message', () => {
  const ev = (n, action = 'alert') => Array.from({ length: n }, (_, i) => ({ action, type: 'stream', name: `Chaîne ${i + 1}`, title: `Flux « Chaîne ${i + 1} » en panne`, detail: 'x' }));
  assert.equal(groupEvents(ev(5)).length, 5, '5 flux : 5 messages');
  const g = groupEvents([...ev(12), { action: 'alert', type: 'offline', title: 'Serveur edge-test hors ligne', detail: '' }]);
  assert.equal(g.length, 2); assert.match(g[0].title, /^12 flux en panne/); assert.match(g[0].detail, /Chaîne 1, Chaîne 2/); assert.equal(g[1].type, 'offline');
  const mixed = groupEvents([...ev(8), ...ev(7, 'resolved')]);
  assert.equal(mixed.length, 2); assert.match(mixed[1].title, /^7 flux de nouveau en service/);
  assert.match(groupEvents(ev(40))[0].detail, /et 15 autres$/);
});

test('capacité : état, charge et marges', () => {
  assert.deepEqual(capacityState({ max_clients: 0, max_bandwidth_mbps: 0 }, { clients: 500, net_out_bps: 9e9 }), { state: 'none', ratio: null, margin_clients: null, margin_mbps: null });
  const ok = capacityState({ max_clients: 1000, max_bandwidth_mbps: 1000 }, { clients: 400, net_out_bps: 300e6 });
  assert.equal(ok.state, 'ok'); assert.equal(ok.ratio, 0.4); assert.equal(ok.margin_clients, 600); assert.equal(ok.margin_mbps, 700);
  assert.equal(capacityState({ max_clients: 1000 }, { clients: 850 }).state, 'near');
  assert.equal(capacityState({ max_clients: 1000 }, { clients: 849 }).state, 'ok');
  assert.equal(capacityState({ max_clients: 1000 }, { clients: 700 }, 70).state, 'near', 'seuil réglable');
  // la limite la plus chargée décide ; une seule limite configurée : l'autre marge reste inconnue
  const bw = capacityState({ max_clients: 0, max_bandwidth_mbps: 500 }, { clients: 9999, net_out_bps: 520e6 });
  assert.equal(bw.state, 'full'); assert.equal(bw.margin_clients, null); assert.equal(bw.margin_mbps, 0);
  assert.equal(capacityState({ max_clients: 100, max_bandwidth_mbps: 1000 }, { clients: 10, net_out_bps: 900e6 }).state, 'near');
});

test('disque presque plein : Go libres ou pourcentage', () => {
  const G = 1024 ** 3;
  assert.equal(diskLow(50 * G, 100 * G), false);
  assert.equal(diskLow(9 * G, 40 * G), true, 'moins de 10 Go');
  assert.equal(diskLow(80 * G, 1000 * G), true, 'moins de 10 %');
  assert.equal(diskLow(0, 0), false, 'taille inconnue : pas d\'alerte');
});

test('webhook des alertes : même validation que celui du status', () => {
  assert.equal(validWebhook('https://discord.com/api/webhooks/123456/abc-DEF_1'), true);
  for (const bad of ['', 'http://discord.com/api/webhooks/1/a', 'https://exemple.test/api/webhooks/1/a', 'https://discord.com.exemple.test/api/webhooks/1/a', 'https://discord.com/api/webhooks/1/a?x=1']) assert.equal(validWebhook(bad), false, bad);
});

const up = await Promise.race([redis.ping().then(() => true).catch(() => false), new Promise((r) => setTimeout(() => r(false), 800))]);
test('moteur : état gardé dans Redis, file d\'envoi, désactivation', { skip: !up && 'Redis injoignable' }, async () => {
  _test_hold(); await redis.del('alerts:state', 'alerts:queue');
  const queue = async () => (await redis.lrange('alerts:queue', 0, -1)).map((x) => JSON.parse(x));
  const P = (n) => Array.from({ length: n }, (_, i) => ({ key: `stream:${i + 1}`, type: 'stream', name: `Chaîne ${i + 1}`, title: `Flux « Chaîne ${i + 1} » en panne`, detail: 'en erreur', delayMin: 5 }));
  const off = { key: 'offline:2', type: 'offline', title: 'Serveur edge-test hors ligne', detail: '', delayMin: 0 };
  // désactivé (défaut) : rien, même avec des problèmes
  assert.deepEqual(await alertsTick(0, [off]), { skipped: true }); assert.equal((await queue()).length, 0);
  assert.equal(await notifyAlert('x'), false);
  _test_set('alerts_enabled', true); _test_set('alerts_webhook', 'https://discord.com/api/webhooks/1/test');
  const t0 = 1e12;
  await alertsTick(t0, [off, ...P(8)]);
  let q = await queue(); assert.equal(q.length, 1, 'serveur : alerte immédiate ; flux : pas avant 5 min'); assert.equal(q[0].action, 'alert'); assert.match(q[0].title, /hors ligne/);
  await alertsTick(t0 + 60e3, [off, ...P(8)]); assert.equal((await queue()).length, 1, 'pas une alerte par contrôle');
  await alertsTick(t0 + 5 * 60e3, [off, ...P(8)]);
  q = await queue(); assert.equal(q.length, 2); assert.match(q[1].title, /^8 flux en panne/, 'un seul message pour 8 flux');
  assert.equal(await redis.hlen('alerts:state'), 9, 'état gardé (survit au redémarrage)');
  await alertsTick(t0 + 6 * 3600e3, [off]); // 6 h : rappel pour le serveur, flux revenus
  q = await queue(); assert.deepEqual(q.slice(2).map((m) => m.action).sort(), ['remind', 'resolved']); assert.match(q.find((m) => m.action === 'resolved').title, /^8 flux de nouveau/);
  // type décoché : son état est oublié sans message « résolu »
  _test_set('alerts_on_offline', false); await alertsTick(t0 + 7 * 3600e3, []);
  assert.equal((await queue()).length, 4); assert.equal(await redis.hlen('alerts:state'), 0);
  assert.equal(await notifyAlert('Événement « Match » démarré', 'détail'), true); assert.equal((await queue()).at(-1).action, 'info');
  _test_set('alerts_enabled', false); _test_set('alerts_on_offline', true);
  await redis.del('alerts:state', 'alerts:queue');
});
