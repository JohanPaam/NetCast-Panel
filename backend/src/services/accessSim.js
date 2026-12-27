// « Simuler sur l'historique » (3.23.0) : quelles connexions des 7 derniers jours seraient refusées avec les bases et les règles d'AUJOURD'HUI ?
// Lecture seule : aucune connexion n'est coupée, aucune line n'est modifiée (le verrou ISP n'est pas écrit).
import { many } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { lookupIp } from '../lib/geoip.js';
import { accessDecision } from '../lib/accessRules.js';
import { refreshSecurityLists, ipInCidr } from '../plugins/security.js';
import { allowlisted } from './lineAuth.js';

const MAX_GROUPS = 100000, MAX_ROWS = 2000;
const LABEL = { 'ISP blocked': 'ISP / ASN bloqué', 'VPN blocked': 'VPN bloqué', 'Datacenter blocked': 'Hébergeur bloqué', 'User-Agent blocked': 'User-agent bloqué', 'User-Agent not allowed': 'User-agent non autorisé pour cette line',
  'IP not allowed': 'IP hors de la liste de la line', 'Country not allowed': 'Pays non autorisé pour cette line', 'ISP lock': 'Verrou ISP de la line' };
export async function simulateHistory(days = 7) {
  const L = await refreshSecurityLists(true);
  const groups = await many(`SELECT line_id, host(ip::inet) AS ip, user_agent AS ua, count(*)::int AS n, max(started_at) AS last
                               FROM line_activity WHERE started_at > now() - ($1 || ' days')::interval AND ip IS NOT NULL AND line_id IS NOT NULL
                              GROUP BY line_id, ip, user_agent ORDER BY count(*) DESC LIMIT ${MAX_GROUPS + 1}`, [String(days)]);
  const truncated = groups.length > MAX_GROUPS; if (truncated) groups.length = MAX_GROUPS;
  const ids = [...new Set(groups.map((g) => g.line_id))];
  const lines = new Map((ids.length ? await many('SELECT * FROM lines WHERE id = ANY($1)', [ids]) : []).map((l) => [l.id, l]));
  const blockVpn = getSetting('block_vpn_asn', true) !== false, blockDatacenter = getSetting('block_datacenter_asn', true) !== false;
  const geoCache = new Map(); const out = new Map(); let connections = 0, refused = 0, i = 0; const refusedLines = new Set();
  for (const g of groups) {
    if (++i % 2000 === 0) await new Promise((r) => setImmediate(r)); // ne bloque pas les lecteurs pendant le calcul
    connections += g.n; const line = lines.get(g.line_id); if (!line) continue;
    let geo = geoCache.get(g.ip); if (!geo) { geo = lookupIp(g.ip); geoCache.set(g.ip, geo); }
    const d = accessDecision(line, { status: 'Active', ip: g.ip, ua: g.ua || '', geo, allowed: allowlisted(g.ip, geo), inCidr: ipInCidr, lists: L, blockVpn, blockDatacenter });
    if (d.ok) continue;
    refused += g.n; refusedLines.add(line.id);
    const reason = LABEL[d.reason] || d.reason; const key = `${line.id}|${g.ip}|${reason}|${d.rule || ''}`;
    const r = out.get(key) || { line: line.username, line_id: line.id, ip: g.ip, country: geo.country, asn: geo.asn, isp: geo.isp, asn_source: geo.asn_source || null, reason, rule: d.rule || null, n: 0, last: g.last };
    r.n += g.n; if (g.last > r.last) r.last = g.last; out.set(key, r);
  }
  const rows = [...out.values()].sort((a, b) => b.n - a.n);
  return { days, connections, refused, refused_lines: refusedLines.size, lines: lines.size, truncated, more: Math.max(0, rows.length - MAX_ROWS), rows: rows.slice(0, MAX_ROWS) };
}
