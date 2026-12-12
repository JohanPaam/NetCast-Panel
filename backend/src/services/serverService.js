// Monitoring du serveur local (CPU / RAM / réseau / clients) publié dans Redis + PostgreSQL,
// et pilotage des serveurs distants (edges) via SSH : installation, redémarrage, commandes.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Client as SshClient } from 'ssh2';
import { config } from '../config.js';
import { query, one, many, tx } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { decrypt } from '../lib/crypto.js';
import { sysLog } from '../lib/logger.js';
import { getSetting, setSetting } from '../lib/settings.js';
import * as sm from './streamManager.js';

// ---- Mesures locales ----
let prevCpu = null, prevNet = null, prevAt = 0, lastCpuPct = 0;
/** CPU global via /proc/stat (user nice system idle iowait irq softirq steal) : idle + iowait = inactif ; steal compté comme actif */
function cpuTimes() {
  try {
    const l = fs.readFileSync('/proc/stat', 'utf8').split('\n').find((x) => /^cpu\s/.test(x));
    const f = l.trim().split(/\s+/).slice(1).map(Number);
    const idle = (f[3] || 0) + (f[4] || 0); const total = f.reduce((a, b) => a + (b || 0), 0);
    return { idle, total };
  } catch { const cpus = os.cpus(); let idle = 0, total = 0; for (const c of cpus) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; } return { idle, total }; }
}
/** RAM réellement utilisée = total - MemAvailable (le cache disque n'est pas de la RAM « consommée ») */
function memUsed() {
  try { const m = Object.fromEntries(fs.readFileSync('/proc/meminfo', 'utf8').split('\n').map((l) => l.split(/:\s+/)).filter((x) => x[1]).map(([k, v]) => [k, parseInt(v, 10) * 1024])); if (m.MemAvailable) return { used: m.MemTotal - m.MemAvailable, total: m.MemTotal }; } catch {}
  return { used: os.totalmem() - os.freemem(), total: os.totalmem() };
}
/** Interface réseau mesurée : celle configurée (Serveurs → Avancé), sinon celle de la route par défaut — jamais la somme de toutes
 *  (bond0 + ses esclaves, ponts, VLAN, tunnels : le trafic serait compté 2 à 4 fois) */
let netIface = null, netIfaceAt = 0;
function defaultIface() {
  if (netIface && Date.now() - netIfaceAt < 300_000) return netIface;
  let name = '';
  {
    try { const r = fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).find((f) => f[1] === '00000000'); if (r) name = r[0]; } catch {}
  }
  netIface = name || null; netIfaceAt = Date.now();
  return netIface;
}
export function setNetworkInterface(name) { netIface = null; netIfaceAt = 0; localIfaceOverride = String(name || '').trim(); }
let localIfaceOverride = '';
function netBytes() {
  try {
    const want = localIfaceOverride || defaultIface();
    let rx = 0, tx = 0, matched = false;
    for (const line of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
      const [name, rest] = line.split(':'); if (!name || !rest) continue;
      const n = name.trim();
      if (want ? n !== want : /^(lo|docker|veth|br-|virbr|tap|tun|wg)/.test(n) || /\./.test(n)) continue;
      const f = rest.trim().split(/\s+/).map(Number);
      rx += f[0]; tx += f[8]; matched = true;
    }
    if (!matched && want) { localIfaceOverride = ''; netIface = null; } // interface disparue -> auto
    return { rx, tx, iface: want || 'all' };
  } catch { return { rx: 0, tx: 0, iface: '?' }; }
}
function ffmpegVersion() {
  return new Promise((r) => execFile(config.ffmpeg, ['-version'], (e, out) => r(e ? null : (/ffmpeg version (\S+)/.exec(out)?.[1] || null))));
}

export async function collectLocalStats() {
  const now = Date.now();
  const cpu = cpuTimes(); const net = netBytes();
  let cpuPct = 0, netIn = 0, netOut = 0;
  if (prevCpu) {
    const dt = cpu.total - prevCpu.total, di = cpu.idle - prevCpu.idle;
    // au moins 50 jiffies d'écart et un delta cohérent, sinon on garde la dernière valeur (évite les 0 % / 100 % parasites)
    cpuPct = dt >= 50 && di >= 0 && di <= dt ? Math.round((1 - di / dt) * 1000) / 10 : lastCpuPct;
    lastCpuPct = cpuPct;
    const secs = (now - prevAt) / 1000;
    netIn = Math.round(((net.rx - prevNet.rx) * 8) / secs);
    netOut = Math.round(((net.tx - prevNet.tx) * 8) / secs);
  }
  prevCpu = cpu; prevNet = net; prevAt = now;
  const clients = await redis.scard('conns:all').catch(() => 0);
  let disk = null;
  try { const s = fs.statfsSync(config.dataDir); disk = { total: s.blocks * s.bsize, free: s.bfree * s.bsize }; } catch {}
  // espace HLS (tmpfs) : alerte quand il reste moins de 10 % — au-delà les FFmpeg échouent en écriture et les flux « chargent »
  let hls = null;
  try { const h = fs.statfsSync(config.hlsDir); const free = h.bavail * h.bsize, total = h.blocks * h.bsize; hls = { total, free };
    if (total > 0 && free < total * 0.1 && Date.now() - (globalThis.__hlsAlertAt || 0) > 10 * 60_000) { globalThis.__hlsAlertAt = Date.now(); sysLog('system', `Serveur ${config.serverId} : espace HLS presque plein (${Math.round(free / 1048576)} Mo libres sur ${Math.round(total / 1048576)} Mo) — réduisez « Durée des segments HLS » ou agrandissez le tmpfs (/etc/fstab, ${config.hlsDir})`, { level: 'error', meta: { server_id: config.serverId } }); } } catch {}
  return {
    ts: now, cpu: Math.max(0, Math.min(100, cpuPct)), ram_used: memUsed().used, ram_total: memUsed().total, load: os.loadavg()[0],
    net_in_bps: Math.max(0, netIn), net_out_bps: Math.max(0, netOut), net_iface: net.iface, clients, streams_running: sm.runningIds().length,
    uptime: os.uptime(), cores: os.cpus().length, hostname: os.hostname(), disk, hls_total: hls?.total ?? '', hls_free: hls?.free ?? '',
  };
}

