// ============================================================
//  player_api.php / get.php / xmltv.php — compatibilité Xtream Codes
//  Consommé par IPTV Smarters, TiviMate, XCIPTV, GSE, etc.
// ============================================================
import { archiveHours } from '../lib/epgWindow.js';
import { many, one } from '../db/pool.js';
import { lineStats } from '../services/watchStats.js';
const countLaunches = () => getSetting('vod_count_launches', true) !== false; // direct source servi via le panel (302) pour compter les lancements
import { redis, cacheGet } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { findLine, resolveOutput, lineStatus, lineContent, activeCount, lineAuthFailed, checkLineAccess, globalBlock } from '../services/lineAuth.js';
import { config } from '../config.js';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
// 3.12.4 — compression hors de la boucle Node (gzipSync figeait toutes les requêtes du worker pendant la compression d'une grosse liste)
const gzipAsync = promisify(gzip), gunzipAsync = promisify(gunzip);
const xmltvBuilding = new Map(); // clé → construction en cours : dix apps qui demandent le même EPG en même temps ne le construisent qu'une fois
import crypto from 'node:crypto';

const ts = (d) => (d ? Math.floor(new Date(d).getTime() / 1000) : null);
const b64 = (s) => Buffer.from(s || '', 'utf8').toString('base64');
// Heures de l'EPG (« start » / « end ») dans le fuseau du panel (Paramètres → Fuseau horaire), les apps qui
// n'utilisent pas start_timestamp les affichent telles quelles, une valeur UTC décalait les programmes de 1-2 h.
const tzFormatters = new Map();
export function fmtDate(d) {
  const tz = getSetting('timezone', 'Europe/Paris') || 'Europe/Paris';
  let f = tzFormatters.get(tz);
  if (!f) { try { f = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); } catch { f = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); } tzFormatters.set(tz, f); }
  return f.format(new Date(d)).replace('T', ' ');
}
const rating5 = (r) => (r ? Math.round((Number(r) / 2) * 10) / 10 : 0);

function serverInfo(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(':')[0];
  const port = req.headers['x-forwarded-port'] || (proto === 'https' ? '443' : '80');
  const now = new Date();
  return {
    xui: true, version: '1.5.13', revision: 2,
    url: host,
    port: proto === 'https' ? '80' : String(port),
    https_port: proto === 'https' ? String(port) : '443',
    server_protocol: proto,
    rtmp_port: '0',
    timezone: getSetting('timezone', 'Europe/Paris'),
    timestamp_now: Math.floor(now.getTime() / 1000),
    time_now: fmtDate(now),
    process: true,
  };
}

async function userInfo(line, req) {
  const conns = { length: Number(await activeCount(line.id)) || 0 };
  return {
    username: line.username,
    password: line.password,
    message: getSetting('welcome_message', ''),
    auth: 1,
    status: lineStatus(line),
    exp_date: line.exp_date ? String(ts(line.exp_date)) : null,
    is_trial: line.is_trial ? '1' : '0',
    active_cons: String(conns.length),
    created_at: String(ts(line.created_at)),
    max_connections: String(line.max_connections),
    // format en tête = celui que les applications utilisent. 'hls' (m3u8, comme avant la 1.9.2) par défaut ; 'ts' sur demande (Paramètres → Streaming).
    allowed_output_formats: (() => { if (line.is_restreamer && getSetting('restreamer_force_ts', true) !== false) return ['ts']; const first = getSetting('player_default_format', 'hls') === 'ts' ? 'ts' : 'm3u8'; const list = line.allowed_outputs?.length ? [...line.allowed_outputs] : ['m3u8', 'ts']; return list.sort((a, b) => (a === first ? -1 : b === first ? 1 : 0)); })(),
  };
}

