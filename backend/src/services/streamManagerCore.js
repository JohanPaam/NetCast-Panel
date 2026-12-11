// ============================================================
//  StreamManager — pilote les processus FFmpeg des flux live
//  - un processus FFmpeg par flux, sortie HLS (segments .ts + index.m3u8)
//  - failover entre sources, auto-restart avec back-off, historique des redémarrages
//  - on-demand : démarré à la première requête, arrêté après inactivité
//  - démarrage rapide : prêt dès les premiers octets du 1er segment
//  - processus détachés + ADOPTION au redémarrage du panel (mise à jour sans couper les flux)
//  - relais entre serveurs : un serveur peut prendre sa source depuis un serveur "maître"
//  - mapping des pistes (vidéo / audio / sous-titres) par source, re-probe périodique (changement de qualité)
//  Compatible FFmpeg 4.x / 5 / 6 / 7.1 / 8
// ============================================================
import { archiveRoot, archiveReady, archiveFree, storageMode } from '../lib/archiveRoot.js';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { query, one, many } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { sourceRenditions, writeAbr, labelOf } from './abr.js';
import { getSetting } from '../lib/settings.js';
import { isPlatformUrl, resolvePlatformUrl, forgetPlatformUrl, platformName } from './platformSource.js';
import { sysLog } from '../lib/logger.js';

const procs = new Map();
const failbackPenalty = new Map(); // stream id -> nombre de retours sur la source 1 ayant échoué rapidement // streamId -> entry
export const hlsPath = (id) => path.join(config.hlsDir, String(id));
/** Libellé d'un flux dans les logs : « #12 TF1 HD » */
const tag = (id, entry) => { const n = entry?.stream?.name || procs.get(Number(id))?.stream?.name; return n ? `#${id} « ${n} »` : `#${id}`; };
export const archivePath = (id) => path.join(archiveRoot(), String(id));
// Présence « serveur X exécute le flux Y » : un seul hash global streams:on (champ "id:sid" = horodatage) — lecture en un appel,
// plus de KEYS (O(n) sur tout Redis à chaque lecture / chaque pickServer). Une entrée est considérée vivante < 45 s.
export const ON_HASH = 'streams:on';
export const ON_TTL_MS = 45000;
const onField = (id, sid = config.serverId) => `${Number(id)}:${Number(sid)}`;
export const DENY_KEY = (id, sid = config.serverId) => `stream:${id}:deny:${sid}`; // serveur retiré du flux : pas de relance auto (TTL)