export function startStatsReporter() {
  let ffv = null; ffmpegVersion().then((v) => (ffv = v));
  let i = 0;
  const tick = async () => {
    try {
      if (i % 6 === 0) { const r = await one('SELECT network_interface FROM servers WHERE id=$1', [config.serverId]).catch(() => null); setNetworkInterface(r?.network_interface || ''); }
      const s = await collectLocalStats();
      // Clients de CE serveur uniquement
      const all = await redis.smembers('conns:all');
      let mine = 0;
      if (all.length) { const pipe = redis.pipeline(); for (const c of all) pipe.hget(`conn:${c}`, 'server_id'); for (const [, sid] of await pipe.exec()) if (Number(sid) === config.serverId) mine++; } // un seul aller-retour (l'edge parle à Redis à travers Internet)
      s.clients = mine;
      await redis.hset(`server:${config.serverId}:stats`, Object.fromEntries(Object.entries({ ...s, ffmpeg_version: ffv, version: config.version, server_id: config.serverId, disk: JSON.stringify(s.disk) }).map(([k, v]) => [k, String(v ?? '')])));
      await redis.expire(`server:${config.serverId}:stats`, 120);
      await query(`UPDATE servers SET status='online', last_seen_at=now(), stats=$2 WHERE id=$1`, [config.serverId, JSON.stringify({ ...s, ffmpeg_version: ffv, version: config.version })]);
      if (++i % 6 === 0) { // toutes les minutes en base (historique graphes)
        await query(`INSERT INTO server_stats (server_id, cpu, ram_used, ram_total, net_in_bps, net_out_bps, clients, streams_running) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [config.serverId, s.cpu, s.ram_used, s.ram_total, s.net_in_bps, s.net_out_bps, s.clients, s.streams_running]);
      }
      if (i % 360 === 0) await query(`DELETE FROM server_stats WHERE created_at < now() - ($1 || ' days')::interval`, [String(Math.max(1, Number(getSetting('server_stats_retention_days', 30)) || 30))]);
    } catch (e) { console.error('[stats]', e.message); }
  };
  tick();
  setInterval(tick, 10_000).unref();
  // marque hors-ligne les serveurs silencieux (main seulement)
  if (!config.isEdge) setInterval(() => { query(`UPDATE servers SET status='offline' WHERE status='online' AND last_seen_at < now() - interval '3 minutes'`).catch(() => {}); sm.purgeStalePresence().catch(() => {}); }, 60_000).unref();
}

// ---- SSH ----
function sshConnect(server) {
  return new Promise((resolve, reject) => {
    const conn = new SshClient();
    const opts = { host: server.ssh_host || server.host, port: server.ssh_port || 22, username: server.ssh_user || 'root', readyTimeout: 20000, tryKeyboard: true };
    // Authentification : clé privée (ssh_key + ssh_key_passphrase, ou l'ancienne colonne ssh_private_key) si présente,
    // sinon mot de passe. Les deux peuvent coexister : ssh2 tente la clé puis le mot de passe.
    let password = null;
    try {
      const key = server.ssh_key || server.ssh_private_key;
      if (key) { opts.privateKey = decrypt(key).trim() + '\n'; if (server.ssh_key_passphrase) opts.passphrase = decrypt(server.ssh_key_passphrase); }
      if (server.ssh_password) { password = decrypt(server.ssh_password); opts.password = password; }
    } catch (e) { return reject(new Error(`SSH : identifiants illisibles (${e.message})`)); }
    if (!opts.privateKey && !password) return reject(new Error(`SSH ${opts.username}@${opts.host}:${opts.port} : aucun mot de passe ni clé privée renseigné`));
    // Ubuntu cloud : PasswordAuthentication est souvent désactivé mais KbdInteractiveAuthentication actif -> on répond aux prompts avec le mot de passe
    conn.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => finish(prompts.map(() => password || '')));
    conn.on('ready', () => resolve(conn)).on('error', (e) => reject(new Error(`SSH ${opts.username}@${opts.host}:${opts.port} : ${e.message}${/authentication/i.test(e.message) ? ' — vérifiez le mot de passe / la clé ; si le serveur n\'accepte que les clés, collez la clé privée' : ''}`))).connect(opts);
  });
}

/** Exécute une commande sur un serveur distant. Retourne { code, stdout, stderr } */
export async function sshExec(server, command, { timeoutMs = 600000 } = {}) {
  const conn = await sshConnect(server);
  try {
    return await new Promise((resolve, reject) => {
      const t = setTimeout(() => { reject(new Error('SSH timeout')); conn.end(); }, timeoutMs);
      conn.exec(command, (err, stream) => {
        if (err) { clearTimeout(t); return reject(err); }
        let stdout = '', stderr = '';
        stream.on('data', (d) => (stdout += d)).stderr.on('data', (d) => (stderr += d));
        stream.on('close', (code) => { clearTimeout(t); resolve({ code, stdout: stdout.slice(-20000), stderr: stderr.slice(-20000) }); });
      });
    });
  } finally { conn.end(); }
}

/** Test de connexion SSH + infos système */
export async function sshTest(server) {
  const r = await sshExec(server, 'uname -a; nproc; free -m | head -2; (ffmpeg -version 2>/dev/null | head -1) || echo "ffmpeg: absent"; cat /etc/os-release | grep PRETTY', { timeoutMs: 30000 });
  return r;
}

/**
 * Installe l'agent edge sur un serveur distant : copie du projet via git/scp n'étant pas
 * toujours possible, on télécharge le paquet depuis le main (/api/agent/package.tgz) puis on lance
 * install.sh --edge avec les variables de connexion à la base du main.
 */
export async function installEdge(server, { mainPublicUrl, dbUrl, redisUrl, jwtSecret, encKey }) {
  await query(`UPDATE servers SET status='installing' WHERE id=$1`, [server.id]);
  const logKey = `install:log:${server.id}`;
  await redis.del(logKey);
  const log = async (line) => { await redis.rpush(logKey, `[${new Date().toISOString().slice(11, 19)}] ${line}`); await redis.ltrim(logKey, -400, -1); await redis.expire(logKey, 86400); };
  // 1) ouvre PostgreSQL / Redis du main à l'IP de l'edge (pg_hba, listen, requirepass) — met à jour REDIS_URL si un mot de passe est généré
  let edgeIp = server.ssh_host || server.host;
  try { const dns = await import('node:dns/promises'); if (!/^[0-9a-f.:]+$/i.test(edgeIp)) edgeIp = (await dns.lookup(edgeIp)).address; } catch {}
  await log(`Ouverture de PostgreSQL et Redis du main à l'edge ${edgeIp}…`);
  try {
    const r = await runHelper(null, ['allow-edge', edgeIp], { timeoutMs: 120000 });
    await log((r.stdout || r.stderr || '').trim().replace(/redis_pass=\S+/, 'redis_pass=***'));
    const m = /redis_pass=(\S+)/.exec(r.stdout || '');
    if (m && !/:.+@/.test(redisUrl)) redisUrl = redisUrl.replace('redis://', `redis://:${m[1]}@`);
    if (r.code !== 0 || !/EDGE OK/.test(r.stdout || '')) throw new Error(`ouverture de PostgreSQL / Redis à l'edge impossible (code ${r.code}) : ${(r.stderr || r.stdout || '').trim().slice(-300)} — vérifiez /etc/sudoers.d/iptv-panel et /usr/local/sbin/iptv-panel-helper sur le main`);
    if (/WARN/.test(r.stdout || '')) await log(`⚠ ${(r.stdout.match(/WARN[^\n]*/g) || []).join(' ; ')}`);
  } catch (e) {
    await log(`✖ ${e.message}`);
    await query(`UPDATE servers SET status='error' WHERE id=$1`, [server.id]);
    sysLog('server', `Installation edge "${server.name}" : ${e.message}`, { level: 'error', meta: { server_id: server.id } });
    return { ok: false, error: e.message };
  }
  // URL du main pour l'edge : adresse DIRECTE (même hôte que PostgreSQL, port 80 nginx) plutôt que le domaine public du panel
  // (Cloudflare, domaine admin restreint, HTTPS…) — le domaine public reste en secours (MAIN_PUBLIC_URL)
  const dbHost = mainDbHost(dbUrl); const mainDirectUrl = /^(127\.|localhost$)/.test(dbHost) ? mainPublicUrl : `http://${dbHost}`;
  await log(`URL du main pour cet edge : ${mainDirectUrl} (secours : ${mainPublicUrl})`);
  await log(`Connexion SSH ${server.ssh_user || 'root'}@${server.ssh_host || server.host}:${server.ssh_port || 22}…`);
  const script = [
    'set -e', 'set -o pipefail', 'export DEBIAN_FRONTEND=noninteractive',
    'echo "== [edge] téléchargement du paquet depuis le main"',
    'command -v curl >/dev/null 2>&1 || { apt-get update -qq >/dev/null 2>&1 || true; apt-get install -y -qq curl ca-certificates >/dev/null; }',
    'mkdir -p /opt/iptv-panel && cd /opt/iptv-panel',
    `curl -fsSL -H "Authorization: Bearer ${server.agent_token}" "${mainDirectUrl}/api/agent/package.tgz" -o /tmp/iptv-panel.tgz || curl -fsSL -H "Authorization: Bearer ${server.agent_token}" "${mainPublicUrl}/api/agent/package.tgz" -o /tmp/iptv-panel.tgz`,
    'tar xzf /tmp/iptv-panel.tgz -C /opt/iptv-panel',
    'echo "== [edge] test d\'accès PostgreSQL / Redis du main"',
    `(timeout 5 bash -c 'cat < /dev/null > /dev/tcp/${mainDbHost(dbUrl)}/5432' && echo "PostgreSQL OK (port 5432 ouvert sur ${mainDbHost(dbUrl)})") || echo "⚠ PostgreSQL du main injoignable depuis cet edge (${mainDbHost(dbUrl)}:5432) — pare-feu ou listen_addresses"`,
    `(timeout 5 bash -c 'cat < /dev/null > /dev/tcp/${mainDbHost(dbUrl)}/6379' && echo "Redis OK (port ouvert)") || echo "⚠ Redis du main injoignable (port 6379)"`,
    'echo "== [edge] install.sh --edge"',
    `cat > /opt/iptv-panel/.env.edge <<'EOF'\nEDGE_MODE=true\nSERVER_ID=${server.id}\nDATABASE_URL=${dbUrl}\nREDIS_URL=${redisUrl}\nJWT_SECRET=${jwtSecret}\nENCRYPTION_KEY=${encKey}\nMAIN_URL=${mainDirectUrl}\nMAIN_PUBLIC_URL=${mainPublicUrl}\nAGENT_TOKEN=${server.agent_token}\nPUBLIC_URL=http://${server.host}\nEOF`,
    'chmod +x /opt/iptv-panel/install.sh && bash /opt/iptv-panel/install.sh --edge',
  ].join('\n');
  try {
    const r = await sshExecStream(server, `bash -c '${script.replace(/'/g, `'\\''`)}'`, { timeoutMs: 25 * 60 * 1000, onLine: log });
    let ok = r.code === 0;
    const tail = (r.stderr || r.stdout).trim().split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 400);
    if (ok) {
      // vérification réelle : le service de l'edge doit répondre (sinon on remonte son journal pour ne pas afficher un faux succès)
      await log('Vérification du service sur l\'edge…');
      let up = false;
      for (let i = 0; i < 12 && !up; i++) { const h = await sshExec(server, 'curl -fsS --max-time 3 http://127.0.0.1:3000/health', { timeoutMs: 15000 }).catch(() => ({ code: 1 })); up = h.code === 0; if (!up) await new Promise((res) => setTimeout(res, 5000)); }
      if (!up) {
        ok = false;
        const j = await sshExec(server, 'journalctl -u iptv-panel -n 25 --no-pager 2>/dev/null | grep -vE "FSTDEP|trace-warnings|^\\s*at |undefined,$|\\{$|\\}$" | tail -12', { timeoutMs: 20000 }).catch(() => ({ stdout: '' }));
        const jt = (j.stdout || '').trim();
        await log('✖ Le service de l\'edge ne démarre pas. Journal :');
        for (const l of jt.split('\n').filter(Boolean).slice(-12)) await log('   ' + l.replace(/^.*node\[\d+\]: /, '').slice(0, 280));
        if (/pg_hba|password authentication|ECONNREFUSED.*5432/.test(jt)) await log('→ PostgreSQL du main refuse l\'edge : bouton « Réparer l\'accès main → edge » sur la carte du serveur (ou iptv-panel-helper allow-edge <ip> sur le main).');
        if (/WRONGPASS|NOAUTH|ECONNREFUSED.*6379/.test(jt)) await log('→ Redis du main refuse l\'edge (mot de passe / bind) : bouton « Réparer l\'accès main → edge » sur la carte du serveur.');
      }
    }
    await query(`UPDATE servers SET status=$2 WHERE id=$1`, [server.id, ok ? 'offline' : 'error']);
    await log(ok ? '✔ Installation terminée — l\'edge répond, il apparaît en ligne sous 30 s' : r.code === 0 ? '✖ Installation terminée mais service KO (voir ci-dessus)' : `✖ Échec (code ${r.code}) : ${tail}`);
    sysLog('server', `Installation edge "${server.name}" ${ok ? 'terminée' : `ÉCHOUÉE (code ${r.code}) : ${tail}`}`, { level: ok ? 'info' : 'error', meta: { server_id: server.id, tail: (r.stderr || r.stdout).slice(-1500) } });
    return { ok, ...r };
  } catch (e) {
    await query(`UPDATE servers SET status='error' WHERE id=$1`, [server.id]);
    await log(`✖ ${e.message}`);
    sysLog('server', `Installation edge "${server.name}" : ${e.message}`, { level: 'error', meta: { server_id: server.id } });
    return { ok: false, error: e.message };
  }
}
function mainDbHost(url) { try { return new URL(url).hostname; } catch { return '127.0.0.1'; } }

/** Comme sshExec mais transmet chaque ligne de sortie à onLine (journal d'installation en direct). */
export async function sshExecStream(server, command, { timeoutMs = 600000, onLine } = {}) {
  const conn = await sshConnect(server);
  try {
    return await new Promise((resolve, reject) => {
      const t = setTimeout(() => { reject(new Error('SSH timeout')); conn.end(); }, timeoutMs);
      conn.exec(command, { pty: false }, (err, stream) => {
        if (err) { clearTimeout(t); return reject(err); }
        let stdout = '', stderr = '', buf = '';
        const feed = (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) { const line = l.replace(/\r/g, '').trim(); if (line && onLine) onLine(line.slice(0, 300)).catch(() => {}); } };
        stream.on('data', (d) => { stdout += d; feed(String(d)); }).stderr.on('data', (d) => { stderr += d; feed(String(d)); });
        stream.on('close', (code) => { clearTimeout(t); if (buf.trim() && onLine) onLine(buf.trim().slice(0, 300)).catch(() => {}); resolve({ code, stdout: stdout.slice(-20000), stderr: stderr.slice(-20000) }); });
      });
    });
  } finally { conn.end(); }
}

export const getServer = (id) => one('SELECT * FROM servers WHERE id=$1', [id]);

/**
 * Promotion d'un edge en main, pilotée depuis le panel (main actuel). L'edge exécute install.sh --migrate-main vers CE main
 * avec une clé SSH temporaire (autorisée sur root@main le temps de l'opération) : base, données, secrets, références serveur,
 * réalignement des autres edges — voir install.sh. Journal dans install:log:<id> (même modal que l'installation d'un edge).
 */
export async function promoteEdge(server) {
  const path = await import('node:path');
  const logKey = `install:log:${server.id}`; await redis.del(logKey);
  const log = async (line) => { await redis.rpush(logKey, `[${new Date().toISOString().slice(11, 19)}] ${line}`); await redis.ltrim(logKey, -600, -1); await redis.expire(logKey, 86400); };
  await query(`UPDATE servers SET status='installing' WHERE id=$1`, [server.id]);
  const keyFile = path.join(os.tmpdir(), `iptv-promote-${server.id}-${Date.now()}`);
  let authorized = false;
  try {
    const main = await one('SELECT * FROM servers WHERE id=$1', [config.serverId]);
    const mh = await mainDirectHost(); const port = Number(main?.ssh_port) || 22;
    await log(`Promotion de « ${server.name} » (${server.host}) en main — l'ancien main ${mh} n'est pas modifié tant que vous ne l'arrêtez pas`);
    await new Promise((res, rej) => execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'iptv-promote', '-f', keyFile], (e) => (e ? rej(e) : res())));
    const pub = fs.readFileSync(`${keyFile}.pub`, 'utf8').trim(), priv = fs.readFileSync(keyFile, 'utf8');
    const r0 = await runHelper(null, ['authorize-key', 'add', Buffer.from(pub).toString('hex')], { timeoutMs: 30000 });
    if (r0.code !== 0) throw new Error(`clé temporaire refusée sur le main : ${(r0.stdout || r0.stderr || '').trim()}`);
    authorized = true; await log('Clé SSH temporaire autorisée sur root@main');
    // install.sh du main (version courante) poussé sur l'edge : la promotion s'exécute toujours avec le script à jour
    const installSh = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../install.sh'), 'utf8');
    const put = await sshExec(server, `umask 077; cat > /root/.iptv-promote-key <<'IPTVKEY'\n${priv}\nIPTVKEY\nchmod 600 /root/.iptv-promote-key; mkdir -p /opt/iptv-panel; echo '${Buffer.from(installSh).toString('base64')}' | base64 -d > /opt/iptv-panel/install.sh && chmod +x /opt/iptv-panel/install.sh && test -s /opt/iptv-panel/install.sh && echo READY`, { timeoutMs: 60000 });
    if (!/READY/.test(put.stdout || '')) throw new Error(`l'edge n'a pas /opt/iptv-panel/install.sh (${(put.stderr || put.stdout || '').trim().slice(0, 200)})`);
    await log(`Lancement sur l'edge : install.sh --migrate-main ${mh} ${port} (base par pg_dump, données par rsync, puis réalignement des edges)`);
    const r = await sshExecStream(server, `PROMOTE_SSH_KEY=/root/.iptv-promote-key bash /opt/iptv-panel/install.sh --migrate-main ${mh} ${port} 2>&1; rc=$?; rm -f /root/.iptv-promote-key; exit $rc`, { timeoutMs: 6 * 3600 * 1000, onLine: (l) => log(l) });
    if (r.code !== 0) throw new Error(`install.sh --migrate-main a échoué (code ${r.code}) — voir les lignes ci-dessus`);
    await query(`UPDATE servers SET status='online' WHERE id=$1`, [server.id]);
    await log('✔ Nouveau main en ligne. Ce panel-ci est maintenant l\'ANCIEN main : connectez-vous au nouveau (même identifiants), faites pointer les DNS vers lui, vérifiez les edges, puis arrêtez celui-ci (bouton « Arrêter l\'ancien main » ou : systemctl disable --now iptv-panel).');
    sysLog('server', `Edge ${server.name} promu main (${server.host}) — cet ancien main doit être arrêté`, { level: 'warn', meta: { server_id: server.id } });
    return { ok: true };
  } catch (e) {
    await query(`UPDATE servers SET status='error' WHERE id=$1`, [server.id]);
    await log(`✖ ${e.message}`);
    sysLog('server', `Promotion de ${server.name} en main : échec — ${e.message}`, { level: 'error', meta: { server_id: server.id } });
    return { ok: false, error: e.message };
  } finally {
    if (authorized) await runHelper(null, ['authorize-key', 'remove'], { timeoutMs: 30000 }).catch(() => {});
    try { fs.unlinkSync(keyFile); } catch {} try { fs.unlinkSync(`${keyFile}.pub`); } catch {}
    sshExec(server, 'rm -f /root/.iptv-promote-key', { timeoutMs: 20000 }).catch(() => {});
  }
}

/** Avant une demande de certificat : dépose (ou retire) le jeton API Cloudflare sur le serveur → certbot utilise le défi DNS-01 (sans port 80, derrière le proxy) */
export async function syncCloudflareToken(server) {
  const tok = String(getSetting('cloudflare_api_token', '') || '').trim();
  if (tok && !/^[A-Za-z0-9_-]{20,}$/.test(tok)) return { ok: false, output: 'jeton Cloudflare invalide (lettres, chiffres, _ et - uniquement)' };
  const r = await runHelper(server, ['cloudflare-token', tok || '-'], { timeoutMs: 30000 }).catch((e) => ({ code: 1, stderr: e.message }));
  return { ok: r.code === 0, dns01: !!tok, output: (r.stdout || r.stderr || '').trim() };
}

/** Exécute iptv-panel-helper (root via sudo) sur ce serveur ou sur un edge via SSH. */
export async function runHelper(server, args, { timeoutMs = 180000 } = {}) {
  const safe = args.map((a) => String(a)).filter((a) => /^[A-Za-z0-9@._:\/,-]+$/.test(a));
  if (safe.length !== args.length) throw new Error('argument invalide');
  if (!server || server.id === config.serverId) {
    return new Promise((resolve) => execFile('sudo', ['-n', '/usr/local/sbin/iptv-panel-helper', ...safe], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || (err && !stdout ? err.message : '')) })));
  }
  return sshExec(server, `sudo -n /usr/local/sbin/iptv-panel-helper ${safe.join(' ')}`, { timeoutMs });
}

