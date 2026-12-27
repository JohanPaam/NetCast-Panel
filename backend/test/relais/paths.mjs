// 3.23.0 — règles d'accès vérifiées par de VRAIES requêtes sur un vrai serveur (workflow GitHub, après run.mjs) :  node test/relais/paths.mjs
//   1. chaque chemin de lecture et d'API d'une line : servi avant la règle, refusé depuis l'ASN bloqué, toujours servi depuis une autre adresse ;
//   2. un lecteur .ts déjà connecté est coupé quand une règle qui le concerne est créée, son voisin ne l'est pas ;
//   3. base ip2asn : une adresse que les bases embarquées ne connaissent pas passe malgré la règle ; une fois la base installée, elle est bloquée ;
//      fichier tronqué refusé (l'ancienne base reste), retour à la version précédente.
// Aucune adresse n'est écrite ici : elles sont cherchées dans les bases au lancement. La base ip2asn d'essai est fabriquée ici (ASN réservés).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORK = path.join(BACKEND, '..', '.relais-test', 'chemins');
const PORT = 3919, SRC_PORT = 3920;
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais';
const FFMPEG = execFileSync('which', ['ffmpeg']).toString().trim(), FFPROBE = execFileSync('which', ['ffprobe']).toString().trim();
fs.rmSync(WORK, { recursive: true, force: true }); fs.mkdirSync(path.join(WORK, 'data', 'hls'), { recursive: true });
const env = { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: path.join(WORK, 'data'), HLS_DIR: path.join(WORK, 'data', 'hls'), DATABASE_URL: base.toString(),
  REDIS_URL: process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5', JWT_SECRET: 'essai-relais', ENCRYPTION_KEY: '0'.repeat(64), FFMPEG_PATH: FFMPEG, FFPROBE_PATH: FFPROBE,
  SERVER_ID: '1', CLUSTER_WORKERS: '0', PUBLIC_URL: 'http://127.0.0.1' };
Object.assign(process.env, env); delete process.env.API_SOCKET;

const { query, one } = await import('../../src/db/pool.js');
const { redis } = await import('../../src/lib/redis.js');
const geoip = await import('../../src/lib/geoip.js');
const { securityChanged } = await import('../../src/plugins/security.js');
const ip2 = await import('../../src/services/ip2asnBase.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); log(`ok — ${what}`); };
const until = async (fn, ms, what) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`ÉCHEC (délai ${ms / 1000} s) : ${what}`); await sleep(400); } };

// ---------- source vidéo sans fin ----------
const feeders = new Set();
const source = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'video/mp2t' });
  const ff = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '25', '-b:v', '400k', '-c:a', 'aac', '-f', 'mpegts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  feeders.add(ff); ff.stdout.pipe(res); res.on('close', () => { ff.kill('SIGKILL'); feeders.delete(ff); });
});

// ---------- requêtes : le serveur voit l'adresse annoncée par son proxy local (X-Forwarded-For), comme derrière nginx ----------
/** Requête courte : { status, body } ; un flux sans fin est coupé après `max` octets */
function ask(ip, urlPath, { method = 'GET', headers = {}, body = null, max = 65536, ms = 60000 } = {}) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null; let buf = Buffer.alloc(0); let status = 0; let done = false;
    const end = () => { if (done) return; done = true; clearTimeout(timer); req.destroy(); resolve({ status, body: buf.toString('utf8'), bytes: buf.length }); };
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers: { 'x-forwarded-for': ip, 'user-agent': 'Essai/1.0', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      status = res.statusCode; res.on('data', (d) => { if (buf.length < max) buf = Buffer.concat([buf, d]); if (buf.length >= max) end(); }); res.on('end', end); res.on('close', end);
    });
    const timer = setTimeout(end, ms); req.on('error', end); if (data) req.write(data); req.end();
  });
}
/** Lecteur .ts qui reste connecté */
function reader(ip, urlPath) {
  const st = { bytes: 0, status: 0, closed: false, text: '' };
  st.req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, headers: { 'x-forwarded-for': ip, 'user-agent': 'Essai/1.0' } }, (res) => { st.status = res.statusCode; res.on('data', (d) => { st.bytes += d.length; if (st.status !== 200 && st.text.length < 300) st.text += d.toString('utf8'); }); res.on('close', () => { st.closed = true; }); });
  st.req.on('error', () => { st.closed = true; }); st.req.end(); st.stop = () => st.req.destroy();
  return st;
}
const BLOCK = /ISP blocked|"Blocked"|Accès refusé depuis ce réseau/;

