// Choix du serveur pour un flux.
//  Modes (paramètre lb_mode) : clients (moins de clients), bandwidth (moins de débit sortant),
//  order (premier serveur disponible dans l'ordre / poids), round_robin.
//  Règles : serveur forcé de la line > serveurs déjà en train de diffuser le flux (non saturés) > meilleur candidat.
import { many, one } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { config } from '../config.js';
import { lookupIp } from '../lib/geoip.js';
import { getSetting } from '../lib/settings.js';

import { request as undiciRequest } from 'undici';
import { sysLog } from '../lib/logger.js';
let cache = { at: 0, servers: [] };
let rr = 0;
// 3.13.2 — liste gardée 5 s puis servie périmée pendant sa relecture ; états lus en UN aller-retour Redis (avant : deux par serveur,
// l'un après l'autre — 24 allers-retours pour 12 serveurs, plus d'une seconde depuis un edge éloigné, à chaque démarrage de chaîne)
let refreshing = null;
export async function onlineServers() {
  if (Date.now() - cache.at < 5000) return cache.servers;
  if (!refreshing) refreshing = loadServers().finally(() => { refreshing = null; });
  // liste périmée servie seulement si elle a moins de 15 s : au-delà (processus peu sollicité), on attend la relecture — les limites de clients en dépendent
  if (cache.at && Date.now() - cache.at < 15000) { refreshing.catch(() => {}); return cache.servers; }
  return refreshing;
}
async function loadServers() {
  const rows = await many(`SELECT id, name, type, host, http_port, https_port, max_clients, max_bandwidth_mbps, weight, enabled, status, stats, timeshift_only, geoip_countries, geoip_priority, geo_lb, https_enabled, domains, forced_output FROM servers WHERE enabled = true ORDER BY weight DESC, id`);
  const servers = [];
  const pipe = redis.pipeline(); for (const s of rows) pipe.hgetall(`server:${s.id}:stats`).hgetall(`server:${s.id}:reach`);
  const res = await pipe.exec();
  for (const [i, s] of rows.entries()) {
    const live = res[i * 2]?.[1];
    const reach = s.id === config.serverId ? null : parseReach(res[i * 2 + 1]?.[1]);
    // en ligne = statistiques reçues il y a moins de 90 s (tick 10 s ; un edge distant peut avoir des ticks lents) — évite le clignotement online/offline
    const online = s.id === config.serverId || (live && live.ts && Date.now() - Number(live.ts) < 90000);
    servers.push({ ...s, reach, online, clients: Number(live?.clients ?? s.stats?.clients ?? 0), cpu: Number(live?.cpu ?? 0), net_out: Number(live?.net_out_bps ?? 0) });
  }
  cache = { at: Date.now(), servers };
  return servers;
}
export const invalidateServers = () => { cache.at = 0; };

/** URL publique par défaut d'un serveur (sans vérification) : HTTPS seulement s'il a SSL + un domaine (certificat valide). */
export function defaultBaseUrl(s) {
  const proto = s.https_enabled && s.domains?.length ? 'https' : 'http';
  const port = proto === 'https' ? s.https_port : s.http_port;
  const std = (proto === 'https' && port === 443) || (proto === 'http' && port === 80);
  const host = proto === 'https' ? s.domains[0] : s.host;
  return `${proto}://${host}${std ? '' : ':' + port}`;
}
/** URL publique utilisée pour rediriger les lecteurs : celle que le main a VÉRIFIÉE joignable (voir checkReachability), sinon la valeur par défaut. */
export function serverBaseUrl(s) {
  if (s.reach?.ok && s.reach.base) return s.reach.base;
  return defaultBaseUrl(s);
}

