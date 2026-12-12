// v3.14.5 : serveurs supprimés — règle d'affichage de la page Streams, purge de la présence Redis
import test from 'node:test';
import assert from 'node:assert/strict';
import { streamServers } from '../../frontend/src/lib/streamServers.js';

const EXISTING = [1, 2, 5, 6]; // 3 et 4 ont été supprimés
const ids = (x) => [...x.list.map((s) => s.id), ...x.extra];

test('affichage : seuls les serveurs existants, sélectionnés ou diffuseurs', () => {
  const r = { server_ids: [2, 3, 4, 5], server_modes: { 2: 'active', 3: 'active', 4: 'on_demand', 5: 'on_demand' }, relay_map: { 4: 3, 5: 3 } };
  const out = streamServers(r, EXISTING, [2, 6, 4], 1);
  assert.ok(!ids(out).includes(3) && !ids(out).includes(4), 'serveur supprimé : absent, même annoncé en cours');
  assert.ok(!ids(out).includes(1), 'serveur non sélectionné et à l\'arrêt : absent');
  assert.deepEqual(out.extra, [6], 'serveur non sélectionné mais en cours de diffusion : présent');
  assert.ok(out.list.some((s) => s.id === 5), 'serveur sélectionné à l\'arrêt : présent');
  assert.equal(out.list.find((s) => s.id === 5).m, 0, 'relais depuis un serveur supprimé : plus affiché');
  assert.equal(ids(out).length, 3, 'le compteur suit la même règle');
});

test('affichage : configuration héritée et relais valides', () => {
  assert.deepEqual(streamServers({ server_ids: [], server_modes: {} }, EXISTING, [], 1).list, [{ id: 1, m: 0, mode: undefined }]);
  assert.deepEqual(streamServers({ server_ids: [3, 4], server_modes: {} }, EXISTING, [], 1), { list: [], extra: [] });
  const out = streamServers({ server_ids: [2], relay_map: { 2: 1 } }, EXISTING, [1, 2], 1);
  assert.deepEqual(out, { list: [{ id: 2, m: 1, mode: undefined }], extra: [] });
  // réglé sur « non diffusé » (absent des modes) mais encore dans server_ids : absent tant qu'il ne diffuse pas
  assert.deepEqual(ids(streamServers({ server_ids: [2, 5], server_modes: { 2: 'active' } }, EXISTING, [], 1)), [2]);
});

const { redis } = await import('../src/lib/redis.js');
const up = await Promise.race([redis.ping().then(() => true, () => false), new Promise((r) => setTimeout(() => r(false), 1500))]);
test('suppression : la présence Redis du serveur est retirée', { skip: !up && !process.env.CI && 'Redis injoignable' }, async () => {
  const { dropPresence } = await import('../src/services/serverService.js');
  const f = ['993145:9931', '993145:9932', '993146:9931'];
  for (const h of ['streams:on', 'streams:info']) await redis.hset(h, Object.fromEntries(f.map((k) => [k, '1'])));
  await dropPresence([9931]);
  for (const h of ['streams:on', 'streams:info']) assert.deepEqual((await redis.hmget(h, ...f)), [null, '1', null]);
  await redis.hdel('streams:on', ...f); await redis.hdel('streams:info', ...f);
});
test.after(() => setTimeout(() => process.exit(), 50));
