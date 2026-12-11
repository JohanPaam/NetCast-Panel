import test from 'node:test';
import assert from 'node:assert/strict';
import { streamClientCounts } from '../src/services/lineAuth.js';
import { redis } from '../src/lib/redis.js';

test.after(() => setTimeout(() => process.exit(), 50));

// a besoin d'un Redis joignable (REDIS_URL) ; ignoré sinon
const up = await Promise.race([redis.ping().then(() => true).catch(() => false), new Promise((r) => setTimeout(() => r(false), 800))]);

test('clients d\'un flux : seuls les membres dont la fiche conn: existe encore sont comptés', { skip: !up && 'Redis injoignable' }, async () => {
  const ID = 993144, EMPTY = 993145; const conns = ['t3144:a', 't3144:b', 't3144:c'];
  const wipe = () => redis.del(`stream:${ID}:clients`, `stream:${EMPTY}:clients`, ...conns.map((c) => `conn:${c}`));
  await wipe();
  try {
    await redis.sadd(`stream:${ID}:clients`, ...conns); // 3 membres…
    await redis.hset(`conn:${conns[0]}`, { ip: '10.0.0.1', server_id: '1' }); // …dont une seule fiche vivante
    assert.deepEqual(await streamClientCounts([ID, EMPTY]), { [ID]: 1, [EMPTY]: 0 });
    assert.deepEqual(await streamClientCounts([]), {});
  } finally { await wipe(); }
});
