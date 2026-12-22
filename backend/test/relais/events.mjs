// 3.20.0 — mode événement sur une vraie base et un vrai Redis (workflow GitHub, après run.mjs qui a créé la base iptv_relais) :
//   node test/relais/events.mjs
// Déroule deux événements qui se chevauchent : lines et serveur activés, puis remis, sans rejouer une étape et sans couper un lecteur.
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais';
process.env.DATABASE_URL = base.toString();
process.env.REDIS_URL = process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5';
const { query, one } = await import('../../src/db/pool.js');
const { redis } = await import('../../src/lib/redis.js');
const { eventsTick, DRAIN_KEY } = await import('../../src/services/events.js');
const { touchConnection, endConnection } = await import('../../src/services/lineAuth.js');
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); console.log(`ok — ${what}`); };
const MIN = 60e3, T = Date.now() + 3600e3;
let code = 0;
try {
  await query(`DELETE FROM events`); await query(`DELETE FROM lines WHERE username LIKE 'evt_%'`); await query(`DELETE FROM servers WHERE name = 'evt-edge'`);
  const mk = async (u, enabled) => (await one(`INSERT INTO lines (id, username, password, enabled, max_connections) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines), $1, 'x', $2, 5) RETURNING *`, [u, enabled]));
  const l1 = await mk('evt_delestage', false), l2 = await mk('evt_deja_active', true), l3 = await mk('evt_touchee', false);
  const srv = await one(`INSERT INTO servers (id, name, type, host, enabled) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM servers), 'evt-edge', 'edge', 'edge.test', false) RETURNING id`);
  const ev = async (name, start, end, lines, servers = []) => (await one(`INSERT INTO events (name, starts_at, ends_at, prestart_minutes, revert_minutes, line_ids, server_ids) VALUES ($1,$2,$3,10,0,$4,$5) RETURNING id`, [name, new Date(start), new Date(end), lines, servers])).id;
  const A = await ev('Match A', T, T + 60 * MIN, [l1.id, l2.id, l3.id], [srv.id]); const B = await ev('Match B', T + 30 * MIN, T + 120 * MIN, [l1.id]);
  const st = async (id) => (await one('SELECT state, snapshot, journal FROM events WHERE id=$1', [id]));
  const en = async (t, id) => (await one(`SELECT enabled FROM ${t} WHERE id=$1`, [id])).enabled;
  const req = (ip) => ({ ip, headers: { 'user-agent': 'essai' } });

  await eventsTick(T - 30 * MIN); check((await st(A)).state === 'planned' && !(await en('lines', l1.id)), 'avant : rien ne bouge');
  await eventsTick(T - 5 * MIN); check((await st(A)).state === 'prestart' && !(await en('lines', l1.id)), 'pré-démarrage : les lines ne sont pas encore activées');
  await eventsTick(T + 1 * MIN);
  check((await st(A)).state === 'running' && (await en('lines', l1.id)) && (await en('lines', l3.id)) && (await en('servers', srv.id)), 'début : lines et serveur activés');
  check(JSON.stringify((await st(A)).snapshot.lines.sort()) === JSON.stringify([l1.id, l3.id].sort()), 'la line déjà activée n\'est pas à la charge de l\'événement');
  const n = (await st(A)).journal.length; await eventsTick(T + 2 * MIN); await eventsTick(T + 3 * MIN);
  check((await st(A)).journal.length === n, 'passages suivants (ou redémarrage du panel) : rien n\'est rejoué');
  await eventsTick(T + 31 * MIN); check((await st(B)).state === 'running' && (await st(B)).snapshot.lines.includes(l1.id), 'B commence pendant A : il reprend la line activée par A');
  // une modification à la main pendant l'événement (journal d'audit du panel)
  await query(`INSERT INTO audit_logs (action, target_type, target_id) VALUES ('line.update', 'lines', $1)`, [l3.id]);
  await eventsTick(T + 61 * MIN);
  check((await st(A)).state === 'done', 'A terminé');
  check(await en('lines', l1.id), 'line partagée : toujours activée, B l\'utilise encore');
  check(await en('lines', l3.id), 'line modifiée à la main : laissée activée');
  check(await en('lines', l2.id), 'line activée avant l\'événement : intacte');
  check(!(await en('servers', srv.id)), 'serveur retiré de la répartition à la fin de A');
  // fin de B avec un lecteur encore connecté sur la line
  const c = await touchConnection({ ...l1, enabled: true }, req('198.51.100.7'), { type: 'live', id: 999001, container: 'ts' }, { force: true });
  check(c.ok, 'un lecteur est connecté sur la line');
  await eventsTick(T + 121 * MIN);
  check((await st(B)).state === 'ending' && (await en('lines', l1.id)) && (await redis.exists(DRAIN_KEY(l1.id))), 'fin de B : line encore activée, fermée aux nouvelles connexions');
  check((await touchConnection({ ...l1, enabled: true }, req('198.51.100.7'), { type: 'live', id: 999001, container: 'ts' }, { force: true })).ok, 'le lecteur déjà connecté continue');
  const neu = await touchConnection({ ...l1, enabled: true }, req('198.51.100.99'), { type: 'live', id: 999001, container: 'ts' }, { force: true });
  check(!neu.ok, `une nouvelle connexion est refusée (${neu.reason})`);
  await endConnection(c.connId); await eventsTick(T + 123 * MIN);
  check((await st(B)).state === 'done' && !(await en('lines', l1.id)) && !(await redis.exists(DRAIN_KEY(l1.id))), 'lecteur parti : line désactivée, événement terminé');
  await eventsTick(T + 200 * MIN); check((await st(B)).state === 'done', 'un événement terminé ne bouge plus');
  console.log('ESSAI ÉVÉNEMENTS : OK');
} catch (e) { console.error(e.stack || e.message); code = 1; }
finally { await query(`DELETE FROM events`).catch(() => {}); await query(`DELETE FROM lines WHERE username LIKE 'evt_%'`).catch(() => {}); await query(`DELETE FROM servers WHERE name = 'evt-edge'`).catch(() => {}); }
process.exit(code);