// ---------- Catalogues (cache Redis 60s, invalidé par les routes admin) ----------
export const catalog = {
  liveCategories: () => cacheGet('cat:live:categories', 60, () => many(`SELECT id, name, parent_id FROM categories WHERE type='live' ORDER BY sort_order, name`)),
  movieCategories: () => cacheGet('cat:movie:categories', 60, () => many(`SELECT id, name, parent_id FROM categories WHERE type='movie' ORDER BY sort_order, name`)),
  seriesCategories: () => cacheGet('cat:series:categories', 60, () => many(`SELECT id, name, parent_id FROM categories WHERE type='series' ORDER BY sort_order, name`)),
  streams: () => cacheGet('cat:live:streams', 60, () => many(`SELECT id, name, logo, epg_channel_id, category_id, category_ids, tv_archive_duration, tv_archive_hours, created_at, stream_order FROM streams WHERE enabled = true AND system_key IS NULL ORDER BY stream_order, id`)),
  movies: () => cacheGet('cat:movies', 60, () => many(`SELECT id, name, poster, rating, category_id, category_ids, container, added_at, tmdb_id, direct_source, source, year, genre, plot, cast_list, director, trailer, duration_secs FROM movies WHERE enabled = true ORDER BY added_at DESC NULLS LAST, id DESC`)),
  series: () => cacheGet('cat:series', 60, () => many(`SELECT id, name, poster, backdrop, plot, cast_list, director, genre, release_date, year, rating, category_id, category_ids, updated_at, last_episode_at, tmdb_id FROM series WHERE enabled = true ORDER BY COALESCE(last_episode_at, updated_at) DESC NULLS LAST, id DESC`)),
};

const inCat = (row, categoryId) => (row.category_ids?.length ? row.category_ids : [row.category_id]).some((c) => String(c) === String(categoryId));
const catIds = (row) => (row.category_ids?.length ? row.category_ids : row.category_id != null ? [row.category_id] : []);
const cats = (rows) => rows.map((c) => ({ category_id: String(c.id), category_name: c.name, parent_id: c.parent_id ?? 0 }));

/** Chaînes de la line dans l'ORDRE des bouquets (ordre défini dans l'éditeur de bouquets) */
async function orderedStreams(line) {
  const order = (await lineContent(line)).streams; // ordre bouquet
  const pos = new Map(order.map((id, i) => [id, i]));
  const byId = new Map((await catalog.streams()).map((s) => [s.id, s]));
  return order.map((id) => byId.get(id)).filter(Boolean).map((s) => ({ ...s, _pos: pos.get(s.id) }));
}
async function liveStreams(line, categoryId) {
  let rows = await orderedStreams(line);
  if (categoryId) rows = rows.filter((s) => inCat(s, categoryId));
  // catégorie principale renvoyée aux apps = une catégorie live EXISTANTE : la plupart des applications masquent une chaîne dont
  // category_id ne figure pas dans get_live_categories (catégorie supprimée, id d'un autre type après import…)
  const live = new Set((await catalog.liveCategories()).map((c) => c.id));
  const mainCat = (s) => { const ids = catIds(s).filter((c) => live.has(Number(c))); return ids.length ? String(ids[0]) : '0'; };
  return rows.map((s, i) => ({
    num: i + 1, name: s.name, stream_type: 'live', stream_id: s.id, stream_icon: s.logo || '',
    epg_channel_id: s.epg_channel_id || '', added: String(ts(s.created_at)), is_adult: '0',
    category_id: mainCat(s), category_ids: catIds(s).filter((c) => live.has(Number(c))),
    custom_sid: '', tv_archive: s.tv_archive_duration > 0 ? 1 : 0, direct_source: '', tv_archive_duration: s.tv_archive_duration || 0,
    thumbnail: '',
  }));
}

async function vodStreams(line, categoryId) {
  const allowed = new Set((await lineContent(line)).movies);
  let rows = (await catalog.movies()).filter((m) => allowed.has(m.id));
  if (categoryId) rows = rows.filter((m) => inCat(m, categoryId));
  return rows.map((m, i) => ({
    num: i + 1, name: m.name, stream_type: 'movie', stream_id: m.id, stream_icon: m.poster || '',
    rating: m.rating != null ? String(m.rating) : '0', rating_5based: rating5(m.rating), tmdb: m.tmdb_id ? String(m.tmdb_id) : '',
    added: String(ts(m.added_at)), is_adult: '0',
    category_id: m.category_id != null ? String(m.category_id) : '0', category_ids: catIds(m),
    container_extension: m.container || 'mp4', custom_sid: '', direct_source: m.direct_source && !countLaunches() ? m.source : '',
    // champs XUI.ONE / XCaccel
    title: m.name, year: m.year ? String(m.year) : '', genre: m.genre || '', plot: m.plot || '', cast: m.cast_list || '', director: m.director || '',
    release_date: m.year ? `${m.year}-01-01` : '', releaseDate: m.year ? `${m.year}-01-01` : '', youtube_trailer: m.trailer || '', trailer: m.trailer || '',
    episode_run_time: m.duration_secs ? String(Math.round(m.duration_secs / 60)) : '0',
  }));
}

