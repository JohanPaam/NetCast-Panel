// node --test test/v31.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x'; process.env.REDIS_URL ||= 'redis://127.0.0.1:1'; process.env.JWT_SECRET ||= 'x'.repeat(32);
const { restreamScore } = await import('../src/services/restreamDetect.js');
const { parseStat, describe } = await import('../src/lib/procList.js');
test('restreamScore', () => {
  const base = { ips: 1, countries: 1, uas: 1, streams: 3, watch_s: 3 * 3600, max_connections: 1, dc: 0 };
  assert.equal(restreamScore(base, 24).score, 0);
  assert.equal(restreamScore({ ...base, dc: 2 }, 24).score, 40);
  assert.equal(restreamScore({ ...base, ips: 4 }, 24).score, 25); // > max(3, 1×3)
  assert.equal(restreamScore({ ...base, ips: 4, max_connections: 2 }, 24).score, 0); // 4 IP pour 2 connexions : normal
  assert.equal(restreamScore({ ...base, watch_s: 23 * 3600 }, 24).score, 20);
  assert.equal(restreamScore({ ...base, watch_s: 23 * 3600, max_connections: 2 }, 24).score, 0);
  const all = restreamScore({ ips: 50, countries: 4, uas: 9, streams: 80, watch_s: 99 * 3600, max_connections: 1, dc: 5 }, 24);
  assert.equal(all.score, 100); assert.equal(all.reasons.length, 6);
});
test('parseStat / describe', () => {
  const s = parseStat('4242 (my (odd) name) S 1 4242 4242 0 -1 4194560 100 0 0 0 150 50 0 0 20 0 1 0 12345 1000000 256 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0');
  assert.deepEqual(s, { comm: 'my (odd) name', ticks: 200, start: 12345, rss: 256 * 4096 });
  assert.deepEqual(describe('ffmpeg', 'ffmpeg -i http://x /data/hls/16/index.m3u8', '/data/hls'), { kind: 'live', stream_id: 16 });
  assert.deepEqual(describe('ffmpeg', 'ffmpeg -i x /data/hls/16/web/index.m3u8', '/data/hls'), { kind: 'web', stream_id: 16 });
  assert.deepEqual(describe('ffmpeg', 'ffmpeg -i x -f segment /var/lib/iptv-panel/archive/7/%s.ts', '/data/hls'), { kind: 'archive', stream_id: 7 });
  assert.equal(describe('nginx', 'nginx: worker', '/data/hls').kind, 'system');
});
test.after(() => setTimeout(() => process.exit(), 50)); // les clients PostgreSQL / Redis importés garderaient le processus ouvert
