// /api/dashboard, /api/security, /api/settings, /api/logs
import fs from 'node:fs';
import path from 'node:path';
import { registerCrud } from '../lib/crud.js';
import { asnOrder, ASN_SOURCES } from '../lib/geoip.js';
import { one, many, query, tx } from '../db/pool.js';

const ACTIVITY_MAX = 10000; // historique des connexions : compte et pagination bornés
import * as sm from '../services/streamManager.js';
import { redis } from '../lib/redis.js';
import { allSettings, setSetting, loadSettings, getSetting } from '../lib/settings.js';
import { allConnectionsCount, allConnections } from '../services/lineAuth.js';
import { onlineServers } from '../services/loadBalancer.js';
import { refreshSecurityLists, securityLists, refreshServerIps, securityChanged } from '../plugins/security.js';
import { normIspPattern, normAllowValue, cleanUaRule, geoProblems } from '../lib/accessRules.js';
import { audit } from '../lib/logger.js';
import { ROLE_LEVEL } from '../plugins/auth.js';
import { config } from '../config.js';
import { runHelper } from '../services/serverService.js';
import { sysLog } from '../lib/logger.js';

export async function dashboardRoutes(app) {
  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const isAdmin = ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin;
    const scope = await app.scopeUserIds(req);
    const lp = scope ? [scope] : [];
    const lw = scope ? 'WHERE owner_id = ANY($1)' : '';
    const lines = await one(`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE enabled AND admin_enabled AND (exp_date IS NULL OR exp_date > now()))::int AS active,
        count(*) FILTER (WHERE exp_date IS NOT NULL AND exp_date <= now())::int AS expired,
        count(*) FILTER (WHERE is_trial)::int AS trial,
        count(*) FILTER (WHERE exp_date BETWEEN now() AND now() + interval '7 days')::int AS expiring_soon
      FROM lines ${lw}`, lp);
    const connLimit = Math.min(Number(req.query.conn_limit) || 500, 5000);
    const connectionsTotal = await allConnectionsCount();
    let conns = await allConnections(scope ? {} : { limit: connLimit });
    if (scope) { const ids = new Set(scope.map(String)); const owners = await many('SELECT id FROM lines WHERE owner_id = ANY($1)', [scope]); const lineIds = new Set(owners.map((o) => String(o.id))); conns = conns.filter((c) => lineIds.has(String(c.line_id))); void ids; }
    const streamNames = conns.length ? Object.fromEntries((await many('SELECT id, name FROM streams WHERE id = ANY($1)', [[...new Set(conns.filter((c) => c.type === 'live').map((c) => Number(c.id)))]])).map((s) => [s.id, s.name])) : {};
    const restreamers = conns.length ? new Set((await many('SELECT id FROM lines WHERE is_restreamer AND id = ANY($1)', [[...new Set(conns.map((c) => Number(c.line_id)).filter(Boolean))]])).map((l) => l.id)) : new Set();
    const base = { lines, connections_total: connectionsTotal, connections: conns.slice(0, connLimit).map((c) => ({ ...c, stream_name: c.type === 'live' ? streamNames[c.id] : c.type, is_restreamer: restreamers.has(Number(c.line_id)) })), me: await one('SELECT credits FROM users WHERE id=$1', [req.user.id]) };
    if (!isAdmin) return base;
    const streams = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status='running')::int AS running, count(*) FILTER (WHERE status='error' OR status='no_source')::int AS errors, count(*) FILTER (WHERE enabled)::int AS enabled FROM streams WHERE system_key IS NULL`);
    try { const rm = await sm.runningMap(); const sys = new Set((await many(`SELECT id FROM streams WHERE system_key IS NOT NULL`)).map((r) => r.id)); streams.running = Object.keys(rm).filter((id) => !sys.has(Number(id))).length; } catch {} // présence réelle (tous serveurs), pas la colonne status
    const vod = await one(`SELECT (SELECT count(*)::int FROM movies) AS movies, (SELECT count(*)::int FROM series) AS series, (SELECT count(*)::int FROM episodes) AS episodes`);
    const users = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE role IN ('reseller','subreseller'))::int AS resellers FROM users`);
    const servers = (await onlineServers()).map((s) => ({ id: s.id, name: s.name, type: s.type, online: s.online, clients: s.clients, cpu: s.cpu }));
    const serverStats = [];
    for (const s of servers) { const st = await redis.hgetall(`server:${s.id}:stats`); serverStats.push({ ...s, stats: st && st.ts ? numify(st) : null }); }
    const logs = await many('SELECT * FROM system_logs ORDER BY id DESC LIMIT 30');
    const topStreams = await many(`SELECT id, name, clients, bitrate_kbps, status FROM streams WHERE clients > 0 ORDER BY clients DESC LIMIT 10`);
    const history = await many(`SELECT date_trunc('minute', created_at) AS t, sum(clients)::int AS clients, sum(net_out_bps)::bigint AS net_out, sum(net_in_bps)::bigint AS net_in, avg(cpu)::real AS cpu FROM server_stats WHERE created_at > now() - interval '6 hours' GROUP BY 1 ORDER BY 1`);
    // v2.9.45 — tableau de bord enrichi : pays des spectateurs (connexions actives), trafic total (intégration des débits minute
    // de server_stats : somme(bps) × 60 s / 8), par jour sur 7 jours, aujourd'hui et 30 jours ; historique 24 h par pas de 5 min
    const countries = {}; for (const c of conns) { const k = String(c.country || '').toUpperCase(); if (k && k.length === 2) countries[k] = (countries[k] || 0) + 1; }
    const trafficDays = await many(`SELECT date_trunc('day', created_at) AS d, (sum(net_out_bps) * 60 / 8)::bigint AS bytes_out, (sum(net_in_bps) * 60 / 8)::bigint AS bytes_in, max(clients_sum) AS peak_clients
      FROM (SELECT created_at, net_out_bps, net_in_bps, sum(clients) OVER (PARTITION BY date_trunc('minute', created_at)) AS clients_sum FROM server_stats WHERE created_at > now() - interval '7 days') x GROUP BY 1 ORDER BY 1`).catch(() => []);
    const trafficTotals = await one(`SELECT (sum(net_out_bps) FILTER (WHERE created_at > date_trunc('day', now())) * 60 / 8)::bigint AS today_out,
        (sum(net_out_bps) FILTER (WHERE created_at > now() - interval '30 days') * 60 / 8)::bigint AS month_out,
        (sum(net_in_bps) FILTER (WHERE created_at > now() - interval '30 days') * 60 / 8)::bigint AS month_in,
        (sum(net_out_bps) * 60 / 8)::bigint AS all_out, min(created_at) AS since FROM server_stats`).catch(() => null);
    const history24 = await many(`SELECT to_timestamp(floor(extract(epoch FROM created_at) / 300) * 300) AS t, (sum(clients) / greatest(1, count(DISTINCT date_trunc('minute', created_at))))::int AS clients,
        (sum(net_out_bps) / greatest(1, count(DISTINCT date_trunc('minute', created_at))))::bigint AS net_out, (sum(net_in_bps) / greatest(1, count(DISTINCT date_trunc('minute', created_at))))::bigint AS net_in
      FROM server_stats WHERE created_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`).catch(() => []);
    return { ...base, streams, vod, users, servers: serverStats, logs, topStreams, history, history24, countries, traffic: { days: trafficDays, ...(trafficTotals || {}) }, server_id: config.serverId };
  });
}
const numify = (h) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v !== '' && !isNaN(v) ? Number(v) : v]));

