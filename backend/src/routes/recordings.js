// /api/recordings : enregistrements (direct ou archive catch-up → film de la bibliothèque)
import { one, many, query } from '../db/pool.js';
import { audit } from '../lib/logger.js';
import { cacheDelPattern } from '../lib/redis.js';
import { syncBouquets } from '../lib/content.js';
import { removeFiles } from '../services/recordings.js';
import { serveLocalFile } from '../xtream/playback.js';

const intArr = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => n > 0))];

export default async function recordingRoutes(app) {
  const view = app.requirePermission('vod_view'), create = app.requirePermission('vod_create'), remove = app.requirePermission('vod_delete');

  app.get('/', { preHandler: view }, async () => many(`SELECT r.*, s.name AS stream_name, s.logo AS stream_logo, sv.name AS server_name, (m.id IS NOT NULL) AS has_movie
    FROM recordings r LEFT JOIN streams s ON s.id = r.stream_id LEFT JOIN servers sv ON sv.id = r.server_id LEFT JOIN movies m ON m.id = r.movie_id ORDER BY r.start_at DESC, r.id DESC LIMIT 500`));

  app.post('/', { preHandler: create }, async (req, reply) => {
    const b = req.body || {}; const start = new Date(b.start_at), end = new Date(b.end_at); const title = String(b.title || '').trim().slice(0, 255);
    const stream = await one('SELECT id, tv_archive_hours FROM streams WHERE id=$1', [Number(b.stream_id) || 0]);
    if (!stream) return reply.code(400).send({ error: 'Chaîne requise' });
    if (!title) return reply.code(400).send({ error: 'Titre requis' });
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return reply.code(400).send({ error: 'Horaires invalides : la fin doit être après le début' });
    if (end - start > 12 * 3600e3) return reply.code(400).send({ error: 'Durée maximale : 12 heures' });
    if (end <= Date.now() && !(Number(stream.tv_archive_hours) > 0)) return reply.code(400).send({ error: 'Ce créneau est déjà passé et le catch-up n\'est pas activé sur cette chaîne : rien à récupérer' });
    const row = await one(`INSERT INTO recordings (stream_id, title, plot, start_at, end_at, category_ids, bouquet_ids, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [stream.id, title, String(b.plot || '').slice(0, 4000) || null, start, end, intArr(b.category_ids), intArr(b.bouquet_ids), req.user?.username || null]);
    await audit(req, 'recording.create', 'recordings', row.id, { title, stream_id: stream.id });
    return row;
  });

  /** Suppression : ?movie=1 supprime aussi le film créé et son fichier ; sinon un enregistrement terminé est seulement retiré de la liste. */
  app.delete('/:id', { preHandler: remove }, async (req, reply) => {
    const rec = await one('SELECT * FROM recordings WHERE id=$1', [req.params.id]);
    if (!rec) return reply.code(404).send({ error: 'Introuvable' });
    const withMovie = req.query.movie === '1' || rec.status !== 'complete';
    await query('DELETE FROM recordings WHERE id=$1', [rec.id]);
    if (withMovie) {
      removeFiles(rec);
      if (rec.movie_id) { await syncBouquets('movie', rec.movie_id, []); await query('DELETE FROM movies WHERE id=$1', [rec.movie_id]); await cacheDelPattern('cat:movie*'); }
    }
    await audit(req, 'recording.delete', 'recordings', rec.id, { title: rec.title, movie: withMovie });
    return { ok: true };
  });

  /** Lecture d'un enregistrement terminé depuis sa ligne (balise <video> : jeton en paramètre) */
  app.get('/:id/play', async (req, reply) => {
    let user = null; try { user = app.jwt.verify(String(req.query.token || '')); } catch {}
    if (!user || !['superadmin', 'admin'].includes(user.role)) return reply.code(401).send({ error: 'Non autorisé' });
    const rec = await one(`SELECT r.file, m.source, m.container FROM recordings r LEFT JOIN movies m ON m.id = r.movie_id WHERE r.id=$1 AND r.status='complete'`, [req.params.id]);
    const file = rec?.source || rec?.file;
    if (!file || /^https?:/i.test(file)) return reply.code(404).send({ error: 'Fichier introuvable' });
    return serveLocalFile(req, reply, file, rec.container || undefined);
  });
}
