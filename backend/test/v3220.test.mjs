// 3.22.0 — règles d'accès : ASN / ISP bloqués, user-agents en deux modes, et présence du contrôle sur chaque chemin de lecture.
// Toutes les adresses sont des adresses de documentation (RFC 5737 / 3849), les ASN sont des numéros réservés (RFC 5398).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normIspPattern, normAllowValue, uaRuleMatches, uaBlockedBy, cleanUaRule, ispRuleFor, ispDecision, accessDecision, geoProblems, baseAgeDays } from '../src/lib/accessRules.js';

const inCidr = (ip, c) => ip === c;
const L = { uas: [], isps: ['AS64500'], ispsAll: ['AS64496'] };
const ctx = (over = {}) => ({ status: 'Active', ip: '192.0.2.10', ua: 'Lecteur/1.0', geo: { country: 'FR', asn: 64496, isp: 'Hébergeur Exemple' }, allowed: false, inCidr, lists: L, ...over });
const line = (over = {}) => ({ id: 1, username: 'l', ...over });

test('motif ISP / ASN : nettoyé à l\'enregistrement', () => {
  for (const v of ['as64496', 'AS 64496', ' 64496 ', 'As64496', 'AS064496', '64496']) assert.equal(normIspPattern(v), 'AS64496', v);
  assert.equal(normIspPattern('  Hébergeur   Exemple '), 'Hébergeur Exemple');
  assert.equal(normIspPattern('AS64496 Exemple'), 'AS64496 Exemple'); // un nom qui commence par AS… reste un nom
  assert.equal(normIspPattern(''), ''); assert.equal(normIspPattern(null), '');
  assert.equal(normAllowValue(' as 64496 '), 'AS64496'); assert.equal(normAllowValue('192.0.2.0/24'), '192.0.2.0/24'); assert.equal(normAllowValue('64496'), '64496');
});

