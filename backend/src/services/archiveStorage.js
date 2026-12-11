// Stockage des archives replay / catch-up, réglé PAR SERVEUR (v1.1.4) — chaque serveur (main et edges) applique lui-même sa
// configuration (lib/archiveRoot.js → replayConfig) :
//   - local : crée le dossier si besoin (iptv-panel-helper archive-dir) ;
//   - SFTP  : connexion sécurisée par CLÉ SSH propre au serveur (ed25519, générée ici). Le mot de passe saisi dans le panel ne
//     sert qu'UNE fois, à déposer la clé publique sur le serveur distant (authorized_keys, via SFTP) ; il n'est jamais enregistré.
//     Le dossier distant est créé s'il manque, la clé d'hôte du serveur distant est épinglée (known_hosts), puis le dossier est
//     monté par sshfs dans un service systemd (iptv-archive-sftp) : une seule connexion persistante, par clé uniquement.
//     Anti-fail2ban : jamais de nouvelle tentative automatique après un échec d'authentification (il faut cliquer « Reconnecter »),
//     et le service de montage espace ses redémarrages (0, 30 s, 2 min, 5 min, 10 min, 15 min…).
// État et occupation disque publiés dans Redis pour la page Paramètres → Replay.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import ssh2 from 'ssh2';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { archivingIds } from './streamManager.js';
import { SFTP_MOUNT, replayConfig, archiveRoot, archiveReady, sftpMounted, localArchiveDir, defaultArchiveDir } from '../lib/archiveRoot.js';

const { Client, utils: sshUtils } = ssh2;
const D = config.dataDir;
const KEY = path.join(D, '.replay-sftp.key'); const PUB = `${KEY}.pub`;
const CONF = path.join(D, '.archive-sftp.conf');
const STATE = path.join(D, '.replay-sftp.state');
const FAILS = path.join(D, '.archive-sftp.fails'); // compteur de redémarrages du service de montage (remis à zéro quand le montage tient)
const UNIT = '/etc/systemd/system/iptv-archive-sftp.service';
const helper = (args, timeout = 120000) => new Promise((resolve) => execFile('sudo', ['-n', '/usr/local/sbin/iptv-panel-helper', ...args], { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, out: `${stdout || ''}${stderr || ''}`.trim() || (err ? err.message : '') })));

export function validSftp(s) {
  if (!/^[A-Za-z0-9.-]+$/.test(s.host || '')) return 'hôte SFTP invalide';
  if (!/^[A-Za-z0-9._-]+$/.test(s.user || '')) return 'utilisateur SFTP invalide';
  if (!(Number(s.port) > 0 && Number(s.port) < 65536)) return 'port SFTP invalide';
  if (!/^\/[A-Za-z0-9._\/-]*$/.test(s.path || '') || s.path.includes('..')) return 'dossier distant invalide (chemin absolu ; lettres, chiffres, . _ - uniquement)';
  return null;
}
/** Clé SSH de ce serveur pour le replay (générée à la première utilisation) */
export function ensureKey() {
  if (!fs.existsSync(KEY) || !fs.existsSync(PUB)) {
    const k = sshUtils.generateKeyPairSync('ed25519', { comment: `iptv-replay-serveur-${config.serverId}` });
    fs.writeFileSync(KEY, k.private.endsWith('\n') ? k.private : `${k.private}\n`, { mode: 0o600 }); fs.writeFileSync(PUB, `${k.public.trim()}\n`, { mode: 0o644 });
  }
  return { priv: fs.readFileSync(KEY, 'utf8'), pub: fs.readFileSync(PUB, 'utf8').trim() };
}
export const publicKey = () => { try { return fs.readFileSync(PUB, 'utf8').trim(); } catch { return ''; } };

