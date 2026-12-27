// Géolocalisation / ASN via bases MaxMind GeoLite2 (optionnelles).
// Sans base : country/isp = null, la détection VPN/datacenter est alors désactivée.
import fs from 'node:fs';
import maxmind from 'maxmind';
import { config } from '../config.js';
import { ip2asnLookup } from './ip2asn.js';

let asnReader = null;
let asn2Reader = null; // 3.22.0 — base ASN de complément (RouteViews + DB-IP) : interrogée quand la base principale ne connaît pas l'IP
let countryReader = null;
// 3.23.0 — troisième source : base « ip2asn » (fichier texte, chargé en mémoire par services/ip2asnBase.js)
let ip2asnTable = null; let ip2asnInfo = null;
export const IP2ASN_NAME = 'ip2asn (iptoasn.com)';
export function setIp2asn(table, meta) { ip2asnTable = table; ip2asnInfo = table ? meta : null; }
export const ip2asnMeta = () => ip2asnInfo;
/** Ordre d'interrogation des sources ASN : la première qui connaît l'adresse répond. Réglable (Sécurité → Paramètres). */
export const ASN_SOURCES = ['dbip', 'routeviews', 'ip2asn'];
let asnOrderList = ASN_SOURCES;
export function setAsnOrder(v) { const o = String(v || '').split(',').map((x) => x.trim()).filter((x) => ASN_SOURCES.includes(x)); asnOrderList = [...new Set([...o, ...ASN_SOURCES])]; }
export const asnOrder = () => asnOrderList;

// ASN de datacenters / VPN grand public — liste éditable, complétée par la table blocked_isps
export const DATACENTER_ASN_INFO = {
  16276: 'OVH', 24940: 'Hetzner Online', 14061: 'DigitalOcean', 16509: 'Amazon AWS', 15169: 'Google', 8075: 'Microsoft Azure',
  63949: 'Akamai / Linode', 20473: 'Vultr (The Constant Company)', 14618: 'Amazon AWS (EC2)', 45102: 'Alibaba Cloud', 36351: 'IBM Cloud / SoftLayer',
  12876: 'Scaleway (Online SAS)', 51167: 'Contabo', 197540: 'netcup', 60068: 'Datacamp / CDN77 (VPN)', 9009: 'M247 (VPN)', 212238: 'Datacamp (VPN)',
  62240: 'Clouvider', 49981: 'WorldStream', 46562: 'Performive / Total Server Solutions', 32780: 'Hosting Services Inc', 174: 'Cogent Communications',
  3223: 'Voxility', 199524: 'G-Core Labs', 202425: 'IP Volume (VPN)', 39351: '31173 Services (Mullvad VPN)', 42473: 'Anexia', 200130: 'DigitalOcean',
};
export const DATACENTER_ASN = new Set(Object.keys(DATACENTER_ASN_INFO).map(Number));
// Listes téléchargées (services/asnLists.js) : remplacent la liste intégrée dès le premier téléchargement réussi. null = liste intégrée.
const BUILTIN = new Map(Object.entries(DATACENTER_ASN_INFO).map(([k, v]) => [Number(k), v]));
let asnLists = { datacenter: BUILTIN, vpn: new Map(), builtin: true };
export function setAsnLists(l) { asnLists = l ? { datacenter: l.datacenter, vpn: l.vpn, builtin: false } : { datacenter: BUILTIN, vpn: new Map(), builtin: true }; }
export const asnListsInfo = () => asnLists;
/** 'vpn' | 'datacenter' | null — un ASN présent dans les deux listes compte comme VPN */
export const asnKind = (asn) => (asn == null ? null : asnLists.vpn.has(Number(asn)) ? 'vpn' : asnLists.datacenter.has(Number(asn)) ? 'datacenter' : null);

