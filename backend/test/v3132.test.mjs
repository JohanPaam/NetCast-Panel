import test from 'node:test';
import assert from 'node:assert/strict';
import { ttlCache } from '../src/lib/redis.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('cache mémoire : une seule lecture par durée de vie, puis valeur périmée servie pendant le rafraîchissement', async () => {
  let calls = 0; let now = 1000;
  const get = ttlCache(async (k) => { calls++; return `${k}#${calls}`; }, 5000, { stale: true, clock: () => now });
  assert.equal(await get('a'), 'a#1'); assert.equal(await get('a'), 'a#1'); assert.equal(calls, 1);
  assert.equal(await Promise.all([get('b'), get('b')]).then((r) => r.join()), 'b#2,b#2'); // deux demandes simultanées : une lecture
  now += 6000;
  assert.equal(await get('a'), 'a#1'); // périmée : servie tout de suite, relue en arrière-plan
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await get('a'), 'a#3'); assert.equal(calls, 3);
});

test('cache mémoire sans valeur périmée : attend la relecture ; une erreur n\'est pas gardée', async () => {
  let calls = 0; let now = 0; let fail = false;
  const get = ttlCache(async () => { calls++; if (fail) throw new Error('x'); return calls; }, 1000, { clock: () => now });
  assert.equal(await get('k'), 1); now += 2000; assert.equal(await get('k'), 2);
  now += 2000; fail = true; await assert.rejects(() => get('k')); fail = false; assert.equal(await get('k'), 4);
});
