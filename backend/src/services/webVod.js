// Sessions VOD HLS du lecteur web (espace client) : un FFmpeg à la demande par jeton de lecture qui remuxe / réencode un fichier
// local en HLS « event » (playlist complète → seek dans la partie déjà produite) dans <dataDir>/webvod/<token>/.
//  - 1 session par jeton ; `?start=<s>` relance une nouvelle session (-ss) pour reprendre loin dans le fichier
//  - arrêt 90 s après le dernier accès (horodatage Redis web:vod:<token>:last, posé par les routes HTTP de n'importe quel worker)
//  - nettoyage du dossier à l'arrêt et au démarrage du panel (sessions d'une instance précédente)
// Ces fonctions s'exécutent dans le processus qui possède les FFmpeg (principal / unique) — voir streamManager.js (RPC).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { sysLog } from '../lib/logger.js';
import { endConnection } from './lineAuth.js';
import { vodTranscodeArgs } from './vodProbe.js';

export const IDLE_MS = 90_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
const sessions = new Map(); // token -> { child, pid, dir, start, startedAt, file, info, key }
let gcTimer = null;

export const webVodRoot = () => path.join(config.dataDir, 'webvod');
export const webVodDir = (token) => path.join(webVodRoot(), token);
export const lastKey = (token) => `web:vod:${token}:last`;
export const dirKey = (token) => `web:vod:${token}:dir`;
/** Dossier de la session courante d'un jeton (lu par les routes HTTP de n'importe quel worker) */
export async function currentVodDir(token) { if (!TOKEN_RE.test(token)) return null; const d = await redis.get(dirKey(token)).catch(() => null); return d && d.startsWith(webVodDir(token)) ? d : null; }

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function killSession(token, reason = '', signal = 'SIGTERM') {
  const s = sessions.get(token); if (!s) return false;
  sessions.delete(token);
  try { process.kill(s.pid, signal); } catch {}
  // chaque session a son propre sous-dossier (<token>/<horodatage>) : la suppression différée de l'ancienne session
  // (après SIGKILL) ne peut plus effacer le dossier d'une nouvelle session lancée entre-temps (seek → chargement infini)
  setTimeout(() => { try { process.kill(s.pid, 'SIGKILL'); } catch {} try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch {} }, 2000).unref();
  try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch {}
  if (!sessions.has(token)) { redis.del(lastKey(token), dirKey(token)).catch(() => {}); try { fs.rmSync(webVodDir(token), { recursive: true, force: true }); } catch {} }
  // la connexion de lecture associée (Connexions du panel) se termine avec la session
  // (pas si une nouvelle session du même jeton a pris le relais : elle réutilise la connexion)
  redis.get(`web:vod:${token}:conn`).then((c) => { if (sessions.has(token)) return; if (c) endConnection(c).catch(() => {}); return redis.del(`web:vod:${token}:conn`); }).catch(() => {});
  if (reason) sysLog('vod', `Lecteur web : session VOD ${token.slice(0, 8)}… arrêtée (${reason})`, { meta: { token: token.slice(0, 8) } });
  return true;
}

/**
 * Démarre (ou réutilise) la session HLS d'un jeton. `file` vient de la base (jamais d'une entrée utilisateur), `info` = sonde vodProbe.
 * Retourne { dir, start, ready, playlist }.
 */
/** Image clé ≤ start (s) de la piste vidéo : un `-ss` en copie vidéo démarre de toute façon à cette image clé, mais l'audio, lui,
 *  démarre exactement à `start` → avec l'audio copié, FFmpeg recalait les deux à 0 : décalage son / image = distance à l'image clé
 *  (jusqu'à 10 s), à chaque seek / changement de langue. On cale donc la session sur l'image clé : audio et vidéo partent ensemble,
 *  et le lecteur se positionne localement sur la position demandée. */
export async function keyframeBefore(file, start, remote = false) {
  if (!(start > 0)) return 0;
  const args = ['-v', 'error', ...(remote ? ['-user_agent', 'NetCast-WebVod'] : []), '-read_intervals', `${start}%+#1`, '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,dts_time,flags', '-of', 'csv=p=0', file];
  try {
    const out = await new Promise((res, rej) => execFile(config.ffprobe || 'ffprobe', args, { timeout: 10000, maxBuffer: 1 << 20 }, (e, so) => (e ? rej(e) : res(so))));
    const line = String(out).split('\n').find((l) => l.trim()); if (!line) return null;
    const [pts, dts, flags] = line.split(','); const t = Number(pts) || Number(dts);
    if (!Number.isFinite(t) || !/K/.test(flags || '')) return null;
    return Math.max(0, Math.min(start, Math.floor(t)));
  } catch { return null; }
}