// ---- session SFTP (ssh2) : UNE seule méthode d'authentification par connexion, une seule tentative ----
function connect(s, { password = null, privateKey = null }) {
  return new Promise((resolve, reject) => {
    const conn = new Client(); let hostKey = null; let done = false;
    const fail = (e) => { if (done) return; done = true; try { conn.end(); } catch {} reject(e); };
    conn.on('ready', () => conn.sftp((e, sftp) => { if (e) return fail(e); done = true; resolve({ conn, sftp, hostKey }); }));
    conn.on('error', fail);
    conn.connect({ host: s.host, port: Number(s.port) || 22, username: s.user, readyTimeout: 20000, tryKeyboard: false, hostVerifier: (k) => { hostKey = k; return true; },
      authHandler: [password != null ? { type: 'password', username: s.user, password } : { type: 'publickey', username: s.user, key: privateKey }] });
  });
}
const p = (fn, ...a) => new Promise((res, rej) => fn(...a, (e, r) => (e ? rej(e) : res(r))));
const knownHostsLine = (s, blob) => { const len = blob.readUInt32BE(0); const type = blob.subarray(4, 4 + len).toString('ascii'); return `${Number(s.port) === 22 ? s.host : `[${s.host}]:${s.port}`} ${type} ${blob.toString('base64')}\n`; };

/** Dépose la clé publique avec le mot de passe (une fois), vérifie l'accès par clé, crée le dossier distant, teste l'écriture.
 *  Renvoie la ligne known_hosts du serveur distant. */
export async function prepareRemote(s, password) {
  const { priv, pub } = ensureKey(); const body = pub.split(/\s+/).slice(0, 2).join(' ');
  if (password) {
    let c; try { c = await connect(s, { password }); } catch (e) { throw new Error(/authentication/i.test(e.message) ? 'mot de passe SFTP refusé par le serveur distant' : `connexion SFTP impossible : ${e.message}`); }
    try {
      const { sftp } = c;
      await p(sftp.mkdir.bind(sftp), '.ssh').catch(() => {}); await p(sftp.chmod.bind(sftp), '.ssh', 0o700).catch(() => {});
      let cur = ''; try { cur = String(await p(sftp.readFile.bind(sftp), '.ssh/authorized_keys')); } catch {}
      if (!cur.includes(body)) {
        try { await p(sftp.writeFile.bind(sftp), '.ssh/authorized_keys', `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${pub}\n`, { mode: 0o600 }); await p(sftp.chmod.bind(sftp), '.ssh/authorized_keys', 0o600).catch(() => {}); }
        catch (e) { throw new Error(`impossible d'écrire .ssh/authorized_keys sur le serveur distant (${e.message}) — ajoutez la clé publique affichée dans le panel aux clés autorisées de ce compte, puis cliquez sur « Reconnecter »`); }
      }
    } finally { try { c.conn.end(); } catch {} }
  }
  let c; try { c = await connect(s, { privateKey: priv }); } catch (e) {
    throw new Error(/authentication/i.test(e.message) ? (password ? 'clé déposée mais refusée par le serveur distant (authentification par clé désactivée ?)' : 'clé SSH non autorisée sur le serveur distant : saisissez le mot de passe (utilisé une seule fois pour déposer la clé) ou ajoutez la clé publique affichée aux clés autorisées du compte') : `connexion SFTP impossible : ${e.message}`);
  }
  try {
    const { sftp } = c; const parts = s.path.split('/').filter(Boolean); let cur = '';
    for (const part of parts) { cur += `/${part}`; await p(sftp.mkdir.bind(sftp), cur).catch(() => {}); }
    const dir = s.path === '/' ? '' : s.path.replace(/\/+$/, '');
    try { const st = await p(sftp.stat.bind(sftp), dir || '/'); if (!st.isDirectory()) throw new Error('n\'est pas un dossier'); } catch (e) { throw new Error(`dossier distant ${s.path} inaccessible (${e.message})`); }
    const probe = `${dir}/.iptv-write-test-${config.serverId}`;
    try { await p(sftp.writeFile.bind(sftp), probe, 'ok'); await p(sftp.unlink.bind(sftp), probe); } catch (e) { throw new Error(`écriture refusée dans ${s.path} (${e.message})`); }
    return knownHostsLine(s, c.hostKey);
  } finally { try { c.conn.end(); } catch {} }
}

