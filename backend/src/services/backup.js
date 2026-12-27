// Sauvegardes PostgreSQL : pg_dump compressé (gzip), rétention locale, envoi vers plusieurs serveurs SFTP (table backup_remotes,
// rétention par serveur),
// planification toutes les X minutes, téléchargement à la demande, inspection / test / restauration.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { Client as SshClient } from 'ssh2';
import { config } from '../config.js';
import { query, one, many, pool } from '../db/pool.js';
import { getSetting, setSetting, loadSettings } from '../lib/settings.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { sysLog } from '../lib/logger.js';
import { redis, cacheDelPattern } from '../lib/redis.js';
import { pgConn } from '../lib/pgconn.js';
import { migrate } from '../db/migrate.js';

export const backupDir = () => path.join(config.dataDir, 'backups');
let running = false;

/** Ligne d'en-tête ajoutée à chaque dump généré par le panel (lue par inspectDump). */
const VERSION_HEADER = () => `-- NetCast version ${config.version}\n`;

const BACKUP_SKIP_DATA = ['epg_programmes', 'server_stats', 'geo_bases'];
// Budget CPU de la sauvegarde (3.4.2) : la somme pg_dump + gzip + processus PostgreSQL qui exécute les COPY est mesurée toutes les
// 2 s dans /proc, et le débit est ajusté pour qu'elle reste sous backup_cpu_percent (défaut 20 % d'UN cœur). Un débit fixe ne
// suffisait pas : sur certaines bases (grosses fiches JSON), PostgreSQL consommait un demi-cœur pour quelques Mo/s.
const RATE_MIN = 128 * 1024, RATE_MAX = 32 * 1024 * 1024, RATE_START = 1024 * 1024;
const procTicks = (pid) => { try { const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); const f = raw.slice(raw.lastIndexOf(')') + 2).split(' '); return Number(f[11]) + Number(f[12]); } catch { return 0; } };
/** Nouveau débit d'après le CPU mesuré : proportionnel, au plus ÷2 ou ×1,5 par mesure, borné */
export const nextBackupRate = (rate, cpu, target) => Math.max(RATE_MIN, Math.min(RATE_MAX, Math.round(rate * Math.max(0.5, Math.min(1.5, target / Math.max(cpu, 1))))));
// 3.18.0 — une seule sauvegarde à la fois, tous processus confondus (sauvegarde planifiée dans le processus principal, sauvegarde
// manuelle, téléchargement et sauvegarde avant mise à jour dans les workers) : deux pg_dump en parallèle se ralentissaient l'un l'autre.
const DUMP_LOCK = 'backup:dump:lock';
/** Crée un dump gzip et retourne { file, name, size }. `signal` : annulation ; `onProgress({ bytes, seconds })` : chaque seconde. */
export async function createDump(opts = {}) {
  const me = `${process.pid}:${Date.now()}`;
  const got = await redis.set(DUMP_LOCK, me, 'EX', 120, 'NX').catch(() => 'OK'); // Redis injoignable : la sauvegarde n'est pas bloquée
  if (!got) throw Object.assign(new Error('Une sauvegarde de la base est déjà en cours'), { busy: true, statusCode: 409 });
  const beat = setInterval(() => redis.expire(DUMP_LOCK, 120).catch(() => {}), 30000);
  try { return await dumpOnce(opts); }
  finally { clearInterval(beat); await redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0", 1, DUMP_LOCK, me).catch(() => {}); }
}
function dumpOnce({ signal = null, onProgress = null } = {}) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(backupDir(), { recursive: true });
    const name = `iptv-panel-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.sql.gz`;
    const file = path.join(backupDir(), name);
    const out = fs.createWriteStream(file);
    // pg_dump --clean --if-exists : restaurable avec  gunzip -c fichier | psql "$DATABASE_URL"
    // Priorité minimale (nice 19) et compression rapide (gzip -1, ≈ 3 fois moins de CPU que -6 pour un fichier ≈ 15 % plus gros) :
    // la sauvegarde occupait deux cœurs du main à 100 % ; elle cède maintenant le CPU aux flux et au panel. PostgreSQL (COPY) suit
    // le rythme : il ne produit que ce que gzip consomme.
    // 3.4.1 : « nice » ne plafonne rien — sur une machine au repos gzip prenait quand même un cœur entier pendant toute la sauvegarde.
    //  1. les données qui se régénèrent seules ne sont plus sauvegardées (les tables, elles, le sont) : programmes EPG (réimportés au
    //     prochain import) et historique des courbes serveurs. C'est l'essentiel du volume.
    //  2. le débit envoyé à gzip est plafonné et asservi au CPU réellement consommé (voir nextBackupRate ci-dessus).
    const pg = pgConn(config.db.connectionString); // mot de passe dans l'environnement du processus, pas dans ses arguments
    const dump = spawn('nice', ['-n', '19', 'pg_dump', '--no-owner', '--no-privileges', '--clean', '--if-exists', ...BACKUP_SKIP_DATA.map((t) => `--exclude-table-data=${t}`), '--dbname', pg.dbname], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...pg.env } });
    const gz = spawn('nice', ['-n', '19', 'gzip', '-1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let err = '';
    dump.stderr.on('data', (d) => (err += d));
    gz.stdin.write(VERSION_HEADER());
    let sent = 0, t0 = Date.now(), rate = RATE_START;
    const target = Math.max(5, Math.min(100, Number(getSetting('backup_cpu_percent', 20)) || 20));
    let backends = [], lastTicks = null, lastAt = Date.now();
    const ctl = setInterval(async () => {
      if (!backends.length) backends = (await many(`SELECT pid FROM pg_stat_activity WHERE application_name = 'pg_dump' AND datname = current_database()`).catch(() => [])).map((r) => r.pid);
      const now = Date.now(); const ticks = [dump.pid, gz.pid, ...backends].reduce((a, pid) => a + procTicks(pid), 0);
      if (lastTicks != null && ticks >= lastTicks) { rate = nextBackupRate(rate, ((ticks - lastTicks) / ((now - lastAt) / 1000)), target); t0 = now; sent = 0; } // ticks = centièmes de seconde CPU → ticks/s = % d'un cœur
      lastTicks = ticks; lastAt = now;
    }, 2000);
    const started = Date.now(); let failed = false;
    const prog = onProgress ? setInterval(() => { try { onProgress({ bytes: out.bytesWritten, seconds: Math.round((Date.now() - started) / 1000) }); } catch {} }, 1000) : null;
    const stopCtl = () => { clearInterval(ctl); clearInterval(prog); };
    // annulation (page Versions) : pg_dump et gzip arrêtés, fichier partiel supprimé
    let cut = false; const abort = () => { cut = true; try { dump.kill('SIGTERM'); } catch {} try { gz.kill('SIGTERM'); } catch {} };
    if (signal) { if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true }); }
    dump.stdout.on('data', (chunk) => {
      const ok = gz.stdin.write(chunk); sent += chunk.length;
      let wait = t0 + (sent / rate) * 1000 - Date.now();
      if (wait < -1000) { t0 = Date.now(); sent = 0; wait = 0; } // disque lent : pas de rattrapage en rafale ensuite
      if (ok && wait <= 20) return;
      dump.stdout.pause();
      const resume = () => (gz.stdin.writableNeedDrain ? gz.stdin.once('drain', () => dump.stdout.resume()) : dump.stdout.resume());
      if (wait > 20) setTimeout(resume, wait); else resume();
    });
    dump.stdout.on('end', () => gz.stdin.end());
    gz.stdin.on('error', () => {}); // gzip tué après un échec de pg_dump : l'erreur utile est celle de pg_dump
    gz.stdout.pipe(out);
    dump.on('error', (e) => { stopCtl(); reject(new Error('pg_dump introuvable : ' + e.message)); });
    dump.on('exit', (code) => { stopCtl(); if (code !== 0) { failed = true; gz.kill(); fs.rm(file, { force: true }, () => {}); reject(new Error(cut ? 'Sauvegarde annulée' : `pg_dump code ${code} : ${err.slice(-300)}`)); } });
    out.on('finish', () => { if (failed || cut) { fs.rm(file, { force: true }, () => {}); return; } try { resolve({ file, name, size: fs.statSync(file).size }); } catch (e) { reject(e); } });
    out.on('error', reject);
  });
}

