// Outil « Tester une IP » (3.22.0) : ce que CE serveur sait de l'adresse (pays, ASN, opérateur, base utilisée) et ce qu'il déciderait.
// Exécuté sur le serveur choisi (main, ou edge par commande Redis) : c'est le serveur qui sert le flux qui applique les règles.
import net from 'node:net';
import { config } from '../config.js';
import { one } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { lookupIp, geoipStatus } from '../lib/geoip.js';
import { accessDecision, ispDecision, ispRuleFor, hasAsnRule, geoProblems } from '../lib/accessRules.js';
import { refreshSecurityLists, ipInCidr } from '../plugins/security.js';
import { allowlisted, lineStatus } from './lineAuth.js';

export async function ipTest({ ip, line: username }) {
  ip = String(ip || '').trim().replace(/^::ffff:/i, '');
  if (!net.isIP(ip)) throw new Error('Adresse IP invalide');
  const L = await refreshSecurityLists(true);
  const geo = lookupIp(ip); const allowed = allowlisted(ip, geo);
  const name = String(username || '').trim();
  const line = name ? await one('SELECT * FROM lines WHERE username=$1', [name]) : null;
  // sans line : seules les règles « Toutes les lines » décident ; la règle « Lines normales » qui s'appliquerait est donnée à part
  const d = line
    ? accessDecision(line, { status: lineStatus(line), ip, ua: '', geo, allowed, inCidr: ipInCidr, lists: { ...L, uas: [] }, blockVpn: getSetting('block_vpn_asn', true) !== false, blockDatacenter: getSetting('block_datacenter_asn', true) !== false })
    : { ...ispDecision(null, geo, allowed, L), ...(!allowed && !geo.asn && geo.asn_unknown && (hasAsnRule(L.ispsAll) || hasAsnRule(L.isps)) ? { asn_unknown: true } : {}) };
  const bases = geoipStatus();
  return {
    server_id: config.serverId, version: config.version, ip, country: geo.country, asn: geo.asn, isp: geo.isp, asn_source: geo.asn_source || null, vpn: geo.vpn, datacenter: geo.datacenter,
    bases, problems: geoProblems(bases),
    line: line ? line.username : null, line_missing: !!name && !line,
    verdict: !d.ok ? 'blocked' : d.allowlisted ? 'allowlisted' : d.asn_unknown ? 'asn_unknown' : 'allowed',
    reason: d.reason || null, rule: d.rule || null, scope: d.scope || null,
    normal_rule: !line && d.ok && !allowed ? ispRuleFor(L.isps, geo) : null,
    rules: { all: L.ispsAll.length, normal: L.isps.length },
  };
}
