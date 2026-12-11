// Détection de restream (3.1) : classe les lines dont l'activité récente ressemble à de la redistribution.
// Ne bloque rien : les règles qui refusent une connexion sont dans lineAuth.js (Sécurité → Règles). Ici on lit line_activity.
import { many } from '../db/pool.js';
import { lookupIp } from '../lib/geoip.js';

/** Note 0-100 + raisons lisibles. r : { ips, countries, uas, streams, watch_s, max_connections, dc }, hours : fenêtre analysée */
export function restreamScore(r, hours) {
  const reasons = []; let score = 0;
  const add = (pts, txt) => { score += pts; reasons.push(txt); };
  const max = Math.max(1, Number(r.max_connections) || 1);
  if (r.dc > 0) add(40, `${r.dc} IP d'hébergeur / VPN`);
  if (r.ips > Math.max(3, max * 3)) add(25, `${r.ips} IP différentes pour ${max} connexion(s) autorisée(s)`);
  if (r.countries >= 2) add(20, `${r.countries} pays`);
  // plus d'heures regardées que le temps écoulé × connexions autorisées n'est possible qu'en contournant la limite ; 85 % = lecture quasi continue
  const ratio = Number(r.watch_s) / (hours * 3600 * max);
  if (ratio >= 0.85) add(20, `lecture quasi continue (${Math.round(Number(r.watch_s) / 3600)} h sur ${hours} h)`);
  if (r.streams > 30) add(10, `${r.streams} chaînes différentes`);
  if (r.uas >= 4) add(10, `${r.uas} lecteurs (user-agents) différents`);
  return { score: Math.min(100, score), reasons };
}

export async function restreamSuspects({ hours = 24, min = 20, restreamers = false } = {}) {
  hours = Math.max(1, Math.min(168, Number(hours) || 24));
  const rows = await many(
    `SELECT l.id, l.username, l.line_type, l.mac_address, l.max_connections, l.enabled, l.admin_enabled, l.is_restreamer, u.username AS owner_name,
            count(*)::int AS sessions, count(DISTINCT a.ip)::int AS ips, count(DISTINCT a.country)::int AS countries, count(DISTINCT a.user_agent)::int AS uas,
            (count(DISTINCT a.stream_id) FILTER (WHERE a.stream_type = 'live'))::int AS streams,
            coalesce(sum(EXTRACT(EPOCH FROM (coalesce(a.ended_at, now()) - a.started_at))), 0)::float AS watch_s, coalesce(sum(a.bytes_sent), 0)::float AS bytes,
            (array_agg(DISTINCT host(a.ip)))[1:40] AS ip_list, array_remove(array_agg(DISTINCT a.country), NULL) AS country_list, (array_remove(array_agg(DISTINCT a.isp), NULL))[1:8] AS isp_list,
            max(a.started_at) AS last_at
       FROM line_activity a JOIN lines l ON l.id = a.line_id LEFT JOIN users u ON u.id = l.owner_id
      WHERE a.started_at > now() - ($1 || ' hours')::interval ${restreamers ? '' : 'AND NOT l.is_restreamer'}
      GROUP BY l.id, u.username
     HAVING count(DISTINCT a.ip) >= 2 OR count(*) >= 20
      ORDER BY count(DISTINCT a.ip) DESC LIMIT 2000`, [String(hours)]);
  const out = [];
  for (const r of rows) {
    r.dc_ips = (r.ip_list || []).filter((ip) => { try { return lookupIp(ip).datacenter; } catch { return false; } });
    r.dc = r.dc_ips.length;
    Object.assign(r, restreamScore(r, hours));
    if (r.score >= min) out.push(r);
  }
  return { hours, rows: out.sort((a, b) => b.score - a.score || b.ips - a.ips).slice(0, 300) };
}

// ---- Vol de VOD (3.3) : aspiration du catalogue (beaucoup de titres ouverts, outils de téléchargement) ----
const DL_TOOLS = /curl|wget|python|aria2|ffmpeg|lavf|go-http|libwww|okhttp|java\//i;
/** r : { titles, sessions, short, dc, tools }, hours : fenêtre. Le nombre de titres est ramené à 24 h. */
export function vodTheftScore(r, hours) {
  const reasons = []; let score = 0;
  const add = (pts, txt) => { score += pts; reasons.push(txt); };
  const perDay = r.titles / Math.max(1, hours / 24);
  if (perDay >= 20) add(50, `${r.titles} films / épisodes différents ouverts (${Math.round(perDay)} par 24 h)`);
  else if (perDay >= 10) add(30, `${r.titles} films / épisodes différents ouverts (${Math.round(perDay)} par 24 h)`);
  if (r.tools > 0) add(25, `outil de téléchargement détecté (${r.tools} session(s))`);
  if (r.dc > 0) add(25, `${r.dc} IP d'hébergeur / VPN`);
  if (r.sessions >= 10 && r.short / r.sessions >= 0.5) add(15, `${r.short} lectures de moins de 3 minutes sur ${r.sessions}`);
  return { score: Math.min(100, score), reasons };
}
export async function vodTheftSuspects({ hours = 24, min = 20 } = {}) {
  hours = Math.max(1, Math.min(168, Number(hours) || 24));
  const rows = await many(
    `SELECT l.id, l.username, l.line_type, l.mac_address, l.max_connections, l.enabled, l.admin_enabled, l.is_restreamer, u.username AS owner_name,
            count(*)::int AS sessions, count(DISTINCT (a.stream_type, a.stream_id))::int AS titles, count(DISTINCT a.ip)::int AS ips,
            (count(*) FILTER (WHERE a.ended_at IS NOT NULL AND a.ended_at - a.started_at < interval '3 minutes'))::int AS short,
            coalesce(sum(EXTRACT(EPOCH FROM (coalesce(a.ended_at, now()) - a.started_at))), 0)::float AS watch_s,
            (array_agg(DISTINCT host(a.ip)))[1:40] AS ip_list, array_remove(array_agg(DISTINCT a.country), NULL) AS country_list, (array_remove(array_agg(DISTINCT a.isp), NULL))[1:8] AS isp_list,
            (array_remove(array_agg(DISTINCT a.user_agent), NULL))[1:12] AS ua_list, array_agg(a.user_agent) AS uas_all, max(a.started_at) AS last_at
       FROM line_activity a JOIN lines l ON l.id = a.line_id LEFT JOIN users u ON u.id = l.owner_id
      WHERE a.started_at > now() - ($1 || ' hours')::interval AND a.stream_type IN ('movie', 'series')
      GROUP BY l.id, u.username HAVING count(*) >= 5 ORDER BY count(DISTINCT (a.stream_type, a.stream_id)) DESC LIMIT 2000`, [String(hours)]);
  const out = [];
  for (const r of rows) {
    r.dc_ips = (r.ip_list || []).filter((ip) => { try { return lookupIp(ip).datacenter; } catch { return false; } }); r.dc = r.dc_ips.length;
    r.tools = (r.uas_all || []).filter((ua) => ua && DL_TOOLS.test(ua)).length; delete r.uas_all;
    Object.assign(r, vodTheftScore(r, hours));
    if (r.score >= min) out.push(r);
  }
  return { hours, rows: out.sort((a, b) => b.score - a.score || b.titles - a.titles).slice(0, 300) };
}
