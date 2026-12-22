// Authentification des lines (abonnés) + contrôle des connexions simultanées,
import { creditConnectionEnd, countLaunch } from './watchStats.js';
// blocage ISP/VPN/pays, anti-restream, journal d'activité.
import { one, query, many } from '../db/pool.js';
import { redis, CONN_TTL } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { lookupIp } from '../lib/geoip.js';
import { sha256 } from '../lib/crypto.js';
import { registerFailure, securityLists, ipInCidr } from '../plugins/security.js';
import { sysLog } from '../lib/logger.js';

/**
 * Retourne la line si username/password valides (cache Redis 20s), sinon null.
 * Ne vérifie PAS l'expiration/statut (voir checkLineAccess).
 */
// Micro-cache en mémoire (par processus) devant Redis : sur un edge, Redis est celui du main (10–30 ms aller-retour) et chaque
// segment HLS déclenchait 6 à 8 allers-retours séquentiels — à 60 req/s cela saturait la boucle Node. Quelques secondes de cache
// local suffisent (les kicks / modifications passent par line:kick et l'expiration naturelle ; au pire 5 s de latence).
// 3.13.2 — 30 s au lieu de 5 : un segment HLS arrive toutes les 6 s, le cache de 5 s était donc toujours périmé. Une modification de line
// vide ce cache dans tous les processus de tous les serveurs (message Redis lines:changed), elle reste donc immédiate.
const LOCAL_TTL = 30000; const LOCAL_MAX = 20000;
const localLine = new Map(); const localContent = new Map(); const localTouch = new Map();
const lget = (m, k) => { const e = m.get(k); if (!e) return undefined; if (Date.now() > e.exp) { m.delete(k); return undefined; } return e.v; };
const lset = (m, k, v, ttl = LOCAL_TTL) => { if (m.size >= LOCAL_MAX) { const first = m.keys().next().value; m.delete(first); } m.set(k, { v, exp: Date.now() + ttl }); };
export function clearLocalAuthCache() { localLine.clear(); localContent.clear(); localTouch.clear(); }
setInterval(() => { const now = Date.now(); for (const m of [localLine, localContent, localTouch]) for (const [k, e] of m) if (now > e.exp) m.delete(k); }, 30000).unref();

export async function findLine(username, password) {
  if (!username || !password) return null;
  const key = `line:auth:${sha256(username + ':' + password)}`;
  const loc = lget(localLine, key); if (loc !== undefined) return loc;
  const cached = await redis.get(key);
  if (cached) { const v = cached === 'null' ? null : JSON.parse(cached); lset(localLine, key, v); return v; }
  const line = await one('SELECT * FROM lines WHERE username=$1 AND password=$2', [username, password]);
  // cache long (invalidé explicitement par les routes admin via line:* ; les échecs ne sont gardés que 10 s contre le brute-force)
  await redis.set(key, line ? JSON.stringify(line) : 'null', 'EX', line ? Number(getSetting('line_auth_cache_seconds', 120)) || 120 : 10);
  if (line) lset(localLine, key, line);
  return line;
}
/**
 * Invalide le cache d'une line (auth + contenu) sans parcourir tout Redis : on passe la/les lines (avant/après modification).
 * Sans argument : invalidation globale (bouquets modifiés, import…).
 */
export async function invalidateLine(...lines) {
  const { cacheDelPattern } = await import('../lib/redis.js');
  const keys = [];
  for (const l of lines.flat().filter(Boolean)) {
    keys.push(`line:auth:${sha256(l.username + ':' + l.password)}`);
    if (l.mac_address) keys.push(`line:auth:mac:${String(l.mac_address).toUpperCase()}`);
  }
  if (keys.length) await redis.del(...keys);
  clearLocalAuthCache();
  redis.publish('lines:changed', '1').catch(() => {});
  // 3.14.2 — plus de parcours de Redis par line : le contenu d'une line est rangé sous la liste de ses bouquets (une line qui change de bouquets
  // change donc de clé) et expire en 60 s. Avant, chaque modification de line vidait aussi les listes de TOUTES les applications (papi:*).
  if (!lines.length) { await cacheDelPattern('line:auth:*'); await cacheDelPattern('line:content:*'); }
}