function splitArgs(s) {
  const out = []; let cur = ''; let q = null;
  for (const ch of s || '') {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Token interne pour le relais entre serveurs */
// relay_token_salt (3.12.1) : valeur aléatoire en base, créée par le main ; la changer invalide d'un coup tous les jetons internes déjà émis
export const relayToken = (id) => { const salt = String(getSetting('relay_token_salt', '') || ''); return crypto.createHash('sha256').update(`${config.jwt.secret}:relay:${id}${salt ? ':' + salt : ''}`).digest('hex').slice(0, 32); };

// ------------------------------------------------------------
//  ffprobe
// ------------------------------------------------------------
const looksLikeTs = (url) => /\.ts(\?|$)|\/stream\/channel|\/stream\/service|profile=pass|udp:\/\/|rtp:\/\//i.test(url);
const rateOf = (v) => { const [a, b] = String(v || '0/1').split('/').map(Number); const r = b ? a / b : a; return Number.isFinite(r) && r >= 1 && r <= 240 ? r : 0; };
// avg_frame_rate = cadence réellement observée ; r_frame_rate = plus petite base de temps compatible avec tous les horodatages — elle
// SURESTIME dès que les horodatages sont irréguliers (un 50p apparaît en 60 ou 100). On ne l'utilise qu'à défaut de mesure.
const fpsOf = (s) => rateOf(s.avg_frame_rate) || rateOf(s.r_frame_rate);

/** Mesure du débit réel (kbps) : somme des tailles de paquets sur ~6 s de contenu lu depuis la source (toutes pistes) */
export function measureSourceBitrate(url, { userAgent, headers, timeoutMs = 25000, seconds = 6 } = {}) {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-print_format', 'json', '-show_entries', 'packet=size,pts_time,dts_time', '-read_intervals', `%+${seconds}`];
    if (/^https?:/i.test(url)) { args.push('-user_agent', userAgent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20'), '-rw_timeout', String(Math.min(timeoutMs, 20000) * 1000)); if (headers) args.push('-headers', headers); }
    if (/^rtsp:/i.test(url)) args.push('-rtsp_transport', 'tcp');
    args.push(url);
    execFile(config.ffprobe, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      try {
        const pk = JSON.parse(stdout || '{}').packets || []; if (pk.length < 20) return resolve(null);
        let bytes = 0, tmin = Infinity, tmax = -Infinity;
        for (const p of pk) { bytes += Number(p.size) || 0; const t = Number(p.pts_time ?? p.dts_time); if (Number.isFinite(t)) { if (t < tmin) tmin = t; if (t > tmax) tmax = t; } }
        const dur = tmax > tmin ? tmax - tmin : 0; if (dur < 1) return resolve(null);
        resolve(Math.round((bytes * 8) / dur / 1000));
      } catch { resolve(null); }
    });
  });
}

/** Sonde une source : toutes les pistes, codecs, résolution, FPS (x2 si entrelacé), débit. */
export async function probe(url, { userAgent, timeoutMs, headers } = {}) {
  timeoutMs = timeoutMs || Number(getSetting('probe_timeout_seconds', 40)) * 1000;
  let platform = null;
  if (isPlatformUrl(url)) {
    // lien de page : résolu via yt-dlp, puis sondé comme un flux ordinaire ; le résultat garde la trace de la plateforme
    const page = url;
    try { const r = await resolvePlatformUrl(page, { userAgent }); platform = { name: platformName(page), page, title: r.title, live: r.live, resolved: r.url }; url = r.url; headers = headers || `Referer: ${page}\r\n`; userAgent = userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'; }
    catch (e) { return { ok: false, error: `${platformName(url)} : ${e.message}`, platform: { name: platformName(url) } }; }
  }
  const res = await probeRaw(url, { userAgent, timeoutMs, headers });
  return platform ? { ...res, platform } : res;
}
function probeRaw(url, { userAgent, timeoutMs, headers } = {}) {
  return new Promise((resolve) => {
    const big = looksLikeTs(url);
    const args = ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', '-show_programs',
      '-analyzeduration', big ? '6000000' : '3000000', '-probesize', big ? '8000000' : '4000000'];
    if (/^https?:/i.test(url)) { args.push('-user_agent', userAgent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20'), '-rw_timeout', String(Math.min(timeoutMs, 30000) * 1000)); if (headers) args.push('-headers', headers); }
    if (/^rtsp:/i.test(url)) args.push('-rtsp_transport', 'tcp');
    args.push(url);
    const t0 = Date.now();
    execFile(config.ffprobe, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) return resolve({ ok: false, error: err.killed ? `timeout (${Math.round(timeoutMs / 1000)}s)` : (stderr || err.message || '').trim().split('\n').slice(-2).join(' ').slice(0, 300) });
      try {
        const j = JSON.parse(stdout);
        const streams = (j.streams || []).map((s) => {
          const interlaced = s.field_order && s.field_order !== 'progressive' && s.field_order !== 'unknown';
          const base = { index: s.index, type: s.codec_type, codec: s.codec_name, profile: s.profile, lang: s.tags?.language || null, title: s.tags?.title || null, bitrate: s.bit_rate ? Math.round(Number(s.bit_rate) / 1000) : null, default: s.disposition?.default === 1 };
          if (s.codec_type === 'video') return { ...base, width: s.width, height: s.height, fps_raw: Math.round(fpsOf(s) * 100) / 100, fps: Math.round(fpsOf(s)), fields_per_sec: interlaced ? Math.round(fpsOf(s) * 2) : null, interlaced: !!interlaced, field_order: s.field_order || null, pix_fmt: s.pix_fmt, hdr: /smpte2084|arib-std-b67/.test(s.color_transfer || '') };
          if (s.codec_type === 'audio') return { ...base, channels: s.channels, channel_layout: s.channel_layout, sample_rate: s.sample_rate };
          return base;
        });
        const v = streams.find((s) => s.type === 'video'); const a = streams.find((s) => s.type === 'audio' && s.default) || streams.find((s) => s.type === 'audio');
        // ffprobe imprime un JSON vide « {} » quand la source est injoignable : ce n'est pas un succès
        if (!streams.length) return resolve({ ok: false, error: (stderr || (err && err.message) || 'aucun flux détecté (source injoignable ?)').trim().split('\n').slice(-2).join(' ').slice(0, 300) });
        // Débit : les flux live (TS, HLS) n'annoncent presque jamais bit_rate (ou seulement l'audio → « 300 kbps » faux) :
        // on MESURE alors le débit réel sur ~6 s de contenu (taille des paquets / durée), comme le ferait un lecteur.
        const declared = j.format?.bit_rate ? Math.round(Number(j.format.bit_rate) / 1000) : 0;
        const finish = (bitrate, measured) => resolve({
          ok: true, streams, video: v || null, audio: a || null,
          bitrate: bitrate || null, bitrate_measured: !!measured,
          duration: j.format?.duration ? Math.round(Number(j.format.duration)) : null,
          format: j.format?.format_name, probe_ms: Date.now() - t0, quality: v ? qualityLabel(v) : null,
        });
        const isFile = j.format?.duration && Number(j.format.duration) > 0 && !/^(hls|mpegts)/.test(String(j.format?.format_name || ''));
        if (declared && (isFile || !v || v.bitrate)) return finish(declared, false);
        measureSourceBitrate(url, { userAgent, headers, timeoutMs: Math.min(timeoutMs, 25000) }).then((kbps) => finish(kbps || declared || (streams.reduce((n, s) => n + (s.bitrate || 0), 0) || null), !!kbps));
        return;
      } catch { resolve({ ok: false, error: 'ffprobe : sortie illisible' }); }
    });
  });
}
export function qualityLabel(v) {
  if (!v?.height) return null;
  const h = v.height, w = v.width || 0;
  const q = w >= 3800 || h >= 2100 ? '4K' : h >= 1080 ? '1080' : h >= 720 ? '720' : h >= 576 ? '576' : h >= 480 ? '480' : `${h}`;
  return q === '4K' ? '4K UHD' : `${q}${v.interlaced ? 'i' : 'p'}${v.fps ? ` ${v.fps}` : ''}${v.interlaced && v.fields_per_sec ? ` (${v.fields_per_sec} champs/s)` : ''}`;
}

// ------------------------------------------------------------
//  Construction de la commande FFmpeg
// ------------------------------------------------------------
export function freeBytes(p) { try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return Infinity; } }
export function buildFfmpegArgs(stream, source, profileArgs, { sourceIdx = 0, hlsStart = 0, platform = null, abr = [] } = {}) {
  const segDur = Number(getSetting('hls_segment_duration', 6)) || 6;
  const listSize = Number(getSetting('hls_list_size', 6));
  const dir = hlsPath(stream.id);
  const ua = stream.user_agent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20');
  const isHttp = /^https?:\/\//i.test(source);
  const isRtmp = /^rtmps?:\/\//i.test(source);
  const isRtsp = /^rtsp:\/\//i.test(source);
  const isUdp = /^(udp|rtp):\/\//i.test(source);
  const isFile = !/^[a-z]+:\/\//i.test(source);
  const tsLike = stream.source_type === 'mpegts' || looksLikeTs(source);

  // Options d'entrée en mode copie : +genpts seul (pas de +igndts : ignorer les DTS casse l'ordre
  // des images B des flux entrelacés -> saccades « 25 fps » côté lecteur), analyse 5 Mo / 5 s, file d'attente de lecture large
  // +igndts : désactivé par défaut (v1.9.18) — c'est lui qui rendait les 1080i saccadés ; option « stream_igndts » pour les rares
  // sources DVB aux DTS incohérents. La stabilité vient des segments de 6 s et du préchargement, pas d'igndts.
  const args = ['-hide_banner', '-loglevel', 'warning', '-nostats', '-y', '-nostdin',
    '-fflags', tsLike && getSetting('stream_igndts', false) === true ? '+genpts+discardcorrupt+igndts' : '+genpts+discardcorrupt', '-err_detect', 'ignore_err'];
  const isRelay = /\/internal\/relay\//.test(source); // flux propre venant d'un serveur maître : analyse minimale
  // analyse : courte pour un démarrage rapide (1,5 s / 2 Mo), plus longue pour les TS DVB (Tvheadend, satellite : nombreux PIDs), réglable
  const probeMb = Number(getSetting('stream_probesize_mb', 0)) || 0;
  args.push('-analyzeduration', isRelay ? '800000' : probeMb ? String(probeMb * 1000000) : tsLike ? '4000000' : '1500000', '-probesize', isRelay ? '1000000' : probeMb ? String(probeMb * 1000000) : tsLike ? '6000000' : '2000000');
  if (isHttp) {
    // tolérance réseau : reconnexion sur erreur réseau ET sur erreur HTTP (4xx/5xx passagères), délai de lecture 20 s, playlist HLS
    // rechargée jusqu'à 30 fois avant abandon (défaut FFmpeg : 3 → une source qui « saute » des segments faisait sortir FFmpeg)
    args.push('-user_agent', ua, '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_on_http_error', '4xx,5xx', '-reconnect_delay_max', '5', '-rw_timeout', String((Number(getSetting('source_read_timeout_seconds', 20)) || 20) * 1000000));
    if (/\.m3u8(\?|$)/i.test(source) || platform) args.push('-max_reload', '30', '-m3u8_hold_counters', '2000');
    const headers = stream.http_headers && typeof stream.http_headers === 'object' ? { ...stream.http_headers } : {};
    // flux résolu depuis une plateforme : navigateur + Referer de la page (certaines CDN les exigent), manifeste HLS forcé
    if (platform) { if (!stream.user_agent) args[args.indexOf('-user_agent') + 1] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'; if (!headers.Referer && platform.page) headers.Referer = platform.page; if (/\.m3u8(\?|$)|\/hls\//i.test(source) || /googlevideo|ttvnw|dmcdn/i.test(source)) args.push('-f', 'hls'); }
    const hdr = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    if (hdr) args.push('-headers', hdr);
  }
  if (isRtsp) args.push('-rtsp_transport', 'tcp');
  if (isRtmp) args.push('-rw_timeout', '15000000');
  if (isUdp) args.push('-overrun_nonfatal', '1');
  if ((isFile && stream.read_native !== false) || stream.system_key) args.push('-re', '-stream_loop', '-1'); // fichiers locaux et vidéos off-air : lecture temps réel en boucle
  if (stream.source_type === 'mpegts') args.push('-f', 'mpegts');

  args.push('-i', source);
  const custom = stream.custom_ffmpeg_args || profileArgs || '-c copy';
  // mapping des pistes : choix explicite (scan) ou 1ère vidéo + 1er audio
  const mapArgs = [];
  if (!/-map\s/.test(custom)) {
    const m = stream.source_maps?.[String(sourceIdx)] || stream.source_maps?.default;
    if (m && (m.video != null || m.audio?.length)) {
      if (m.video != null) mapArgs.push('-map', `0:${m.video}`);
      for (const a of m.audio || []) mapArgs.push('-map', `0:${a}`);
      for (const sub of m.subtitle || []) mapArgs.push('-map', `0:${sub}`);
    } else if (abr.length >= 2) mapArgs.push('-map', `0:p:${abr[0].program}:v:0?`, '-map', `0:p:${abr[0].program}:a:0?`); // qualité adaptative : le flux principal = la qualité la plus haute de la source
    else mapArgs.push('-map', '0:v:0?', '-map', '0:a:0?');
  }
  const hasSubs = /-map\s+0:s|-c:s/.test(custom) || stream.source_maps?.[String(sourceIdx)]?.subtitle?.length;
  const isCopy = /(^|\s)-c(:v)?\s+copy(\s|$)/.test(custom) && !/-c:v\s+(?!copy)/.test(custom);
  // HEVC copié : tag hvc1 (sinon FFmpeg avertit « Stream HEVC is not hvc1 » à chaque segment) — connu grâce au dernier scan de la source
  const srcInfo = Array.isArray(stream.sources_info) ? stream.sources_info.find((i) => i && i.url === source) : null;
  const hevc = isCopy && /^(hevc|h265)$/i.test(String(srcInfo?.video?.codec || '')) && !/-tag:v/.test(custom);
  // cadence forcée : imposée en sortie uniquement quand la vidéo est réencodée (en copie, la cadence est celle de la source — déclarée seulement)
  const forcedFps = Number(stream.forced_fps) || 0;
  const fpsArgs = !isCopy && forcedFps && !/(^|\s)-r\s/.test(custom) ? ['-r', String(forcedFps), '-vsync', 'cfr'] : [];
  const common = [...splitArgs(custom), ...(hevc ? ['-tag:v', 'hvc1'] : []), ...fpsArgs, ...mapArgs, ...(hasSubs ? [] : ['-sn']), '-dn', '-max_muxing_queue_size', '2048'];
  // redémarrage : on continue la numérotation des segments (+ tag DISCONTINUITY) pour que les lecteurs HLS enchaînent sans erreur
  // premier segment court (démarrage rapide), segments suivants de hls_segment_duration s, 4 segments conservés au-delà de la playlist
  const initTime = Math.min(2, segDur);
  const hlsOptsFor = (d) => ['-hls_init_time', String(initTime), '-hls_time', String(segDur), '-hls_list_size', String(listSize), '-hls_delete_threshold', '1', '-hls_flags', `delete_segments+omit_endlist+independent_segments${hlsStart ? '+discont_start' : ''}`, '-hls_segment_type', 'mpegts', '-hls_segment_filename', path.join(d, 'seg_%05d.ts'), '-hls_allow_cache', '0', ...(hlsStart ? ['-start_number', String(hlsStart)] : [])];
  const hlsOpts = hlsOptsFor(dir);
  // Catch-up / timeshift : enregistré par un processus séparé (archiver, cf. ensureArchiver) qui lit le HLS local —
  // activable / désactivable sans redémarrer le flux.
  if (isCopy) {
    // Deux sorties sans réencodage : HLS (lecteurs m3u8) + flux MPEG-TS continu non bufferisé (lecteurs .ts, relais inter-serveurs) -> démarrage quasi immédiat
    // une seule sortie HLS : les lecteurs .ts et les relais inter-serveurs enchaînent les segments (plus de live.ts / fallocate)
    args.push(...common, '-f', 'hls', ...hlsOpts, '-mpegts_flags', '+resend_headers', path.join(dir, 'index.m3u8'));
    // Qualité adaptative : une sortie HLS de plus par qualité inférieure, dans q<n>/ — même FFmpeg, mêmes réglages, donc mêmes numéros de segments
    for (const r of abr.slice(1)) args.push('-map', `0:p:${r.program}:v:0?`, '-map', `0:p:${r.program}:a:0?`, '-c', 'copy', '-sn', '-dn', '-max_muxing_queue_size', '2048', '-f', 'hls', ...hlsOptsFor(path.join(dir, `q${r.q}`)), '-mpegts_flags', '+resend_headers', path.join(dir, `q${r.q}`, 'index.m3u8'));
  } else {
    // Transcodage : un seul encodage, dupliqué par le muxer tee vers HLS + MPEG-TS continu
    const esc = (v) => String(v).replace(/[\\:\[\]|,]/g, (c) => '\\' + c);
    const hlsSpec = `[f=hls:hls_init_time=${initTime}:hls_time=${segDur}:hls_list_size=${listSize}:hls_delete_threshold=1:hls_flags=delete_segments+omit_endlist+independent_segments${hlsStart ? '+discont_start' : ''}:hls_segment_type=mpegts:hls_allow_cache=0${hlsStart ? `:start_number=${hlsStart}` : ''}:hls_segment_filename=${esc(path.join(dir, 'seg_%05d.ts'))}]${esc(path.join(dir, 'index.m3u8'))}`;
    args.push(...common, '-flush_packets', '1', '-f', 'hls', ...hlsOpts, path.join(dir, 'index.m3u8'));
  }
  return args;
}

// ------------------------------------------------------------
//  État : DB + Redis + diffusion groupée
// ------------------------------------------------------------
const pendingChanges = new Map();
let flushTimer = null;
function queueChange(id, fields) {
  pendingChanges.set(id, { ...(pendingChanges.get(id) || {}), ...fields, id });
  if (!flushTimer) flushTimer = setTimeout(() => {
    flushTimer = null;
    const batch = [...pendingChanges.values()]; pendingChanges.clear();
    redis.publish('streams:changed', JSON.stringify(batch)).catch(() => {});
  }, 2000);
}
async function setStatus(id, fields) {
  if (typeof fields.last_error === 'string') fields = { ...fields, last_error: fields.last_error.replace(/([?&](?:token|password|pass|key)=)[^&\s'"]+/gi, '$1***') }; // erreurs FFmpeg : jeton interne masqué
  const keys = Object.keys(fields);
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  await query(`UPDATE streams SET ${sets} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]).catch(() => {});
  queueChange(id, fields);
}
/** Ce serveur est-il en « on-demand » global (Serveurs → on_demand) ? (cache 30 s) */
let _srvOd = { v: false, at: 0 };
export async function serverOnDemand() {
  if (Date.now() - _srvOd.at < 30000) return _srvOd.v;
  try { const r = await one('SELECT on_demand FROM servers WHERE id=$1', [config.serverId]); _srvOd = { v: !!r?.on_demand, at: Date.now() }; } catch { _srvOd.at = Date.now(); }
  return _srvOd.v;
}
/** Un flux se comporte en on-demand ICI si : flux on-demand, ou serveur en on-demand, ou copie « invitée » (serveur non assigné au flux : line forcée) */
export async function effectiveOnDemand(stream) {
  const mode = stream.server_modes?.[String(config.serverId)]; // mode par serveur (prioritaire)
  if (mode === 'on_demand') return true;
  if (mode === 'active') return await serverOnDemand(); // actif ici, sauf si le serveur entier est en on-demand
  if (stream.on_demand) return true;
  if (await serverOnDemand()) return true;
  const sids = (stream.server_ids || []).map(Number);
  return sids.length > 0 && !sids.includes(config.serverId);
}
/** Un AUTRE serveur exécute-t-il encore ce flux ? (présence Redis) — évite qu'un edge écrive « arrêté » en base pour un flux qui tourne ailleurs */
export async function othersRunning(id) {
  try { const all = await redis.hgetall(ON_HASH); const now = Date.now(); return Object.entries(all).some(([f, ts]) => f.startsWith(`${id}:`) && f !== onField(id) && now - Number(ts) <= ON_TTL_MS); } catch { return false; }
}
export const INFO_HASH = 'streams:info'; // détail par serveur : champ "id:sid" = { s: démarré à (ms), c: clients, src: index source }
async function markRunning(id, entry = null) {
  const e = entry || procs.get(Number(id));
  const pipe = redis.pipeline();
  pipe.hset(ON_HASH, onField(id), String(Date.now()));
  if (e) pipe.hset(INFO_HASH, onField(id), JSON.stringify({ s: e.startedAt || Date.now(), c: Number(e.stats?.local_clients ?? e.stats?.clients ?? 0), src: (e.sourceIdx || 0) % Math.max(1, e.stream?.sources?.length || 1), relay: e.relayFrom || null }));
  await pipe.exec().catch(() => {});
}
async function unmarkRunning(id) {
  await redis.pipeline().hdel(ON_HASH, onField(id)).hdel(INFO_HASH, onField(id)).exec().catch(() => {});
}
/** Carte complète { streamId: [serverId, …] } des présences vivantes (un seul HGETALL) */
export async function runningMap() {
  const all = await redis.hgetall(ON_HASH).catch(() => ({}));
  const now = Date.now(); const map = {};
  for (const [f, ts] of Object.entries(all)) { if (now - Number(ts) > ON_TTL_MS) continue; const [id, sid] = f.split(':'); (map[id] ||= []).push(Number(sid)); }
  return map;
}
/** Carte détaillée { streamId: [{ server_id, started_at, clients, source_idx, relay_from }, …] } (présences vivantes) */
export async function runningDetails() {
  const [all, info] = await Promise.all([redis.hgetall(ON_HASH).catch(() => ({})), redis.hgetall(INFO_HASH).catch(() => ({}))]);
  const now = Date.now(); const map = {};
  for (const [f, ts] of Object.entries(all)) {
    if (now - Number(ts) > ON_TTL_MS) continue; const [id, sid] = f.split(':');
    let d = null; try { d = info[f] ? JSON.parse(info[f]) : null; } catch {}
    (map[id] ||= []).push({ server_id: Number(sid), started_at: d?.s || null, clients: d ? Number(d.c) || 0 : null, source_idx: d?.src ?? null, relay_from: d?.relay || null });
  }
  return map;
}
/** Un serveur précis exécute-t-il ce flux ? */
export async function runningOn(id, sid) {
  const ts = await redis.hget(ON_HASH, onField(id, sid)).catch(() => null);
  return !!ts && Date.now() - Number(ts) <= ON_TTL_MS;
}
/** Nettoyage des présences périmées (serveur mort sans hdel) — toutes les minutes sur le main */
export async function purgeStalePresence() {
  const all = await redis.hgetall(ON_HASH).catch(() => ({})); const now = Date.now();
  const stale = Object.entries(all).filter(([, ts]) => now - Number(ts) > 3 * ON_TTL_MS).map(([f]) => f);
  if (stale.length) await redis.hdel(ON_HASH, ...stale).catch(() => {});
}

export function isRunning(id) { const p = procs.get(Number(id)); return !!p && !p.stopping && p.ready; }
export function localState(id) {
  const p = procs.get(Number(id));
  return p ? { running: true, ready: p.ready, pid: p.pid, sourceIdx: p.sourceIdx, restarts: p.restarts, startedAt: p.startedAt, stats: p.stats, adopted: !!p.adopted, relay_from: p.relayFrom || null } : { running: false };
}
export const runningIds = () => [...procs.keys()];
/** Serveurs qui exécutent actuellement ce flux */
export async function runningServers(id) {
  const all = await redis.hgetall(ON_HASH).catch(() => ({}));
  const now = Date.now(); const out = [];
  for (const [f, ts] of Object.entries(all)) { const [sid0, sid] = f.split(':'); if (Number(sid0) === Number(id) && now - Number(ts) <= ON_TTL_MS) out.push(Number(sid)); }
  return out;
}
export async function locate(streamId) {
  const list = await runningServers(streamId);
  if (list.includes(config.serverId)) return config.serverId;
  return list[0] || null;
}

// ------------------------------------------------------------
//  Démarrage
// ------------------------------------------------------------
function resolveSource(stream, idx) {
  // Ce serveur doit-il prendre le flux depuis un serveur maître ?
  const master = stream.relay_map?.[String(config.serverId)];
  if (master && Number(master) !== config.serverId && stream._masterUrl) return { source: stream._masterUrl, relay: Number(master) };
  return { source: stream.sources[idx % stream.sources.length], relay: null };
}

/**
 * Analyse idet de quelques secondes de source (cache Redis 6 h par URL) : retourne 'field' si les images sont
 * majoritairement entrelacées (vrai 50i), 'off' si elles sont progressives (25p encapsulé en 50i : pas de réencodage).
 */
async function detectInterlace(streamId, source, stream) {
  const key = `idet:${crypto.createHash('sha256').update(source).digest('hex').slice(0, 24)}`;
  const cached = await redis.get(key);
  if (cached) return cached;
  const secs = Math.max(3, Number(getSetting('deinterlace_detect_seconds', 6)) || 6);
  const args = ['-hide_banner', '-nostats', '-loglevel', 'info', '-analyzeduration', '3000000', '-probesize', '4000000'];
  if (/^https?:\/\//i.test(source)) args.push('-user_agent', stream.user_agent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20'), '-rw_timeout', '15000000');
  args.push('-t', String(secs), '-i', source, '-map', '0:v:0', '-vf', 'idet', '-an', '-sn', '-dn', '-f', 'null', '-');
  const out = await new Promise((resolve) => execFile(config.ffmpeg, args, { timeout: (secs + 25) * 1000, maxBuffer: 4 * 1024 * 1024 }, (e, so, se) => resolve(String(se || '') + String(so || ''))));
  const m = /Multi frame detection: TFF:\s*(\d+) BFF:\s*(\d+) Progressive:\s*(\d+) Undetermined:\s*(\d+)/.exec(out);
  let mode = 'off';
  if (m) { const tff = +m[1], bff = +m[2], prog = +m[3]; const inter = tff + bff; if (inter + prog > 10) mode = inter > prog * 1.5 ? 'field' : 'off'; }
  else if (/Multi frame detection/.test(out)) mode = 'off';
  sysLog('stream', `#${streamId} analyse entrelacement : ${m ? `TFF ${m[1]} / BFF ${m[2]} / progressif ${m[3]}` : 'indéterminée'} → ${mode === 'field' ? 'vrai entrelacé → désentrelacement 50p' : 'progressif → copie sans réencodage'}`, { meta: { stream_id: streamId } });
  await redis.set(key, mode, 'EX', 6 * 3600);
  return mode;
}

/**
 * Démarre un flux (idempotent). Résolu dès que le premier segment reçoit des octets.
 */
export async function start(streamId, { sourceIdx = 0, manual = false, restarts = null } = {}) {
  streamId = Number(streamId);
  const existing = procs.get(streamId);
  if (existing && !existing.stopping) return waitReady(streamId);

  // ce serveur vient d'être retiré des serveurs de ce flux : refuse les relances automatiques (relais, lecteurs) pendant la transition
  if (!manual && await redis.exists(DENY_KEY(streamId)).catch(() => 0)) {
    // verrou posé par le main quand ce serveur a été retiré du flux : on ne le respecte que si la configuration actuelle le confirme
    const cfg = await one('SELECT server_ids, relay_map FROM streams WHERE id=$1', [streamId]);
    const isMaster = Object.values(cfg?.relay_map || {}).map(Number).includes(config.serverId);
    if (cfg?.server_ids?.length && !cfg.server_ids.map(Number).includes(config.serverId) && !isMaster) throw new Error('Flux non assigné à ce serveur');
    await redis.del(DENY_KEY(streamId)).catch(() => {});
  }
  const stream = await one('SELECT s.*, p.ffmpeg_args AS profile_args FROM streams s LEFT JOIN transcode_profiles p ON p.id = s.transcode_profile_id WHERE s.id=$1', [streamId]);
  if (!stream) throw new Error('Stream introuvable');
  // ce serveur n'est pas dans les serveurs du flux (liste / modes) et n'en est pas maître de relais : jamais de démarrage automatique ici
  // (lecteur, line forcée, relance) — seul un démarrage manuel (admin) ou un ordre du main peut l'y lancer
  if (!manual && stream.server_ids?.length && !stream.server_ids.map(Number).includes(config.serverId)
      && !Object.values(stream.relay_map || {}).map(Number).includes(config.serverId)) throw new Error('Flux non diffusé par ce serveur');
  // Désentrelacement : 'field' = 50i -> 50p (une image par demi-trame), 'frame' = 25i/25psf -> 25p (une image par paire),
  // 'auto' = analyse idet de la source : contenu réellement entrelacé -> field ; contenu progressif encapsulé (25p) -> copie sans réencodage.
  let dmode = stream.deinterlace_mode && stream.deinterlace_mode !== 'off' ? stream.deinterlace_mode : (stream.deinterlace ? 'auto' : 'off');
  if (dmode === 'auto') {
    // non bloquant : on démarre tout de suite en copie avec le résultat en cache ; sinon l'analyse tourne en arrière-plan
    // et le flux est redémarré en désentrelacé uniquement si la source est réellement entrelacée
    const src0 = stream.sources?.[sourceIdx % Math.max(1, stream.sources?.length || 1)] || stream.sources?.[0];
    const key = src0 ? `idet:${crypto.createHash('sha256').update(src0).digest('hex').slice(0, 24)}` : null;
    const cached = key ? await redis.get(key) : null;
    if (cached) dmode = cached;
    else {
      dmode = 'off';
      if (src0) detectInterlace(streamId, src0, stream).then((m) => { if (m === 'field' && procs.get(streamId) && !procs.get(streamId).stopping) restart(streamId).catch(() => {}); }).catch(() => {});
    }
  }
  if (dmode === 'field' || dmode === 'frame') {
    const filter = `bwdif=mode=${dmode === 'field' ? 'send_field' : 'send_frame'}:parity=auto:deint=all`;
    if (!stream.profile_args) {
      const pid = Number(getSetting('deinterlace_profile_id', 0));
      const p = pid ? await one('SELECT ffmpeg_args FROM transcode_profiles WHERE id=$1', [pid]) : null;
      stream.profile_args = p?.ffmpeg_args || '-vf bwdif=mode=send_field:parity=auto:deint=all -c:v libx264 -preset veryfast -tune zerolatency -b:v 4500k -maxrate 5000k -bufsize 8000k -g 50 -c:a aac -b:a 160k';
    }
    // impose le mode choisi dans le filtre du profil
    stream.profile_args = /bwdif=[^\s,]+|yadif=[^\s,]+/.test(stream.profile_args) ? stream.profile_args.replace(/(bwdif|yadif)=[^\s,]+/, filter) : `-vf ${filter} ` + stream.profile_args.replace(/-vf\s+\S+\s*/, '');
    if (dmode === 'frame') stream.profile_args = stream.profile_args.replace(/-g\s+50/, '-g 25');
    stream._deinterlace = dmode;
  }
  if (!stream.enabled && !manual) throw new Error('Stream désactivé');
  // arrêté volontairement par un admin : ni les lecteurs, ni le boot, ni les relais ne le relancent
  if (stream.admin_stopped && !manual) throw new Error('Stream arrêté par un administrateur');
  if (manual && stream.admin_stopped) { await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [streamId]).catch(() => {}); stream.admin_stopped = false; }

  // relais depuis un serveur maître ?
  const masterId = Number(stream.relay_map?.[String(config.serverId)] || 0);
  if (masterId && masterId !== config.serverId) {
    const master = await one('SELECT * FROM servers WHERE id=$1 AND enabled=true', [masterId]);
    if (master) {
      // demande au maître de démarrer le flux s'il ne l'a pas encore
      const on = await runningOn(streamId, masterId);
      if (!on) { await redis.publish(`server:${masterId}:cmd`, JSON.stringify({ cmd: 'start', id: streamId, manual: false })); }
      stream._masterUrl = `http://${master.host}${master.http_port === 80 ? '' : ':' + master.http_port}/internal/relay/${streamId}.ts?token=${relayToken(streamId)}&from=${config.serverId}`;
    }
  }
  if (!stream._masterUrl && !stream.sources?.length) { await setStatus(streamId, { status: 'no_source', last_error: 'Aucune source' }); throw new Error('Aucune source'); }

  const dir = hlsPath(streamId);
  // Redémarrage / bascule de source : on conserve le dossier (les lecteurs .ts restent connectés, la playlist HLS
  // reprend la numérotation) ; premier démarrage : dossier propre.
  let hlsStart = 0;
  const wasRunning = !!existing || fs.existsSync(path.join(dir, 'index.m3u8'));
  if (wasRunning) {
    try { const segs = fs.readdirSync(dir).filter((f) => /^seg_\d+\.ts$/.test(f)).map((f) => Number(f.slice(4, -3))).sort((a, b) => a - b); if (segs.length) { hlsStart = segs[segs.length - 1] + 1; for (const n of segs.slice(0, -Math.max(2, Number(getSetting('hls_list_size', 6))))) { try { fs.unlinkSync(path.join(dir, `seg_${String(n).padStart(5, '0')}.ts`)); } catch {} } } } catch {}
    try { fs.unlinkSync(path.join(dir, 'pid')); } catch {}
  } else { fs.rmSync(dir, { recursive: true, force: true }); }
  fs.mkdirSync(dir, { recursive: true });
  const hlsMinFree = (Number(getSetting('hls_min_free_mb', 300)) || 300) * 1024 * 1024;
  if (freeBytes(dir) < hlsMinFree && await redis.set('slog:hlsfull', '1', 'EX', 300, 'NX')) sysLog('stream', `Espace disque presque plein sur ${config.hlsDir} : les flux vont échouer (No space left on device). Libérez de l'espace (archives catch-up, logs).`, { level: 'error' });

  const idx = stream.sources?.length ? sourceIdx % stream.sources.length : 0;
  let { source, relay } = resolveSource(stream, idx);
  let platform = null;
  if (!relay && isPlatformUrl(source)) {
    // lien de page YouTube / Twitch / Dailymotion… : résolu en flux direct par yt-dlp (URL éphémère : refaite à chaque (re)démarrage)
    platform = { name: platformName(source), page: source };
    try { const r = await resolvePlatformUrl(source, { userAgent: stream.user_agent, force: (restarts ?? 0) > 0 }); source = r.url; platform.title = r.title; platform.live = r.live; }
    catch (e) { await setStatus(streamId, { status: 'error', last_error: `${platform.name} : ${e.message}` }); throw new Error(`${platform.name} : ${e.message}`); }
  }
  // Qualité adaptative : lue dans la source à chaque (re)démarrage ; jamais en relais (flux unique venant d'un autre serveur) ni en réencodage
  let abr = [];
  for (const d of fs.readdirSync(dir)) if (/^q\d+$/.test(d)) fs.rmSync(path.join(dir, d), { recursive: true, force: true });
  if (stream.abr && !relay && !platform) {
    const custom = stream.custom_ffmpeg_args || stream.profile_args || '-c copy';
    if (!/(^|\s)-c(:v)?\s+copy(\s|$)/.test(custom) || /-map\s/.test(custom)) sysLog('stream', `${tag(streamId, { stream })} : qualité adaptative ignorée (flux réencodé ou pistes choisies à la main : elle demande une copie simple)`, { level: 'warn', meta: { stream_id: streamId } });
    else {
      try { abr = await sourceRenditions(source, { userAgent: stream.user_agent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20'), headers: stream.http_headers }); } catch (e) { sysLog('stream', `${tag(streamId, { stream })} : qualité adaptative — source illisible (${e.message}), flux lancé en qualité unique`, { level: 'warn', meta: { stream_id: streamId } }); }
      if (abr.length >= 2) { for (const r of abr.slice(1)) fs.mkdirSync(path.join(dir, `q${r.q}`), { recursive: true }); sysLog('stream', `${tag(streamId, { stream })} : qualité adaptative — ${abr.length} qualités (${abr.map(labelOf).join(', ')})`, { meta: { stream_id: streamId } }); }
      else if (!(await redis.exists(`slog:abr1:${streamId}`))) { await redis.set(`slog:abr1:${streamId}`, '1', 'EX', 3600); sysLog('stream', `${tag(streamId, { stream })} : qualité adaptative activée mais la source ${idx + 1} ne propose qu'une qualité`, { level: 'warn', meta: { stream_id: streamId } }); }
    }
  }
  writeAbr(dir, abr);
  const args = buildFfmpegArgs(stream, source, stream.profile_args, { sourceIdx: idx, hlsStart, platform, abr });
  const logFd = fs.openSync(path.join(dir, 'ffmpeg.log'), 'a');
  fs.writeSync(logFd, `\n==== ${new Date().toISOString()} ${config.ffmpeg} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n`);
  // détaché : survit à un redémarrage du panel (adopté au boot suivant)
  const child = spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', logFd], detached: true });
  child.unref();
  fs.closeSync(logFd);
  const entry = { child, pid: child.pid, stream, sourceIdx: idx, relayFrom: relay, restarts: restarts ?? existing?.restarts ?? 0, startedAt: Date.now(), stopping: false, ready: false, waiters: [], stats: { bitrate_kbps: 0, clients: 0 }, lastProbe: 0, lastFailback: Date.now() };
  procs.set(streamId, entry);
  if (hlsStart) setTimeout(() => { try { for (const f of fs.readdirSync(dir)) { const m = /^seg_(\d+)\.ts$/.exec(f); if (m && Number(m[1]) < hlsStart) fs.unlinkSync(path.join(dir, f)); } } catch {} }, 45000).unref(); // anciens segments après la bascule
  fs.writeFileSync(path.join(dir, 'pid'), JSON.stringify({ pid: child.pid, sourceIdx: idx, startedAt: entry.startedAt, restarts: entry.restarts, relayFrom: relay, serverId: config.serverId }));
  await setStatus(streamId, { status: 'starting', pid: child.pid, server_id: config.serverId, current_source_idx: idx, started_at: new Date(), last_error: null });
  await markRunning(streamId);
  sysLog('stream', `Démarrage #${streamId} "${stream.name}" (${relay ? `relais depuis serveur #${relay}` : `source ${idx + 1}/${stream.sources.length}`})`, { meta: { stream_id: streamId, pid: child.pid } });

  child.on('exit', (code, signal) => onExit(streamId, entry, code, signal));
  watchReady(streamId, entry);
  return waitReady(streamId);
}

/** Prêt dès que le 1er segment contient des données ; timeout 60 s (Tvheadend / satellite peuvent mettre 10-20 s à tuner). */
function watchReady(streamId, entry) {
  const dir = hlsPath(streamId);
  const deadline = Date.now() + 60000;
  const watch = setInterval(async () => {
    if (entry.dead || procs.get(streamId) !== entry) { clearInterval(watch); return; }
    if (firstSegmentBytes(dir) > 64 * 1024) {
      clearInterval(watch);
      entry.ready = true;
      setTimeout(() => reconcileArchivers(), 3000).unref();
      await setStatus(streamId, { status: 'running', restart_count: entry.restarts });
      entry.waiters.splice(0).forEach((w) => w.resolve(true));
      setTimeout(() => probeOutput(streamId, entry), 4000);
    } else if (Date.now() > deadline) {
      clearInterval(watch);
      const tail = readLogTail(dir);
      sysLog('stream', `${tag(streamId, entry)} : aucune donnée après 60 s, arrêt (${tail.slice(-300) || 'pas de message FFmpeg'})`, { level: 'warn', meta: { stream_id: streamId, stderr: tail } });
      try { process.kill(entry.pid, 'SIGKILL'); } catch {}
    }
  }, 250);
}
export function liveBytes() { return 0; }
function newestSegmentMtime(dir) {
  try { let m = 0; for (const f of fs.readdirSync(dir)) { if (!/^seg_\d+\.ts$/.test(f)) continue; const t = fs.statSync(path.join(dir, f)).mtimeMs; if (t > m) m = t; } return m; } catch { return 0; }
}
function firstSegmentBytes(dir) {
  try { const f = fs.readdirSync(dir).filter((x) => x.endsWith('.ts')).sort()[0]; return f ? fs.statSync(path.join(dir, f)).size : 0; } catch { return 0; }
}
export function readLogTail(dir, n = 4000) { try { const s = fs.readFileSync(path.join(dir, 'ffmpeg.log'), 'utf8'); return s.slice(-n); } catch { return ''; } }
export const logTail = (id, n) => readLogTail(hlsPath(id), n);

function waitReady(streamId, timeoutMs = 65000) {
  const entry = procs.get(streamId);
  if (!entry) return Promise.reject(new Error('non démarré'));
  if (entry.ready) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Timeout démarrage du flux')), timeoutMs);
    entry.waiters.push({ resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
  });
}

/** Sonde la sortie HLS : codecs, résolution, FPS, débit -> codec_info (et détection de changement de qualité). */
async function probeOutput(streamId, entry) {
  if (procs.get(streamId) !== entry || entry.stopping) return;
  const info = await probe(path.join(hlsPath(streamId), 'index.m3u8'), { timeoutMs: 20000 });
  entry.lastProbe = Date.now();
  if (!info.ok) return;
  const next = { video: info.video, audio: info.audio, streams: info.streams, quality: info.quality };
  // cadence déclarée par l'admin (Transcodage → « Cadence d'images ») : prime sur la mesure pour l'affichage et l'étiquette qualité
  const ffps = Number(entry.stream?.forced_fps) || 0;
  if (ffps && next.video) { next.video = { ...next.video, fps: ffps, fps_raw: ffps, fps_measured: info.video.fps_raw ?? info.video.fps, fps_forced: true }; next.quality = qualityLabel(next.video) || next.quality; }
  const prev = entry.codecInfo;
  entry.codecInfo = next;
  // fps : on compare des « familles » (24/25/30/50/60) — 58 ↔ 59 ↔ 60 mesurés sur un flux 60p n'est pas un changement
  const fpsFamily = (f) => { f = Number(f) || 0; if (!f) return 0; return f >= 45 ? (f >= 55 ? 60 : 50) : f >= 27 ? 30 : f >= 24.5 ? 25 : 24; };
  const changed = prev && (prev.video?.width !== next.video?.width || prev.video?.height !== next.video?.height || prev.video?.codec !== next.video?.codec || fpsFamily(prev.video?.fps) !== fpsFamily(next.video?.fps) || prev.audio?.codec !== next.audio?.codec);
  await setStatus(streamId, { codec_info: JSON.stringify(next) });
  if (changed) { const cur = await one('SELECT log_quality_changes FROM streams WHERE id=$1', [streamId]).catch(() => null); if (cur) entry.stream.log_quality_changes = cur.log_quality_changes; }
  if (changed && entry.stream?.log_quality_changes !== false) sysLog('stream', `${tag(streamId, entry)} : changement de qualité détecté (${qualityLabel(prev.video) || '?'} → ${info.quality || '?'})`, { meta: { stream_id: streamId } });
}

// ------------------------------------------------------------
//  Fin de processus / redémarrage
// ------------------------------------------------------------
async function onExit(streamId, entry, code, signal) {
  if (entry.switching) return; // remplacé par switchSource
  if (procs.get(streamId) !== entry) return;
  procs.delete(streamId);
  stopArchiver(streamId);
  { const w = webVariants.get(streamId); if (w && !w.remote) stopWebVariant(streamId); }
  entry.waiters.splice(0).forEach((w) => w.reject(new Error('FFmpeg terminé')));
  const tail = readLogTail(hlsPath(streamId), 3000);
  const NOISE = /Increasing reorder buffer|is not hvc1|Can't support the subtitle|Last message repeated|Non-monotonous DTS|skipping \d+ segments ahead|error while decoding MB|concealing \d+ DC|frame size not set|-hide_banner|^\s*$/;
  const lines = tail.trim().split('\n').filter((l) => !l.startsWith('===='));
  const meaningful = lines.filter((l) => !NOISE.test(l));
  const err = entry.killReason || (meaningful.length ? meaningful.slice(-3) : lines.slice(-2)).join(' | ').slice(0, 500);

  if (entry.stopping) {
    // arrêt (manuel ou on-demand) : on efface les infos de session (débit, qualité de sortie, clients).
    // Le nettoyage se fait AVANT de signaler « dead » (stopAndWait/restart attendent ce drapeau) : sinon le nouveau FFmpeg du
    // redémarrage démarrait pendant qu'on supprimait encore son dossier HLS et qu'on écrivait « stopped » en base.
    if (!procs.has(streamId)) {
      await unmarkRunning(streamId);
      // statut global en base : « arrêté » seulement si plus AUCUN serveur ne l'exécute (sinon l'affichage passait à « Arrêté »
      // dès qu'un edge arrêtait sa copie on-demand alors que le flux tournait toujours sur un autre serveur)
      if (!(await othersRunning(streamId))) await setStatus(streamId, { status: 'stopped', pid: null, clients: 0, bitrate_kbps: 0, codec_info: null, started_at: null });
      if (!procs.has(streamId)) fs.rmSync(hlsPath(streamId), { recursive: true, force: true });
    }
    entry.dead = true;
    return;
  }
  entry.dead = true;
  const nSources0 = entry.stream?.sources?.length || 1;
  if (nSources0 > 1 && (entry.sourceIdx % nSources0) === 0 && entry.restarts > 0 && Date.now() - entry.startedAt < 600000) failbackPenalty.set(streamId, Math.min((failbackPenalty.get(streamId) || 0) + 1, 6));
  const curSrc = entry.stream?.sources?.[entry.sourceIdx % nSources0] || '';
  sysLog('stream', `${tag(streamId, entry)} : FFmpeg terminé sur la source ${(entry.sourceIdx % nSources0) + 1}/${nSources0} (${code ?? signal}) : ${err || 'sans message'}${nSources0 > 1 ? ` → bascule sur la source ${((entry.sourceIdx + 1) % nSources0) + 1}` : ''}`, { level: 'warn', meta: { stream_id: streamId, stderr: tail } });
  const maxRestarts = Number(getSetting('stream_max_restarts', 0));
  if (maxRestarts && entry.restarts >= maxRestarts) {
    await unmarkRunning(streamId);
    if (await othersRunning(streamId)) await setStatus(streamId, { last_error: `[${config.serverId}] ${err || 'Trop de redémarrages'}` }); // il tourne encore ailleurs : pas « en erreur » globalement
    else await setStatus(streamId, { status: 'error', pid: null, last_error: err || 'Trop de redémarrages' });
    await unmarkRunning(streamId);
    return;
  }
  query('INSERT INTO stream_restarts (stream_id, reason, source_idx, source, next_source_idx, uptime_s) VALUES ($1,$2,$3,$4,$5,$6)', [streamId, (err || `exit ${code ?? signal}`).slice(0, 500), entry.sourceIdx % nSources0, String(curSrc).slice(0, 500), (entry.sourceIdx + 1) % nSources0, Math.round((Date.now() - entry.startedAt) / 1000)]).catch(() => {});
  // bascule immédiate vers la source suivante tant qu'il reste des sources non essayées ; ensuite délai croissant
  const nSources = entry.stream?.sources?.length || 1;
  const delay = nSources > 1 && entry.restarts < nSources ? 200 : Math.min(Number(getSetting('stream_restart_delay', 5)) * 1000 * Math.max(1, Math.min(entry.restarts, 6)), 60000);
  await setStatus(streamId, { status: 'starting', pid: null, last_error: err || null, restart_count: entry.restarts + 1 });
  const nextIdx = entry.sourceIdx + 1;
  setTimeout(() => {
    if (procs.get(streamId)) return;
    start(streamId, { sourceIdx: nextIdx, restarts: entry.restarts + 1 }).catch(() => {});
  }, delay);
}

export async function stop(streamId) {
  streamId = Number(streamId);
  const entry = procs.get(streamId);
  if (!entry) { await setStatus(streamId, { status: 'stopped', pid: null, clients: 0 }); await unmarkRunning(streamId); return false; }
  entry.stopping = true;
  try { process.kill(entry.pid, 'SIGTERM'); } catch {}
  setTimeout(() => { try { process.kill(entry.pid, 'SIGKILL'); } catch {} }, 5000).unref();
  sysLog('stream', `Arrêt #${streamId}`, { meta: { stream_id: streamId } });
  return true;
}
/** Remet à zéro le compteur de redémarrages (effacement des erreurs) */
export function resetRestarts(id) { if (id == null) { for (const e of procs.values()) e.restarts = 0; } else { const e = procs.get(Number(id)); if (e) e.restarts = 0; } }
/** Bascule sur une autre source sans couper les clients (le dossier HLS et live.ts sont conservés, cf. start). */
export async function switchSource(streamId, sourceIdx) {
  streamId = Number(streamId);
  const entry = procs.get(streamId);
  if (!entry) return start(streamId, { sourceIdx, manual: true });
  const restarts = entry.restarts;
  entry.stopping = true; entry.switching = true;
  try { process.kill(entry.pid, 'SIGTERM'); } catch {}
  await new Promise((r) => setTimeout(r, 300));
  try { process.kill(entry.pid, 'SIGKILL'); } catch {}
  procs.delete(streamId);
  if (entry.poll) clearInterval(entry.poll);
  await start(streamId, { sourceIdx, manual: true });
  const p = procs.get(streamId); if (p) p.restarts = restarts;
}
/** Arrête le flux et ATTEND la fin réelle du processus FFmpeg (SIGTERM, puis SIGKILL après 1,5 s) : deux FFmpeg qui écrivent
 *  dans le même dossier HLS pendant quelques secondes rendaient les redémarrages lents et parfois cassaient la playlist. */
export async function stopAndWait(streamId, maxMs = 3000) {
  streamId = Number(streamId);
  const entry = procs.get(streamId);
  const stopped = await stop(streamId);
  if (!stopped || !entry) return false;
  const t0 = Date.now(); let killed = false;
  while (procs.get(streamId) === entry && !entry.dead && Date.now() - t0 < maxMs) {
    if (!killed && Date.now() - t0 > 1500) { try { process.kill(entry.pid, 'SIGKILL'); } catch {} killed = true; }
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}
export async function restart(streamId) {
  await stopAndWait(streamId);
  await new Promise((r) => setTimeout(r, 200));
  return start(streamId, { manual: true });
}

// ------------------------------------------------------------
//  Adoption des processus FFmpeg laissés par une instance précédente (mise à jour sans coupure)
// ------------------------------------------------------------
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function pidIsFfmpeg(pid) { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('index.m3u8'); } catch { return false; } }

export async function adoptOrphans() {
  let adopted = 0;
  let dirs = [];
  try { dirs = fs.readdirSync(config.hlsDir).filter((d) => /^\d+$/.test(d)); } catch { return 0; }
  for (const d of dirs) {
    const id = Number(d); const dir = hlsPath(id);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'pid'), 'utf8')); } catch {}
    if (!meta || meta.serverId !== config.serverId || !pidAlive(meta.pid) || !pidIsFfmpeg(meta.pid)) { fs.rmSync(dir, { recursive: true, force: true }); continue; }
    const stream = await one('SELECT s.*, p.ffmpeg_args AS profile_args FROM streams s LEFT JOIN transcode_profiles p ON p.id = s.transcode_profile_id WHERE s.id=$1', [id]);
    if (!stream) { try { process.kill(meta.pid, 'SIGTERM'); } catch {} fs.rmSync(dir, { recursive: true, force: true }); continue; }
    const entry = { child: null, pid: meta.pid, stream, sourceIdx: meta.sourceIdx || 0, relayFrom: meta.relayFrom || null, restarts: meta.restarts || 0, startedAt: meta.startedAt || Date.now(), stopping: false, ready: true, waiters: [], stats: { bitrate_kbps: 0, clients: 0 }, adopted: true, lastProbe: 0 };
    try { entry.legacyArchive = fs.readFileSync(`/proc/${meta.pid}/cmdline`, 'utf8').includes(archivePath(id)); } catch {}
    procs.set(id, entry);
    // sans handle enfant : on surveille le PID
    const poll = setInterval(() => { if (!pidAlive(entry.pid)) { clearInterval(poll); onExit(id, entry, null, 'adopted-exit'); } }, 2000);
    entry.poll = poll;
    await setStatus(id, { status: 'running', pid: meta.pid, server_id: config.serverId, started_at: new Date(meta.startedAt || Date.now()) });
    await markRunning(id);
    adopted++;
    setTimeout(() => probeOutput(id, entry), 3000);
  }
  if (adopted) sysLog('stream', `${adopted} flux FFmpeg adopté(s) après redémarrage du panel (aucune coupure)`);
  sweepStrays();
  return adopted;
}

/**
 * Tue tout processus FFmpeg qui écrit dans notre dossier HLS sans être suivi par le manager
 * (doublons laissés par un ancien service, dossier supprimé, stop partiel…). Un stream = un seul FFmpeg.
 */
export function sweepStrays() {
  let killed = 0;
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number); } catch { return 0; }
  const prefix = config.hlsDir.replace(/\/$/, '') + '/';
  for (const pid of pids) {
    if (pid === process.pid) continue;
    let cmd = '';
    try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
    if (!cmd.includes(prefix) || !/ffmpeg/.test(cmd.split('\0')[0])) continue;
    const m = new RegExp(prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)/').exec(cmd);
    if (!m) continue;
    const id = Number(m[1]);
    const entry = procs.get(id);
    if (entry && entry.pid === pid) continue; // le nôtre
    if (archivers.get(id)?.pid === pid) continue; // notre archiveur catch-up
    if (webVariants.get(id)?.pid === pid) continue; // notre variante web (lecteur navigateur)
    try { process.kill(pid, 'SIGKILL'); killed++; } catch {}
  }
  if (killed) sysLog('stream', `${killed} processus FFmpeg orphelin(s)/doublon(s) supprimé(s)`, { level: 'warn' });
  return killed;
}


// ------------------------------------------------------------
//  Archiveur catch-up / timeshift : un FFmpeg séparé par flux, qui lit le HLS local du flux et écrit des segments horodatés
//  (epoch) dans le dossier d'archives. Indépendant du flux : activé / désactivé / reconfiguré (durée, compression) à chaud,
//  sans redémarrage du flux ni coupure des lecteurs. Réconcilié toutes les 30 s par la maintenance.
// ------------------------------------------------------------
const archivers = new Map(); // streamId -> { child, pid, key, startedAt, restarts, lastStart }
export const ARCHIVE_QUALITIES = {
  off: { label: 'Copie (qualité source)', args: ['-c', 'copy'] },
  light: { label: 'Légère — 720p H.264 ≈ 1,5 Mbps', args: ['-map', '0:v:0', '-map', '0:a?', '-sn', '-dn', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-maxrate', '1800k', '-bufsize', '3600k', '-vf', "scale='min(1280,iw)':-2", '-g', '50', '-c:a', 'aac', '-b:a', '96k', '-ac', '2'] },
  strong: { label: 'Forte — 540p H.264 ≈ 800 kbps', args: ['-map', '0:v:0', '-map', '0:a?', '-sn', '-dn', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-maxrate', '1000k', '-bufsize', '2000k', '-vf', "scale='min(960,iw)':-2", '-g', '50', '-c:a', 'aac', '-b:a', '64k', '-ac', '2'] },
};
// v1.1.3 : charge CPU du réencodage des archives (réglage archive_cpu). Mesuré sur une source 1080p50 → 720p :
//   normal : x264 veryfast, cadence d'origine (référence) ; low : 25 images/s max + redimensionnement rapide (≈ −33 % de CPU, même
//   taille) ; min : idem + x264 ultrafast (≈ −57 % de CPU, fichiers ≈ +50 % à qualité visuelle proche, plafonnés par le débit max).
export const ARCHIVE_CPU = { normal: 'Normale', low: 'Réduite (25 i/s max)', min: 'Minimale (ultrafast, 25 i/s max)' };
export function archiveArgs(quality) {
  const base = ARCHIVE_QUALITIES[quality].args; if (quality === 'off') return base;
  const cpu = getSetting('archive_cpu', 'normal'); if (!ARCHIVE_CPU[cpu] || cpu === 'normal') return base;
  const out = [...base];
  const i = out.indexOf('-vf'); out[i + 1] = `fps=fps='min(25,source_fps)',${out[i + 1]}:flags=fast_bilinear`;
  if (cpu === 'min') out[out.indexOf('-preset') + 1] = 'ultrafast';
  return out;
}
export function archiveQuality(stream) { const q = stream?.tv_archive_quality || getSetting('archive_quality', 'off') || 'off'; return ARCHIVE_QUALITIES[q] ? q : 'off'; }
function archiveWanted(stream) {
  const hours = Number(stream?.tv_archive_hours) || Number(stream?.tv_archive_duration) * 24 || 0;
  if (hours <= 0) return false;
  return !stream.tv_archive_server_id || Number(stream.tv_archive_server_id) === config.serverId;
}
function stopArchiver(id, reason = '') {
  const a = archivers.get(id); if (!a) return;
  archivers.delete(id);
  if (a.pid > 0) { // pid 0 = archiveur suspendu (disque plein, SFTP non monté) : kill(0) viserait tout le groupe de processus
    try { process.kill(a.pid, 'SIGTERM'); } catch {}
    setTimeout(() => { try { process.kill(a.pid, 'SIGKILL'); } catch {} }, 4000).unref();
  }
  try { fs.unlinkSync(path.join(archivePath(id), 'archiver.pid')); } catch {}
  if (reason) sysLog('stream', `${tag(id, procs.get(id))} : archiveur catch-up arrêté (${reason})`, { meta: { stream_id: id } });
}
/** Démarre / redémarre l'archiveur d'un flux en cours si nécessaire (config changée, processus mort, flux relancé) */
function ensureArchiver(id, entry, stream) {
  const wanted = archiveWanted(stream) && entry && !entry.stopping && entry.ready !== false && !entry.legacyArchive;
  const cur = archivers.get(id);
  if (!wanted) { if (cur) stopArchiver(id, 'catch-up désactivé'); return; }
  const quality = archiveQuality(stream);
  const key = `${quality}|${quality === 'off' ? '' : getSetting('archive_cpu', 'normal')}|${archivePath(id)}|${entry.startedAt}|${entry.pid}`;
  if (cur && cur.key === key && pidAlive(cur.pid)) return;
  if (cur) { if (cur.lastStart && Date.now() - cur.lastStart < 15000 && !pidAlive(cur.pid)) return; stopArchiver(id); }
  // stockage SFTP : jamais d'enregistrement tant que le montage n'est pas actif (on écrirait sur le disque local, sous le point de montage)
  if (!archiveReady()) { if (!cur?.suspended) sysLog('stream', `${tag(id, entry)} : catch-up suspendu, stockage SFTP non monté (voir Paramètres → VOD → État du stockage)`, { level: 'warn', meta: { stream_id: id } }); archivers.set(id, { pid: 0, key, lastStart: Date.now(), suspended: true }); return; }
  const archDir = archivePath(id);
  try { fs.mkdirSync(archDir, { recursive: true }); } catch (e) { sysLog('stream', `${tag(id, entry)} : dossier d'archives inaccessible (${e.message})`, { level: 'warn', meta: { stream_id: id } }); return; }
  const minFree = (Number(getSetting('archive_min_free_gb', 5)) || 5) * 1024 ** 3;
  if (archiveFree(archDir) < minFree) { if (!cur) sysLog('stream', `${tag(id, entry)} : catch-up suspendu, espace disque insuffisant sur ${path.dirname(archDir)} (< ${Math.round(minFree / 1024 ** 3)} Go libres)`, { level: 'warn', meta: { stream_id: id } }); archivers.set(id, { pid: 0, key, lastStart: Date.now(), suspended: true }); return; }
  const playlist = path.join(hlsPath(id), 'index.m3u8');
  if (!fs.existsSync(playlist)) return;
  const archSecs = Number(getSetting('archive_segment_seconds', 60)) || 60;
  // v2.9.43 : timestamps CONTINUS d'un segment à l'autre (plus de -reset_timestamps), comme XC_VM / XUI : le replay est alors une
  // simple concaténation d'octets des fichiers minute, sans FFmpeg à la lecture. Le marqueur format.json date le passage à ce mode
  // (les segments antérieurs, repartant de 0, sont encore lus par remux).
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'warning', '-fflags', '+genpts+discardcorrupt', '-live_start_index', '-2', '-i', playlist,
    ...archiveArgs(quality), '-f', 'segment', '-segment_time', String(archSecs), '-strftime', '1', '-segment_format', 'mpegts', '-segment_format_options', 'mpegts_flags=+resend_headers', path.join(archDir, '%s.ts')];
  let logFd = null; try { logFd = fs.openSync(path.join(hlsPath(id), 'archiver.log'), 'a'); fs.writeSync(logFd, `\n==== ${new Date().toISOString()} ${config.ffmpeg} ${args.join(' ')}\n`); } catch {}
  // réencodage en priorité basse (nice 10) : l'archivage ne prend jamais le CPU des flux en direct
  const child = quality === 'off' ? spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', logFd ?? 'ignore'], detached: true }) : spawn('nice', ['-n', '10', config.ffmpeg, ...args], { stdio: ['ignore', 'ignore', logFd ?? 'ignore'], detached: true });
  child.unref(); if (logFd != null) fs.closeSync(logFd);
  const a = { child, pid: child.pid, key, startedAt: Date.now(), lastStart: Date.now(), restarts: (cur?.restarts || 0) + (cur ? 1 : 0), quality };
  archivers.set(id, a);
  try { fs.writeFileSync(path.join(archDir, 'archiver.pid'), JSON.stringify({ pid: child.pid, serverId: config.serverId, startedAt: a.startedAt })); } catch {}
  child.on('exit', () => { if (archivers.get(id) === a) { a.pid = 0; } });
  sysLog('stream', `${tag(id, entry)} : archiveur catch-up ${cur ? 'relancé' : 'démarré'} (${ARCHIVE_QUALITIES[quality].label}${quality !== 'off' ? ', réencodage CPU' : ''})`, { meta: { stream_id: id } });
}
/** Réconciliation : archiveurs à jour pour tous les flux en cours, arrêt de ceux dont le flux ne tourne plus */
export async function reconcileArchivers() {
  try {
    for (const id of [...archivers.keys()]) if (!procs.has(id)) stopArchiver(id, 'flux arrêté');
    if (!procs.size) return;
    const rows = await many('SELECT id, tv_archive_hours, tv_archive_duration, tv_archive_server_id, tv_archive_quality FROM streams WHERE id = ANY($1)', [[...procs.keys()]]);
    for (const r of rows) { const e = procs.get(r.id); if (!e) continue; if (e.stream) Object.assign(e.stream, r); ensureArchiver(r.id, e, r); }
  } catch (e) { console.error('[archiver]', e.message); }
}
/** État de l'archiveur d'un flux (pour l'UI) */
/** Flux dont ce serveur écrit l'archive en ce moment */
export const archivingIds = () => [...archivers.keys()];
export function archiverState(id) { const a = archivers.get(Number(id)); return a ? { running: a.pid > 0 && pidAlive(a.pid), suspended: !!a.suspended, quality: a.quality || null, since: a.startedAt || null, restarts: a.restarts || 0 } : null; }
/** Au démarrage : tue les archiveurs laissés par une instance précédente (ils seront relancés proprement) */
export function killOrphanArchivers() {
  let n = 0; let dirs = [];
  try { dirs = fs.readdirSync(path.dirname(archivePath(0))).filter((d) => /^\d+$/.test(d)); } catch { return 0; }
  // archiveurs orphelins SANS fichier pid (la purge le supprimait) : on les retrouve par leur ligne de commande
  try {
    const root = path.dirname(archivePath(0));
    for (const pid of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      let cmd = ''; try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
      if (cmd.includes('-live_start_index') && cmd.includes('-segment_format') && cmd.includes(root + path.sep)) { try { process.kill(Number(pid), 'SIGTERM'); n++; } catch {} }
    }
  } catch {}
  for (const d of dirs) {
    const f = path.join(archivePath(Number(d)), 'archiver.pid');
    try { const meta = JSON.parse(fs.readFileSync(f, 'utf8')); if (meta.serverId === config.serverId && pidAlive(meta.pid)) { process.kill(meta.pid, 'SIGTERM'); n++; } fs.unlinkSync(f); } catch {}
  }
  return n;
}

// ------------------------------------------------------------
//  Variante web (lecteur navigateur de l'espace client) : un FFmpeg sidecar par flux, comme l'archiveur, qui lit le HLS local
//  et écrit un HLS lisible par hls.js / Safari dans <hlsDir>/<id>/web/ : vidéo copiée (h264/hevc progressif) ou désentrelacée +
//  réencodée (libx264), audio converti en AAC stéréo si ce n'est pas déjà de l'AAC / MP3. Quand rien n'est à convertir, aucun
//  processus : le HLS d'origine est servi tel quel (mode « passthrough »). Démarrée à la 1re demande, arrêtée 60 s après le dernier
//  accès (clé Redis web:live:<id>:last), réconciliée par la maintenance, tuée avec le flux (onExit) et au boot (orphelins).
// ------------------------------------------------------------
const webVariants = new Map(); // streamId -> { child, pid, key, startedAt, lastStart, mode: 'variant'|'passthrough', decision, restarts }
export const WEB_IDLE_MS = 60_000;
export const webPath = (id) => path.join(hlsPath(id), 'web');
export const webLastKey = (id) => `web:live:${Number(id)}:last`;
const WEB_VIDEO_OK = new Set(['h264', 'hevc']);
const WEB_AUDIO_OK = new Set(['aac', 'mp3']);
const isInterlacedOrder = (fo) => !!fo && fo !== 'progressive' && fo !== 'unknown';

/** Décision pure à partir d'une sonde { video: {codec, field_order}, audio: {codec} } → { transcode, video_copy, deinterlace, audio_copy, hevc } */
export function webDecisionFromInfo(info) {
  const v = info?.video || null, a = info?.audio || null;
  const vcodec = String(v?.codec || '').toLowerCase(), acodec = String(a?.codec || '').toLowerCase();
  const deinterlace = !!v && (isInterlacedOrder(v.field_order) || v.interlaced === true);
  const video_copy = !!v && WEB_VIDEO_OK.has(vcodec) && !deinterlace;
  const audio_copy = !a || WEB_AUDIO_OK.has(acodec);
  return { transcode: !video_copy || !audio_copy, video_copy, deinterlace, audio_copy, hevc: vcodec === 'hevc', known: !!v };
}
/** Le flux est-il réencodé par son propre FFmpeg (profil / args / désentrelacement) ? Dans ce cas la sortie HLS n'a plus rien de la source. */
function streamIsCopy(stream) {
  const custom = stream?.custom_ffmpeg_args || stream?.profile_args || '-c copy';
  const isCopy = /(^|\s)-c(:v)?\s+copy(\s|$)/.test(custom) && !/-c:v\s+(?!copy)/.test(custom);
  return isCopy && !stream?._deinterlace && !['field', 'frame'].includes(String(stream?.deinterlace_mode || ''));
}
/**
 * Décision à partir d'une ligne `streams` (sources_info / codec_info) sans sonder : utilisable depuis les workers HTTP (POST /play).
 * → objet décision, ou null si inconnu (sonde nécessaire).
 */
export function webDecisionFromRow(stream, sourceIdx = null) {
  if (!stream) return null;
  const idx = sourceIdx ?? Number(stream.current_source_idx) ?? 0;
  const src = stream.sources?.length ? stream.sources[idx % stream.sources.length] : null;
  if (streamIsCopy(stream)) {
    const si = Array.isArray(stream.sources_info) ? stream.sources_info.find((i) => i && i.ok && i.url === src && i.video) : null;
    if (si) return webDecisionFromInfo(si);
  }
  const ci = stream.codec_info && typeof stream.codec_info === 'object' && stream.codec_info.video ? stream.codec_info : null;
  if (ci) return webDecisionFromInfo(ci);
  return null;
}

/** Détection d'entrelacement fiable : décode quelques images (ffprobe -show_frames) — field_order au niveau flux est souvent « unknown »
 *  sur les captures DVB (TNT / satellite). Renvoie true/false, ou null si indéterminable. */
export function probeInterlacedFrames(input, { timeoutMs = 20000, frames = 16 } = {}) {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=interlaced_frame', '-read_intervals', `%+#${frames}`, '-of', 'csv=p=0'];
    if (/^https?:\/\//i.test(input)) args.unshift('-user_agent', 'NetCast-Probe');
    execFile(config.ffprobe, [...args, input], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      const vals = String(stdout || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => Number(l.split(',')[0]));
      if (!vals.length) return resolve(null);
      resolve(vals.filter((v) => v === 1).length >= Math.max(1, Math.ceil(vals.length / 3)));
    });
  });
}
/** Décision pour un flux en cours ici : sources_info → codec_info (sonde de sortie) → ffprobe du HLS local (cache Redis 1 h). */
async function webDecision(id, entry) {
  const stream = entry.stream;
  const key = `web:probe:${id}:${entry.sourceIdx}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached);
  const local = path.join(hlsPath(id), 'index.m3u8');
  let d = webDecisionFromRow(stream, entry.sourceIdx) || (entry.codecInfo?.video ? webDecisionFromInfo(entry.codecInfo) : null);
  if (!d) {
    const info = await probe(local, { timeoutMs: 20000 });
    d = info.ok && info.video ? webDecisionFromInfo(info) : { transcode: false, video_copy: true, audio_copy: true, deinterlace: false, hevc: false, known: false };
  }
  // flux copié tel quel et non détecté entrelacé : on vérifie sur de vraies images (field_order « unknown » fréquent en DVB)
  if (d.video_copy && !d.deinterlace && streamIsCopy(stream)) {
    const il = await probeInterlacedFrames(local);
    if (il === true) { d = { ...d, deinterlace: true, video_copy: false, transcode: true, detected: 'frames' }; }
  }
  await redis.set(key, JSON.stringify(d), 'EX', 3600).catch(() => {});
  return d;
}
function stopWebVariant(id, reason = '', signal = 'SIGTERM') {
  const w = webVariants.get(id); if (!w) return;
  webVariants.delete(id);
  if (w.pid) { try { process.kill(w.pid, signal); } catch {} const pid = w.pid; if (signal !== 'SIGKILL') setTimeout(() => { try { process.kill(pid, 'SIGKILL'); } catch {} }, 3000).unref(); }
  try { fs.rmSync(webPath(id), { recursive: true, force: true }); } catch {}
  if (reason && w.mode === 'variant') sysLog('stream', `${tag(id, procs.get(id))} : variante web arrêtée (${reason})`, { meta: { stream_id: id } });
}
function spawnWebVariant(id, entry, decision, prev, remoteUrl = null) {
  const dir = webPath(id);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const playlist = remoteUrl || path.join(hlsPath(id), 'index.m3u8');
  const video = decision.video_copy ? ['-c:v', 'copy', ...(decision.hevc ? ['-tag:v', 'hvc1'] : [])]
    : [...(decision.deinterlace ? ['-vf', 'yadif=0:-1:0'] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-level', '4.1', '-crf', '23', '-maxrate', '4M', '-bufsize', '8M', '-pix_fmt', 'yuv420p', '-g', '100', '-sc_threshold', '0', '-x264-params', 'nal-hrd=none:aud=1'];
  // vidéo réencodée → audio toujours réencodé en AAC-LC 48 kHz stéréo (normalise HE-AAC / LATM / débits exotiques)
  const audio = decision.audio_copy && decision.video_copy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000', '-profile:a', 'aac_low'];
  const inputOpts = remoteUrl ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-rw_timeout', '20000000', '-user_agent', 'NetCast-WebVariant'] : ['-live_start_index', '-3'];
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'warning', '-fflags', '+genpts+discardcorrupt', ...inputOpts, '-i', playlist,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', ...video, ...audio, '-max_muxing_queue_size', '2048',
    '-f', 'hls', '-hls_time', '4', '-hls_list_size', '6', '-hls_delete_threshold', '2', '-hls_flags', 'delete_segments+independent_segments', '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', path.join(dir, 'seg_%05d.ts'), path.join(dir, 'index.m3u8')];
  let logFd = null; try { logFd = fs.openSync(path.join(hlsPath(id), 'web.log'), 'a'); fs.writeSync(logFd, `\n==== ${new Date().toISOString()} ${config.ffmpeg} ${args.join(' ')}\n`); } catch {}
  const child = spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', logFd ?? 'ignore'], detached: true });
  child.unref(); if (logFd != null) fs.closeSync(logFd);
  const w = { child, pid: child.pid, key: remoteUrl ? `remote|${remoteUrl}` : `${entry.pid}|${entry.sourceIdx}`, startedAt: Date.now(), lastStart: Date.now(), mode: 'variant', remote: remoteUrl || null, decision, restarts: (prev?.restarts || 0) + (prev ? 1 : 0) };
  webVariants.set(id, w);
  try { fs.writeFileSync(path.join(dir, 'variant.pid'), JSON.stringify({ pid: child.pid, serverId: config.serverId, startedAt: w.startedAt })); } catch {}
  child.on('exit', () => { if (webVariants.get(id) === w) w.pid = 0; });
  sysLog('stream', `${tag(id, entry)} : variante web ${prev ? 'relancée' : 'démarrée'}${!remoteUrl ? '' : remoteUrl.includes('/internal/relay/') ? ' depuis un edge (relais)' : ' depuis le lien lecteur web'} (vidéo ${decision.video_copy ? 'copie' : decision.deinterlace ? 'désentrelacée + H.264' : 'H.264'}, audio ${decision.audio_copy ? 'copie' : 'AAC'})`, { meta: { stream_id: id, pid: child.pid } });
  return w;
}
/**
 * Demande la variante web d'un flux en cours sur ce serveur (idempotent, appelé à chaque playlist).
 * → { mode: 'passthrough'|'variant', ready, transcode, decision } ; lève si le flux ne tourne pas ici.
 */
export async function ensureWebVariant(id) {
  id = Number(id);
  const entry = procs.get(id);
  if (!entry || entry.stopping || !entry.ready) throw new Error('flux non démarré sur ce serveur');
  await redis.set(webLastKey(id), String(Date.now()), 'EX', 600).catch(() => {});
  const key = `${entry.pid}|${entry.sourceIdx}`;
  let w = webVariants.get(id);
  if (w && w.key !== key) { stopWebVariant(id, 'flux relancé'); w = null; }
  if (!w) {
    const decision = await webDecision(id, entry);
    if (procs.get(id) !== entry) throw new Error('flux relancé');
    w = webVariants.get(id); // une autre requête a pu démarrer la variante pendant la sonde
    if (!w) {
      if (decision.deinterlace && getSetting('web_player_deinterlace', false) !== true && entry?.stream?.web_player !== 'on') { const e = new Error('Chaîne entrelacée (TNT / satellite) : non compatible avec le lecteur web pour le moment'); e.code = 'INTERLACED'; await redis.set(`web:unsupported:${id}`, '1', 'EX', 6 * 3600).catch(() => {}); throw e; }
      if (!decision.transcode) { w = { pid: 0, key, startedAt: Date.now(), lastStart: Date.now(), mode: 'passthrough', decision, restarts: 0 }; webVariants.set(id, w); }
      else w = spawnWebVariant(id, entry, decision, null);
    }
  } else if (w.mode === 'variant' && !w.pid && Date.now() - w.lastStart > 5000) w = spawnWebVariant(id, entry, w.decision, w); // processus mort : relance (5 s mini)
  return webVariantState(id);
}
/**
 * Variante web d'un flux qui tourne sur un AUTRE serveur (edge) : le main lit le relais MPEG-TS de l'edge (/internal/relay)
 * et produit lui-même le HLS navigateur. Toujours un processus FFmpeg (au minimum un remux), décision copy/transcode d'après la base.
 */
export async function ensureWebVariantRemote(id, relayUrl, streamRow = null) {
  id = Number(id);
  await redis.set(webLastKey(id), String(Date.now()), 'EX', 600).catch(() => {});
  const key = `remote|${relayUrl}`;
  let w = webVariants.get(id);
  if (w && w.key !== key) { stopWebVariant(id, 'source changée'); w = null; }
  if (!w) {
    const row = streamRow || await one('SELECT * FROM streams WHERE id=$1', [id]);
    const ckey = `web:probe:remote:${id}`;
    let decision = null; try { const c = await redis.get(ckey); if (c) decision = JSON.parse(c); } catch {}
    if (!decision) {
      decision = (row && webDecisionFromRow(row)) || { transcode: true, video_copy: true, audio_copy: false, deinterlace: false, hevc: false, known: false };
      if (decision.video_copy && !decision.deinterlace && (!row || streamIsCopy(row))) { const il = await probeInterlacedFrames(relayUrl, { timeoutMs: 25000 }); if (il === true) decision = { ...decision, deinterlace: true, video_copy: false, detected: 'frames' }; }
      decision.transcode = true; // remux obligatoire (entrée distante)
      await redis.set(ckey, JSON.stringify(decision), 'EX', 3600).catch(() => {});
    }
    if (decision.deinterlace && getSetting('web_player_deinterlace', false) !== true && row?.web_player !== 'on') { const e = new Error('Chaîne entrelacée (TNT / satellite) : non compatible avec le lecteur web pour le moment'); e.code = 'INTERLACED'; await redis.set(`web:unsupported:${id}`, '1', 'EX', 6 * 3600).catch(() => {}); throw e; }
    w = spawnWebVariant(id, { pid: 0, sourceIdx: 0, stream: row || { id } }, decision, null, relayUrl);
  } else if (!w.pid && Date.now() - w.lastStart > 5000) w = spawnWebVariant(id, { pid: 0, sourceIdx: 0, stream: { id } }, w.decision, w, relayUrl);
  return webVariantState(id);
}
/**
 * Lien dédié au lecteur web (streams.web_source, 3.4) : le panel lit CE lien à la demande et en fait le HLS du navigateur, sans
 * toucher au flux principal (qui peut rester entrelacé pour les applications). Arrêt automatique sans spectateur, comme les variantes.
 */
export async function ensureWebVariantSource(id, url) {
  id = Number(id);
  await redis.set(webLastKey(id), String(Date.now()), 'EX', 600).catch(() => {});
  const key = `remote|${url}`;
  let w = webVariants.get(id);
  if (w && w.key !== key) { stopWebVariant(id, 'lien lecteur web'); w = null; }
  if (!w) {
    const ckey = `web:probe:src:${id}`;
    let decision = null; try { const c = JSON.parse(await redis.get(ckey)); if (c?.url === url) decision = c.decision; } catch {}
    if (!decision) {
      const info = await probe(url, { timeoutMs: 20000 }).catch(() => null);
      // sonde impossible : on copie la vidéo et on refait l'audio en AAC (cas le plus courant d'un lien déjà prévu pour le web)
      decision = info?.ok && info.video ? webDecisionFromInfo(info) : { video_copy: true, audio_copy: false, deinterlace: false, hevc: false, known: false };
      decision.transcode = true; // toujours un processus (entrée distante)
      await redis.set(ckey, JSON.stringify({ url, decision }), 'EX', 3600).catch(() => {});
    }
    w = webVariants.get(id) || spawnWebVariant(id, { pid: 0, sourceIdx: 0, stream: { id } }, decision, null, url);
  } else if (!w.pid && Date.now() - w.lastStart > 5000) w = spawnWebVariant(id, { pid: 0, sourceIdx: 0, stream: { id } }, w.decision, w, url);
  return webVariantState(id);
}
/** État de la variante web d'un flux (null si aucune) */
export function webVariantState(id) {
  const w = webVariants.get(Number(id)); if (!w) return null;
  let ready = w.mode === 'passthrough';
  if (!ready) { try { ready = fs.readFileSync(path.join(webPath(id), 'index.m3u8'), 'utf8').includes('.ts'); } catch {} }
  return { mode: w.mode, ready, transcode: w.mode === 'variant', running: w.mode === 'variant' ? w.pid > 0 && pidAlive(w.pid) : false, decision: w.decision, since: w.startedAt, restarts: w.restarts };
}
/** Réconciliation (maintenance) : arrêt des variantes sans accès depuis 60 s ou dont le flux est arrêté ; relance si le processus est mort. */
export async function reconcileWebVariants() {
  for (const [id, w] of [...webVariants]) {
    const entry = procs.get(id);
    const last = Number(await redis.get(webLastKey(id)).catch(() => 0)) || w.startedAt;
    if (Date.now() - last > WEB_IDLE_MS) { stopWebVariant(id, `aucun lecteur web depuis ${Math.round((Date.now() - last) / 1000)} s`); continue; }
    if (w.remote) { if (w.pid && !pidAlive(w.pid)) w.pid = 0; if (!w.pid && Date.now() - w.lastStart > 5000) spawnWebVariant(id, { pid: 0, sourceIdx: 0, stream: { id } }, w.decision, w, w.remote); continue; }
    if (!entry || entry.stopping) { stopWebVariant(id, 'flux arrêté'); continue; }
    if (w.key !== `${entry.pid}|${entry.sourceIdx}`) { stopWebVariant(id, 'flux relancé'); continue; } // sera relancée à la prochaine playlist
    if (w.mode === 'variant' && w.pid && !pidAlive(w.pid)) w.pid = 0;
    if (w.mode === 'variant' && !w.pid && Date.now() - w.lastStart > 5000 && entry.ready) spawnWebVariant(id, entry, w.decision, w);
  }
}
/** Au démarrage : tue les variantes web laissées par une instance précédente et supprime leurs dossiers */
export function killOrphanWebVariants() {
  let n = 0; let dirs = [];
  try { dirs = fs.readdirSync(config.hlsDir).filter((d) => /^\d+$/.test(d)); } catch { return 0; }
  for (const d of dirs) {
    const dir = webPath(Number(d));
    if (!fs.existsSync(dir)) continue;
    try { const meta = JSON.parse(fs.readFileSync(path.join(dir, 'variant.pid'), 'utf8')); if (meta.serverId === config.serverId && pidAlive(meta.pid)) { process.kill(meta.pid, 'SIGTERM'); n++; } } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  return n;
}
function stopAllWebVariants() { for (const id of [...webVariants.keys()]) stopWebVariant(id, '', 'SIGKILL'); } // arrêt du panel : immédiat (le processus se termine avant tout délai)

// ------------------------------------------------------------
//  Maintenance périodique
// ------------------------------------------------------------
function measureBitrate(dir) {
  try {
    const lines = fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8').split('\n');
    let dur = 0, bytes = 0;
    for (let i = 0; i < lines.length; i++) {
      const m = /^#EXTINF:([\d.]+)/.exec(lines[i]);
      if (m && lines[i + 1] && !lines[i + 1].startsWith('#')) { try { bytes += fs.statSync(path.join(dir, lines[i + 1].trim())).size; dur += Number(m[1]); } catch {} }
    }
    return dur > 0 ? Math.round((bytes * 8) / dur / 1000) : 0;
  } catch { return 0; }
}

/** live.ts grandit sans fin : on libère l'espace derrière la fenêtre des 8 derniers Mo (trou dans le fichier, offsets inchangés). */
export function holeEnd() { return 0; } // conservé pour compatibilité : plus de live.ts ni de fallocate depuis la 1.9.20

export function startMaintenance() {
  let tick = 0;
  setInterval(async () => {
    if (++tick % 6 === 0) sweepStrays();
    if (tick % 3 === 0) await reconcileArchivers();
    await reconcileWebVariants().catch(() => {});
    // toutes les minutes : un flux qui tourne ICI alors que ses serveurs imposés ne nous incluent pas (ex. lancé en secours sur le
    // main pendant qu'un edge était hors ligne) est arrêté dès que l'un de ses serveurs le diffuse — jamais deux copies d'un flux
    if (tick % 6 === 0 && procs.size) {
      try {
        const ids = [...procs.keys()];
        const rows = await many('SELECT id, server_ids, relay_map, server_modes FROM streams WHERE id = ANY($1) AND system_key IS NULL', [ids]);
        for (const r of rows) {
          const e = procs.get(r.id); if (!e || e.stopping || e.relayFrom) continue;
          const sids = r.server_ids || []; if (!sids.length || sids.includes(config.serverId)) continue;
          const isMaster = Object.values(r.relay_map || {}).map(Number).includes(config.serverId); if (isMaster) continue;
          const elsewhere = (await runningServers(r.id).catch(() => [])).filter((x) => x !== config.serverId && sids.includes(x));
          // on coupe même avec des spectateurs : ils sont renvoyés par le load balancer vers un serveur qui diffuse le flux
          // (un serveur non listé ne diffuse jamais un flux — sauf relais interne en cours vers un autre serveur)
          if ((await redis.scard(`stream:${r.id}:relays:${config.serverId}`).catch(() => 0)) > 0) continue;
          sysLog('stream', `${tag(r.id, e)} : ce serveur (${config.serverId}) n'est pas dans les serveurs du flux${elsewhere.length ? ` (diffusé par ${elsewhere.join(', ')})` : ''} → arrêt de la copie locale, lecteurs renvoyés vers un serveur diffuseur`, { meta: { stream_id: r.id } }); stop(r.id).catch(() => {});
        }
      } catch {}
    }
    const idle = Number(getSetting('on_demand_idle_timeout', 60)) * 1000;
    const recheck = Number(getSetting('quality_recheck_minutes', 3)) * 60000;
    for (const [id, entry] of procs) {
      if (entry.stopping) continue;
      const members = await redis.smembers(`stream:${id}:clients`);
      let alive = 0, mine = 0;
      if (members.length) { const pipe = redis.pipeline(); for (const c of members) pipe.hget(`conn:${c}`, 'server_id'); const res = await pipe.exec(); const dead = []; res.forEach(([, sid], i) => { if (sid != null) { alive++; if (Number(sid) === config.serverId) mine++; } else dead.push(members[i]); }); if (dead.length) await redis.srem(`stream:${id}:clients`, ...dead); }
      entry.stats.local_clients = mine; // spectateurs connectés à CE serveur (détail « +N » de la liste des streams)
      await markRunning(id, entry);
      // clients relais (autres serveurs qui nous prennent le flux)
      const relays = await redis.scard(`stream:${id}:relays:${config.serverId}`);
      const br = measureBitrate(hlsPath(id));
      const fields = {};
      if (alive !== entry.stats.clients) { entry.stats.clients = alive; fields.clients = alive; }
      if (br && Math.abs(br - (entry.stats.bitrate_kbps || 0)) > 50) { entry.stats.bitrate_kbps = br; fields.bitrate_kbps = br; }
      if (Object.keys(fields).length) setStatus(id, fields);
      if (entry.ready && recheck > 0 && Date.now() - entry.lastProbe > recheck) probeOutput(id, entry);
      // chien de garde : source qui ne produit plus rien (FFmpeg vivant mais aucun nouveau segment) -> bascule sur la source suivante
      if (entry.ready && !entry.stopping) {
        const segDurMs = (Number(getSetting('hls_segment_duration', 6)) || 6) * 1000;
        const limit = Math.max(3 * segDurMs, (Number(getSetting('stall_timeout_seconds', 45)) || 45) * 1000);
        const last = newestSegmentMtime(hlsPath(id));
        if (last && Date.now() - last > limit && Date.now() - entry.startedAt > limit) {
          sysLog('stream', `${tag(id, entry)} : aucun nouveau segment depuis ${Math.round((Date.now() - last) / 1000)} s sur la source ${(entry.sourceIdx % (entry.stream.sources?.length || 1)) + 1} → redémarrage${(entry.stream.sources?.length || 1) > 1 ? ' sur la source suivante' : ''}`, { level: 'warn', meta: { stream_id: id } });
          entry.killReason = `chien de garde : aucun nouveau segment depuis ${Math.round((Date.now() - last) / 1000)} s (source ${(entry.sourceIdx % (entry.stream.sources?.length || 1)) + 1})`;
          try { process.kill(entry.pid, 'SIGKILL'); } catch {}   // onExit enchaîne sur la source suivante (dossier HLS conservé)
          continue;
        }
      }
      // retour automatique sur la source principale quand elle répond de nouveau
      // retour sur la source principale : intervalle doublé à chaque retour qui échoue en moins de 10 min (source 1 instable →
      // on ne fait plus l'aller-retour toutes les minutes), remis à zéro quand la source 1 tient 10 min
      const pen = failbackPenalty.get(id) || 0;
      if (pen && (entry.sourceIdx % (entry.stream.sources?.length || 1)) === 0 && Date.now() - entry.startedAt > 600000) failbackPenalty.delete(id);
      const fb = Math.min(Number(getSetting('source_failback_minutes', 1)) * 60000 * 2 ** pen, 3600000);
      if (fb > 0 && entry.ready && (entry.sourceIdx % (entry.stream.sources?.length || 1)) > 0 && !entry.relayFrom && entry.stream.sources?.length > 1 && Date.now() - entry.lastFailback > fb) {
        entry.lastFailback = Date.now();
        probe(entry.stream.sources[0], { userAgent: entry.stream.user_agent, timeoutMs: 15000 }).then(async (r) => {
          if (!r?.ok || procs.get(id) !== entry || entry.stopping) return;
          sysLog('stream', `${tag(id, entry)} : la source principale répond de nouveau → retour sur la source 1 (les lecteurs restent connectés)`, { meta: { stream_id: id } });
          await switchSource(id, 0);
        }).catch(() => {});
      }
      if (alive === 0 && relays === 0) {
        // la configuration a pu changer depuis le démarrage (mode on-demand / modes par serveur) : on relit les deux champs avant de décider
        const fresh = await one('SELECT on_demand, server_modes FROM streams WHERE id=$1', [id]).catch(() => null);
        if (fresh) { entry.stream.on_demand = fresh.on_demand; entry.stream.server_modes = fresh.server_modes || {}; }
      }
      if (alive === 0 && relays === 0 && await effectiveOnDemand(entry.stream)) {
        const last = Math.max(Number(await redis.get(`stream:${id}:last_access`)) || 0, entry.startedAt);
        if (Date.now() - last > idle) { sysLog('stream', `${tag(id, entry)} : inactif depuis ${Math.round((Date.now() - last) / 1000)}s : arrêt on-demand`, { meta: { stream_id: id } }); stop(id); }
      }
    }
  }, 10000).unref();
}