test('ASN bloqué « Toutes les lines » : bloque une line normale, un restreamer et une line avec contournement ISP', () => {
  for (const l of [line(), line({ is_restreamer: true }), line({ blocked_isps_bypass: true }), line({ allow_datacenter: true, allow_vpn: true })]) {
    const d = accessDecision(l, ctx());
    assert.equal(d.ok, false); assert.equal(d.reason, 'ISP blocked'); assert.equal(d.rule, 'AS64496'); assert.equal(d.scope, 'all');
  }
});
test('ASN bloqué mais en liste d\'autorisation : accepté', () => {
  const d = accessDecision(line(), ctx({ allowed: true }));
  assert.equal(d.ok, true); assert.equal(d.allowlisted, true);
});
test('règle « Lines normales » : le restreamer et le contournement ISP passent, la line normale non', () => {
  const geo = { country: 'FR', asn: 64500, isp: 'Autre' };
  assert.equal(accessDecision(line(), ctx({ geo })).reason, 'ISP blocked');
  assert.equal(accessDecision(line(), ctx({ geo })).scope, 'normal');
  assert.equal(accessDecision(line({ is_restreamer: true }), ctx({ geo })).ok, true);
  assert.equal(accessDecision(line({ blocked_isps_bypass: true }), ctx({ geo })).ok, true);
});
test('motif mal saisi déjà en base : la règle s\'applique quand même', () => {
  for (const p of ['as64496', 'AS 64496', ' 64496 ']) assert.equal(accessDecision(line(), ctx({ lists: { ...L, ispsAll: [p] } })).ok, false, p);
  assert.equal(ispRuleFor(['hébergeur exemple'], { isp: 'HÉBERGEUR EXEMPLE SAS' }), 'hébergeur exemple'); // nom d'opérateur : « contient », casse ignorée
  assert.equal(ispRuleFor(['AS6449'], { asn: 64496, isp: 'X' }), null); // un ASN ne correspond jamais par morceau
});
test('ASN inconnu : accepté comme avant, mais signalé quand des règles ASN existent', () => {
  const geo = { country: 'NL', asn: null, isp: null, asn_unknown: true };
  const d = accessDecision(line(), ctx({ geo })); assert.equal(d.ok, true); assert.equal(d.asn_unknown, true);
  assert.equal(accessDecision(line(), ctx({ geo, lists: { uas: [], isps: ['Nom seul'], ispsAll: [] } })).asn_unknown, undefined); // aucune règle ASN : rien à signaler
  assert.equal(accessDecision(line(), ctx({ geo: { country: null, asn: null } })).asn_unknown, undefined); // adresse privée : pas de recherche
  assert.equal(ispDecision(null, geo, false, L).ok, true);
});
test('règle ISP sans line (segments, playlists, API) : seule la portée « Toutes les lines » compte', () => {
  assert.equal(ispDecision(null, { asn: 64496 }, false, L).ok, false);
  assert.equal(ispDecision(null, { asn: 64500 }, false, L).ok, true);
  assert.equal(ispDecision(null, { asn: 64496 }, true, L).ok, true);
});
test('les autres règles gardent leur ordre et leur effet', () => {
  assert.equal(accessDecision(line(), ctx({ status: 'Expired' })).reason, 'Expired');
  assert.equal(accessDecision(line({ allowed_ips: ['198.51.100.1'] }), ctx()).reason, 'IP not allowed');
  assert.equal(accessDecision(line({ forced_country: 'BE' }), ctx()).reason, 'Country not allowed');
  const free = { country: 'FR', asn: 64511, isp: 'Libre' };
  assert.equal(accessDecision(line({ is_isplock: true, isp_lock_asn: 'AS64510' }), ctx({ geo: free })).reason, 'ISP lock');
  assert.equal(accessDecision(line({ is_isplock: true }), ctx({ geo: free })).setIspLock, 'AS64511');
  assert.equal(accessDecision(line(), ctx({ geo: { ...free, vpn: true, datacenter: true } })).reason, 'VPN blocked');
  assert.equal(accessDecision(line({ allow_vpn: true }), ctx({ geo: { ...free, vpn: true, datacenter: true } })).ok, true);
  assert.equal(accessDecision(line(), ctx({ geo: { ...free, datacenter: true } })).reason, 'Datacenter blocked');
  assert.equal(accessDecision(line(), ctx({ geo: { ...free, datacenter: true }, blockDatacenter: false })).ok, true);
  assert.equal(accessDecision(line({ allowed_user_agents: ['vlc'] }), ctx({ geo: free, ua: 'Autre' })).reason, 'User-Agent not allowed');
});

test('user-agent bloqué : mode « Contient » et mode « Exactement »', () => {
  const c = { pattern: 'Lavf', mode: 'contains' }, e = { pattern: 'VLC', mode: 'exact' };
  assert.equal(uaRuleMatches(c, 'Lavf/60.3.100'), true);
  assert.equal(uaRuleMatches(c, 'lavf/60'), true); // casse ignorée
  assert.equal(uaRuleMatches(c, 'Lecteur'), false);
  assert.equal(uaRuleMatches(e, 'VLC/3.0.20'), false);
  assert.equal(uaRuleMatches(e, 'VLC'), true);
  assert.equal(uaRuleMatches(e, '  vlc  '), true); // casse et espaces de début / fin ignorés
  assert.equal(uaRuleMatches({ pattern: '  VLC ', mode: 'exact' }, 'vlc'), true);
  assert.equal(uaRuleMatches({ pattern: 'VLC' }, 'VLC/3.0.20'), true); // règle d'avant la mise à jour (sans mode) : « Contient »
  assert.equal(uaRuleMatches({ pattern: '', mode: 'contains' }, 'x'), false); assert.equal(uaRuleMatches(c, ''), false);
  assert.deepEqual(cleanUaRule({ pattern: ' Lavf ', mode: 'nimporte' }), { pattern: 'Lavf', mode: 'contains' });
  assert.equal(uaBlockedBy([e, c], 'Lavf/60')?.pattern, 'Lavf'); assert.equal(uaBlockedBy([e, c], 'VLC/3'), null);
  const lists = { uas: [c, e], isps: [], ispsAll: [] }; const geo = { country: 'FR', asn: 64511 };
  assert.equal(accessDecision(line(), ctx({ lists, geo, ua: 'Lavf/60' })).reason, 'User-Agent blocked');
  assert.equal(accessDecision(line({ bypass_ua: true }), ctx({ lists, geo, ua: 'Lavf/60' })).ok, true); // contournement de la line
  assert.equal(accessDecision(line(), ctx({ lists, geo, ua: 'VLC/3.0.20' })).ok, true);
});

