// Géolocalisation / ASN via bases MaxMind GeoLite2 (optionnelles).
// Sans base : country/isp = null, la détection VPN/datacenter est alors désactivée.
import fs from 'node:fs';
import maxmind from 'maxmind';
import { config } from '../config.js';

let asnReader = null;
let countryReader = null;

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
export let geoipSource = { asn: null, country: null, date: null };
export async function initGeoIp() {
  asnReader = null; countryReader = null;
  const asnPath = fs.existsSync(config.geoipDb) ? config.geoipDb : bundled('@ip-location-db/dbip-asn-mmdb', 'dbip-asn.mmdb');
  const countryPath = fs.existsSync(config.geoipCountryDb) ? config.geoipCountryDb : bundled('@ip-location-db/dbip-country-mmdb', 'dbip-country.mmdb');
  // les deux bases (≈ 35 Mo) sont ouvertes en parallèle : gagne quelques centaines de ms au démarrage de chaque processus (principal + workers)
  const [a, c] = await Promise.all([asnPath ? maxmind.open(asnPath).catch(() => null) : null, countryPath ? maxmind.open(countryPath).catch(() => null) : null]);
  if (a) { asnReader = a; geoipSource.asn = asnPath.includes('node_modules') ? 'DB-IP Lite (intégrée)' : 'MaxMind GeoLite2'; }
  if (c) { countryReader = c; geoipSource.country = countryPath.includes('node_modules') ? 'DB-IP Lite (intégrée)' : 'MaxMind GeoLite2'; }
  try { const pj = req('@ip-location-db/dbip-country-mmdb/package.json'); const v = String(pj.version || ''); const m = v.match(/(\d{4})(\d{2})(\d{2})/); geoipSource.date = m ? `${m[1]}-${m[2]}-${m[3]}` : v; } catch {}
  return { asn: !!asnReader, country: !!countryReader, source: geoipSource };
}
export const geoipStatus = () => ({ asn: !!asnReader, country: !!countryReader, ...geoipSource });

export function lookupIp(ip) {
  const out = { country: null, asn: null, isp: null, datacenter: false, vpn: false }; // datacenter = hébergeur OU VPN (statistiques, détection de restream) ; vpn = VPN connu
  ip = String(ip || '').replace(/^::ffff:/i, '');
  if (!ip || ip === '127.0.0.1' || ip === '::1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return out;
  try {
    if (asnReader) {
      const a = asnReader.get(ip);
      if (a) {
        out.asn = a.autonomous_system_number ?? null;
        out.isp = a.autonomous_system_organization ?? null;
        const kind = asnKind(out.asn); out.datacenter = !!kind; out.vpn = kind === 'vpn';
      }
    }
    if (countryReader) {
      const c = countryReader.get(ip);
      out.country = c?.country?.iso_code ?? c?.country_code ?? null;   // GeoLite2 ou DB-IP Lite
    }
  } catch {}
  return out;
}
