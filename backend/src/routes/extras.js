// /api/tickets (support admin <-> revendeurs), /api/watch-urls + /api/vod-inbox (découverte de films en direct source)
import { notify } from '../services/push.js';
import { parseEpisode, episodeTitle } from '../services/tmdbService.js';
import { applyDefaultBouquets } from '../lib/content.js';
import { one, many, query } from '../db/pool.js';
import { ROLE_LEVEL } from '../plugins/auth.js';
import { audit, sysLog } from '../lib/logger.js';
import { cacheDelPattern } from '../lib/redis.js';
import { scanWatchUrl, diagnoseWatchUrl, episodeOf } from '../services/watchUrls.js';
import { autoMatchMovie, cleanTitle } from '../services/tmdbService.js';
import { getSetting } from '../lib/settings.js';
import { createMovieFromFile, createEpisodeFromFile, ensureSeries } from '../services/vodFolders.js';
import path from 'node:path';

const isAdmin = (req) => ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin;

// ------------------------------------------------------------ tickets
export async function ticketRoutes(app) {
  const auth = app.authenticate;
  const scoped = async (req, id) => {
    const t = await one('SELECT t.*, u.username FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.id=$1', [id]);
    if (!t) return null;
    if (!isAdmin(req)) { const scope = await app.scopeUserIds(req); if (!scope.includes(t.user_id)) return null; }
    return t;
  };
  app.get('/', { preHandler: auth }, async (req) => {
    const params = []; const where = [];
    if (!isAdmin(req)) { params.push(await app.scopeUserIds(req)); where.push(`t.user_id = ANY($${params.length})`); }
    if (req.query.status) { params.push(req.query.status); where.push(`t.status = $${params.length}`); }
    const rows = await many(`SELECT t.*, u.username, u.role, (SELECT count(*)::int FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages FROM tickets t JOIN users u ON u.id = t.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, t.updated_at DESC LIMIT 500`, params);
    return rows;
  });
  /** Compteur pour le badge du menu : tickets ouverts (admin : en attente de réponse ; revendeur : répondus) */
  app.get('/unread', { preHandler: auth }, async (req) => {
    if (isAdmin(req)) return one(`SELECT count(*)::int AS n FROM tickets WHERE status = 'open'`);
    return one(`SELECT count(*)::int AS n FROM tickets WHERE status = 'answered' AND user_id = $1`, [req.user.id]);
  });
  app.post('/', { preHandler: auth }, async (req, reply) => {
    const { subject, message, priority = 'normal' } = req.body || {};
    if (!subject || !message) return reply.code(400).send({ error: 'Sujet et message requis' });
    const t = await one(`INSERT INTO tickets (user_id, subject, priority, status, last_reply_by) VALUES ($1,$2,$3,$4,$1) RETURNING *`, [req.user.id, String(subject).slice(0, 255), ['low', 'normal', 'high'].includes(priority) ? priority : 'normal', isAdmin(req) ? 'answered' : 'open']);
    await query('INSERT INTO ticket_messages (ticket_id, user_id, message) VALUES ($1,$2,$3)', [t.id, req.user.id, String(message)]);
    sysLog('panel', `Ticket #${t.id} ouvert par ${req.user.username} : ${subject}`);
    notify({ roles: ['admin', 'superadmin'] }, { title: `Nouveau ticket #${t.id}`, body: `${req.user.username} : ${String(subject).slice(0, 80)}`, url: '/tickets', tag: `ticket-${t.id}` }).catch(() => {});
    return t;
  });
  app.get('/:id', { preHandler: auth }, async (req, reply) => {
    const t = await scoped(req, req.params.id);
    if (!t) return reply.code(404).send({ error: 'Introuvable' });
    const messages = await many('SELECT m.*, u.username, u.role FROM ticket_messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.ticket_id=$1 ORDER BY m.id', [t.id]);
    return { ...t, messages };
  });
  app.post('/:id/reply', { preHandler: auth }, async (req, reply) => {
    const t = await scoped(req, req.params.id);
    if (!t) return reply.code(404).send({ error: 'Introuvable' });
    const message = String(req.body?.message || '').trim();
    if (!message) return reply.code(400).send({ error: 'Message vide' });
    await query('INSERT INTO ticket_messages (ticket_id, user_id, message) VALUES ($1,$2,$3)', [t.id, req.user.id, message]);
    // admin qui répond -> "answered" ; revendeur qui écrit -> "open" (à traiter)
    await query('UPDATE tickets SET status=$2, updated_at=now(), last_reply_by=$3 WHERE id=$1', [t.id, isAdmin(req) ? 'answered' : 'open', req.user.id]);
    if (isAdmin(req)) notify([t.user_id], { title: `Réponse au ticket #${t.id}`, body: message.slice(0, 100), url: '/tickets', tag: `ticket-${t.id}` }).catch(() => {});
    else notify({ roles: ['admin', 'superadmin'] }, { title: `Ticket #${t.id} — ${req.user.username}`, body: message.slice(0, 100), url: '/tickets', tag: `ticket-${t.id}` }).catch(() => {});
    return { ok: true };
  });
  app.post('/:id/close', { preHandler: auth }, async (req, reply) => { const t = await scoped(req, req.params.id); if (!t) return reply.code(404).send({ error: 'Introuvable' }); await query(`UPDATE tickets SET status='closed', updated_at=now() WHERE id=$1`, [t.id]); return { ok: true }; });
  app.post('/:id/reopen', { preHandler: auth }, async (req, reply) => { const t = await scoped(req, req.params.id); if (!t) return reply.code(404).send({ error: 'Introuvable' }); await query(`UPDATE tickets SET status='open', updated_at=now() WHERE id=$1`, [t.id]); return { ok: true }; });
  app.delete('/:id', { preHandler: app.requireRole('admin') }, async (req) => { await query('DELETE FROM tickets WHERE id=$1', [req.params.id]); return { ok: true }; });
}

