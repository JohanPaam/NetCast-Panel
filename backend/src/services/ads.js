// Pubs : insertion d'un spot .ts dans les chaînes live SANS réencodage ni redémarrage de FFmpeg.
//  - bibliothèque : DATA_DIR/ads/<id>/ad.ts (remux copie) + seg_NNN.ts (découpe HLS copie, durée = hls_segment_duration)
//  - diffusion : état « pub en cours » par chaîne dans Redis (ad:live:<stream>) + pub/sub « ads » → tous les processus
//    (workers du main ET edges, qui partagent Redis) ; les edges téléchargent les fichiers depuis le main (/api/agent/ads).
//  - HLS : la playlist servie remplace les segments live par ceux de la pub (EXT-X-DISCONTINUITY avant/après, numérotation
//    continue : pub = startSeq+1…startSeq+n, reprise sur le segment live startSeq+n+1).
//  - TS : tsRelay envoie le fichier ad.ts (lissé) puis reprend sur le direct courant (voir playback.js).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { one, many, query } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { redis } from '../lib/redis.js';
import { sysLog } from '../lib/logger.js';
import { probe, hlsPath } from './streamManagerCore.js';
import { RetimeTs, firstPts, lastPts } from '../lib/tsRetime.js';

export const CHANNEL = 'ads';
export const adsDir = () => path.join(config.dataDir, 'ads');
export const adDir = (id) => path.join(adsDir(), String(Number(id)));
export const adTsPath = (id) => path.join(adDir(id), 'ad.ts');
export const adSegPath = (id, i) => path.join(adDir(id), `seg_${String(i).padStart(3, '0')}.ts`);
export const AD_SEG_RE = /^ad_(\d+)_(\d+)\.ts$/;
const segDuration = () => Number(getSetting('hls_segment_duration', 6)) || 6;
const listSize = () => Math.max(3, Number(getSetting('hls_list_size', 6)) || 6);
const run = (bin, args, opts = {}) => new Promise((res, rej) => execFile(bin, args, { timeout: 180000, maxBuffer: 4 * 1024 * 1024, ...opts }, (e, so, se) => (e ? rej(new Error((se || e.message || '').trim().split('\n').slice(-3).join(' ').slice(0, 400))) : res(so))));