test('état des bases : absente ou trop ancienne = signalé', () => {
  const now = Date.parse('2026-12-27');
  assert.equal(baseAgeDays('2026-12-17', now), 10); assert.equal(baseAgeDays('', now), null);
  assert.deepEqual(geoProblems({ asn: 'x', asn2: 'y', country: 'z', asn_date: '2026-12-01' }, now), []);
  assert.match(geoProblems({ asn: null, country: 'z' }, now)[0], /base ASN absente/);
  assert.match(geoProblems({ asn: 'x', asn2: 'y', country: 'z', asn_date: '2026-06-04' }, now)[0], /ancienne/);
  assert.match(geoProblems({ asn: 'x', asn2: null, country: 'z', asn_date: '2026-12-01' }, now)[0], /complément absente/);
  assert.equal(geoProblems(null, now).length, 1);
});

// ---------- le contrôle est bien appelé sur chaque chemin de lecture ----------
const src = (f) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
/** corps d'une route : du texte de départ jusqu'à la route suivante */
const body = (s, start) => { const i = s.indexOf(start); assert.ok(i >= 0, `route introuvable : ${start}`); const rest = s.slice(i + start.length); const j = rest.search(/\n  app\.(get|post)\(|\n  \/\/ -{5,}/); return rest.slice(0, j < 0 ? 4000 : j); };
test('chaque chemin de lecture et d\'API d\'une line passe par le contrôle d\'accès', () => {
  const pb = src('xtream/playback.js'), api = src('xtream/playerApi.js'), st = src('xtream/stalker.js'), cp = src('routes/clientPlayer.js'), la = src('services/lineAuth.js');
  const full = /checkLineAccess\(line, req\)/, glob = /globalBlock\(req/;
  assert.match(body(pb, 'async function authLine('), full, 'films, séries');
  assert.match(body(pb, 'async function playLive('), full, 'direct .ts / .m3u8, redirection vers un edge, lien à jeton');
  assert.match(body(pb, "app.get('/play/token.php'"), glob, 'émission d\'un jeton');
  assert.match(body(pb, "app.get('/play/:token/hls/:id/:seg'"), glob, 'segments HLS d\'un lien à jeton');
  assert.match(body(pb, "app.get('/hls/:username/:password/:id/:seg'"), glob, 'segments HLS');
  assert.match(body(pb, "app.get('/timeshift/:username/:password/:duration/:start/seg/:seg'"), glob, 'segments du replay');
  assert.match(body(pb, 'const timeshiftInner = async'), full, 'replay');
  assert.match(pb, /relayBlocked\(/, 'relais .ts : contrôle répété pendant la lecture');
  assert.match(body(api, 'const handler = async'), /checkLineAccess\(line, req\)[\s\S]{0,400}ISP blocked/, 'API des applications');
  assert.match(body(api, 'const legacyHandler = async'), glob, 'ancienne API');
  assert.match(body(api, "app.get('/get.php'"), glob, 'playlist M3U');
  assert.match(body(api, "app.get('/xmltv.php'"), glob, 'EPG');
  assert.match(st, /checkLineAccess\(line, req\)/, 'portail MAC');
  assert.match(body(cp, 'async function playGuard('), full, 'lecteur web : chaque requête de lecture');
  assert.match(src('routes/clientPortal.js'), /globalBlock\(req/, 'espace client');
  // le contrôle lui-même s'appuie sur la fonction pure testée plus haut, et sur les listes rechargées dans tous les processus
  assert.match(la, /accessDecision\(line, \{/); assert.match(la, /export function globalBlock\(/);
  assert.match(src('server.js'), /'security:changed'/); assert.match(src('plugins/security.js'), /publish\('security:changed'/);
});
