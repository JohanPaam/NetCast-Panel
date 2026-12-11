// /api/vod-folders : dossiers VOD surveillés sur les serveurs du panel + navigateur de fichiers + ajout direct de fichiers
import { one, many, query } from '../db/pool.js';
import { audit } from '../lib/logger.js';
import { listDir, scanFolder, addFiles, safePath } from '../services/vodFolders.js';

const KINDS = ['auto', 'movies', 'series'];
const intArr = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => n > 0))];

export default async function vodFolderRoutes(app) {
  const admin = app.requireRole('admin');
  const SELECT = `SELECT f.*, s.name AS server_name, s.type AS server_type,
      (SELECT COALESCE(array_agg(c.name ORDER BY array_position(f.category_ids, c.id)), '{}') FROM categories c WHERE c.id = ANY(f.category_ids)) AS category_names,
      (SELECT count(*)::int FROM vod_inbox i WHERE i.folder_id = f.id AND i.status = 'pending') AS pending
    FROM vod_folders f LEFT JOIN servers s ON s.id = f.server_id`;

  app.get('/', { preHandler: admin }, async () => many(`${SELECT} ORDER BY f.id`));

  app.post('/', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {};
    let p; try { p = safePath(b.path); } catch (e) { return reply.code(400).send({ error: e.message }); }
    if (!(Number(b.server_id) > 0)) return reply.code(400).send({ error: 'Serveur requis' });
    if (!(await one('SELECT id FROM servers WHERE id=$1', [Number(b.server_id)]))) return reply.code(400).send({ error: 'Serveur introuvable' });
    try {
      const r = await one(`INSERT INTO vod_folders (server_id, path, kind, direct_source, auto_add, category_ids, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [Number(b.server_id), p, KINDS.includes(b.kind) ? b.kind : 'auto', !!b.direct_source, !!b.auto_add, intArr(b.category_ids), b.enabled !== false]);
      await audit(req, 'vod_folder.create', 'vod_folders', r.id, { server_id: r.server_id, path: p });
      return r;
    } catch (e) { return reply.code(e.code === '23505' ? 409 : 500).send({ error: e.code === '23505' ? 'Ce dossier est déjà surveillé sur ce serveur' : e.message }); }
  });

  app.put('/:id', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {};
    let p = null; if (b.path !== undefined) { try { p = safePath(b.path); } catch (e) { return reply.code(400).send({ error: e.message }); } }
    try {
      const r = await one(`UPDATE vod_folders SET server_id=COALESCE($2,server_id), path=COALESCE($3,path), kind=COALESCE($4,kind), direct_source=COALESCE($5,direct_source), auto_add=COALESCE($6,auto_add), category_ids=COALESCE($7,category_ids), enabled=COALESCE($8,enabled) WHERE id=$1 RETURNING *`,
        [req.params.id, b.server_id ? Number(b.server_id) : null, p, KINDS.includes(b.kind) ? b.kind : null, typeof b.direct_source === 'boolean' ? b.direct_source : null, typeof b.auto_add === 'boolean' ? b.auto_add : null, Array.isArray(b.category_ids) ? intArr(b.category_ids) : null, typeof b.enabled === 'boolean' ? b.enabled : null]);
      if (!r) return reply.code(404).send({ error: 'Introuvable' });
      await audit(req, 'vod_folder.update', 'vod_folders', r.id, { path: r.path });
      return r;
    } catch (e) { return reply.code(e.code === '23505' ? 409 : 500).send({ error: e.code === '23505' ? 'Ce dossier est déjà surveillé sur ce serveur' : e.message }); }
  });

  app.delete('/:id', { preHandler: admin }, async (req) => {
    await query(`UPDATE vod_inbox SET folder_id = NULL WHERE folder_id=$1 AND status <> 'pending'`, [req.params.id]);
    await query(`DELETE FROM vod_inbox WHERE folder_id=$1 AND status = 'pending'`, [req.params.id]);
    await query('DELETE FROM vod_folders WHERE id=$1', [req.params.id]);
    await audit(req, 'vod_folder.delete', 'vod_folders', Number(req.params.id));
    return { ok: true };
  });

  /** Scan immédiat -> { found, added, skipped } */
  app.post('/scan-all', { preHandler: admin }, async () => {
    const list = await many('SELECT id, path FROM vod_folders WHERE enabled = true ORDER BY id');
    const out = { folders: 0, found: 0, added: 0, errors: [] };
    for (const f of list) { try { const r = await scanFolder(f.id); out.folders++; out.found += r.found || 0; out.added += r.added || 0; } catch (e) { out.errors.push(`${f.path} : ${e.message}`); } }
    return out;
  });
  app.post('/:id/scan', { preHandler: admin }, async (req, reply) => {
    try { return await scanFolder(req.params.id); } catch (e) { return reply.code(/introuvable/i.test(e.message) ? 404 : /en cours/i.test(e.message) ? 409 : 500).send({ error: e.message }); }
  });

  /** Navigateur de fichiers : ?server_id=&path= */
  app.get('/browse', { preHandler: admin }, async (req, reply) => {
    const sid = Number(req.query.server_id);
    if (!(sid > 0)) return reply.code(400).send({ error: 'server_id requis' });
    try { return await listDir(sid, req.query.path || '/'); } catch (e) { return reply.code(/absolu|invalide|introuvable|refus/i.test(e.message) ? 400 : 502).send({ error: e.message }); }
  });

  /** Création directe de films / épisodes depuis des fichiers d'un serveur */
  app.post('/add-files', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {};
    try {
      const r = await addFiles({ ...b, category_ids: intArr(b.category_ids), bouquet_ids: intArr(b.bouquet_ids), user: req.user });
      await audit(req, 'vod_folder.add_files', b.kind === 'episode' ? 'episodes' : 'movies', r.series_id ?? null, { server_id: b.server_id, count: r.count, errors: r.errors?.length || 0 });
      return r;
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
}
