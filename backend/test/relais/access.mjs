// 3.22.0 — règles d'accès sur une vraie base, un vrai Redis et les vraies bases pays / ASN (workflow GitHub, après run.mjs) :
//   node test/relais/access.mjs
// Aucune adresse n'est écrite ici : les adresses d'essai sont cherchées dans les bases au lancement.
import fs from 'node:fs';
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais';
process.env.DATABASE_URL = base.toString();
process.env.REDIS_URL = process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5';
const { query, one, many } = await import('../../src/db/pool.js');
const { redis } = await import('../../src/lib/redis.js');
const geoip = await import('../../src/lib/geoip.js');
const { refreshSecurityLists, securityLists } = await import('../../src/plugins/security.js');
const { checkLineAccess, globalBlock, relayBlocked, touchConnection, endConnection } = await import('../../src/services/lineAuth.js');
const { ipTest } = await import('../../src/services/ipTest.js');
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); console.log(`ok — ${what}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let code = 0;
const clean = async () => { await query(`DELETE FROM lines WHERE username LIKE 'acc_%'`); await query(`DELETE FROM blocked_isps WHERE reason = 'essai-acces'`); await query(`DELETE FROM access_allowlist WHERE label = 'essai-acces'`); await query(`DELETE FROM blocked_user_agents WHERE pattern LIKE 'EssaiAcces%'`); };
try {
  await clean();
  const st = await geoip.initGeoIp();
  check(st.asn && st.country, 'bases pays et ASN chargées');
  check(!!geoip.geoipStatus().asn2, `base ASN de complément chargée (${geoip.geoipStatus().asn2_date})`);
  // adresses d'essai tirées des bases : une adresse dont l'ASN est connu, et une que seule la base de complément connaît
  let known = null, viaSecond = null, n = 0, noAsn = 0, x = 20261227; const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x; };
  while (n < 60000 && !(known && viaSecond && n > 20000)) {
    const a = 1 + rnd() % 223, ip = `${a}.${rnd() % 256}.${rnd() % 256}.${rnd() % 256}`; const g = geoip.lookupIp(ip); if (!g.country) continue; n++;
    if (!g.asn) { noAsn++; continue; }
    if (!known && g.asn_source === geoip.geoipStatus().asn) known = { ip, ...g };
    if (!viaSecond && g.asn_source === geoip.geoipStatus().asn2) viaSecond = { ip, ...g };
  }
  check(!!known, 'une adresse à l\'ASN connu a été trouvée dans la base principale');
  check(!!viaSecond, 'la base de complément donne un ASN à des adresses que la base principale ignore');
  console.log(`   adresses avec pays mais sans ASN, les deux bases réunies : ${(100 * noAsn / n).toFixed(1)} % (${n} adresses tirées au hasard)`);

  // ---------- migration : motifs nettoyés, rejouable ----------
  await query(`INSERT INTO blocked_isps (pattern, reason, scope) VALUES ('as64496','essai-acces','all'), (' AS 64497 ','essai-acces','normal'), ('64498','essai-acces','all'), ('  Nom  Exemple ','essai-acces','normal'), ('AS64499','essai-acces','all')`);
  await query(`INSERT INTO access_allowlist (value, label) VALUES (' as 64500 ','essai-acces'), ('64501','essai-acces')`);
  const sql = fs.readFileSync(new URL('../../migrations/077_v3220_access_rules.sql', import.meta.url), 'utf8');
  await query(sql);
  const pats = async () => (await many(`SELECT pattern FROM blocked_isps WHERE reason='essai-acces' ORDER BY id`)).map((r) => r.pattern).join('|');
  check((await pats()) === 'AS64496|AS64497|AS64498|Nom  Exemple|AS64499', `motifs nettoyés par la migration (${await pats()})`);
  check((await many(`SELECT value FROM access_allowlist WHERE label='essai-acces' ORDER BY id`)).map((r) => r.value).join('|') === 'AS64500|64501', 'liste d\'autorisation : seules les formes « AS… » sont nettoyées');
  const before = await pats(); await query(sql); check((await pats()) === before, 'migration rejouée : aucun effet');
  check((await one(`SELECT column_default FROM information_schema.columns WHERE table_name='blocked_user_agents' AND column_name='mode'`)).column_default.includes('contains'), 'user-agents : mode « contient » par défaut');
  await query(`DELETE FROM blocked_isps WHERE reason = 'essai-acces'`); await query(`DELETE FROM access_allowlist WHERE label = 'essai-acces'`);

  // ---------- ASN bloqué « Toutes les lines » ----------
  const mk = async (u, extra = '') => one(`INSERT INTO lines (id, username, password, max_connections ${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines), $1, 'x', 5 ${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING *`, [u]);
  const normal = await mk('acc_normale'), restream = await mk('acc_restream', 'is_restreamer=true'), bypass = await mk('acc_contourne', 'blocked_isps_bypass=true');
  const req = (ip, ua = 'Lecteur/1.0') => ({ ip, headers: { 'user-agent': ua } });
  for (const t of [known, viaSecond]) {
    await query(`DELETE FROM blocked_isps WHERE reason = 'essai-acces'`);
    await refreshSecurityLists(true);
    check((await checkLineAccess(restream, req(t.ip))).ok, `sans règle : accepté (ASN ${t.asn_source})`);
    await query(`INSERT INTO blocked_isps (pattern, reason, scope) VALUES ($1, 'essai-acces', 'all')`, [`AS${t.asn}`]);
    await refreshSecurityLists(true);
    for (const l of [normal, restream, bypass]) { const a = await checkLineAccess(l, req(t.ip)); check(!a.ok && a.reason === 'ISP blocked' && a.rule === `AS${t.asn}`, `règle « Toutes les lines » : ${l.username} refusée`); }
    check(!globalBlock(req(t.ip)).ok, 'segments, playlists, API : refusés aussi');
    check(relayBlocked(restream, req(t.ip)) === true, 'lecture .ts en cours : coupée au contrôle suivant');
  }
  const t = viaSecond;
  const r1 = await ipTest({ ip: t.ip, line: 'acc_restream' });
  check(r1.verdict === 'blocked' && r1.rule === `AS${t.asn}` && r1.scope === 'all' && r1.asn === t.asn && r1.asn_source === t.asn_source, `« Tester une IP » : bloqué par la règle AS${t.asn}, base ${r1.asn_source}`);
  // liste d'autorisation : seule exception
  await query(`INSERT INTO access_allowlist (value, label) VALUES ($1, 'essai-acces')`, [`AS${t.asn}`]); await refreshSecurityLists(true);
  check((await checkLineAccess(normal, req(t.ip))).allowlisted === true && globalBlock(req(t.ip)).ok && !relayBlocked(normal, req(t.ip)), 'ASN en liste d\'autorisation : accepté partout');
  check((await ipTest({ ip: t.ip })).verdict === 'allowlisted', '« Tester une IP » : autorisé par la liste d\'autorisation');
  await query(`DELETE FROM access_allowlist WHERE label = 'essai-acces'`);
  // portée « Lines normales »
  await query(`UPDATE blocked_isps SET scope='normal' WHERE reason='essai-acces'`); await refreshSecurityLists(true);
  check(!(await checkLineAccess(normal, req(t.ip))).ok && (await checkLineAccess(restream, req(t.ip))).ok && (await checkLineAccess(bypass, req(t.ip))).ok && globalBlock(req(t.ip)).ok, 'portée « Lines normales » : restreamer et contournement passent');
  const r2 = await ipTest({ ip: t.ip }); check(r2.verdict === 'allowed' && r2.normal_rule === `AS${t.asn}`, '« Tester une IP » sans line : la règle des lines normales est signalée');
  await query(`DELETE FROM blocked_isps WHERE reason = 'essai-acces'`);

  // ---------- user-agents : deux modes ----------
  await query(`INSERT INTO blocked_user_agents (pattern, mode) VALUES ('EssaiAccesA', 'contains'), ('EssaiAccesB', 'exact')`); await refreshSecurityLists(true);
  check(securityLists().uas.some((u) => u.pattern === 'EssaiAccesB' && u.mode === 'exact'), 'règles de user-agent chargées avec leur mode');
  const ua = async (l, u) => (await checkLineAccess(l, req(known.ip, u))).reason || 'ok';
  await query(`UPDATE lines SET allow_datacenter = true, allow_vpn = true WHERE username LIKE 'acc_%'`); const n2 = await one(`SELECT * FROM lines WHERE id=$1`, [normal.id]);
  check((await ua(n2, 'essaiaccesa/60.3')) === 'User-Agent blocked', '« Contient » : bloque un user-agent plus long, casse ignorée');
  check((await ua(n2, 'EssaiAccesB/3.0')) === 'ok' && (await ua(n2, ' essaiaccesb ')) === 'User-Agent blocked', '« Exactement » : ne bloque que le user-agent identique');
  check((await ua({ ...n2, bypass_ua: true }, 'EssaiAccesA/1')) === 'ok', 'contournement du blocage user-agent de la line : toujours actif');

  // ---------- historique : ASN de la connexion ----------
  await redis.del(`conns:line:${n2.id}`);
  const c = await touchConnection(n2, req(viaSecond.ip), { type: 'movie', id: 999999, container: 'mp4' });
  check(c.ok, 'connexion ouverte');
  let row = null; for (let i = 0; i < 30 && !row; i++) { await sleep(200); row = await one(`SELECT asn, isp FROM line_activity WHERE line_id=$1 ORDER BY id DESC LIMIT 1`, [n2.id]); }
  check(row && row.asn === viaSecond.asn, `historique : ASN ${row?.asn} et opérateur « ${row?.isp} » enregistrés`);
  await endConnection(c.connId).catch(() => {});
  console.log('ESSAI RÈGLES D\'ACCÈS : OK');
} catch (e) { console.error(e.stack || e.message); code = 1; }
finally { await clean().catch(() => {}); await refreshSecurityLists(true).catch(() => {}); }
process.exit(code);