// ------------------------------------------------- Serveurs distants (SFTP) ----
// Table backup_remotes : plusieurs destinations SFTP, chacune avec sa propre rétention (retention_days, 0 = illimité).
const DEFAULT_REMOTE_PATH = '/backups/iptv-panel';
/** Seuls les dumps générés par le panel (createDump) sont concernés par la rétention distante. */
const PANEL_DUMP_RE = /^iptv-panel-.*\.sql\.gz$/;

/** Représentation renvoyée à l'API : jamais le mot de passe, seulement has_password. */
export function publicRemote(r) {
  if (!r) return null;
  const { password, ...rest } = r;
  return { ...rest, has_password: !!password };
}

export const listRemotes = async () => (await many('SELECT * FROM backup_remotes ORDER BY id')).map(publicRemote);

/** Ligne brute (mot de passe chiffré inclus) — usage interne. */
export async function getRemote(id) {
  const r = await one('SELECT * FROM backup_remotes WHERE id=$1', [Number(id) || 0]);
  if (!r) throw new Error('Serveur distant introuvable');
  return r;
}

function normalizeRemote(data = {}) {
  const name = String(data.name || '').trim();
  const host = String(data.host || '').trim();
  if (!host) throw new Error('Hôte SFTP requis');
  const port = Math.min(65535, Math.max(1, Number(data.port) || 22));
  const username = String(data.username ?? data.user ?? '').trim() || null;
  const dir = String(data.path || '').trim() || DEFAULT_REMOTE_PATH;
  const retention = data.retention_days === undefined || data.retention_days === null || data.retention_days === '' ? 30 : Math.max(0, Math.floor(Number(data.retention_days) || 0));
  const enabled = data.enabled === undefined ? true : !!data.enabled;
  return { name: name || host, host, port, username, path: dir, retention_days: retention, enabled };
}

