// 3.24.0 — historique des connexions et liste des comptes, vérifiés sur une vraie base et un vrai serveur (workflow GitHub) :  node test/relais/activity.mjs
//   1. chaque filtre de l'historique renvoie les mêmes lignes que l'ancienne requête (3.23.0), recopiée ici comme référence ;
//   2. pages enchaînées au curseur : ni doublon ni ligne manquante, même quand des connexions arrivent entre deux pages et que des dates sont égales ;
//   3. par l'API, avec de vrais comptes : l'historique est réservé aux admins, un revendeur ne voit que ses lines et que ses sous-comptes,
//      la liste des comptes d'un admin contient tous les rôles (page « Admins & Resellers »), un compte créé est en tête.
// Aucune adresse réelle : plages de documentation et adresses privées.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORK = path.join(BACKEND, '..', '.relais-test', 'historique');
const PORT = 3921;
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais';
fs.rmSync(WORK, { recursive: true, force: true }); fs.mkdirSync(path.join(WORK, 'data', 'hls'), { recursive: true });
const env = { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: path.join(WORK, 'data'), HLS_DIR: path.join(WORK, 'data', 'hls'), DATABASE_URL: base.toString(),
  REDIS_URL: process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5', JWT_SECRET: 'essai-relais', ENCRYPTION_KEY: '0'.repeat(64), SERVER_ID: '1', CLUSTER_WORKERS: '0', PUBLIC_URL: 'http://127.0.0.1' };
Object.assign(process.env, env); delete process.env.API_SOCKET;

const { query, one, many } = await import('../../src/db/pool.js');
const { redis } = await import('../../src/lib/redis.js');
const { hashPassword } = await import('../../src/lib/crypto.js');
const { buildActivityQuery, resolveActivityIds, activityPage } = await import('../../src/lib/activityQuery.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); log(`ok — ${what}`); };
const until = async (fn, ms, what) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`ÉCHEC (délai ${ms / 1000} s) : ${what}`); await sleep(400); } };

function api(method, urlPath, { token = null, body = null } = {}) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null; let buf = '';
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers: { 'x-forwarded-for': '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      res.on('data', (d) => { buf += d; }); res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status: res.statusCode, json, text: buf }); });
    });
    req.on('error', () => resolve({ status: 0, json: null, text: '' })); if (data) req.write(data); req.end();
  });
}

// ---------- ancienne requête (3.23.0) : la référence. Même filtres, mêmes jointures ; seul l'ordre est rendu sûr (date puis id). ----------
function oldWhere({ line, stream_id, stream, ip, isp, type, from, to, ua }) {
  const params = []; const where = [`l.username LIKE 'hist\\_%'`];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (line) add('l.username ILIKE ?', `%${line}%`);
  if (stream_id) add('a.stream_id = ?', Number(stream_id));
  if (stream) { params.push(`%${stream}%`); where.push(`(s.name ILIKE $${params.length} OR m.name ILIKE $${params.length})`); }
  if (ip) add('host(a.ip) LIKE ?', `${ip}%`);
  if (isp) add('a.isp ILIKE ?', `%${isp}%`);
  if (ua) add('a.user_agent ILIKE ?', `%${ua}%`);
  if (type) add('a.stream_type = ?', type);
  if (from) add('a.started_at >= ?', new Date(from));
  if (to) add('a.started_at <= ?', new Date(to));
  return { params, sql: `SELECT a.id FROM line_activity a JOIN lines l ON l.id=a.line_id LEFT JOIN streams s ON s.id=a.stream_id AND a.stream_type='live' LEFT JOIN movies m ON m.id=a.stream_id AND a.stream_type='movie' WHERE ${where.join(' AND ')} ORDER BY a.started_at DESC, a.id DESC` };
}
const oldIds = async (f) => { const o = oldWhere(f); return (await many(o.sql, o.params)).map((r) => String(r.id)); };
/** Nouvelle requête, toutes les pages enchaînées au curseur */
async function newIds(f, { limit = 100, between = null } = {}) {
  const out = []; let cursor = null; let pages = 0;
  for (;;) {
    const ids = await resolveActivityIds(f, many); const b = buildActivityQuery({ ...f, limit, cursor }, ids);
    if (b.empty) break;
    const p = activityPage(await many(b.sql, b.params), b.limit); out.push(...p.rows.map((r) => String(r.id))); pages++;
    if (!p.next) break; cursor = p.next; if (between) await between(pages);
  }
  return { ids: out, pages };
}