export async function ensureVodSession(token, file, { start = 0, info = null, connId = null, caps = null, audio = null } = {}) {
  audio = Number.isInteger(Number(audio)) && audio !== null && audio !== '' ? Number(audio) : null; // index du flux audio choisi (-map 0:<index>), null = piste par défaut
  if (!TOKEN_RE.test(token)) throw new Error('jeton invalide');
  const requested = Math.max(0, Math.floor(Number(start) || 0));
  start = requested;
  const remoteSrc = /^https?:\/\//i.test(String(file));
  if (requested > 0) {
    // une session déjà calée sur une image clé qui couvre la position demandée : on la garde (seek local côté lecteur)
    const prev = sessions.get(token);
    if (prev && prev.start <= requested && prev.requested != null && requested - prev.start < 12 && pidAlive(prev.pid)) start = prev.start;
    else { const kf = await keyframeBefore(file, requested, remoteSrc); if (kf != null) start = kf; }
  }
  const cur = sessions.get(token);
  const capsKey = JSON.stringify({ hevc: caps?.hevc === true, hevc10: caps?.hevc10 === true, audio }); // navigateur différent (HEVC / pas HEVC) ou autre piste audio → nouvelle session
  const same = cur && cur.start === start && cur.capsKey === capsKey;
  if (same && pidAlive(cur.pid)) { await touchVodSession(token, connId); return state(cur); }
  if (same && cur.finished) { await touchVodSession(token, connId); return state(cur); } // FFmpeg terminé normalement : playlist complète
  if (cur) killSession(token, start !== cur.start ? `reprise à ${start} s` : cur.capsKey !== capsKey ? 'capacités navigateur / piste audio différentes' : 'processus terminé');
  const remote = /^https?:\/\//i.test(String(file));
  if (!remote && !fs.existsSync(file)) throw new Error('fichier introuvable');
  const dir = path.join(webVodDir(token), String(Date.now()));
  fs.mkdirSync(dir, { recursive: true });
  const track = audio != null ? (info?.audios || []).find((a) => a.index === audio) : null;
  const infoSel = track ? { ...info, audio: { codec: track.codec, channels: track.channels } } : info; // décision copie / AAC sur la piste choisie
  const { video, audio: audioArgs, reason } = vodTranscodeArgs(infoSel, caps);
  const fmp4 = video[1] === 'copy' && (info?.video?.codec || '') === 'hevc';
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'warning', '-y', '-fflags', '+genpts+discardcorrupt',
    ...(remote ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-rw_timeout', '20000000', '-user_agent', 'NetCast-WebVod'] : []), ...(start > 0 ? ['-ss', String(start)] : []), '-i', file,
    '-map', '0:v:0', '-map', track ? `0:${track.index}` : '0:a:0?', '-sn', '-dn', ...video, ...audioArgs, '-max_muxing_queue_size', '2048',
    '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'event', '-hls_list_size', '0', '-hls_flags', 'independent_segments',
    // HEVC copié : segments fMP4 (Safari / iOS n'acceptent le HEVC qu'en fMP4 ; hls.js les lit aussi) ; sinon MPEG-TS comme avant
    ...(fmp4 ? ['-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', path.join(dir, 'seg_%05d.m4s')] : ['-hls_segment_type', 'mpegts', '-hls_segment_filename', path.join(dir, 'seg_%05d.ts')]),
    path.join(dir, 'index.m3u8')];
  let logFd = null; try { logFd = fs.openSync(path.join(dir, 'ffmpeg.log'), 'a'); fs.writeSync(logFd, `==== ${new Date().toISOString()} ${config.ffmpeg} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n`); } catch {}
  const child = spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', logFd ?? 'ignore'], detached: true });
  child.unref(); if (logFd != null) fs.closeSync(logFd);
  const s = { child, pid: child.pid, dir, start, requested, startedAt: Date.now(), file, info, finished: false, capsKey };
  sessions.set(token, s);
  await redis.set(dirKey(token), dir, 'EX', 600).catch(() => {});
  try { fs.writeFileSync(path.join(dir, 'ffmpeg.pid'), JSON.stringify({ pid: child.pid, serverId: config.serverId, startedAt: s.startedAt })); } catch {}
  child.on('exit', (code) => { if (sessions.get(token) !== s) return; s.finished = true; s.exitCode = code; if (code) sysLog('vod', `Lecteur web : FFmpeg de la session VOD ${token.slice(0, 8)}… terminé (code ${code})`, { level: 'warn', meta: { file: path.basename(file) } }); });
  await touchVodSession(token, connId);
  sysLog('vod', `Lecteur web : session VOD HLS démarrée (${path.basename(file)}${start ? `, à ${start} s${requested !== start ? ` (image clé avant ${requested} s)` : ''}` : ''}, vidéo ${reason ? `réencodée (${reason})` : 'copy'}, audio ${audioArgs[1] || '—'}${audio != null ? ` (piste ${audio})` : ''})`, { meta: { file: path.basename(file), start } });
  if (!gcTimer) startWebVod();
  return state(s);
}
function state(s) { const pl = path.join(s.dir, 'index.m3u8'); let ready = false; try { ready = fs.existsSync(pl) && /\.(ts|m4s)/.test(fs.readFileSync(pl, 'utf8')); } catch {} return { dir: s.dir, start: s.start, ready, finished: !!s.finished, pid: s.pid }; }