// Bases intégrées (aucune clé ni API) : DB-IP Lite (CC-BY 4.0) livrées par npm (@ip-location-db/*), mises à jour à chaque
// mise à jour du panel et par « Mettre à jour GeoIP » (Sécurité). Des bases MaxMind GeoLite2 déposées dans
// /var/lib/iptv-panel/geoip/ sont utilisées en priorité si présentes.
import { createRequire } from 'node:module';
const req = createRequire(import.meta.url);
function bundled(pkg, file) { try { return req.resolve(`${pkg}/${file}`); } catch { return null; } }
export let geoipSource = { asn: null, country: null, date: null, asn_date: null, asn2: null, asn2_date: null };
/** Date d'une base : celle du paquet npm (AAAAMMJJ dans son numéro de version), sinon celle du fichier déposé à la main */
const pkgDate = (pkg) => { try { const m = String(req(`${pkg}/package.json`).version || '').match(/(\d{4})(\d{2})(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; } catch { return null; } };
const fileDate = (p) => { try { return fs.statSync(p).mtime.toISOString().slice(0, 10); } catch { return null; } };
export async function initGeoIp() {
  asnReader = null; countryReader = null; asn2Reader = null; geoipSource = { asn: null, country: null, date: null, asn_date: null, asn2: null, asn2_date: null };
  const asnPath = fs.existsSync(config.geoipDb) ? config.geoipDb : bundled('@ip-location-db/dbip-asn-mmdb', 'dbip-asn.mmdb');
  const countryPath = fs.existsSync(config.geoipCountryDb) ? config.geoipCountryDb : bundled('@ip-location-db/dbip-country-mmdb', 'dbip-country.mmdb');
  // les deux bases (≈ 35 Mo) sont ouvertes en parallèle : gagne quelques centaines de ms au démarrage de chaque processus (principal + workers)
  const [a, c] = await Promise.all([asnPath ? maxmind.open(asnPath).catch(() => null) : null, countryPath ? maxmind.open(countryPath).catch(() => null) : null]);
  if (a) { asnReader = a; const own = !asnPath.includes('node_modules'); geoipSource.asn = own ? 'MaxMind GeoLite2' : 'DB-IP Lite (intégrée)'; geoipSource.asn_date = own ? fileDate(asnPath) : pkgDate('@ip-location-db/dbip-asn-mmdb'); }
  // 3.22.0 — la base DB-IP Lite laisse sans ASN environ 15 % des adresses dont elle connaît le pays (des plages entières d'hébergeurs) :
  // sans ASN, aucune règle ASN / ISP, VPN ou hébergeur ne s'applique. La base de complément est interrogée seulement pour ces adresses,
  // les autres gardent l'ASN de la base principale (les lines « ISP lock » ne changent donc pas d'ASN).
  const asn2Path = bundled('@ip-location-db/asn-mmdb', 'asn.mmdb');
  const a2 = asn2Path ? await maxmind.open(asn2Path).catch(() => null) : null;
  if (a2) { asn2Reader = a2; geoipSource.asn2 = 'RouteViews + DB-IP (intégrée)'; geoipSource.asn2_date = pkgDate('@ip-location-db/asn-mmdb'); }
  if (c) { countryReader = c; geoipSource.country = countryPath.includes('node_modules') ? 'DB-IP Lite (intégrée)' : 'MaxMind GeoLite2'; }
  try { const pj = req('@ip-location-db/dbip-country-mmdb/package.json'); const v = String(pj.version || ''); const m = v.match(/(\d{4})(\d{2})(\d{2})/); geoipSource.date = m ? `${m[1]}-${m[2]}-${m[3]}` : v; } catch {}
  return { asn: !!asnReader, country: !!countryReader, source: geoipSource };
}
export const geoipStatus = () => ({ ...geoipSource, asn: asnReader ? geoipSource.asn : null, asn2: asn2Reader ? geoipSource.asn2 : null, country: countryReader ? geoipSource.country : null,
  ip2asn: ip2asnInfo ? { sha256: ip2asnInfo.sha256, date: ip2asnInfo.date, v4: ip2asnInfo.v4, v6: ip2asnInfo.v6, source: ip2asnInfo.source, load_ms: ip2asnInfo.load_ms } : null, order: asnOrder() });

export function lookupIp(ip) {
  const out = { country: null, asn: null, isp: null, datacenter: false, vpn: false }; // datacenter = hébergeur OU VPN (statistiques, détection de restream) ; vpn = VPN connu
  ip = String(ip || '').replace(/^::ffff:/i, '');
  if (!ip || ip === '127.0.0.1' || ip === '::1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return out;
  try {
    let hit = null;
    for (const src of asnOrder()) {
      if (src === 'ip2asn') { const r = ip2asnLookup(ip2asnTable, ip); if (r) hit = { asn: r.asn, isp: r.name || null, from: IP2ASN_NAME }; }
      else { const rdr = src === 'dbip' ? asnReader : asn2Reader; const a = rdr ? rdr.get(ip) : null; if (a?.autonomous_system_number) hit = { asn: a.autonomous_system_number, isp: a.autonomous_system_organization ?? null, from: src === 'dbip' ? geoipSource.asn : geoipSource.asn2 }; }
      if (hit) break;
    }
    if (hit) {
      out.asn = hit.asn; out.asn_source = hit.from;
      out.isp = hit.isp;
      const kind = asnKind(out.asn); out.datacenter = !!kind; out.vpn = kind === 'vpn';
    } else out.asn_unknown = true; // adresse publique sans ASN : aucune source ne la connaît (le plus souvent une adresse non annoncée sur Internet)
    if (countryReader) {
      const c = countryReader.get(ip);
      out.country = c?.country?.iso_code ?? c?.country_code ?? null;   // GeoLite2 ou DB-IP Lite
    }
  } catch {}
  return out;
}
