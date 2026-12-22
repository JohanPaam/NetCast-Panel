// Tableau de capacité (3.19.0). Pics lus dans server_stats (une mesure par minute, conservée server_stats_retention_days jours,
// 30 par défaut) : pas de table de résumé à côté. 9 requêtes sur l'historique, gardées 5 minutes en mémoire.
import { many, one } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { capacityState } from '../lib/alertRules.js';

let peaksCache = { at: 0, data: null };
async function loadPeaks() {
  if (peaksCache.data && Date.now() - peaksCache.at < 5 * 60e3) return peaksCache.data;
  const by = {};
  for (const [label, days] of [['24h', 1], ['7d', 7], ['30d', 30]]) for (const [m, col] of [['clients', 'clients'], ['net', 'net_out_bps'], ['cpu', 'cpu']]) {
    const rows = await many(`SELECT DISTINCT ON (server_id) server_id, ${col} AS v, created_at AS at FROM server_stats WHERE created_at > now() - interval '${days} days' ORDER BY server_id, ${col} DESC, created_at DESC`);
    for (const r of rows) ((by[r.server_id] ||= {})[label] ||= {})[m] = { v: Number(r.v), at: r.at };
  }
  const since = (await one('SELECT min(created_at) AS at FROM server_stats'))?.at || null;
  peaksCache = { at: Date.now(), data: { by, since } }; return peaksCache.data;
}

export async function capacityReport() {
  const servers = await many('SELECT id, name, type, enabled, max_clients, max_bandwidth_mbps FROM servers ORDER BY id');
  const pipe = redis.pipeline(); for (const s of servers) pipe.hgetall(`server:${s.id}:stats`);
  const res = servers.length ? await pipe.exec() : []; const peaks = await loadPeaks(); const nearPct = Number(getSetting('alerts_limit_pct', 85)) || 85;
  const total = { servers: servers.length, online: 0, unlimited: 0, clients: 0, net_out_bps: 0, streams_running: 0, margin_clients: null, margin_mbps: null };
  const rows = servers.map((s, i) => {
    const st = res[i]?.[1] || {}; const online = !!(st.ts && Date.now() - Number(st.ts) < 90000);
    const now = online ? { clients: Number(st.clients) || 0, net_out_bps: Number(st.net_out_bps) || 0, cpu: Number(st.cpu) || 0, streams_running: Number(st.streams_running) || 0 } : null;
    const cap = capacityState(s, now || {}, nearPct);
    if (online) { total.online++; total.clients += now.clients; total.net_out_bps += now.net_out_bps; total.streams_running += now.streams_running; }
    if (online && s.enabled) { // marge du parc : serveurs en service et dotés d'une limite ; rien n'est inventé pour les autres
      if (cap.margin_clients != null) total.margin_clients = (total.margin_clients || 0) + cap.margin_clients;
      if (cap.margin_mbps != null) total.margin_mbps = (total.margin_mbps || 0) + cap.margin_mbps;
      if (cap.state === 'none') total.unlimited++;
    }
    return { id: s.id, name: s.name, type: s.type, enabled: s.enabled, online, max_clients: s.max_clients, max_bandwidth_mbps: s.max_bandwidth_mbps, now,
      state: !s.enabled ? 'disabled' : !online ? 'offline' : cap.state, ratio: online ? cap.ratio : null, margin_clients: online ? cap.margin_clients : null, margin_mbps: online ? cap.margin_mbps : null, peaks: peaks.by[s.id] || null };
  });
  return { near_pct: nearPct, retention_days: Number(getSetting('server_stats_retention_days', 30)) || 30, history_since: peaks.since, servers: rows, total };
}