export async function findLineByMac(mac) {
  if (!mac) return null;
  const key = `line:auth:mac:${mac.toUpperCase()}`;
  const cached = await redis.get(key);
  if (cached) return cached === 'null' ? null : JSON.parse(cached);
  const line = await one('SELECT * FROM lines WHERE mac_address=$1', [mac.toUpperCase()]);
  await redis.set(key, line ? JSON.stringify(line) : 'null', 'EX', line ? Number(getSetting('line_auth_cache_seconds', 120)) || 120 : 10);
  if (line) lset(localLine, key, line);
  return line;
}

export function lineStatus(line) {
  if (!line.enabled || !line.admin_enabled) return 'Disabled';
  if (line.exp_date && new Date(line.exp_date) < new Date()) return 'Expired';
  return 'Active';
}

/**
 * Vérifie que la line peut lire depuis cette requête (IP, UA, pays, ISP).
 * Retourne { ok, reason, geo }.
 */
export async function checkLineAccess(line, req) {
  const ip = req.ip;
  const ua = req.headers['user-agent'] || '';
  const geo = lookupIp(ip);
  const st = lineStatus(line);
  if (st !== 'Active') return { ok: false, reason: st, geo };
  if (line.allowed_ips?.length && !line.allowed_ips.some((c) => ipInCidr(ip, c))) return { ok: false, reason: 'IP not allowed', geo };
  if (!line.bypass_ua) { const uas = securityLists().uas; const l = ua.toLowerCase(); if (ua && uas.length && uas.some((p) => l.includes(p))) return { ok: false, reason: 'User-Agent blocked', geo }; }
  if (line.allowed_user_agents?.length && !line.allowed_user_agents.some((p) => ua.toLowerCase().includes(p.toLowerCase()))) return { ok: false, reason: 'User-Agent not allowed', geo };
  if (line.forced_country && geo.country && geo.country !== line.forced_country) return { ok: false, reason: 'Country not allowed', geo };
  if (line.is_isplock && geo.asn) {
    const asn = `AS${geo.asn}`;
    if (!line.isp_lock_asn) { line.isp_lock_asn = asn; query('UPDATE lines SET isp_lock_asn=$2 WHERE id=$1 AND isp_lock_asn IS NULL', [line.id, asn]).catch(() => {}); }
    else if (line.isp_lock_asn !== asn) return { ok: false, reason: 'ISP lock', geo };
  }
  const allowed = (() => { const L = securityLists(); return (geo.asn && L.allowAsn?.has(Number(geo.asn))) || (L.allowIps || []).some((c) => { try { return ipInCidr(ip, c); } catch { return false; } }); })();
  const ispName = (geo.isp || '').toLowerCase();
  const asnKey = geo.asn ? `as${geo.asn}` : '';
  const ispMatch = (patterns) => patterns.length && (ispName || asnKey) && patterns.some((p) => ispName.includes(p) || asnKey === p);
  // ISP / ASN bloqués « au global » : toutes les lines, restreamers et contournement ISP compris (seule la liste d'autorisation passe)
  if (!allowed && ispMatch(securityLists().ispsAll || [])) return { ok: false, reason: 'ISP blocked', geo };
  if (!line.blocked_isps_bypass && !line.is_restreamer && !allowed) {
    if (ispMatch(securityLists().isps)) return { ok: false, reason: 'ISP blocked', geo };
    // VPN connu et hébergeur sont deux règles distinctes (3.12.0) : réglage global + autorisation par line (« autoriser les datacenters » n'ouvre pas les VPN)
    if (geo.vpn) { if (getSetting('block_vpn_asn', true) !== false && !line.allow_vpn) return { ok: false, reason: 'VPN blocked', geo }; }
    else if (geo.datacenter && getSetting('block_datacenter_asn', true) !== false && !line.allow_datacenter) return { ok: false, reason: 'Datacenter blocked', geo };
  }
  return { ok: true, geo };
}