/** Crée (sans id) ou met à jour (avec id) un serveur distant. Mot de passe vide à la mise à jour = ancien conservé. */
export async function saveRemote(data = {}) {
  const r = normalizeRemote(data);
  const pwd = data.password ? encrypt(String(data.password)) : null;
  let row;
  if (data.id) {
    row = await one(`UPDATE backup_remotes SET name=$2, host=$3, port=$4, username=$5, password=COALESCE($6, password), path=$7, retention_days=$8, enabled=$9 WHERE id=$1 RETURNING *`,
      [Number(data.id), r.name, r.host, r.port, r.username, pwd, r.path, r.retention_days, r.enabled]);
    if (!row) throw new Error('Serveur distant introuvable');
  } else {
    row = await one(`INSERT INTO backup_remotes (name, host, port, username, password, path, retention_days, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [r.name, r.host, r.port, r.username, pwd, r.path, r.retention_days, r.enabled]);
  }
  return publicRemote(row);
}

export async function deleteRemote(id) {
  const row = await one('DELETE FROM backup_remotes WHERE id=$1 RETURNING id', [Number(id) || 0]);
  if (!row) throw new Error('Serveur distant introuvable');
  return { ok: true };
}

function sftpConnect(remote) {
  const host = remote?.host; if (!host) throw new Error('Hôte SFTP non configuré');
  let password;
  try { password = remote.password ? decrypt(remote.password) : undefined; } catch { throw new Error('Mot de passe SFTP illisible (clé de chiffrement changée ?)'); }
  return new Promise((resolve, reject) => {
    const conn = new SshClient();
    conn.on('ready', () => conn.sftp((e, sftp) => (e ? (conn.end(), reject(e)) : resolve({ conn, sftp }))))
      .on('error', reject)
      .connect({ host, port: Number(remote.port) || 22, username: remote.username || undefined, password: password || undefined, readyTimeout: 20000 });
  });
}
/** Ouvre une session SFTP, exécute fn(sftp) et ferme la connexion quoi qu'il arrive. */
async function withSftp(remote, fn) {
  const { conn, sftp } = await sftpConnect(remote);
  try { return await fn(sftp); } finally { try { conn.end(); } catch {} }
}
const sftpCall = (sftp, method, ...args) => new Promise((resolve, reject) => sftp[method](...args, (e, res) => (e ? reject(e) : resolve(res))));
const ensureDir = async (sftp, dir) => { try { await sftpCall(sftp, 'stat', dir); } catch { await sftpCall(sftp, 'mkdir', dir).catch(() => {}); } };
const remoteDirOf = (remote) => remote.path || DEFAULT_REMOTE_PATH;

async function readRemoteDir(sftp, remote) {
  const dir = remoteDirOf(remote);
  let list;
  try { list = await sftpCall(sftp, 'readdir', dir); } catch (e) { throw new Error(`Dossier distant ${dir} : ${e.message}`); }
  return list.map((f) => ({ name: f.filename, size: f.attrs.size, mtimeSec: f.attrs.mtime || 0, mtime: new Date((f.attrs.mtime || 0) * 1000).toISOString() }));
}

async function uploadSftp(sftp, remote, file, name) {
  const dir = remoteDirOf(remote);
  await ensureDir(sftp, dir);
  await sftpCall(sftp, 'fastPut', file, path.posix.join(dir, name));
}

/**
 * Rétention distante : supprime dans le dossier du serveur les dumps du panel (iptv-panel-*.sql.gz)
 * plus vieux que retention_days (0 = ne rien supprimer). → { deleted, errors }.
 */
export async function applyRemoteRetention(remote, sftp = null) {
  const days = Number(remote.retention_days) || 0;
  if (days <= 0) return { deleted: 0, errors: [] };
  const run = async (s) => {
    const cutoff = Date.now() / 1000 - days * 86400;
    const dir = remoteDirOf(remote);
    const files = (await readRemoteDir(s, remote)).filter((f) => PANEL_DUMP_RE.test(f.name) && f.mtimeSec > 0 && f.mtimeSec < cutoff);
    let deleted = 0; const errors = [];
    for (const f of files) {
      try { await sftpCall(s, 'unlink', path.posix.join(dir, f.name)); deleted++; } catch (e) { errors.push(`${f.name} : ${e.message}`); }
    }
    return { deleted, errors };
  };
  return sftp ? run(sftp) : withSftp(remote, run);
}

/** Envoi d'un dump vers un serveur distant puis rétention ; met à jour last_status/last_error/last_run_at. → { ok, error, deleted } */
async function pushToRemote(remote, file, name) {
  let status = 'ok', error = null, deleted = 0;
  try {
    await withSftp(remote, async (sftp) => {
      await uploadSftp(sftp, remote, file, name);
      try { const r = await applyRemoteRetention(remote, sftp); deleted = r.deleted; if (r.errors.length) sysLog('backup', `Rétention ${remote.name} : ${r.errors.length} suppression(s) échouée(s) — ${r.errors[0]}`, { level: 'warn' }); }
      catch (e) { sysLog('backup', `Rétention ${remote.name} échouée : ${e.message}`, { level: 'warn' }); }
    });
    sysLog('backup', `Sauvegarde ${name} envoyée vers ${remote.name} (${remote.host})${deleted ? `, ${deleted} ancienne(s) supprimée(s)` : ''}`);
  } catch (e) {
    status = 'error'; error = e.message;
    sysLog('backup', `Envoi SFTP vers ${remote.name} (${remote.host}) échoué : ${e.message}`, { level: 'error' });
  }
  await query('UPDATE backup_remotes SET last_status=$2, last_error=$3, last_run_at=now() WHERE id=$1', [remote.id, status, error]).catch(() => {});
  return { ok: status === 'ok', error, deleted };
}

/** Test de connexion : se connecte, crée le dossier si besoin et le lit. `idOrData` = id existant ou { id?, host, port, username, password, path }. */
export async function testRemote(idOrData) {
  let remote;
  if (idOrData && typeof idOrData === 'object') {
    const r = normalizeRemote(idOrData);
    let password = idOrData.password ? encrypt(String(idOrData.password)) : null;
    if (!password && idOrData.id) password = (await getRemote(idOrData.id)).password; // mot de passe non ressaisi : celui en base
    remote = { ...r, password };
  } else remote = await getRemote(idOrData);
  const t0 = Date.now();
  const files = await withSftp(remote, async (sftp) => { await ensureDir(sftp, remoteDirOf(remote)); return readRemoteDir(sftp, remote); });
  const dumps = files.filter((f) => PANEL_DUMP_RE.test(f.name));
  return { ok: true, files: files.length, backups: dumps.length, duration_ms: Date.now() - t0 };
}

/** Liste les sauvegardes *.sql / *.sql.gz du dossier distant d'un serveur : [{ name, size, mtime }] (plus récentes d'abord). */
export async function listRemoteBackups(remoteId) {
  const remote = await getRemote(remoteId);
  const files = await withSftp(remote, (sftp) => readRemoteDir(sftp, remote));
  return files.filter((f) => /\.sql(\.gz)?$/.test(f.name)).map(({ name, size, mtime }) => ({ name, size, mtime })).sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
}

/** Télécharge une sauvegarde distante dans backupDir() (même nom) et retourne le chemin local. */
export async function fetchRemoteBackup(remoteId, name) {
  name = safeName(name);
  const remote = await getRemote(remoteId);
  fs.mkdirSync(backupDir(), { recursive: true });
  const local = path.join(backupDir(), name);
  try {
    await withSftp(remote, (sftp) => sftpCall(sftp, 'fastGet', path.posix.join(remoteDirOf(remote), name), local));
  } catch (e) { try { fs.unlinkSync(local); } catch {} throw new Error('Téléchargement SFTP : ' + e.message); }
  return local;
}

/**
 * Reprise (une seule fois) de l'ancien serveur SFTP unique défini dans les settings backup_remote_* :
 * crée la ligne « SFTP principal » si un hôte était renseigné, puis pose le marqueur backup_remotes_migrated.
 */
export async function migrateLegacyRemote() {
  try {
    const rows = await many(`SELECT key, value FROM settings WHERE key IN ('backup_remotes_migrated','backup_remote_enabled','backup_remote_host','backup_remote_port','backup_remote_user','backup_remote_password','backup_remote_path')`);
    const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (s.backup_remotes_migrated === true) return false;
    const host = String(s.backup_remote_host || '').trim();
    if (host) {
      const existing = await one('SELECT id FROM backup_remotes WHERE host=$1 AND path=$2', [host, String(s.backup_remote_path || '').trim() || DEFAULT_REMOTE_PATH]);
      if (!existing) {
        await saveRemote({ name: 'SFTP principal', host, port: s.backup_remote_port, username: s.backup_remote_user, password: s.backup_remote_password, path: s.backup_remote_path, retention_days: 30, enabled: !!s.backup_remote_enabled });
        sysLog('backup', `Serveur SFTP existant (${host}) repris dans la liste des sauvegardes distantes`);
      }
    }
    await setSetting('backup_remotes_migrated', true);
    return true;
  } catch (e) { sysLog('backup', `Reprise de l'ancien serveur SFTP impossible : ${e.message}`, { level: 'warn' }); return false; }
}

function pruneLocal() {
  const keep = Number(getSetting('backup_keep_local', 10)) || 10;
  // les fichiers importés (upload-*) ou rapatriés ne sont pas concernés : seulement les dumps automatiques du panel
  const files = fs.readdirSync(backupDir()).filter((f) => f.startsWith('iptv-panel-') && f.endsWith('.sql.gz')).sort().reverse();
  for (const f of files.slice(keep)) { try { fs.unlinkSync(path.join(backupDir(), f)); } catch {} }
}

/** Exécute une sauvegarde complète (dump + envoi distant si activé). */
export async function runBackup({ manual = false } = {}) {
  if (running) return { ok: false, error: 'Sauvegarde déjà en cours' };
  running = true;
  try {
    const { file, name, size } = await createDump();
    // Envoi vers chaque serveur distant activé : erreurs indépendantes, statut stocké par serveur
    const remotes = await many('SELECT * FROM backup_remotes WHERE enabled ORDER BY id').catch(() => []);
    const results = [];
    for (const r of remotes) results.push({ id: r.id, name: r.name, host: r.host, ...(await pushToRemote(r, file, name)) });
    const sent = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    const remote = sent > 0;
    const message = failed.length ? failed.map((r) => `${r.name} : ${r.error}`).join(' ; ') : null;
    await query('INSERT INTO backups (filename, size_bytes, status, remote, message) VALUES ($1,$2,$3,$4,$5)', [name, size, message ? 'warning' : 'ok', remote, message]);
    pruneLocal();
    sysLog('backup', `Sauvegarde ${manual ? 'manuelle' : 'automatique'} : ${name} (${(size / 1024).toFixed(0)} Ko${remotes.length ? `, envoyée vers ${sent}/${remotes.length} serveur(s)` : ''})`, { level: failed.length ? 'warn' : 'info' });
    return { ok: true, file, name, size, remote, message, remotes: results };
  } catch (e) {
    if (e.busy) return { ok: false, error: e.message }; // une autre sauvegarde tourne : ce n'est pas un échec à enregistrer
    await query('INSERT INTO backups (filename, status, message) VALUES ($1,$2,$3)', ['—', 'error', e.message]).catch(() => {});
    sysLog('backup', `Sauvegarde échouée : ${e.message}`, { level: 'error' });
    return { ok: false, error: e.message };
  } finally { running = false; }
}

export const listBackups = () => many('SELECT * FROM backups ORDER BY id DESC LIMIT 100');
export function localFiles() {
  try {
    return fs.readdirSync(backupDir()).filter((f) => /\.sql(\.gz)?$/.test(f)).map((f) => { const st = fs.statSync(path.join(backupDir(), f)); return { name: f, size: st.size, mtime: st.mtime.toISOString() }; }).sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  } catch { return []; }
}

/** Nom de fichier sûr (basename, sans / ni ..). Lève une erreur sinon. */
export function safeName(name) {
  const n = String(name || '');
  if (!n || n !== path.basename(n) || n.includes('..') || n.includes('/') || n.includes('\\') || !/\.sql(\.gz)?$/.test(n)) throw new Error('Nom de fichier invalide');
  return n;
}
/** Chemin absolu d'une sauvegarde locale à partir d'un nom (ou d'un chemin déjà absolu dans backupDir). */
export function resolveBackupFile(nameOrPath) {
  const p = path.isAbsolute(nameOrPath) ? path.resolve(nameOrPath) : path.join(backupDir(), safeName(nameOrPath));
  if (!p.startsWith(path.resolve(backupDir()) + path.sep)) throw new Error('Sauvegarde introuvable'); // sécurité : confinement au dossier des sauvegardes
  if (!fs.existsSync(p)) throw new Error('Sauvegarde introuvable');
  return p;
}

// ------------------------------------------------------------ Inspection ----
function isGzip(file) {
  try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(2); fs.readSync(fd, b, 0, 2, 0); fs.closeSync(fd); return b[0] === 0x1f && b[1] === 0x8b; } catch { return false; }
}
function openDump(file) {
  const raw = fs.createReadStream(file);
  return isGzip(file) ? raw.pipe(zlib.createGunzip()) : raw;
}
/**
 * Le fichier est-il une sauvegarde complète ? (3.14.2) Un envoi coupé donne un gzip tronqué ou un SQL sans la ligne de fin de pg_dump ; le
 * restaurer supprimait les tables puis n'en recréait qu'une partie. Lit tout le fichier : rejette si la décompression échoue ou si la fin manque.
 */
export function dumpComplete(file) {
  return new Promise((resolve, reject) => {
    let tail = '';
    openDump(file).on('data', (d) => { tail = (tail + d.toString('latin1')).slice(-4096); })
      .on('error', (e) => reject(new Error(`fichier illisible ou coupé (${e.message})`)))
      .on('end', () => (tail.includes('PostgreSQL database dump complete') ? resolve(true) : reject(new Error('fichier incomplet : la fin de la sauvegarde est absente (envoi interrompu ?)'))));
  });
}
/** Commande shell qui écrit le SQL du dump sur stdout. */
function catCmd(file) { return isGzip(file) ? ['gunzip', ['-c', file]] : ['cat', [file]]; }

const COUNT_TABLES = { lines: 'lines', streams: 'streams', movies: 'movies', series: 'series', users: 'users', servers: 'servers' };

/**
 * Analyse un dump SQL (.sql ou .sql.gz) sans le restaurer.
 * → { kind: 'panel'|'mysql'|'unknown', gz, size, tables: [...], counts: { lines, streams, movies, series, users, servers }, version }
 *   counts : nombre de lignes COPY / INSERT par table (null si la table est absente du dump).
 *   version : ligne « -- NetCast version x.y.z » en tête, sinon la dernière migration présente dans _migrations, sinon null.
 */
export async function inspectDump(file) {
  file = resolveBackupFile(file);
  const size = fs.statSync(file).size;
  const gz = isGzip(file);
  const tables = new Set(); const counts = {}; let version = null; let lastMigration = null; let mysql = false;
  let copyTable = null; // table en cours de COPY ... FROM stdin
  const rl = readline.createInterface({ input: openDump(file), crlfDelay: Infinity });
  let lineNo = 0;
  for await (const line of rl) {
    lineNo++;
    if (copyTable) {
      if (line === '\\.') { copyTable = null; continue; }
      counts[copyTable] = (counts[copyTable] || 0) + 1;
      if (copyTable === '_migrations') { const nm = line.split('\t')[0]; if (nm && (!lastMigration || nm > lastMigration)) lastMigration = nm; }
      continue;
    }
    if (lineNo <= 50) {
      const v = /^--\s*\S+ version\s+(\S+)/i.exec(line); if (v) { version = v[1]; continue; }
      if (/^-- MySQL dump/i.test(line) || /^-- MariaDB dump/i.test(line)) mysql = true;
    }
    if (line.includes('ENGINE=InnoDB') || line.includes('ENGINE=MyISAM')) mysql = true;
    let m;
    if ((m = /^COPY (?:"?public"?\.)?"?([A-Za-z0-9_]+)"? \(.*\) FROM stdin;$/.exec(line))) { copyTable = m[1]; tables.add(m[1]); continue; }
    if ((m = /^CREATE TABLE (?:IF NOT EXISTS )?(?:"?public"?\.)?[`"]?([A-Za-z0-9_]+)[`"]?/.exec(line))) { tables.add(m[1]); continue; }
    if ((m = /^INSERT INTO (?:"?public"?\.)?[`"]?([A-Za-z0-9_]+)[`"]?/.exec(line))) {
      tables.add(m[1]);
      // INSERT multi-lignes (mysqldump) : on compte les tuples "),(" ; sinon 1
      const tuples = (line.match(/\),\(/g) || []).length + 1;
      counts[m[1]] = (counts[m[1]] || 0) + tuples;
      if (m[1] === '_migrations') { const nm = /VALUES\s*\('([^']+)'/.exec(line); if (nm && (!lastMigration || nm[1] > lastMigration)) lastMigration = nm[1]; }
    }
  }
  const has = (t) => tables.has(t);
  const kind = mysql ? 'mysql' : (has('_migrations') && has('lines') && has('streams')) ? 'panel' : 'unknown';
  const c = {}; for (const [k, t] of Object.entries(COUNT_TABLES)) c[k] = has(t) ? (counts[t] || 0) : null;
  return { kind, gz, size, tables: [...tables].sort(), counts: c, version: version || lastMigration || null, name: path.basename(file) };
}

// ------------------------------------------------------------- psql ----
/** Exécute `cat|gunzip fichier | psql url -v ON_ERROR_STOP=0` et renvoie { code, errors: [lignes ERROR], errorCount }. */
function runPsql(file, url, { wrapTx = false, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const [cmd, args] = catCmd(file);
    const pg = pgConn(url); // mot de passe dans l'environnement du processus, pas dans ses arguments
    const psql = spawn('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=0', '--dbname', pg.dbname], { stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env, ...pg.env } });
    const errors = []; let errorCount = 0; let buf = '';
    psql.stderr.on('data', (d) => {
      buf += d;
      let i; while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!l) continue;
        if (/^(ERROR|FATAL|psql:.*ERROR)/.test(l) || /\bERROR:/.test(l)) {
          if (wrapTx && /current transaction is aborted/.test(l)) continue; // cascade après la 1re erreur en mode transaction
          errorCount++; if (errors.length < 20) errors.push(l.slice(0, 400));
        }
        onLine?.(l);
      }
    });
    psql.on('error', (e) => reject(new Error('psql introuvable : ' + e.message)));
    psql.on('close', (code) => resolve({ code, errors, errorCount }));
    psql.stdin.on('error', () => {}); // EPIPE si psql s'arrête avant la fin du flux
    if (wrapTx) psql.stdin.write("BEGIN;\nSET LOCAL lock_timeout = '5s';\n");
    const cat = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    cat.on('error', (e) => { psql.stdin.end(); reject(e); });
    cat.stdout.pipe(psql.stdin, { end: false });
    cat.stdout.on('end', () => { if (wrapTx) psql.stdin.write('\nROLLBACK;\n'); psql.stdin.end(); });
  });
}

function dbUrlFor(dbName) {
  const u = new URL(config.db.connectionString);
  u.pathname = '/' + dbName;
  return u.toString();
}

const ESSENTIAL = ['_migrations', 'settings', 'users', 'lines', 'streams', 'categories', 'servers'];

async function countTables(url) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const { rows } = await c.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`);
    const present = new Set(rows.map((r) => r.table_name));
    const counts = {};
    for (const [k, t] of Object.entries(COUNT_TABLES)) counts[k] = present.has(t) ? Number((await c.query(`SELECT count(*)::int AS n FROM "${t}"`)).rows[0].n) : null;
    const missing = ESSENTIAL.filter((t) => !present.has(t));
    return { counts, missing, tables: [...present].sort() };
  } finally { await c.end().catch(() => {}); }
}

/**
 * « Tester » : restaure le dump dans une base temporaire panel_restore_test_<ts> puis la supprime.
 * Repli sans CREATEDB : rejoue le dump dans une transaction annulée (BEGIN … ROLLBACK) sur la base courante.
 * → { ok, mode: 'tempdb'|'rollback', errors: [≤20], error_count, missing: [...], counts, duration_ms }
 */
export async function testRestore(file) {
  file = resolveBackupFile(file);
  const t0 = Date.now();
  const insp = await inspectDump(file);
  if (insp.kind === 'mysql') return { ok: false, mode: 'none', errors: ['Ce fichier vient d\'un autre panel (dump MySQL) : utilisez Import (XUI / XC_VM / Xtream)'], error_count: 1, missing: [], counts: insp.counts, duration_ms: Date.now() - t0, kind: insp.kind };
  const tmp = `panel_restore_test_${Date.now()}`;
  let created = false;
  try { await pool.query(`CREATE DATABASE "${tmp}"`); created = true; } catch (e) { sysLog('backup', `Test de restauration : CREATE DATABASE impossible (${e.message}), repli transaction annulée`, { level: 'warn' }); }
  try {
    if (created) {
      const url = dbUrlFor(tmp);
      const r = await runPsql(file, url);
      let counts = null; let missing = ESSENTIAL;
      try { const c = await countTables(url); counts = c.counts; missing = c.missing; } catch (e) { r.errors.push('Vérification : ' + e.message); r.errorCount++; }
      if (missing.length) r.errors.unshift(`Tables essentielles absentes : ${missing.join(', ')}`);
      return { ok: r.code === 0 && !r.errorCount && !missing.length, mode: 'tempdb', errors: r.errors.slice(0, 20), error_count: r.errorCount, missing, counts: counts || insp.counts, duration_ms: Date.now() - t0, kind: insp.kind, version: insp.version };
    }
    const r = await runPsql(file, config.db.connectionString, { wrapTx: true });
    const missing = ESSENTIAL.filter((t) => !insp.tables.includes(t));
    if (missing.length) r.errors.unshift(`Tables essentielles absentes du dump : ${missing.join(', ')}`);
    return { ok: r.code === 0 && !r.errorCount && !missing.length, mode: 'rollback', errors: r.errors.slice(0, 20), error_count: r.errorCount, missing, counts: insp.counts, duration_ms: Date.now() - t0, kind: insp.kind, version: insp.version };
  } finally {
    if (created) {
      await pool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, [tmp]).catch(() => {});
      await pool.query(`DROP DATABASE IF EXISTS "${tmp}" WITH (FORCE)`).catch(() => pool.query(`DROP DATABASE IF EXISTS "${tmp}"`).catch((e) => sysLog('backup', `Base temporaire ${tmp} non supprimée : ${e.message}`, { level: 'warn' })));
    }
  }
}

// --------------------------------------------------------- Restauration ----
export const RESTORE_STATUS_KEY = 'restore:status';
export const RESTORE_FLAG_KEY = 'restore:running';
// 3.14.1 — ticket de suivi : la restauration remplace la table des comptes, la session de celui qui l'a lancée cesse donc d'être valable
// en cours de route. Le ticket (aléatoire, remis au lancement) permet de suivre la progression sans session.
export const RESTORE_TICKET_KEY = 'restore:ticket';

async function setStatus(st) { await redis.set(RESTORE_STATUS_KEY, JSON.stringify(st), 'EX', 86400).catch(() => {}); }
/** État de la dernière restauration : { state: 'running'|'done'|'error', step, file, started_at, finished_at, log: [...], error } ou null. */
export async function getRestoreStatus() {
  try { const v = await redis.get(RESTORE_STATUS_KEY); return v ? JSON.parse(v) : null; } catch { return null; }
}

/**
 * Restaure une sauvegarde sur la base courante (config.db.connectionString), en tâche de fond.
 * Retourne immédiatement { ok: true, started: true } (ou { ok: false, error }). Progression : Redis `restore:status`.
 * Étapes : flag restore:running → psql (ON_ERROR_STOP=0) → migrations → purge des caches → settings:changed / streams:changed → sysLog.
 */
export async function restoreBackup(file, { userId = null } = {}) {
  if (await redis.get(RESTORE_FLAG_KEY)) return { ok: false, running: true, error: 'Une restauration est déjà en cours' };
  file = resolveBackupFile(file);
  const insp = await inspectDump(file).catch((e) => { throw new Error(`Fichier de sauvegarde coupé ou illisible (${e.message}) : renvoyez-le`); });
  if (insp.kind === 'mysql') return { ok: false, error: 'Ce fichier vient d\'un autre panel : utilisez Import (XUI / XC_VM / Xtream)' };
  if (insp.kind !== 'panel') return { ok: false, error: 'Ce fichier ne ressemble pas à une sauvegarde NetCast' };
  await redis.set(RESTORE_FLAG_KEY, '1', 'EX', 3600);
  const ticket = crypto.randomBytes(16).toString('hex'); await redis.set(RESTORE_TICKET_KEY, ticket, 'EX', 86400);
  const st = { state: 'running', step: 'start', file: path.basename(file), started_at: new Date().toISOString(), finished_at: null, log: [], error: null, user_id: userId, version: insp.version, counts: insp.counts };
  const log = (m) => { st.log.push(`${new Date().toISOString().slice(11, 19)} ${m}`); if (st.log.length > 200) st.log.splice(0, st.log.length - 200); return setStatus(st); };
  await setStatus(st);
  sysLog('system', `Restauration de la sauvegarde ${st.file} lancée${insp.version ? ` (version ${insp.version})` : ''}`, { level: 'warn', meta: { user_id: userId } });
  // le verrou expire au bout d'une heure : il est prolongé tant que la restauration tourne (une longue restauration n'autorise plus un second lancement)
  const keep = setInterval(() => redis.expire(RESTORE_FLAG_KEY, 3600).catch(() => {}), 60000);
  (async () => {
    try {
      st.step = 'check'; await log('Vérification du fichier (complet et lisible)…');
      await dumpComplete(file);
      // copie de sécurité de la base actuelle AVANT de la remplacer : en cas de problème, elle se restaure depuis Système → Sauvegardes
      st.step = 'backup'; const safety = await createDump(); await log(`Copie de sécurité de la base actuelle : ${safety.name}`);
      st.step = 'psql'; await log(`Import SQL de ${st.file} (${(insp.size / 1024).toFixed(0)} Ko)…`);
      let errLines = 0;
      const r = await runPsql(file, config.db.connectionString, { onLine: (l) => { if (errLines++ < 30) log('psql : ' + l.slice(0, 300)); } });
      await log(`psql terminé (code ${r.code}, ${r.errorCount} erreur(s))`);
      if (r.code !== 0 && r.code !== null) throw new Error(`psql code ${r.code} : ${r.errors[0] || 'erreur inconnue'}`);
      st.step = 'migrate'; await log('Application des migrations manquantes…');
      await migrate();
      st.step = 'cache'; await log('Purge des caches…');
      await cacheDelPattern('papi:*'); await cacheDelPattern('cat:*'); await cacheDelPattern('line:content:*'); await cacheDelPattern('line:auth:*');
      await loadSettings(true).catch(() => {});
      // sauvegarde venant d'un autre serveur : l'IP du main enregistrée dans la base est celle de l'ancien → réalignée sur cette machine
      await import('./serverService.js').then((m) => m.realignMainAddress()).then((c) => c?.length && log(`Adresse du main réalignée : ${c.join(' ; ')}`)).catch(() => {});
      await redis.publish('settings:changed', '*'); await redis.publish('streams:changed', JSON.stringify({ reason: 'restore' }));
      st.state = 'done'; st.step = 'done'; st.finished_at = new Date().toISOString(); st.errors = r.errors; st.error_count = r.errorCount;
      await log(`Restauration terminée${r.errorCount ? ` avec ${r.errorCount} erreur(s) SQL ignorée(s)` : ''}`);
      sysLog('system', `Sauvegarde ${st.file} restaurée (${r.errorCount} erreur(s) SQL ignorée(s))`, { level: r.errorCount ? 'warn' : 'info', meta: { user_id: userId, errors: r.errors } });
    } catch (e) {
      st.state = 'error'; st.error = e.message; st.finished_at = new Date().toISOString();
      await log('ERREUR : ' + e.message);
      sysLog('system', `Restauration de ${st.file} échouée : ${e.message}`, { level: 'error', meta: { user_id: userId } });
    } finally {
      clearInterval(keep);
      await redis.del(RESTORE_FLAG_KEY).catch(() => {});
    }
  })();
  return { ok: true, started: true, file: st.file, ticket };
}

export function startBackupScheduler() {
  let last = Date.now();
  migrateLegacyRemote(); // reprise unique de l'ancien serveur SFTP (settings backup_remote_*)
  setInterval(async () => {
    if (!getSetting('backup_enabled', false)) return;
    const every = Math.max(5, Number(getSetting('backup_interval_minutes', 360)) || 360) * 60000;
    if (Date.now() - last < every) return;
    last = Date.now();
    await runBackup();
  }, 60000).unref();
}