/** Dernier accès (appelé par les routes HTTP, dans n'importe quel processus) */
export async function touchVodSession(token, connId = null) {
  if (!TOKEN_RE.test(token)) return;
  const pipe = redis.pipeline();
  pipe.set(lastKey(token), String(Date.now()), 'EX', 600); pipe.expire(dirKey(token), 600);
  if (connId) pipe.set(`web:vod:${token}:conn`, connId, 'EX', 600);
  await pipe.exec().catch(() => {});
}
export function vodSessionState(token) { const s = sessions.get(token); return s ? state(s) : null; }
export const stopVodSession = (token) => killSession(token, 'arrêt demandé');

/** GC : sessions sans accès depuis 90 s (ou dont le jeton a expiré) → arrêt + suppression du dossier */
export async function reconcileVodSessions() {
  for (const [token, s] of [...sessions]) {
    const last = Number(await redis.get(lastKey(token)).catch(() => 0)) || s.startedAt;
    if (Date.now() - last > IDLE_MS) { killSession(token, `inactive depuis ${Math.round((Date.now() - last) / 1000)} s`); continue; }
    if (!(await redis.exists(`cpt:${token}`).catch(() => 1))) { killSession(token, 'jeton expiré'); continue; }
    if (!s.finished && !pidAlive(s.pid)) s.finished = true;
  }
}

/** Au démarrage : tue les FFmpeg d'une instance précédente et vide le dossier des sessions. */
export function cleanupWebVodDir() {
  const root = webVodRoot(); let killed = 0;
  let dirs = []; try { dirs = fs.readdirSync(root); } catch { return 0; }
  for (const d of dirs) {
    if (sessions.has(d)) continue;
    let subs = []; try { subs = fs.readdirSync(path.join(root, d)); } catch {}
    for (const sub of [d, ...subs.map((x) => path.join(d, x))]) { try { const meta = JSON.parse(fs.readFileSync(path.join(root, sub, 'ffmpeg.pid'), 'utf8')); if (meta.serverId === config.serverId && pidAlive(meta.pid)) { process.kill(meta.pid, 'SIGTERM'); killed++; } } catch {} }
    try { fs.rmSync(path.join(root, d), { recursive: true, force: true }); } catch {}
  }
  return killed;
}
export function startWebVod() {
  if (gcTimer) return;
  try { fs.mkdirSync(webVodRoot(), { recursive: true }); } catch {}
  const killed = cleanupWebVodDir(); if (killed) sysLog('vod', `Lecteur web : ${killed} session(s) VOD de l'instance précédente arrêtée(s)`);
  gcTimer = setInterval(() => reconcileVodSessions().catch(() => {}), 15_000); gcTimer.unref();
}
/** Arrêt du panel : les sessions VOD ne survivent pas (contrairement aux flux live) */
export function stopAllVodSessions() { for (const t of [...sessions.keys()]) killSession(t, '', 'SIGKILL'); } // arrêt du panel : immédiat
export const vodSessionCount = () => sessions.size;
