// /api/vod : films, séries, épisodes, TMDB, imports massifs
import { registerCrud } from '../lib/crud.js';
import { hiddenTest } from '../lib/visibility.js';
import { one, many, query, tx } from '../db/pool.js';
import { cacheDelPattern } from '../lib/redis.js';
import * as tmdb from '../services/tmdbService.js';
import { parseM3u, parseCsv, scanFolder, scanUrls, createJob, listJobs } from '../services/vodImport.js';
import { request as undiciRequest } from 'undici';
import * as sm from '../services/streamManager.js';
import { normalizeCategories, bouquetsOf, syncBouquets, bulkBouquets, bouquetIdsSql, categoryNamesSql } from '../lib/content.js';
import { audit, sysLog } from '../lib/logger.js';
import { getSetting } from '../lib/settings.js';
import { ensureSeries } from '../services/vodFolders.js';
import { closeRequestsByTmdb } from '../services/requestAutoClose.js';

const MOVIE_FIELDS = ['name', 'category_id', 'category_ids', 'direct_source', 'source', 'container', 'tmdb_id', 'imdb_id', 'year', 'plot', 'poster', 'backdrop', 'rating', 'duration_secs', 'genre', 'director', 'cast_list', 'trailer', 'tmdb_data', 'server_ids', 'enabled'];
const SERIES_FIELDS = ['name', 'category_id', 'category_ids', 'tmdb_id', 'year', 'plot', 'poster', 'backdrop', 'rating', 'genre', 'cast_list', 'director', 'release_date', 'tmdb_data', 'enabled'];
const EP_FIELDS = ['series_id', 'direct_source', 'season', 'episode', 'title', 'source', 'container', 'plot', 'still', 'duration_secs', 'air_date', 'rating', 'server_ids'];
const MOVIE_META = ['tmdb_id', 'imdb_id', 'year', 'plot', 'poster', 'backdrop', 'rating', 'duration_secs', 'genre', 'director', 'cast_list', 'trailer', 'tmdb_data'];
const SERIES_META = ['tmdb_id', 'year', 'release_date', 'plot', 'poster', 'backdrop', 'rating', 'genre', 'cast_list', 'director', 'tmdb_data'];
const hasTmdb = () => !!getSetting('tmdb_api_key', '');
const extOf = (src) => { const m = /\.([a-z0-9]{2,5})(?:\?.*)?$/i.exec(String(src || '').trim()); return m ? m[1].toLowerCase() : null; };

/**
 * Fiche TMDB complète à la création / modification d'un film ou d'une série quand un tmdb_id est fourni (nouveau ou différent de l'actuel) :
 * toutes les infos (résumé, affiche, fond, note, genre, casting, année, tmdb_data…) sont enregistrées d'un coup, sans « récupérer TMDB » ensuite.
 * Le nom saisi est conservé ; les autres champs viennent de la fiche.
 */
async function withTmdbMeta(kind, b, currentTmdbId) {
  const id = Number(b?.tmdb_id) || 0;
  if (!id || id === Number(currentTmdbId || 0) || !hasTmdb()) return b;
  try {
    const meta = kind === 'movie' ? await tmdb.movieDetails(id) : await tmdb.seriesDetails(id);
    if (!meta) return b;
    const out = { ...b };
    for (const k of kind === 'movie' ? MOVIE_META : SERIES_META) if (meta[k] !== undefined) out[k] = meta[k];
    if (!String(b.name || '').trim() && meta.name) out.name = meta.name;
    return out;
  } catch (e) { sysLog('vod', `TMDB #${id} : ${e.message}`, { level: 'warn' }); return b; }
}
const currentTmdbId = async (table, id) => (await one(`SELECT tmdb_id FROM ${table} WHERE id=$1`, [id]))?.tmdb_id ?? null;

