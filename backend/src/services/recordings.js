// Enregistrements : un créneau d'une chaîne (à venir, en cours ou déjà diffusé) devient un film de la bibliothèque.
//  - créneau à venir / en cours : le main lit le relais MPEG-TS du serveur qui diffuse la chaîne (/internal/relay) jusqu'à l'heure de fin ;
//  - créneau terminé : les fichiers minute de l'archive catch-up sont assemblés (serveur local ou edge) ;
//  - à la fin : remux MP4 (copie, sans réencodage) puis création du film (catégories + bouquets choisis).
// Tourne dans le processus principal du main uniquement.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { one, many, query } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { cacheDelPattern } from '../lib/redis.js';
import { syncBouquets } from '../lib/content.js';
import { onlineServers } from './loadBalancer.js';
import * as sm from './streamManager.js';

export const recordingsDir = () => String(getSetting('recordings_dir', '') || '').trim() || path.join(config.dataDir, 'recordings');
/** Fichiers minute (t = epoch s du début) qui recouvrent [startS, endS[ */
export const segmentsFor = (segs, startS, endS, segSecs = 60) => segs.filter((s) => s.t + segSecs > startS && s.t < endS).sort((a, b) => a.t - b.t);
/** Que faire d'un enregistrement à l'instant now : 'live' | 'archive' (créneau terminé ; 90 s laissées à l'archiveur pour fermer la dernière minute) | 'resume' | 'finalize' (panel redémarré pendant l'enregistrement) | null (attendre) */
export function actionFor(rec, now = Date.now()) {
  const start = new Date(rec.start_at).getTime(), end = new Date(rec.end_at).getTime();
  if (rec.status === 'recording') return end > now ? 'resume' : 'finalize';
  if (rec.status !== 'waiting' || start > now) return null;
  return end > now ? 'live' : end + 90_000 <= now ? 'archive' : null;
}

const base = (srv) => (srv.id === config.serverId ? `http://127.0.0.1:${config.port}` : `http://${srv.host}${srv.http_port === 80 || !srv.http_port ? '' : ':' + srv.http_port}`);
const active = new Map(); // id → AbortController
const log = (rec, msg, level = 'info') => sysLog('recording', `Enregistrement #${rec.id} « ${rec.title} » : ${msg}`, { level, meta: { stream_id: rec.stream_id } });
const fail = async (rec, error) => { log(rec, `échec — ${error}`, 'error'); await query(`UPDATE recordings SET status='failed', error=$2 WHERE id=$1`, [rec.id, String(error).slice(0, 500)]); };

async function sourceServers(stream, archive) {
  const all = await onlineServers(); const me = all.find((s) => s.id === config.serverId) || { id: config.serverId };
  const ids = archive && stream.tv_archive_server_id ? [Number(stream.tv_archive_server_id)] : (stream.server_ids || []).map(Number);
  if (!ids.length || ids.includes(config.serverId)) return [me, ...all.filter((s) => ids.includes(s.id) && s.id !== config.serverId && s.online !== false)];
  return all.filter((s) => ids.includes(s.id) && s.online !== false);
}

/** Direct : lit le relais jusqu'à l'heure de fin ; une coupure du flux = reconnexion, la suite est ajoutée au même fichier. */
async function recordLive(rec, stream, file, ctl) {
  const end = new Date(rec.end_at).getTime(); let bytes = fs.existsSync(file) ? fs.statSync(file).size : 0; let lastErr = '';
  while (Date.now() < end && !ctl.signal.aborted) {
    const srv = (await sourceServers(stream, false))[0];
    if (!srv) { lastErr = 'aucun serveur en ligne ne diffuse cette chaîne'; await new Promise((r) => setTimeout(r, 5000)); continue; }
    const inner = new AbortController(); const stop = setTimeout(() => inner.abort(), Math.max(0, end - Date.now())); const onAbort = () => inner.abort(); ctl.signal.addEventListener('abort', onAbort);
    try {
      const res = await fetch(`${base(srv)}/internal/relay/${stream.id}.ts?token=${sm.relayToken(stream.id)}&from=rec${rec.id}`, { signal: inner.signal });
      if (res.status === 503) throw new Error(`la chaîne ne démarre pas sur ${srv.name || 'le serveur ' + srv.id} (arrêtée par un administrateur, ou source injoignable)`);
      if (!res.ok || !res.body) throw new Error(`relais ${srv.name || srv.id} : HTTP ${res.status}`);
      const out = fs.createWriteStream(file, { flags: 'a' });
      try { for await (const chunk of res.body) { bytes += chunk.length; if (!out.write(chunk)) await new Promise((r) => out.once('drain', r)); } } finally { await new Promise((r) => out.end(r)); }
    } catch (e) { if (!inner.signal.aborted) lastErr = e.message; }
    clearTimeout(stop); ctl.signal.removeEventListener('abort', onAbort);
    await query('UPDATE recordings SET size=$2, server_id=$3 WHERE id=$1', [rec.id, bytes, config.serverId]);
    if (Date.now() < end && !ctl.signal.aborted) await new Promise((r) => setTimeout(r, 3000));
  }
  if (!bytes) throw new Error(lastErr || 'aucune donnée reçue');
}