// ---- Vérification de joignabilité publique des serveurs distants (main uniquement) ----
// Un edge « en ligne » (il parle à Redis) peut être injoignable pour les lecteurs : port 443 fermé, DNS du domaine qui ne pointe
// pas dessus, nginx arrêté… Le main teste toutes les 60 s les URL candidates (https://domaine, http://domaine, http://IP…) via
// /health, garde la première qui répond avec le bon server_id, et redirige les lecteurs vers CELLE-LÀ. Aucune ne répond →
// le serveur est exclu du load balancing (les lecteurs restent servis par le main) et une erreur explicite est écrite dans Logs.
function parseReach(h) {
  if (!h || !h.checked) return null;
  return { ok: h.ok === '1', base: h.base || null, checked: Number(h.checked), tried: h.tried || '' };
}
const isIp = (v) => /^\d+\.\d+\.\d+\.\d+$/.test(String(v || ''));
export function reachCandidates(s) {
  const out = [];
  const add = (u) => { if (u && !out.includes(u)) out.push(u); };
  const hp = (h, p) => `http://${h}${p === 80 ? '' : ':' + p}`;
  if (s.https_enabled && s.domains?.length) for (const d of s.domains) add(`https://${d}${s.https_port === 443 ? '' : ':' + s.https_port}`);
  add(hp(s.host, s.http_port));
  for (const d of s.domains || []) add(hp(d, s.http_port));
  if (isIp(s.ssh_host) && s.ssh_host !== s.host) add(hp(s.ssh_host, s.http_port));
  if (isIp(s.host) && s.http_port !== 80) add(hp(s.host, 80));
  return out;
}
async function probeBase(base, sid) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 5000);
  try {
    const r = await undiciRequest(`${base}/health`, { method: 'GET', signal: ac.signal, maxRedirections: 0, headers: { 'user-agent': 'NetCast-Reach/1.0' } });
    const txt = await r.body.text();
    clearTimeout(t);
    if (r.statusCode !== 200) return `HTTP ${r.statusCode}`;
    let j = null; try { j = JSON.parse(txt); } catch { return 'réponse non JSON (pas le panel ? autre site sur ce port ?)'; }
    if (!j?.ok) return 'réponse inattendue';
    if (Number(j.server_id) !== Number(sid)) return `répond avec server_id ${j.server_id} (le DNS/l'IP pointe vers un autre serveur)`;
    return null;
  } catch (e) { clearTimeout(t); return e.name === 'AbortError' ? 'aucune réponse en 5 s (port fermé / pare-feu)' : (e.cause?.code || e.code || e.message); }
}
export async function checkReachability(s) {
  const tried = [];
  let base = null;
  const prev = parseReach(await redis.hgetall(`server:${s.id}:reach`).catch(() => null));
  const probeAll = async () => { tried.length = 0; for (const c of reachCandidates(s)) { const err = await probeBase(c, s.id); if (!err) return c; tried.push(`${c} → ${err}`); } return null; };
  base = await probeAll();
  // serveur jusqu'ici joignable : un redémarrage (mise à jour, « Réparer ») dure 10 à 40 s — on réessaie 3 fois sur ~45 s avant de
  // l'exclure du load balancing, au lieu de couper les lecteurs pour une absence passagère
  if (!base && (!prev || prev.ok)) for (let i = 0; i < 3 && !base; i++) { await new Promise((r) => setTimeout(r, 15000)); base = await probeAll(); }
  await redis.hset(`server:${s.id}:reach`, { ok: base ? '1' : '0', base: base || '', checked: String(Date.now()), tried: tried.join(' | ').slice(0, 1500) }).catch(() => {});
  await redis.expire(`server:${s.id}:reach`, 600).catch(() => {});
  if (base && (!prev || !prev.ok || prev.base !== base)) {
    if (tried.length) sysLog('server', `Serveur ${s.name} : lecteurs redirigés vers ${base} — ${defaultBaseUrl(s)} ne répond pas (${tried.join(' | ')})`, { level: 'warn', meta: { server_id: s.id } });
    else if (!prev || !prev.ok) sysLog('server', `Serveur ${s.name} : joignable publiquement sur ${base}`, { meta: { server_id: s.id } });
  }
  if (!base && (!prev || prev.ok)) sysLog('server', `Serveur ${s.name} INJOIGNABLE pour les lecteurs — exclu du load balancing (les flux restent servis par le main) : ${tried.join(' | ')}`, { level: 'error', meta: { server_id: s.id } });
  invalidateServers();
  return { ok: !!base, base, tried };
}
export function startReachability() {
  if (config.isEdge) return;
  const run = async () => {
    const rows = await many('SELECT id, name, host, http_port, https_port, https_enabled, domains, ssh_host FROM servers WHERE enabled = true AND id <> $1', [config.serverId]).catch(() => []);
    for (const s of rows) await checkReachability(s).catch(() => {});
  };
  setTimeout(run, 8000).unref();
  setInterval(run, 60_000).unref();
  // un serveur qui vient de (re)démarrer le signale (Redis `servers:booted`) : revérification immédiate, le temps d'exclusion est réduit au minimum
  try {
    const sub = redis.duplicate(); sub.subscribe('servers:booted').catch(() => {});
    sub.on('message', async (_c, msg) => { const id = Number(msg); if (!id || id === config.serverId) return; setTimeout(async () => { const s = await one('SELECT id, name, host, http_port, https_port, https_enabled, domains, ssh_host FROM servers WHERE id=$1 AND enabled = true', [id]).catch(() => null); if (s) checkReachability(s).catch(() => {}); }, 4000); });
  } catch {}
}
/** Appelé par chaque serveur quand son API écoute : le main revérifie sa joignabilité sans attendre le tour de 60 s */
export const announceBooted = () => redis.publish('servers:booted', String(config.serverId)).catch(() => {});

