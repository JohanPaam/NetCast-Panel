// Pubs : bibliothèque de spots .ts, diffusion immédiate sur des chaînes live, planifications, journal des diffusions
import fs from 'node:fs';
import path from 'node:path';
import { one, many, query } from '../db/pool.js';
import { audit } from '../lib/logger.js';
import { prepareAd, removeAdFiles, startAds, stopAds, resolveTargets, activeAds, computeNextRun, adsDir } from '../services/ads.js';

const MAX_UPLOAD = 500 * 1024 * 1024;

export default async function adRoutes(app) {
  const admin = app.requireRole('admin');
  app.get('/', { preHandler: admin }, async () => ({ ads: await many(`SELECT a.*, u.username AS created_by_name FROM ads a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.created_at DESC`), active: activeAds() }));
  app.get('/active', { preHandler: admin }, async () => activeAds());

  /** Upload (multipart : file + name) → préparation en arrière-plan */
  app.post('/upload', { preHandler: admin }, async (req, reply) => {
    const parts = req.parts({ limits: { fileSize: MAX_UPLOAD } });
    let name = '', tmp = null, orig = '';
    for await (const part of parts) {
      if (part.type === 'file') {
        orig = path.basename(part.filename || 'pub.ts');
        if (!/\.(ts|mp4|mkv|mov|m2ts|mpg|mpeg)$/i.test(orig)) { part.file.resume(); return reply.code(400).send({ error: 'Fichier vidéo attendu (.ts de préférence, ou .mp4/.mkv contenant H.264/HEVC + AAC)' }); }
        fs.mkdirSync(path.join(adsDir(), 'upload'), { recursive: true });
        tmp = path.join(adsDir(), 'upload', `${Date.now()}-${orig.replace(/[^A-Za-z0-9._-]/g, '_')}`);
        await new Promise((res, rej) => { const w = fs.createWriteStream(tmp); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); });
        if (part.file.truncated) { try { fs.unlinkSync(tmp); } catch {} return reply.code(400).send({ error: 'Fichier trop volumineux (500 Mo max)' }); }
      } else if (part.fieldname === 'name') name = String(part.value || '').trim();
    }
    if (!tmp) return reply.code(400).send({ error: 'Fichier requis' });
    const row = await one(`INSERT INTO ads (name, original_name, created_by, size) VALUES ($1,$2,$3,$4) RETURNING *`, [name || orig.replace(/\.[^.]+$/, ''), orig, req.user?.id || null, fs.statSync(tmp).size]);
    await audit(req, 'ad.upload', 'ads', row.id, { name: row.name, size: row.size });
    prepareAd(row.id, tmp).catch(() => {});
    return row;
  });
  app.put('/:id', { preHandler: admin }, async (req, reply) => {
    const name = String(req.body?.name || '').trim(); if (!name) return reply.code(400).send({ error: 'Nom requis' });
    const row = await one(`UPDATE ads SET name=$2 WHERE id=$1 RETURNING *`, [Number(req.params.id), name]);
    if (!row) return reply.code(404).send({ error: 'Pub introuvable' });
    return row;
  });
  app.delete('/:id', { preHandler: admin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = await one(`DELETE FROM ads WHERE id=$1 RETURNING name`, [id]);
    if (!row) return reply.code(404).send({ error: 'Pub introuvable' });
    removeAdFiles(id);
    await audit(req, 'ad.delete', 'ads', id, { name: row.name });
    return { ok: true };
  });
  /** Diffusion immédiate : { targets: { mode: all|streams|categories, ids }, restreamers } */
  app.post('/:id/send', { preHandler: admin }, async (req, reply) => {
    try {
      const targets = req.body?.targets || { mode: 'all', ids: [] };
      const ids = await resolveTargets(targets);
      if (!ids.length) return reply.code(400).send({ error: 'Aucune chaîne ne correspond aux cibles' });
      const r = await startAds({ adId: Number(req.params.id), streamIds: ids, restreamers: req.body?.restreamers !== false, userId: req.user?.id || null, targets });
      await audit(req, 'ad.send', 'ads', Number(req.params.id), { ...r, targets });
      return r;
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/stop', { preHandler: admin }, async (req) => { await stopAds(req.body?.stream_ids || null); await audit(req, 'ad.stop', 'ads', null, {}); return { ok: true }; });
  app.get('/runs', { preHandler: admin }, async (req) => many(`SELECT r.*, u.username FROM ad_runs r LEFT JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT $1`, [Math.min(500, Number(req.query.limit) || 100)]));

  // ---- planifications ----
  const SCHED_FIELDS = ['ad_id', 'name', 'targets', 'kind', 'at_time', 'days', 'interval_minutes', 'start_at', 'end_at', 'restreamers', 'enabled'];
  const clean = (b) => {
    const s = {};
    for (const k of SCHED_FIELDS) if (b[k] !== undefined) s[k] = b[k];
    if (s.targets && typeof s.targets !== 'string') s.targets = JSON.stringify(s.targets);
    if (s.days) s.days = s.days.map(Number).filter((d) => d >= 0 && d <= 6);
    if (s.kind && !['once', 'daily', 'interval'].includes(s.kind)) throw new Error('Type de planification invalide');
    if (s.at_time && !/^\d{1,2}:\d{2}$/.test(s.at_time)) throw new Error('Heure invalide (HH:MM)');
    if (s.start_at === '') s.start_at = null; if (s.end_at === '') s.end_at = null;
    if (s.interval_minutes !== undefined) s.interval_minutes = Math.max(1, Number(s.interval_minutes) || 60);
    return s;
  };
  app.get('/schedules', { preHandler: admin }, async () => many(`SELECT s.*, a.name AS ad_name, a.status AS ad_status, a.duration FROM ad_schedules s JOIN ads a ON a.id = s.ad_id ORDER BY s.created_at DESC`));
  app.post('/schedules', { preHandler: admin }, async (req, reply) => {
    try {
      const s = clean(req.body || {}); if (!s.ad_id) throw new Error('Pub requise');
      const row = await one(`INSERT INTO ad_schedules (ad_id, name, targets, kind, at_time, days, interval_minutes, start_at, end_at, restreamers, enabled) VALUES ($1,$2,COALESCE($3,'{"mode":"all","ids":[]}')::jsonb,COALESCE($4,'daily'),$5,COALESCE($6::int[],'{0,1,2,3,4,5,6}'::int[]),$7,$8,$9,COALESCE($10,true),COALESCE($11,true)) RETURNING *`,
        [Number(s.ad_id), s.name || null, s.targets || null, s.kind || null, s.at_time || null, s.days || null, s.interval_minutes || null, s.start_at || null, s.end_at || null, s.restreamers, s.enabled]);
      const next = computeNextRun(row); await query(`UPDATE ad_schedules SET next_run_at=$2 WHERE id=$1`, [row.id, next]);
      await audit(req, 'ad.schedule.create', 'ad_schedules', row.id, s);
      return { ...row, next_run_at: next };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.put('/schedules/:id', { preHandler: admin }, async (req, reply) => {
    try {
      const s = clean(req.body || {}); const id = Number(req.params.id);
      const cur = await one(`SELECT * FROM ad_schedules WHERE id=$1`, [id]); if (!cur) return reply.code(404).send({ error: 'Planification introuvable' });
      const keys = Object.keys(s); if (!keys.length) return cur;
      const sets = keys.map((k, i) => `${k}=$${i + 2}${k === 'targets' ? '::jsonb' : k === 'days' ? '::int[]' : ''}`).join(', ');
      const row = await one(`UPDATE ad_schedules SET ${sets} WHERE id=$1 RETURNING *`, [id, ...keys.map((k) => s[k])]);
      const next = row.enabled ? computeNextRun(row) : null; await query(`UPDATE ad_schedules SET next_run_at=$2 WHERE id=$1`, [id, next]);
      await audit(req, 'ad.schedule.update', 'ad_schedules', id, s);
      return { ...row, next_run_at: next };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.delete('/schedules/:id', { preHandler: admin }, async (req) => { await query(`DELETE FROM ad_schedules WHERE id=$1`, [Number(req.params.id)]); await audit(req, 'ad.schedule.delete', 'ad_schedules', Number(req.params.id), {}); return { ok: true }; });
}