/** Déjà diffusé : assemble les fichiers minute de l'archive catch-up du serveur qui en a le plus sur le créneau. */
async function recordArchive(rec, stream, file) {
  const startS = Math.floor(new Date(rec.start_at) / 1000), endS = Math.ceil(new Date(rec.end_at) / 1000); const segSecs = Number(getSetting('archive_segment_seconds', 60)) || 60;
  let best = null; let lastErr = '';
  for (const srv of await sourceServers(stream, true)) {
    try {
      let segs;
      if (srv.id === config.serverId) { const dir = sm.archivePath(stream.id); segs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d+\.ts$/.test(f)).map((f) => ({ t: Number(f.slice(0, -3)) })) : []; }
      else { const r = await fetch(`${base(srv)}/internal/archive/${stream.id}?token=${sm.relayToken(stream.id)}`, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); segs = (await r.json()).segments; }
      const pick = segmentsFor(segs, startS, endS, segSecs);
      if (pick.length && (!best || pick.length > best.pick.length)) best = { srv, pick };
    } catch (e) { lastErr = `${srv.name || srv.id} : ${e.message}`; }
  }
  if (!best) throw new Error(`aucune archive catch-up sur ce créneau${lastErr ? ` (${lastErr})` : ''} — le catch-up doit être activé sur la chaîne et couvrir l'horaire demandé`);
  const out = fs.createWriteStream(file); let bytes = 0;
  try {
    for (const s of best.pick) {
      if (best.srv.id === config.serverId) { const buf = await fs.promises.readFile(path.join(sm.archivePath(stream.id), `${s.t}.ts`)).catch(() => null); if (buf) { bytes += buf.length; if (!out.write(buf)) await new Promise((r) => out.once('drain', r)); } continue; }
      const r = await fetch(`${base(best.srv)}/internal/archive/${stream.id}/seg/${s.t}?token=${sm.relayToken(stream.id)}`, { signal: AbortSignal.timeout(120000) });
      if (r.status === 404 && !bytes) throw new Error(`le serveur ${best.srv.name} doit être mis à jour (3.8.0) pour fournir ses archives`);
      if (!r.ok) continue;
      for await (const chunk of r.body) { bytes += chunk.length; if (!out.write(chunk)) await new Promise((res) => out.once('drain', res)); }
    }
  } finally { await new Promise((r) => out.end(r)); }
  if (!bytes) throw new Error('archive vide sur ce créneau');
  await query('UPDATE recordings SET size=$2, server_id=$3 WHERE id=$1', [rec.id, bytes, config.serverId]);
}

const ffmpeg = (args) => new Promise((resolve, reject) => execFile(config.ffmpeg, args, { maxBuffer: 4 << 20 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().split('\n').slice(-2).join(' ').slice(0, 300))) : resolve())));

