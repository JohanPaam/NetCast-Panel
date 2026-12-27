// 3.23.0 — base ASN « ip2asn » : lecture d'un fichier non fiable, plafonds, refus, recherche ; user-agents autorisés d'une line en deux modes.
// Adresses de documentation (RFC 5737 / 3849) et ASN réservés (RFC 5398) uniquement. Les fichiers d'essai sont fabriqués ici, dans un dossier temporaire.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseIp2asnLine, readIp2asn, ip2asnLookup, ip4ToInt, ip6ToPair, IP2ASN_LIMITS, fileInDir, listDirFiles, DROP_NAMES } from '../src/lib/ip2asn.js';
import { allowedUaMatches, accessDecision } from '../src/lib/accessRules.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ip2asn-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ip = (n) => `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
/** n plages IPv4 de 256 adresses, triées, à partir de 1.0.0.0 ; une plage sur dix « non routée » */
const rows4 = (n) => Array.from({ length: n }, (_, i) => { const s = 0x01000000 + i * 256; return i % 10 === 9 ? `${ip(s)}\t${ip(s + 255)}\t0\tNone\tNot routed` : `${ip(s)}\t${ip(s + 255)}\t${64496 + (i % 16)}\tZZ\tOPERATEUR-${i % 16} - Exemple`; });
const rows6 = ['2001:db8::\t2001:db8:0:ffff:ffff:ffff:ffff:ffff\t64500\tZZ\tEXEMPLE-V6', '2001:db8:1::\t2001:db8:1:ffff:ffff:ffff:ffff:ffff\t0\tNone\tNot routed'];
const file = (name, lines, gz = true) => { const p = path.join(dir, name); const b = Buffer.from(lines.join('\n') + '\n'); fs.writeFileSync(p, gz ? zlib.gzipSync(b) : b); return p; };
const small = { ...IP2ASN_LIMITS, minV4: 100 };
const refused = async (files, opts, re) => { await assert.rejects(() => readIp2asn(files, opts), (e) => { assert.match(e.message, re); return true; }); };

test('une ligne : plage IPv4, plage IPv6, « non routée » ignorée, invalide refusée', () => {
  assert.deepEqual(parseIp2asnLine('192.0.2.0\t192.0.2.255\t64496\tZZ\tEXEMPLE - Opérateur'), { v: 4, s: ip4ToInt('192.0.2.0'), e: ip4ToInt('192.0.2.255'), asn: 64496, cc: 'ZZ', name: 'EXEMPLE - Opérateur' });
  assert.equal(parseIp2asnLine('2001:db8::\t2001:db8::ffff\t64500\tZZ\tX').v, 6);
  assert.deepEqual(parseIp2asnLine('192.0.2.0\t192.0.2.255\t0\tNone\tNot routed'), { skip: true });
  assert.deepEqual(parseIp2asnLine(''), { skip: true });
  for (const bad of ['192.0.2.0\t192.0.2.255', '192.0.2.300\t192.0.2.255\t1\tZZ\tx', '192.0.2.9\t192.0.2.1\t1\tZZ\tx', '192.0.2.0\t192.0.2.255\tAS1\tZZ\tx', '192.0.2.0\t192.0.2.255\t99999999999\tZZ\tx', 'bonjour', '../../etc/passwd\t1\t2\t3\t4', '192.0.2.0\t2001:db8::\t1\tZZ\tx'])
    assert.equal(parseIp2asnLine(bad), null, bad);
  assert.equal(parseIp2asnLine('192.0.2.0\t192.0.2.255\t64496\tZZ\tNom\u0007 piégé\u001b[31m').name, 'Nom  piégé [31m', 'caractères de contrôle retirés du nom');
});

test('adresses IPv6 : formes abrégées', () => {
  assert.deepEqual(ip6ToPair('2001:db8::1'), [0x20010db800000000n, 1n]);
  assert.deepEqual(ip6ToPair('::'), [0n, 0n]);
  assert.deepEqual(ip6ToPair('::ffff:192.0.2.1'), [0n, 0xffffc0000201n]);
  assert.equal(ip6ToPair('2001:db8::g'), null);
});