// Limites par serveur (Serveurs → Limites) : max_clients / max_bandwidth_mbps, 0 = illimité.
// clients = nombre de lecteurs courants de ce serveur (hash Redis server:<id>:stats, champ clients) ; net_out = débit sortant courant en bit/s (champ net_out_bps).
const notSaturated = (s) => (!s.max_clients || s.clients < s.max_clients) && (!s.max_bandwidth_mbps || s.net_out < s.max_bandwidth_mbps * 1e6);
const loadRatio = (s) => Math.max(s.max_clients ? s.clients / s.max_clients : 0, s.max_bandwidth_mbps ? s.net_out / (s.max_bandwidth_mbps * 1e6) : 0);
let saturatedWarnAt = 0;
/** Tous les serveurs autorisés sont saturés : on ne refuse pas le lecteur, on prend le moins chargé (et on l'écrit dans Logs, au plus une fois par minute). */
function leastLoaded(allowed) {
  if (Date.now() - saturatedWarnAt > 60_000) { saturatedWarnAt = Date.now(); sysLog('stream', `Load balancing : tous les serveurs disponibles ont atteint leur limite (${allowed.map((s) => `${s.name} ${s.clients}${s.max_clients ? '/' + s.max_clients : ''} clients, ${Math.round(s.net_out / 1e6)}${s.max_bandwidth_mbps ? '/' + s.max_bandwidth_mbps : ''} Mbps`).join(' ; ')}) — le moins chargé est utilisé`, { level: 'warn' }); }
  return [...allowed].sort((a, b) => loadRatio(a) - loadRatio(b) || a.clients - b.clients)[0];
}
/**
 * Mode « bande passante » (3.5) : on remplit le serveur qui a la plus grande limite de bande passante (max_bandwidth_mbps) jusqu'à
 * 90 % de cette limite, puis le suivant. À limite égale : poids le plus fort, puis plus petit id. Un serveur sans limite (0) n'a pas
 * de capacité connue : il passe après les serveurs limités. Tous au-dessus de 90 % : le moins rempli.
 */
export const LB_FILL = 0.9;
export function pickByBandwidth(candidates) {
  if (!candidates.length) return null;
  const lim = (s) => (Number(s.max_bandwidth_mbps) || 0) * 1e6;
  const fill = (s) => (lim(s) ? (Number(s.net_out) || 0) / lim(s) : 0);
  const order = [...candidates].sort((a, b) => lim(b) - lim(a) || (b.weight || 1) - (a.weight || 1) || a.id - b.id);
  const limited = order.filter((s) => lim(s));
  const room = limited.find((s) => fill(s) < LB_FILL);
  if (room) return room;
  const unlimited = order.filter((s) => !lim(s));
  if (unlimited.length) return unlimited.sort((a, b) => (a.net_out || 0) / (a.weight || 1) - (b.net_out || 0) / (b.weight || 1) || a.id - b.id)[0];
  return limited.sort((a, b) => fill(a) - fill(b) || a.id - b.id)[0];
}
function best(candidates) {
  const mode = getSetting('lb_mode', 'clients');
  if (!candidates.length) return null;
  if (mode === 'order') return candidates[0]; // déjà triés par poids puis id
  if (mode === 'round_robin') return candidates[(rr++) % candidates.length];
  if (mode === 'bandwidth') return pickByBandwidth(candidates);
  if (mode === 'capacity') return [...candidates].sort((a, b) => {
    const ra = a.max_clients ? a.clients / a.max_clients : 0;
    const rb = b.max_clients ? b.clients / b.max_clients : 0;
    return ra - rb || a.clients - b.clients;
  })[0];
  return [...candidates].sort((a, b) => a.clients / (a.weight || 1) - b.clients / (b.weight || 1) || a.cpu - b.cpu)[0];
}

/**
 * Retourne { server, local } : server = serveur cible, local = true si c'est ce serveur.
 */
/**
 * Serveur forcé d'une line (fonction pure, testée) : 'local' si c'est ce serveur, le serveur s'il diffuse le flux, est joignable et n'a pas atteint
 * sa limite, sinon null (répartition normale).
 */