/** Remux MP4 (lisible partout, y compris dans le navigateur) puis création du film ; si le remux échoue, le .ts brut est gardé tel quel. */
async function finish(rec, ts) {
  let file = ts.replace(/\.ts$/, '.mp4'); let container = 'mp4';
  try { await ffmpeg(['-y', '-v', 'error', '-fflags', '+genpts', '-i', ts, '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', '-sn', '-dn', '-movflags', '+faststart', file]); fs.unlinkSync(ts); }
  catch (e) { log(rec, `remux MP4 impossible (${e.message}) — fichier .ts conservé`, 'warn'); try { fs.unlinkSync(file); } catch {} file = ts; container = 'ts'; }
  if (!(await one('SELECT id FROM recordings WHERE id=$1', [rec.id]))) { try { fs.unlinkSync(file); } catch {} return; } // supprimé pendant l'enregistrement
  const size = fs.statSync(file).size; const cats = (rec.category_ids || []).map(Number);
  const movie = await one(`INSERT INTO movies (name, category_id, category_ids, source, container, server_ids, plot, year, duration_secs, direct_source, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,true) RETURNING id`,
    [rec.title, cats[0] || null, cats, file, container, [config.serverId], rec.plot || null, new Date(rec.start_at).getFullYear(), Math.round((new Date(rec.end_at) - new Date(rec.start_at)) / 1000)]);
  await syncBouquets('movie', movie.id, (rec.bouquet_ids || []).map(Number));
  await cacheDelPattern('cat:movie*');
  await query(`UPDATE recordings SET status='complete', file=$2, size=$3, movie_id=$4, error=NULL, server_id=$5 WHERE id=$1`, [rec.id, file, size, movie.id, config.serverId]);
  log(rec, `terminé — film #${movie.id} créé (${Math.round(size / 1048576)} Mo, ${container})`);
}

async function run(rec, mode) {
  const ctl = new AbortController(); active.set(rec.id, ctl);
  const file = path.join(recordingsDir(), `rec-${rec.id}.ts`);
  try {
    const stream = await one('SELECT id, name, server_ids, tv_archive_server_id FROM streams WHERE id=$1', [rec.stream_id]);
    if (!stream) throw new Error('chaîne supprimée');
    fs.mkdirSync(recordingsDir(), { recursive: true });
    await query(`UPDATE recordings SET status='recording', file=$2, error=NULL WHERE id=$1`, [rec.id, file]);
    log(rec, mode === 'archive' ? 'assemblage depuis l\'archive catch-up' : `enregistrement du direct jusqu'à ${new Date(rec.end_at).toISOString()}`);
    if (mode === 'archive') await recordArchive(rec, stream, file); else await recordLive(rec, stream, file, ctl);
    if (ctl.signal.aborted) { try { fs.unlinkSync(file); } catch {} return; }
    await finish(rec, file);
  } catch (e) { try { if (fs.existsSync(file) && !fs.statSync(file).size) fs.unlinkSync(file); } catch {} await fail(rec, e.message).catch(() => {}); }
  finally { active.delete(rec.id); }
}

export async function tickRecordings(now = Date.now()) {
  const rows = await many(`SELECT * FROM recordings WHERE status IN ('waiting','recording')`);
  for (const [id, ctl] of active) if (!rows.some((r) => r.id === id)) ctl.abort(); // supprimé depuis le panel
  for (const rec of rows) {
    if (active.has(rec.id)) continue;
    const act = actionFor(rec, now);
    if (act === 'live' || act === 'resume' || act === 'archive') run(rec, act === 'archive' ? 'archive' : 'live');
    else if (act === 'finalize') { // on finalise ce qui a été écrit avant le redémarrage
      if (rec.file && fs.existsSync(rec.file) && fs.statSync(rec.file).size) { active.set(rec.id, new AbortController()); finish(rec, rec.file).catch((e) => fail(rec, e.message)).finally(() => active.delete(rec.id)); }
      else await fail(rec, 'interrompu par un redémarrage du panel');
    }
  }
}

export function startRecordings() {
  const tick = () => tickRecordings().catch((e) => console.warn('recordings :', e.message));
  setTimeout(tick, 5000).unref(); setInterval(tick, 15_000).unref();
}

/** Suppression des fichiers d'un enregistrement (appelé par la route ; le processus principal arrête l'écriture au tick suivant) */
export function removeFiles(rec) { for (const f of new Set([rec.file, path.join(recordingsDir(), `rec-${rec.id}.ts`), path.join(recordingsDir(), `rec-${rec.id}.mp4`)])) { if (f && path.resolve(f).startsWith(path.resolve(recordingsDir()) + path.sep)) { try { fs.unlinkSync(f); } catch {} } } }