export async function securityRoutes(app) {
  const admin = app.requireRole('admin');
  /** GeoIP : état des bases (source, date) et test d'une IP */
  app.get('/geoip', { preHandler: admin }, async (req) => {
    const { geoipStatus, lookupIp } = await import('../lib/geoip.js');
    const st = geoipStatus();
    const ip = String(req.query.ip || '').trim();
    // 3.22.0 — état des bases de CHAQUE serveur (publié par chacun) : une base absente ou ancienne sur un edge est visible ici
    const servers = await many('SELECT id, name, type FROM servers WHERE enabled = true ORDER BY type DESC, id');
    const raw = servers.length ? await redis.mget(servers.map((s) => `server:${s.id}:geo`)) : [];
    const list = servers.map((s, i) => { let g = null; try { g = raw[i] ? JSON.parse(raw[i]) : null; } catch {} if (s.id === config.serverId) g = { ...st, at: Date.now(), version: config.version }; return { id: s.id, name: s.name, type: s.type, status: g, problems: geoProblems(g) }; });
    // 3.23.0 — même base ip2asn partout : un serveur dont la base diffère de celle du main est signalé
    for (const s of list) { if (s.status && s.id !== config.serverId && (s.status.ip2asn?.sha256 || null) !== (st.ip2asn?.sha256 || null)) s.problems.push(st.ip2asn ? 'base ip2asn différente de celle du main (reprise automatique en 1 à 5 minutes après la mise à jour du serveur)' : 'base ip2asn présente ici mais pas sur le main'); }
    return { ...st, asn: !!st.asn, country: !!st.country, sources: st, problems: geoProblems(st), servers: list, test: ip ? { ip, ...lookupIp(ip) } : null };
  });
  // ---------- 3.23.0 — base ASN « ip2asn » : état, source, téléchargement, envoi, fichier déposé, retour arrière ----------
  const ip2 = () => import('../services/ip2asnBase.js');
  const ip2done = async (req, action, r, extra = {}) => { await audit(req, `ip2asn.${action}`, 'security', null, { ok: r.ok, reason: r.reason, sha256: r.meta?.sha256, ...extra }); return r; };
  app.get('/ip2asn', { preHandler: admin }, async () => {
    const m = await ip2(); const st = await m.ip2asnState();
    return { ...st, files: m.listGeoFiles(), order: asnOrder(), sources: ASN_SOURCES };
  });
  app.post('/ip2asn/settings', { preHandler: admin }, async (req) => {
    const b = req.body || {};
    if (b.mode !== undefined) await setSetting('ip2asn_mode', b.mode === 'manual' ? 'manual' : 'auto');
    if (Array.isArray(b.order)) { const o = b.order.filter((x) => ASN_SOURCES.includes(x)); await setSetting('asn_source_order', [...new Set([...o, ...ASN_SOURCES])].join(',')); (await ip2()).applyAsnOrder(); }
    await audit(req, 'ip2asn.settings', 'security', null, { mode: b.mode, order: b.order });
    return { ok: true, mode: getSetting('ip2asn_mode', 'auto'), order: asnOrder() };
  });
  app.post('/ip2asn/download', { preHandler: admin, config: { rateLimit: { max: 6, timeWindow: '1 hour' } } }, async (req) => ip2done(req, 'download', await (await ip2()).downloadIp2asn('téléchargement demandé')));
  app.post('/ip2asn/rollback', { preHandler: admin }, async (req) => ip2done(req, 'rollback', await (await ip2()).rollbackIp2asn()));
  /** Fichier déjà présent dans le dossier geoip (déposé par SFTP) : seul un nom de fichier de ce dossier est accepté, jamais un chemin */
  app.post('/ip2asn/use', { preHandler: admin }, async (req, reply) => {
    const m = await ip2(); const names = [].concat(req.body?.names || req.body?.name || []).slice(0, 2).map(String);
    const files = names.map((n) => m.geoFile(n));
    if (!files.length || files.some((f) => !f)) return reply.code(400).send({ error: 'Fichier introuvable dans le dossier geoip (.tsv ou .tsv.gz attendu)' });
    return ip2done(req, 'use', await m.installIp2asn(files, `fichier choisi (${names.join(', ')})`), { names });
  });
  /** Navigateur de fichiers du panel, enfermé dans le dossier geoip : même forme de réponse que /vod-folders/browse */
  app.get('/ip2asn/files', { preHandler: admin }, async () => { const m = await ip2(); return { path: m.geoDir(), parent: null, entries: m.listGeoFiles() }; });
  /** Envoi depuis le navigateur (multipart, champ file) : écrit dans un fichier temporaire, contrôlé, puis mis en service ou refusé */
  app.post('/ip2asn/upload', { preHandler: admin }, async (req, reply) => {
    const m = await ip2(); const { IP2ASN_LIMITS } = await import('../lib/ip2asn.js');
    const part = await req.file({ limits: { fileSize: IP2ASN_LIMITS.fileBytes, files: 1 } });
    if (!part) return reply.code(400).send({ error: 'Fichier requis' });
    const orig = path.basename(part.filename || 'fichier').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
    if (!/\.tsv(\.gz)?$/.test(orig)) { part.file.resume(); return reply.code(400).send({ error: 'Fichier .tsv ou .tsv.gz attendu' }); }
    const dir = path.join(m.geoDir(), 'ip2asn'); fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `upload-${process.pid}-${Date.now()}.tmp`);
    try {
      await new Promise((res, rej) => { const w = fs.createWriteStream(tmp, { mode: 0o640 }); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); });
      if (part.file.truncated) return reply.code(400).send({ error: `Fichier trop volumineux (${IP2ASN_LIMITS.fileBytes / 1048576} Mo max)` });
      return await ip2done(req, 'upload', await m.installIp2asn([tmp], `fichier envoyé (${orig})`), { name: orig });
    } finally { try { fs.unlinkSync(tmp); } catch {} }
  });
  /** « Simuler sur l'historique » : connexions des 7 derniers jours qui seraient refusées aujourd'hui. Lecture seule. */
  app.post('/simulate', { preHandler: admin, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async () => (await import('../services/accessSim.js')).simulateHistory(7));
  /** 3.22.0 — « Tester une IP » : pays, ASN, opérateur, base utilisée, puis verdict et règle appliquée, sur le serveur choisi (main ou edge) */
  app.post('/ip-test', { preHandler: admin, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = req.body || {}; const sid = Number(b.server_id || config.serverId);
    const ip = String(b.ip || '').trim(); const line = String(b.line || '').trim().slice(0, 255);
    if (!(await import('node:net')).default.isIP(ip.replace(/^::ffff:/i, ''))) return reply.code(400).send({ error: 'Adresse IP invalide' });
    if (sid === config.serverId) { const { ipTest } = await import('../services/ipTest.js'); return ipTest({ ip, line }); }
    if (!(await one('SELECT 1 FROM servers WHERE id=$1', [sid]))) return reply.code(404).send({ error: 'Serveur introuvable' });
    const nonce = Math.random().toString(36).slice(2, 10);
    await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'ip-test', nonce, ip, line }));
    for (let i = 0; i < 30; i++) { const raw = await redis.get(`server:${sid}:iptest:${nonce}`); if (raw) { await redis.del(`server:${sid}:iptest:${nonce}`); return JSON.parse(raw); } await new Promise((r) => setTimeout(r, 200)); }
    return reply.code(504).send({ error: `Le serveur ${sid} n'a pas répondu (hors ligne, ou pas encore en version 3.22.0)` });
  });

  /** Mise à jour des bases intégrées (npm update des paquets DB-IP Lite) puis rechargement dans tous les processus */
  app.post('/geoip/update', { preHandler: app.requireRole('superadmin') }, async () => {
    // 3.22.0 — chaque serveur met à jour SES bases : le main ici, les edges par commande (leur état se met à jour dans la liste en 1 à 3 minutes)
    const { updateGeoHere } = await import('../services/geoUpdate.js');
    for (const s of await many(`SELECT id FROM servers WHERE enabled = true AND id <> $1`, [config.serverId])) await redis.publish(`server:${s.id}:cmd`, JSON.stringify({ cmd: 'geoip-update' })).catch(() => {});
    return updateGeoHere();
  });
  await app.register(async (s) => registerCrud(s, { table: 'blocked_ips', fields: ['ip', 'reason', 'expires_at'], search: ['ip', 'reason'], onChange: securityChanged }), { prefix: '/blocked-ips' });
  await app.register(async (s) => registerCrud(s, { table: 'admin_ip_whitelist', fields: ['ip', 'label'], search: ['ip', 'label'], role: 'superadmin', onChange: securityChanged }), { prefix: '/whitelist' });
  await app.register(async (s) => registerCrud(s, { table: 'blocked_isps', fields: ['pattern', 'reason', 'scope'], beforeCreate: (b) => (b?.pattern === undefined ? b : { ...b, pattern: normIspPattern(b.pattern) }), beforeUpdate: (b) => (b?.pattern === undefined ? b : { ...b, pattern: normIspPattern(b.pattern) }), search: ['pattern'], onChange: securityChanged }), { prefix: '/blocked-isps' });
  await app.register(async (s) => registerCrud(s, { table: 'access_allowlist', fields: ['value', 'label'], beforeCreate: (b) => (b?.value === undefined ? b : { ...b, value: normAllowValue(b.value) }), beforeUpdate: (b) => (b?.value === undefined ? b : { ...b, value: normAllowValue(b.value) }), search: ['value', 'label'], onChange: securityChanged }), { prefix: '/allowlist' });
  /** Listes d'ASN datacenters / VPN (téléchargées, sinon liste intégrée) + ASN ajoutés dans « ISP / VPN bloqués » ; ?q= filtre par numéro ou nom */
  app.get('/datacenter-asn', { preHandler: admin }, async (req) => {
    const { asnListsInfo } = await import('../lib/geoip.js'); const { ASN_LIST_URLS, ASN_LIST_DAYS } = await import('../services/asnLists.js');
    await refreshSecurityLists(true);
    const L = securityLists(); const info = asnListsInfo();
    const rows = [...info.vpn].map(([asn, name]) => ({ asn, name, kind: 'vpn' }));
    for (const [asn, name] of info.datacenter) if (!info.vpn.has(asn)) rows.push({ asn, name, kind: 'datacenter' });
    const custom = (await many('SELECT pattern, reason, scope FROM blocked_isps')).filter((r) => /^as\d+$/i.test(String(r.pattern).trim()));
    for (const c of custom) { const n = Number(String(c.pattern).trim().slice(2)); if (!rows.some((r) => r.asn === n)) rows.push({ asn: n, name: c.reason || '—', kind: 'custom', scope: c.scope === 'all' ? 'all' : 'normal' }); }
    const q = String(req.query.q || '').trim().toLowerCase().replace(/^as/, '');
    const shown = rows.filter((r) => !q || String(r.asn).includes(q) || String(r.name || '').toLowerCase().includes(q)).sort((a, b) => (a.kind === b.kind ? a.asn - b.asn : a.kind === 'vpn' ? -1 : b.kind === 'vpn' ? 1 : a.kind === 'custom' ? 1 : -1));
    return { enabled: getSetting('block_datacenter_asn', true) !== false, vpn_enabled: getSetting('block_vpn_asn', true) !== false, builtin: info.builtin, updated_at: getSetting('asn_lists_updated_at', '') || null, every_days: ASN_LIST_DAYS, sources: ASN_LIST_URLS,
      counts: { datacenter: rows.filter((r) => r.kind === 'datacenter').length, vpn: rows.filter((r) => r.kind === 'vpn').length, custom: rows.filter((r) => r.kind === 'custom').length },
      total: shown.length, rows: shown.slice(0, 300).map((r) => ({ ...r, allowed: L.allowAsn?.has(Number(r.asn)) || false })) };
  });
  /** Régénère le sel des jetons internes : tous les liens /internal/… déjà émis cessent de fonctionner, les relais en cours sont coupés et repartent avec un nouveau jeton */
  app.post('/rotate-internal-tokens', { preHandler: app.requireRole('superadmin') }, async (req) => {
    const { randomBytes } = await import('node:crypto'); const { setSetting } = await import('../lib/settings.js');
    await setSetting('relay_token_salt', randomBytes(16).toString('hex'));
    await audit(req, 'security.rotate_internal_tokens', 'settings', null);
    sysLog('security', `Jetons internes régénérés par ${req.user?.username || '?'} : les anciens liens /internal/ sont refusés`, { level: 'warn' });
    return { ok: true };
  });
  /** Alertes Discord : envoi immédiat d'un message de test (3.19.0) */
  app.post('/alerts-test', { preHandler: app.requireRole('superadmin') }, async (req, reply) => { const { sendTestAlert } = await import('../services/alerts.js'); try { return await sendTestAlert(); } catch (e) { return reply.code(400).send({ error: e.message }); } });
  /** Status des services → Discord : envoi immédiat (bouton « Tester ») */
  app.post('/discord-status-test', { preHandler: app.requireRole('superadmin') }, async (req, reply) => { const { pushDiscordStatus } = await import('../services/discordStatus.js'); try { return await pushDiscordStatus({ force: true }); } catch (e) { return reply.code(400).send({ error: e.message }); } });
  /** Adresses reconnues comme serveurs du panel (accès internes) */
  app.get('/internal-peers', { preHandler: admin }, async () => { const { serverIps } = await import('../lib/trustedPeers.js'); await refreshServerIps(true); return { ips: serverIps(), lock: getSetting('internal_ip_lock', true) !== false }; });
  app.post('/datacenter-asn/update', { preHandler: admin }, async (req, reply) => {
    const { updateAsnLists } = await import('../services/asnLists.js');
    try { const r = await updateAsnLists(); await audit(req, 'security.asn_lists_update', 'settings', null, r); return r; } catch (e) { return reply.code(502).send({ error: `Téléchargement impossible : ${e.message}` }); }
  });
  await app.register(async (s) => registerCrud(s, { table: 'blocked_user_agents', fields: ['pattern', 'mode'], beforeCreate: (b) => ({ ...b, ...(b?.pattern !== undefined ? { pattern: cleanUaRule(b).pattern } : {}), ...(b?.mode !== undefined ? { mode: cleanUaRule(b).mode } : {}) }), beforeUpdate: (b) => ({ ...b, ...(b?.pattern !== undefined ? { pattern: cleanUaRule(b).pattern } : {}), ...(b?.mode !== undefined ? { mode: cleanUaRule(b).mode } : {}) }), search: ['pattern'], onChange: securityChanged }), { prefix: '/blocked-uas' });

  /** Détection de restream : lines dont l'activité des dernières heures est suspecte (note 0-100 + raisons). ?hours=1..168 &min= &restreamers=1 */
  app.get('/restream', { preHandler: admin }, async (req) => {
    const { restreamSuspects } = await import('../services/restreamDetect.js');
    return restreamSuspects({ hours: req.query.hours, min: req.query.min === undefined ? 20 : Number(req.query.min) || 0, restreamers: req.query.restreamers === '1' });
  });
  /** Détection de vol de VOD : lines qui ouvrent un nombre anormal de films / épisodes. ?hours=1..168 &min= */
  app.get('/vod-theft', { preHandler: admin }, async (req) => {
    const { vodTheftSuspects } = await import('../services/restreamDetect.js');
    return vodTheftSuspects({ hours: req.query.hours, min: req.query.min === undefined ? 20 : Number(req.query.min) || 0 });
  });
  /** Codes d'accès supplémentaires du panel (lib/accessCodes.js) */
  app.get('/access-codes', { preHandler: app.requireRole('superadmin') }, async () => ({ main: String(getSetting('panel_access_code', '') || '').trim(), codes: getSetting('panel_access_codes', []) || [], base: config.publicUrl.replace(/\/$/, '') }));
  app.put('/access-codes', { preHandler: app.requireRole('superadmin') }, async (req, reply) => {
    const { cleanCodes } = await import('../lib/accessCodes.js');
    let codes; try { codes = cleanCodes(req.body?.codes, String(getSetting('panel_access_code', '') || '').trim()); } catch (e) { return reply.code(400).send({ error: e.message }); }
    await setSetting('panel_access_codes', codes); await loadSettings(true);
    await audit(req, 'security.access_codes', 'settings', null, { count: codes.length });
    return { ok: true, codes };
  });
  /** Bans temporaires (Redis) */
  app.get('/temp-bans', { preHandler: admin }, async () => {
    const keys = await redis.keys('ban:*');
    const out = [];
    for (const k of keys) out.push({ ip: k.slice(4), reason: await redis.get(k), ttl: await redis.ttl(k) });
    return out;
  });
  app.delete('/temp-bans/:ip', { preHandler: admin }, async (req) => { await redis.del(`ban:${req.params.ip}`); await audit(req, 'security.unban', 'ip', null, { ip: req.params.ip }); return { ok: true }; });
  app.get('/audit', { preHandler: admin }, async (req) => many('SELECT a.*, u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT $1', [Math.min(Number(req.query.limit) || 200, 1000)]));
  /** Historique des connexions avec filtres : line (username), stream_id / stream (nom), ip, isp, type, from, to (ISO), page/limit */
  app.get('/activity', { preHandler: admin }, async (req, reply) => {
    const { line, stream_id, stream, ip, isp, type, from, to, q, page = 1, limit = 100, ua } = req.query;
    const params = []; const where = [];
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
    if (q) { params.push(`%${q}%`); where.push(`(l.username ILIKE $${params.length} OR host(a.ip) LIKE $${params.length} OR s.name ILIKE $${params.length})`); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const lim = Math.min(Number(limit) || 100, 2000); const off = Math.min((Math.max(Number(page), 1) - 1) * lim, ACTIVITY_MAX);
    // Table de plusieurs millions de lignes (3.8.1) : le compte s'arrête à ACTIVITY_MAX et ne joint que les tables utiles au filtre ;
    // le tri par date suit l'index (arrêt dès la page remplie) ; 20 s maximum et pas de requête parallèle, pour ne jamais prendre le CPU des flux.
    const jl = line || q ? 'JOIN lines l ON l.id=a.line_id' : '';
    const js = stream || q ? `LEFT JOIN streams s ON s.id=a.stream_id AND a.stream_type='live' LEFT JOIN movies m ON m.id=a.stream_id AND a.stream_type='movie'` : '';
    const joins = `FROM line_activity a JOIN lines l ON l.id=a.line_id LEFT JOIN streams s ON s.id=a.stream_id AND a.stream_type='live' LEFT JOIN movies m ON m.id=a.stream_id AND a.stream_type='movie'`;
    try {
      return await tx(async (c) => {
        await c.query(`SET LOCAL statement_timeout = 20000`); await c.query('SET LOCAL max_parallel_workers_per_gather = 0');
        const total = (await c.query(`SELECT count(*)::int AS n FROM (SELECT 1 FROM line_activity a ${jl} ${js} ${w} LIMIT ${ACTIVITY_MAX + 1}) x`, params)).rows[0].n;
        const rows = (await c.query(`SELECT a.*, host(a.ip) AS ip, l.username, l.owner_id, COALESCE(s.name, m.name) AS stream_name ${joins} ${w} ORDER BY a.started_at DESC LIMIT ${lim} OFFSET ${off}`, params)).rows;
        return { rows, total: Math.min(total, ACTIVITY_MAX), more: total > ACTIVITY_MAX, page: Number(page), limit: lim };
      });
    } catch (e) {
      if (e.code === '57014') return reply.code(504).send({ error: 'Recherche trop longue (20 s) : réduisez la période (champs Du / Au) ou précisez le filtre' });
      throw e;
    }
  });
}

