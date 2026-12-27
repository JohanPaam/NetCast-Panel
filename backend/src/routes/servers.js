// /api/servers : serveurs main/edge, SSH, installation d'agent, stats
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { registerCrud } from '../lib/crud.js';
import { serverColTest } from '../lib/visibility.js';
import { one, many, query } from '../db/pool.js';
import { encrypt, randomToken } from '../lib/crypto.js';
import { redis } from '../lib/redis.js';
import { config } from '../config.js';
import { audit } from '../lib/logger.js';
import { sshTest, sshExec, installEdge, getServer, runHelper, removeServers } from '../services/serverService.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { capacityReport } from '../services/capacity.js';

const FIELDS = ['forced_output', 'name', 'type', 'host', 'http_port', 'https_port', 'ssh_host', 'ssh_port', 'ssh_user', 'ssh_password', 'ssh_private_key', 'ssh_key', 'ssh_key_passphrase', 'max_clients', 'max_bandwidth_mbps', 'weight', 'enabled', 'domains', 'private_ip', 'timeshift_only', 'proxied', 'geoip_countries', 'geoip_priority', 'geo_lb', 'network_speed_mbps', 'https_enabled', 'rtmp_port', 'http_ports', 'https_ports', 'network_interface', 'hls_tmpfs_mb', 'on_demand'];
const SECRETS = ['ssh_password', 'ssh_private_key', 'ssh_key', 'ssh_key_passphrase'];
/** Secrets : chiffrés en base ; '' = effacer ; absent = inchangé. Une passphrase seule n'a pas de sens sans clé. */
const encSecrets = (b) => { const o = { ...b }; for (const k of SECRETS) o[k] = b[k] ? encrypt(String(b[k])) : b[k] === '' ? null : undefined; if (b.ssh_key === '') o.ssh_key_passphrase = null; return o; };
/** Jamais de secret vers le client : mot de passe masqué, clés remplacées par un booléen has_ssh_key. */
const strip = (s) => { const o = { ...s, ssh_password: s.ssh_password ? '••••••' : null, has_ssh_key: s.has_ssh_key ?? !!(s.ssh_key || s.ssh_private_key) }; delete o.ssh_private_key; delete o.ssh_key; delete o.ssh_key_passphrase; delete o.agent_token; return o; };
const isServerRow = (x) => x && typeof x === 'object' && !Array.isArray(x) && ('ssh_password' in x || 'ssh_key' in x || 'agent_token' in x);
const toInt0 = (v) => Math.max(0, Math.round(Number(v)) || 0);
const normLimits = (b) => { const o = { ...b }; if ('max_clients' in o) o.max_clients = toInt0(o.max_clients); if ('max_bandwidth_mbps' in o) o.max_bandwidth_mbps = toInt0(o.max_bandwidth_mbps); if ('forced_output' in o) o.forced_output = ['ts', 'm3u8'].includes(o.forced_output) ? o.forced_output : ''; return o; };

