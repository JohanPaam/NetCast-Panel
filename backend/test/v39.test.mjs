import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLineLink, pool } from '../src/services/checker.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('parseLineLink : formats de liens de line', () => {
  assert.deepEqual(parseLineLink('http://tv.example:8080/get.php?username=bob&password=p%40ss&type=m3u_plus'), { origin: 'http://tv.example:8080', username: 'bob', password: 'p@ss' });
  assert.deepEqual(parseLineLink(' https://tv.example/player_api.php?username=a&password=b '), { origin: 'https://tv.example', username: 'a', password: 'b' });
  assert.deepEqual(parseLineLink('http://tv.example/live/bob/secret/12.ts'), { origin: 'http://tv.example', username: 'bob', password: 'secret' });
  assert.deepEqual(parseLineLink('http://tv.example:80/bob/secret/12'), { origin: 'http://tv.example', username: 'bob', password: 'secret' });
  for (const bad of ['', 'pas un lien', 'ftp://x/a/b/c', 'http://tv.example/', 'http://tv.example/get.php?username=bob']) assert.equal(parseLineLink(bad), null);
});

test('pool : ordre conservé, parallélisme borné', async () => {
  let running = 0, max = 0;
  const out = await pool([30, 5, 20, 1, 10], 2, async (ms) => { max = Math.max(max, ++running); await new Promise((r) => setTimeout(r, ms)); running--; return ms * 2; });
  assert.deepEqual(out, [60, 10, 40, 2, 20]); assert.equal(max, 2);
  assert.deepEqual(await pool([], 3, async () => 1), []);
});