const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const writeState = (st) => { try { fs.writeFileSync(STATE, JSON.stringify(st)); } catch {} };
let last = { error: '', busy: false, warned: false, step: '' };
async function publish() {
  const cfg = replayConfig(); const root = archiveRoot(); const mounted = cfg.mode === 'sftp' ? sftpMounted() : true;
  let free = '', total = '';
  try { if (mounted) { const s = fs.statfsSync(root); if (s.blocks) { free = String(s.bavail * s.bsize); total = String(s.blocks * s.bsize); } } } catch {}
  await redis.hset(`server:${config.serverId}:archive_storage`, { mode: cfg.mode, root: cfg.mode === 'sftp' ? `${cfg.sftp.user}@${cfg.sftp.host}:${cfg.sftp.path}` : root, mounted: mounted ? '1' : '0', free, total, error: last.error || '', step: last.step || '', pubkey: publicKey(), checked: String(Date.now()) }).catch(() => {});
  await redis.expire(`server:${config.serverId}:archive_storage`, 300).catch(() => {});
}
export async function reconcileArchiveStorage() {
  if (last.busy) return; last.busy = true;
  try {
    const cfg = replayConfig(); const st = readState();
    const nonce = (await redis.get(`server:${config.serverId}:replay_apply`).catch(() => null)) || '';
    if (cfg.mode === 'sftp') {
      const s = cfg.sftp; const bad = validSftp(s);
      if (bad) { last.error = bad; return; }
      const hash = crypto.createHash('sha1').update(JSON.stringify([s.host, s.port, s.user, s.path])).digest('hex');
      const unit = fs.existsSync(UNIT);
      if (st.hash === hash && st.ok && unit && (st.nonce === nonce || !nonce)) {
        if (sftpMounted()) { if (last.warned) sysLog('system', `Replay : montage SFTP rétabli sur le serveur ${config.serverId}`, { meta: { server_id: config.serverId } }); last.error = ''; last.warned = false; try { fs.unlinkSync(FAILS); } catch {} }
        else { last.error = 'montage SFTP inactif — reconnexion automatique en cours (délais croissants)'; if (!last.warned) { last.warned = true; sysLog('system', `Replay : le montage SFTP est tombé sur le serveur ${config.serverId} — enregistrement suspendu, reconnexion automatique`, { level: 'warn', meta: { server_id: config.serverId } }); } }
      } else if (st.hash === hash && st.ok === false && (st.nonce === nonce || !nonce)) {
        last.error = st.error || 'connexion SFTP en échec'; // pas de nouvelle tentative automatique après un échec (anti-fail2ban) : « Reconnecter » dans le panel
      } else {
        const pwKey = `server:${config.serverId}:replay_sftp_pw`;
        let pw = await redis.get(pwKey).catch(() => null); if (pw) await redis.del(pwKey).catch(() => {});
        if (!pw && cfg.legacy) pw = String(getSetting('archive_sftp_password', '') || '') || null; // réglage global de la 1.1.3 : sert une fois à déposer la clé
        last.step = 'connexion au serveur distant…'; last.error = ''; await publish();
        try {
          const kh = await prepareRemote(s, pw);
          last.step = 'montage du dossier distant…'; await publish();
          fs.writeFileSync(CONF, `HOST=${s.host}\nPORT=${s.port}\nUSER=${s.user}\nREMOTE=${s.path}\nKEY_B64=${Buffer.from(ensureKey().priv).toString('base64')}\nKH_B64=${Buffer.from(kh).toString('base64')}\n`, { mode: 0o600 });
          try { fs.unlinkSync(FAILS); } catch {}
          const r = await helper(['archive-mount']);
          try { fs.unlinkSync(CONF); } catch {}
          if (r.code !== 0) throw new Error(r.out.slice(-400) || 'montage impossible');
          writeState({ hash, ok: true, nonce }); last.error = ''; last.warned = false;
          setTimeout(() => scanReplayUsage().catch(() => {}), 5000).unref();
          sysLog('system', `Replay : SFTP ${s.user}@${s.host}:${s.path} connecté par clé SSH et monté sur le serveur ${config.serverId} (${r.out.split('\n').pop()})`, { meta: { server_id: config.serverId } });
        } catch (e) {
          try { fs.unlinkSync(CONF); } catch {}
          last.error = e.message; writeState({ hash, ok: false, nonce, error: e.message });
          sysLog('system', `Replay : connexion SFTP impossible sur le serveur ${config.serverId} — ${e.message}`, { level: 'error', meta: { server_id: config.serverId } });
        } finally { last.step = ''; }
      }
    } else {
      if (st.hash || fs.existsSync(UNIT)) { const r = await helper(['archive-umount'], 60000); writeState({}); sysLog('system', `Replay : stockage local sur le serveur ${config.serverId} (${r.out.split('\n').pop() || 'SFTP démonté'})`, { meta: { server_id: config.serverId } }); }
      const dir = localArchiveDir(); let ok = false;
      try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); ok = true; } catch {}
      if (!ok && dir !== defaultArchiveDir()) { const r = await helper(['archive-dir', dir], 30000); try { fs.accessSync(dir, fs.constants.W_OK); ok = true; } catch {} if (!ok) last.error = `dossier ${dir} inaccessible en écriture (${r.out.split('\n').pop() || 'droits'})`; }
      if (ok) last.error = '';
    }
  } catch (e) { last.error = e.message; } finally { last.busy = false; await publish(); }
}

