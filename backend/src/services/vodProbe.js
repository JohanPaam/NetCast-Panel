// Sonde des fichiers VOD locaux pour le lecteur web de l'espace client : ffprobe (JSON) → conteneur, codecs vidéo / audio,
// résolution, durée. Résultat en cache Redis 7 jours par chemin + taille + mtime (un fichier remplacé est re-sondé).
// Décision de lecture : « file » (lecture native <video> avec Range) si mp4/m4v/mov + h264/hevc + aac/mp3, sinon « hls »
// (session FFmpeg à la demande, cf. webVod.js).
import fs from 'node:fs';
import { getSetting } from '../lib/settings.js';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';

const TTL = 7 * 86400;
const MP4_CONTAINERS = new Set(['mp4', 'm4v', 'mov']);
const BROWSER_VIDEO = new Set(['h264', 'hevc']);
const BROWSER_AUDIO = new Set(['aac', 'mp3']);

/** Nom de conteneur court à partir du format_name de ffprobe (« mov,mp4,m4a,3gp,3g2,mj2 » → mp4) */
export function containerOf(formatName, file = '') {
  const f = String(formatName || '').toLowerCase();
  if (/(^|,)mp4(,|$)|(^|,)mov(,|$)/.test(f)) { const ext = file.toLowerCase().match(/\.(m4v|mov|mp4)$/)?.[1]; return ext || 'mp4'; }
  if (/matroska/.test(f)) return /\.webm$/i.test(file) ? 'webm' : 'mkv';
  if (/(^|,)avi(,|$)/.test(f)) return 'avi';
  if (/mpegts/.test(f)) return 'ts';
  if (/(^|,)flv(,|$)/.test(f)) return 'flv';
  return f.split(',')[0] || 'unknown';
}

