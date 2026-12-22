// /api/events : mode événement (3.20.0) — programmer un match : chaînes à démarrer, lines et serveurs à activer, retour à l'état d'avant
import { one, many, query } from '../db/pool.js';
import { audit } from '../lib/logger.js';
import { validateEvent } from '../lib/eventRules.js';
import { eventsTick } from '../services/events.js';

const ints = (a) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
const clean = (b) => ({ name: String(b.name || '').trim().slice(0, 120), starts_at: new Date(b.starts_at), ends_at: new Date(b.ends_at), prestart_minutes: Number(b.prestart_minutes ?? 10), revert_minutes: Number(b.revert_minutes ?? 15),
  stream_ids: ints(b.stream_ids), stream_server_ids: ints(b.stream_server_ids), line_ids: ints(b.line_ids), server_ids: ints(b.server_ids) });
const COLS = ['name', 'starts_at', 'ends_at', 'prestart_minutes', 'revert_minutes', 'stream_ids', 'stream_server_ids', 'line_ids', 'server_ids'];
const fail = (reply, code, error) => reply.code(code).send({ error });

export default async function eventRoutes(app) {
  const admin = app.requireRole('admin'); // les revendeurs n'ont pas accès aux événements

  app.get('/', { preHandler: admin }, async () => many('SELECT * FROM events ORDER BY (state IN (\'done\',\'cancelled\')), starts_at DESC LIMIT 200'));
  /** Listes pour le formulaire : chaînes activées, serveurs, lines désactivées (ce sont elles qu'un événement active) + celles déjà choisies */
  app.get('/options', { preHandler: admin }, async () => ({
    streams: await many('SELECT id, name FROM streams WHERE enabled ORDER BY name LIMIT 5000'),
    servers: await many('SELECT id, name, enabled FROM servers ORDER BY id'),
    lines: await many(`SELECT id, username, enabled FROM lines WHERE NOT enabled OR id IN (SELECT unnest(line_ids) FROM events WHERE state NOT IN ('done','cancelled')) ORDER BY username LIMIT 1000`),
  }));

  app.post('/', { preHandler: admin }, async (req, reply) => {
    const err = validateEvent(req.body); if (err) return fail(reply, 400, err);
    const e = clean(req.body);
    const row = await one(`INSERT INTO events (${COLS.join(', ')}, created_by) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(', ')}, $${COLS.length + 1}) RETURNING *`, [...COLS.map((c) => e[c]), req.user?.id ?? null]);
    await audit(req, 'event.create', 'events', row.id, { name: row.name });
    return row;
  });
  // modifiable tant qu'il n'a pas commencé ; ensuite seuls les boutons agissent (un événement en cours ne change pas de chaînes en route)
  app.put('/:id', { preHandler: admin }, async (req, reply) => {
    const cur = await one('SELECT * FROM events WHERE id=$1', [req.params.id]); if (!cur) return fail(reply, 404, 'Événement introuvable');
    if (cur.state !== 'planned') return fail(reply, 409, 'Cet événement a déjà commencé : utilisez Prolonger ou Terminer');
    const err = validateEvent(req.body); if (err) return fail(reply, 400, err);
    const e = clean(req.body);
    const row = await one(`UPDATE events SET ${COLS.map((c, i) => `${c}=$${i + 2}`).join(', ')} WHERE id=$1 AND state='planned' RETURNING *`, [cur.id, ...COLS.map((c) => e[c])]);
    if (!row) return fail(reply, 409, 'Cet événement vient de commencer');
    await audit(req, 'event.update', 'events', cur.id, { name: e.name });
    return row;
  });
  app.delete('/:id', { preHandler: admin }, async (req, reply) => {
    const r = await query(`DELETE FROM events WHERE id=$1 AND state IN ('planned','done','cancelled')`, [req.params.id]);
    if (!r.rowCount) return fail(reply, 409, 'Un événement en cours ne se supprime pas : terminez-le d\'abord');
    await audit(req, 'event.delete', 'events', Number(req.params.id));
    return { ok: true };
  });

  // Boutons : ils ne changent que les dates ; c'est le moteur qui agit, tout de suite puis à chaque passage
  const act = (name, sql, states, msg) => app.post(`/:id/${name}`, { preHandler: admin }, async (req, reply) => {
    const row = await one(`UPDATE events SET ${sql} WHERE id=$1 AND state = ANY($2) RETURNING *`, [req.params.id, states]);
    if (!row) return fail(reply, 409, msg);
    await audit(req, `event.${name.replace('-', '_')}`, 'events', row.id, { name: row.name });
    await eventsTick().catch(() => {});
    return one('SELECT * FROM events WHERE id=$1', [row.id]);
  });
  act('start-now', `starts_at = now(), ends_at = GREATEST(ends_at, now() + interval '1 minute')`, ['planned', 'prestart'], 'Cet événement a déjà commencé ou est terminé');
  act('end-now', `ends_at = now(), revert_minutes = 0`, ['prestart', 'running'], 'Cet événement n\'est pas en cours');
  act('extend', `ends_at = ends_at + interval '30 minutes'`, ['planned', 'prestart', 'running'], 'Cet événement est déjà en train de se terminer');
}