async function seriesList(line, categoryId) {
  const allowed = new Set((await lineContent(line)).series);
  let rows = (await catalog.series()).filter((s) => allowed.has(s.id));
  if (categoryId) rows = rows.filter((s) => inCat(s, categoryId));
  return rows.map((s, i) => ({
    num: i + 1, name: s.name, title: s.name, year: s.year ? String(s.year) : '', stream_type: 'series', series_id: s.id, cover: s.poster || '', plot: s.plot || '', cast: s.cast_list || '',
    director: s.director || '', genre: s.genre || '', releaseDate: s.release_date ? String(s.release_date).slice(0, 10) : (s.year ? `${s.year}-01-01` : ''),
    last_modified: String(ts(s.last_episode_at || s.updated_at)), rating: s.rating != null ? String(s.rating) : '0', rating_5based: rating5(s.rating),
    backdrop_path: s.backdrop ? [s.backdrop] : [], youtube_trailer: '', tmdb: s.tmdb_id ? String(s.tmdb_id) : '', episode_run_time: '0',
    category_id: s.category_id != null ? String(s.category_id) : '0', category_ids: catIds(s),
  }));
}

async function seriesInfo(line, seriesId) {
  const allowed = new Set((await lineContent(line)).series);
  if (!allowed.has(Number(seriesId))) return {};
  const s = await one('SELECT * FROM series WHERE id=$1 AND enabled=true', [seriesId]);
  if (!s) return {};
  const eps = await many('SELECT * FROM episodes WHERE series_id=$1 ORDER BY season, episode', [seriesId]);
  const seasonsMap = new Map();
  const episodes = {};
  for (const e of eps) {
    if (!seasonsMap.has(e.season)) seasonsMap.set(e.season, 0);
    seasonsMap.set(e.season, seasonsMap.get(e.season) + 1);
    (episodes[String(e.season)] ||= []).push({
      id: String(e.id), episode_num: e.episode, title: e.title || `Episode ${e.episode}`, container_extension: e.container || 'mp4',
      info: { movie_image: e.still || s.poster || '', plot: e.plot || '', releasedate: e.air_date ? String(e.air_date).slice(0, 10) : '', rating: e.rating ?? 0,
              duration_secs: e.duration_secs || 0, duration: secsToHms(e.duration_secs), season: e.season, tmdb_id: s.tmdb_id || 0, video: [], audio: [], bitrate: 0 },
      subtitles: [],
      custom_sid: '', added: String(ts(e.added_at)), season: e.season, direct_source: e.direct_source && !countLaunches() ? e.source : '',
    });
  }
  const seasons = [...seasonsMap.entries()].map(([n, count]) => ({
    air_date: '', episode_count: count, id: n, name: `Season ${n}`, overview: '', season_number: n, cover: s.poster || '', cover_big: s.poster || '',
  }));
  return {
    seasons,
    info: {
      name: s.name, cover: s.poster || '', plot: s.plot || '', cast: s.cast_list || '', director: s.director || '', genre: s.genre || '',
      releaseDate: s.release_date ? String(s.release_date).slice(0, 10) : '', last_modified: String(ts(s.updated_at)),
      rating: s.rating != null ? String(s.rating) : '0', rating_5based: rating5(s.rating), backdrop_path: s.backdrop ? [s.backdrop] : [],
      tmdb: s.tmdb_id ? String(s.tmdb_id) : '', youtube_trailer: '', episode_run_time: '0', category_id: s.category_id != null ? String(s.category_id) : '0',
    },
    episodes,
  };
}

