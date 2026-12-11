// Listes d'ASN « datacenter » et « VPN » (3.12.0) : téléchargées depuis X4BNet/lists_vpn, rangées dans la table asn_lists (partagée avec les edges),
// rafraîchies toutes les 2 semaines par le principal. L'ASN d'une IP vient toujours de la base DB-IP / GeoLite2 (lib/geoip.js) ; ces listes disent
// seulement si cet ASN est un hébergeur ou un VPN. Tant qu'aucun téléchargement n'a réussi, la petite liste intégrée de geoip.js reste utilisée.
import { many, tx } from '../db/pool.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { setAsnLists } from '../lib/geoip.js';
import { config } from '../config.js';

export const ASN_LIST_URLS = {
  datacenter: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/refs/heads/main/input/datacenter/ASN.txt',
  vpn: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/refs/heads/main/input/vpn/ASN.txt',
};
export const ASN_LIST_DAYS = 14;

/** « AS16276 # OVH, FR » par ligne ; « -AS12360 # … » retire un ASN ; doublons : premier libellé gardé. Retourne Map(asn → libellé). */
export function parseAsnList(text) {
  const out = new Map(); const minus = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(-)?\s*AS(\d{1,10})\b\s*(?:#\s*(.*))?$/i.exec(raw); if (!m) continue;
    const asn = Number(m[2]); if (!(asn > 0 && asn < 4294967296)) continue;
    if (m[1]) { minus.add(asn); continue; }
    if (!out.has(asn)) out.set(asn, String(m[3] || '').replace(/&amp;/g, '&').replace(/\s*\(https?:\/\/[^)]*\)/g, '').replace(/\s+/g, ' ').trim().slice(0, 120));
  }
  for (const a of minus) out.delete(a);
  return out;
}

/** Télécharge les deux listes et remplace la table. Une liste vide ou trop courte (réponse d'erreur) n'écrase jamais la précédente. */
export async function updateAsnLists() {
  const lists = {};
  for (const [kind, url] of Object.entries(ASN_LIST_URLS)) {
    const r = await fetch(url, { headers: { 'user-agent': 'panel-asn-lists' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`${kind} : HTTP ${r.status}`);
    const m = parseAsnList(await r.text());
    if (m.size < (kind === 'vpn' ? 5 : 100)) throw new Error(`${kind} : liste trop courte (${m.size} ASN), ancienne liste conservée`);
    lists[kind] = m;
  }
  await tx(async (c) => {
    await c.query('DELETE FROM asn_lists');
    for (const [kind, m] of Object.entries(lists)) { const rows = [...m]; await c.query('INSERT INTO asn_lists (kind, asn, name) SELECT $1, * FROM unnest($2::bigint[], $3::text[])', [kind, rows.map((x) => x[0]), rows.map((x) => x[1])]); }
  });
  await setSetting('asn_lists_updated_at', new Date().toISOString()); // change de valeur → chaque processus (et chaque edge) recharge la table
  sysLog('security', `Listes d'ASN mises à jour : ${lists.datacenter.size} datacenters, ${lists.vpn.size} VPN`);
  return { datacenter: lists.datacenter.size, vpn: lists.vpn.size };
}

/** Recharge la table en mémoire quand sa version a changé (appelé toutes les 15 s par chaque processus : une comparaison de chaîne, pas de requête) */
let loaded = null;
export async function syncAsnLists() {
  const v = String(getSetting('asn_lists_updated_at', '') || ''); if (v === loaded) return;
  const rows = await many('SELECT kind, asn, name FROM asn_lists');
  const dc = new Map(), vpn = new Map(); for (const r of rows) (r.kind === 'vpn' ? vpn : dc).set(Number(r.asn), r.name || '');
  setAsnLists(rows.length ? { datacenter: dc, vpn } : null); loaded = v;
}

/** Principal du main : téléchargement au premier démarrage, puis toutes les 2 semaines (vérifié toutes les 12 h) */
export function startAsnLists() {
  if (config.isEdge) return;
  const tick = async () => {
    const at = Date.parse(getSetting('asn_lists_updated_at', '') || '') || 0;
    if (Date.now() - at < ASN_LIST_DAYS * 86400e3) return;
    try { await updateAsnLists(); } catch (e) { sysLog('security', `Listes d'ASN : mise à jour impossible (${e.message}) — nouvelle tentative dans 12 h`, { level: 'warn' }); }
  };
  setTimeout(tick, 45_000).unref(); setInterval(tick, 12 * 3600e3).unref();
}