// ------------------------------------------------------------------ bibliothèque
/** Prépare une pub depuis un fichier source (ffprobe, remux copie → ad.ts, découpe HLS copie) */
export async function prepareAd(id, srcPath) {
  const dir = adDir(id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const info = await probe(srcPath, { timeoutMs: 60000 });
    if (!info.ok) throw new Error(`ffprobe : ${info.error}`);
    if (!info.video) throw new Error('aucune piste vidéo');
    const v = info.video, a = info.audio;
    if (!['h264', 'hevc', 'mpeg2video'].includes(v.codec)) throw new Error(`codec vidéo ${v.codec} non pris en charge (H.264, HEVC ou MPEG-2 attendu)`);
    if (a && !['aac', 'mp2', 'mp3', 'ac3', 'eac3'].includes(a.codec)) throw new Error(`codec audio ${a.codec} non pris en charge`);
    const tmp = path.join(dir, 'ad.ts.tmp');
    await run(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', srcPath, '-map', '0:v:0', ...(a ? ['-map', `0:${a.index}`] : []), '-c', 'copy', '-sn', '-dn', '-f', 'mpegts', '-mpegts_flags', '+resend_headers', tmp]);
    fs.renameSync(tmp, adTsPath(id));
    for (const f of fs.readdirSync(dir)) if (/^seg_\d+\.ts$/.test(f) || f === 'index.m3u8') fs.unlinkSync(path.join(dir, f));
    const segDur = segDuration();
    await run(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', adTsPath(id), '-c', 'copy', '-f', 'hls', '-hls_time', String(segDur), '-hls_list_size', '0', '-hls_flags', 'independent_segments', '-hls_segment_type', 'mpegts', '-hls_segment_filename', path.join(dir, 'seg_%03d.ts'), path.join(dir, 'index.m3u8')]);
    const segments = fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8').split('\n').filter((l) => l.startsWith('#EXTINF:')).map((l) => Math.round(parseFloat(l.slice(8)) * 1000) / 1000);
    if (!segments.length) throw new Error('découpe HLS vide');
    const duration = Math.round(segments.reduce((s, d) => s + d, 0) * 100) / 100;
    const size = fs.statSync(adTsPath(id)).size;
    const ptsStart = firstPts(adTsPath(id)), ptsEnd = lastPts(adTsPath(id));
    if (ptsStart == null || ptsEnd == null) throw new Error('horodatages PTS introuvables dans le fichier');
    await query(`UPDATE ads SET status='ready', error=NULL, duration=$2, size=$3, video_codec=$4, audio_codec=$5, width=$6, height=$7, seg_dur=$8, segments=$9, pts_start=$10, pts_end=$11 WHERE id=$1`,
      [id, duration, size, v.codec, a?.codec || null, v.width || null, v.height || null, segDur, JSON.stringify(segments), ptsStart, ptsEnd]);
    await redis.publish(CHANNEL, JSON.stringify({ type: 'sync', ad_id: id })).catch(() => {});
    sysLog('ads', `Pub #${id} prête : ${duration} s, ${v.codec}${a ? '/' + a.codec : ''} ${v.width}x${v.height}, ${segments.length} segment(s) de ${segDur} s`);
  } catch (e) {
    await query(`UPDATE ads SET status='error', error=$2 WHERE id=$1`, [id, e.message]).catch(() => {});
    sysLog('ads', `Pub #${id} : préparation échouée — ${e.message}`, { level: 'error' });
  } finally { try { fs.unlinkSync(srcPath); } catch {} }
}

export function removeAdFiles(id) { try { fs.rmSync(adDir(id), { recursive: true, force: true }); } catch {} }
export const adReadyLocally = (id) => fs.existsSync(adTsPath(id)) && fs.existsSync(path.join(adDir(id), 'index.m3u8'));

/** Edge : télécharge le paquet d'une pub depuis le main si les fichiers manquent (verrou Redis entre processus du même serveur) */
export async function ensureAdFiles(id) {
  if (adReadyLocally(id) || !config.isEdge) return adReadyLocally(id);
  const lock = `ad:dl:${config.serverId}:${id}`;
  if (await redis.set(lock, '1', 'EX', 120, 'NX')) {
    try {
      const url = `${(config.mainUrl || '').replace(/\/$/, '')}/api/agent/ads/${id}.tgz`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${config.agentToken}` }, signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.mkdirSync(adsDir(), { recursive: true });
      const tgz = path.join(adsDir(), `${id}.tgz`);
      await pipeline(res.body, fs.createWriteStream(tgz));
      removeAdFiles(id);
      await run('tar', ['xzf', tgz, '-C', adsDir()]);
      try { fs.unlinkSync(tgz); } catch {}
      sysLog('ads', `Pub #${id} récupérée depuis le main (serveur ${config.serverId})`, { meta: { server_id: config.serverId } });
    } catch (e) { sysLog('ads', `Pub #${id} : téléchargement depuis le main échoué (${e.message})`, { level: 'error', meta: { server_id: config.serverId } }); }
    finally { await redis.del(lock).catch(() => {}); }
  } else { for (let i = 0; i < 60 && !adReadyLocally(id); i++) await new Promise((r) => setTimeout(r, 500)); }
  return adReadyLocally(id);
}
/** Edge : au démarrage, récupère toutes les pubs prêtes */
export async function syncAllAds() {
  if (!config.isEdge) return;
  try { for (const a of await many(`SELECT id FROM ads WHERE status='ready'`)) await ensureAdFiles(a.id); } catch {}
}

// ------------------------------------------------------------------ état « pub en cours »
const live = new Map(); // stream_id -> { ad_id, run_id, started_at, dur, segs, restreamers, name }
const windowMs = (st) => (listSize() + 4) * segDuration() * 1000; // temps pour que les segments de pub sortent de la fenêtre HLS
export const adState = (streamId) => { const st = live.get(Number(streamId)); if (!st) return null; if (Date.now() > st.started_at + st.dur * 1000 + windowMs(st)) { live.delete(Number(streamId)); return null; } return st; };
/** Pub encore « à jouer » (pour un relais TS) : jusqu'à la fin de sa durée */
export const adPlaying = (streamId) => { const st = adState(streamId); return st && Date.now() < st.started_at + st.dur * 1000 ? st : null; };
export const activeAds = () => { const out = {}; for (const id of [...live.keys()]) { const st = adState(id); if (st) out[id] = st; } return out; };

export async function loadLiveAds() {
  try {
    const keys = await redis.keys('ad:live:*');
    for (const k of keys) { try { const st = JSON.parse(await redis.get(k)); if (st) live.set(Number(k.slice(8)), st); } catch {} }
  } catch {}
}
export async function handleAdsMessage(msg) {
  let m; try { m = JSON.parse(msg); } catch { return; }
  if (m.type === 'sync') { if (config.isEdge) ensureAdFiles(m.ad_id).catch(() => {}); return; }
  if (m.type === 'stop') { for (const id of m.ids || [...live.keys()]) live.delete(Number(id)); return; }
  if (m.type === 'start') {
    if (config.isEdge) await ensureAdFiles(m.state.ad_id).catch(() => {});
    for (const id of m.ids) live.set(Number(id), m.state);
  }
}

/** Main : lance la pub sur des chaînes (ids résolus) */
export async function startAds({ adId, streamIds, restreamers = true, userId = null, scheduleId = null, targets = null }) {
  const ad = await one(`SELECT * FROM ads WHERE id=$1 AND status='ready'`, [adId]);
  if (!ad) throw new Error('Pub introuvable ou non prête');
  const ids = [...new Set(streamIds.map(Number).filter(Boolean))];
  if (!ids.length) throw new Error('Aucune chaîne cible');
  const runRow = await one(`INSERT INTO ad_runs (ad_id, ad_name, schedule_id, targets, stream_count, stream_ids, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [ad.id, ad.name, scheduleId, targets ? JSON.stringify(targets) : null, ids.length, ids, userId]);
  const segs = Array.isArray(ad.segments) ? ad.segments : JSON.parse(ad.segments || '[]');
  const state = { ad_id: ad.id, run_id: runRow.id, name: ad.name, started_at: Date.now(), dur: Number(ad.duration), segs, restreamers: !!restreamers, pts_start: Number(ad.pts_start ?? 0), pts_end: Number(ad.pts_end ?? ad.duration) };
  const ttl = Math.ceil(state.dur) + (listSize() + 2) * segDuration() + 60;
  const pipe = redis.pipeline();
  for (const id of ids) pipe.set(`ad:live:${id}`, JSON.stringify(state), 'EX', ttl);
  await pipe.exec();
  for (const id of ids) live.set(id, state);
  await redis.publish(CHANNEL, JSON.stringify({ type: 'start', ids, state }));
  sysLog('ads', `Pub « ${ad.name} » (${state.dur} s) envoyée sur ${ids.length} chaîne(s)${scheduleId ? ` [planification #${scheduleId}]` : ''}`, { meta: { ad_id: ad.id, run_id: runRow.id } });
  return { run_id: runRow.id, stream_count: ids.length };
}
export async function stopAds(streamIds = null) {
  const ids = streamIds ? streamIds.map(Number) : [...live.keys()];
  if (ids.length) await redis.del(...ids.map((id) => `ad:live:${id}`)).catch(() => {});
  for (const id of ids) live.delete(id);
  await redis.publish(CHANNEL, JSON.stringify({ type: 'stop', ids: streamIds ? ids : null }));
}

/** Résout les cibles { mode: all|streams|categories, ids } en ids de chaînes live activées */
export async function resolveTargets(targets) {
  const mode = targets?.mode || 'all'; const ids = (targets?.ids || []).map(Number).filter(Boolean);
  if (mode === 'streams') return ids.length ? (await many(`SELECT id FROM streams WHERE id = ANY($1) AND enabled AND system_key IS NULL`, [ids])).map((r) => r.id) : [];
  if (mode === 'categories') return ids.length ? (await many(`SELECT id FROM streams WHERE enabled AND system_key IS NULL AND NOT is_radio AND (category_id = ANY($1) OR category_ids && $1)`, [ids])).map((r) => r.id) : [];
  return (await many(`SELECT id FROM streams WHERE enabled AND system_key IS NULL AND NOT is_radio`)).map((r) => r.id);
}

// ------------------------------------------------------------------ playlist HLS
function parsePlaylist(txt) {
  const header = []; const items = []; let mediaSeq = 0, discBase = 0, dur = 0, disc = false;
  for (const raw of txt.split('\n')) {
    const l = raw.trim(); if (!l) continue;
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { mediaSeq = Number(l.slice(22)) || 0; continue; }
    if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) { discBase = Number(l.slice(30)) || 0; continue; }
    if (l === '#EXT-X-DISCONTINUITY') { disc = true; continue; }
    if (l.startsWith('#EXTINF:')) { dur = parseFloat(l.slice(8)) || 0; continue; }
    if (l === '#EXT-X-ENDLIST') continue;
    if (l.startsWith('#')) { if (!items.length) header.push(l); continue; }
    const m = /^seg_(\d+)\.ts$/.exec(l);
    items.push({ name: l, dur, disc, seq: m ? Number(m[1]) : mediaSeq + items.length }); dur = 0; disc = false;
  }
  return { header, items, discBase };
}
const buildPlaylist = (header, items, discSeq) => {
  const out = [...header];
  if (items.length) { out.push(`#EXT-X-MEDIA-SEQUENCE:${items[0].seq}`); if (discSeq) out.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${discSeq}`); }
  for (const it of items) { if (it.disc) out.push('#EXT-X-DISCONTINUITY'); out.push(`#EXTINF:${it.dur.toFixed(6)},`, it.name); }
  return out.join('\n') + '\n';
};
// Numérotation virtuelle : les lecteurs HLS exigent un EXT-X-MEDIA-SEQUENCE strictement croissant. Les segments de pub prennent
// les numéros startSeq+1…startSeq+n ; à la reprise, le direct repart à startSeq+n+1 quel que soit son numéro réel → décalage
// « off » (réel + off = affiché) conservé pour la chaîne (par serveur, 7 j) ; « disc » = discontinuités passées (DISCONTINUITY-SEQUENCE).
const adjCache = new Map(); // cache 5 s par processus
const adjKey = (id) => `ad:adj:${config.serverId}:${id}`;
async function adjustments(id, fresh = false) {
  const c = adjCache.get(id); if (!fresh && c && Date.now() - c.at < 5000) return c.v;
  const h = await redis.hgetall(adjKey(id)).catch(() => ({}));
  const v = { off: Number(h.off) || 0, disc: Number(h.disc) || 0 };
  adjCache.set(id, { v, at: Date.now() }); return v;
}
// ---- segments de pub recalés (par chaîne et par serveur) : écrits dans le dossier HLS de la chaîne (tmpfs), servis comme les
// segments normaux (X-Accel). Décalage = premier PTS du segment live qui suit le point d'insertion − premier PTS de la pub.
const retimeJobs = new Map(); // run_id -> Promise
export async function writeRetimedSegments(id, st, offset) {
  const key = `${id}:${st.run_id}`;
  if (retimeJobs.has(key)) return retimeJobs.get(key);
  const job = (async () => {
    const dir = hlsPath(id);
    for (let i = 0; i < st.segs.length; i++) {
      const dest = path.join(dir, `ad_${st.run_id}_${i}.ts`);
      if (fs.existsSync(dest)) continue;
      await pipeline(fs.createReadStream(adSegPath(st.ad_id, i)), new RetimeTs(offset), fs.createWriteStream(dest + '.tmp'));
      fs.renameSync(dest + '.tmp', dest);
    }
    setTimeout(() => { try { for (const f of fs.readdirSync(dir)) if (f.startsWith(`ad_${st.run_id}_`)) fs.unlinkSync(path.join(dir, f)); } catch {} retimeJobs.delete(key); }, (st.dur + (listSize() + 4) * segDuration() + 120) * 1000).unref();
  })();
  retimeJobs.set(key, job);
  job.catch(() => retimeJobs.delete(key));
  return job;
}
/** Segment live (numéro réel) dont le premier PTS est le plus proche de `pts` sans le dépasser de plus de 0.2 s ; sinon le plus petit au-dessus */
export function tsResumeSegment(id, candidates, pts) { return pickResume(id, candidates, pts)?.seq ?? null; }
function pickResume(id, candidates, pts) {
  const dir = hlsPath(id); let below = null, above = null;
  for (const seq of candidates) {
    const p = firstPts(path.join(dir, `seg_${String(seq).padStart(5, '0')}.ts`)); if (p == null) continue;
    if (p <= pts + 0.2) { if (!below || p > below.p) below = { seq, p }; } else if (!above || p < above.p) above = { seq, p };
  }
  return below || above || null;
}
/** Playlist live servie aux lecteurs : insère la pub en cours (ou réapplique les décalages des pubs passées). */
export async function rewriteLivePlaylist(txt, id) {
  id = Number(id);
  const st = adState(id);
  let adj = await adjustments(id);
  if (!st && !adj.off && !adj.disc) return txt;
  const { header, items, discBase } = parsePlaylist(txt);
  if (!items.length) return txt;
  const plain = () => buildPlaylist(header, items.map((it) => ({ ...it, seq: it.seq + adj.off })), discBase + adj.disc);
  if (!st) return plain();
  const posKey = `ad:pos:${config.serverId}:${id}:${st.run_id}`;
  const ttl = Math.ceil(st.dur) + (listSize() + 4) * segDuration() + 120;
  let pos = await redis.hgetall(posKey);
  if (!pos.startSeq) {
    // point d'insertion : après l'avant-dernier segment (le dernier, déjà complet, donne le PTS de reprise exact)
    if (items.length < 2) return plain();
    if (Date.now() > st.started_at + st.dur * 1000) return plain(); // trop tard (pub terminée avant qu'un lecteur HLS ne la demande)
    const entry = items[items.length - 1]; const startRaw = items[items.length - 2].seq;
    const pts = firstPts(path.join(hlsPath(id), entry.name)); if (pts == null) return plain();
    const offset = pts - st.pts_start;
    if (await redis.hsetnx(posKey, 'startSeq', String(startRaw + adj.off))) { await redis.hset(posKey, 'offset', String(offset), 'readyAt', String(Date.now())); await redis.expire(posKey, ttl); }
    pos = await redis.hgetall(posKey);
  }
  const offset = Number(pos.offset);
  try { await writeRetimedSegments(id, st, offset); } catch (e) { sysLog('ads', `#${id} : segments de pub recalés impossibles (${e.message})`, { level: 'warn' }); return plain(); }
  const startSeq = Number(pos.startSeq); const readyAt = Number(pos.readyAt) || st.started_at;
  const n = st.segs.length; const elapsed = (Date.now() - readyAt) / 1000;
  let acc = 0, revealed = 0; for (const d of st.segs) { if (acc <= elapsed + 0.5) revealed++; acc += d; }
  revealed = Math.max(1, Math.min(n, revealed));
  const adItems = st.segs.slice(0, revealed).map((d, i) => ({ name: `ad_${st.run_id}_${i}.ts`, dur: d, seq: startSeq + 1 + i, disc: i === 0 }));
  const before = items.map((it) => ({ ...it, seq: it.seq + adj.off })).filter((it) => it.seq <= startSeq);
  let after = [];
  if (elapsed >= st.dur - 0.5) {
    if (!pos.resumeRaw) { // reprise : segment live dont le PTS est le plus proche de la fin de la pub recalée
      const adEnd = offset + st.pts_end;
      const cand = items.map((it) => it.seq).filter((seq) => seq + adj.off > startSeq);
      const pick = pickResume(id, cand, adEnd);
      if (pick) {
        const offNew = startSeq + n + 1 - pick.seq;
        if (await redis.hsetnx(posKey, 'resumeRaw', String(pick.seq))) { await redis.hset(posKey, 'offNew', String(offNew)); await redis.hset(adjKey(id), 'off', String(offNew)); await redis.expire(adjKey(id), 7 * 86400); }
        pos = await redis.hgetall(posKey); adj = await adjustments(id, true);
      }
    }
    if (pos.resumeRaw) {
      const resumeRaw = Number(pos.resumeRaw), offNew = Number(pos.offNew);
      after = items.filter((it) => it.seq >= resumeRaw).map((it, i) => ({ ...it, seq: it.seq + offNew, disc: i === 0 ? true : it.disc }));
    }
  }
  const all = [...before, ...adItems, ...after];
  const win = all.slice(-listSize());
  const dropped = all.slice(0, all.length - win.length);
  const discDropped = dropped.filter((it) => it.disc).length;
  if (pos.done === '1') return buildPlaylist(header, win, discBase + (await adjustments(id, true)).disc); // décalage permanent déjà appliqué (par un autre processus peut-être)
  if (after.length && !win.some((it) => it.name.startsWith('ad_')) && await redis.hsetnx(posKey, 'done', '1')) { // pub entièrement sortie de la fenêtre : décalage permanent
    await redis.hincrby(adjKey(id), 'disc', discDropped); await redis.expire(adjKey(id), 7 * 86400); adjCache.delete(id);
    return buildPlaylist(header, win, discBase + adj.disc + discDropped);
  }
  return buildPlaylist(header, win, discBase + adj.disc + discDropped);
}


// ------------------------------------------------------------------ planification (main)
function zonedToUtc(y, mo, d, h, mi, tz) { // date locale (fuseau tz) -> Date UTC
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asIf = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess - (asIf - guess));
}
export function computeNextRun(s, from = new Date()) {
  const tz = getSetting('timezone', 'Europe/Paris');
  if (s.kind === 'once') return s.start_at && new Date(s.start_at) > from ? new Date(s.start_at) : null;
  if (s.kind === 'interval') {
    const every = Math.max(1, Number(s.interval_minutes) || 60) * 60000;
    const start = s.start_at ? new Date(s.start_at).getTime() : null; const end = s.end_at ? new Date(s.end_at).getTime() : null;
    let t = s.last_run_at ? new Date(s.last_run_at).getTime() + every : Math.max(from.getTime(), start || 0);
    if (start && t < start) t = start;
    if (end && t > end) return null;
    return new Date(t);
  }
  const [hh, mm] = String(s.at_time || '20:00').split(':').map(Number);
  const days = (s.days || []).length ? s.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(from).map((x) => [x.type, x.value]));
  for (let i = 0; i < 8; i++) {
    const day = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + i));
    const cand = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh || 0, mm || 0, tz);
    if (cand <= from) continue;
    const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(cand));
    if (days.includes(dow)) return cand;
  }
  return null;
}
let schedTimer = null;
export function startAdScheduler() {
  if (schedTimer) return;
  const tick = async () => {
    try {
      const due = await many(`SELECT s.*, a.status AS ad_status FROM ad_schedules s JOIN ads a ON a.id = s.ad_id WHERE s.enabled AND s.next_run_at IS NOT NULL AND s.next_run_at <= now()`);
      for (const s of due) {
        const now = new Date();
        try {
          if (s.ad_status !== 'ready') throw new Error('pub non prête');
          const ids = await resolveTargets(s.targets);
          if (ids.length) await startAds({ adId: s.ad_id, streamIds: ids, restreamers: s.restreamers, scheduleId: s.id, targets: s.targets });
        } catch (e) { sysLog('ads', `Planification #${s.id} : ${e.message}`, { level: 'warn' }); }
        const next = computeNextRun({ ...s, last_run_at: now }, now);
        await query(`UPDATE ad_schedules SET last_run_at=$2, next_run_at=$3, enabled = enabled AND $3::timestamptz IS NOT NULL WHERE id=$1`, [s.id, now, next]);
      }
    } catch (e) { console.error('[ads]', e.message); }
  };
  schedTimer = setInterval(tick, 20000); schedTimer.unref();
  tick().catch(() => {});
}
