// 3.17.0 — essai réel du redémarrage sans coupure, avec les vraies unités systemd (deploy/iptv-panel.service + .socket).
// Lancé par le workflow GitHub (Ubuntu, sudo, PostgreSQL, Redis, FFmpeg) :  node test/relais/run.mjs <nombre de workers>
// Il installe les unités sous le nom iptv-panel-test, lance une chaîne, ouvre des lecteurs .ts sur le socket de nginx,
// redémarre le service et vérifie que personne n'est coupé. Rien de tout cela ne tourne sous Windows.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import Redis from 'ioredis';

const WORKERS = String(process.argv[2] ?? '1');
const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = path.resolve(BACKEND, '..');
const WORK = path.join(REPO, '.relais-test'); // pas /tmp : le service a PrivateTmp
const UNIT = 'iptv-panel-test';
const SOCK = `/run/${UNIT}/api.sock`;
const PORT = 3917, SRC_PORT = 3918;
const DB = process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
const REDIS = process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5';
const NODE = process.execPath;
const FFMPEG = execFileSync('which', ['ffmpeg']).toString().trim();
const FFPROBE = execFileSync('which', ['ffprobe']).toString().trim();
const USER = execFileSync('id', ['-un']).toString().trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const sh = (cmd, { ok = false } = {}) => { try { return execFileSync('bash', ['-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'] }).toString(); } catch (e) { if (ok) return String(e.stdout || '') + String(e.stderr || ''); throw new Error(`${cmd}\n${e.stdout || ''}${e.stderr || ''}`); } };
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); log(`ok — ${what}`); };
const until = async (fn, ms, what) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`ÉCHEC (délai ${ms / 1000} s) : ${what}`); await sleep(500); } };

// ---------- source vidéo : un flux MPEG-TS sans fin, servi par ce script (il survit aux redémarrages du panel) ----------
const feeders = new Set();
const source = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'video/mp2t' });
  const ff = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '25', '-b:v', '400k', '-c:a', 'aac', '-f', 'mpegts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  feeders.add(ff); ff.stdout.pipe(res); res.on('close', () => { ff.kill('SIGKILL'); feeders.delete(ff); });
});

// ---------- lecteur .ts sur le socket Unix, comme nginx ----------
function reader(urlPath, ua) {
  const st = { bytes: 0, status: 0, closed: false, lastData: 0, maxGap: 0, name: ua };
  st.req = http.request({ socketPath: SOCK, path: urlPath, headers: { host: '127.0.0.1', 'user-agent': ua } }, (res) => {
    st.status = res.statusCode;
    res.on('data', (d) => { const now = Date.now(); if (st.lastData) st.maxGap = Math.max(st.maxGap, now - st.lastData); st.lastData = now; st.bytes += d.length; });
    res.on('close', () => { st.closed = true; });
  });
  st.req.on('error', (e) => { st.closed = true; st.error = e.message; });
  st.req.end();
  st.gapNow = () => Math.max(st.maxGap, st.lastData ? Date.now() - st.lastData : 0);
  st.resetGap = () => { st.maxGap = 0; };
  st.stop = () => st.req.destroy();
  return st;
}
const health = () => new Promise((res) => { const r = http.get({ host: '127.0.0.1', port: PORT, path: '/health', timeout: 2000 }, (m) => { let b = ''; m.on('data', (d) => { b += d; }); m.on('end', () => { try { res(JSON.parse(b)); } catch { res(null); } }); }); r.on('error', () => res(null)); r.on('timeout', () => { r.destroy(); res(null); }); });
const nodePids = () => sh(`pgrep -u ${USER} -f '[s]rc/server.js' || true`).split('\n').filter(Boolean).map(Number);
const ffmpegOf = (id) => sh(`pgrep -u ${USER} -af 'ffmpeg' | grep -F '${WORK}/data/hls/${id}/' | grep -v pgrep || true`).split('\n').filter(Boolean);