/** Main : les edges en ligne dont la version diffère reçoivent l'ordre de se mettre à jour (une fois par version, marqueur Redis 2 h) */
export async function autoUpdateEdges() {
  if (config.isEdge) return 0;
  const edges = await many(`SELECT id, name FROM servers WHERE type='edge' AND enabled`);
  let asked = 0;
  for (const e of edges) {
    const st = await redis.hgetall(`server:${e.id}:stats`).catch(() => null);
    if (!st?.ts || Date.now() - Number(st.ts) > 90000) continue; // hors ligne
    if (!st.version || st.version === config.version) { if (!st.version) sysLog('server', `Edge ${e.name} : version ancienne (< 1.9.5) — mettez-le à jour une fois depuis Serveurs, ensuite les mises à jour seront automatiques`, { level: 'warn' }); continue; }
    const mark = `edge:update:${e.id}:${config.version}`;
    if (await redis.set(mark, '1', 'EX', 7200, 'NX') !== 'OK') continue;
    // anciens edges : MAIN_URL pointait sur le domaine public du panel (souvent injoignable : Cloudflare / domaine admin) → adresse directe du main
    try {
      const srv = await getServer(e.id);
      if (srv && (srv.ssh_password || srv.ssh_key || srv.ssh_private_key)) await sshExec(srv, `f=/opt/iptv-panel/backend/.env; h=$(grep -E '^DATABASE_URL=' $f | sed -E 's#.*@([^:/]+).*#\\1#'); if [ -n "$h" ] && ! echo "$h" | grep -qE '^(127\\.|localhost$)'; then grep -q '^MAIN_PUBLIC_URL=' $f || sed -E 's#^MAIN_URL=#MAIN_PUBLIC_URL=#' $f | grep '^MAIN_PUBLIC_URL=' >> $f; sed -i -E "s#^MAIN_URL=.*#MAIN_URL=http://$h#" $f; fi; grep -E '^MAIN' $f`, { timeoutMs: 20000 });
    } catch (err) { sysLog('server', `Edge ${e.name} : MAIN_URL non corrigé via SSH (${err.message}) — la mise à jour utilisera l'URL actuelle`, { level: 'warn', meta: { server_id: e.id } }); }
    await redis.publish(`server:${e.id}:cmd`, JSON.stringify({ cmd: 'self-update', manual: config.version }));
    sysLog('server', `Edge ${e.name} (v${st.version}) : mise à jour automatique vers v${config.version} demandée`, { meta: { server_id: e.id } });
    asked++;
    scheduleEdgeComeback(e.id, e.name);
  }
  return asked;
}

