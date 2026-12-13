// 3.17.0 — fin de service d'un worker : les lecteurs en cours sont gardés, le reste est fermé
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { trackSockets, startDrain } from '../src/lib/drain.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Serveur de test : /stream envoie un octet toutes les 20 ms sans jamais finir ; le reste répond « ok ». */
async function makeServer() {
  const sockets = new Set(); const streams = new Set();
  const server = http.createServer((req, res) => {
    if (req.url !== '/stream') return res.end('ok');
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    const t = setInterval(() => res.write('x'), 20); streams.add(res);
    res.on('close', () => { clearInterval(t); streams.delete(res); });
  });
  trackSockets(server, sockets);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, sockets, streams, port: server.address().port };
}
/** Lecteur : compte les octets reçus, note la fermeture. */
function reader(port) {
  const st = { bytes: 0, closed: false };
  st.req = http.get({ port, host: '127.0.0.1', path: '/stream', agent: false }, (res) => { res.on('data', (d) => { st.bytes += d.length; }); res.on('close', () => { st.closed = true; }); });
  st.req.on('error', () => { st.closed = true; });
  return st;
}

test('un lecteur en cours continue de recevoir ; arrêt au dernier lecteur parti', async () => {
  const { server, sockets, port } = await makeServer();
  const agent = new http.Agent({ keepAlive: true });
  await new Promise((res, rej) => http.get({ port, host: '127.0.0.1', path: '/x', agent }, (r) => { r.resume(); r.on('end', res); }).on('error', rej)); // connexion keep-alive inactive
  const r1 = reader(port); await sleep(150);
  assert.equal(sockets.size, 2);
  let ended = null;
  startDrain({ servers: [server], sockets, maxMs: 60000, tickMs: 50, exit: (reason, cut) => { ended = { reason, cut }; } });
  const before = r1.bytes; await sleep(300);
  assert.ok(r1.bytes > before, 'le lecteur reçoit toujours des données');
  assert.equal(r1.closed, false);
  assert.equal(sockets.size, 1, 'la connexion inactive est fermée');
  assert.equal(ended, null, 'pas d\'arrêt tant qu\'un lecteur est là');
  await assert.rejects(new Promise((res, rej) => http.get({ port, host: '127.0.0.1', path: '/x', agent: false }, res).on('error', rej)), 'plus aucune nouvelle connexion acceptée');
  r1.req.destroy(); await sleep(150);
  assert.equal(ended, null, 'délai de grâce : les relais ferment d\'abord leur fiche de connexion');
  await sleep(500);
  assert.deepEqual(ended, { reason: 'dernier lecteur parti', cut: 0 });
  agent.destroy();
});

test('durée maximale : les derniers lecteurs sont coupés', async () => {
  const { server, sockets, port } = await makeServer();
  const r1 = reader(port), r2 = reader(port); await sleep(150);
  let ended = null; let extra = 0;
  startDrain({ servers: [server], sockets, maxMs: 200, tickMs: 50, closeExtra: () => { extra++; }, exit: (reason, cut) => { ended = { reason, cut }; } });
  await sleep(120); assert.equal(ended, null); assert.equal(r1.closed, false);
  await sleep(400);
  assert.deepEqual(ended, { reason: 'durée maximale atteinte', cut: 2 });
  assert.equal(r1.closed && r2.closed, true);
  assert.equal(extra, 1);
});