// ---- occupation disque des replays (par flux), publiée toutes les 5 min ----
let scanning = false;
export async function scanReplayUsage() {
  if (scanning || !archiveReady()) return; scanning = true;
  try {
    const root = archiveRoot(); const streams = {}; let total = 0;
    let dirs = []; try { dirs = (await fs.promises.readdir(root)).filter((d) => /^\d+$/.test(d)); } catch {}
    // 3.13.5 — stockage SFTP partagé : un edge ne mesure que les chaînes qu'il archive (avant : chaque serveur interrogeait chaque fichier de toute l'archive, toutes les 5 min, à travers le réseau)
    if (replayConfig().mode === 'sftp' && config.isEdge) { const own = new Set(archivingIds().map(String)); dirs = dirs.filter((d) => own.has(d)); }
    for (const d of dirs) {
      let files = []; try { files = (await fs.promises.readdir(path.join(root, d))).filter((f) => /^\d+\.ts$/.test(f)); } catch { continue; }
      let bytes = 0, first = 0, lastT = 0;
      for (const f of files) { const t = Number(f.slice(0, -3)); if (!first || t < first) first = t; if (t > lastT) lastT = t; }
      // taille estimée sur 24 fichiers répartis (les fichiers minute d'une chaîne ont tous à peu près le même poids) au lieu d'interroger chaque fichier
      const step = Math.max(1, Math.floor(files.length / 24)); let seen = 0, sum = 0;
      for (let i = 0; i < files.length; i += step) { try { sum += (await fs.promises.stat(path.join(root, d, files[i]))).size; seen++; } catch {} }
      bytes = seen ? Math.round((sum / seen) * files.length) : 0;
      if (files.length) { streams[d] = { bytes, files: files.length, first, last: lastT }; total += bytes; }
    }
    await redis.set(`server:${config.serverId}:replay_usage`, JSON.stringify({ at: Date.now(), total, streams }), 'EX', 1200).catch(() => {});
  } finally { scanning = false; }
}
export function startArchiveStorage() {
  setTimeout(() => reconcileArchiveStorage(), 3000).unref();
  setInterval(() => reconcileArchiveStorage(), 10000).unref();
  setTimeout(() => scanReplayUsage().catch(() => {}), 25000).unref();
  setInterval(() => scanReplayUsage().catch(() => {}), 300000).unref();
}

/** Vue d'ensemble pour le panel : configuration + état + occupation de chaque serveur */
export async function replayOverview(servers) {
  const out = [];
  for (const s of servers) {
    const h = await redis.hgetall(`server:${s.id}:archive_storage`).catch(() => null);
    let usage = null; try { usage = JSON.parse(await redis.get(`server:${s.id}:replay_usage`)); } catch {}
    const cfg = replayConfig(s.id);
    out.push({ id: s.id, name: s.name, type: s.type, config: { mode: cfg.mode, dir: cfg.dir, sftp: cfg.sftp }, default_dir: defaultArchiveDir(),
      status: { known: !!(h && h.checked), mode: h?.mode || null, root: h?.root || null, mounted: h?.mounted === '1', free: h?.free ? Number(h.free) : null, total: h?.total ? Number(h.total) : null, error: h?.error || '', step: h?.step || '', pubkey: h?.pubkey || '', checked: h?.checked ? Number(h.checked) : null },
      usage: usage ? { at: usage.at, total: usage.total, streams: usage.streams } : null });
  }
  return out;
}
export { SFTP_MOUNT };