// ------------------------------------------------------------ pages web surveillées + boîte de réception VOD
export async function watchUrlRoutes(app) {
  const admin = app.requireRole('admin');
  app.get('/', { preHandler: admin }, async () => many(`SELECT w.*, c.name AS category_name, (SELECT count(*)::int FROM vod_inbox i WHERE i.watch_url_id = w.id AND i.status = 'pending') AS pending FROM watch_urls w LEFT JOIN categories c ON c.id = w.category_id ORDER BY w.id`));
  app.post('/', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {};
    if (!/^https?:\/\//i.test(b.url || '')) return reply.code(400).send({ error: 'URL http(s) requise' });
    const r = await one(`INSERT INTO watch_urls (url, label, target, category_id, depth, auto_add, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [b.url.trim(), b.label || null, ['movie', 'series', 'both'].includes(b.target) ? b.target : 'movie', b.category_id ? Number(b.category_id) : null, Math.min(Math.max(Number(b.depth) || 3, 1), 6), !!b.auto_add, b.enabled !== false]);
    await audit(req, 'watch_url.create', 'watch_urls', r.id, { url: b.url });
    return r;
  });
  app.put('/:id', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {};
    const r = await one(`UPDATE watch_urls SET url=COALESCE($2,url), label=$3, target=COALESCE($4,target), category_id=$5, depth=COALESCE($6,depth), auto_add=COALESCE($7,auto_add), enabled=COALESCE($8,enabled) WHERE id=$1 RETURNING *`,
      [req.params.id, b.url || null, b.label ?? null, ['movie', 'series', 'both'].includes(b.target) ? b.target : null, b.category_id ? Number(b.category_id) : null, b.depth ? Math.min(Math.max(Number(b.depth), 1), 6) : null, typeof b.auto_add === 'boolean' ? b.auto_add : null, typeof b.enabled === 'boolean' ? b.enabled : null]);
    if (!r) return reply.code(404).send({ error: 'Introuvable' });
    return r;
  });
  app.delete('/:id', { preHandler: admin }, async (req) => { await query('DELETE FROM watch_urls WHERE id=$1', [req.params.id]); return { ok: true }; });
  /** Diagnostic : pourquoi rien n'apparaît ? */
  app.post('/:id/diagnose', { preHandler: admin }, async (req, reply) => {
    const w = await one('SELECT * FROM watch_urls WHERE id=$1', [req.params.id]);
    if (!w) return reply.code(404).send({ error: 'Introuvable' });
    try { return await diagnoseWatchUrl(w); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** Scan immédiat d'une page */
  /** Scanne toutes les pages surveillées activées (séquentiel) */
  app.post('/scan-all', { preHandler: admin }, async () => {
    const list = await many('SELECT * FROM watch_urls WHERE enabled = true ORDER BY id');
    const out = { pages: 0, found: 0, added: 0, errors: [] };
    for (const w of list) { try { const r = await scanWatchUrl(w); out.pages++; out.found += r.found || 0; out.added += r.added || 0; } catch (e) { out.errors.push(`${w.label || w.url} : ${e.message}`); } }
    return out;
  });
  app.post('/:id/scan', { preHandler: admin }, async (req, reply) => {
    const w = await one('SELECT * FROM watch_urls WHERE id=$1', [req.params.id]);
    if (!w) return reply.code(404).send({ error: 'Introuvable' });
    try { return await scanWatchUrl(w); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
}

export async function vodInboxRoutes(app) {
  const admin = app.requireRole('admin');
  /** Catégories choisies à l'ajout : category_ids[] (multi) ou category_id (compat), sinon catégorie par défaut de la source */
  const chosenCats = (b, fallback) => { const ids = (Array.isArray(b.category_ids) ? b.category_ids : b.category_id ? [b.category_id] : []).map(Number).filter(Boolean); return ids.length ? [...new Set(ids)] : (fallback || []).map(Number).filter(Boolean); };
  const loadInboxItem = (id) => one('SELECT i.*, COALESCE(w.category_id, f.category_ids[1]) AS default_category_id, f.direct_source AS folder_direct_source, f.category_ids AS folder_category_ids FROM vod_inbox i LEFT JOIN watch_urls w ON w.id = i.watch_url_id LEFT JOIN vod_folders f ON f.id = i.folder_id WHERE i.id=$1', [id]);
  app.get('/', { preHandler: admin }, async (req) => {
    const status = req.query.status || 'pending';
    const wid = req.query.watch_url_id ? Number(req.query.watch_url_id) : null;
    const fid = req.query.folder_id ? Number(req.query.folder_id) : null;
    const params = [status]; let where = 'i.status = $1';
    if (req.query.kind === 'different') where += ' AND i.existing_episode_id IS NOT NULL';
    else if (req.query.kind === 'new') where += ' AND i.existing_episode_id IS NULL';
    if (wid) { params.push(wid); where += ` AND i.watch_url_id = $${params.length}`; }
    if (fid) { params.push(fid); where += ` AND i.folder_id = $${params.length}`; }
    if (req.query.q) { params.push(`%${req.query.q}%`); where += ` AND (i.guessed_name ILIKE $${params.length} OR i.url ILIKE $${params.length} OR i.file_path ILIKE $${params.length})`; }
    return many(`SELECT i.*, w.label AS watch_label, COALESCE(w.category_id, f.category_ids[1]) AS default_category_id, f.path AS folder_path, f.direct_source AS folder_direct_source, f.category_ids AS folder_category_ids, s.name AS server_name
      FROM vod_inbox i LEFT JOIN watch_urls w ON w.id = i.watch_url_id LEFT JOIN vod_folders f ON f.id = i.folder_id LEFT JOIN servers s ON s.id = i.server_id WHERE ${where} ORDER BY i.id DESC LIMIT 2000`, params);
  });
  /** Compteurs par page surveillée et par statut (sous-menus de la boîte VOD) */
  app.get('/summary', { preHandler: admin }, async () => {
    const rows = await many(`SELECT w.id, w.label, w.url, w.target,
        count(i.*) FILTER (WHERE i.status = 'pending')::int AS pending, count(i.*) FILTER (WHERE i.status = 'added')::int AS added, count(i.*) FILTER (WHERE i.status = 'ignored')::int AS ignored,
        count(i.*) FILTER (WHERE i.status = 'pending' AND i.is_episode)::int AS pending_episodes, count(i.*) FILTER (WHERE i.status = 'pending' AND NOT i.is_episode)::int AS pending_movies, count(i.*) FILTER (WHERE i.status = 'pending' AND i.existing_episode_id IS NOT NULL)::int AS pending_different
      FROM watch_urls w LEFT JOIN vod_inbox i ON i.watch_url_id = w.id GROUP BY w.id ORDER BY w.id`);
    const folders = await many(`SELECT f.id, f.path, f.server_id, f.kind, f.auto_add, COALESCE(s.name, 'serveur #' || f.server_id) || ' : ' || f.path AS label,
        count(i.*) FILTER (WHERE i.status = 'pending')::int AS pending, count(i.*) FILTER (WHERE i.status = 'added')::int AS added, count(i.*) FILTER (WHERE i.status = 'ignored')::int AS ignored,
        count(i.*) FILTER (WHERE i.status = 'pending' AND i.is_episode)::int AS pending_episodes, count(i.*) FILTER (WHERE i.status = 'pending' AND NOT i.is_episode)::int AS pending_movies, count(i.*) FILTER (WHERE i.status = 'pending' AND i.existing_episode_id IS NOT NULL)::int AS pending_different
      FROM vod_folders f LEFT JOIN servers s ON s.id = f.server_id LEFT JOIN vod_inbox i ON i.folder_id = f.id GROUP BY f.id, s.name ORDER BY f.id`);
    const total = await one(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'pending' AND existing_episode_id IS NULL)::int AS pending_new, count(*) FILTER (WHERE status = 'pending' AND existing_episode_id IS NOT NULL)::int AS pending_different, count(*) FILTER (WHERE status = 'added')::int AS added, count(*) FILTER (WHERE status = 'ignored')::int AS ignored FROM vod_inbox`);
    return { pages: rows, folders, total };
  });
  /** Recherche TMDB pour proposer titre / affiche à partir du titre saisi ou deviné */
  app.get('/:id/suggest', { preHandler: admin }, async (req, reply) => {
    const i = await one('SELECT * FROM vod_inbox WHERE id=$1', [req.params.id]);
    if (!i) return reply.code(404).send({ error: 'Introuvable' });
    const name = String(req.query.title || i.guessed_name || '');
    try { const meta = await autoMatchMovie(name); return meta || {}; } catch (e) { return { error: e.message }; }
  });
  /**
   * Ajoute l'élément comme film (direct source) : { title, category_id?, tmdb_id?, year? }
   * Le titre saisi est la référence ; TMDB (via clé configurée) complète affiche, résumé, note…
   */
  /** Ajout d'un élément de la boîte comme film (partagé : unitaire et en masse) */
  async function addInboxMovie(i, b, req) {
    const rawTitle = String(b.title || i.guessed_name || '').trim();
    if (!rawTitle) throw new Error('Titre requis');
    // élément issu d'un dossier serveur : fichier local servi par le serveur qui le possède
    if (i.file_path && i.server_id) {
      {
        const cats = chosenCats(b, i.folder_category_ids?.length ? i.folder_category_ids : []);
        const row = await createMovieFromFile({ server_id: i.server_id, file_path: i.file_path, title: rawTitle, year: b.year, tmdb_id: b.tmdb_id, keep_title: b.keep_title, category_ids: cats, direct_source: typeof b.direct_source === 'boolean' ? b.direct_source : !!i.folder_direct_source, tmdb: b.tmdb !== false });
        await query(`UPDATE vod_inbox SET status='added', added_id=$2, added_kind='movie' WHERE id=$1`, [i.id, row.id]);
        await audit(req, 'vod_inbox.add', 'movies', row.id, { file: i.file_path, server_id: i.server_id, title: rawTitle, tmdb: row.tmdb_matched });
        return row;
      }
    }
    let meta = null;
    if (b.tmdb !== false && getSetting('tmdb_api_key', '')) {
      try { const { movieDetails } = await import('../services/tmdbService.js'); meta = b.tmdb_id && movieDetails ? await movieDetails(Number(b.tmdb_id)) : await autoMatchMovie(b.year ? `${rawTitle} (${b.year})` : rawTitle); } catch (e) { sysLog('import', `TMDB « ${rawTitle} » : ${e.message}`, { level: 'warn' }); }
    }
    const { title, year } = cleanTitle(rawTitle);
    const ext = (path.extname(i.url.split('?')[0]).slice(1) || 'mp4').toLowerCase();
    const catIds = chosenCats(b, i.default_category_id ? [i.default_category_id] : []); const catId = catIds[0] || null;
    const row = await one(
      `INSERT INTO movies (name, category_id, category_ids, source, container, tmdb_id, imdb_id, year, plot, poster, backdrop, rating, duration_secs, genre, director, cast_list, trailer, tmdb_data, direct_source, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,true,true) RETURNING *`,
      [(b.keep_title ? rawTitle : meta?.name || title || rawTitle).slice(0, 255), catId, catIds, i.url, ext === 'm3u8' ? 'm3u8' : ext, meta?.tmdb_id ?? null, meta?.imdb_id ?? null, meta?.year ?? (Number(b.year) || year || null), meta?.plot ?? null,
       meta?.poster ?? null, meta?.backdrop ?? null, meta?.rating ?? null, meta?.duration_secs ?? null, meta?.genre ?? null, meta?.director ?? null, meta?.cast_list ?? null, meta?.trailer ?? null, JSON.stringify(meta?.tmdb_data || {})]);
    await query(`UPDATE vod_inbox SET status='added', added_id=$2, added_kind='movie' WHERE id=$1`, [i.id, row.id]);
    const bq = await applyDefaultBouquets('movie', row.id);
    await cacheDelPattern('cat:movie*');
    await audit(req, 'vod_inbox.add', 'movies', row.id, { url: i.url, title: rawTitle, tmdb: !!meta, bouquets: bq });
    return { ...row, tmdb_matched: !!meta };
  }
  app.post('/:id/add', { preHandler: admin }, async (req, reply) => {
    const i = await loadInboxItem(req.params.id);
    if (!i) return reply.code(404).send({ error: 'Introuvable' });
    if (i.status === 'added') return reply.code(409).send({ error: 'Déjà ajouté' });
    try { return await addInboxMovie(i, req.body || {}, req); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  /** Épisode détecté : série (existante par similarité, sinon TMDB), saison, numéro, titre — à valider / corriger */
  app.get('/:id/suggest-episode', { preHandler: admin }, async (req, reply) => {
    const i = await one('SELECT * FROM vod_inbox WHERE id=$1', [req.params.id]);
    if (!i) return reply.code(404).send({ error: 'Introuvable' });
    // titre saisi par l'utilisateur (prioritaire), sinon série / saison / numéro mémorisés au scan, sinon déduits du chemin
    // (nom de fichier, puis dossier parent au-dessus du dossier de saison : …/Mr.Robot/S01/S01.E01.mkv → « Mr Robot »)
    const typed = req.query.title ? parseEpisode(String(req.query.title)) : null;
    const fromPath = episodeOf(i);
    const parsed = typed ? { series: typed.series || fromPath?.series || fromPath?.series_name || '', season: typed.season ?? fromPath?.season ?? 1, episode: typed.episode, title: typed.title } : fromPath;
    const raw = String(req.query.title || i.guessed_name || '');
    const seriesName = parsed?.series || parsed?.series_name || cleanTitle(raw).title || raw;
    const candidates = await many(`SELECT id, name, poster, tmdb_id, similarity(name, $1) AS score FROM series WHERE similarity(name, $1) > 0.3 OR name ILIKE '%' || $1 || '%' ORDER BY score DESC, name LIMIT 8`, [seriesName]).catch(() => []);
    let tmdb = null;
    if (getSetting('tmdb_api_key', '')) { try { const { searchSeries } = await import('../services/tmdbService.js'); tmdb = (await searchSeries(seriesName))?.slice(0, 6) || []; } catch { tmdb = []; } }
    // choix par défaut : série existante seulement si la ressemblance est forte, sinon nouvelle série (fiche TMDB la plus proche)
    // même série à un accent ou une ponctuation près (« Serie X » = « Série X ») : c'est elle, même si la ressemblance calculée est faible
    const { findSeriesByName } = await import('../services/vodFolders.js');
    const exact = await findSeriesByName(seriesName).catch(() => null);
    if (exact && !candidates.some((c) => c.id === exact.id)) candidates.unshift({ id: exact.id, name: exact.name, poster: exact.poster, tmdb_id: exact.tmdb_id, score: 1 });
    const best = exact ? candidates.find((c) => c.id === exact.id) : candidates[0] && candidates[0].score >= 0.6 ? candidates[0] : null;
    return { series_name: seriesName, season: parsed?.season ?? 1, episode: parsed?.episode ?? null, title: parsed?.title || null, candidates, tmdb, default_series_id: best?.id || null, confident: !!(parsed && best) };
  });
  /** Recherche de séries pour l'ajout d'épisode : existantes (nom) + TMDB */
  app.get('/series-search', { preHandler: admin }, async (req) => {
    const q = String(req.query.q || '').trim(); if (q.length < 2) return { existing: [], tmdb: [] };
    const existing = await many(`SELECT id, name, poster, tmdb_id, year FROM series WHERE name ILIKE '%' || $1 || '%' OR similarity(name, $1) > 0.3 ORDER BY similarity(name, $1) DESC, name LIMIT 10`, [q]).catch(() => []);
    let tmdb = [];
    if (getSetting('tmdb_api_key', '')) { try { const { searchSeries } = await import('../services/tmdbService.js'); tmdb = (await searchSeries(q))?.slice(0, 8) || []; } catch {} }
    return { existing, tmdb };
  });
  /** Ajout d'un élément de la boîte comme épisode (fonction partagée : ajout unitaire et ajout en masse) */
  async function addInboxEpisode(i, b, req) {
    const season = Number(b.season), episode = Number(b.episode);
    if (!(season >= 0) || !(episode >= 1)) throw new Error('Saison et numéro d\'épisode requis');
    if (i.file_path && i.server_id) {
      const cats = chosenCats(b, i.folder_category_ids?.length ? i.folder_category_ids : []);
      const series = await ensureSeries({ series_id: b.series_id, series_name: b.series_name, tmdb_id: b.tmdb_id, category_ids: cats });
      const row = await createEpisodeFromFile({ server_id: i.server_id, file_path: i.file_path, series, season, episode, title: b.title, direct_source: typeof b.direct_source === 'boolean' ? b.direct_source : !!i.folder_direct_source });
      await query(`UPDATE vod_inbox SET status='added', added_id=$2, added_kind='episode' WHERE id=$1`, [i.id, row.id]);
      await applyDefaultBouquets('series', series.id);
      await audit(req, 'vod_inbox.add_episode', 'episodes', row.id, { file: i.file_path, server_id: i.server_id, series: series.name, season, episode });
      return { ...row, series_name: series.name, tmdb_matched: !!series.tmdb_id };
    }
    // série : existante (id / même nom nettoyé / même tmdb_id), sinon créée avec sa fiche TMDB — jamais en double
    const series = await ensureSeries({ series_id: b.series_id, series_name: b.series_name, tmdb_id: b.tmdb_id, category_ids: chosenCats(b, i.default_category_id ? [i.default_category_id] : []) });
    let em = {};
    if (series.tmdb_id && getSetting('tmdb_api_key', '')) { try { const { episodeDetails } = await import('../services/tmdbService.js'); em = (await episodeDetails(series.tmdb_id, season, episode)) || {}; } catch {} }
    const ext = (path.extname(i.url.split('?')[0]).slice(1) || 'mp4').toLowerCase();
    // titre jamais vide : saisi / TMDB / déduit du nom de fichier, sinon « Épisode N » (sans écraser un vrai titre existant)
    const realTitle = String(b.title || em.title || '').trim().slice(0, 255) || null;
    const row = await one(`INSERT INTO episodes (series_id, season, episode, title, source, container, plot, still, duration_secs, air_date, rating, direct_source) VALUES ($1,$2,$3,COALESCE($4, $12),$5,$6,$7,$8,$9,$10,$11,true)
      ON CONFLICT (series_id, season, episode) DO UPDATE SET source=EXCLUDED.source, container=EXCLUDED.container, title=COALESCE($4, NULLIF(episodes.title, ''), $12), plot=COALESCE(EXCLUDED.plot, episodes.plot), still=COALESCE(EXCLUDED.still, episodes.still), direct_source=true RETURNING *`,
      [series.id, season, episode, realTitle, i.url, ext, em.plot ?? null, em.still ?? null, em.duration_secs ?? null, em.air_date ?? null, em.rating ?? null, episodeTitle(episode)]);
    await query(`UPDATE vod_inbox SET status='added', added_id=$2, added_kind='episode' WHERE id=$1`, [i.id, row.id]);
    await applyDefaultBouquets('series', series.id);
    await cacheDelPattern('cat:series*');
    await audit(req, 'vod_inbox.add_episode', 'episodes', row.id, { url: i.url, series: series.name, season, episode });
    return { ...row, series_name: series.name, tmdb_matched: !!series.tmdb_id };
  }
  /** Analyse d'un élément : série / saison / numéro devinés (partagé avec l'ajout en masse) */
  function guessEpisode(i) {
    // 1) série / saison / numéro mémorisés au scan ; 2) nom de fichier + dossiers (…/Mr.Robot/S01/S01.E01.mkv) ; 3) titre deviné
    const e = episodeOf(i);
    if (e) return { series_name: e.series, season: e.season ?? 1, episode: e.episode, title: e.title || null };
    const parsed = parseEpisode(String(i.guessed_name || ''));
    if (!parsed || !(parsed.episode >= 1) || !parsed.series) return null;
    return { series_name: parsed.series, season: parsed.season ?? 1, episode: parsed.episode, title: parsed.title || null };
  }
  /**
   * Avant l'ajout en masse (3.11.2) : quelles séries des épisodes sélectionnés existent déjà, et dans quelles catégories ?
   * { ids } → { existing: [{ id, name, category_ids, episodes }], new_series: [noms] } — même détection que l'ajout (guessEpisode + findSeriesByName).
   */
  app.post('/series-match', { preHandler: admin }, async (req) => {
    const { findSeriesByName } = await import('../services/vodFolders.js');
    const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 2000); const byName = new Map();
    for (const id of ids) {
      const i = await loadInboxItem(id); if (!i || i.status === 'added') continue;
      const g = i.is_episode || /S\d{1,2}[\s._-]*E\d{1,3}|\b\d{1,2}x\d{1,3}\b/i.test(i.guessed_name || i.url || i.file_path || '') ? guessEpisode(i) : null;
      if (g?.series_name) byName.set(g.series_name, (byName.get(g.series_name) || 0) + 1);
    }
    const existing = new Map(); const fresh = [];
    for (const [name, n] of byName) {
      const s = await findSeriesByName(name).catch(() => null);
      if (!s) { fresh.push(name); continue; }
      const e = existing.get(s.id) || { id: s.id, name: s.name, category_ids: [...new Set([s.category_id, ...(s.category_ids || [])].filter(Boolean).map(Number))], episodes: 0 };
      e.episodes += n; existing.set(s.id, e);
    }
    return { existing: [...existing.values()], new_series: fresh };
  });
  /** Ajout en masse « titre deviné + TMDB » : les épisodes (SxxEyy) vont dans leur série, le reste en film */
  /** Ajout en masse : { ids, movie_category_ids?, series_category_ids? } — catégories choisies dans le modal (vide = catégorie par défaut de la source / du dossier) */
  app.post('/bulk-add', { preHandler: admin }, async (req) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean); const out = { movies: 0, episodes: 0, errors: [] };
    const movieCats = (Array.isArray(req.body?.movie_category_ids) ? req.body.movie_category_ids : []).map(Number).filter(Boolean);
    const seriesCats = (Array.isArray(req.body?.series_category_ids) ? req.body.series_category_ids : []).map(Number).filter(Boolean);
    for (const id of ids) {
      const i = await loadInboxItem(id); if (!i || i.status === 'added') continue;
      try {
        const g = i.is_episode || /S\d{1,2}[\s._-]*E\d{1,3}|\b\d{1,2}x\d{1,3}\b/i.test(i.guessed_name || i.url || i.file_path || '') ? guessEpisode(i) : null;
        if (i.is_episode && !g) throw new Error('série ou numéro d\'épisode introuvable (nom de fichier / dossier parent)');
        if (g) { await addInboxEpisode(i, { ...g, category_ids: seriesCats.length ? seriesCats : undefined }, req); out.episodes++; }
        else { await addInboxMovie(i, { title: i.guessed_name, category_ids: movieCats.length ? movieCats : undefined }, req); out.movies++; }
      } catch (e) { out.errors.push(`${i.guessed_name || i.url || i.file_path} : ${e.message}`); }
    }
    return out;
  });
  /** Ajoute comme épisode : { series_id | series_name (+tmdb_id), season, episode, title?, category_id? } */
  app.post('/:id/add-episode', { preHandler: admin }, async (req, reply) => {
    const i = await loadInboxItem(req.params.id);
    if (!i) return reply.code(404).send({ error: 'Introuvable' });
    if (i.status === 'added') return reply.code(409).send({ error: 'Déjà ajouté' });
    try { return await addInboxEpisode(i, req.body || {}, req); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  /** « Lien différent » : remplace la source de l'épisode existant par le nouveau lien, l'élément passe en « ajouté » */
  async function replaceOne(req, id) {
    const i = await one('SELECT * FROM vod_inbox WHERE id=$1', [id]);
    if (!i) throw new Error('Introuvable');
    if (!i.existing_episode_id) throw new Error('Cet élément ne correspond à aucun épisode existant');
    const ep = await one('SELECT e.*, s.name AS series_name FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id=$1', [i.existing_episode_id]);
    if (!ep) throw new Error('L\'épisode existant a été supprimé entre-temps');
    const ext = (String(i.url).split('?')[0].match(/\.([a-z0-9]{2,4})$/i) || [])[1]?.toLowerCase() || ep.container;
    await query('UPDATE episodes SET source=$2, container=$3 WHERE id=$1', [ep.id, i.url, ext]);
    await query(`UPDATE vod_inbox SET status='added', added_id=$2, added_kind='episode' WHERE id=$1`, [i.id, ep.id]);
    await audit(req, 'vod_inbox.replace_link', 'episodes', ep.id, { from: ep.source, to: i.url, series: ep.series_name, season: ep.season, episode: ep.episode });
    sysLog('import', `Boîte VOD : lien de ${ep.series_name} S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')} remplacé (${ep.source} → ${i.url})`);
    return ep.id;
  }
  app.post('/:id/replace', { preHandler: admin }, async (req, reply) => {
    try { const id = await replaceOne(req, req.params.id); await cacheDelPattern('cat:*').catch(() => {}); return { ok: true, episode_id: id }; }
    catch (e) { return reply.code(/Introuvable|supprimé/.test(e.message) ? 404 : 400).send({ error: e.message }); }
  });
  /** Remplacement en masse des liens (onglet « Liens différents ») */
  app.post('/bulk-replace', { preHandler: admin }, async (req) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean); const out = { replaced: 0, errors: [] };
    for (const id of ids) { try { await replaceOne(req, id); out.replaced++; } catch (e) { out.errors.push(`#${id} : ${e.message}`); } }
    if (out.replaced) await cacheDelPattern('cat:*').catch(() => {});
    return out;
  });
  app.post('/:id/ignore', { preHandler: admin }, async (req) => { await query(`UPDATE vod_inbox SET status='ignored' WHERE id=$1`, [req.params.id]); return { ok: true }; });
  app.post('/:id/restore', { preHandler: admin }, async (req) => { await query(`UPDATE vod_inbox SET status='pending' WHERE id=$1`, [req.params.id]); return { ok: true }; });
  app.post('/bulk-ignore', { preHandler: admin }, async (req) => { await query(`UPDATE vod_inbox SET status='ignored' WHERE id = ANY($1)`, [(req.body?.ids || []).map(Number)]); return { ok: true }; });
  app.get('/count', { preHandler: admin }, async () => one(`SELECT count(*)::int AS n FROM vod_inbox WHERE status='pending'`));
}