export default async function serverRoutes(app) {
  // Filet de sécurité : toute réponse de ce plugin (CRUD générique compris) est débarrassée des secrets SSH et du token d'agent
  app.addHook('preSerialization', async (req, reply, payload) => {
    const fix = (x) => (isServerRow(x) ? strip(x) : x);
    if (Array.isArray(payload)) return payload.map(fix);
    if (payload && typeof payload === 'object' && Array.isArray(payload.rows)) return { ...payload, rows: payload.rows.map(fix) };
    return fix(payload);
  });
  registerCrud(app, {
    // lecture ouverte aux porteurs de streams_view / vod_view (sélecteur de serveurs des pages Streams / VOD) ; écriture = servers_manage (superadmin par défaut, délégable)
    guards: { read: app.requirePermission('servers_manage', 'streams_view', 'vod_view'), create: app.requirePermission('servers_manage'), update: app.requirePermission('servers_manage'), delete: app.requirePermission('servers_manage'), bulk: app.requirePermission('servers_manage') },
    table: 'servers', fields: FIELDS, orderBy: 'id', role: 'superadmin', hidden: (req) => serverColTest(req.user),
    beforeCreate: async (b) => {
      const o = { type: 'edge', ssh_user: 'root', ssh_port: 22, http_port: 80, ...normLimits(encSecrets(b)), agent_token: randomToken() };
      if (!String(o.name || '').trim()) { const n = await one(`SELECT count(*)::int AS n FROM servers WHERE type='edge'`); o.name = `edge-${(n?.n || 0) + 1}`; }
      if (!String(o.host || '').trim()) throw Object.assign(new Error('Adresse IP / hôte requis'), { statusCode: 400 });
      return o;
    },
    beforeUpdate: (b) => normLimits(encSecrets(b)),
    remove: removeServers,
  });
  const admin = app.requirePermission('servers_manage');
  const superadmin = app.requireRole('superadmin');

  /** Test SSH AVANT création (assistant d'ajout) : { host, ssh_host?, ssh_port?, ssh_user?, ssh_password?, ssh_key?, ssh_key_passphrase? }.
   *  Répond toujours 200 : { ok:false, error } si la connexion échoue (l'erreur ssh est l'information utile, pas une 500). */
  app.post('/ssh-test', { preHandler: superadmin }, async (req, reply) => {
    const b = req.body || {};
    if (!String(b.host || b.ssh_host || '').trim()) return reply.code(400).send({ ok: false, error: 'Adresse IP / hôte requis' });
    const s = { host: String(b.host || b.ssh_host).trim(), ssh_host: String(b.ssh_host || '').trim() || null, ssh_port: Number(b.ssh_port) || 22, ssh_user: String(b.ssh_user || 'root').trim() || 'root', ...encSecrets({ ssh_password: b.ssh_password, ssh_key: b.ssh_key, ssh_key_passphrase: b.ssh_key_passphrase }) };
    try { return { ok: true, ...(await sshTest(s)) }; } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- Replay (Paramètres → Replay, v1.1.4) : stockage par serveur, chaînes archivées, occupation disque ----
  app.get('/replay', { preHandler: admin }, async () => {
    const { replayOverview } = await import('../services/archiveStorage.js');
    const servers = await replayOverview(await many(`SELECT id, name, type FROM servers WHERE enabled = true ORDER BY (type='main') DESC, id`));
    const rows = await many(`SELECT id, name, tv_archive_hours, tv_archive_duration, tv_archive_quality, tv_archive_server_id FROM streams WHERE tv_archive_hours > 0 OR tv_archive_duration > 0 ORDER BY name`);
    const defQ = getSetting('archive_quality', 'off') || 'off';
    const streams = rows.map((r) => {
      const on = servers.filter((s) => s.usage?.streams?.[String(r.id)]).map((s) => ({ server_id: s.id, name: s.name, mode: s.config.mode, ...s.usage.streams[String(r.id)] }));
      return { id: r.id, name: r.name, hours: Number(r.tv_archive_hours) || Number(r.tv_archive_duration) * 24 || 0, quality: r.tv_archive_quality || defQ, quality_default: !r.tv_archive_quality,
        bytes: on.reduce((a, b) => a + b.bytes, 0), files: on.reduce((a, b) => a + b.files, 0), first: on.length ? Math.min(...on.map((x) => x.first)) : null, last: on.length ? Math.max(...on.map((x) => x.last)) : null, on };
    });
    // archives restantes de chaînes dont le replay a été désactivé (purgées au prochain passage)
    const known = new Set(rows.map((r) => String(r.id))); let orphan = 0;
    for (const s of servers) for (const [sid, u] of Object.entries(s.usage?.streams || {})) if (!known.has(sid)) orphan += u.bytes;
    const total = servers.reduce((a, s) => a + (s.usage?.total || 0), 0);
    return { servers: servers.map((s) => ({ ...s, usage: s.usage ? { at: s.usage.at, total: s.usage.total } : null })), streams, total, orphan };
  });
  app.put('/:id/replay', { preHandler: superadmin }, async (req, reply) => {
    const id = Number(req.params.id); const b = req.body || {};
    const srv = await one('SELECT id, name FROM servers WHERE id=$1', [id]); if (!srv) return reply.code(404).send({ error: 'Serveur introuvable' });
    const { validDir } = await import('../lib/archiveRoot.js'); const { validSftp } = await import('../services/archiveStorage.js');
    const mode = b.mode === 'sftp' ? 'sftp' : 'local';
    const dir = String(b.dir || '').trim().replace(/\/+$/, '');
    if (dir && !validDir(dir)) return reply.code(400).send({ error: 'Dossier local invalide : chemin absolu (lettres, chiffres, . _ -), hors dossiers système' });
    const sftp = { host: String(b.sftp?.host || '').trim(), port: Number(b.sftp?.port) || 22, user: String(b.sftp?.user || '').trim(), path: String(b.sftp?.path || '').trim().replace(/(.)\/+$/, '$1') || '/' };
    if (mode === 'sftp') { const bad = validSftp(sftp); if (bad) return reply.code(400).send({ error: bad }); }
    const all = { ...(getSetting('replay_storage', null) || {}) }; all[String(id)] = { mode, dir, sftp };
    await setSetting('replay_storage', all);
    const pw = typeof b.password === 'string' ? b.password : '';
    if (mode === 'sftp' && pw) await redis.set(`server:${id}:replay_sftp_pw`, pw, 'EX', 300); // usage unique : dépôt de la clé publique, jamais enregistré
    await redis.set(`server:${id}:replay_apply`, String(Date.now()));
    await audit(req, 'replay.storage', 'servers', id, { server: srv.name, mode, target: mode === 'sftp' ? `${sftp.user}@${sftp.host}:${sftp.path}` : dir || '(défaut)' }).catch(() => {});
    return { ok: true };
  });
  app.post('/:id/replay/reconnect', { preHandler: superadmin }, async (req) => {
    const id = Number(req.params.id); const pw = typeof req.body?.password === 'string' ? req.body.password : '';
    if (pw) await redis.set(`server:${id}:replay_sftp_pw`, pw, 'EX', 300);
    await redis.set(`server:${id}:replay_apply`, String(Date.now()));
    return { ok: true };
  });
  // ---- Load Balancing (3.5) : mode + poids et limites de tous les serveurs, enregistrés en une fois ----
  app.get('/lb', { preHandler: admin }, async () => {
    const { onlineServers } = await import('../services/loadBalancer.js');
    return { mode: getSetting('lb_mode', 'clients'), servers: (await onlineServers()).map((s) => ({ id: s.id, name: s.name, type: s.type, host: s.host, online: !!s.online, unreachable: !!(s.reach && !s.reach.ok), clients: s.clients, net_out: s.net_out, weight: s.weight ?? 1, max_clients: s.max_clients || 0, max_bandwidth_mbps: s.max_bandwidth_mbps || 0 })) };
  });
  app.put('/lb', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {}; const int = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
    if (b.mode !== undefined) { if (!['clients', 'bandwidth', 'order', 'round_robin', 'capacity'].includes(b.mode)) return reply.code(400).send({ error: 'Mode inconnu' }); if (b.mode !== getSetting('lb_mode', 'clients')) { await setSetting('lb_mode', b.mode); await (await import('../lib/settings.js')).loadSettings(true); } }
    let n = 0;
    for (const s of Array.isArray(b.servers) ? b.servers.slice(0, 5000) : []) {
      const id = Number(s?.id); if (!Number.isInteger(id) || id <= 0) continue;
      const sets = []; const params = [id];
      if (s.weight !== undefined) { params.push(Math.max(1, int(s.weight, 10000))); sets.push(`weight=$${params.length}`); }
      if (s.max_clients !== undefined) { params.push(int(s.max_clients, 10000000)); sets.push(`max_clients=$${params.length}`); }
      if (s.max_bandwidth_mbps !== undefined) { params.push(int(s.max_bandwidth_mbps, 1000000)); sets.push(`max_bandwidth_mbps=$${params.length}`); }
      if (sets.length) n += (await query(`UPDATE servers SET ${sets.join(', ')} WHERE id=$1`, params)).rowCount;
    }
    (await import('../services/loadBalancer.js')).invalidateServers();
    await audit(req, 'server.lb', 'servers', null, { mode: b.mode, servers: n });
    return { ok: true, updated: n };
  });
  /** Tableau de capacité (3.19.0) : charge, limites, marges et pics de chaque serveur */
  app.get('/capacity', { preHandler: admin }, async () => capacityReport());

  app.get('/live/status', { preHandler: admin }, async () => {
    const servers = await many('SELECT * FROM servers ORDER BY id');
    const out = [];
    for (const s of servers) {
      const st = await redis.hgetall(`server:${s.id}:stats`);
      const online = s.id === config.serverId || !!(st && st.ts && Date.now() - Number(st.ts) < 90000);
      const rh = s.id === config.serverId ? null : await redis.hgetall(`server:${s.id}:reach`);
      const reach = rh && rh.checked ? { ok: rh.ok === '1', base: rh.base || null, checked: Number(rh.checked), tried: rh.tried || '' } : null;
      out.push({ ...strip(s), online, reach, live: online && st && st.ts ? { ...Object.fromEntries(Object.entries(st).map(([k, v]) => [k, isNaN(v) || v === '' ? v : Number(v)])), disk: safeJson(st.disk) } : null });
    }
    return out;
  });

  app.get('/:id/history', { preHandler: admin }, async (req) => {
    // ?hours=1..720 (ou from/to ISO). Au-delà de ~600 points, les mesures (1/min) sont agrégées par tranches pour rester fluides à l'affichage.
    const hours = Math.min(Number(req.query.hours) || 24, 720);
    const from = req.query.from ? new Date(req.query.from) : new Date(Date.now() - hours * 3600e3);
    const to = req.query.to ? new Date(req.query.to) : new Date();
    const spanMin = Math.max(1, (to - from) / 60000);
    const bucket = Math.max(1, Math.ceil(spanMin / 600)); // minutes par point
    if (bucket === 1) return many(`SELECT cpu, ram_used, ram_total, net_in_bps, net_out_bps, clients, streams_running, created_at FROM server_stats WHERE server_id=$1 AND created_at BETWEEN $2 AND $3 ORDER BY created_at`, [req.params.id, from, to]);
    return many(`SELECT avg(cpu)::real AS cpu, avg(ram_used)::bigint AS ram_used, max(ram_total)::bigint AS ram_total, avg(net_in_bps)::bigint AS net_in_bps, avg(net_out_bps)::bigint AS net_out_bps, max(net_in_bps)::bigint AS net_in_max, max(net_out_bps)::bigint AS net_out_max, max(cpu)::real AS cpu_max, round(avg(clients))::int AS clients, max(clients)::int AS clients_max, round(avg(streams_running))::int AS streams_running,
        to_timestamp(floor(extract(epoch FROM created_at) / ($4 * 60)) * ($4 * 60)) AS created_at
      FROM server_stats WHERE server_id=$1 AND created_at BETWEEN $2 AND $3 GROUP BY 12 ORDER BY 12`, [req.params.id, from, to, bucket]);
  });

  app.post('/:id/ssh-test', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    try { return { ok: true, ...(await sshTest(s)) }; } catch (e) { return { ok: false, error: e.message }; }
  });

  app.post('/:id/ssh-exec', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const cmd = String(req.body?.command || '').slice(0, 2000);
    if (!cmd) return reply.code(400).send({ error: 'command requis' });
    await audit(req, 'server.ssh_exec', 'servers', s.id, { cmd });
    try { return await sshExec(s, cmd, { timeoutMs: 120000 }); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  /** Installation de l'agent edge via SSH (arrière-plan) */
  app.post('/:id/install', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    if (s.type !== 'edge') return reply.code(400).send({ error: 'Seuls les serveurs edge peuvent être installés à distance' });
    if (!s.agent_token) { const tok = randomToken(); await query('UPDATE servers SET agent_token=$2 WHERE id=$1', [s.id, tok]); s.agent_token = tok; }
    await audit(req, 'server.install', 'servers', s.id);
    // l'edge joint PostgreSQL / Redis via l'IP publique du serveur main (table servers), pas via PUBLIC_URL (qui peut être derrière Cloudflare)
    const { mainDirectHost } = await import('../services/serverService.js');
    const mh = await mainDirectHost(); // IP directe du main (jamais un domaine Cloudflare : PostgreSQL / Redis n'y passent pas)
    const dbUrl = req.body?.database_url || config.db.connectionString.replace('127.0.0.1', mh).replace('localhost', mh);
    const redisUrl = req.body?.redis_url || config.redis.url.replace('127.0.0.1', mh).replace('localhost', mh);
    installEdge(s, { mainPublicUrl: config.publicUrl, dbUrl, redisUrl, jwtSecret: config.jwt.secret, encKey: config.encryptionKey });
    return { ok: true, message: 'Installation lancée en arrière-plan (voir les logs)' };
  });

  /** Promotion d'un edge en main (SSH) : voir serverService.promoteEdge / install.sh --migrate-main */
  app.post('/:id/promote-main', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    if (s.type !== 'edge' || s.id === config.serverId) return reply.code(400).send({ error: 'Seul un edge peut être promu main' });
    if (!s.ssh_host && !s.host) return reply.code(400).send({ error: 'Accès SSH de cet edge non renseigné' });
    await audit(req, 'server.promote_main', 'servers', s.id);
    const { promoteEdge } = await import('../services/serverService.js');
    promoteEdge(s);
    return { ok: true, message: 'Promotion lancée en arrière-plan (voir le journal)' };
  });
  /** Ancien main remplacé : arrêt + désactivation de ce panel (après une promotion réussie) */
  app.post('/retire-main', { preHandler: superadmin }, async (req) => {
    await audit(req, 'server.retire_main', 'servers', config.serverId);
    const r = await runHelper(null, ['retire-main'], { timeoutMs: 20000 });
    return { ok: r.code === 0, output: (r.stdout || r.stderr || '').trim() };
  });

  /** Journal d'installation en direct (Redis) */
  //  done : 'ok' | 'error' | null — l'installation est finie quand le statut n'est plus 'installing' et que la dernière ligne du journal est ✔ ou ✖ (installEdge)
  app.get('/:id/install-log', { preHandler: superadmin }, async (req) => {
    const lines = await redis.lrange(`install:log:${req.params.id}`, 0, -1);
    const status = (await one('SELECT status FROM servers WHERE id=$1', [req.params.id]))?.status;
    const last = lines[lines.length - 1] || '';
    const done = status === 'installing' || !lines.length ? null : /\] ✔/.test(last) ? 'ok' : /\] ✖/.test(last) || status === 'error' ? 'error' : null;
    return { lines, status, done };
  });
  app.post('/:id/repair-edge', { preHandler: superadmin }, async (req, reply) => { const s = await getServer(req.params.id); if (!s) return reply.code(404).send({ error: 'Introuvable' }); try { const { repairEdgeAccess } = await import('../services/serverService.js'); return await repairEdgeAccess(s); } catch (e) { return reply.code(500).send({ error: e.message }); } });
  app.post('/:id/revoke-edge', { preHandler: superadmin }, async (req, reply) => { const s = await getServer(req.params.id); if (!s) return reply.code(404).send({ error: 'Introuvable' }); try { return await runHelper(null, ['revoke-edge', s.ssh_host || s.host]); } catch (e) { return reply.code(500).send({ error: e.message }); } });

  app.post('/:id/restart-service', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    if (s.id === config.serverId) { setTimeout(() => process.exit(0), 500); return { ok: true, message: 'Redémarrage du service local' }; }
    try { return await sshExec(s, 'systemctl restart iptv-panel', { timeoutMs: 30000 }); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  /** Applique les domaines (server_name Nginx) sur le serveur */
  /** Ports HTTP/HTTPS additionnels (Nginx + ufw) */
  app.post('/:id/ports', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const clean = (v) => String(v ?? '').split(/[\s,;]+/).map((x) => x.trim()).filter((x) => /^\d{1,5}$/.test(x)).join(',');
    const http = clean(req.body?.http_ports ?? s.http_ports), https = clean(req.body?.https_ports ?? s.https_ports);
    await query('UPDATE servers SET http_ports=$2, https_ports=$3 WHERE id=$1', [s.id, http, https]);
    try { const r = await runHelper(s, ['ports', http || '-', https || '-']); await audit(req, 'server.ports', 'servers', s.id, { http, https }); return { ok: r.code === 0, ...r }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  app.post('/:id/domains', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const domains = (req.body?.domains || s.domains || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean);
    if (!domains.length) return reply.code(400).send({ error: 'Au moins un domaine' });
    await query('UPDATE servers SET domains=$2 WHERE id=$1', [s.id, domains]);
    try { const r = await runHelper(s, ['domains', ...domains]); await audit(req, 'server.domains', 'servers', s.id, { domains }); return { ok: r.code === 0, ...r }; }
    catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** Génère / renouvelle le certificat Let's Encrypt pour les domaines du serveur */
  app.post('/:id/ssl', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const email = String(req.body?.email || getSetting('ssl_email', '') || '').trim();
    const domains = (req.body?.domains || s.domains || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean);
    if (!email) return reply.code(400).send({ error: 'Email requis (Let\'s Encrypt)' });
    if (!domains.length) return reply.code(400).send({ error: 'Au moins un domaine (DNS pointant vers ce serveur, port 80 ouvert)' });
    await query('UPDATE servers SET domains=$2, ssl_status=$3 WHERE id=$1', [s.id, domains, 'en cours…']);
    await audit(req, 'server.ssl', 'servers', s.id, { domains });
    try {
      const { syncCloudflareToken } = await import('../services/serverService.js'); await syncCloudflareToken(s);
      const r = await runHelper(s, ['ssl', email, ...domains], { timeoutMs: 300000 });
      const ok = r.code === 0 && /SSL OK/.test(r.stdout);
      await query('UPDATE servers SET ssl_status=$2, ssl_updated_at=now(), https_port=443, host=$3 WHERE id=$1', [s.id, ok ? `OK (${domains.join(', ')})` : 'échec : ' + (r.stderr || r.stdout).slice(-300), ok ? domains[0] : s.host]);
      return { ok, output: (r.stdout + '\n' + r.stderr).trim() };
    } catch (e) { await query('UPDATE servers SET ssl_status=$2 WHERE id=$1', [s.id, 'échec : ' + e.message]); return reply.code(500).send({ error: e.message }); }
  });
  /** Infos du certificat SSL (expiration, série, sujet) via le helper */
  /** Diagnostic de performance du serveur (local, ou d'un edge via Redis : cmd 'perf') */
  app.get('/perf', { preHandler: admin }, async (req) => {
    const { perfSnapshot } = await import('../lib/perf.js');
    const sid = Number(req.query.server_id || config.serverId);
    if (sid === config.serverId) return perfSnapshot();
    const nonce = Math.random().toString(36).slice(2, 10);
    await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'perf', nonce }));
    for (let i = 0; i < 25; i++) { const raw = await redis.get(`server:${sid}:perf:${nonce}`); if (raw) { await redis.del(`server:${sid}:perf:${nonce}`); return JSON.parse(raw); } await new Promise((r) => setTimeout(r, 200)); }
    return { error: `Le serveur ${sid} n'a pas répondu (hors ligne ou version < 1.9.18)` };
  });
  // ---- Process Monitor : processus d'un serveur (local : lecture directe ; edge : commande Redis, comme /perf) ----
  const askServer = async (sid, cmd, extra, key, tries = 30) => {
    const nonce = Math.random().toString(36).slice(2, 10);
    await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd, nonce, ...extra }));
    for (let i = 0; i < tries; i++) { const raw = await redis.get(`server:${sid}:${key}:${nonce}`); if (raw) { await redis.del(`server:${sid}:${key}:${nonce}`); return JSON.parse(raw); } await new Promise((r) => setTimeout(r, 200)); }
    return { error: `Le serveur ${sid} n'a pas répondu (hors ligne ou version < 3.1)` };
  };
  app.get('/procs', { preHandler: admin }, async (req) => {
    const sid = Number(req.query.server_id || config.serverId);
    const snap = sid === config.serverId ? await (await import('../lib/procList.js')).procSnapshot() : await askServer(sid, 'procs', {}, 'procs');
    if (snap.error) return snap;
    const ids = [...new Set(snap.procs.map((p) => p.stream_id).filter(Boolean))];
    const names = new Map((ids.length ? await many('SELECT id, name FROM streams WHERE id = ANY($1)', [ids]) : []).map((r) => [r.id, r.name]));
    for (const p of snap.procs) if (p.stream_id) p.stream_name = names.get(p.stream_id) || null;
    return snap;
  });
  app.post('/procs/kill', { preHandler: app.requireRole('superadmin') }, async (req, reply) => {
    const sid = Number(req.body?.server_id || config.serverId); const pid = Number(req.body?.pid);
    if (!Number.isInteger(pid) || pid <= 1) return reply.code(400).send({ error: 'pid invalide' });
    let r; try { r = sid === config.serverId ? (await import('../lib/procList.js')).killProc(pid) : await askServer(sid, 'kill-proc', { pid }, 'kill'); } catch (e) { return reply.code(400).send({ error: e.message }); }
    if (r.error) return reply.code(400).send(r);
    await audit(req, 'server.kill_proc', 'servers', sid, { pid, name: r.name }).catch(() => {});
    return r;
  });
  /** Profil CPU (V8 sampling profiler) d'un processus : { server_id, target: worker|primary, seconds } → top fonctions / fichiers */
  app.post('/profile', { preHandler: admin }, async (req) => {
    const sid = Number(req.body?.server_id || config.serverId); const target = req.body?.target === 'primary' ? 'primary' : 'worker'; const seconds = Math.max(3, Math.min(60, Number(req.body?.seconds) || 15));
    if (sid === config.serverId) {
      if (target === 'worker') { const { cpuProfile } = await import('../lib/profile.js'); return cpuProfile(seconds); } // ce worker (ou processus unique)
      const { rpc } = await import('../lib/rpc.js'); return rpc('sys.profile', [seconds], seconds * 1000 + 15000);
    }
    const nonce = Math.random().toString(36).slice(2, 10);
    await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'profile', nonce, target, seconds }));
    for (let i = 0; i < (seconds + 20) * 5; i++) { const raw = await redis.get(`server:${sid}:profile:${nonce}`); if (raw) { await redis.del(`server:${sid}:profile:${nonce}`); return JSON.parse(raw); } await new Promise((r) => setTimeout(r, 200)); }
    return { error: `Le serveur ${sid} n'a pas répondu (hors ligne ou version < 2.8.9)` };
  });
  /** Taille du tmpfs HLS d'un serveur (Mo) : remonté à chaud, fstab mis à jour. { mb } */
  app.post('/:id/hls-tmpfs', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const mb = Math.round(Number(req.body?.mb));
    if (!(mb >= 256 && mb <= 65536)) return reply.code(400).send({ error: 'Taille entre 256 et 65536 Mo' });
    try {
      const r = await runHelper(s, ['hls-tmpfs', String(mb)], { timeoutMs: 60000 });
      if (r.code === 0) await query('UPDATE servers SET hls_tmpfs_mb=$2 WHERE id=$1', [s.id, mb]);
      await audit(req, 'server.hls_tmpfs', 'servers', s.id, { mb, ok: r.code === 0 });
      return { ok: r.code === 0, output: (r.stdout + '\n' + r.stderr).trim() };
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** Nettoyage disque d'un serveur (fichiers HLS cachés sous le tmpfs, caches npm/apt, journaux) via le helper */
  app.post('/:id/disk-clean', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    try { const r = await runHelper(s, ['disk-clean'], { timeoutMs: 120000 }); await audit(req, 'server.disk_clean', 'servers', s.id); return { ok: r.code === 0, output: (r.stdout + '\n' + r.stderr).trim() }; }
    catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** Vérifie maintenant la joignabilité publique (URL de redirection des lecteurs) d'un serveur distant */
  app.post('/:id/reach', { preHandler: admin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    if (s.id === config.serverId) return { ok: true, base: null, tried: [], self: true };
    const { checkReachability, reachCandidates } = await import('../services/loadBalancer.js');
    const r = await checkReachability(s);
    return { ...r, candidates: reachCandidates(s) };
  });
  /** Test de liaison main -> serveur : ping via Redis pub/sub, réponse attendue sous 4 s (version, streams en cours) */
  app.post('/:id/ping', { preHandler: admin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const nonce = Math.random().toString(36).slice(2, 10);
    await redis.publish(`server:${s.id}:cmd`, JSON.stringify({ cmd: 'ping', nonce }));
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) { const raw = await redis.get(`server:${s.id}:pong:${nonce}`); if (raw) { await redis.del(`server:${s.id}:pong:${nonce}`); return { ok: true, ms: Date.now() - t0, ...JSON.parse(raw), main_version: config.version }; } await new Promise((r) => setTimeout(r, 200)); }
    const stats = await redis.hgetall(`server:${s.id}:stats`).catch(() => null);
    return { ok: false, main_version: config.version, stats_seen: !!stats?.ts, stats_age_s: stats?.ts ? Math.round((Date.now() - Number(stats.ts)) / 1000) : null, stats_server_id: stats?.server_id ?? null,
      hint: stats?.ts ? 'Le serveur envoie ses statistiques mais ne répond pas aux commandes : version trop ancienne (mettez-le à jour depuis ce panel) ou SERVER_ID différent de ' + s.id + ' dans son .env' : 'Aucune statistique reçue : le serveur ne joint pas Redis du main (mot de passe, port 6379, pare-feu) ou son service est arrêté' };
  });
  app.get('/:id/ssl-info', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const domain = (s.domains || [])[0];
    if (!domain) return { ok: false, error: 'Aucun domaine' };
    try {
      const r = await runHelper(s, ['ssl-info', domain], { timeoutMs: 30000 });
      const info = {}; for (const l of (r.stdout || '').split('\n')) { const m = /^(\w+)=(.*)$/.exec(l.trim()); if (m) info[m[1]] = m[2]; }
      if (info.expires) await query('UPDATE servers SET ssl_info=$2 WHERE id=$1', [s.id, JSON.stringify(info)]);
      return { ok: !!info.expires, ...info, raw: r.stderr };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  app.get('/:id/system-status', { preHandler: superadmin }, async (req, reply) => {
    const s = await getServer(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    try { return await runHelper(s, ['status'], { timeoutMs: 30000 }); } catch (e) { return { code: 1, stdout: '', stderr: e.message }; }
  });

  /** Version de FFmpeg installée sur ce serveur */
  app.get('/local/ffmpeg', { preHandler: admin }, async () => new Promise((r) => execFile(config.ffmpeg, ['-version'], (e, out) => r({ ok: !e, version: e ? null : out.split('\n')[0], path: config.ffmpeg }))));
}

function mainHost() { try { return new URL(config.publicUrl).hostname; } catch { return '127.0.0.1'; } }
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

// ---- /api/agent : endpoints utilisés par les edges (token) ----
export async function agentRoutes(app) {
  const check = async (req, reply) => {
    const tok = (req.headers.authorization || '').replace('Bearer ', '');
    if (!tok) return reply.code(401).send({ error: 'token' });
    const s = await one('SELECT id FROM servers WHERE agent_token=$1', [tok]);
    if (!s) return reply.code(403).send({ error: 'token invalide' });
    req.serverId = s.id;
  };
  /** Archive du projet (backend + frontend build + install.sh) pour installer un edge */
  app.get('/package.tgz', { preHandler: check }, async (req, reply) => {
    const root = path.resolve(config.rootDir, '..');
    const tgz = path.join(config.dataDir, 'package.tgz');
    // 3.12.4 — le paquet était recompressé à chaque demande d'edge (6 s d'un cœur) : gardé tant que la version installée ne change pas, et construit en priorité basse.
    // shortcut: une modification à la main sans changement de backend/package.json n'est pas reprise ; supprimer DATA_DIR/package.tgz pour forcer.
    const pj = path.join(root, 'backend/package.json'); const mark = `${tgz}.version`;
    const sig = `${JSON.parse(await fs.promises.readFile(pj, 'utf8')).version}:${(await fs.promises.stat(pj)).mtimeMs}`;
    if (!fs.existsSync(tgz) || (await fs.promises.readFile(mark, 'utf8').catch(() => '')) !== sig) {
      const tmp = `${tgz}.${process.pid}.tmp`;
      await new Promise((res, rej) => execFile('nice', ['-n', '19', 'tar', 'czf', tmp, '-C', root, '--exclude=node_modules', '--exclude=.env', '--exclude=frontend/node_modules', 'backend', 'install.sh', 'deploy', 'frontend/dist', 'frontend/dist-client'], (e) => (e ? rej(e) : res())));
      await fs.promises.rename(tmp, tgz); await fs.promises.writeFile(mark, sig);
    }
    return reply.type('application/gzip').send(fs.createReadStream(tgz));
  });
  app.get('/ping', { preHandler: check }, async (req) => ({ ok: true, server_id: req.serverId }));
  /** Paquet d'une pub (ad.ts + segments) pour les edges */
  app.get('/ads/:id.tgz', { preHandler: check }, async (req, reply) => {
    const id = Number(req.params.id); const dir = path.join(config.dataDir, 'ads', String(id));
    if (!id || !fs.existsSync(path.join(dir, 'index.m3u8'))) return reply.code(404).send({ error: 'pub introuvable' });
    const tgz = path.join(config.dataDir, 'ads', `${id}.pkg.tgz`);
    await new Promise((res, rej) => execFile('tar', ['czf', tgz, '-C', path.join(config.dataDir, 'ads'), String(id)], (e) => (e ? rej(e) : res())));
    return reply.type('application/gzip').send(fs.createReadStream(tgz));
  });
}