/**
 * Après un ordre de mise à jour : l'edge doit redonner signe de vie (stats Redis) dans les 3 min. Sinon on tente la réparation
 * automatique (réouverture PostgreSQL / Redis du main + mot de passe Redis dans son .env + redémarrage du service), comme le
 * bouton « Réparer l'accès main → edge », puis on journalise le résultat (et le journal de l'edge en cas d'échec).
 */
const comebackTimers = new Map();
export function scheduleEdgeComeback(id, name, delayMs = 3 * 60_000) {
  clearTimeout(comebackTimers.get(id));
  comebackTimers.set(id, setTimeout(async () => {
    comebackTimers.delete(id);
    try {
      const st = await redis.hgetall(`server:${id}:stats`).catch(() => null);
      const fresh = st?.ts && Date.now() - Number(st.ts) < 90000;
      if (fresh) { if (st.version !== config.version) sysLog('server', `Edge ${name} : en ligne mais toujours en v${st.version || '?'} après la demande de mise à jour (voir /var/log/iptv-panel-update.log sur l'edge)`, { level: 'warn', meta: { server_id: id } }); return; }
      const srv = await getServer(id);
      if (!srv || !(srv.ssh_password || srv.ssh_key || srv.ssh_private_key)) { sysLog('server', `Edge ${name} : hors ligne après la mise à jour et pas d'accès SSH enregistré → réparation automatique impossible`, { level: 'error', meta: { server_id: id } }); return; }
      sysLog('server', `Edge ${name} : hors ligne 3 min après la mise à jour → réparation automatique (accès PostgreSQL / Redis + redémarrage)…`, { level: 'warn', meta: { server_id: id } });
      let upd = ''; try { const r = await sshExec(srv, 'tail -n 12 /var/log/iptv-panel-update.log 2>/dev/null', { timeoutMs: 20000 }); upd = (r.stdout || '').trim().slice(-1200); } catch {}
      const rep = await repairEdgeAccess(srv);
      sysLog('server', `Edge ${name} : réparation automatique ${rep.ok ? 'réussie — service de l\'edge en ligne' : 'ÉCHOUÉE'}${rep.ok ? '' : ' : ' + String(rep.output || '').slice(-600)}`, { level: rep.ok ? 'info' : 'error', meta: { server_id: id, update_log: upd, output: String(rep.output || '').slice(-1500) } });
    } catch (e) { sysLog('server', `Edge ${name} : réparation automatique impossible (${e.message})`, { level: 'error', meta: { server_id: id } }); }
  }).unref());
}
export function startEdgeAutoUpdate() {
  if (config.isEdge) return;
  setTimeout(() => autoUpdateEdges().catch(() => {}), 60_000).unref();
  setInterval(() => autoUpdateEdges().catch(() => {}), 10 * 60_000).unref();
}

