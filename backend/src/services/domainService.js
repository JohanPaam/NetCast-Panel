// Domaines individuels : propriétaire (admin ou revendeur), approbation, SSL Let's Encrypt par domaine, HTTPS forcé,
// domaine admin ; application sur les serveurs via iptv-panel-helper ; renouvellement automatique avant expiration.
import { one, many, query } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { runHelper, getServer, syncCloudflareToken, mainDirectHost } from './serverService.js';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { invalidateServers } from './loadBalancer.js';

export const validDomain = (d) => /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(String(d || '').trim().toLowerCase());

function parseInfo(stdout) { const info = {}; for (const l of String(stdout || '').split('\n')) { const m = /^(\w+)=(.*)$/.exec(l.trim()); if (m) info[m[1]] = m[2]; } return info; }

/** Met le serveur en conformité : server_name = domaines approuvés, certificat pour ceux qui veulent le SSL, HTTPS forcé */
export async function applyServer(serverId, { ssl = true, log = null } = {}) {
  const s = await getServer(serverId); if (!s) throw new Error('Serveur introuvable');
  const all = await many(`SELECT * FROM domains WHERE server_id=$1 AND status='approved' ORDER BY is_admin DESC, id`, [serverId]);
  // tous les domaines du serveur vont dans le server_name du site principal — y compris les modes « proxy » / « host » d'un edge :
  // le relais vers le main est fait par le Node de l'edge (services/edgeProxy.js), pas par un bloc nginx séparé
  const rows = all;
  const names = rows.map((d) => d.name);
  // + noms relayés vers ce serveur (services hébergés ici : espace client ; main : panel + API de l'espace client)
  try {
    const { readConfig } = await import('../lib/servicesConfig.js'); const c = readConfig();
    const extra = new Set();
    if (Number(c.client.server) === Number(serverId) || s.type === 'main') c.client.domains.forEach((d) => extra.add(d));
    if (s.type === 'main') c.panel.domains.forEach((d) => extra.add(d));
    for (const d of extra) if (!names.some((n) => n.toLowerCase() === d)) names.push(d);
  } catch {}
  await query('UPDATE servers SET domains=$2 WHERE id=$1', [serverId, names]); invalidateServers();
  const out = [];
  { const r = await runHelper(s, ['domains', ...names], { timeoutMs: 60000 }).catch((e) => ({ code: 1, stderr: e.message })); out.push(`domains: ${(r.stdout || r.stderr || '').trim()}`); }
  if (s.type !== 'main') {
    // ancien bloc nginx « proxy-main » (2.9.8 → 2.9.15) retiré s'il existe
    await runHelper(s, ['proxy-main', '-'], { timeoutMs: 30000 }).catch(() => {});
    // le main lit l'IP réelle des visiteurs relayés par les edges (X-Forwarded-For accepté depuis ces IP uniquement)
    const ips = await many(`SELECT host FROM servers s WHERE s.enabled AND s.type <> 'main'`); // tout edge peut relayer vers le main
    const main = await getServer(config.serverId);
    if (main) { const r3 = await runHelper(main, ['trusted-proxies', ips.length ? ips.map((x) => x.host).join(',') : '-'], { timeoutMs: 30000 }).catch((e) => ({ stderr: e.message })); out.push(`trusted-proxies (main): ${(r3.stdout || r3.stderr || '').trim()}`); }
    const relayed = all.filter((d) => d.mode === 'proxy' || d.mode === 'host');
    if (relayed.length) out.push(`relais (Node de l'edge) : ${relayed.map((d) => `${d.name} [${d.mode === 'host' ? 'hébergé ici, API → main' : 'tout → main'}]`).join(', ')}`);
  }
  const wantSslAll = all.filter((d) => d.ssl_enabled); // SSL : domaines diffusés + relayés (le bloc proxy a sa location ACME)
  const wantSsl = wantSslAll;
  if (ssl && wantSsl.length) {
    const email = getSetting('ssl_email', '');
    if (!email) { for (const d of wantSsl) await query(`UPDATE domains SET ssl_status='error', ssl_error='Email Let''s Encrypt manquant (Paramètres → Réseau)' WHERE id=$1`, [d.id]); }
    else {
      await query(`UPDATE domains SET ssl_status='pending', ssl_error=NULL WHERE id = ANY($1)`, [wantSsl.map((d) => d.id)]);
      const cf = await syncCloudflareToken(s); if (cf.dns01) out.push(`cloudflare: ${cf.output}`);
      const r = await runHelper(s, ['ssl', email, ...wantSsl.map((d) => d.name)], { timeoutMs: 300000 }).catch((e) => ({ code: 1, stderr: e.message }));
      const text = (r.stdout || r.stderr || '').trim();
      const ok = r.code === 0 && /SSL OK/.test(text);
      out.push(`ssl:\n${text.split('\n').filter((l) => l.trim()).map((l) => '  ' + l).join('\n')}`);
      // domaines écartés par le pré-contrôle (« CHECK KO <domaine> : raison ») : erreur lisible par domaine, retentés toutes les 15 min
      const reasons = {}; for (const l of text.split('\n')) { const m = /^CHECK KO (\S+) : (.*)$/.exec(l.trim()); if (m) reasons[m[1]] = m[2]; }
      await query('UPDATE servers SET ssl_status=$2 WHERE id=$1', [serverId, ok ? `OK (${wantSsl.filter((d) => !reasons[d.name]).map((d) => d.name).join(', ')})${Object.keys(reasons).length ? ` — à retenter : ${Object.keys(reasons).join(', ')}` : ''}` : `échec : ${text.slice(-200)}`]);
      for (const d of wantSsl) await refreshSslInfo(d.id, s).catch(() => {});
      for (const d of wantSsl) if (reasons[d.name]) await query(`UPDATE domains SET ssl_status='error', ssl_error=$2 WHERE id=$1 AND ssl_status <> 'ok'`, [d.id, reasons[d.name].slice(0, 400)]);
      if (!ok) { const detail = text.split('\n').filter((l) => /Detail:|CHECK KO|SSL ÉCHEC|méthode/.test(l)).join(' | ') || text.slice(-400); await query(`UPDATE domains SET ssl_status='error', ssl_error=$2 WHERE id = ANY($1) AND ssl_status <> 'ok' AND ssl_error IS NULL`, [wantSsl.map((d) => d.id), detail.slice(0, 400)]); }
    }
  }
  const force = all.filter((d) => d.force_https && d.ssl_enabled).map((d) => d.name);
  const r2 = await runHelper(s, ['force-https', force.length ? force.join(',') : '-'], { timeoutMs: 60000 }).catch((e) => ({ stderr: e.message }));
  out.push(`force-https: ${(r2.stdout || r2.stderr || '').trim()}`);
  if (log) sysLog('server', `Domaines appliqués sur ${s.name} : ${names.join(', ') || 'aucun'}`, { meta: { out } });
  return { ok: true, domains: names, output: out.join('\n') };
}