export async function movieRoutes(app) {
  registerCrud(app, { guards: { read: app.requirePermission('vod_view'), create: app.requirePermission('vod_create'), update: app.requirePermission('vod_edit'), delete: app.requirePermission('vod_delete'), bulk: app.requirePermission('vod_edit', 'vod_delete') }, table: 'movies', fields: MOVIE_FIELDS, hidden: (req) => hiddenTest('vod', req.user), filterCols: { cat: 'category_id', bouquet: 'bouquet_ids', server: 'server_ids' }, search: ['movies.name', 'movies.imdb_id', 'movies.source', 'movies.tmdb_id'], invalidate: ['cat:movie*'],
    customFilters: { cat: (v, params) => { if (v === 'none') return "(movies.category_id IS NULL AND COALESCE(array_length(movies.category_ids, 1), 0) = 0)"; params.push(Number(v) || 0); return `(movies.category_id = $${params.length} OR $${params.length} = ANY(movies.category_ids))`; }, bouquet: (v, params) => { if (v === 'none') return 'NOT EXISTS (SELECT 1 FROM bouquets b WHERE movies.id = ANY(b.movie_ids))'; params.push(Number(v) || 0); return `movies.id = ANY(SELECT unnest(movie_ids) FROM bouquets WHERE id = $${params.length})`; }, server: (v, params) => { params.push(Number(v) || 0); return `$${params.length} = ANY(movies.server_ids)`; } },
    listSelect: `movies.*, c.name AS category_name, ${categoryNamesSql('movies')}, ${bouquetIdsSql('movie', 'movies')}`, listJoin: 'LEFT JOIN categories c ON c.id = movies.category_id',
    beforeCreate: async (b) => { const d = await withTmdbMeta('movie', b || {}, null); return { ...d, ...normalizeCategories(d) }; },
    beforeUpdate: async (b, req) => { const d = await withTmdbMeta('movie', b || {}, await currentTmdbId('movies', req.params.id)); return { ...d, ...normalizeCategories(d) }; },
    onChange: async (action, id, req) => {
      if ((action === 'create' || action === 'update') && id && Array.isArray(req.body?.bouquet_ids)) await syncBouquets('movie', id, req.body.bouquet_ids);
      // Auto-clôture des demandes d'ajout pour ce TMDB ID
      if ((action === 'create' || action === 'update') && id) { const tmdbId = await currentTmdbId('movies', id); if (tmdbId) closeRequestsByTmdb('add_movie', tmdbId).catch(() => {}); }
    } });
  bulkEditRoute(app, 'movies', 'movie', 'cat:movie*');
  const admin = app.requirePermission('vod_edit');
  /** Applique les métadonnées TMDB à un film (tmdb_id fourni ou auto) */
  app.post('/:id/tmdb', { preHandler: admin }, async (req, reply) => {
    const m = await one('SELECT * FROM movies WHERE id=$1', [req.params.id]);
    if (!m) return reply.code(404).send({ error: 'Introuvable' });
    try {
      const meta = req.body?.tmdb_id ? await tmdb.movieDetails(req.body.tmdb_id) : await tmdb.autoMatchMovie(m.name);
      if (!meta) return reply.code(404).send({ error: 'Aucun résultat TMDB' });
      const row = await one(`UPDATE movies SET name=$2, tmdb_id=$3, imdb_id=$4, year=$5, plot=$6, poster=$7, backdrop=$8, rating=$9, duration_secs=COALESCE($10, duration_secs), genre=$11, director=$12, cast_list=$13, trailer=$14, tmdb_data=$15 WHERE id=$1 RETURNING *`,
        [m.id, meta.name, meta.tmdb_id, meta.imdb_id, meta.year, meta.plot, meta.poster, meta.backdrop, meta.rating, meta.duration_secs, meta.genre, meta.director, meta.cast_list, meta.trailer, JSON.stringify(meta.tmdb_data)]);
      await cacheDelPattern('cat:movie*');
      closeRequestsByTmdb('add_movie', meta.tmdb_id).catch(() => {});
      return row;
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  app.post('/:id/probe', { preHandler: admin }, async (req, reply) => {
    const m = await one('SELECT * FROM movies WHERE id=$1', [req.params.id]);
    if (!m) return reply.code(404).send({ error: 'Introuvable' });
    const info = await sm.probe(m.source, { timeoutMs: 30000 });
    if (info.ok && info.duration) await query('UPDATE movies SET duration_secs=$2 WHERE id=$1', [m.id, info.duration]);
    return info;
  });
}

export async function seriesRoutes(app) {
  registerCrud(app, { guards: { read: app.requirePermission('vod_view'), create: app.requirePermission('vod_create'), update: app.requirePermission('vod_edit'), delete: app.requirePermission('vod_delete'), bulk: app.requirePermission('vod_edit', 'vod_delete') }, table: 'series', hidden: (req) => hiddenTest('vod', req.user), filterCols: { cat: 'category_id', bouquet: 'bouquet_ids', server: 'server_ids' }, fields: SERIES_FIELDS, search: ['series.name', 'series.tmdb_id'], invalidate: ['cat:series*'],
    customFilters: { cat: (v, params) => { if (v === 'none') return "(series.category_id IS NULL AND COALESCE(array_length(series.category_ids, 1), 0) = 0)"; params.push(Number(v) || 0); return `(series.category_id = $${params.length} OR $${params.length} = ANY(series.category_ids))`; }, bouquet: (v, params) => { if (v === 'none') return 'NOT EXISTS (SELECT 1 FROM bouquets b WHERE series.id = ANY(b.series_ids))'; params.push(Number(v) || 0); return `series.id = ANY(SELECT unnest(series_ids) FROM bouquets WHERE id = $${params.length})`; } },
    listSelect: `series.*, c.name AS category_name, ${categoryNamesSql('series')}, ${bouquetIdsSql('series', 'series')}, (SELECT count(*)::int FROM episodes e WHERE e.series_id = series.id) AS episodes_count, (SELECT count(DISTINCT e.season)::int FROM episodes e WHERE e.series_id = series.id) AS seasons_count`, sortCols: { episodes_count: '(SELECT count(*)::int FROM episodes e WHERE e.series_id = series.id)', seasons_count: '(SELECT count(DISTINCT e.season)::int FROM episodes e WHERE e.series_id = series.id)', rating: 'series.rating' }, listJoin: 'LEFT JOIN categories c ON c.id = series.category_id',
    beforeCreate: async (b) => { const d = await withTmdbMeta('series', b || {}, null); return { ...d, ...normalizeCategories(d) }; },
    beforeUpdate: async (b, req) => { const d = await withTmdbMeta('series', b || {}, await currentTmdbId('series', req.params.id)); return { ...d, ...normalizeCategories(d) }; },
    onChange: async (action, id, req) => {
      if ((action === 'create' || action === 'update') && id && Array.isArray(req.body?.bouquet_ids)) await syncBouquets('series', id, req.body.bouquet_ids);
      if ((action === 'create' || action === 'update') && id) { const tmdbId = await currentTmdbId('series', id); if (tmdbId) closeRequestsByTmdb('add_series', tmdbId).catch(() => {}); }
    } });
  bulkEditRoute(app, 'series', 'series', 'cat:series*');
  /**
   * Fusion de séries (3.11.1) : { items: [{ id, season }], name? } — chaque série devient une saison de la première de la liste (la cible).
   * Tous les épisodes d'une série prennent le numéro de saison indiqué. Bouquets et statistiques de visionnage suivent ; les autres séries sont supprimées.
   */
  app.post('/merge', { preHandler: app.requirePermission('vod_edit') }, async (req, reply) => {
    const items = (Array.isArray(req.body?.items) ? req.body.items : []).map((x) => ({ id: Number(x.id), season: Number(x.season) })).filter((x) => x.id > 0);
    if (items.length < 2 || new Set(items.map((x) => x.id)).size !== items.length) return reply.code(400).send({ error: 'Sélectionnez au moins deux séries différentes' });
    if (items.some((x) => !Number.isInteger(x.season) || x.season < 0 || x.season > 99)) return reply.code(400).send({ error: 'Numéro de saison invalide (0 à 99)' });
    const ids = items.map((x) => x.id); const target = ids[0]; const name = String(req.body?.name || '').trim().slice(0, 255);
    const found = await many('SELECT id, name FROM series WHERE id = ANY($1)', [ids]);
    if (found.length !== ids.length) return reply.code(404).send({ error: 'Série introuvable' });
    // deux séries envoyées dans la même saison : refus si des numéros d'épisode se recouvrent (rien n'est modifié)
    const eps = await many('SELECT series_id, episode FROM episodes WHERE series_id = ANY($1)', [ids]);
    const seen = new Set();
    for (const e of eps) { const k = `${items.find((x) => x.id === e.series_id).season}:${e.episode}`; if (seen.has(k)) return reply.code(400).send({ error: `Conflit : la saison ${k.split(':')[0]} recevrait deux épisodes ${e.episode}. Donnez un numéro de saison différent à chaque série.` }); seen.add(k); }
    await tx(async (c) => {
      for (const it of items) await c.query('UPDATE episodes SET series_id = $1, season = $2 WHERE series_id = $3', [target, it.season, it.id]);
      const others = ids.slice(1);
      await c.query('UPDATE bouquets SET series_ids = array_append(series_ids, $1) WHERE series_ids && $2 AND NOT ($1 = ANY(series_ids))', [target, others]);
      await c.query('UPDATE bouquets SET series_ids = (SELECT COALESCE(array_agg(x), \'{}\') FROM unnest(series_ids) x WHERE x <> ALL($1)) WHERE series_ids && $1', [others]);
      await c.query(`INSERT INTO line_watch_stats (line_id, kind, item_id, month, seconds, launches, last_at) SELECT line_id, 'series', $1, month, SUM(seconds), SUM(launches), MAX(last_at) FROM line_watch_stats WHERE kind = 'series' AND item_id = ANY($2) GROUP BY line_id, month
                     ON CONFLICT (line_id, kind, item_id, month) DO UPDATE SET seconds = line_watch_stats.seconds + EXCLUDED.seconds, launches = line_watch_stats.launches + EXCLUDED.launches, last_at = GREATEST(line_watch_stats.last_at, EXCLUDED.last_at)`, [target, others]);
      await c.query(`DELETE FROM line_watch_stats WHERE kind = 'series' AND item_id = ANY($1)`, [others]);
      await c.query('DELETE FROM series WHERE id = ANY($1)', [others]);
      if (name) await c.query('UPDATE series SET name = $2 WHERE id = $1', [target, name]);
    });
    await cacheDelPattern('cat:series*'); await cacheDelPattern('line:content:*');
    await audit(req, 'series.merge', 'series', target, { merged: ids.slice(1), seasons: items.map((x) => x.season), name: name || undefined });
    return { ok: true, id: target, episodes: eps.length, merged: ids.length - 1 };
  });
  const adminS = app.requirePermission('vod_edit');
  /** Direct source sur tous les épisodes d'une série */
  app.post('/:id/direct-source', { preHandler: adminS }, async (req) => { await query('UPDATE episodes SET direct_source=$2 WHERE series_id=$1', [req.params.id, !!req.body?.direct_source]); await cacheDelPattern('cat:series*'); return { ok: true }; });
  const admin = app.requirePermission('vod_edit');
  app.get('/:id/episodes', { preHandler: app.requirePermission('vod_view') }, async (req) => many('SELECT * FROM episodes WHERE series_id=$1 ORDER BY season, episode', [req.params.id]));
  app.post('/:id/tmdb', { preHandler: admin }, async (req, reply) => {
    const s = await one('SELECT * FROM series WHERE id=$1', [req.params.id]);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    try {
      const meta = req.body?.tmdb_id ? await tmdb.seriesDetails(req.body.tmdb_id) : await tmdb.autoMatchSeries(s.name);
      if (!meta) return reply.code(404).send({ error: 'Aucun résultat TMDB' });
      const row = await one(`UPDATE series SET name=$2, tmdb_id=$3, year=$4, release_date=$5, plot=$6, poster=$7, backdrop=$8, rating=$9, genre=$10, cast_list=$11, director=$12, tmdb_data=$13 WHERE id=$1 RETURNING *`,
        [s.id, meta.name, meta.tmdb_id, meta.year, meta.release_date, meta.plot, meta.poster, meta.backdrop, meta.rating, meta.genre, meta.cast_list, meta.director, JSON.stringify(meta.tmdb_data)]);
      // métadonnées épisodes
      if (req.body?.episodes !== false) {
        const eps = await many('SELECT id, season, episode FROM episodes WHERE series_id=$1', [s.id]);
        for (const e of eps) {
          const em = await tmdb.episodeDetails(meta.tmdb_id, e.season, e.episode);
          if (em.title) await query('UPDATE episodes SET title=$2, plot=$3, still=$4, air_date=$5, rating=$6, duration_secs=COALESCE(duration_secs,$7) WHERE id=$1', [e.id, em.title, em.plot, em.still, em.air_date, em.rating, em.duration_secs]);
        }
      }
      await cacheDelPattern('cat:series*');
      closeRequestsByTmdb('add_series', meta.tmdb_id).catch(() => {});
      return row;
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
}

export async function episodeRoutes(app) {
  const admin = app.requirePermission('vod_edit');
  /** Liste globale des épisodes avec filtres : q, series_id, season, direct_source, missing (sans source) */
  app.get('/list', { preHandler: app.requirePermission('vod_view') }, async (req) => {
    const { q = '', page = 1, limit = 50, series_id, season, direct_source, sort, dir } = req.query;
    const params = []; const where = [];
    const hid = hiddenTest('vod', req.user); // 3.25 — lien source masqué : ni recherche ni filtre dessus
    if (q) { params.push(`%${q}%`); where.push(`(e.title ILIKE $${params.length} OR s.name ILIKE $${params.length}${hid?.('source') ? '' : ` OR e.source ILIKE $${params.length}`})`); }
    if (series_id) { params.push(Number(series_id)); where.push(`e.series_id = $${params.length}`); }
    if (season) { params.push(Number(season)); where.push(`e.season = $${params.length}`); }
    if (!hid?.('direct_source') && (direct_source === 'true' || direct_source === 'false')) where.push(`e.direct_source = ${direct_source}`);
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const cols = { id: 'e.id', title: 'e.title', season: 'e.season', episode: 'e.episode', series_name: 's.name', added_at: 'e.added_at' };
    const order = cols[sort] ? `${cols[sort]} ${dir === 'asc' ? 'ASC' : 'DESC'}` : 'e.id DESC';
    const lim = Math.min(Number(limit) || 50, 1000); const off = (Math.max(Number(page), 1) - 1) * lim;
    const total = (await one(`SELECT count(*)::int AS n FROM episodes e JOIN series s ON s.id = e.series_id ${w}`, params)).n;
    const rows = await many(`SELECT e.*, s.name AS series_name, s.poster AS series_poster FROM episodes e JOIN series s ON s.id = e.series_id ${w} ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`, params);
    return { rows, total, page: Number(page), limit: lim };
  });
  /** Saisons distinctes d'une série (filtre) */
  app.get('/seasons', { preHandler: admin }, async (req) => many(`SELECT DISTINCT season FROM episodes ${req.query.series_id ? 'WHERE series_id=$1' : ''} ORDER BY season`, req.query.series_id ? [Number(req.query.series_id)] : []));
  /** Édition de masse : { ids, set: { series_id?, season?, container?, direct_source?, shift_episode? } } */
  app.post('/bulk-edit', { preHandler: admin }, async (req, reply) => {
    const { ids = [], set = {} } = req.body || {};
    if (!ids.length) return reply.code(400).send({ error: 'ids requis' });
    const sets = []; const params = [ids.map(Number)];
    const push = (sql, v) => { params.push(v); sets.push(sql.replace('?', `$${params.length}`)); };
    if (set.series_id) push('series_id = ?', Number(set.series_id));
    if (set.season !== undefined && set.season !== '') push('season = ?', Number(set.season));
    if (set.container) push('container = ?', String(set.container));
    if (typeof set.direct_source === 'boolean') push('direct_source = ?', set.direct_source);
    if (set.shift_episode) push('episode = episode + ?', Number(set.shift_episode));
    if (!sets.length) return reply.code(400).send({ error: 'Aucun champ' });
    try { await query(`UPDATE episodes SET ${sets.join(', ')} WHERE id = ANY($1)`, params); } catch (e) { return reply.code(409).send({ error: e.code === '23505' ? 'Conflit : un épisode existe déjà avec cette saison/numéro' : e.message }); }
    await cacheDelPattern('cat:series*');
    await audit(req, 'episodes.bulk_edit', 'episodes', null, { ids, set });
    return { ok: true, count: ids.length };
  });
  app.post('/bulk-delete', { preHandler: admin }, async (req) => { const ids = (req.body?.ids || []).map(Number); await query('DELETE FROM episodes WHERE id = ANY($1)', [ids]); await cacheDelPattern('cat:series*'); await audit(req, 'episodes.bulk_delete', 'episodes', null, { ids }); return { ok: true }; });
  /**
   * Création manuelle (onglet Épisodes) : { series_id | series_name (+ tmdb_id), season, episode, title?, source, container?, direct_source? }
   * La série est réutilisée si elle existe (même nom nettoyé / tmdb_id), sinon créée ; le conteneur est déduit de la source ;
   * titre / résumé / vignette viennent de TMDB quand la série a une fiche ; le titre n'est jamais vide (« Épisode N »).
   */
  const prepareEpisode = async (b, existing = null) => {
    const d = { ...(b || {}) };
    if (!d.series_id && d.series_name) { const s = await ensureSeries({ series_name: d.series_name, tmdb_id: d.tmdb_id || null, category_ids: d.category_id ? [Number(d.category_id)] : [] }); d.series_id = s.id; }
    delete d.series_name; delete d.tmdb_id; delete d.category_id;
    const seriesId = Number(d.series_id || existing?.series_id) || null;
    if (!seriesId) throw Object.assign(new Error('Série requise'), { statusCode: 400 });
    const season = d.season !== undefined ? Number(d.season) : existing?.season, episode = d.episode !== undefined ? Number(d.episode) : existing?.episode;
    if (!(season >= 0) || !(episode >= 1)) throw Object.assign(new Error('Saison et numéro d\'épisode requis'), { statusCode: 400 });
    if (d.source !== undefined) { if (!String(d.source || '').trim()) throw Object.assign(new Error('Source requise'), { statusCode: 400 }); if (!d.container) d.container = extOf(d.source) || existing?.container || 'mp4'; }
    else if (!existing) throw Object.assign(new Error('Source requise'), { statusCode: 400 });
    const titleGiven = String(d.title ?? existing?.title ?? '').trim();
    if (!titleGiven && d.title !== undefined || (!existing && !titleGiven)) {
      let em = {};
      const series = await one('SELECT tmdb_id FROM series WHERE id=$1', [seriesId]);
      if (series?.tmdb_id && hasTmdb()) { try { em = (await tmdb.episodeDetails(series.tmdb_id, season, episode)) || {}; } catch {} }
      d.title = tmdb.episodeTitle(episode, em.title);
      if (em.plot && !d.plot && !existing?.plot) d.plot = em.plot;
      if (em.still && !d.still && !existing?.still) d.still = em.still;
      if (em.air_date && !d.air_date && !existing?.air_date) d.air_date = em.air_date;
      if (em.rating != null && d.rating == null && existing?.rating == null) d.rating = em.rating;
    }
    if (d.title !== undefined) d.title = String(d.title).slice(0, 255);
    return d;
  };
  registerCrud(app, { guards: { read: app.requirePermission('vod_view'), create: app.requirePermission('vod_create'), update: app.requirePermission('vod_edit'), delete: app.requirePermission('vod_delete'), bulk: app.requirePermission('vod_edit', 'vod_delete') }, table: 'episodes', fields: EP_FIELDS, hidden: (req) => hiddenTest('vod', req.user), filterCols: { cat: 'category_id', bouquet: 'bouquet_ids', server: 'server_ids' }, search: ['episodes.title', 'episodes.source'], orderBy: 'series_id, season, episode', invalidate: ['cat:series*'],
    beforeCreate: (b) => prepareEpisode(b), beforeUpdate: async (b, req) => prepareEpisode(b, await one('SELECT * FROM episodes WHERE id=$1', [req.params.id])) });
}

export async function tmdbRoutes(app) {
  const admin = app.requirePermission('vod_edit');
  app.get('/search', { preHandler: admin }, async (req, reply) => {
    const { q, type = 'movie', year } = req.query;
    try { return type === 'series' ? await tmdb.searchSeries(q, year) : await tmdb.searchMovie(q, year); }
    catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** Fiche complète (genre, réalisateur, casting, fond…) pour pré-remplir le formulaire dès qu'un résultat est choisi */
  app.get('/details', { preHandler: admin }, async (req, reply) => {
    const id = Number(req.query.id) || 0; if (!id) return reply.code(400).send({ error: 'id requis' });
    try { return req.query.type === 'series' ? await tmdb.seriesDetails(id) : await tmdb.movieDetails(id); }
    catch (e) { return reply.code(500).send({ error: e.message }); }
  });
}

export async function importRoutes(app) {
  const admin = app.requirePermission('vod_edit');
  app.get('/jobs', { preHandler: admin }, async () => listJobs());

  /** Aperçu d'un dossier serveur (sans importer) */
  app.post('/scan', { preHandler: admin }, async (req, reply) => {
    const { path: dir } = req.body || {};
    if (!dir || !dir.startsWith('/')) return reply.code(400).send({ error: 'Chemin absolu requis' });
    const items = scanFolder(dir);
    return { count: items.length, episodes: items.filter((i) => i.isEpisode).length, items: items.slice(0, 500) };
  });
  /** Aperçu d'un scan de pages web (listings) */
  app.post('/scan-url', { preHandler: admin }, async (req, reply) => {
    const urls = String(req.body?.urls || '').split(/\r?\n/).map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
    if (!urls.length) return reply.code(400).send({ error: 'Au moins une URL http(s) requise' });
    const items = await scanUrls(urls, { depth: Number(req.body?.depth) || 3 });
    return { count: items.length, episodes: items.filter((i) => i.isEpisode).length, items: items.slice(0, 500) };
  });

  /**
   * Lance un import : { source: 'm3u'|'csv'|'folder', target: 'movie'|'series'|'live', content?, url?, path?, category?, tmdb?: true }
   */
  app.post('/run', { preHandler: admin }, async (req, reply) => {
    const { source, target, content, url, urls, path: dir, category, tmdb: useTmdb = true, on_demand, transcode_profile_id, direct_source, category_from_group } = req.body || {};
    // « Forcer en épisodes » : tous les fichiers (même non reconnus SxxEyy) deviennent des épisodes de la série / saison choisies
    let force = null;
    if (target === 'series' && req.body?.force_episodes) {
      const fe = req.body.force_episodes;
      if (!fe.series_id && !String(fe.series_name || '').trim()) return reply.code(400).send({ error: 'Série requise (existante, TMDB ou nouveau nom)' });
      force = { series_id: Number(fe.series_id) || null, series_name: String(fe.series_name || '').trim() || null, tmdb_id: Number(fe.tmdb_id) || null, season: Math.max(0, Number(fe.season) || 1), start_number: Math.max(1, Number(fe.start_number) || 1), numbering: fe.numbering === 'sequential' ? 'sequential' : 'detect' };
    }
    let items = [];
    if (source === 'm3u') {
      let text = content;
      if (url) { const r = await undiciRequest(url, { maxRedirections: 5 }); text = await r.body.text(); }
      items = parseM3u(text || '').filter((i) => i.url);
    } else if (source === 'csv') {
      items = parseCsv(content || '');
    } else if (source === 'folder') {
      if (!dir?.startsWith('/')) return reply.code(400).send({ error: 'Chemin absolu requis' });
      items = scanFolder(dir);
      if (target === 'series' && !force) items = items.filter((i) => i.isEpisode);
      if (target === 'movie') items = items.filter((i) => !i.isEpisode);
    } else if (source === 'url') {
      const list = String(urls || url || '').split(/\r?\n/).map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
      if (!list.length) return reply.code(400).send({ error: 'URL(s) requise(s)' });
      items = await scanUrls(list);
      if (target === 'series' && !force) items = items.filter((i) => i.isEpisode);
      if (target === 'movie') items = items.filter((i) => !i.isEpisode);
    } else return reply.code(400).send({ error: 'source inconnue' });
    if (!items.length) return reply.code(400).send({ error: 'Aucun élément à importer' });
    const job = await createJob({ type: source, target, items, options: { category: String(category || '').trim() || null, category_from_group: category_from_group !== false, tmdb: useTmdb, on_demand, transcode_profile_id, direct_source: direct_source ?? source === 'url', force_episodes: force }, userId: req.user.id });
    return { job, count: items.length };
  });

  /** Upload de fichier (M3U / CSV) via multipart */
  app.post('/upload', { preHandler: admin }, async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'Fichier requis' });
    const buf = await file.toBuffer();
    return { content: buf.toString('utf8'), filename: file.filename };
  });
}

/** Édition de masse films / séries : { ids, set: { category_ids?, add_category_ids?, remove_category_ids?, enabled?, direct_source? }, bouquets: { set?, add?, remove? } } */
function bulkEditRoute(app, table, kind, invalidate) {
  app.post('/bulk-edit', { preHandler: app.requirePermission('vod_edit') }, async (req, reply) => {
    let { ids = [], set = {}, bouquets, filter } = req.body || {};
    // Mass Edit : sans ids, la sélection est définie par un filtre (catégorie, recherche, état) — tous les éléments correspondants
    if (!ids.length && filter && typeof filter === 'object') {
      const w = []; const p = [];
      if (filter.category_id) { p.push(Number(filter.category_id)); w.push(`($${p.length} = ANY(category_ids) OR category_id = $${p.length})`); }
      if (filter.q) { p.push(`%${filter.q}%`); w.push(`name ILIKE $${p.length}`); }
      if (typeof filter.enabled === 'boolean') { p.push(filter.enabled); w.push(`enabled = $${p.length}`); }
      if (typeof filter.direct_source === 'boolean' && table === 'movies') { p.push(filter.direct_source); w.push(`direct_source = $${p.length}`); }
      if (filter.no_category) w.push(`(category_ids = '{}' OR category_ids IS NULL)`);
      if (filter.bouquet_id) { p.push(Number(filter.bouquet_id)); w.push(`id = ANY((SELECT ${kind === 'movie' ? 'movie_ids' : 'series_ids'} FROM bouquets WHERE id = $${p.length}))`); }
      if (filter.not_in_bouquet) { p.push(Number(filter.not_in_bouquet)); w.push(`NOT (id = ANY((SELECT ${kind === 'movie' ? 'movie_ids' : 'series_ids'} FROM bouquets WHERE id = $${p.length})))`); }
      ids = (await many(`SELECT id FROM ${table}${w.length ? ' WHERE ' + w.join(' AND ') : ''}`, p)).map((r) => r.id);
      if (req.body.count_only) return { count: ids.length };
    }
    if (!ids.length) return reply.code(400).send({ error: 'Aucun élément sélectionné' });
    const sets = []; const params = [ids.map(Number)]; let catChanged = false;
    const push = (sql, v) => { params.push(v); sets.push(sql.replace('?', `$${params.length}`)); };
    if (Array.isArray(set.category_ids)) { push('category_ids = ?', set.category_ids.map(Number)); catChanged = true; }
    if (Array.isArray(set.add_category_ids) && set.add_category_ids.length) { push("category_ids = (SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(category_ids || ?::int[]) x)", set.add_category_ids.map(Number)); catChanged = true; }
    if (Array.isArray(set.remove_category_ids) && set.remove_category_ids.length) { push("category_ids = COALESCE((SELECT array_agg(x) FROM unnest(category_ids) x WHERE NOT (x = ANY(?::int[]))), '{}')", set.remove_category_ids.map(Number)); catChanged = true; }
    if (typeof set.enabled === 'boolean') push('enabled = ?', set.enabled);
    if (typeof set.direct_source === 'boolean' && table === 'movies') push('direct_source = ?', set.direct_source);
    if (sets.length) await query(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ANY($1)`, params);
    if (catChanged) await query(`UPDATE ${table} SET category_id = category_ids[1] WHERE id = ANY($1)`, [ids.map(Number)]);
    if (typeof set.direct_source === 'boolean' && table === 'series') await query('UPDATE episodes SET direct_source=$2 WHERE series_id = ANY($1)', [ids.map(Number), set.direct_source]);
    if (bouquets) await bulkBouquets(kind, ids, bouquets);
    await cacheDelPattern(invalidate);
    await audit(req, `${table}.bulk_edit`, table, null, { ids, set, bouquets });
    return { ok: true, count: ids.length };
  });
}