/** Réouvre PostgreSQL / Redis du main à un edge puis redémarre son service (bouton « Réparer l'accès main → edge »). */
export async function repairEdgeAccess(server) {
  let ip = server.ssh_host || server.host;
  try { const dns = await import('node:dns/promises'); if (!/^[0-9a-f.:]+$/i.test(ip)) ip = (await dns.lookup(ip)).address; } catch {}
  const r = await runHelper(null, ['allow-edge', ip], { timeoutMs: 120000 });
  const out = (r.stdout || r.stderr || '').trim().replace(/redis_pass=\S+/, 'redis_pass=***');
  if (r.code !== 0 || !/EDGE OK/.test(r.stdout || '')) return { ok: false, output: out };
  // le mot de passe Redis du main est peut-être absent du .env de l'edge : on le réécrit puis on redémarre
  const m = /redis_pass=(\S+)/.exec(r.stdout || '');
  // hôtes du .env de l'edge (DATABASE_URL / REDIS_URL / MAIN_URL) réalignés sur l'adresse DIRECTE du main (un domaine derrière
  // Cloudflare ne route ni PostgreSQL ni Redis) + mot de passe Redis du main
  const mh = await mainDirectHost();
  // identifiants PostgreSQL et clés du main réécrits en entier : après une restauration sur une nouvelle machine (ou une réinstallation
  // du main), le mot de passe de la base, JWT_SECRET et ENCRYPTION_KEY ont changé — réaligner seulement l'hôte ne suffisait pas
  const setLine = (k, v) => `sed -i '/^${k}=/d' $f; printf '%s=%s\\n' ${k} "$(echo ${Buffer.from(String(v)).toString('base64')} | base64 -d)" >> $f; `;
  const fix = `f=/opt/iptv-panel/backend/.env; ` + setLine('DATABASE_URL', config.db.connectionString.replace('127.0.0.1', mh).replace('localhost', mh)) + setLine('JWT_SECRET', config.jwt.secret) + setLine('ENCRYPTION_KEY', config.encryptionKey) + `sed -i -E 's#^(DATABASE_URL=postgres(ql)?://[^@]+@)[^:/]+#\\1${mh}#' $f; sed -i -E 's#^(REDIS_URL=redis://(:[^@]*@)?)[^:/]+#\\1${mh}#' $f; sed -i -E 's#^MAIN_URL=.*#MAIN_URL=http://${mh}#' $f; ` + (m ? `sed -i -E 's#^REDIS_URL=redis://(:[^@]*@)?#REDIS_URL=redis://:${m[1]}@#' $f; ` : '') + `grep -E '^(DATABASE_URL|REDIS_URL|MAIN_URL)=' $f | sed -E 's#(://[^:]*:)[^@]*@#\\1***@#'; `;
  const e = await sshExec(server, `${fix}systemctl restart iptv-panel; ok=0; for i in $(seq 1 45); do sleep 2; curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null 2>&1 && { ok=1; break; }; done; if [ $ok = 1 ]; then curl -fsS --max-time 3 http://127.0.0.1:3000/health; else echo 'Le panel ne répond pas après 90 s. Erreurs du journal :'; journalctl -u iptv-panel -n 300 --no-pager | grep -iE 'error|throw|exception|FATAL|exited|failed' | grep -v '"level":30' | tail -12; exit 1; fi`, { timeoutMs: 60000 });
  return { ok: e.code === 0, output: out + '\n' + (e.stdout || e.stderr || '').trim().slice(-800) };
}

