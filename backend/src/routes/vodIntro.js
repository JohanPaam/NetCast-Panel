// Intro VOD : court clip (logo animé façon Netflix) joué par le lecteur web avant un film / épisode.
// Ne concerne QUE le lecteur web — les apps lisant les liens directs ne passent pas par le panel, donc l'intro n'y apparaît pas.
// À l'upload, le clip est transcodé une seule fois en H.264 + AAC MP4 (faststart) pour une compatibilité maximale (tous navigateurs).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { audit } from '../lib/logger.js';
import { probe } from '../services/streamManagerCore.js';

export const introDir = () => path.join(config.dataDir, 'intro');
export const introPath = () => path.join(introDir(), 'intro.mp4');
const MAX = 100 * 1024 * 1024;

export async function vodIntroRoutes(app) {
  const admin = app.requireRole('admin');
  app.get('/status', { preHandler: admin }, async () => {
    const exists = fs.existsSync(introPath());
    let info = null; if (exists) { const p = await probe(introPath(), { timeoutMs: 20000 }); info = { duration: p?.duration || null, width: p?.video?.width || null, height: p?.video?.height || null, size: (() => { try { return fs.statSync(introPath()).size; } catch { return null; } })() }; }
    return { enabled: !!getSetting('vod_intro_enabled', false), exists, version: Number(getSetting('vod_intro_version', 0)) || 0, info };
  });
  app.put('/', { preHandler: admin }, async (req) => { await setSetting('vod_intro_enabled', !!req.body?.enabled); await audit(req, 'vod_intro.toggle', 'settings', null, { enabled: !!req.body?.enabled }); return { ok: true, enabled: !!req.body?.enabled }; });
  app.post('/upload', { preHandler: admin }, async (req, reply) => {
    const part = await req.file({ limits: { fileSize: MAX } });
    if (!part) return reply.code(400).send({ error: 'Fichier requis' });
    if (!/\.(mp4|mov|mkv|webm|m4v|ts)$/i.test(part.filename || '')) { part.file.resume(); return reply.code(400).send({ error: 'Fichier vidéo attendu (.mp4, .mov, .mkv, .webm)' }); }
    fs.mkdirSync(introDir(), { recursive: true });
    const tmp = introPath() + '.src';
    await new Promise((res, rej) => { const w = fs.createWriteStream(tmp); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); });
    if (part.file.truncated) { try { fs.unlinkSync(tmp); } catch {} return reply.code(400).send({ error: 'Fichier trop volumineux (100 Mo max)' }); }
    try {
      const info = await probe(tmp, { timeoutMs: 30000 });
      if (!info?.ok || !info.video) throw new Error('aucune piste vidéo détectée');
      const dur = Number(info.duration) || 0;
      if (dur > 20) throw new Error(`clip trop long (${Math.round(dur)} s) : 20 s maximum`);
      // transcodage unique → H.264 high + AAC, résolution paire, faststart (lecture immédiate), SAR normalisé
      const out = introPath() + '.tmp';
      await new Promise((res, rej) => execFile(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmp,
        '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.0',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', '-shortest', '-f', 'mp4', out],
        { timeout: 180000, maxBuffer: 4 * 1024 * 1024 }, (e, so, se) => (e ? rej(new Error((se || e.message || '').trim().split('\n').slice(-2).join(' ').slice(0, 300))) : res())));
      fs.renameSync(out, introPath());
      await setSetting('vod_intro_version', String(Date.now()));
      await setSetting('vod_intro_enabled', true);
      await audit(req, 'vod_intro.upload', 'settings', null, { duration: dur });
      return { ok: true, enabled: true, version: Number(getSetting('vod_intro_version', 0)), info: { duration: Math.round(dur * 100) / 100, width: info.video.width, height: info.video.height, size: fs.statSync(introPath()).size } };
    } catch (e) { return reply.code(400).send({ error: `Intro refusée : ${e.message}` }); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  });
  app.delete('/', { preHandler: admin }, async (req) => { try { fs.unlinkSync(introPath()); } catch {} await setSetting('vod_intro_enabled', false); await audit(req, 'vod_intro.delete', 'settings', null, {}); return { ok: true }; });
}
