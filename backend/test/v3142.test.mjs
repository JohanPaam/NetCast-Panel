import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { dumpComplete } from '../src/services/backup.js';
import { forcedTarget } from '../src/services/loadBalancer.js';
import { touchConnection, endConnection, activeConnections } from '../src/services/lineAuth.js';
import { redis } from '../src/lib/redis.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('sauvegarde : un fichier coupé ou sans fin de dump est refusé', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dump-')); const sql = 'CREATE TABLE t (id int);\n'.repeat(4000) + '--\n-- PostgreSQL database dump complete\n--\n';
  const ok = path.join(d, 'ok.sql.gz'), cut = path.join(d, 'cut.sql.gz'), noEnd = path.join(d, 'noend.sql'), plain = path.join(d, 'ok.sql');
  const gz = zlib.gzipSync(sql); fs.writeFileSync(ok, gz); fs.writeFileSync(cut, gz.subarray(0, Math.floor(gz.length / 2))); fs.writeFileSync(noEnd, 'CREATE TABLE t (id int);\n'); fs.writeFileSync(plain, sql);
  assert.equal(await dumpComplete(ok), true); assert.equal(await dumpComplete(plain), true);
  await assert.rejects(() => dumpComplete(cut), /coupé|incomplet/); await assert.rejects(() => dumpComplete(noEnd), /incomplet/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('serveur forcé : retenu seulement s\'il diffuse, répond et a de la place', () => {
  const S = [{ id: 2, online: true, clients: 3, max_clients: 5, net_out: 0 }, { id: 3, online: true, clients: 5, max_clients: 5, net_out: 0 }, { id: 4, online: false, clients: 0, max_clients: 0, net_out: 0 }, { id: 5, online: true, clients: 0, max_clients: 0, net_out: 9e8, max_bandwidth_mbps: 500 }, { id: 6, online: true, clients: 0, max_clients: 0, net_out: 0, reach: { ok: false } }];
  assert.equal(forcedTarget({ forced_server_id: 2 }, S, {}, 1).id, 2);
  assert.equal(forcedTarget({ forced_server_id: 3 }, S, {}, 1), null); // limite de clients atteinte
  assert.equal(forcedTarget({ forced_server_id: 5 }, S, {}, 1), null); // limite de bande passante atteinte
  assert.equal(forcedTarget({ forced_server_id: 4 }, S, {}, 1), null); // hors ligne
  assert.equal(forcedTarget({ forced_server_id: 6 }, S, {}, 1), null); // injoignable
  assert.equal(forcedTarget({ forced_server_id: 2 }, S, { server_ids: [3] }, 1), null); // ne diffuse pas ce flux
  assert.equal(forcedTarget({ forced_server_id: 1 }, S, {}, 1), 'local');
  assert.equal(forcedTarget({}, S, {}, 1), null);
});

// ---- comptage des connexions : a besoin d'un Redis joignable (REDIS_URL) ; ignoré sinon ----
const up = await Promise.race([redis.ping().then(() => true).catch(() => false), new Promise((r) => setTimeout(() => r(false), 800))]);
const LINE = 990001;
const line = (o = {}) => ({ id: LINE, username: 'test-conn', max_connections: 1, is_restreamer: false, ...o });
const req = (ip, ua = 'vlc') => ({ ip, headers: { 'user-agent': ua } });
const live = (id) => ({ type: 'live', id, container: 'ts' });
const wipe = async () => { for (const c of await redis.smembers(`conns:line:${LINE}`)) await endConnection(c); await redis.del(`conns:line:${LINE}`); for (const k of [...await redis.keys(`kick:conn:${LINE}:*`), ...await redis.keys(`conn:${LINE}:*`)]) await redis.del(k); };

test('connexions : limite, zapping, restreamer, ouvertures simultanées', { skip: !up && 'Redis injoignable' }, async () => {
  await wipe();
  const a = await touchConnection(line(), req('10.0.0.1'), live(1), { force: true }); assert.equal(a.ok, true);
  assert.equal((await touchConnection(line(), req('10.0.0.2'), live(1), { force: true })).ok, false, 'autre appareil refusé à la limite');
  // même appareil, autre chaîne : l'ancienne est remplacée et reçoit l'ordre de coupure
  const b = await touchConnection(line(), req('10.0.0.1'), live(2), { force: true }); assert.equal(b.ok, true);
  assert.equal(await redis.exists(`kick:conn:${a.connId}`), 1); assert.deepEqual((await activeConnections(LINE)).map((c) => c.connId), [b.connId]);
  // un flux resté sans fiche ne prend pas la place d'un autre
  assert.equal((await touchConnection(line(), req('10.0.0.1'), live(1), { force: true, replace: false })).ok, false);
  await wipe();
  // restreamer : toutes ses chaînes sont listées
  const r = line({ is_restreamer: true }); for (const id of [1, 2, 3]) assert.equal((await touchConnection(r, req('10.0.0.9'), live(id), { force: true })).ok, true);
  assert.equal((await activeConnections(LINE)).length, 3);
  await wipe();
  // dix ouvertures au même instant sur une line à 2 connexions : 2 restent, pas 10
  const res = await Promise.all(Array.from({ length: 10 }, (_, i) => touchConnection(line({ max_connections: 2 }), req(`10.0.1.${i}`), live(1), { force: true, fullChecked: true })));
  assert.equal(res.filter((x) => x.ok).length, 2); assert.equal((await activeConnections(LINE)).length, 2);
  await wipe();
});