// ------------------------------------------------------------------------------------------------
//  Adresse DIRECTE du main pour les edges (PostgreSQL, Redis, paquet de mise à jour) : jamais un domaine derrière Cloudflare.
//  Ordre : réglage « edge_main_host » → hôte du serveur main (table Serveurs) s'il est une IP → IP publique d'une interface
//  réseau du main → PUBLIC_URL si c'est une IP → résolution DNS de l'hôte du main.
// ------------------------------------------------------------------------------------------------
const isIp = (h) => /^(\d{1,3}\.){3}\d{1,3}$/.test(String(h || '')) || /^[0-9a-f:]+$/i.test(String(h || '')) && String(h).includes(':');
const isPrivateV4 = (ip) => /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.)/.test(ip);
export function publicInterfaceIp() {
  try { for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal && !isPrivateV4(i.address)) return i.address; } catch {}
  return null;
}
/**
 * Sauvegarde restaurée sur une AUTRE machine (ou main déplacé sans la procédure de promotion) : la base contient encore l'ancienne IP
 * du main (réglage edge_main_host, hôte du main dans Serveurs). Les edges étaient alors installés / réparés vers l'ancien serveur.
 * Si l'une de ces IP n'est portée par aucune interface de cette machine alors qu'elle a une IP publique, elle est remplacée par celle-ci.
 * Sans effet derrière un NAT (aucune IP publique sur les interfaces) ou si l'adresse configurée est bien une adresse locale (VPN…).
 */
