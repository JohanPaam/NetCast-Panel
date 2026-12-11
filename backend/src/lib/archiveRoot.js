// Emplacement des archives replay / catch-up — réglé PAR SERVEUR (v1.1.4, Paramètres → Replay) :
//   réglage `replay_storage` = { "<id serveur>": { mode: 'local' | 'sftp', dir: '/chemin/local', sftp: { host, port, user, path } } }
//   - local : dossier du serveur (vide = <DATA_DIR>/archive) ;
//   - sftp  : dossier distant monté par sshfs sur SFTP_MOUNT (service systemd iptv-archive-sftp, authentification par clé SSH
//             propre au serveur — voir services/archiveStorage.js).
// Sans entrée pour ce serveur, on retombe sur les anciens réglages globaux (≤ 1.1.3) pour ne rien casser à la mise à jour.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getSetting } from './settings.js';

export const SFTP_MOUNT = '/mnt/iptv-archive';
export const validDir = (d) => typeof d === 'string' && /^\/[A-Za-z0-9._\/-]+$/.test(d) && !d.includes('..') && !/^\/(etc|usr|bin|sbin|boot|proc|sys|dev|lib|lib64|run|root)(\/|$)/.test(d);
export const defaultArchiveDir = () => path.join(config.dataDir, 'archive');

function legacyConfig(serverId) {
  let dir = '';
  for (const part of String(getSetting('archive_dir_by_server', '') || '').split(/[,;\n]+/)) { const m = /^\s*(\d+)\s*=\s*(\S+)\s*$/.exec(part); if (m && Number(m[1]) === Number(serverId) && validDir(m[2])) dir = m[2]; }
  if (!dir) dir = String(getSetting('archive_dir', '') || '').trim();
  const host = String(getSetting('archive_sftp_host', '') || '').trim();
  return { mode: getSetting('archive_storage', 'local') === 'sftp' && host ? 'sftp' : 'local', dir, sftp: { host, port: Number(getSetting('archive_sftp_port', 22)) || 22, user: String(getSetting('archive_sftp_user', '') || '').trim(), path: String(getSetting('archive_sftp_path', '') || '').trim() || '/' }, legacy: true };
}
/** Configuration replay d'un serveur (par défaut : celui-ci) */
export function replayConfig(serverId = config.serverId) {
  const all = getSetting('replay_storage', null); const c = all && typeof all === 'object' ? all[String(serverId)] : null;
  if (!c) return legacyConfig(serverId);
  const s = c.sftp || {};
  return { mode: c.mode === 'sftp' && s.host ? 'sftp' : 'local', dir: String(c.dir || '').trim(), sftp: { host: String(s.host || '').trim(), port: Number(s.port) || 22, user: String(s.user || '').trim(), path: String(s.path || '').trim() || '/' } };
}
export const storageMode = () => replayConfig().mode;
export function localArchiveDir() { const d = replayConfig().dir.replace(/\/+$/, ''); return d && validDir(d) ? d : defaultArchiveDir(); }
export const archiveRoot = () => (storageMode() === 'sftp' ? SFTP_MOUNT : localArchiveDir());
/** Le montage SFTP est-il actif (vu depuis ce processus) ? */
export function sftpMounted() {
  try { return fs.readFileSync('/proc/self/mounts', 'utf8').split('\n').some((l) => { const f = l.split(' '); return f[1] === SFTP_MOUNT && /^fuse/.test(f[2] || ''); }); } catch { return false; }
}
/** Peut-on écrire / lire les archives ? (en SFTP : seulement si le montage est actif — sinon on écrirait sur le disque local, sous le point de montage) */
export const archiveReady = () => storageMode() === 'local' || sftpMounted();
/** Espace libre (octets) ; Infinity si inconnu (certains serveurs SFTP ne renseignent pas statfs : ne jamais purger sur un 0 fictif) */
export function archiveFree(p) { try { const s = fs.statfsSync(p); if (!s.blocks) return Infinity; return s.bavail * s.bsize; } catch { return Infinity; } }