let server = null, failed = false, out = '';
async function main() {
  await new Promise((r) => source.listen(SRC_PORT, '127.0.0.1', r));
  await redis.flushdb();
  await redis.set('geoip:ip2asn:last_download', String(Date.now())); // pas de téléchargement pendant l'essai : la base est fabriquée ici
  await query(`DELETE FROM blocked_isps`); await query(`DELETE FROM access_allowlist`); await query(`DELETE FROM geo_bases`);
  await query(`DELETE FROM lines WHERE username IN ('chemins', 'jetons')`); await query(`DELETE FROM streams WHERE name = 'Chaîne chemins'`);
  await query(`INSERT INTO servers (id, name, type, host, status, enabled) VALUES (1, 'main', 'main', '127.0.0.1', 'online', true) ON CONFLICT (id) DO UPDATE SET status='online', enabled=true`);
  const sid = (await one(`INSERT INTO streams (id, name, sources, on_demand, enabled) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM streams), 'Chaîne chemins', ARRAY[$1], true, true) RETURNING id`, [`http://127.0.0.1:${SRC_PORT}/src.ts`])).id;
  const bid = (await one(`INSERT INTO bouquets (id, name, stream_ids) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM bouquets), 'Chemins', ARRAY[$1::int]) RETURNING id`, [sid])).id;
  const lid = (await one(`INSERT INTO lines (id, username, password, bouquet_ids, max_connections, token_mode, allow_datacenter, allow_vpn) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines), 'chemins', 'chemins', ARRAY[$1::int], 20, false, true, true) RETURNING id`, [bid])).id;
  // une line en « mode jetons » refuse les liens directs : les chemins à jeton ont leur propre line
  await query(`INSERT INTO lines (id, username, password, bouquet_ids, max_connections, token_mode, allow_datacenter, allow_vpn) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines), 'jetons', 'jetons', ARRAY[$1::int], 20, true, true, true)`, [bid]);

  // ---------- adresses d'essai, tirées des bases embarquées ----------
  await geoip.initGeoIp(); const stG = geoip.geoipStatus();
  let x = 20261227; const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x; };
  const picks = []; let unknown = null;
  for (let i = 0; i < 200000 && (picks.length < 3 || !unknown); i++) {
    const ip = `${1 + rnd() % 223}.${rnd() % 256}.${rnd() % 256}.${rnd() % 256}`; const g = geoip.lookupIp(ip); if (!g.country) continue;
    if (!g.asn) { unknown ||= ip; continue; }
    if (picks.length < 3 && g.asn_source === stG.asn && !picks.some((p) => p.asn === g.asn)) picks.push({ ip, asn: g.asn });
  }
  check(picks.length === 3 && unknown, 'trois adresses d\'opérateurs différents et une adresse sans ASN trouvées dans les bases');
  const [B, A, C] = picks; // B sera bloquée, A reste autorisée, C sera coupée en cours de lecture

  // ---------- le vrai serveur, en processus unique, sur un port local ----------
  server = spawn(process.execPath, ['src/server.js'], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { out = (out + d).slice(-20000); }); server.stderr.on('data', (d) => { out = (out + d).slice(-20000); });
  await until(async () => (await ask('127.0.0.1', '/health', { ms: 2000 })).status === 200, 90000, 'le serveur répond');

  const U = 'chemins', P = 'chemins';
  // jeton de l'espace client et lien à jeton, obtenus AVANT la règle, depuis l'adresse qui sera bloquée
  const login = await ask(B.ip, '/client/api/login', { method: 'POST', body: { username: U, password: P } });
  check(login.status === 200 && JSON.parse(login.body).token, `espace client : connexion (HTTP ${login.status})`);
  const jwt = JSON.parse(login.body).token;
  // première lecture : lance la chaîne (à la demande)
  const first = reader(A.ip, `/live/${U}/${P}/${sid}.ts`);
  await until(() => first.bytes > 150_000 || first.closed, 120000, 'la chaîne démarre et un lecteur .ts reçoit des données');
  check(first.status === 200 && !first.closed, `lecteur .ts servi (HTTP ${first.status}${first.text ? ' « ' + first.text.slice(0, 200) + ' »' : ''})`);
  const pl = await until(async () => { const r = await ask(A.ip, `/live/${U}/${P}/${sid}.m3u8`); return r.status === 200 && /\.ts/.test(r.body) ? r : null; }, 90000, 'la playlist HLS contient des segments');
  const segLine = pl.body.split('\n').find((l) => l && !l.startsWith('#')) || '';
  const segName = segLine.split('?')[0].split('/').pop(); const segQuery = segLine.includes('?') ? '?' + segLine.split('?')[1] : '';
  log('segment HLS de la playlist :', segLine.replace(/chemins/g, '…').slice(0, 80));
  const tok = await ask(B.ip, `/play/token.php?username=jetons&password=jetons&stream=${sid}&type=live`);
  check(tok.status === 200 && JSON.parse(tok.body).token, `lien à jeton créé (HTTP ${tok.status})`);
  const token = JSON.parse(tok.body).token;
  // un jeton .ts ne sert qu'une fois : un second, créé avant la règle et jamais utilisé, servira après ; un troisième pour le HLS
  const mk = async (extra) => JSON.parse((await ask(B.ip, `/play/token.php?username=jetons&password=jetons&stream=${sid}&type=live&${extra}`)).body).token;
  const token2 = await mk('viewer=reserve'), tokenHls = await mk('viewer=hls&output=m3u8');
  check(token2 && tokenHls, 'jetons de réserve créés avant la règle');

  const PATHS = [
    { name: 'relais .ts', url: `/live/${U}/${P}/${sid}.ts`, before: [200] },
    { name: 'playlist HLS (.m3u8)', url: `/live/${U}/${P}/${sid}.m3u8`, before: [200] },
    { name: 'segment HLS', url: `/hls/${U}/${P}/${sid}/${segName}${segQuery}`, before: [200] },
    { name: 'lien à jeton : création', url: `/play/token.php?username=jetons&password=jetons&stream=${sid}&type=live&viewer=essai`, before: [200] },
    { name: 'lien à jeton : lecture', url: `/play/${token}/${sid}.ts`, urlAfter: `/play/${token2}/${sid}.ts`, before: [200], bOnly: true }, // un jeton se lie à la première adresse qui l'utilise
    { name: 'lien à jeton : playlist HLS', url: `/play/${tokenHls}/${sid}.m3u8`, before: [200], bOnly: true },
    { name: 'lien à jeton : segment HLS', url: `/play/${tokenHls}/hls/${sid}/${segName}`, before: [200], bOnly: true },
    { name: 'replay', url: `/timeshift/${U}/${P}/60/2026-01-01:10-00/${sid}.ts`, before: null },
    { name: 'segment de replay', url: `/timeshift/${U}/${P}/60/2026-01-01:10-00/seg/${sid}_0.ts`, before: null },
    { name: 'playlist M3U (get.php)', url: `/get.php?username=${U}&password=${P}&type=m3u_plus`, before: [200] },
    { name: 'EPG (xmltv.php)', url: `/xmltv.php?username=${U}&password=${P}`, before: [200] },
    { name: 'ancienne API (panel_api.php)', url: `/panel_api.php?username=${U}&password=${P}`, before: [200] },
    { name: 'API des applications (player_api.php)', url: `/player_api.php?username=${U}&password=${P}`, before: [200] },
    { name: 'API des applications : liste des chaînes', url: `/player_api.php?username=${U}&password=${P}&action=get_live_streams`, before: [200] },
    { name: 'espace client', url: '/client/api/me', headers: { authorization: `Bearer ${jwt}` }, before: [200] },
  ];
  const API = PATHS.find((p) => p.name.startsWith('API des applications (player_api'));
  const go = (ip, p, after = false) => ask(ip, (after && p.urlAfter) || p.url, { headers: p.headers || {}, max: 4096, ms: 30000 });

  // ---- 1a. avant la règle : tout est servi, depuis les deux adresses ----
  for (const p of PATHS) {
    for (const who of [B, A]) {
      const r = await go(who.ip, p);
      check(!BLOCK.test(r.body) && (p.before && !(p.bOnly && who !== B) ? p.before.includes(r.status) : true), `avant la règle — ${p.name} : HTTP ${r.status}`);
      p.was = p.was || {}; p.was[who.ip] = r.status;
    }
  }
  // ---- 1b. règle « Toutes les lines » sur l'ASN de la première adresse ----
  await query(`INSERT INTO blocked_isps (pattern, reason, scope) VALUES ($1, 'essai-chemins', 'all')`, [`AS${B.asn}`]);
  const tRule = Date.now(); await securityChanged(); // ce que fait le panel quand une règle est enregistrée
  await until(async () => (await go(B.ip, API)).status === 403, 15000, 'la règle est appliquée par le serveur en moins de 15 secondes');
  log(`règle appliquée ${Date.now() - tRule} ms après son enregistrement`);
  for (const p of PATHS) {
    const r = await go(B.ip, p, true);
    check(r.status === 403 && (BLOCK.test(r.body) || /Forbidden/.test(r.body)), `ASN bloqué — ${p.name} : refusé (HTTP ${r.status} « ${r.body.slice(0, 60)} »)`);
  }
  for (const p of PATHS) {
    const r = await go(A.ip, p);
    check(r.status === p.was[A.ip] && !BLOCK.test(r.body), `autre adresse — ${p.name} : toujours servi (HTTP ${r.status})`);
  }
  // liste d'autorisation : la seule exception
  await query(`INSERT INTO access_allowlist (value, label) VALUES ($1, 'essai-chemins')`, [B.ip]); await securityChanged();
  await until(async () => (await go(B.ip, API)).status === 200, 15000, 'adresse en liste d\'autorisation : de nouveau servie');
  check((await go(B.ip, PATHS[0])).status === 200, 'adresse en liste d\'autorisation : lecture .ts servie');
  await query(`DELETE FROM access_allowlist WHERE label = 'essai-chemins'`); await securityChanged();

  // ---- 2. lecteur .ts déjà connecté, coupé par une règle créée pendant sa lecture ----
  const victim = reader(C.ip, `/live/${U}/${P}/${sid}.ts`);
  await until(() => victim.bytes > 100_000 || victim.closed, 60000, 'le lecteur à couper reçoit la chaîne');
  check(victim.status === 200 && !victim.closed && !first.closed, 'deux lecteurs .ts connectés, d\'opérateurs différents');
  const conns = async () => { let n = 0; for (const k of await redis.keys('conn:*')) { if (await redis.hget(k, 'line_id') === String(lid)) n++; } return n; };
  await until(async () => (await conns()) >= 2, 20000, 'les deux connexions sont comptées');
  await query(`INSERT INTO blocked_isps (pattern, reason, scope) VALUES ($1, 'essai-chemins', 'all')`, [`as ${C.asn}`]); // saisi « à la main » : nettoyé à la comparaison
  const tCut = Date.now(); await securityChanged();
  await until(() => victim.closed, 60000, 'le lecteur de l\'ASN bloqué est coupé en moins d\'une minute');
  log(`lecteur coupé ${Math.round((Date.now() - tCut) / 1000)} s après la création de la règle`);
  const b0 = first.bytes; await sleep(12000);
  check(!first.closed && first.bytes - b0 > 100_000, `le lecteur de l'autre opérateur continue (${first.bytes - b0} octets en 12 s)`);
  check((await ask(C.ip, `/live/${U}/${P}/${sid}.ts`)).status === 403, 'il ne peut pas se reconnecter');
  await until(async () => (await conns()) === 1, 45000, 'sa connexion n\'est plus comptée');

  // ---- 3. base ip2asn : l'incident d'origine, rejoué ----
  const asnU = 64496; const n32 = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0); const dot = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
  await query(`INSERT INTO blocked_isps (pattern, reason, scope) VALUES ($1, 'essai-chemins', 'all')`, [`AS${asnU}`]); await securityChanged();
  check(geoip.lookupIp(unknown).asn === null, 'une adresse dont les bases embarquées connaissent le pays mais pas l\'ASN');
  const before = await ask(unknown, `/player_api.php?username=${U}&password=${P}`);
  check(before.status === 200, 'sans la base ip2asn : cette adresse passe malgré la règle (c\'est l\'incident de production)');
  // base d'essai : 60 000 plages de remplissage + la plage de l'adresse, attribuée à l'ASN de la règle
  const uStart = (n32(unknown) >>> 8) * 256; const ranges = new Map();
  for (let i = 0; i < 60000; i++) { const s = 0x0b000000 + i * 256; ranges.set(s, `${dot(s)}\t${dot(s + 255)}\t64510\tZZ\tREMPLISSAGE - Essai`); }
  ranges.set(uStart, `${dot(uStart)}\t${dot(uStart + 255)}\t${asnU}\tZZ\tHEBERGEUR-ESSAI - Exemple`);
  const lines = [...ranges.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  lines.splice(100, 0, '10.0.0.0\t10.255.255.255\t0\tNone\tNot routed', 'ligne abîmée');
  const geoDir = path.join(env.DATA_DIR, 'geoip'); fs.mkdirSync(geoDir, { recursive: true });
  fs.writeFileSync(path.join(geoDir, 'essai-v4.tsv.gz'), zlib.gzipSync(lines.join('\n') + '\n'));
  const inst = await ip2.installIp2asn([ip2.geoFile('essai-v4.tsv.gz')], 'essai');
  check(inst.ok && inst.meta.v4 === (ranges.size) && inst.meta.invalid === 1, `base ip2asn contrôlée et mise en service (${inst.meta?.v4} plages, ${inst.meta?.invalid} lignes invalides ignorées${inst.reason ? ', ' + inst.reason : ''})`);
  const srvGeo = async () => { try { return JSON.parse(await redis.get('server:1:geo')); } catch { return null; } };
  await until(async () => (await srvGeo())?.ip2asn?.sha256 === inst.meta.sha256, 60000, 'le serveur a chargé la nouvelle base et publie son empreinte');
  log(`base chargée par le serveur en ${(await srvGeo()).ip2asn.load_ms} ms`);
  const after = await ask(unknown, `/player_api.php?username=${U}&password=${P}`);
  check(after.status === 403 && BLOCK.test(after.body), 'avec la base ip2asn : la même adresse est maintenant bloquée par la règle');
  check((await ask(unknown, `/live/${U}/${P}/${sid}.ts`)).status === 403, 'et sa lecture .ts est refusée');
  check((await one(`SELECT sha256, octet_length(data) AS n FROM geo_bases WHERE name='ip2asn'`)).sha256 === inst.meta.sha256, 'la base est rangée pour les edges (même empreinte)');
  // fichier tronqué : refusé, l'ancienne base reste en service
  const gz = fs.readFileSync(path.join(geoDir, 'essai-v4.tsv.gz')); fs.writeFileSync(path.join(geoDir, 'coupe.tsv.gz'), gz.subarray(0, gz.length >> 1));
  const bad = await ip2.installIp2asn([ip2.geoFile('coupe.tsv.gz')], 'essai tronqué');
  check(!bad.ok && /tronqué/.test(bad.reason), `fichier tronqué refusé : « ${bad.reason} »`);
  check((await ip2.ip2asnState()).current.sha256 === inst.meta.sha256 && (await ask(unknown, `/player_api.php?username=${U}&password=${P}`)).status === 403, 'l\'ancienne base reste en service après le refus');
  check((await ip2.ip2asnState()).last.ok === false, 'la raison du refus est gardée pour la page Sécurité');
  // nouvelle version sans la plage, puis retour à la version précédente
  ranges.delete(uStart); for (let i = 60000; i < 60100; i++) { const s = 0x0b000000 + i * 256; ranges.set(s, `${dot(s)}\t${dot(s + 255)}\t64510\tZZ\tREMPLISSAGE - Essai`); }
  fs.writeFileSync(path.join(geoDir, 'v2.tsv.gz'), zlib.gzipSync([...ranges.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('\n') + '\n'));
  const v2 = await ip2.installIp2asn([ip2.geoFile('v2.tsv.gz')], 'essai v2');
  check(v2.ok && v2.meta.sha256 !== inst.meta.sha256, 'seconde version mise en service');
  await until(async () => (await ask(unknown, `/player_api.php?username=${U}&password=${P}`)).status === 200, 60000, 'le serveur applique la seconde version (l\'adresse n\'y est plus)');
  const back = await ip2.rollbackIp2asn();
  check(back.ok && back.meta.sha256 === inst.meta.sha256, 'retour à la version précédente');
  await until(async () => (await ask(unknown, `/player_api.php?username=${U}&password=${P}`)).status === 403, 60000, 'le serveur applique de nouveau la première version');
  check(!first.closed, 'le lecteur .ts du début n\'a jamais été coupé (ni par les règles des autres, ni par les changements de base)');
  // fichier déposé sous un nom convenu (comme par SFTP) : pris en compte tout seul par le serveur, sans aucune action dans le panel
  for (let i = 60100; i < 60200; i++) { const s = 0x0b000000 + i * 256; ranges.set(s, `${dot(s)}\t${dot(s + 255)}\t64510\tZZ\tREMPLISSAGE - Essai`); }
  const dropped = path.join(geoDir, 'ip2asn-combined.tsv'); fs.writeFileSync(dropped, [...ranges.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('\n') + '\n');
  const old = new Date(Date.now() - 5 * 60_000); fs.utimesSync(dropped, old, old); // dépôt terminé depuis plus d'une minute
  await until(async () => /^fichier déposé/.test((await ip2.ip2asnState()).current?.source || ''), 200000, 'le fichier déposé dans le dossier geoip est mis en service tout seul');
  check((await ip2.ip2asnState()).current.v4 === ranges.size, 'la base déposée est en service');
  first.stop();
  log('ESSAI CHEMINS, COUPURE ET BASE ip2asn : OK');
}

try { await main(); } catch (e) { failed = true; console.error(String(e.stack || e.message || e)); console.error('---- sortie du serveur ----\n' + out.slice(-6000)); }
finally {
  try { server?.kill('SIGKILL'); } catch {}
  try { execFileSync('bash', ['-c', `pkill -9 -f '${WORK}/data/hls' ; true`]); } catch {}
  for (const f of feeders) f.kill('SIGKILL');
  await query(`DELETE FROM blocked_isps WHERE reason = 'essai-chemins'`).catch(() => {}); await query(`DELETE FROM geo_bases`).catch(() => {});
  await query(`DELETE FROM lines WHERE username IN ('chemins', 'jetons')`).catch(() => {});
  source.close(); redis.disconnect();
  process.exit(failed ? 1 : 0);
}
