// Status des services : moniteurs (admin) — CRUD, test immédiat, résumé
import { one, many, query } from '../db/pool.js';
import { audit } from '../lib/logger.js';
import { runCheck, monitorsSummary } from '../services/monitoring.js';

const FIELDS = ['name', 'type', 'target', 'port', 'interval_secs', 'timeout_ms', 'enabled', 'public', 'description', 'sort_order'];
function clean(b) {
  const o = {};
  for (const k of FIELDS) if (b[k] !== undefined) o[k] = b[k];
  if (o.type && !['ping', 'tcp', 'http'].includes(o.type)) throw new Error('Type invalide (ping, tcp, http)');
  if (o.name !== undefined && !String(o.name).trim()) throw new Error('Nom requis');
  if (o.target !== undefined && !String(o.target).trim()) throw new Error('Cible requise');
  if (o.port !== undefined) o.port = o.port === '' || o.port === null ? null : Math.max(1, Math.min(65535, Number(o.port) || 0)) || null;
  if (o.interval_secs !== undefined) o.interval_secs = Math.max(5, Math.min(86400, Number(o.interval_secs) || 60));
  if (o.timeout_ms !== undefined) o.timeout_ms = Math.max(500, Math.min(60000, Number(o.timeout_ms) || 5000));
  if (o.sort_order !== undefined) o.sort_order = Number(o.sort_order) || 0;
  return o;
}
export default async function monitorRoutes(app) {
  const admin = app.requirePermission('monitors_manage');
  app.get('/', { preHandler: admin }, async () => monitorsSummary({ publicOnly: false, points: 60 }));
  app.get('/all', { preHandler: admin }, async () => many(`SELECT * FROM monitors ORDER BY sort_order, id`)); // y compris désactivés
  app.post('/', { preHandler: admin }, async (req, reply) => {
    try {
      const o = clean(req.body || {}); if (!o.name || !o.target) throw new Error('Nom et cible requis');
      if ((o.type || 'ping') === 'tcp' && !o.port && !/:\d+$/.test(o.target)) throw new Error('Port requis pour une vérification TCP');
      const row = await one(`INSERT INTO monitors (name, type, target, port, interval_secs, timeout_ms, enabled, public, description, sort_order) VALUES ($1,COALESCE($2,'ping'),$3,$4,COALESCE($5,60),COALESCE($6,5000),COALESCE($7,true),COALESCE($8,true),$9,COALESCE($10,0)) RETURNING *`,
        [o.name.trim(), o.type || null, o.target.trim(), o.port ?? null, o.interval_secs ?? null, o.timeout_ms ?? null, o.enabled, o.public, o.description || null, o.sort_order ?? null]);
      await audit(req, 'monitor.create', 'monitors', row.id, o);
      return row;
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.put('/:id', { preHandler: admin }, async (req, reply) => {
    try {
      const o = clean(req.body || {}); const keys = Object.keys(o); const id = Number(req.params.id);
      if (!keys.length) return await one(`SELECT * FROM monitors WHERE id=$1`, [id]);
      const row = await one(`UPDATE monitors SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1 RETURNING *`, [id, ...keys.map((k) => (typeof o[k] === 'string' ? o[k].trim() : o[k]))]);
      if (!row) return reply.code(404).send({ error: 'Moniteur introuvable' });
      await audit(req, 'monitor.update', 'monitors', id, o);
      return row;
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.delete('/:id', { preHandler: admin }, async (req) => { await query(`DELETE FROM monitors WHERE id=$1`, [Number(req.params.id)]); await audit(req, 'monitor.delete', 'monitors', Number(req.params.id), {}); return { ok: true }; });
  /** Test immédiat (sans enregistrer) : body = { type, target, port, timeout_ms } ou id existant */
  app.post('/test', { preHandler: admin }, async (req, reply) => {
    try { const m = req.body?.id ? await one(`SELECT * FROM monitors WHERE id=$1`, [Number(req.body.id)]) : clean(req.body || {}); if (!m) return reply.code(404).send({ error: 'Moniteur introuvable' }); return await runCheck({ type: 'ping', timeout_ms: 5000, ...m }); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/:id/check', { preHandler: admin }, async (req, reply) => {
    const m = await one(`SELECT * FROM monitors WHERE id=$1`, [Number(req.params.id)]); if (!m) return reply.code(404).send({ error: 'Moniteur introuvable' });
    const r = await runCheck(m);
    await query(`UPDATE monitors SET last_ok=$2, last_latency_ms=$3, last_error=$4, last_checked_at=now(), status_since = CASE WHEN last_ok IS DISTINCT FROM $2 THEN now() ELSE COALESCE(status_since, now()) END WHERE id=$1`, [m.id, r.ok, r.latency_ms ?? null, r.error || null]);
    await query(`INSERT INTO monitor_checks (monitor_id, ok, latency_ms, error) VALUES ($1,$2,$3,$4)`, [m.id, r.ok, r.latency_ms ?? null, r.error || null]);
    return r;
  });
}