export async function realignMainAddress() {
  if (config.isEdge) return null;
  const pub = publicInterfaceIp(); if (!pub) return null;
  const mine = new Set(); try { for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) mine.add(i.address); } catch { return null; }
  const stale = (h) => isIp(h) && !mine.has(h);
  const changed = [];
  const forced = String(getSetting('edge_main_host', '') || '').trim();
  if (stale(forced)) { await setSetting('edge_main_host', pub); changed.push(`adresse du main pour les edges ${forced} → ${pub}`); }
  const main = await one('SELECT id, host, ssh_host FROM servers WHERE id=$1 AND type=$2', [config.serverId, 'main']).catch(() => null);
  if (main && stale(String(main.host || '').trim())) {
    await query('UPDATE servers SET host=$2, ssh_host=CASE WHEN ssh_host=$3 THEN $2 ELSE ssh_host END WHERE id=$1', [main.id, pub, main.host]);
    changed.push(`hôte du main ${main.host} → ${pub}`);
  }
  if (changed.length) sysLog('server', `Adresse du main réalignée sur cette machine (base venant d'un autre serveur) : ${changed.join(' ; ')}. Relancez « Réparer l'accès » sur chaque edge.`, { level: 'warn', meta: { server_id: config.serverId } });
  return changed;
}
export async function mainDirectHost() {
  const forced = String(getSetting('edge_main_host', '') || '').trim(); if (forced) return forced;
  const main = await one('SELECT host FROM servers WHERE id=$1', [config.serverId]).catch(() => null);
  const h = String(main?.host || '').trim();
  if (h && isIp(h) && !/^(127\.|localhost)/.test(h)) return h;
  const pub = publicInterfaceIp(); if (pub) return pub;
  try { const u = new URL(config.publicUrl).hostname; if (isIp(u)) return u; } catch {}
  if (h && !/^(127\.|localhost)/.test(h)) { try { const dns = await import('node:dns/promises'); return (await dns.lookup(h, { family: 4 })).address; } catch { return h; } }
  try { return new URL(config.publicUrl).hostname; } catch { return '127.0.0.1'; }
}

