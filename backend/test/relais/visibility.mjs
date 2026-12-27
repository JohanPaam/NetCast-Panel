// 3.25.0 — sous-droits des revendeurs, vérifiés par de VRAIES requêtes sur un vrai serveur et une vraie base (workflow GitHub) :
//   node test/relais/visibility.mjs
//   1. valeurs par défaut : aucun lien source, chemin de fichier, serveur, note admin ni adresse IP dans aucune réponse du panel ;
//   2. chaque sous-droit : décoché, ses champs sont absents sur tous les chemins (liste, fiche, état, recherche, tableau de bord,
//      journaux, temps réel, API par clé) ; coché, ils sont présents ;
//   3. tri, filtre et recherche sur un champ masqué : ignorés ; un champ masqué n'est pas écrasé par une modification ;
//   4. héritage groupe / compte, et un sous-revendeur n'a jamais plus que son revendeur ;
//   5. « voir le panel comme ce compte » : lecture seule, réservé au superadmin, écrit dans le journal.
// Aucune donnée réelle : domaines en .invalid, adresses de documentation et privées.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORK = path.join(BACKEND, '..', '.relais-test', 'visibilite');
const PORT = 3925;
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais';
fs.rmSync(WORK, { recursive: true, force: true }); fs.mkdirSync(path.join(WORK, 'data', 'hls'), { recursive: true });
const env = { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: path.join(WORK, 'data'), HLS_DIR: path.join(WORK, 'data', 'hls'), DATABASE_URL: base.toString(),
  REDIS_URL: process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5', JWT_SECRET: 'essai-relais', ENCRYPTION_KEY: '0'.repeat(64), SERVER_ID: '1', CLUSTER_WORKERS: '0', PUBLIC_URL: 'http://127.0.0.1' };
Object.assign(process.env, env); delete process.env.API_SOCKET;

const { query, one, many } = await import('../../src/db/pool.js');
const { redis } = await import('../../src/lib/redis.js');
const { hashPassword } = await import('../../src/lib/crypto.js');
const { PERMISSIONS } = await import('../../src/lib/permissions.js');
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
/** Le champ `key` existe-t-il quelque part dans la réponse ? */
const has = (v, key, d = 0) => !!v && typeof v === 'object' && d < 10 && (Array.isArray(v) ? v.some((x) => has(x, key, d + 1)) : Object.entries(v).some(([k, x]) => k === key || has(x, key, d + 1)));

const SECRETS = ['fournisseur.invalid', '/srv/vis/', 'Vis Edge', 'vis-edge.invalid', '10.9.9.9', 'note interne admin', 'contrat fournisseur', '192.0.2.5', 'vis-agent-secret'];
const ALL_KEYS = PERMISSIONS.flatMap((g) => g.items.flatMap((i) => [i.key, ...(i.sub || []).map((s) => s.key)]));
const allOn = Object.fromEntries(ALL_KEYS.map((k) => [k, true]));
// droits « action » du revendeur d'essai : tout, pour atteindre toutes les routes ; seuls les sous-droits varient
let server = null, failed = false, out = '';
const ids = {};

async function cleanup() {
  for (const sql of [`DELETE FROM lines WHERE username LIKE 'vis\\_%'`, `DELETE FROM streams WHERE name LIKE 'Vis %'`, `DELETE FROM movies WHERE name LIKE 'Vis %'`, `DELETE FROM series WHERE name LIKE 'Vis %'`,
    `DELETE FROM epg_sources WHERE name LIKE 'Vis %'`, `DELETE FROM system_logs WHERE source = 'vis-essai'`, `DELETE FROM categories WHERE name LIKE 'Vis %'`,
    `UPDATE users SET group_id = NULL, group_permissions = NULL WHERE username LIKE 'vis\\_%'`, `DELETE FROM user_groups WHERE name LIKE 'Vis %'`, `DELETE FROM users WHERE username LIKE 'vis\\_sous%'`, `DELETE FROM users WHERE username LIKE 'vis\\_%'`,
    `DELETE FROM servers WHERE name LIKE 'Vis %'`]) await query(sql).catch((e) => log('nettoyage :', e.message));
}

async function main() {
  await cleanup();
  const pw = await hashPassword('essai-visibilite');
  const mkUser = async (username, role, parent = null) => (await one(`INSERT INTO users (username, password_hash, role, parent_id, status) VALUES ($1, $2, $3, $4, 'active') RETURNING id`, [username, pw, role, parent])).id;
  ids.sup = await mkUser('vis_super', 'superadmin'); ids.adm = await mkUser('vis_admin', 'admin'); ids.rev = await mkUser('vis_rev', 'reseller', ids.adm); ids.sous = await mkUser('vis_sous', 'subreseller', ids.rev);
  ids.srv = (await one(`INSERT INTO servers (id, name, type, host, private_ip, agent_token, enabled) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM servers), 'Vis Edge', 'edge', 'vis-edge.invalid', '10.9.9.9', 'vis-agent-secret', true) RETURNING id`)).id;
  ids.cat = (await one(`INSERT INTO categories (id, type, name) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM categories), 'live', 'Vis Sport') RETURNING id`)).id;
  const mkStream = async (name, src, extra = '') => (await one(`INSERT INTO streams (id, name, sources ${extra ? ', notes, server_ids, server_id, category_id, category_ids, codec_info, bitrate_kbps, tv_archive_hours, clients, restart_count, last_error, status, started_at, pid, current_source_idx' : ''})
    VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM streams), $1, ARRAY[$2] ${extra ? `, 'contrat fournisseur', ARRAY[${ids.srv}], ${ids.srv}, ${ids.cat}, ARRAY[${ids.cat}], '{"video":{"codec":"h264","width":1920,"height":1080}}', 4000, 48, 9, 3, 'http://fournisseur.invalid/live 404', 'stopped', now(), 4242, 0` : ''}) RETURNING id`, [name, src])).id;
  ids.st = await mkStream('Vis Chaine', 'http://fournisseur.invalid/live/secret.ts', 'full'); ids.st2 = await mkStream('Vis Autre', 'http://autre.invalid/x.ts');
  ids.mov = (await one(`INSERT INTO movies (id, name, source, server_ids, container, duration_secs) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM movies), 'Vis Film', '/srv/vis/film.mkv', ARRAY[${ids.srv}], 'mkv', 5400) RETURNING id`)).id;
  ids.ser = (await one(`INSERT INTO series (id, name) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM series), 'Vis Serie') RETURNING id`)).id;
  ids.ep = (await one(`INSERT INTO episodes (id, series_id, season, episode, title, source, server_ids, container) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM episodes), $1, 1, 1, 'Vis Episode', '/srv/vis/ep1.mkv', ARRAY[${ids.srv}], 'mkv') RETURNING id`, [ids.ser])).id;
  await query(`INSERT INTO epg_sources (id, name, url) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM epg_sources), 'Vis EPG', 'http://fournisseur.invalid/epg.xml?user=essai')`);
  await query(`INSERT INTO system_logs (level, source, message, meta) VALUES ('error', 'vis-essai', 'lecture http://fournisseur.invalid/live refusée sur Vis Edge', '{"server_id": ${ids.srv}}')`);
  const mkLine = async (username, owner, n) => (await one(`INSERT INTO lines (id, username, password, owner_id, notes, forced_server_id, last_ip) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines) + $3, $1, 'x', $2, 'note interne admin', ${ids.srv}, '192.0.2.5') RETURNING id`, [username, owner, n])).id;
  ids.line = await mkLine('vis_line', ids.rev, 0); ids.line2 = await mkLine('vis_autre', ids.adm, 1);
  await query(`INSERT INTO line_activity (line_id, stream_type, stream_id, server_id, ip, country, isp, user_agent, container, started_at) VALUES ($1, 'live', $2, $3, '192.0.2.5', 'FR', 'Vis Telecom', 'VisPlayer/1.0', 'ts', now() - interval '5 minutes')`, [ids.line, ids.st, ids.srv]);
  await query(`UPDATE users SET api_key = 'vis-cle-essai-0000000000' WHERE id = $1`, [ids.rev]);

  await redis.flushdb();
  server = spawn(process.execPath, ['src/server.js'], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { out = (out + d).slice(-20000); }); server.stderr.on('data', (d) => { out = (out + d).slice(-20000); });
  await until(async () => (await api('GET', '/health')).status === 200, 90000, 'le serveur répond');
  const login = async (username) => { const r = await api('POST', '/api/auth/login', { body: { username, password: 'essai-visibilite' } }); if (!r.json?.access) throw new Error(`ÉCHEC : connexion de ${username} (HTTP ${r.status} ${r.text.slice(0, 200)})`); return r.json.access; };
  const tSup = await login('vis_super'), tAdm = await login('vis_admin'), tRev = await login('vis_rev'), tSous = await login('vis_sous');
  /** Droits du compte, écrits en base ; le cache de session (30 s) est vidé */
  const setPerms = async (id, perms) => { await query('UPDATE users SET permissions = $2 WHERE id = $1', [id, JSON.stringify(perms)]); await redis.del(`user:${id}:state`); };
  /** Une connexion en cours de la line d'essai (même forme que celles du moteur) */
  const conn = async (connId, lineId, username) => { await redis.hset(`conn:${connId}`, { line_id: String(lineId), username, ip: '192.0.2.5', ua: 'VisPlayer/1.0', type: 'live', id: String(ids.st), container: 'ts', server_id: String(ids.srv), started: String(Date.now() - 60000), country: 'FR', isp: 'Vis Telecom', geo_checked: '1', tok: 'vis-jeton' }); await redis.expire(`conn:${connId}`, 600); await redis.sadd('conns:all', connId); await redis.sadd(`conns:line:${lineId}`, connId); await redis.sadd(`stream:${ids.st}:clients`, connId); };
  const conns = async () => { await conn('vis-c1', ids.line, 'vis_line'); await conn('vis-c2', ids.line2, 'vis_autre'); };

  const PATHS = {
    stream: [`/api/streams?q=Vis&limit=50`, `/api/streams/${ids.st}`, `/api/streams/${ids.st}/full`, '/api/streams/state/all', '/api/streams/running/details', '/api/streams/web-compat', `/api/streams/${ids.st}/restarts`],
    vod: ['/api/movies?q=Vis', `/api/movies/${ids.mov}`, `/api/series/${ids.ser}/episodes`, '/api/episodes/list?q=Vis', `/api/episodes/${ids.ep}`],
    server: ['/api/servers?limit=100', '/api/servers/live/status', `/api/servers/${ids.srv}`],
    line: ['/api/lines?q=vis_', `/api/lines/${ids.line}`, `/api/lines/${ids.line}/activity`, `/api/lines/${ids.line}/outputs`, '/api/dashboard'],
    log: ['/api/logs?source=vis-essai'],
    other: ['/api/search?q=vis', '/api/epg?limit=50', '/api/epg/grid', '/api/profiles', '/api/stats/live', '/api.php?action=get_lines&api_key=vis-cle-essai-0000000000', '/api.php?action=live_connections&api_key=vis-cle-essai-0000000000', `/api.php?action=get_line&id=${ids.line}&api_key=vis-cle-essai-0000000000`],
  };
  const fetchAll = async (token, list) => { await conns(); const res = []; for (const p of list) { const r = await api('GET', p, { token: p.startsWith('/api.php') ? null : token }); res.push({ path: p, ...r }); } return res; };
  const everything = Object.values(PATHS).flat();

  // ---------- 0. routes fermées ----------
  await setPerms(ids.rev, {});
  for (const p of ['/api/streams/state/all', `/api/streams/${ids.st}/full`, '/api/movies', '/api/logs']) check((await api('GET', p, { token: tRev })).status === 403, `revendeur sans droit : ${p} refusé`);

  // ---------- 1. valeurs par défaut : tous les droits « classiques », aucun sous-droit sensible coché ----------
  // (sans « gérer les serveurs » ni « gérer l'EPG » : ces deux droits donnent, par nature, le nom des serveurs et l'adresse des sources EPG)
  const classic = Object.fromEntries(PERMISSIONS.filter((g) => !g.info).flatMap((g) => g.items.map((i) => [i.key, !['servers_manage', 'epg_manage'].includes(i.key)])));
  await setPerms(ids.rev, classic);
  const def = await fetchAll(tRev, everything.filter((p) => !PATHS.server.includes(p)));
  for (const r of def) check(r.status === 200, `valeurs par défaut : ${r.path.split('&api_key')[0]} répond (HTTP ${r.status} ${r.status >= 400 ? r.text.slice(0, 120) : ''})`);
  for (const s of SECRETS) { const leak = def.find((r) => r.text.includes(s)); check(!leak, `valeurs par défaut : « ${s} » n'apparaît dans aucune réponse${leak ? ` (trouvé dans ${leak.path.split('&api_key')[0]})` : ''}`); }
  // les informations non sensibles restent visibles (rien ne change pour elles)
  const row = (rs, p) => rs.find((r) => r.path === p);
  const listRow = (rs) => (row(rs, PATHS.stream[0]).json.rows || []).find((x) => x.id === ids.st);
  for (const k of ['clients', 'restart_count', 'codec_info', 'bitrate_kbps', 'tv_archive_hours', 'category_ids', 'started_at']) check(k in listRow(def), `valeurs par défaut : « ${k} » toujours dans la liste des flux`);
  check(row(def, `/api/lines/${ids.line}`).json.connections?.length === 1 && row(def, `/api/lines/${ids.line}`).json.connections[0].isp === 'Vis Telecom', 'valeurs par défaut : connexions de la line visibles, avec opérateur');
  check(row(def, '/api/dashboard').json.connections_total === 1, 'tableau de bord : le total des connexions est celui du revendeur, pas celui du panel');
  // un admin reçoit tout, comme avant
  const adm = await fetchAll(tAdm, [...PATHS.stream, ...PATHS.vod, ...PATHS.line, ...PATHS.log]);
  for (const s of ['fournisseur.invalid', '/srv/vis/', 'note interne admin', 'contrat fournisseur', '192.0.2.5']) check(adm.some((r) => r.text.includes(s)), `admin : « ${s} » toujours visible`);
  check(row(adm, '/api/dashboard').json.connections_total === 2, 'admin : total des connexions du panel');

  // ---------- 2. chaque sous-droit : absent quand il est décoché, présent quand il est coché ----------
  const FIELDS = {
    streams_view_clients: ['stream', ['clients']], streams_view_state: ['stream', ['started_at', 'restart_count', 'restarts_24h', 'current_source_idx', 'pid']],
    streams_view_sources: ['stream', ['sources', 'notes', 'web_source', 'last_error']], streams_view_servers: ['stream', ['server_ids', 'server_id']],
    streams_view_tech: ['stream', ['codec_info', 'bitrate_kbps']], streams_view_archive: ['stream', ['tv_archive_hours', 'tv_archive_duration']],
    streams_view_bouquets: ['stream', ['category_ids', 'category_names', 'bouquet_ids']],
    vod_view_sources: ['vod', ['source', 'direct_source']], vod_view_servers: ['vod', ['server_ids']], vod_view_tech: ['vod', ['container', 'duration_secs']], vod_view_bouquets: ['vod', ['category_ids', 'bouquet_ids']],
    servers_view_network: ['server', ['host', 'private_ip', 'http_port']], servers_view_load: ['server', ['live']],
    logs_view_detail: ['log', ['message', 'meta']],
    conn_view: ['line', ['connections']], conn_network: ['line', ['isp', 'user_agent']], conn_server: ['line', ['server_id', 'forced_server_id']],
  };
  for (const [perm, [type, fields]] of Object.entries(FIELDS)) {
    await setPerms(ids.rev, { ...allOn, [perm]: false });
    const off = await fetchAll(tRev, PATHS[type]);
    for (const f of fields) { const hit = off.find((r) => r.status === 200 && has(r.json, f)); if (hit) throw new Error(`ÉCHEC : ${perm} décoché, « ${f} » encore dans ${hit.path}`); }
    await setPerms(ids.rev, allOn);
    const on = await fetchAll(tRev, PATHS[type]);
    for (const f of fields) if (!on.some((r) => r.status === 200 && has(r.json, f))) throw new Error(`ÉCHEC : ${perm} coché, « ${f} » introuvable (${type})`);
    log(`ok — ${perm} : ${fields.join(', ')} absents décoché (${PATHS[type].length} chemins), présents coché`);
  }
  // routes entières attachées à un sous-droit
  const gate = async (perm, p) => { await setPerms(ids.rev, { ...allOn, [perm]: false }); const a = (await api('GET', p, { token: tRev })).status; await setPerms(ids.rev, allOn); const b = (await api('GET', p, { token: tRev })).status; check(a === 403 && b !== 403, `${p} : refusé sans ${perm} (HTTP ${a}), ouvert avec (HTTP ${b})`); };
  await conns();
  await gate('streams_view_clients', `/api/streams/${ids.st}/clients`); await gate('streams_view_sources', `/api/streams/${ids.st}/log`); await gate('streams_view_archive', `/api/streams/${ids.st}/archive`);
  await gate('lines_activity', `/api/lines/${ids.line}/activity`); await gate('lines_activity', `/api/lines/${ids.line}/stats`);
  await gate('stats_live', '/api/stats/live'); await gate('stats_channels', '/api/stats/channels'); await gate('stats_vod', '/api/stats/vod'); await gate('stats_lines', '/api/stats/lines'); await gate('stats_global', '/api/stats/global');
  // spectateurs d'un flux : un revendeur ne voit que les connexions de ses lines
  await conns();
  const cl = await api('GET', `/api/streams/${ids.st}/clients`, { token: tRev });
  check(cl.json.count === 2 && cl.json.connections.length === 1 && cl.json.connections[0].username === 'vis_line' && !('tok' in cl.json.connections[0]), 'spectateurs d\'un flux : total 2, détail limité à sa line, sans jeton de lecture');
  // serveurs : un compte qui ne les gère pas ne reçoit qu'un nom (ou rien)
  await setPerms(ids.rev, { streams_view: true, streams_view_servers: true });
  const pick = (await api('GET', '/api/servers?limit=100', { token: tRev })).json.rows.find((x) => x.id === ids.srv);
  check(pick && pick.name === 'Vis Edge' && !('host' in pick) && !('private_ip' in pick) && !('stats' in pick), 'liste des serveurs sans « gérer les serveurs » : nom seul');
  await setPerms(ids.rev, { streams_view: true });
  check((await api('GET', '/api/servers?limit=100', { token: tRev })).json.rows.length === 0, 'liste des serveurs sans le sous-droit « serveurs qui diffusent » : vide');
  check(JSON.stringify((await api('GET', '/api/streams/running/map', { token: tRev })).json).includes(String(ids.srv)) === false, 'carte des flux en cours : pas de numéro de serveur');

  // ---------- 3. tri, filtre, recherche, écriture d'un champ masqué ----------
  await setPerms(ids.rev, classic);
  const names = async (p, token = tRev) => ((await api('GET', p, { token })).json?.rows || []).filter((x) => /^Vis /.test(x.name || x.title || '')).map((x) => x.name || x.title);
  check((await names('/api/streams?q=fournisseur')).length === 0, 'recherche sur le lien source : aucun résultat pour le revendeur');
  check((await names('/api/streams?q=contrat')).length === 0, 'recherche sur la note du flux : aucun résultat');
  check((await names('/api/streams?q=fournisseur', tAdm)).join() === 'Vis Chaine', 'la même recherche trouve le flux pour un admin');
  check((await names(`/api/streams?q=Vis&f_server=${ids.srv}`)).length === 2, 'filtre par serveur ignoré pour le revendeur (les 2 flux)');
  check((await names(`/api/streams?q=Vis&f_server=${ids.srv}`, tAdm)).join() === 'Vis Chaine', 'filtre par serveur appliqué pour un admin');
  check((await names(`/api/streams?q=Vis&f_sources=x`)).length === 2 && (await names(`/api/streams?q=Vis&f_notes=${encodeURIComponent('contrat fournisseur')}`)).length === 2, 'filtre direct sur une colonne masquée : ignoré');
  const order = await names('/api/streams?q=Vis'); const byNotes = await names('/api/streams?q=Vis&sort=notes&dir=desc'); const byServer = await names('/api/streams?q=Vis&sort=server_id&dir=asc');
  check(byNotes.join() === order.join() && byServer.join() === order.join(), 'tri sur une colonne masquée : ignoré (ordre par défaut)');
  await setPerms(ids.rev, { ...classic, streams_view_clients: false });
  check((await names('/api/streams?q=Vis&sort=clients&dir=asc')).join() === order.join(), 'tri par spectateurs ignoré quand le nombre de spectateurs est masqué');
  await setPerms(ids.rev, classic);
  check((await names('/api/streams?q=Vis&sort=clients&dir=asc')).join() !== order.join(), 'tri par spectateurs appliqué quand il est visible');
  check((await names('/api/movies?q=srv')).length === 0 && (await names('/api/episodes/list?q=ep1.mkv')).length === 0 && (await names('/api/episodes?q=ep1.mkv')).length === 0, 'recherche sur le chemin d\'un film ou d\'un épisode : aucun résultat');
  check((await names('/api/movies?q=srv', tAdm)).join() === 'Vis Film', 'la même recherche trouve le film pour un admin');
  const lq = await api('GET', '/api/lines?q=interne', { token: tRev }); check(lq.json.total === 0, 'recherche d\'une line par la note admin : aucun résultat');
  check((await api('GET', '/api/lines?q=192.0.2', { token: tRev })).json.total === 0, 'recherche d\'une line par adresse IP : aucun résultat');
  check(!(await api('GET', '/api/search?q=interne', { token: tRev })).text.includes('vis_line'), 'recherche globale par la note admin : rien');
  check((await api('GET', '/api/lines?sort=notes', { token: tRev })).status === 200 && (await api('GET', '/api/servers?sort=agent_token&f_host=vis-edge.invalid', { token: tRev })).status === 200, 'tri ou filtre sur un champ secret : sans erreur et sans effet');
  const lg = await api('GET', '/api/logs?source=vis-essai&q=introuvable-xyz', { token: tRev }); check(lg.json.length === 1 && !('message' in lg.json[0]), 'journaux sans le texte complet : recherche ignorée, texte absent');
  // modification : le formulaire renvoie vides les champs qu'il n'a pas reçus ; ils ne sont pas écrasés
  const putS = await api('PUT', `/api/streams/${ids.st}`, { token: tRev, body: { name: 'Vis Chaine', notes: '', custom_ffmpeg_args: '-effacé', server_ids: [], bouquet_ids: [] } });
  check(putS.status === 200 && !has(putS.json, 'notes') && !has(putS.json, 'sources'), `modification d'un flux par le revendeur : réponse sans champ masqué (HTTP ${putS.status} ${putS.status >= 400 ? putS.text.slice(0, 150) : ''})`);
  const kept = await one('SELECT notes, custom_ffmpeg_args, server_ids FROM streams WHERE id=$1', [ids.st]);
  check(kept.notes === 'contrat fournisseur' && !kept.custom_ffmpeg_args && kept.server_ids.length === 1, 'champs masqués intacts en base après la modification');
  const pm = await api('PUT', `/api/movies/${ids.mov}`, { token: tRev, body: { name: 'Vis Film', source: '', server_ids: [] } });
  check(pm.status === 200 && (await one('SELECT source FROM movies WHERE id=$1', [ids.mov])).source === '/srv/vis/film.mkv', 'lien source du film intact après une modification par le revendeur');

  // ---------- 4. héritage groupe / compte ; sous-revendeur ----------
  const g = await api('POST', '/api/users/groups', { token: tSup, body: { name: 'Vis Groupe', permissions: { streams_view: true, streams_view_sources: true, streams_view_clients: false } } });
  check(g.status === 200 && g.json.permissions.streams_view_sources === true && g.json.permissions.streams_view_clients === false && g.json.permissions.streams_view_tech === true && g.json.permissions.streams_view_servers === false, 'groupe créé : sous-droits cochés gardés, absents = accordés sauf sensibles');
  await setPerms(ids.rev, {});
  check((await put(ids.rev, { group_id: g.json.id })).status === 200, 'revendeur placé dans le groupe');
  async function put(id, body) { const r = await api('PUT', `/api/users/${id}`, { token: tAdm, body }); await redis.del(`user:${ids.rev}:state`, `user:${ids.sous}:state`); return r; }
  const seen = async (token = tRev) => (await api('GET', `/api/streams/${ids.st}`, { token })).json || {};
  let s = await seen(); check('sources' in s && !('clients' in s) && 'codec_info' in s && !('server_ids' in s), 'droits du groupe appliqués (liens sources visibles, spectateurs masqués)');
  check((await put(ids.rev, { permissions: { streams_view_sources: false, streams_view_clients: true } })).status === 200, 'exception posée sur le compte');
  s = await seen(); check(!('sources' in s) && 'clients' in s, 'exception du compte prioritaire sur le groupe');
  await put(ids.rev, { permissions: {} });
  s = await seen(); check('sources' in s && !('clients' in s), 'retour aux droits du groupe');
  const me = (await api('GET', '/api/auth/me', { token: tRev })).json.user.effective_permissions;
  check(me.streams_view_sources === true && me.streams_view_clients === false && me.vod_view === false, 'droits effectifs renvoyés au panel');
  // sous-revendeur : l'admin lui coche tout, mais son revendeur n'a ni les spectateurs ni le catalogue VOD
  check((await put(ids.sous, { permissions: allOn })).status === 200, 'tous les droits cochés sur le sous-revendeur');
  s = await seen(tSous); check('sources' in s && 'codec_info' in s && !('clients' in s) && !('server_ids' in s), 'sous-revendeur : jamais plus que son revendeur (spectateurs et serveurs masqués)');
  check((await api('GET', '/api/movies', { token: tSous })).status === 403, 'sous-revendeur : pas de catalogue VOD si son revendeur ne l\'a pas');
  const meS = (await api('GET', '/api/auth/me', { token: tSous })).json.user.effective_permissions;
  check(meS.streams_view === true && meS.streams_view_clients === false && meS.vod_view === false, 'droits effectifs du sous-revendeur plafonnés');

  // ---------- 5. « voir le panel comme ce compte » ----------
  check((await api('POST', `/api/users/${ids.rev}/view-as`, { token: tAdm })).status === 403, 'aperçu refusé à un admin (superadmin seulement)');
  check((await api('POST', `/api/users/${ids.sup}/view-as`, { token: tSup })).status === 400, 'aperçu refusé sur un superadmin');
  const va = await api('POST', `/api/users/${ids.rev}/view-as`, { token: tSup });
  check(va.status === 200 && va.json.access && va.json.username === 'vis_rev', 'aperçu ouvert par le superadmin, sans mot de passe du compte');
  const tView = va.json.access;
  const vme = await api('GET', '/api/auth/me', { token: tView });
  check(vme.json.user.username === 'vis_rev' && vme.json.view_only === true, 'l\'aperçu voit le panel comme le revendeur, marqué lecture seule');
  s = await seen(tView); check('sources' in s && !('clients' in s), 'aperçu : mêmes informations que le compte');
  for (const [m, p, b] of [['POST', '/api/lines', { username: 'vis_cree', password: 'x' }], ['PUT', `/api/lines/${ids.line}`, { reseller_notes: 'x' }], ['DELETE', `/api/lines/${ids.line}`, null], ['POST', `/api/streams/${ids.st}/start`, {}], ['POST', '/api/auth/api-key', {}]]) {
    const r = await api(m, p, { token: tView, body: b }); check(r.status === 403 && /lecture seule/.test(r.text), `aperçu : ${m} ${p} refusé (HTTP ${r.status})`);
  }
  check(!!(await one(`SELECT 1 AS ok FROM lines WHERE id=$1`, [ids.line])) && !(await one(`SELECT 1 AS ok FROM lines WHERE username='vis_cree'`)), 'aperçu : rien n\'a été créé ni supprimé');
  const au = await one(`SELECT user_id, details FROM audit_logs WHERE action = 'user.view_as' ORDER BY id DESC LIMIT 1`);
  check(au && Number(au.user_id) === ids.sup && JSON.stringify(au.details).includes('vis_rev'), 'aperçu écrit dans le journal, au nom du superadmin');

  // ---------- 6. temps réel (WebSocket) ----------
  const tick = (token) => new Promise((resolve, reject) => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?token=${token}`); const to = setTimeout(() => { ws.close(); reject(new Error('ÉCHEC : aucun message temps réel en 30 s')); }, 30000); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'tick') { clearTimeout(to); ws.close(); resolve(m.data); } }; ws.onerror = () => {}; });
  const tkA = await tick(tAdm); check(tkA.servers.some((x) => x.name === 'Vis Edge') && typeof tkA.connections === 'number', 'temps réel, admin : serveurs et total des connexions');
  const tkR = await tick(await login('vis_rev')); check(Array.isArray(tkR.servers) && tkR.servers.length === 0 && !('connections' in tkR), 'temps réel, revendeur : ni serveur ni total du panel');
  log('ESSAI SOUS-DROITS ET MASQUAGE : OK');
}

try { await main(); } catch (e) { failed = true; console.error(String(e.stack || e.message || e)); console.error('---- sortie du serveur ----\n' + out.slice(-6000)); }
finally {
  try { server?.kill('SIGKILL'); } catch {}
  await cleanup();
  redis.disconnect();
  process.exit(failed ? 1 : 0);
}