/** Relit le certificat d'un domaine sur son serveur (expiration, série, sujet…) */
export async function refreshSslInfo(domainId, server = null) {
  const d = await one('SELECT * FROM domains WHERE id=$1', [domainId]); if (!d) return null;
  const s = server || await getServer(d.server_id); if (!s) return null;
  const r = await runHelper(s, ['ssl-info', d.name], { timeoutMs: 30000 }).catch((e) => ({ code: 1, stderr: e.message }));
  const info = parseInfo(r.stdout);
  if (info.expires && !info.sans?.length) info.sans = '';
  const covered = !!info.expires && (!info.sans || info.sans.split(/[\s,]+/).includes(d.name) || info.subject?.includes(d.name));
  await query(`UPDATE domains SET ssl_info=$2, ssl_status=$3, ssl_error=$4 WHERE id=$1`, [d.id, info.expires ? JSON.stringify(info) : null, covered ? 'ok' : (d.ssl_enabled ? (d.ssl_status === 'pending' ? 'pending' : 'error') : 'none'), covered ? null : (d.ssl_enabled ? (r.stderr || 'certificat introuvable pour ce domaine').slice(-300) : null)]);
  return info;
}

/** Quotidien : renouvelle les certificats qui expirent dans moins de ssl_renew_days jours (certbot renew + relecture) */
export async function renewExpiring() {
  const days = Math.max(5, Number(getSetting('ssl_renew_days', 30)) || 30);
  const rows = await many(`SELECT d.*, s.name AS server_name FROM domains d JOIN servers s ON s.id = d.server_id WHERE d.status='approved' AND d.ssl_enabled AND s.enabled`, []);
  const byServer = new Map();
  for (const d of rows) { const exp = d.ssl_info?.expires ? new Date(d.ssl_info.expires).getTime() : 0; const soon = !exp || exp - Date.now() < days * 86400e3; if (soon) { if (!byServer.has(d.server_id)) byServer.set(d.server_id, []); byServer.get(d.server_id).push(d); } }
  for (const [sid, ds] of byServer) {
    const s = await getServer(sid); if (!s) continue;
    const r = await runHelper(s, ['ssl-renew'], { timeoutMs: 240000 }).catch((e) => ({ code: 1, stderr: e.message }));
    let renewed = 0;
    for (const d of ds) { const before = d.ssl_info?.expires; const info = await refreshSslInfo(d.id, s).catch(() => null); if (info?.expires && info.expires !== before) renewed++; }
    // certbot renew ne renouvelle qu'à < 30 j ; un certificat absent ou toujours proche de l'expiration -> nouvelle demande
    const still = await many(`SELECT * FROM domains WHERE id = ANY($1) AND (ssl_info IS NULL OR (ssl_info->>'expires')::timestamptz < now() + ($2 || ' days')::interval)`, [ds.map((d) => d.id), String(Math.min(days, 25))]);
    if (still.length) await applyServer(sid, { ssl: true }).catch(() => {});
    sysLog('server', `SSL ${s.name} : vérification de ${ds.length} domaine(s), ${renewed} renouvelé(s)${still.length ? `, ${still.length} re-demandé(s)` : ''}`, { meta: { out: (r.stdout || r.stderr || '').slice(-300) } });
  }
  return { checked: rows.length, servers: byServer.size };
}
/** Toutes les 15 min (main) : domaines SSL en erreur / en attente retentés — le helper n'appelle certbot que si le défi est joignable (pas de quota Let's Encrypt gaspillé) */
export async function retryFailedSsl() {
  const rows = await many(`SELECT d.server_id, count(*)::int AS n FROM domains d JOIN servers s ON s.id = d.server_id WHERE d.status='approved' AND d.ssl_enabled AND d.ssl_status IN ('error','pending') AND s.enabled GROUP BY d.server_id`);
  for (const r of rows) {
    try { const res = await applyServer(r.server_id, { ssl: true }); const fixed = await many(`SELECT name FROM domains WHERE server_id=$1 AND ssl_enabled AND ssl_status='ok'`, [r.server_id]); sysLog('server', `SSL : nouvel essai automatique sur le serveur #${r.server_id} (${r.n} domaine(s) en attente)`, { meta: { ok: fixed.map((x) => x.name), out: res.output } }); }
    catch (e) { sysLog('server', `SSL : nouvel essai automatique serveur #${r.server_id} : ${e.message}`, { level: 'warn' }); }
  }
  return rows.length;
}
/**
 * Configuration nginx des serveurs ré-appliquée automatiquement (sans certbot) : à chaque nouvelle version du panel sur un serveur
 * (helper mis à jour → blocs proxy / ACME / HTTPS forcé régénérés) — plus rien à cliquer après une mise à jour.
 */