export async function settingsRoutes(app) {
  const superadmin = app.requireRole('superadmin');
  // relay_token_salt : secret interne, jamais envoyé au navigateur ni modifiable par cette route (rotation : POST /security/rotate-internal-tokens)
  app.get('/', { preHandler: superadmin }, async () => { const { relay_token_salt, ...rest } = allSettings(); return rest; });
  app.put('/', { preHandler: superadmin }, async (req) => {
    const before = allSettings();
    // 3.19.0 — webhook des alertes : même validation que celui du status (le panel n'appelle aucune autre adresse)
    if (req.body?.alerts_webhook) { const { validWebhook } = await import('../services/discordStatus.js'); if (!validWebhook(req.body.alerts_webhook)) throw Object.assign(new Error('Webhook des alertes : lien invalide (attendu : https://discord.com/api/webhooks/…)'), { statusCode: 400 }); }
    // webhook Discord changé : le message suivi est oublié (un nouveau sera créé dans le nouveau salon)
    if (req.body?.discord_status_webhook !== undefined && String(req.body.discord_status_webhook || '') !== String(before.discord_status_webhook || '')) await setSetting('discord_status_message_id', '');
    for (const [k, v] of Object.entries(req.body || {})) if (/^[a-z0-9_]+$/.test(k) && k !== 'relay_token_salt' && k !== 'discord_status_message_id') await setSetting(k, v);
    await loadSettings(true);
    if (req.body?.cloudflare_enabled !== undefined && !!req.body.cloudflare_enabled !== !!before.cloudflare_enabled) {
      const mode = req.body.cloudflare_enabled ? 'on' : 'off';
      const servers = await many('SELECT * FROM servers WHERE enabled = true');
      for (const s of servers) { try { const r = await runHelper(s, ['cloudflare', mode], { timeoutMs: 60000 }); sysLog('server', `Cloudflare real_ip ${mode} sur ${s.name} : ${(r.stdout || r.stderr).trim().slice(0, 200)}`, { level: r.code === 0 ? 'info' : 'warn' }); } catch (e) { sysLog('server', `Cloudflare ${mode} sur ${s.name} : ${e.message}`, { level: 'warn' }); } }
    }
    await audit(req, 'settings.update', 'settings', null, { keys: Object.keys(req.body || {}) });
    return allSettings();
  });
}

export async function logRoutes(app) {
  app.get('/', { preHandler: app.requirePermission('logs_view') }, async (req) => {
    const { source, level, q, limit = 200 } = req.query;
    const params = []; const where = [];
    if (source) { params.push(source); where.push(`source=$${params.length}`); }
    if (level) { params.push(level); where.push(`level=$${params.length}`); }
    if (q) { params.push(`%${q}%`); where.push(`message ILIKE $${params.length}`); }
    return many(`SELECT * FROM system_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${Math.min(Number(limit) || 200, 2000)}`, params);
  });
  app.delete('/', { preHandler: app.requireRole('superadmin') }, async () => { await query('TRUNCATE system_logs'); return { ok: true }; });
}