export function forcedTarget(line, servers, stream, myId) {
  const fid = line?.forced_server_id; if (!fid) return null;
  if (stream?.server_ids?.length && !stream.server_ids.map(Number).includes(Number(fid))) return null;
  if (Number(fid) === Number(myId)) return 'local';
  const f = servers.find((s) => s.id === fid && s.online && !(s.reach && !s.reach.ok));
  return f && notSaturated(f) ? f : null;
}

export async function pickServer(stream, req, line) {
  const servers = await onlineServers();
  const me = servers.find((s) => s.id === config.serverId) || { id: config.serverId, online: true, clients: 0, max_clients: 1e9, weight: 1, net_out: 0 };

  // 0) serveur forcé sur la line — sauf si le flux a des modes par serveur et que ce serveur y est « Non diffusé » :
  //    un serveur retiré explicitement d'un flux ne le sert jamais, line forcée ou pas (le lecteur est envoyé vers un serveur diffuseur)
  //    Règle : une line forcée ne va sur son serveur que si ce serveur diffuse le flux (liste de serveurs / modes du flux) ; sinon load balancing normal.
  const forced = forcedTarget(line, servers, stream, config.serverId);
  if (forced === 'local') return { server: me, local: true };
  if (forced) return { server: forced, local: false };
  // exclu : serveur en ligne (Redis) mais injoignable publiquement (vérifié par le main) — inutile d'y envoyer un lecteur
  let allowed = servers.filter((s) => s.online && !s.timeshift_only && !(s.reach && !s.reach.ok));
  if (stream.server_ids?.length) {
    allowed = allowed.filter((s) => stream.server_ids.includes(s.id));
    // serveurs imposés tous hors ligne / injoignables : le flux est HORS LIGNE — on ne le démarre jamais ailleurs (sinon le main le
    // lançait chez lui, puis l'edge le relançait à son retour : doublons, relais fantômes)
    if (!allowed.length) return { server: null, local: false, offline: true };
  }
  if (!allowed.length) return { server: me, local: true };
  // GeoIP : serveurs déclarés pour le pays du client (geo_lb) — priorité haute = exclusif, basse = préféré
  const country = req ? lookupIp(req.ip)?.country : null;
  if (country) {
    const geo = allowed.filter((s) => s.geo_lb && (s.geoip_countries || []).map((c) => String(c).toUpperCase()).includes(country));
    if (geo.length) { const strict = geo.filter((s) => s.geoip_priority === 'high'); allowed = strict.length ? strict : geo; }
  }

  // 1) déjà en cours quelque part (non saturé) ?
  // présence : un HGET par serveur candidat (pipeline) plutôt que tout le hash streams:on (des milliers de champs) à chaque lecture
  const now = Date.now(); const pipe = redis.pipeline(); for (const s of allowed) pipe.hget('streams:on', `${stream.id}:${s.id}`);
  const res = await pipe.exec().catch(() => []);
  const running = allowed.filter((s, i) => { const ts = Number(res[i]?.[1]); return ts && now - ts <= 45000; }).map((s) => s.id);
  const runningAllowed = allowed.filter((s) => running.includes(s.id) && notSaturated(s));
  if (runningAllowed.length) { const s = best(runningAllowed); return { server: s, local: s.id === config.serverId }; }

  // 2) meilleur candidat disponible (démarrera le flux à la demande)
  const free = allowed.filter(notSaturated);
  const s = (free.length ? best(free) : leastLoaded(allowed)) || me;
  return { server: s, local: s.id === config.serverId };
}

/** Pour la VOD : serveur le moins chargé parmi ceux qui hébergent le fichier. */
export async function pickVodServer(item, req, line) {
  const servers = await onlineServers();
  const me = servers.find((s) => s.id === config.serverId) || { id: config.serverId };
  if (line?.forced_server_id && line.forced_server_id !== config.serverId) {
    const f = servers.find((s) => s.id === line.forced_server_id && s.online);
    if (f && notSaturated(f) && (!item.server_ids?.length || item.server_ids.includes(f.id))) return { server: f, local: false };
  }
  if (!item.server_ids?.length) return { server: me, local: true };
  const candidates = servers.filter((s) => s.online && !(s.reach && !s.reach.ok) && item.server_ids.includes(s.id));
  if (!candidates.length) return { server: me, local: true };
  const s = best(candidates.filter(notSaturated).length ? candidates.filter(notSaturated) : candidates);
  return { server: s, local: s.id === config.serverId };
}