test('bon fichier (.tsv.gz et .tsv, IPv4 + IPv6) : accepté, recherche exacte aux bornes', async () => {
  const out = path.join(dir, 'norm.tsv.gz');
  const { table, stats } = await readIp2asn([file('v4.tsv.gz', rows4(500)), file('v6.tsv', rows6, false)], { limits: small, out });
  assert.equal(stats.v4, 450); assert.equal(stats.v6, 1); assert.equal(stats.skipped, 51); assert.equal(stats.invalid, 0);
  assert.deepEqual(ip2asnLookup(table, '1.0.0.0'), { asn: 64496, name: 'OPERATEUR-0 - Exemple' });
  assert.deepEqual(ip2asnLookup(table, '1.0.1.255'), { asn: 64497, name: 'OPERATEUR-1 - Exemple' });
  assert.equal(ip2asnLookup(table, '1.0.9.7'), null, 'plage non routée : inconnue');
  assert.equal(ip2asnLookup(table, '0.255.255.255'), null); assert.equal(ip2asnLookup(table, '9.9.9.9'), null);
  assert.equal(ip2asnLookup(table, '2001:db8::42').asn, 64500); assert.equal(ip2asnLookup(table, '2001:db8:1::1'), null);
  assert.equal(ip2asnLookup(table, 'pas-une-ip'), null); assert.equal(ip2asnLookup(null, '1.0.0.0'), null);
  // le fichier normalisé (celui distribué aux edges) redonne exactement la même base
  assert.match(stats.sha256, /^[0-9a-f]{64}$/);
  const again = await readIp2asn(out, { limits: small });
  assert.equal(again.stats.v4, 450); assert.equal(again.stats.v6, 1); assert.equal(again.stats.skipped, 0);
  assert.deepEqual(ip2asnLookup(again.table, '1.0.1.255'), { asn: 64497, name: 'OPERATEUR-1 - Exemple' });
});

test('lignes invalides : comptées et ignorées ; trop nombreuses : fichier refusé', async () => {
  const lines = rows4(500); lines.splice(10, 0, 'n\'importe quoi', '1.2.3.4\t1.2.3.1\t5\tZZ\tordre inversé', 'x'.repeat(5000));
  const { stats, table } = await readIp2asn(file('sale.tsv.gz', lines), { limits: small });
  assert.equal(stats.invalid, 3); assert.equal(stats.v4, 450);
  assert.equal(ip2asnLookup(table, '1.0.20.1').asn, 64496 + (20 % 16));
  const bad = rows4(500).map((l, i) => (i % 4 === 0 ? 'ligne abîmée' : l));
  await refused(file('abime.tsv.gz', bad), { limits: small }, /lignes invalides/);
});

test('plages dans le désordre ou qui se recouvrent : ignorées (la recherche resterait fausse)', async () => {
  const lines = rows4(300); lines.push('1.0.0.0\t1.0.0.255\t64510\tZZ\tDOUBLON');
  const { stats, table } = await readIp2asn(file('desordre.tsv.gz', lines), { limits: small });
  assert.equal(stats.invalid, 1); assert.equal(ip2asnLookup(table, '1.0.0.5').asn, 64496);
});

test('fichier tronqué, vide, trop petit, pas une base ip2asn : refusé avec la raison', async () => {
  const good = file('bon.tsv.gz', rows4(500)); const buf = fs.readFileSync(good);
  const cutFile = path.join(dir, 'coupe.tsv.gz'); fs.writeFileSync(cutFile, buf.subarray(0, Math.floor(buf.length / 2)));
  await refused(cutFile, { limits: small }, /tronqué ou illisible/);
  const junk = path.join(dir, 'faux.tsv.gz'); fs.writeFileSync(junk, Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.from('ceci n\'est pas du gzip')]));
  await refused(junk, { limits: small }, /tronqué ou illisible/);
  const empty = path.join(dir, 'vide.tsv'); fs.writeFileSync(empty, '');
  await refused(empty, { limits: small }, /vide/);
  await refused(file('court.tsv.gz', rows4(50)), { limits: small }, /seulement 45 plages IPv4/);
  await refused(file('autre.tsv', ['un fichier', 'qui n\'a rien à voir'], false), { limits: small }, /seulement 0 plages/);
  await refused(path.join(dir, 'absent.tsv.gz'), { limits: small }, /introuvable/);
  await refused(dir, { limits: small }, /introuvable/); // un dossier n'est pas un fichier
  // tronqué « proprement » (moitié des plages de la base en service) : refusé aussi
  await refused(file('moitie.tsv.gz', rows4(200)), { limits: small, prevRows: 450 }, /probablement tronqué/);
});

test('plafonds : taille du fichier, décompression, nombre de lignes', async () => {
  const f = file('gros.tsv.gz', rows4(500));
  await refused(f, { limits: { ...small, fileBytes: 100 } }, /trop gros/);
  await refused(f, { limits: { ...small, lines: 100 } }, /trop de lignes/);
  // « bombe » : 20 Mo de zéros compressés en quelques Ko
  const bomb = path.join(dir, 'bombe.tsv.gz'); fs.writeFileSync(bomb, zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024)));
  assert.ok(fs.statSync(bomb).size < 100000);
  await refused(bomb, { limits: { ...small, rawBytes: 1024 * 1024 } }, /une fois décompressé/);
  // une ligne interminable n'est jamais gardée en mémoire : comptée invalide, le reste est lu
  const long = rows4(500); long.splice(5, 0, 'A'.repeat(3 * 1024 * 1024));
  const { stats } = await readIp2asn(file('longue.tsv.gz', long), { limits: small });
  assert.equal(stats.v4, 450); assert.equal(stats.invalid, 1);
});