function runProbe(file, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', '-analyzeduration', '4000000', '-probesize', '8000000', ...(/^https?:\/\//i.test(file) ? ['-user_agent', 'NetCast-Probe', '-rw_timeout', '15000000'] : []), file];
    execFile(config.ffprobe, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

/**
 * Sonde un fichier local (chemin venant de la base, jamais d'une entrée utilisateur).
 * → { container, video: { codec, width, height, field_order } | null, audio: { codec, channels } | null, duration } ou null si illisible.
 */
export async function probeVodFile(file) {
  let st;
  const remote = /^https?:\/\//i.test(String(file));
  if (!remote) { try { st = fs.statSync(file); } catch { return null; } if (!st.isFile()) return null; }
  const key = remote ? `vodprobe:v2:url:${crypto.createHash('sha1').update(file).digest('hex').slice(0, 24)}` : `vodprobe:v2:${crypto.createHash('sha1').update(file).digest('hex').slice(0, 24)}:${st.size}:${Math.round(st.mtimeMs)}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached);
  const j = await runProbe(file);
  if (!j || !Array.isArray(j.streams) || !j.streams.length) return null;
  const v = j.streams.find((s) => s.codec_type === 'video' && !(s.disposition?.attached_pic === 1));
  const a = j.streams.find((s) => s.codec_type === 'audio' && s.disposition?.default === 1) || j.streams.find((s) => s.codec_type === 'audio');
  const info = {
    container: containerOf(j.format?.format_name, file),
    video: v ? { codec: String(v.codec_name || '').toLowerCase(), width: v.width || null, height: v.height || null, field_order: v.field_order || null, pix_fmt: v.pix_fmt || null } : null,
    audio: a ? { codec: String(a.codec_name || '').toLowerCase(), channels: a.channels || null } : null,
    duration: j.format?.duration ? Math.round(Number(j.format.duration)) : (v?.duration ? Math.round(Number(v.duration)) : null),
    // pistes audio / sous-titres (lecteur web : choix de la langue) — index = index du flux dans le fichier (-map 0:<index>)
    audios: j.streams.filter((s) => s.codec_type === 'audio').map((s) => ({ index: s.index, codec: String(s.codec_name || '').toLowerCase(), channels: s.channels || null, lang: s.tags?.language || null, title: s.tags?.title || null, default: s.disposition?.default === 1 })),
    subs: j.streams.filter((s) => s.codec_type === 'subtitle').map((s) => ({ index: s.index, codec: String(s.codec_name || '').toLowerCase(), lang: s.tags?.language || null, title: s.tags?.title || null, default: s.disposition?.default === 1, forced: s.disposition?.forced === 1, text: ['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'].includes(String(s.codec_name || '').toLowerCase()) })),
  };
  await redis.set(key, JSON.stringify(info), 'EX', TTL).catch(() => {});
  return info;
}

/** « file » = lisible nativement par les navigateurs (mp4 + h264/hevc + aac/mp3), sinon « hls ». */
/** Capacités du navigateur (envoyées par le lecteur web avec POST /play) : { hevc, hevc10 } — absentes = prudence (pas de HEVC) */
export const normCaps = (c) => ({ hevc: c?.hevc === true, hevc10: c?.hevc10 === true });
const is10bit = (info) => /10le|10be|12le|12be/.test(String(info?.video?.pix_fmt || ''));
/** Le navigateur peut-il décoder la vidéo telle quelle ? H.264 toujours ; HEVC seulement si annoncé (10 bits : hevc10) */
export function browserCanPlayVideo(info, caps) {
  const v = info?.video?.codec || ''; if (v === 'h264') return true;
  if (v === 'hevc') { const c = normCaps(caps); return c.hevc && (!is10bit(info) || c.hevc10); }
  return false;
}
export function vodKindFor(info, caps = null) {
  if (!info) return 'hls';
  // WebM (VP8 / VP9 / AV1 + Opus / Vorbis) : lu nativement par tous les navigateurs modernes
  if (info.container === 'webm' && ['vp8', 'vp9', 'av1'].includes(info.video?.codec || '') && (!info.audio || ['opus', 'vorbis'].includes(info.audio.codec))) return 'file';
  if (!MP4_CONTAINERS.has(info.container)) return 'hls';
  if (!info.video || !browserCanPlayVideo(info, caps)) return 'hls';
  if (info.audio && !BROWSER_AUDIO.has(info.audio.codec)) return 'hls';
  return 'file';
}

/** Décision sans sonde (fichier sur un autre serveur) : d'après l'extension / le conteneur déclaré en base. */
export function vodKindByContainer(container, source = '') {
  const c = String(container || source.match(/\.([a-z0-9]{2,4})$/i)?.[1] || '').toLowerCase();
  return MP4_CONTAINERS.has(c) ? 'file' : 'hls';
}

/** Arguments d'encodage pour la session HLS VOD : copie si possible, sinon réencodage. */
export function vodTranscodeArgs(info, caps = null) {
  const acodec = info?.audio?.codec || '';
  // politique « require » : aucun réencodage vidéo (le navigateur a été filtré en amont) ; « transcode » : H.264 si non décodable
  const video_copy = String(getSetting('web_player_hevc_policy', 'require') || 'require') !== 'transcode' ? ['h264', 'hevc'].includes(info?.video?.codec || '') : browserCanPlayVideo(info, caps);
  // réencodage H.264 (HEVC non décodable par le navigateur, 10 bits, AV1, VC-1…) : hauteur plafonnée (web_vod_max_height, 0 = source)
  const maxH = Number(getSetting('web_vod_max_height', 1080)) || 0;
  const vf = maxH > 0 && (info?.video?.height || 0) > maxH ? ['-vf', `scale=-2:${maxH}`] : [];
  const video = video_copy ? ['-c:v', 'copy'] : [...vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '6M', '-bufsize', '12M', '-pix_fmt', 'yuv420p', '-g', '150', '-profile:v', 'high', '-level', '4.1'];
  const audio = !info?.audio ? [] : BROWSER_AUDIO.has(acodec) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2'];
  return { video, audio, video_copy, audio_copy: BROWSER_AUDIO.has(acodec), reason: video_copy ? null : `${info?.video?.codec || '?'}${is10bit(info) ? ' 10 bits' : ''} → H.264` };
}