/**
 * Enregistre/rafraîchit une connexion de lecture et applique max_connections.
 * connId = hash(line, ip, ua, type, id) : un même appareil qui rafraîchit sa playlist ne compte qu'une fois.
 * Retourne { ok, connId, reason }.
 */
// 3.12.3 — line pleine : chaque tentative refusée relisait toutes les connexions de la line dans Redis (500 fiches pour une line à 500)
// et écrivait une ligne de journal en base. Avec des centaines de lecteurs qui réessaient en boucle, le serveur saturait.
// La liste d'une line pleine est gardée 2 s par processus : un nouvel appareil est refusé sans rien relire.
const notFull = new Map(); // lineId → dernier contrôle « pas pleine »
const fullCache = new Map(); // lineId → { at, active } — seulement les lines pleines
/** Format réellement servi (3.13.3) : celui demandé s'il est autorisé sur la line, sinon l'autre format autorisé, sinon null (refus) */
export const resolveOutput = (line, ext) => { const a = line?.allowed_outputs; if (!a?.length || a.includes(ext)) return ext; return ['ts', 'm3u8'].find((f) => a.includes(f)) || null; };
export const lineMax = (line) => (line.is_restreamer ? Math.max(line.max_connections, 999) : line.max_connections);
export const fullVerdict = (active, max, ip, ua) => active.length >= max && !active.some((c) => c.ip === ip && c.ua === ua);
/** Vidéo « limite atteinte » : seulement pour les petites lines (un abonné la regarde) ; au-delà, chaque refus ouvrirait un flux vidéo non compté */
export const showRefusalVideo = (line) => !line.is_restreamer && line.max_connections <= 5;
export async function lineIsFull(line, req) {
  const max = lineMax(line); const ip = req.ip; const ua = (req.headers['user-agent'] || '').slice(0, 250);
  let c = fullCache.get(line.id);
  if (!c || Date.now() - c.at > 2000) {
    // « pas pleine » gardé 2 s aussi (3.13.2) : ce test précède chaque playlist HLS ; la limite reste contrôlée pour de bon à la création de la connexion
    if (Date.now() - (notFull.get(line.id) || 0) < 2000) return false;
    if (await activeCount(line.id) < max) { fullCache.delete(line.id); if (notFull.size > 20000) notFull.clear(); notFull.set(line.id, Date.now()); return false; }
    c = { at: Date.now(), active: await activeConnections(line.id) };
    if (c.active.length >= max) fullCache.set(line.id, c); else { fullCache.delete(line.id); return false; }
  }
  return fullVerdict(c.active, max, ip, ua);
}
const logFull = async (line, max, ip) => { if (await redis.set(`slog:full:${line.id}`, '1', 'EX', 60, 'NX')) sysLog('security', `Line ${line.username} : limite de ${max} connexion(s) atteinte (${ip})`, { level: 'warn', meta: { line_id: line.id, ip } }); };

/**
 * 3.20.0 — format de sortie imposé par le serveur qui va servir le lecteur ('ts' ou 'm3u8' ; vide = automatique).
 * ext = format déjà décidé pour la line (resolveOutput). La restriction de la line passe avant celle du serveur,
 * et un restreamer reste en .ts (restreamerTs).
 */
export const serverOutput = (line, server, ext, restreamerTs = false) => {
  const f = server?.forced_output;
  if (restreamerTs || (f !== 'ts' && f !== 'm3u8') || f === ext) return ext;
  const a = line?.allowed_outputs;
  return !a?.length || a.includes(f) ? f : ext;
};