export async function ensureServerConfigs() {
  const servers = await many(`SELECT s.id, s.name, s.stats FROM servers s WHERE s.enabled AND EXISTS (SELECT 1 FROM domains d WHERE d.server_id = s.id AND d.status='approved')`);
  let applied = 0;
  for (const s of servers) {
    const live = await redis.hgetall(`server:${s.id}:stats`).catch(() => null);
    const ver = String(live?.version || s.stats?.version || '?');
    if (s.id !== config.serverId && !(live?.ts && Date.now() - Number(live.ts) < 90000)) continue; // edge hors ligne
    const key = `domains:applied:${s.id}:${ver}:${config.version}`;
    if (await redis.get(key).catch(() => null)) continue;
    try { const r = await applyServer(s.id, { ssl: false }); await redis.set(key, '1', 'EX', 7 * 86400); applied++; sysLog('server', `Configuration des domaines ré-appliquée sur ${s.name} (v${ver})`, { meta: { out: r.output } }); }
    catch (e) { sysLog('server', `Configuration des domaines sur ${s.name} : ${e.message}`, { level: 'warn' }); }
  }
  return applied;
}
export function startSslRenewal() {
  const cfg = () => ensureServerConfigs().catch(() => {});
  setTimeout(cfg, 90_000).unref();
  setInterval(cfg, 10 * 60_000).unref();
  const retry = () => retryFailedSsl().catch(() => {});
  setTimeout(retry, 5 * 60_000).unref();
  setInterval(retry, 15 * 60_000).unref();
  const run = () => renewExpiring().catch((e) => sysLog('server', `Renouvellement SSL : ${e.message}`, { level: 'error' }));
  setTimeout(run, 3 * 60_000).unref();
  setInterval(run, 24 * 3600 * 1000).unref();
}