function secsToHms(secs) {
  if (!secs) return '00:00:00';
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

async function vodInfo(line, vodId) {
  const allowed = new Set((await lineContent(line)).movies);
  if (!allowed.has(Number(vodId))) return {};
  const m = await one('SELECT * FROM movies WHERE id=$1 AND enabled=true', [vodId]);
  if (!m) return {};
  return {
    info: {
      tmdb_id: m.tmdb_id || 0, name: m.name, o_name: m.tmdb_data?.original_title || m.name, cover_big: m.poster || '', movie_image: m.poster || '',
      releasedate: m.tmdb_data?.release_date || (m.year ? `${m.year}-01-01` : ''), youtube_trailer: m.trailer || '', director: m.director || '',
      actors: m.cast_list || '', cast: m.cast_list || '', description: m.plot || '', plot: m.plot || '', age: '', country: '', genre: m.genre || '',
      backdrop_path: m.backdrop ? [m.backdrop] : [], duration_secs: m.duration_secs || 0, duration: secsToHms(m.duration_secs),
      video: {}, audio: {}, bitrate: 0, rating: m.rating != null ? String(m.rating) : '0', rating_count_kinopoisk: 0, kinopoisk_url: '', mpaa_rating: '',
      episode_run_time: m.duration_secs ? String(Math.round(m.duration_secs / 60)) : '0', subtitles: [],
    },
    movie_data: {
      stream_id: m.id, name: m.name, added: String(ts(m.added_at)), category_id: m.category_id != null ? String(m.category_id) : '0',
      container_extension: m.container || 'mp4', custom_sid: '', direct_source: m.direct_source && !countLaunches() ? m.source : '',
    },
  };
}

async function shortEpg(line, streamId, limit = 4, full = false) {
  const s = await one('SELECT id, epg_channel_id, epg_source_id, epg_lang, tv_archive_duration, tv_archive_hours FROM streams WHERE id=$1', [streamId]);
  if (!s?.epg_channel_id) return { epg_listings: [] };
  const params = [s.epg_channel_id];
  let where = `channel_id = $1`;
  if (s.epg_source_id) { params.push(s.epg_source_id); where += ` AND source_id = $${params.length}`; }
  // langue préférée : si le XMLTV fournit plusieurs langues, ne garder que celle-ci (les programmes sans langue restent)
  if (s.epg_lang) { params.push(s.epg_lang); where += ` AND (lang IS NULL OR lang = $${params.length} OR NOT EXISTS (SELECT 1 FROM epg_programmes p2 WHERE p2.channel_id = epg_programmes.channel_id AND p2.lang = $${params.length} AND p2.start_at = epg_programmes.start_at))`; }
  const rows = full
    ? await many(`SELECT * FROM epg_programmes WHERE ${where} AND stop_at > now() - ($${params.length + 1} || ' hours')::interval AND start_at < now() + interval '7 days' ORDER BY start_at`, [...params, String(Math.max(24, Number(s.tv_archive_hours) || Number(s.tv_archive_duration) * 24 || 0))])
    : await many(`SELECT * FROM epg_programmes WHERE ${where} AND stop_at > now() ORDER BY start_at LIMIT ${Number(limit) || 4}`, params);
  const now = Date.now(); const archHours = Number(s.tv_archive_hours) || Number(s.tv_archive_duration) * 24 || 0;
  return {
    epg_listings: rows.map((p) => ({
      id: String(p.id), epg_id: String(p.source_id), title: b64(p.title), lang: p.lang || '', start: fmtDate(p.start_at), end: fmtDate(p.stop_at),
      description: b64(p.description), channel_id: p.channel_id, start_timestamp: String(ts(p.start_at)), stop_timestamp: String(ts(p.stop_at)),
      stream_id: String(streamId), now_playing: new Date(p.start_at).getTime() <= now && new Date(p.stop_at).getTime() > now ? 1 : 0,
      has_archive: archHours > 0 && new Date(p.stop_at).getTime() < now && new Date(p.start_at).getTime() > now - archHours * 3600e3 ? 1 : 0,
    })),
  };
}

// ---------- Routes ----------
export default async function playerApiRoutes(app) {
  const handler = async (req, reply) => {
    const q = { ...(req.query || {}), ...(req.body || {}) };
    const line = await findLine(q.username, q.password);
    if (!line) {
      await lineAuthFailed(req, q.username);
      return reply.code(401).send({ user_info: { auth: 0, status: 'Invalid' }, server_info: serverInfo(req) });
    }
    const access = await checkLineAccess(line, req);
    // 3.22.0 — ISP / ASN bloqué : plus aucune réponse de l'API (avant : seule la lecture était refusée, les listes restaient servies)
    if (!access.ok && access.reason === 'ISP blocked') return reply.code(403).send({ user_info: { auth: 0, status: 'Blocked', message: access.reason } });
    const action = q.action || '';
    if (!action) {
      const ui = await userInfo(line, req);
      if (!access.ok) ui.message = access.reason;
      return { user_info: ui, server_info: serverInfo(req) };
    }
    if (!access.ok && lineStatus(line) !== 'Active') return reply.code(403).send({ user_info: { auth: 0, status: lineStatus(line) } });
    // Cache des réponses lourdes, déjà sérialisées ET compressées (gzip) : une liste de chaînes/VOD ne dépend que du contenu de la
    // line (bouquets / package) et de la catégorie — des milliers d'apps qui rechargent leurs listes à 20 h partagent le même JSON.
    // Sans ce cache, chaque appel re-sérialisait et recompressait 100 Ko à 2 Mo (5-20 ms CPU chacun).
    // 3.14.2 — fiches film / série : le droit de la line est vérifié AVANT le cache. La fiche est rangée par numéro seulement : sans ce contrôle,
    // une line hors bouquet recevait la fiche gardée pour une autre (lien source compris), et sa propre réponse vide était servie à tous pendant 5 min.
    if (action === 'get_series_info' || action === 'get_vod_info') {
      const c = await lineContent(line);
      if (!(action === 'get_series_info' ? c.series.includes(Number(q.series_id)) : c.movies.includes(Number(q.vod_id)))) return {};
    }
    const cacheable = CACHE_TTL[action];
    if (cacheable && getSetting('api_response_cache', true) !== false) {
      const contentKey = ['get_live_streams', 'get_vod_streams', 'get_series'].includes(action) ? `${(line.bouquet_ids || []).slice().sort((a, b) => a - b).join(',')}|${line.package_id || ''}` : '';
      const idKey = action === 'get_series_info' ? String(q.series_id || '') : action === 'get_vod_info' ? String(q.vod_id || '') : '';
      const key = `papi:${action}:${crypto.createHash('sha1').update(`${contentKey}|${q.category_id || ''}|${idKey}`).digest('hex').slice(0, 20)}`;
      const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      const hit = await redis.getBuffer(key).catch(() => null);
      if (hit) {
        reply.header('Content-Type', 'application/json; charset=utf-8').header('X-Cache', 'HIT');
        if (acceptsGzip) return reply.header('Content-Encoding', 'gzip').send(hit);
        return reply.send(await gunzipAsync(hit));
      }
      const data = await dispatch(action, line, q, req, reply);
      if (reply.sent || data === undefined) return data;
      const gz = await gzipAsync(Buffer.from(JSON.stringify(data)), { level: 6 });
      if (!(data && typeof data === 'object' && !Array.isArray(data) && !Object.keys(data).length)) redis.set(key, gz, 'EX', cacheable).catch(() => {}); // une réponse vide n'est jamais gardée
      reply.header('Content-Type', 'application/json; charset=utf-8').header('X-Cache', 'MISS');
      if (acceptsGzip) return reply.header('Content-Encoding', 'gzip').send(gz);
      return reply.send(JSON.stringify(data));
    }
    return dispatch(action, line, q, req, reply);
  };
  const CACHE_TTL = { get_live_categories: 60, get_vod_categories: 60, get_series_categories: 60, get_live_streams: 60, get_vod_streams: 60, get_series: 60, get_series_info: 300, get_vod_info: 300 };
  const dispatch = async (action, line, q, req, reply) => {
    switch (action) {
      case 'get_live_categories': return cats(await catalog.liveCategories());
      case 'get_vod_categories': return cats(await catalog.movieCategories());
      case 'get_series_categories': return cats(await catalog.seriesCategories());
      case 'get_live_streams': return liveStreams(line, q.category_id);
      case 'get_vod_streams': return vodStreams(line, q.category_id);
      case 'get_series': return seriesList(line, q.category_id);
      case 'get_series_info': return seriesInfo(line, q.series_id);
      case 'get_vod_info': return vodInfo(line, q.vod_id);
      case 'get_wrapped': case 'get_stats': return lineStats(line.id, { year: q.year, month: q.month, top: Math.min(Number(q.top) || 10, 50) });
      case 'get_short_epg': return shortEpg(line, q.stream_id, q.limit);
      case 'get_simple_data_table': return shortEpg(line, q.stream_id, 0, true);
      case 'get_epg': return shortEpg(line, q.stream_id, 0, true);
      case 'get_account_info': case 'get_user_info': return { user_info: await userInfo(line, req), server_info: serverInfo(req) };
      case 'get_categories': return { live: cats(await catalog.liveCategories()), movie: cats(await catalog.movieCategories()), series: cats(await catalog.seriesCategories()) };
      case 'get_all': return { user_info: await userInfo(line, req), server_info: serverInfo(req), categories: { live: cats(await catalog.liveCategories()), movie: cats(await catalog.movieCategories()), series: cats(await catalog.seriesCategories()) }, live: await liveStreams(line), movie: await vodStreams(line), series: await seriesList(line) };
      default: return reply.code(400).send({ error: 'Unknown action' });
    }
  };
  app.get('/player_api.php', handler);
  app.post('/player_api.php', handler);
  app.get('/player_api', handler);

  // ---- panel_api.php : format Xtream Codes 1.x (legacy) : user_info + server_info + categories + available_channels ----
  const legacyHandler = async (req, reply) => {
    const q = { ...(req.query || {}), ...(req.body || {}) };
    if (q.action) return handler(req, reply);
    const line = await findLine(q.username, q.password);
    if (!line) { await lineAuthFailed(req, q.username); return reply.code(401).send({ user_info: { auth: 0, status: 'Invalid' }, server_info: serverInfo(req) }); }
    { const gb = globalBlock(req); if (!gb.ok) return reply.code(403).send({ user_info: { auth: 0, status: 'Blocked', message: gb.reason } }); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    const ui = await userInfo(line, req);
    const live = await liveStreams(line); const vod = await vodStreams(line);
    const available_channels = {};
    for (const s of live) available_channels[String(s.stream_id)] = { ...s, num: s.num, name: s.name, stream_type: 'live', type_name: 'Live Streams', stream_id: String(s.stream_id), stream_icon: s.stream_icon, epg_channel_id: s.epg_channel_id, added: s.added, category_name: '', category_id: s.category_id, series_no: null, live: '1', container_extension: null, custom_sid: s.custom_sid, tv_archive: s.tv_archive, direct_source: s.direct_source, tv_archive_duration: s.tv_archive_duration };
    for (const m of vod) available_channels[String(m.stream_id)] = { ...m, stream_type: 'movie', type_name: 'Movies', stream_id: String(m.stream_id), live: '0', series_no: null, category_name: '' };
    const catName = (rows) => Object.fromEntries(rows.map((c) => [String(c.id), c.name]));
    const lc = catName(await catalog.liveCategories()), mc = catName(await catalog.movieCategories());
    for (const c of Object.values(available_channels)) c.category_name = (c.stream_type === 'live' ? lc : mc)[c.category_id] || '';
    return { user_info: ui, server_info: serverInfo(req), categories: { live: cats(await catalog.liveCategories()), movie: cats(await catalog.movieCategories()), series: cats(await catalog.seriesCategories()) }, available_channels };
  };
  app.get('/panel_api.php', legacyHandler);
  app.post('/panel_api.php', legacyHandler);
  app.get('/enigma2.php', async (req, reply) => {
    // Enigma2 : renvoie la playlist M3U (compatible XC legacy)
    return reply.redirect(`/get.php?username=${encodeURIComponent(req.query.username || '')}&password=${encodeURIComponent(req.query.password || '')}&type=m3u_plus&output=ts`);
  });

  // ---- get.php : playlist M3U ----
  app.get('/get.php', async (req, reply) => {
    const q = req.query || {};
    const line = await findLine(q.username, q.password);
    if (!line) { await lineAuthFailed(req, q.username); return reply.code(401).send('Unauthorized'); }
    if (lineStatus(line) !== 'Active') return reply.code(403).send('#EXTM3U\n# ' + lineStatus(line));
    { const gb = globalBlock(req); if (!gb.ok) return reply.code(403).send('#EXTM3U\n# ' + gb.reason); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    let output = ['ts', 'm3u8', 'hls'].includes(q.output) ? (q.output === 'hls' ? 'm3u8' : q.output) : (line.allowed_outputs?.[0] || 'ts');
    output = resolveOutput(line, output) || output; // format demandé non autorisé sur la line : la playlist donne les liens du format autorisé
    if (line.is_restreamer && getSetting('restreamer_force_ts', true) !== false) output = 'ts'; // restreamers : liens .ts imposés
    const plus = q.type !== 'm3u';
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const base = `${proto}://${host}`;
    // 3.14.2 — la playlist était reconstruite en entier à chaque appel (catalogue + épisodes relus, des dizaines de milliers de lignes). Elle ne dépend
    // que des bouquets de la line, du format et du type : un gabarit est gardé 60 s (compressé, vidé avec le catalogue), seuls l'adresse et les identifiants y sont posés.
    const U = '\u0001U\u0001', P = '\u0001P\u0001', B = '\u0001B\u0001';
    const tplKey = `papi:m3u:${crypto.createHash('sha1').update(`${(line.bouquet_ids || []).join(',')}|${output}|${plus}|${countLaunches()}`).digest('hex').slice(0, 20)}`;
    let tpl = null; const hit = getSetting('api_response_cache', true) !== false ? await redis.getBuffer(tplKey).catch(() => null) : null;
    if (hit) tpl = (await gunzipAsync(hit)).toString();
    else {
        const content = await lineContent(line);
        const liveCats = Object.fromEntries((await catalog.liveCategories()).map((c) => [c.id, c.name]));
        const movieCats = Object.fromEntries((await catalog.movieCategories()).map((c) => [c.id, c.name]));
        const lines = [`#EXTM3U x-tvg-url="${B}/xmltv.php?username=${U}&password=${P}"`];
        for (const s of await orderedStreams(line)) {
          const attrs = plus ? ` tvg-id="${esc(s.epg_channel_id || '')}" tvg-name="${esc(s.name)}" tvg-logo="${esc(s.logo || '')}" group-title="${esc(liveCats[s.category_id] || 'Live')}"` : '';
          lines.push(`#EXTINF:-1${attrs}${plus && s.tv_archive_duration > 0 ? ` catchup="xc" catchup-days="${s.tv_archive_duration}"` : ''},${s.name}`);
          lines.push(`${B}/live/${U}/${P}/${s.id}.${output}`);
        }
        const allowedMovies = new Set(content.movies);
        for (const m of (await catalog.movies()).filter((m) => allowedMovies.has(m.id))) {
          const attrs = plus ? ` tvg-name="${esc(m.name)}" tvg-logo="${esc(m.poster || '')}" group-title="${esc(movieCats[m.category_id] || 'VOD')}"` : '';
          lines.push(`#EXTINF:-1${attrs},${m.name}`);
          lines.push(m.direct_source && !countLaunches() ? m.source : `${B}/movie/${U}/${P}/${m.id}.${m.container || 'mp4'}`);
        }
        const allowedSeries = new Set(content.series);
        if (allowedSeries.size) {
          const eps = await many(`SELECT e.*, s.name AS series_name, s.poster, s.category_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE s.enabled = true AND s.id = ANY($1) ORDER BY s.name, e.season, e.episode`, [[...allowedSeries]]);
          const seriesCats = Object.fromEntries((await catalog.seriesCategories()).map((c) => [c.id, c.name]));
          for (const e of eps) {
            const title = `${e.series_name} S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}${e.title ? ' - ' + e.title : ''}`;
            const attrs = plus ? ` tvg-name="${esc(title)}" tvg-logo="${esc(e.still || e.poster || '')}" group-title="${esc(seriesCats[e.category_id] || 'Series')}"` : '';
            lines.push(`#EXTINF:-1${attrs},${title}`);
            lines.push(e.direct_source && !countLaunches() ? e.source : `${B}/series/${U}/${P}/${e.id}.${e.container || 'mp4'}`);
          }
        }
      tpl = lines.join('\n') + '\n';
      gzipAsync(Buffer.from(tpl), { level: 1 }).then((gz) => redis.set(tplKey, gz, 'EX', 60)).catch(() => {});
    }
    reply.header('Content-Type', 'audio/x-mpegurl').header('Content-Disposition', `attachment; filename="${String(line.username).replace(/[^\w.-]/g, '_')}.m3u"`); // sécurité : pas de guillemet / caractère de contrôle dans l'en-tête
    return tpl.replaceAll(B, base).replaceAll(U, line.username).replaceAll(P, line.password);
  });

  // ---- xmltv.php : EPG complet des chaînes de la line ----
  app.get('/xmltv.php', async (req, reply) => {
    const q = req.query || {};
    const line = await findLine(q.username, q.password);
    if (!line) { await lineAuthFailed(req, q.username); return reply.code(401).send('Unauthorized'); }
    if (lineStatus(line) !== 'Active') return reply.code(403).send('Forbidden'); // 3.14.2 : line expirée, désactivée ou bannie = plus d'EPG
    { const gb = globalBlock(req); if (!gb.ok) return reply.code(403).send('Forbidden'); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    const allowed = new Set((await lineContent(line)).streams);
    const streams = (await catalog.streams()).filter((s) => allowed.has(s.id) && s.epg_channel_id);
    const channelIds = [...new Set(streams.map((s) => s.epg_channel_id))];
    reply.header('Content-Type', 'application/xml; charset=utf-8');
    if (!channelIds.length) return `<?xml version="1.0" encoding="UTF-8"?>\n<tv></tv>`;
    // 3.12.4 — l'EPG complet (plusieurs dizaines de Mo) était gardé en texte dans Redis et relu + re-décodé à chaque appel, ce qui figeait le worker
    // 1 à 2 s. Il est maintenant gardé compressé et envoyé tel quel. La clé dépend de la liste exacte des chaînes (l'ancienne ne dépendait
    // que de leur nombre : deux lines aux bouquets différents pouvaient recevoir le même EPG).
    const key = `xmltvz:${crypto.createHash('sha1').update([...channelIds].sort().join('|')).digest('hex').slice(0, 20)}`;
    const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const send = async (gz) => (acceptsGzip ? reply.header('Content-Encoding', 'gzip').send(gz) : reply.send(await gunzipAsync(gz)));
    const hit = await redis.getBuffer(key).catch(() => null);
    if (hit) return send(hit);
    const build = async () => {
      const out = [`<?xml version="1.0" encoding="UTF-8"?>`, `<tv generator-info-name="NetCast">`];
      for (const s of streams) out.push(`<channel id="${escXml(s.epg_channel_id)}"><display-name>${escXml(s.name)}</display-name>${s.logo ? `<icon src="${escXml(s.logo)}"/>` : ''}</channel>`);
      // 3.16.0 — programmes passés : sur la durée de catch-up de chaque chaîne (12 h au minimum), au lieu de 12 h pour toutes
      const past = new Map(); for (const s of streams) past.set(s.epg_channel_id, Math.max(past.get(s.epg_channel_id) || 12, archiveHours(s)));
      const progs = await many(`SELECT p.channel_id, p.start_at, p.stop_at, p.title, p.description, p.lang, p.category FROM epg_programmes p JOIN unnest($1::text[], $2::int[]) AS c(channel_id, hours) ON c.channel_id = p.channel_id WHERE p.stop_at > now() - (c.hours * interval '1 hour') AND p.start_at < now() + interval '7 days' ORDER BY p.channel_id, p.start_at`, [[...past.keys()], [...past.values()]]);
      let n = 0;
      for (const p of progs) {
        if (++n % 5000 === 0) await new Promise(setImmediate); // rend la main aux autres requêtes pendant la construction
        out.push(`<programme start="${xmltvTime(p.start_at)}" stop="${xmltvTime(p.stop_at)}" channel="${escXml(p.channel_id)}"><title${p.lang ? ` lang="${p.lang}"` : ''}>${escXml(p.title)}</title>${p.description ? `<desc>${escXml(p.description)}</desc>` : ''}${p.category ? `<category>${escXml(p.category)}</category>` : ''}</programme>`);
      }
      out.push('</tv>');
      const gz = await gzipAsync(Buffer.from(out.join('\n')), { level: 6 });
      redis.set(key, gz, 'EX', 600).catch(() => {});
      return gz;
    };
    let building = xmltvBuilding.get(key);
    if (!building) { building = build().finally(() => xmltvBuilding.delete(key)); xmltvBuilding.set(key, building); }
    return send(await building);
  });
}

const esc = (s) => String(s ?? '').replace(/"/g, "'").replace(/[\r\n]/g, ' ');
const escXml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function xmltvTime(d) {
  const x = new Date(d);
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${x.getUTCFullYear()}${p(x.getUTCMonth() + 1)}${p(x.getUTCDate())}${p(x.getUTCHours())}${p(x.getUTCMinutes())}${p(x.getUTCSeconds())} +0000`;
}