let redis = null; let db = null; let failed = false;
async function conns(lineId) {
  let n = 0; const keys = await redis.keys('conn:*');
  for (const k of keys) { if (await redis.hget(k, 'line_id') === String(lineId)) n++; }
  return n;
}

async function main() {
  log(`=== redémarrage sans coupure — ${WORKERS} worker(s) ===`);
  sh(`sudo systemctl stop ${UNIT}.socket ${UNIT}.service 2>/dev/null; pkill -9 -u ${USER} -f '[s]rc/server.js'; pkill -9 -u ${USER} -f '${WORK}/data/hls'; sleep 1; true`, { ok: true });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); /* un FFmpeg de l'essai précédent peut encore écrire */ fs.mkdirSync(path.join(WORK, 'data', 'hls'), { recursive: true });
  await new Promise((r) => source.listen(SRC_PORT, '127.0.0.1', r));

  // base et Redis vides
  const admin = new pg.Client({ connectionString: DB }); await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS iptv_relais'); await admin.query('CREATE DATABASE iptv_relais'); await admin.end();
  const dbUrl = DB.replace(/\/[^/]*$/, '/iptv_relais');
  redis = new Redis(REDIS); await redis.flushdb();

  const env = { NODE_ENV: 'production', HOST: '127.0.0.1', PORT, DATA_DIR: path.join(WORK, 'data'), HLS_DIR: path.join(WORK, 'data', 'hls'), DATABASE_URL: dbUrl, REDIS_URL: REDIS,
    JWT_SECRET: 'essai-relais', ENCRYPTION_KEY: '0'.repeat(64), FFMPEG_PATH: FFMPEG, FFPROBE_PATH: FFPROBE, SERVER_ID: 1, CLUSTER_WORKERS: WORKERS, API_SOCKET: SOCK, PUBLIC_URL: 'http://127.0.0.1' };
  fs.writeFileSync(path.join(WORK, 'env'), Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  fs.writeFileSync(path.join(WORK, 'start.sh'), `#!/bin/sh\nexec ${NODE} src/server.js\n`, { mode: 0o755 });

  log('migrations…');
  execFileSync(NODE, ['src/db/migrate.js'], { cwd: BACKEND, env: { ...process.env, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])) }, stdio: 'inherit' });
  db = new pg.Client({ connectionString: dbUrl }); await db.connect();
  await db.query(`INSERT INTO servers (id, name, type, host, status, enabled) VALUES (1, 'main', 'main', '127.0.0.1', 'online', true) ON CONFLICT (id) DO UPDATE SET status='online', enabled=true`);
  const sid = (await db.query(`INSERT INTO streams (name, sources, on_demand, enabled) VALUES ('Chaîne de test', ARRAY[$1], true, true) RETURNING id`, [`http://127.0.0.1:${SRC_PORT}/src.ts`])).rows[0].id;
  const bid = (await db.query(`INSERT INTO bouquets (name, stream_ids) VALUES ('Essai', ARRAY[$1::int]) RETURNING id`, [sid])).rows[0].id;
  const lid = (await db.query(`INSERT INTO lines (username, password, bouquet_ids, max_connections) VALUES ('essai', 'essai', ARRAY[$1::int], 5) RETURNING id`, [bid])).rows[0].id;
  const play = `/live/essai/essai/${sid}.ts`;

  // unités systemd : celles du dépôt, adaptées à cette machine (nom, utilisateur, chemins)
  const svc = fs.readFileSync(path.join(REPO, 'deploy', 'iptv-panel.service'), 'utf8')
    .replace(/iptv-panel\.socket/g, `${UNIT}.socket`).replace(/postgresql\.service redis-server\.service /, '')
    .replace(/^User=.*$/m, `User=${USER}`).replace(/^Group=.*$/m, `Group=${execFileSync('id', ['-gn']).toString().trim()}`)
    .replace(/^WorkingDirectory=.*$/m, `WorkingDirectory=${BACKEND}`).replace(/^EnvironmentFile=.*$/m, `EnvironmentFile=${path.join(WORK, 'env')}`)
    .replace(/^ExecStart=.*$/m, `ExecStart=${path.join(WORK, 'start.sh')}`).replace(/^RuntimeDirectory=.*$/m, `RuntimeDirectory=${UNIT}`);
  const sock = fs.readFileSync(path.join(REPO, 'deploy', 'iptv-panel.socket'), 'utf8').replace(/^ListenStream=.*$/m, `ListenStream=${SOCK}`);
  for (const must of ['KillMode=process', 'RuntimeDirectoryPreserve=yes', `Wants=network-online.target ${UNIT}.socket`]) check(svc.includes(must), `unité du service : ${must}`);
  fs.writeFileSync(path.join(WORK, `${UNIT}.service`), svc); fs.writeFileSync(path.join(WORK, `${UNIT}.socket`), sock);
  sh(`sudo cp ${WORK}/${UNIT}.service ${WORK}/${UNIT}.socket /etc/systemd/system/ && sudo systemctl daemon-reload`);

  // ---- 1. démarrage par « restart » seul : le socket doit être démarré par le service (Wants=) ----
  sh(`sudo systemctl restart ${UNIT}.service`);
  await until(health, 60000, 'le service répond sur son port');
  check(sh(`systemctl is-active ${UNIT}.socket`, { ok: true }).trim() === 'active', 'le socket systemd est actif après un simple restart du service');
  const h0 = await health(); log('health', JSON.stringify(h0));
  check(h0.role === 'worker', `les requêtes sont servies par un worker (rôle ${h0.role})`);

  // ---- 2. un lecteur avant le redémarrage ----
  const r1 = reader(play, 'lecteur-1');
  await until(() => r1.bytes > 200_000 || (r1.closed && r1), 90000, 'le lecteur 1 reçoit la chaîne');
  check(r1.status === 200 && !r1.closed, `lecteur 1 en lecture (HTTP ${r1.status}${r1.error ? ', ' + r1.error : ''})`);
  check(ffmpegOf(sid).length === 1, 'un seul FFmpeg pour la chaîne');
  const ffPid = ffmpegOf(sid)[0].split(' ')[0];
  await until(async () => (await conns(lid)) === 1, 15000, 'une connexion comptée pour la line');
  const oldPids = nodePids(); log('processus avant redémarrage :', oldPids.join(' '));

  // ---- 3. redémarrage ; un second lecteur arrive pendant la bascule ----
  r1.resetGap(); const b1 = r1.bytes; const tRestart = Date.now();
  sh(`sudo systemctl restart ${UNIT}.service`);
  const r2 = reader(play, 'lecteur-2'); // le service n'écoute pas encore : la requête attend dans le socket tenu par systemd
  const hDown = await health(); log('juste après restart, port du service :', hDown ? 'répond déjà' : 'fermé (bascule en cours)');
  await until(health, 60000, 'la nouvelle version répond');
  log(`nouvelle version en ligne après ${Date.now() - tRestart} ms`);
  await until(() => r2.bytes > 100_000 || (r2.closed && r2), 60000, 'le lecteur 2 (arrivé pendant la bascule) reçoit la chaîne');
  check(r2.status === 200 && !r2.closed, `lecteur 2 servi sans erreur (HTTP ${r2.status}${r2.error ? ', ' + r2.error : ''})`);
  await sleep(20000);
  check(!r1.closed, 'le lecteur 1 n\'a pas été coupé par le redémarrage');
  check(r1.bytes - b1 > 300_000, `le lecteur 1 a continué de recevoir (${r1.bytes - b1} octets depuis le redémarrage)`);
  check(r1.gapNow() < 12000, `lecteur 1 : plus long silence ${r1.gapNow()} ms pendant et après la bascule`);
  const ff2 = ffmpegOf(sid);
  check(ff2.length === 1 && ff2[0].split(' ')[0] === ffPid, 'toujours un seul FFmpeg, le même (adopté, pas relancé)');
  check((await conns(lid)) === 2, 'deux connexions comptées pour la line (une par lecteur, sans doublon)');
  const newMain = sh(`systemctl show -p MainPID --value ${UNIT}.service`).trim();
  const survivors = oldPids.filter((p) => nodePids().includes(p));
  check(survivors.length >= 1 && !survivors.includes(Number(newMain)), `l'ancienne version sert encore le lecteur 1 (processus ${survivors.join(' ')})`);

  // ---- 4. nouvelle version qui ne démarre pas : les lecteurs en cours restent servis ----
  fs.writeFileSync(path.join(WORK, 'start.sh'), `#!/bin/sh\necho "version cassée (essai)" >&2\nexit 1\n`, { mode: 0o755 });
  r1.resetGap(); r2.resetGap(); const c1 = r1.bytes, c2 = r2.bytes;
  sh(`sudo systemctl restart ${UNIT}.service`, { ok: true });
  await sleep(20000);
  check(!(await health()), 'la version cassée ne répond pas');
  check(!r1.closed && !r2.closed, 'aucun lecteur coupé alors que la nouvelle version ne démarre pas');
  check(r1.bytes - c1 > 300_000 && r2.bytes - c2 > 300_000, `les deux lecteurs reçoivent toujours (${r1.bytes - c1} et ${r2.bytes - c2} octets)`);
  check(Math.max(r1.gapNow(), r2.gapNow()) < 12000, `plus long silence ${Math.max(r1.gapNow(), r2.gapNow())} ms`);
  fs.writeFileSync(path.join(WORK, 'start.sh'), `#!/bin/sh\nexec ${NODE} src/server.js\n`, { mode: 0o755 });
  sh(`sudo systemctl reset-failed ${UNIT}.service; sudo systemctl restart ${UNIT}.service`, { ok: true });
  await until(health, 60000, 'la version réparée répond');
  await sleep(8000);
  check(!r1.closed && !r2.closed, 'les lecteurs ont traversé la panne et la remise en service');
  check(ffmpegOf(sid).length === 1 && ffmpegOf(sid)[0].split(' ')[0] === ffPid, 'toujours le même FFmpeg');
  check((await conns(lid)) === 2, 'toujours deux connexions comptées');

  // ---- 5. « Couper connexions » atteint aussi les lecteurs tenus par l'ancienne version ----
  await redis.set(`line:kick:${lid}`, '1', 'EX', 15);
  await until(() => r1.closed && r2.closed, 30000, 'les deux lecteurs sont coupés par la demande du panel');
  await until(async () => (await conns(lid)) === 0, 20000, 'plus aucune connexion comptée');
  await until(() => { const now = nodePids(); return oldPids.every((p) => !now.includes(p)) && now.length === 1 + Number(WORKERS); }, 20000, 'les processus des anciennes versions se sont arrêtés seuls');
  log(`=== réussi — ${WORKERS} worker(s) ===`);
}

try { await main(); } catch (e) {
  failed = true; console.error(String(e.message || e));
  console.error('---- journal du service ----\n' + sh(`sudo journalctl -u ${UNIT}.service -u ${UNIT}.socket -n 120 --no-pager -o cat`, { ok: true }));
  console.error('---- processus ----\n' + sh(`ps -u ${USER} -o pid,ppid,etimes,args | grep -E 'server.js|ffmpeg' | grep -v grep`, { ok: true }));
} finally {
  sh(`sudo systemctl stop ${UNIT}.socket ${UNIT}.service; sudo rm -f /etc/systemd/system/${UNIT}.service /etc/systemd/system/${UNIT}.socket; sudo systemctl daemon-reload; pkill -u ${USER} -f '[s]rc/server.js'; pkill -u ${USER} -f '${WORK}/data/hls'; true`, { ok: true });
  for (const f of feeders) f.kill('SIGKILL');
  try { await db?.end(); } catch {} try { redis?.disconnect(); } catch {} source.close();
  process.exit(failed ? 1 : 0);
}