let server = null, failed = false, out = '';
const NAMES = ['hist_alpha', 'hist_beta', 'hist_gamma', 'hist_alphabet', 'hist_delta', 'hist_autre'];
async function cleanup() {
  await query(`DELETE FROM lines WHERE username LIKE 'hist\\_%'`).catch(() => {});
  await query(`DELETE FROM streams WHERE name LIKE 'Hist %'`).catch(() => {}); await query(`DELETE FROM movies WHERE name LIKE 'Hist %'`).catch(() => {});
  await query(`DELETE FROM users WHERE username LIKE 'hist\\_%'`).catch(() => {});
}
async function main() {
  await cleanup();
  // ---------- comptes : un superadmin, un admin, deux revendeurs, un sous-revendeur du premier ----------
  const pw = await hashPassword('essai-historique');
  const mkUser = async (username, role, parent = null) => (await one(`INSERT INTO users (username, password_hash, role, parent_id, status) VALUES ($1, $2, $3, $4, 'active') RETURNING id`, [username, pw, role, parent])).id;
  const uSuper = await mkUser('hist_super', 'superadmin'), uAdmin = await mkUser('hist_admin', 'admin'), uRes1 = await mkUser('hist_rev1', 'reseller', uAdmin), uRes2 = await mkUser('hist_rev2', 'reseller', uAdmin), uSub = await mkUser('hist_sous', 'subreseller', uRes1);
  // ---------- lines, chaînes, films ----------
  const lineIds = []; const owners = [uRes1, uRes1, uRes2, uRes2, uSub, uAdmin];
  for (let i = 0; i < NAMES.length; i++) lineIds.push((await one(`INSERT INTO lines (id, username, password, owner_id) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines) + $3, $1, 'x', $2) RETURNING id`, [NAMES[i], owners[i], i])).id);
  const streamIds = []; for (const n of ['Hist Une', 'Hist Deux Sport', 'Hist Trois', 'Hist Sport Plus']) streamIds.push((await one(`INSERT INTO streams (id, name, sources) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM streams), $1, ARRAY['http://exemple.invalid/x']) RETURNING id`, [n])).id);
  const movieIds = []; for (const n of ['Hist Film Sport', 'Hist Film Deux']) movieIds.push((await one(`INSERT INTO movies (id, name, source) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM movies), $1, '/x.mp4') RETURNING id`, [n])).id);
  // ---------- 12 000 connexions sur 10 jours ; une sur dix partage sa date avec la précédente (égalités : le curseur doit les départager) ----------
  const IPS = ['192.0.2.1', '192.0.2.10', '192.0.2.100', '192.0.2.17', '198.51.100.7', '198.51.100.70', '203.0.113.5', '10.1.2.3', '10.11.2.3', '10.1.20.3', '2001:db8::1', '2001:db8:1::5'];
  const UAS = ['VLC/3.0.20 LibVLC/3.0.20', 'Lavf/60.3.100', 'TiviMate/4.7.0', 'okhttp/4.9.3', 'vlc-android', null];
  const ISPS = ['Opérateur Un', 'Opérateur Deux Telecom', 'HEBERGEUR Exemple', null];
  await query(`INSERT INTO line_activity (line_id, stream_type, stream_id, server_id, ip, country, isp, user_agent, container, started_at, ended_at)
    SELECT ($1::int[])[1 + g % 6], ty, CASE WHEN ty = 'live' THEN ($2::int[])[1 + (g / 3) % 4] WHEN ty = 'movie' THEN ($3::int[])[1 + g % 2] ELSE 7 END, 1,
      (($4::text[])[1 + (g * 7) % 12])::inet, 'FR', ($6::text[])[1 + (g / 5) % 4], ($5::text[])[1 + (g * 5) % 6], 'ts',
      now() - interval '10 days' * ((g - (CASE WHEN g % 10 = 0 THEN 1 ELSE 0 END))::float8 / 12000), CASE WHEN g % 4 = 0 THEN NULL ELSE now() END
    FROM (SELECT g, CASE WHEN g % 11 = 0 THEN 'movie' WHEN g % 97 = 0 THEN 'series' ELSE 'live' END AS ty FROM generate_series(1, 12000) g) x`, [lineIds, streamIds, movieIds, IPS, UAS, ISPS]);
  await query('ANALYZE line_activity');
  const ties = (await one(`SELECT count(*)::int AS n FROM (SELECT started_at FROM line_activity a JOIN lines l ON l.id = a.line_id WHERE l.username LIKE 'hist\\_%' GROUP BY 1 HAVING count(*) > 1) x`)).n;
  check(ties > 1000, `${ties} dates partagées par plusieurs connexions (égalités voulues)`);

  // ---------- 1. mêmes résultats qu'avant, filtre par filtre ----------
  // la référence ne voit que les lines d'essai ; la nouvelle requête est limitée de même par le filtre line « hist_ » quand le cas n'en a pas
  const days = (n) => new Date(Date.now() - n * 86400e3).toISOString();
  const CASES = [
    ['sans filtre', {}], ['période 2 jours', { from: days(2) }], ['période bornée des deux côtés', { from: days(6), to: days(3) }],
    ['line exacte', { line: 'hist_beta' }], ['line partielle (2 lines)', { line: 'hist_alpha' }], ['line en majuscules', { line: 'HIST_GAMMA' }], ['line inconnue', { line: 'hist_zzz' }],
    ['IP complète', { ip: '192.0.2.17' }], ['IP : début d\'octet (192.0.2.1 = .1, .10, .100, .17)', { ip: '192.0.2.1' }], ['IP : 3 octets', { ip: '192.0.2.' }], ['IP : 10.1 (10.1.x et 10.11.x)', { ip: '10.1' }], ['IP : 10.1. (10.1.x seulement)', { ip: '10.1.' }],
    ['IPv6 (début)', { ip: '2001:db8:' }], ['IP absente', { ip: '203.0.113.99' }],
    ['chaîne (nom exact)', { stream: 'Hist Trois' }], ['chaîne ou film (Sport)', { stream: 'sport' }], ['chaîne par identifiant', { stream_id: streamIds[0] }], ['chaîne inconnue', { stream: 'Hist Zzz' }],
    ['type film', { type: 'movie' }], ['type série', { type: 'series' }], ['type direct', { type: 'live' }],
    ['user-agent (vlc, deux écritures)', { ua: 'vlc' }], ['user-agent absent', { ua: 'introuvable' }], ['opérateur (telecom)', { isp: 'telecom' }], ['opérateur en majuscules', { isp: 'HEBERGEUR' }],
    ['line + type + période', { line: 'hist_alpha', type: 'movie', from: days(8) }], ['IP + user-agent', { ip: '198.51.100.7', ua: 'Lavf' }], ['chaîne + opérateur + line', { stream: 'Sport', isp: 'Un', line: 'hist_' }],
  ];
  for (const [name, f] of CASES) {
    const ref = await oldIds(f); const got = await newIds({ range: 'all', ...f, line: f.line || 'hist_' });
    check(ref.join(',') === got.ids.join(',') && new Set(got.ids).size === got.ids.length, `${name} : ${got.ids.length} lignes, les mêmes qu'avant, dans le même ordre (${got.pages} page(s) au curseur)`);
  }
  check((await oldIds({})).length === 12000, 'la référence couvre les 12 000 connexions d\'essai');

  // ---------- 2. le curseur tient quand des connexions arrivent entre deux pages ----------
  const before = await oldIds({ line: 'hist_alpha' });
  const walk = await newIds({ range: 'all', line: 'hist_alpha' }, { limit: 37, between: async (n) => { if (n % 5 === 0) await query(`INSERT INTO line_activity (line_id, stream_type, stream_id, ip, started_at) VALUES ($1, 'live', $2, '192.0.2.200', now())`, [lineIds[0], streamIds[0]]); } });
  check(walk.ids.join(',') === before.join(','), `pages de 37 lignes pendant que de nouvelles connexions arrivent : ${walk.ids.length} lignes, aucune en double, aucune manquante (${walk.pages} pages)`);
  const d24 = buildActivityQuery({}, {}); check(d24.period.range === '24h' && Date.now() - d24.period.from.getTime() < 86400e3 + 5000, 'sans période demandée : les dernières 24 h');

  // ---------- 3. par l'API, avec de vrais comptes ----------
  await redis.flushdb();
  server = spawn(process.execPath, ['src/server.js'], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { out = (out + d).slice(-20000); }); server.stderr.on('data', (d) => { out = (out + d).slice(-20000); });
  await until(async () => (await api('GET', '/health')).status === 200, 90000, 'le serveur répond');
  const login = async (username) => { const r = await api('POST', '/api/auth/login', { body: { username, password: 'essai-historique' } }); const tok = r.json?.access || r.json?.token || r.json?.accessToken; if (!tok) throw new Error(`ÉCHEC : connexion de ${username} (HTTP ${r.status} ${r.text.slice(0, 200)})`); return tok; };
  const tSuper = await login('hist_super'), tAdmin = await login('hist_admin'), tRes1 = await login('hist_rev1'), tRes2 = await login('hist_rev2');

  // historique : la route rend les mêmes lignes que la fonction, page par page
  const h1 = await api('GET', `/api/security/activity?line=hist_alpha&range=all&limit=50`, { token: tAdmin });
  check(h1.status === 200 && h1.json.rows.length === 50 && h1.json.more === true && h1.json.next && h1.json.rows[0].username.startsWith('hist_alpha') && !('cur_ts' in h1.json.rows[0]), 'historique par l\'API : 50 lignes, une suite annoncée, un curseur');
  const h2 = await api('GET', `/api/security/activity?line=hist_alpha&range=all&limit=50&cursor=${encodeURIComponent(h1.json.next)}`, { token: tAdmin });
  const ref100 = (await oldIds({ line: 'hist_alpha' })).slice(0, 100);
  check(h2.status === 200 && [...h1.json.rows, ...h2.json.rows].map((r) => String(r.id)).join(',') === ref100.join(','), 'page suivante par curseur : la suite exacte, sans doublon');
  const hDef = await api('GET', `/api/security/activity?line=hist_beta`, { token: tAdmin });
  check(hDef.status === 200 && hDef.json.range === '24h' && hDef.json.rows.every((r) => Date.now() - new Date(r.started_at).getTime() < 86400e3 + 60000) && hDef.json.rows.length > 0, `sans période : seulement les dernières 24 h (${hDef.json.rows.length} lignes)`);
  const hNone = await api('GET', `/api/security/activity?line=hist_zzz&range=30d`, { token: tAdmin });
  check(hNone.status === 200 && hNone.json.rows.length === 0 && hNone.json.more === false, 'line inconnue : réponse vide, sans erreur');
  const hBad = await api('GET', `/api/security/activity?cursor=${encodeURIComponent("x'; DROP TABLE lines;--")}&range=zz&limit=abc`, { token: tAdmin });
  check(hBad.status === 200 && Array.isArray(hBad.json.rows), 'curseur, période et limite invalides : ignorés, pas d\'erreur');
  // un revendeur : pas d'accès à l'historique général ; ses lines seulement
  const r403 = await api('GET', `/api/security/activity?range=all`, { token: tRes1 });
  check(r403.status === 403, `historique général refusé à un revendeur (HTTP ${r403.status})`);
  const own = await api('GET', `/api/lines/${lineIds[0]}/activity`, { token: tRes1 }), sub = await api('GET', `/api/lines/${lineIds[4]}/activity`, { token: tRes1 }), other = await api('GET', `/api/lines/${lineIds[2]}/activity`, { token: tRes1 });
  check(own.status === 200 && own.json.length > 0 && own.json.every((r) => r.line_id === lineIds[0]), 'un revendeur lit l\'historique de sa line');
  check(sub.status === 200 && sub.json.every((r) => r.line_id === lineIds[4]), 'et celui de la line de son sous-revendeur');
  check(other.status === 404, `mais pas celui de la line d'un autre revendeur (HTTP ${other.status})`);
  check((await api('GET', `/api/security/activity`)).status === 401, 'historique refusé sans connexion');

  // comptes : ce que chaque compte a le droit de voir
  const names = (r) => r.json.filter((u) => u.username.startsWith('hist_')).map((u) => u.username).sort().join(',');
  const roles = (r) => [...new Set(r.json.filter((u) => u.username.startsWith('hist_')).map((u) => u.role))].sort().join(',');
  const lAdmin = await api('GET', '/api/users', { token: tAdmin }), lSuper = await api('GET', '/api/users', { token: tSuper }), lRes1 = await api('GET', '/api/users', { token: tRes1 }), lRes2 = await api('GET', '/api/users', { token: tRes2 });
  check(lAdmin.status === 200 && names(lAdmin) === 'hist_admin,hist_rev1,hist_rev2,hist_sous,hist_super' && roles(lAdmin) === 'admin,reseller,subreseller,superadmin', 'un admin voit les quatre rôles (ce que la page « Admins & Resellers » affiche maintenant)');
  check(names(lSuper) === names(lAdmin), 'un superadmin voit les mêmes comptes');
  check(names(lRes1) === 'hist_sous', 'un revendeur ne voit que son sous-revendeur');
  check(names(lRes2) === '', 'un revendeur sans sous-compte ne voit aucun autre compte');
  // un revendeur créé par l'admin : tout de suite en tête de liste
  const made = await api('POST', '/api/users', { token: tAdmin, body: { username: 'hist_nouveau', password: 'essai-historique-2', role: 'reseller' } });
  check(made.status === 200 || made.status === 201, `revendeur créé par l'admin (HTTP ${made.status} ${made.status >= 400 ? made.text.slice(0, 200) : ''})`);
  const after = await api('GET', '/api/users', { token: tAdmin });
  check(after.json[0].username === 'hist_nouveau' && after.json[0].role === 'reseller', 'le compte créé est le premier de la liste');
  const made2 = await api('POST', '/api/users', { token: tRes2, body: { username: 'hist_refus', password: 'essai-historique-2', role: 'reseller' } });
  check(made2.status === 403, `un revendeur ne peut pas créer un revendeur (HTTP ${made2.status})`);
  log('ESSAI HISTORIQUE ET COMPTES : OK');
}

try { await main(); } catch (e) { failed = true; console.error(String(e.stack || e.message || e)); console.error('---- sortie du serveur ----\n' + out.slice(-6000)); }
finally {
  try { server?.kill('SIGKILL'); } catch {}
  await cleanup();
  redis.disconnect();
  process.exit(failed ? 1 : 0);
}