test('fichier refusé : le fichier de sortie n\'est pas laissé sur le disque', async () => {
  const out = path.join(dir, 'sortie.tsv.gz');
  await refused(file('court2.tsv.gz', rows4(50)), { limits: small, out }, /seulement/);
  assert.equal(fs.existsSync(out), false);
});

test('dossier geoip : seul un nom de fichier .tsv / .tsv.gz de ce dossier est accepté', async () => {
  const g = path.join(dir, 'geoip'); const geoFile = (n) => fileInDir(g, n); const listGeoFiles = () => listDirFiles(g); fs.mkdirSync(path.join(dir, 'geoip', 'sous'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'geoip', 'ip2asn-v4.tsv.gz'), 'x'); fs.writeFileSync(path.join(dir, 'secret.tsv'), 'x'); fs.writeFileSync(path.join(dir, 'geoip', 'sous', 'a.tsv'), 'x');
  assert.equal(geoFile('ip2asn-v4.tsv.gz'), path.join(dir, 'geoip', 'ip2asn-v4.tsv.gz'));
  for (const bad of ['../secret.tsv', '..\\secret.tsv', '/etc/passwd', 'sous/a.tsv', 'sous\\a.tsv', 'absent.tsv', 'ip2asn-v4.tsv.gz/..', '', null, 'fichier.txt', '.cache.tsv', 'a..tsv', 'C:\\x.tsv', 'sous'])
    assert.equal(geoFile(bad), null, String(bad));
  assert.deepEqual(listGeoFiles().map((f) => f.name), ['ip2asn-v4.tsv.gz'], 'ni sous-dossier ni autre extension');
  assert.ok(DROP_NAMES.includes('ip2asn-v4.tsv.gz') && DROP_NAMES.includes('ip2asn-combined.tsv'));
  if (process.platform !== 'win32') { fs.symlinkSync(path.join(dir, 'secret.tsv'), path.join(dir, 'geoip', 'lien.tsv')); assert.equal(geoFile('lien.tsv'), null, 'lien symbolique refusé'); }
});

test('ordre des sources ASN : réglable, toujours complet', async () => {
  const { asnOrder, setAsnOrder, ASN_SOURCES, setIp2asn, lookupIp, IP2ASN_NAME } = await import('../src/lib/geoip.js');
  assert.deepEqual(asnOrder(), ASN_SOURCES);
  setAsnOrder('ip2asn, inconnue ,dbip'); assert.deepEqual(asnOrder(), ['ip2asn', 'dbip', 'routeviews']);
  // sans les bases embarquées chargées, seule la base ip2asn répond, et « Tester une IP » dit laquelle
  const { table } = await readIp2asn(file('ordre.tsv.gz', rows4(500)), { limits: small });
  setIp2asn(table, { sha256: 'x', v4: 450, v6: 0 });
  const g = lookupIp('1.0.0.9'); assert.equal(g.asn, 64496); assert.equal(g.asn_source, IP2ASN_NAME); assert.equal(g.isp, 'OPERATEUR-0 - Exemple');
  assert.equal(lookupIp('1.0.9.9').asn_unknown, true);
  setIp2asn(null, null); assert.equal(lookupIp('1.0.0.9').asn, null);
  setAsnOrder('');
});

test('user-agents autorisés d\'une line : « contient » par défaut, « =texte » pour exactement', () => {
  assert.equal(allowedUaMatches('VLC', 'VLC/3.0.20 LibVLC'), true);
  assert.equal(allowedUaMatches('vlc', 'Lecteur VLC'), true, 'casse ignorée');
  assert.equal(allowedUaMatches('=VLC', 'VLC/3.0.20'), false);
  assert.equal(allowedUaMatches('=VLC', ' vlc '), true, 'exactement : casse et espaces autour ignorés');
  assert.equal(allowedUaMatches(' = MonApp/2 ', 'monapp/2'), true);
  assert.equal(allowedUaMatches('=', 'x'), false); assert.equal(allowedUaMatches('', 'x'), false);
  const ctx = (ua) => ({ status: 'Active', ip: '192.0.2.1', ua, geo: {}, allowed: false, inCidr: () => false, lists: { uas: [], isps: [], ispsAll: [] } });
  const line = { id: 1, allowed_user_agents: ['=MonApp/2', 'Kodi'] };
  assert.equal(accessDecision(line, ctx('MonApp/2')).ok, true);
  assert.equal(accessDecision(line, ctx('Kodi/20.1 (Linux)')).ok, true);
  assert.equal(accessDecision(line, ctx('MonApp/2 (copie)')).reason, 'User-Agent not allowed', 'un user-agent qui contient le texte attendu ne passe plus en mode exactement');
  assert.equal(accessDecision({ id: 2, allowed_user_agents: ['MonApp'] }, ctx('MonApp/2 (copie)')).ok, true, 'entrée existante : toujours « contient »');
});
