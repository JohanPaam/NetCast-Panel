// Sécurité transversale : banlist IP (DB + Redis), whitelist admin, anti brute-force, UA bloqués.
import { syncAsnLists } from '../services/asnLists.js';
import fp from 'fastify-plugin';
import dns from 'node:dns/promises';
import { normIp, isLoopback, isServerIp, setServerIps, CLOUDFLARE_RANGES } from '../lib/trustedPeers.js';
import { many } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { uaBlockedBy, cleanUaRule } from '../lib/accessRules.js';

// Test d'appartenance IP à un CIDR (IPv4 + IPv6 simplifié)
function ipToBigInt(ip) {
  if (ip.includes('.')) {
    const p = ip.split('.').map(Number);
    return BigInt(((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]);
  }
  // IPv6
  const full = ip.split('::');
  let parts = full[0] ? full[0].split(':') : [];
  const tail = full[1] ? full[1].split(':') : [];
  while (parts.length + tail.length < 8) parts.push('0');
  parts = parts.concat(tail);
  return parts.reduce((acc, h) => (acc << 16n) + BigInt(parseInt(h || '0', 16)), 0n);
}
export function ipInCidr(ip, cidr) {
  try {
    ip = ip.replace(/^::ffff:/, '');
    const [net, bitsStr] = cidr.split('/');
    const isV4 = net.includes('.');
    if (isV4 !== ip.includes('.')) return false;
    const total = isV4 ? 32 : 128;
    const bits = bitsStr ? Number(bitsStr) : total;
    const mask = bits === 0 ? 0n : ((1n << BigInt(total)) - 1n) ^ ((1n << BigInt(total - bits)) - 1n);
    return (ipToBigInt(ip) & mask) === (ipToBigInt(net) & mask);
  } catch { return false; }
}

// Cache mémoire des listes (rafraîchi toutes les 10s)
const lists = { banned: [], whitelist: [], uas: [], isps: [], ispsAll: [], allowIps: [], allowAsn: new Set(), at: 0 };
export async function refreshSecurityLists(force = false) {
  if (!force && Date.now() - lists.at < 10_000) return lists;
  lists.banned = (await many(`SELECT ip::text FROM blocked_ips WHERE expires_at IS NULL OR expires_at > now()`)).map((r) => r.ip);
  lists.whitelist = (await many(`SELECT ip::text FROM admin_ip_whitelist`)).map((r) => r.ip);
  // 3.22.0 — règles { pattern, mode } ; un serveur mis à jour avant le main (colonne « mode » pas encore créée) garde le mode « contient »
  lists.uas = (await many(`SELECT pattern, mode FROM blocked_user_agents`).catch(() => many(`SELECT pattern FROM blocked_user_agents`))).map(cleanUaRule).filter((r) => r.pattern);
  const isps = await many(`SELECT pattern, scope FROM blocked_isps`);
  lists.isps = isps.filter((r) => r.scope !== 'all').map((r) => r.pattern);     // lines normales (restreamers / contournement exemptés)
  lists.ispsAll = isps.filter((r) => r.scope === 'all').map((r) => r.pattern);  // portée globale : toutes les lines
  // liste d'autorisation : IP / CIDR → allowIps, ASxxxx → allowAsn (contourne ISP bloqués + VPN / datacenters)
  const allow = (await many(`SELECT value FROM access_allowlist`).catch(() => [])).map((r) => String(r.value || '').trim()).filter(Boolean);
  lists.allowIps = allow.filter((v) => !/^as\d+$/i.test(v));
  lists.allowAsn = new Set(allow.filter((v) => /^as\d+$/i.test(v)).map((v) => Number(v.slice(2))));
  await syncAsnLists().catch(() => {}); // listes d'ASN datacenter / VPN : rechargées quand leur version change
  await refreshServerIps().catch(() => {});
  lists.at = Date.now();
  return lists;
}
export const securityLists = () => lists;
/** Après une modification des règles : rechargées ici, et dans tous les processus de tous les serveurs (message Redis) */
export async function securityChanged() { await refreshSecurityLists(true); await redis.publish('security:changed', '1').catch(() => {}); }
const internalExtra = () => String(getSetting('internal_allowed_ips', '') || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
/** Adresses des serveurs du panel : host, IP privée et hôte SSH de chaque serveur, noms résolus en IP (toutes les minutes) */
let serverIpsAt = 0;
export async function refreshServerIps(force = false) {
  if (!force && Date.now() - serverIpsAt < 60_000) return;
  serverIpsAt = Date.now();
  const rows = await many('SELECT host, private_ip, ssh_host FROM servers WHERE enabled = true');
  const out = new Set();
  for (const h of new Set(rows.flatMap((r) => [r.host, r.private_ip, r.ssh_host]).map((x) => String(x || '').trim().replace(/^\[|\]$/g, '')).filter(Boolean))) {
    if (/^[0-9a-f:.]+$/i.test(h) && (h.includes('.') || h.includes(':'))) { out.add(h); continue; }
    try { for (const a of await dns.lookup(h, { all: true })) out.add(a.address); } catch { /* nom non résolu : ignoré jusqu'au prochain passage */ }
  }
  setServerIps(out);
}

// 3.13.2 — réponse gardée 5 s par IP dans le processus : ce contrôle précède CHAQUE requête (un aller-retour vers le Redis du main par segment HLS)
const banSeen = new Map(); // ip → { v, at }
export async function isIpBanned(ip) {
  let b = banSeen.get(ip);
  if (!b || Date.now() - b.at > 5000) { if (banSeen.size > 20000) banSeen.clear(); b = { v: !!(await redis.exists(`ban:${ip}`)), at: Date.now() }; banSeen.set(ip, b); }
  if (b.v) return true;
  await refreshSecurityLists();
  return lists.banned.some((c) => ipInCidr(ip, c));
}

export async function tempBan(ip, minutes, reason) {
  await redis.set(`ban:${ip}`, reason, 'EX', minutes * 60); banSeen.delete(ip);
  sysLog('security', `IP ${ip} bannie ${minutes}min : ${reason}`, { level: 'warn', meta: { ip } });
}

/** Compte un échec (login panel ou line) et bannit au-delà du seuil */
export async function registerFailure(ip, kind = 'login') {
  if (isExcluded(ip)) return;
  const key = `fail:${kind}:${ip}`;
  const n = await redis.incr(key);
  const win = kind === 'login' ? 600 : Math.max(10, Number(getSetting('sec_bruteforce_seconds', 300)) || 300);
  if (n === 1) await redis.expire(key, win);
  // panel : sec_max_login_attempts ; lecteurs : identifiants inconnus (sec_user_bruteforce) / MAC inconnues (sec_mac_bruteforce)
  const max = kind === 'login' ? Number(getSetting('sec_max_login_attempts', getSetting('max_failed_logins', 20))) : kind === 'mac' ? Number(getSetting('sec_mac_bruteforce', 10)) : Number(getSetting('sec_user_bruteforce', 10));
  if (max > 0 && n >= max) {
    await tempBan(ip, Number(getSetting('auto_ban_minutes', 5)), `${n} échecs ${kind} en ${win}s`);
    await redis.del(key);
    return;
  }
  // auth flood : au-delà de N échecs par fenêtre courte, on ralentit les réponses (sleep) sans bannir
  const fl = Number(getSetting('sec_auth_flood_limit', 30)) || 0;
  if (fl > 0 && kind !== 'login') {
    const fk = `authflood:${ip}`; const c = await redis.incr(fk); if (c === 1) await redis.expire(fk, Math.max(1, Number(getSetting('sec_auth_flood_seconds', 10)) || 10));
    if (c > fl) await new Promise((r) => setTimeout(r, Math.min(10, Number(getSetting('sec_auth_flood_sleep', 1)) || 1) * 1000));
  }
}
export function isExcluded(ip) { const ex = getSetting('sec_flood_ip_exclusions', []); return Array.isArray(ex) && ex.some((c) => ipInCidr(ip, String(c))); }

export default fp(async function securityPlugin(app) {
  await refreshServerIps(true).catch(() => {});
  await refreshSecurityLists(true);
  setInterval(() => refreshSecurityLists(true).catch(() => {}), 15_000).unref();

  app.addHook('onRequest', async (req, reply) => {
    // Derrière le proxy Cloudflare : l'IP réelle du visiteur est dans CF-Connecting-IP (Nginx real_ip la propage aussi)
    // Accès internes entre serveurs (/internal/relay, /internal/hls, /internal/archive) : seulement depuis un serveur du panel.
    // Contrôle fait sur l'adresse réelle, avant toute réécriture (Cloudflare) ; chaque accès est journalisé (1 ligne / 10 min par adresse et par flux).
    if (req.url.startsWith('/internal/')) {
      const peer = normIp(req.ip); const known = isLoopback(peer) || isServerIp(peer) || internalExtra().some((c) => ipInCidr(peer, c));
      const sid = (/^\/internal\/[a-z]+\/(\d+)/.exec(req.url) || [])[1] || '?';
      if (!known && getSetting('internal_ip_lock', true) !== false) {
        if (await redis.set(`slog:internal:deny:${peer}:${sid}`, '1', 'EX', 600, 'NX').catch(() => null)) sysLog('security', `Accès interne REFUSÉ au flux #${sid} depuis ${peer} : cette adresse n'est pas un serveur du panel (${req.url.split('?')[0]}). Si c'est l'un de vos serveurs, ajoutez son adresse dans Sécurité → « Adresses autorisées pour les accès internes ».`, { level: 'error', meta: { ip: peer, stream_id: Number(sid) || null } });
        return reply.code(403).send('Forbidden');
      }
      if (!isLoopback(peer) && await redis.set(`slog:internal:ok:${peer}:${sid}`, '1', 'EX', 600, 'NX').catch(() => null)) sysLog('security', `Accès interne au flux #${sid} depuis ${peer}${known ? '' : ' (adresse INCONNUE — verrou désactivé)'}`, { level: known ? 'info' : 'error', meta: { ip: peer, stream_id: Number(sid) || null } });
    }
    if (getSetting('cloudflare_enabled', false)) {
      const cf = req.headers['cf-connecting-ip'];
      // l'en-tête n'est cru que si la requête arrive vraiment de Cloudflare (sinon n'importe qui choisirait son adresse)
      if (cf && /^[0-9a-f.:]+$/i.test(cf) && CLOUDFLARE_RANGES.some((c) => ipInCidr(normIp(req.ip), c))) Object.defineProperty(req, 'ip', { value: cf, configurable: true });
    }
    const ip = req.ip;
    if (await isIpBanned(ip)) return reply.code(403).send('Forbidden');
    // Flood (Sécurité) : requêtes des lecteurs par IP et par fenêtre courte (player_api, get.php, playlists) — segments/flux exclus
    if (!req.url.startsWith('/api/') && !/^\/(hls|live|movie|series|timeshift|internal|play)\//.test(req.url) && !/\.(ts|js|css|png|jpe?g|gif|webp|svg|ico|woff2?|mp4|webm)(\?|$)/.test(req.url) && !isExcluded(ip)) {
      const lim = Number(getSetting('sec_flood_limit', 40)) || 0;
      if (lim > 0) { const fk = `flood:${ip}`; const n = await redis.incr(fk); if (n === 1) await redis.expire(fk, Math.max(1, Number(getSetting('sec_flood_seconds', 2)) || 2)); if (n > lim) return reply.code(429).send('Too many requests'); }
    }

    // Whitelist admin : ne concerne que le panel (/api) hors endpoints agent
    if (req.url.startsWith('/api/') && !req.url.startsWith('/api/agent/') && getSetting('admin_ip_whitelist_enabled', false)) {
      await refreshSecurityLists();
      if (lists.whitelist.length && !lists.whitelist.some((c) => ipInCidr(ip, c))) {
        return reply.code(403).send({ error: 'IP non autorisée pour le panel' });
      }
    }

    // UA bloqués : appliqué ici au panel ; pour les lecteurs, appliqué dans checkLineAccess (respecte line.bypass_ua)
    const ua = (req.headers['user-agent'] || '').toLowerCase();
    if (ua && lists.uas.length && req.url.startsWith('/api/') && uaBlockedBy(lists.uas, ua)) {
      return reply.code(403).send('Forbidden');
    }
  });
});
