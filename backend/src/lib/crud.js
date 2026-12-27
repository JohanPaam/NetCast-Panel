// Helpers CRUD génériques pour les routes admin : liste paginée + recherche, création, mise à jour, suppression.
import { many, one, query, buildUpdate } from '../db/pool.js';
import { audit } from './logger.js';
import { cacheDelPattern } from './redis.js';

/**
 * registerCrud(app, {
 *   table, prefix, fields (colonnes modifiables), search (colonnes texte pour ?q=),
 *   role ('admin' par défaut), orderBy, onChange (callback après écriture), listSql (SQL custom pour la liste),
 *   remove: async (ids) => nombre de lignes supprimées — remplace le DELETE (suppression avec nettoyage en transaction)
 *   guards: { read, create, update, delete, bulk } — preHandlers par action (permissions granulaires), défaut = requireRole(role)
 * })
 */
export function registerCrud(app, opts) {
  const { table, fields, search = ['name'], role = 'admin', orderBy = 'id DESC', onChange, listSelect = '*', listJoin = '', extraWhere = '', invalidate = [], customFilters = {}, sortCols = {}, listMap = null, hidden = null, filterCols = {} } = opts;
  // 3.25 — hidden(req) : test « colonne masquée à ce compte » (lib/visibility.js). Une colonne masquée, ou qui porte un secret, ne peut
  // servir ni à la recherche, ni au filtre, ni au tri (sinon on devine sa valeur), et n'est pas écrite par une modification.
  const SECRET_COL = /password|token|secret|ssh_|_key$/;
  const hiddenFor = (req) => { const h = hidden ? hidden(req) : null; return (col) => SECRET_COL.test(col) || (h ? h(col) : false); };
  const guard = app.requireRole(role);
  const G = { read: guard, create: guard, update: guard, delete: guard, bulk: guard, ...(opts.guards || {}) };
  const bump = async (req, action, id, details) => {
    await audit(req, `${table}.${action}`, table, id, details);
    for (const p of invalidate) await cacheDelPattern(p);
    if (onChange) await onChange(action, id, req);
  };

  app.get('/', { preHandler: G.read }, async (req) => {
    const { q = '', page = 1, limit = 50, dir } = req.query;
    const hid = hiddenFor(req);
    const sort = req.query.sort && hid(String(req.query.sort)) ? undefined : req.query.sort;
    const cols = search.filter((c) => !hid(c));
    const params = [];
    const where = [];
    if (extraWhere) where.push(extraWhere);
    // recherche : chaque mot doit se trouver dans au moins une colonne (« sport hd » trouve « HD Sport 1 ») ; un nombre trouve aussi l'identifiant
    for (const term of String(q).trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
      params.push(`%${term.replace(/[\\%_]/g, '\\$&')}%`); const like = cols.map((c) => `${c}::text ILIKE $${params.length}`);
      if (/^\d{1,9}$/.test(term)) { params.push(Number(term)); like.push(`${table}.id = $${params.length}`); }
      where.push(like.length ? '(' + like.join(' OR ') + ')' : 'false');
    }
    for (const [k, v] of Object.entries(req.query)) {
      if (!k.startsWith('f_') || v === '') continue;
      const name = k.slice(2);
      if (hid(filterCols[name] || name)) continue;
      // filtres personnalisés : customFilters[name] = (valeur, params) => clause SQL (les paramètres sont ajoutés à params)
      if (customFilters[name]) { const clause = customFilters[name](v, params); if (clause) where.push(clause); continue; }
      if (!/^[a-z_]+$/.test(name)) continue;
      params.push(v); where.push(`${table}.${name}::text = $${params.length}`);
    }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    // sortCols : colonnes calculées triables (expression SQL fixe côté serveur), ex. nombre d'épisodes
    const order = sortCols[sort] ? `${sortCols[sort]} ${dir === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, ${table}.id DESC` : sort && /^[a-z_]+$/.test(sort) ? `${table}.${sort} ${dir === 'asc' ? 'ASC' : 'DESC'}` : orderBy;
    const lim = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), 50000); // jamais négatif ni non numérique (erreur SQL 500)
    const off = (Math.max(Math.trunc(Number(page)) || 1, 1) - 1) * lim;
    const total = (await one(`SELECT count(*)::int AS n FROM ${table} ${listJoin} ${w}`, params)).n;
    const rows = await many(`SELECT ${listSelect} FROM ${table} ${listJoin} ${w} ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`, params);
    return { rows: listMap ? await listMap(rows) : rows, total, page: Number(page), limit: lim }; // listMap : complète les lignes de la page (ex. compteur lu dans Redis)
  });

  app.get('/:id', { preHandler: G.read }, async (req, reply) => {
    const row = await one(`SELECT * FROM ${table} WHERE id=$1`, [req.params.id]);
    return row || reply.code(404).send({ error: 'Introuvable' });
  });

  app.post('/', { preHandler: G.create }, async (req, reply) => {
    const data = opts.beforeCreate ? await opts.beforeCreate(req.body, req) : req.body;
    const cols = fields.filter((f) => data[f] !== undefined);
    if (!cols.length) return reply.code(400).send({ error: 'Aucun champ' });
    const row = await one(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, cols.map((c) => data[c]));
    await bump(req, 'create', row.id, { name: row.name || row.username });
    return row;
  });

  app.put('/:id', { preHandler: G.update }, async (req, reply) => {
    // un champ masqué n'est jamais écrit : le formulaire ne l'a pas reçu, il le renverrait vide
    const hid = hidden ? hidden(req) : null;
    const seen = (o) => (hid && o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k]) => !hid(k))) : o);
    if (hid) req.body = seen(req.body); // les traitements d'après (bouquets, relais) lisent req.body
    const data = seen(opts.beforeUpdate ? await opts.beforeUpdate(req.body, req) : req.body);
    const upd = buildUpdate(table, data, fields, req.params.id);
    if (!upd) return reply.code(400).send({ error: 'Aucun champ' });
    const row = await one(upd.text, upd.params);
    if (!row) return reply.code(404).send({ error: 'Introuvable' });
    await bump(req, 'update', row.id, { fields: Object.keys(data) });
    return row;
  });

  app.delete('/:id', { preHandler: G.delete }, async (req, reply) => {
    if (opts.beforeDelete) await opts.beforeDelete(req.params.id, req);
    const { rowCount } = opts.remove ? { rowCount: await opts.remove([Number(req.params.id)]) } : await query(`DELETE FROM ${table} WHERE id=$1`, [req.params.id]);
    if (!rowCount) return reply.code(404).send({ error: 'Introuvable' });
    await bump(req, 'delete', Number(req.params.id));
    return { ok: true };
  });

  // Actions de masse : { ids:[], action:'delete'|'enable'|'disable', data:{} }
  app.post('/bulk', { preHandler: G.bulk }, async (req, reply) => {
    const { ids = [], action, data = {} } = req.body || {};
    if (!ids.length) return reply.code(400).send({ error: 'ids requis' });
    if (action === 'delete') { if (opts.remove) await opts.remove(ids.map(Number)); else await query(`DELETE FROM ${table} WHERE id = ANY($1)`, [ids]); }
    else if (action === 'update') {
      const cols = fields.filter((f) => data[f] !== undefined);
      if (cols.length) await query(`UPDATE ${table} SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')} WHERE id = ANY($1)`, [ids, ...cols.map((c) => data[c])]);
    } else return reply.code(400).send({ error: 'action inconnue' });
    await bump(req, `bulk_${action}`, null, { ids, data });
    return { ok: true, count: ids.length };
  });
}
