// 3.24.0 — historique des connexions (requête) et page « Admins & Resellers » (rôles affichés). Fonctions pures : ni base ni réseau.
// Les mêmes filtres sont comparés à l'ancienne requête sur une vraie base dans test/relais/activity.mjs (workflow GitHub).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ipRanges, parseCursor, activityPeriod, activityLookups, buildActivityQuery, activityPage, ACTIVITY_MAX } from '../src/lib/activityQuery.js';
import { roleCounts, byRole, ROLES } from '../../frontend/src/lib/userRoles.js';

const num = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
const inRanges = (ip, r) => r.some(([lo, hi]) => num(ip) >= num(lo) && num(ip) <= num(hi));

test('filtre IP : les plages couvrent exactement les adresses qui commencent par le texte saisi', () => {
  let x = 12345; const rnd = (n) => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x % n; };
  const octet = () => [rnd(10), rnd(100), rnd(256)][rnd(3)];
  for (const pre of ['81.', '81.1', '81.12', '81.12.', '81.12.4', '81.12.4.', '81.12.4.7', '81.12.4.25', '2', '25', '0', '10.0', '10.0.0.0', '192.0.2.1']) {
    const r = ipRanges(pre); assert.ok(Array.isArray(r), pre);
    for (let i = 0; i < 20000; i++) { const ip = [octet(), octet(), octet(), octet()].join('.'); assert.equal(inRanges(ip, r), ip.startsWith(pre), `${pre} / ${ip}`); }
    // et les adresses construites à partir du texte lui-même
    for (const tail of ['', '0', '9', '.0.0', '5.5', '.255']) { const ip = (pre + tail).split('.').filter((p) => p !== '').concat([0, 0, 0, 0]).slice(0, 4).join('.'); if (ip.split('.').every((o) => Number(o) <= 255 && String(Number(o)) === String(o))) assert.equal(inRanges(ip, r), ip.startsWith(pre), `${pre} / ${ip}`); }
  }
});
test('filtre IP : saisies impossibles ou non IPv4', () => {
  assert.deepEqual(ipRanges('300'), []); assert.deepEqual(ipRanges('1.999.'), []); assert.deepEqual(ipRanges('08.1'), []); assert.deepEqual(ipRanges('1..2'), []);
  assert.equal(ipRanges('2001:db8::1'), null); assert.equal(ipRanges('client42'), null); assert.equal(ipRanges(''), null); assert.equal(ipRanges('1.2.3.4.5'), null);
  assert.deepEqual(ipRanges(' 192.0.2.7 '), [['192.0.2.7', '192.0.2.7'], ['192.0.2.70', '192.0.2.79']]);
});
test('période : 24 h par défaut, raccourcis, dates saisies prioritaires', () => {
  const now = Date.UTC(2026, 11, 27, 12);
  assert.equal(activityPeriod({}, now).range, '24h'); assert.equal(now - activityPeriod({}, now).from.getTime(), 86400e3);
  assert.equal(now - activityPeriod({ range: '1h' }, now).from.getTime(), 3600e3); assert.equal(now - activityPeriod({ range: '30d' }, now).from.getTime(), 30 * 86400e3);
  assert.equal(activityPeriod({ range: 'n-importe-quoi' }, now).range, '24h');
  assert.deepEqual(activityPeriod({ range: 'all' }, now), { from: null, to: null, range: 'all' });
  const p = activityPeriod({ from: '2026-12-01T00:00:00Z', range: '1h' }, now); assert.equal(p.range, 'custom'); assert.equal(p.from.toISOString(), '2026-12-01T00:00:00.000Z'); assert.equal(p.to, null);
  assert.equal(activityPeriod({ from: 'pas une date' }, now).range, '24h');
});
test('curseur : accepté seulement sous sa forme exacte', () => {
  assert.deepEqual(parseCursor('2026-12-27T10:00:00.123456Z_42'), { ts: '2026-12-27T10:00:00.123456Z', id: '42' });
  for (const bad of ['', null, '42', '2026-12-27T10:00:00Z_42', "2026-12-27T10:00:00.123456Z_42; DROP TABLE lines", '2026-12-27T10:00:00.123456Z_-1']) assert.equal(parseCursor(bad), null);
});
test('recherche libre : une adresse IP est reconnue, le reste est un nom de line ou de chaîne', () => {
  assert.deepEqual(activityLookups({ q: '192.0.2.' }), { line: null, stream: null, q: null, qIp: '192.0.2.' });
  assert.deepEqual(activityLookups({ q: ' client42 ' }), { line: null, stream: null, q: 'client42', qIp: null });
  assert.deepEqual(activityLookups({ line: 'abc', stream: 'TF' }), { line: 'abc', stream: 'TF', q: null, qIp: null });
});
test('requête : pas de comptage, pas de LIKE sur l\'adresse, la page est lue avant les jointures', () => {
  const b = buildActivityQuery({ line: 'abc', ip: '192.0.2.', type: 'live', ua: 'vlc', isp: 'tel' }, { lines: [4, 9] }, Date.UTC(2026, 11, 27));
  assert.ok(!/count\(/i.test(b.sql) && !/host\(a\.ip\) LIKE/.test(b.sql) && !/OFFSET/.test(b.sql));
  assert.match(b.sql, /FROM \(SELECT a\.\* FROM line_activity a WHERE .* ORDER BY a\.started_at DESC, a\.id DESC LIMIT 101\) a JOIN lines l/s);
  assert.match(b.sql, /a\.line_id = ANY\(\$1::int\[\]\)/); assert.match(b.sql, /a\.ip >= \$2::inet AND a\.ip <= \$3::inet/);
  assert.deepEqual(b.params.slice(0, 7), [[4, 9], '192.0.2.0', '192.0.2.255', '%tel%', '%vlc%', 'live', new Date(Date.UTC(2026, 11, 26))]);
  assert.equal(b.limit, 100);
});
test('requête : un filtre qui ne peut rien trouver ne touche pas la table', () => {
  assert.equal(buildActivityQuery({ line: 'inconnue' }, { lines: [] }).empty, true);
  assert.equal(buildActivityQuery({ stream: 'inconnue' }, { streams: [], movies: [] }).empty, true);
  assert.equal(buildActivityQuery({ q: 'inconnu' }, { qLines: [], qStreams: [] }).empty, true);
  assert.match(buildActivityQuery({ ip: '300' }, {}).sql, /WHERE false/);
  assert.ok(!buildActivityQuery({ stream: 'x' }, { streams: [], movies: [3] }).empty);
});
test('requête : curseur, limite bornée, ancienne pagination par numéro de page bornée', () => {
  const c = buildActivityQuery({ cursor: '2026-12-27T10:00:00.123456Z_42', page: 9 }, {});
  assert.match(c.sql, /\(a\.started_at, a\.id\) < \(\$2::timestamptz, \$3::bigint\)/); assert.ok(!/OFFSET/.test(c.sql)); assert.deepEqual(c.params.slice(1), ['2026-12-27T10:00:00.123456Z', '42']);
  assert.match(buildActivityQuery({ cursor: 'faux' }, {}).sql, /LIMIT 101\)/);
  assert.equal(buildActivityQuery({ limit: 99999 }, {}).limit, 2000); assert.equal(buildActivityQuery({ limit: 'abc' }, {}).limit, 100); assert.equal(buildActivityQuery({ limit: -5 }, {}).limit, 1);
  assert.match(buildActivityQuery({ page: 3 }, {}).sql, /OFFSET 200/); assert.match(buildActivityQuery({ page: 1e9 }, {}).sql, new RegExp(`OFFSET ${ACTIVITY_MAX}\\)`));
  // les valeurs saisies ne sont jamais écrites dans la requête : seulement des paramètres
  const inj = buildActivityQuery({ ua: "x'; DROP TABLE lines;--", isp: "y'", type: "z'", ip: "2001:db8::'" }, {});
  assert.ok(!inj.sql.includes('DROP') && !inj.sql.includes("y'") && !inj.sql.includes("z'") && !inj.sql.includes("::'"));
});
test('page : la ligne en trop devient « il y a une suite » et donne le curseur', () => {
  const rows = [3, 2, 1].map((id) => ({ id, cur_ts: `2026-12-27T10:00:0${id}.000000Z`, username: 'a' }));
  assert.deepEqual(activityPage(rows, 2), { rows: [{ id: 3, username: 'a' }, { id: 2, username: 'a' }], more: true, next: '2026-12-27T10:00:02.000000Z_2' });
  assert.deepEqual(activityPage(rows, 3), { rows: rows.map(({ cur_ts, ...r }) => r), more: false, next: null });
  assert.deepEqual(activityPage([], 100), { rows: [], more: false, next: null });
  assert.deepEqual(parseCursor(activityPage(rows, 2).next), { ts: '2026-12-27T10:00:02.000000Z', id: '2' });
});
test('comptes : les quatre rôles sont affichés, avec leur nombre ; filtre par rôle', () => {
  const rows = [{ id: 5, role: 'reseller' }, { id: 4, role: 'admin' }, { id: 3, role: 'subreseller' }, { id: 2, role: 'reseller' }, { id: 1, role: 'superadmin' }];
  assert.deepEqual(roleCounts(rows), [{ role: 'superadmin', n: 1 }, { role: 'admin', n: 1 }, { role: 'reseller', n: 2 }, { role: 'subreseller', n: 1 }]);
  assert.deepEqual(byRole(rows, ''), rows); assert.deepEqual(byRole(rows, 'reseller').map((r) => r.id), [5, 2]); assert.deepEqual(byRole(rows, 'admin').map((r) => r.id), [4]);
  // un revendeur ne reçoit du serveur que ses sous-revendeurs : un seul rôle proposé
  assert.deepEqual(roleCounts([{ role: 'subreseller' }, { role: 'subreseller' }]), [{ role: 'subreseller', n: 2 }]);
  assert.deepEqual(ROLES, ['superadmin', 'admin', 'reseller', 'subreseller']);
});