export async function touchConnection(line, req, { type, id, container }, { force = false, fullChecked = false, replace = true } = {}) {
  const ip = req.ip;
  const ua = (req.headers['user-agent'] || '').slice(0, 250);
  const connId = `${line.id}:${sha256(`${ip}|${ua}|${type}|${id}`).slice(0, 16)}`;
  const key = `conn:${connId}`;
  // connexion rafraîchie il y a moins de 10 s par ce processus (segments HLS toutes les 2–6 s) : rien à refaire dans Redis
  if (!force && lget(localTouch, connId)) return { ok: true, connId };
  // rafraîchissement et test d'existence en un seul aller-retour (EXPIRE renvoie 0 si la fiche n'existe pas)
  // jeton du dernier flux continu ouvert sur cette fiche : seul lui la ferme en partant (voir onEnd du relais TS). Posé dans la même opération
  // que le test d'existence : posé à part, il pouvait recréer une fiche que l'ancien relais venait de supprimer.
  const tok = force ? Math.random().toString(36).slice(2, 10) : '';
  const exists = force ? await redis.eval("if redis.call('expire',KEYS[1],ARGV[1])==1 then redis.call('hset',KEYS[1],'tok',ARGV[2]) return 1 end return 0", 1, key, CONN_TTL, tok) : await redis.expire(key, CONN_TTL);

  if (!exists) {
    // nouvelle connexion : vérifie la limite (connexions actives distinctes)
    if (!fullChecked && await lineIsFull(line, req)) { await logFull(line, lineMax(line), req.ip); return { ok: false, reason: 'Max connections reached', full: true }; }
    let active = await activeConnections(line.id);
    // 3.20.0 — line en fin d'événement : plus de nouvel appareil ; un appareil déjà connecté continue et peut changer de chaîne
    if (!active.some((c) => c.ip === ip) && await redis.exists(`line:drain:${line.id}`)) return { ok: false, reason: 'Line fermée aux nouvelles connexions (fin d\'événement)' };
    if ((type === 'movie' || type === 'series') && !line.is_restreamer) {
      const maxDl = Number(getSetting('sec_max_downloads', 2)) || 0;
      const vod = active.filter((c) => (c.type === 'movie' || c.type === 'series') && !(c.ip === ip && c.ua === ua));
      if (maxDl > 0 && vod.length >= maxDl) return { ok: false, reason: `Max ${maxDl} simultaneous VOD` };
    }
    const max = line.is_restreamer ? Math.max(line.max_connections, 999) : line.max_connections;
    // 3.12.2 — avant, toute nouvelle connexion du même appareil (même IP + même user-agent) EFFAÇAIT les précédentes de la liste sans couper leur flux :
    // un restreamer qui ouvre 50 chaînes depuis un serveur n'en montrait qu'une, et une line à 1 connexion pouvait en lire autant qu'elle voulait.
    // Désormais toutes les connexions comptent ; l'ancienne n'est remplacée (et réellement coupée) que si la limite est atteinte — cas du zapping.
    // Les lectures sans flux continu (HLS, VOD, replay) du même appareil sont remplacées comme avant : rien ne coule derrière, elles se recréent à la requête suivante.
    const relayed = (c) => c.type === 'live' && c.container === 'ts';
    for (const c of active.filter((c) => c.ip === ip && c.ua === ua && !relayed(c))) await endConnection(c.connId, c);
    active = active.filter((c) => !(c.ip === ip && c.ua === ua) || relayed(c));
    const sameDevice = active.filter((c) => c.ip === ip && c.ua === ua);
    // Règles IP (Sécurité) : même sous-réseau = même IP ; interdiction d'une 2e IP pour les petites lines ; toutes les connexions depuis la même IP
    const sameIp = (a, b) => a === b || (getSetting('sec_match_subnet', false) && a.split('.').slice(0, 3).join('.') === b.split('.').slice(0, 3).join('.'));
    const others = active.filter((c) => !sameDevice.includes(c) && !sameIp(c.ip, ip));
    if (others.length && !line.is_restreamer) {
      if (getSetting('sec_restrict_same_ip', false)) { sysLog('security', `Line ${line.username} : connexion refusée depuis ${ip} (déjà active depuis ${others[0].ip}, « même IP » imposée)`, { level: 'warn', meta: { line_id: line.id, ip } }); return { ok: false, reason: 'Another IP is already connected' }; }
      if (getSetting('sec_disallow_2nd_ip', false) && line.max_connections <= Number(getSetting('sec_disallow_if_conns_lte', 1))) { sysLog('security', `Line ${line.username} : 2e IP refusée (${ip}, active : ${others[0].ip})`, { level: 'warn', meta: { line_id: line.id, ip } }); return { ok: false, reason: 'Second IP not allowed' }; }
    }
    if (active.length >= max) {
      // replace = false : un flux déjà ouvert qui retrouve sa place (fiche disparue) ne prend jamais celle d'une autre chaîne
      const old = replace ? sameDevice.sort((a, b) => Number(a.started) - Number(b.started))[0] : null;
      if (!old) {
        await logFull(line, max, ip);
        return { ok: false, reason: 'Max connections reached', full: true };
      }
      await redis.set(`kick:conn:${old.connId}`, '1', 'EX', 60); // le relais TS de l'ancienne chaîne se ferme à son prochain contrôle (≤ 10 s)
      await endConnection(old.connId, old);
    }
    const geo = lookupIp(ip);
    // 3.13.2 — l'historique est écrit sans faire attendre le lecteur (son numéro rejoint la fiche à l'arrivée) et toute la fiche part en un seul
    // aller-retour Redis (avant : 1 requête PostgreSQL + 5 commandes Redis l'une après l'autre avant le premier octet de vidéo)
    query(
      `INSERT INTO line_activity (line_id, stream_type, stream_id, server_id, ip, country, isp, user_agent, container)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [line.id, type, id, Number(process.env.SERVER_ID || 1), ip, geo.country, geo.isp, ua, container],
    ).then(async ({ rows }) => { const aid = rows[0]?.id; if (!aid) return; if (await redis.exists(key)) await redis.pipeline().hset(key, 'activity_id', aid).expire(key, CONN_TTL).exec(); else await query('UPDATE line_activity SET ended_at=now() WHERE id=$1 AND ended_at IS NULL', [aid]); }).catch(() => {});
    // 3.14.2 — ouvertures simultanées : plusieurs demandes passaient le contrôle avant qu'aucune ne soit enregistrée, et toutes étaient acceptées.
    // La place est maintenant prise dans Redis en une seule opération indivisible : compter, puis inscrire seulement s'il reste une place.
    const fields = { line_id: line.id, username: line.username, ip, ua, type, id, container, server_id: process.env.SERVER_ID || 1, started: Date.now(), activity_id: '', tok, country: geo.country ?? '', isp: geo.isp ?? '', datacenter: geo.datacenter ? '1' : '', geo_checked: geo.country ? '1' : '' };
    const took = await redis.eval("if redis.call('scard',KEYS[1]) >= tonumber(ARGV[1]) then return 0 end redis.call('sadd',KEYS[1],ARGV[2]) redis.call('hset',KEYS[2],unpack(ARGV,4)) redis.call('expire',KEYS[2],ARGV[3]) return 1",
      2, `conns:line:${line.id}`, key, max, connId, CONN_TTL, ...Object.entries(fields).flatMap(([k, v]) => [k, String(v)]));
    if (!took) { await logFull(line, max, ip); return { ok: false, reason: 'Max connections reached', full: true }; }
    const pipe = redis.pipeline().del(`kick:conn:${connId}`).sadd('conns:all', connId); // del : retour sur une chaîne quittée il y a moins d'une minute
    if (type === 'live') pipe.sadd(`stream:${id}:clients`, connId).set(`stream:${id}:last_access`, Date.now());
    pipe.exec().catch(() => {});
    pendingActive.set(line.id, ip); // écrit par lots (flushActive) : une seule requête pour des centaines de lines
    if (type !== 'live') countLaunch(line.id, type, id).catch(() => {});
  }
  else { // sans attendre ; la fiche est remise dans les listes à chaque rafraîchissement : une fiche vivante n'est jamais hors comptage
    const p = redis.pipeline().sadd(`conns:line:${line.id}`, connId).sadd('conns:all', connId);
    if (type === 'live') p.sadd(`stream:${id}:clients`, connId).set(`stream:${id}:last_access`, Date.now());
    p.exec().catch(() => {});
  }
  lset(localTouch, connId, true, 10000);
  return { ok: true, connId, tok };
}
/** stream:<id>:last_access au plus une fois toutes les 3 s par processus (relais TS : un tick par client toutes les 10 s) */
const lastAccessAt = new Map();
export async function touchLastAccess(id) {
  const now = Date.now(); const prev = lastAccessAt.get(Number(id)) || 0;
  if (now - prev < 3000) return;
  lastAccessAt.set(Number(id), now);
  await redis.set(`stream:${id}:last_access`, now).catch(() => {});
}

// ---- Écriture différée de last_active_at / last_ip (1 UPDATE groupé toutes les 5 s) ----
const pendingActive = new Map();
async function flushActive() {
  if (!pendingActive.size) return;
  const entries = [...pendingActive.entries()]; pendingActive.clear();
  await query(`UPDATE lines AS l SET last_active_at = now(), last_ip = v.ip::inet FROM (SELECT unnest($1::int[]) AS id, unnest($2::text[]) AS ip) AS v WHERE l.id = v.id`, [entries.map((e) => e[0]), entries.map((e) => e[1])]).catch((e) => console.error('[flushActive]', e.message));
}
setInterval(flushActive, 5000).unref();

/** Lit plusieurs hashes conn:* en un seul aller-retour Redis (pipeline) et nettoie les entrées mortes. */
export async function readConns(ids, { lineId = null } = {}) {
  if (!ids.length) return [];
  const pipe = redis.pipeline();
  for (const c of ids) pipe.hgetall(`conn:${c}`);
  const res = await pipe.exec();
  const out = []; const dead = []; const fill = [];
  ids.forEach((connId, i) => {
    const h = res[i]?.[1]; if (!h || !h.ip) { dead.push(connId); return; }
    // pays / ISP absents (connexion ouverte avant le chargement des bases, ou sur un edge sans base) : complétés à la lecture, puis mémorisés
    if (!h.country && !h.geo_checked) { const g = lookupIp(h.ip); h.country = g.country || ''; h.isp = h.isp || g.isp || ''; h.datacenter = g.datacenter ? '1' : ''; fill.push([connId, { country: h.country, isp: h.isp, datacenter: h.datacenter, geo_checked: '1' }]); }
    out.push({ connId, ...h });
  });
  if (fill.length) { const p3 = redis.pipeline(); for (const [c, v] of fill) p3.hset(`conn:${c}`, v); p3.exec().catch(() => {}); }
  if (dead.length) {
    const p2 = redis.pipeline();
    p2.srem('conns:all', ...dead);
    if (lineId != null) p2.srem(`conns:line:${lineId}`, ...dead);
    else for (const c of dead) { const lid = c.split(':')[0]; if (lid) p2.srem(`conns:line:${lid}`, c); }
    await p2.exec();
  }
  return out;
}

export async function activeConnections(lineId) {
  return readConns(await redis.smembers(`conns:line:${lineId}`), { lineId });
}
/** Nombre de connexions actives (rapide, sans lecture des hashes) */
export const activeCount = (lineId) => redis.scard(`conns:line:${lineId}`);

export async function endConnection(connId, h) {
  h = h || (await redis.hgetall(`conn:${connId}`));
  creditConnectionEnd(h).catch(() => {});
  await redis.del(`conn:${connId}`);
  if (h?.line_id) await redis.srem(`conns:line:${h.line_id}`, connId);
  await redis.srem('conns:all', connId);
  if (h?.type === 'live' && h.id) await redis.srem(`stream:${h.id}:clients`, connId);
  if (h?.activity_id) query('UPDATE line_activity SET ended_at=now() WHERE id=$1 AND ended_at IS NULL', [h.activity_id]).catch(() => {});
}

/** Toutes les connexions actives (dashboard) */
export async function allConnections({ limit = 0, offset = 0 } = {}) {
  let ids = await redis.smembers('conns:all');
  ids.sort();
  if (limit) ids = ids.slice(offset, offset + limit);
  return (await readConns(ids)).map((c) => ({ ...c, started: Number(c.started) }));
}
export const allConnectionsCount = () => redis.scard('conns:all');

/** Coupe toutes les connexions d'une line (kill) */
export async function killLineConnections(lineId) {
  const conns = await activeConnections(lineId);
  for (const c of conns) await endConnection(c.connId, c);
  await redis.set(`line:kick:${lineId}`, '1', 'EX', 15); // les relais TS ouverts se ferment à leur prochain contrôle (10 s) ; 60 s recoupait aussi le lecteur qui se reconnectait
  return conns.length;
}

export async function lineAuthFailed(req, username) {
  await registerFailure(req.ip, 'line');
}

/** Bouquets -> ensembles d'IDs autorisés pour une line (cache 60s) */
export async function lineContent(line) {
  const key = `line:content:${line.id}:${(line.bouquet_ids || []).join(',')}`;
  const loc = lget(localContent, key); if (loc !== undefined) return loc;
  const cached = await redis.get(key);
  if (cached) { const v = JSON.parse(cached); lset(localContent, key, v); return v; }
  let ids = line.bouquet_ids || [];
  if (!ids.length && line.package_id) {
    const p = await one('SELECT bouquet_ids FROM packages WHERE id=$1', [line.package_id]);
    ids = p?.bouquet_ids || [];
  }
  // ordre des bouquets de la line, puis ordre des chaînes dans chaque bouquet (éditeur)
  const bouquets = ids.length ? await many('SELECT stream_ids, movie_ids, series_ids FROM bouquets WHERE id = ANY($1) ORDER BY array_position($1::int[], id)', [ids]) : [];
  const content = {
    streams: [...new Set(bouquets.flatMap((b) => b.stream_ids))],
    movies: [...new Set(bouquets.flatMap((b) => b.movie_ids))],
    series: [...new Set(bouquets.flatMap((b) => b.series_ids))],
  };
  await redis.set(key, JSON.stringify(content), 'EX', 60);
  lset(localContent, key, content);
  return content;
}

/** Nombre de connexions vivantes par flux → { id: n }. Même règle que la fenêtre de détail (readConns) : un membre de
 *  stream:<id>:clients ne compte que si sa fiche conn: existe encore. Un seul pipeline pour toute la liste. */
const COUNT_ALIVE = "local n=0 for _,c in ipairs(redis.call('smembers',KEYS[1])) do if redis.call('hexists','conn:'..c,'ip')==1 then n=n+1 end end return n";
export async function streamClientCounts(ids) {
  if (!ids.length) return {};
  const pipe = redis.pipeline(); for (const id of ids) pipe.eval(COUNT_ALIVE, 1, `stream:${id}:clients`);
  const res = await pipe.exec();
  const err = res.find(([e]) => e); if (err) throw err[0];
  return Object.fromEntries(ids.map((id, i) => [id, Number(res[i][1]) || 0]));
}