// ------------------------------------------------------------------------------------------------
//  Alertes edge injoignable : e-mail (SMTP du panel) + Discord (webhook des demandes clients) sur passage hors ligne
//  (après un délai de grâce) et retour en ligne. Hors ligne = plus de statistiques Redis depuis 90 s OU injoignable en HTTP.
// ------------------------------------------------------------------------------------------------
const alertState = new Map(); // id -> { down: bool, since: ms, notified: bool }
export async function edgeAlertsTick() {
  if (!getSetting('alert_edge_enabled', false)) return;
  const grace = Math.max(0, Number(getSetting('alert_edge_grace_minutes', 2)) || 0) * 60_000;
  const edges = await many(`SELECT id, name, host FROM servers WHERE enabled AND type='edge'`).catch(() => []);
  for (const e of edges) {
    const st = await redis.hgetall(`server:${e.id}:stats`).catch(() => ({})); const reach = await redis.hgetall(`server:${e.id}:reach`).catch(() => ({}));
    const heartbeat = st?.ts && Date.now() - Number(st.ts) < 90_000; const reachOk = !reach?.checked || reach.ok === '1';
    const down = !heartbeat || !reachOk; const why = !heartbeat ? 'plus aucune statistique reçue (service arrêté ou Redis du main injoignable depuis l\'edge)' : `injoignable en HTTP (${(reach.tried || '').slice(0, 300)})`;
    const s = alertState.get(e.id) || { down: false, since: 0, notified: false };
    if (down && !s.down) { alertState.set(e.id, { down: true, since: Date.now(), notified: false }); continue; }
    if (down && s.down && !s.notified && Date.now() - s.since >= grace) { s.notified = true; alertState.set(e.id, s); await notifyEdge(e, false, why, s.since); continue; }
    if (!down && s.down) { alertState.set(e.id, { down: false, since: 0, notified: false }); if (s.notified) await notifyEdge(e, true, '', s.since); }
  }
}
async function notifyEdge(e, back, why, since) {
  const panel = getSetting('panel_name', 'NetCast'); const dur = since ? Math.round((Date.now() - since) / 60000) : 0;
  const subject = back ? `[${panel}] Edge « ${e.name} » de nouveau en ligne` : `[${panel}] ALERTE : edge « ${e.name} » injoignable`;
  const text = back ? `L'edge « ${e.name} » (${e.host}) répond de nouveau après ${dur} min d'indisponibilité.` : `L'edge « ${e.name} » (${e.host}) est injoignable depuis ${dur} min : ${why}. Les lecteurs sont redirigés vers les autres serveurs. Vérifiez le service (systemctl status iptv-panel) ou utilisez « Réparer l'accès » dans Serveurs.`;
  sysLog('server', text, { level: back ? 'info' : 'error', meta: { server_id: e.id } });
  const to = String(getSetting('alert_edge_mail_to', '') || '').split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /@/.test(x));
  if (to.length) { try { const { sendMail, mailFrame } = await import('./mailer.js'); await sendMail({ to, subject, html: mailFrame(panel, `<h2 style="margin:0 0 12px;color:${back ? '#22c55e' : '#ef4444'}">${back ? '✅' : '🚨'} ${subject.replace(/^\[[^\]]+\]\s*/, '')}</h2><p>${text}</p><p style="color:#888;font-size:12px">${new Date().toLocaleString('fr-FR')}</p>`) }); } catch (err) { sysLog('server', `Alerte edge : e-mail non envoyé (${err.message})`, { level: 'warn' }); } }
  const hook = String(getSetting('alert_edge_discord_webhook', '') || getSetting('client_discord_webhook', '') || '').trim();
  if (getSetting('alert_edge_discord', false) && /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(hook)) { try { await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ embeds: [{ title: subject, description: text, color: back ? 0x22c55e : 0xef4444 }] }), signal: AbortSignal.timeout(8000) }); } catch {} }
}
export function startEdgeAlerts() { setInterval(() => edgeAlertsTick().catch(() => {}), 30_000).unref(); }

// ------------------------------------------------------------
//  Suppression d'un serveur
// ------------------------------------------------------------
const ORPHANS_SQL = path.join(config.rootDir, 'migrations', '072_v3145_orphan_servers.sql');
/** Retire de Redis la présence « ce serveur diffuse ce flux » (champs "id du flux:id du serveur" de streams:on et streams:info). */
export async function dropPresence(ids) {
  const gone = new Set(ids.map(String));
  for (const h of ['streams:on', 'streams:info']) {
    const fields = (await redis.hkeys(h)).filter((f) => gone.has(f.split(':')[1]));
    if (fields.length) await redis.hdel(h, ...fields);
  }
}
/** Supprime des serveurs et, dans la même transaction, leur numéro partout où il est référencé (même nettoyage que la migration 072). */
export async function removeServers(ids) {
  const n = await tx(async (c) => {
    const { rowCount } = await c.query('DELETE FROM servers WHERE id = ANY($1)', [ids]);
    if (rowCount) await c.query(fs.readFileSync(ORPHANS_SQL, 'utf8'));
    return rowCount;
  });
  if (n) await dropPresence(ids).catch(() => {});
  return n;
}