/** Au boot : adopte les processus existants puis relance les flux permanents assignés à ce serveur. */
export async function bootPermanentStreams() {
  fs.mkdirSync(config.hlsDir, { recursive: true });
  const killedArch = killOrphanArchivers(); if (killedArch) sysLog('stream', `${killedArch} archiveur(s) catch-up de l'instance précédente arrêté(s) (relance automatique)`);
  const killedWeb = killOrphanWebVariants(); if (killedWeb) sysLog('stream', `${killedWeb} variante(s) web de l'instance précédente arrêtée(s)`);
  const adopted = await adoptOrphans();
  // dossiers HLS de flux qui ne tournent plus (instance précédente, flux arrêtés) : libérés tout de suite (tmpfs limité ; 8 Go de
  // segments morts ont déjà empêché des flux de démarrer). Les flux on-demand recréent leur dossier au premier spectateur.
  try {
    let freed = 0, n = 0;
    for (const d of fs.readdirSync(config.hlsDir).filter((x) => /^\d+$/.test(x))) {
      const id = Number(d); if (procs.has(id)) continue;
      const dir = path.join(config.hlsDir, d);
      try { for (const f of fs.readdirSync(dir)) { try { freed += fs.statSync(path.join(dir, f)).size; } catch {} } } catch {}
      try { fs.rmSync(dir, { recursive: true, force: true }); n++; } catch {}
    }
    if (n) sysLog('stream', `${n} dossier(s) HLS orphelin(s) supprimé(s) au démarrage (${Math.round(freed / 1024 / 1024)} Mo libérés)`);
  } catch {}
  // flux marqués « en cours » par CE serveur avant son redémarrage mais plus exécutés ici : « arrêté » sauf s'ils tournent sur un autre serveur
  for (const r of await many(`SELECT id FROM streams WHERE server_id=$1 AND status IN ('running','starting') AND NOT (id = ANY($2))`, [config.serverId, [...procs.keys()]])) {
    if (!(await othersRunning(r.id))) await query(`UPDATE streams SET status='stopped', pid=NULL, clients=0 WHERE id=$1`, [r.id]);
  }
  if (await serverOnDemand()) { sysLog('stream', `Serveur ${config.serverId} en on-demand : aucun flux permanent relancé au démarrage (ils démarreront à la demande)`); return adopted; }
  const rows = await many(`SELECT id, server_ids, relay_map, on_demand, server_modes FROM streams WHERE enabled = true AND admin_stopped = false AND (on_demand = false OR server_modes <> '{}'::jsonb)`);
  const mine = rows.filter((r) => { const mode = r.server_modes?.[String(config.serverId)]; if (mode) return mode === 'active' && !procs.has(r.id); return !r.on_demand && (!r.server_ids?.length ? !config.isEdge : r.server_ids.includes(config.serverId)) && !procs.has(r.id); });
  for (const r of mine) start(r.id).catch(() => {});
  if (mine.length) sysLog('stream', `${mine.length} flux permanents relancés au démarrage${adopted ? ` (${adopted} adoptés)` : ''}`);
}

/** Arrêt du panel : on laisse tourner les flux (adoptés au prochain démarrage) sauf demande explicite. */
export async function shutdownAll({ keep = true } = {}) {
  stopAllWebVariants(); // les variantes web ne sont pas adoptées : relancées à la demande par le prochain lecteur
  for (const [id, e] of procs) { if (e.poll) clearInterval(e.poll); if (!keep) await stop(id); }
}
