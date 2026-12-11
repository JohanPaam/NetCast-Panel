import Redis from 'ioredis';
import { config } from '../config.js';

// keepAlive 10 s : un edge distant passe par des NAT/pare-feux qui coupent silencieusement les connexions inactives (surtout l'abonnement pub/sub,
// qui ne parle jamais) — sans keepalive, l'edge ne recevait plus les commandes du main jusqu'à la prochaine détection de coupure.
const OPTS = { maxRetriesPerRequest: 3, lazyConnect: false, keepAlive: 10000, connectTimeout: 10000, enableOfflineQueue: true };
export const redis = new Redis(config.redis.url, OPTS);
export const redisSub = new Redis(config.redis.url, { ...OPTS, maxRetriesPerRequest: null }); // connexion dédiée pub/sub
redisSub.on('reconnecting', () => console.warn('[redis] abonnement pub/sub : reconnexion…'));
redisSub.on('ready', () => console.log('[redis] abonnement pub/sub prêt'));

redis.on('error', (e) => console.error('[redis]', e.message));

/**
 * Clés Redis utilisées :
 *  conn:{lineId}:{connId}            -> hash {ip, stream_type, stream_id, server_id, ua, started, activity_id}  TTL 30s (heartbeat)
 *  conns:line:{lineId}               -> set des connId actifs
 *  stream:{id}:clients               -> set des connId sur ce stream
 *  stream:{id}:last_access           -> ts dernier accès (arrêt on-demand)
 *  login_fail:{ip}                   -> compteur brute-force
 *  ban:{ip}                          -> ban temporaire
 *  settings                          -> cache hash des settings
 *  refresh:{jti}                     -> refresh token valide (userId)
 *  server:{id}:stats                 -> stats live d'un serveur
 */

export const CONN_TTL = 30; // secondes sans heartbeat avant expiration d'une connexion

export async function cacheGet(key, ttl, fn) {
  const hit = await redis.get(key);
  if (hit) return JSON.parse(hit);
  const val = await fn();
  await redis.set(key, JSON.stringify(val), 'EX', ttl);
  return val;
}

/**
 * Cache en mémoire du processus devant une lecture distante (3.13.2). Sur un edge loin du main, chaque lecture PostgreSQL / Redis coûte
 * 40 à 60 ms : une valeur qui change rarement est gardée `ttl` ms. Les demandes simultanées partagent une seule lecture.
 * stale : la valeur périmée est servie tout de suite et relue en arrière-plan (aucune requête n'attend après la première).
 */
export function ttlCache(load, ttl, { stale = false, max = 5000, clock = Date.now } = {}) {
  const m = new Map(); // clé → { v, at, p }
  return (key = '') => {
    let e = m.get(key);
    if (e && 'v' in e && clock() - e.at < ttl) return Promise.resolve(e.v);
    if (!e) { if (m.size >= max) m.delete(m.keys().next().value); e = {}; m.set(key, e); }
    if (!e.p) e.p = Promise.resolve().then(() => load(key)).then((v) => { e.v = v; e.at = clock(); return v; }).finally(() => { e.p = null; });
    if (stale && 'v' in e) { e.p.catch(() => {}); return Promise.resolve(e.v); }
    return e.p;
  };
}

export const cacheDel = (...keys) => (keys.length ? redis.del(...keys) : Promise.resolve());

export async function cacheDelPattern(pattern) {
  // le cache des réponses API compressées (papi:*) dérive du catalogue : on l'invalide avec lui
  if (pattern.startsWith('cat:') || pattern.startsWith('line:content')) await cacheDelPattern('papi:*');
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    if (keys.length) await redis.del(...keys);
  } while (cursor !== '0');
}
