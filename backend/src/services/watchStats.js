// Statistiques de visionnage par line (v1.8) : temps regardé (live, VOD relayée), lancements (VOD direct source),
// répartition horaire et journalière. Cumuls compacts par mois -> indépendants de la rétention des logs.
// Le temps est crédité par tranches : toutes les 5 min pour les connexions actives (main) + le reliquat à la fermeture.
import crypto from 'node:crypto';
import { query, many, one } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { config } from '../config.js';

const LASTRUN = 'stats:lastrun';
const TICK_MS = 5 * 60_000;
const enabled = () => getSetting('watch_stats_enabled', true) !== false;
const monthOf = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-01`; };
const dayOf = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };

/** série d'un épisode (cache mémoire) */
const epCache = new Map();
async function seriesOfEpisode(epId) {
  if (epCache.has(epId)) return epCache.get(epId);
  const r = await one('SELECT series_id FROM episodes WHERE id=$1', [epId]).catch(() => null);
  const sid = r?.series_id || null; epCache.set(epId, sid); if (epCache.size > 5000) epCache.clear();
  return sid;
}
/** lines restreamer : exclues des statistiques (elles fausseraient tout) — cache 5 min */
const restreamCache = new Map();
async function isRestreamer(lineId) {
  const c = restreamCache.get(lineId); if (c && c.at > Date.now() - 300_000) return c.v;
  const r = await one('SELECT is_restreamer FROM lines WHERE id=$1', [lineId]).catch(() => null);
  const v = !!r?.is_restreamer; restreamCache.set(lineId, { v, at: Date.now() }); if (restreamCache.size > 20000) restreamCache.clear();
  return v;
}
async function normalize(type, id) {
  id = Number(id); if (!id) return null;
  if (type === 'live') return { kind: 'live', item: id };
  if (type === 'movie') return { kind: 'movie', item: id };
  if (type === 'series') { const sid = await seriesOfEpisode(id); return sid ? { kind: 'series', item: sid } : null; }
  return null;
}

/** Écrit un lot de crédits : [{ line_id, kind, item, seconds, launches, at }] en 3 requêtes groupées */
async function flush(credits) {
  const rows = credits.filter((c) => c && c.line_id && (c.seconds > 0 || c.launches > 0));
  if (!rows.length) return;
  const agg = new Map(), hours = new Map(), days = new Map();
  for (const c of rows) {
    const at = c.at || Date.now(); const m = monthOf(at), d = dayOf(at), h = new Date(at).getHours();
    const k = `${c.line_id}|${c.kind}|${c.item}|${m}`; const a = agg.get(k) || { line_id: c.line_id, kind: c.kind, item: c.item, month: m, seconds: 0, launches: 0 };
    a.seconds += c.seconds || 0; a.launches += c.launches || 0; agg.set(k, a);
    if (c.seconds > 0) { const hk = `${c.line_id}|${m}|${h}`; hours.set(hk, (hours.get(hk) || 0) + c.seconds); }
    const dk = `${c.line_id}|${d}`; const dv = days.get(dk) || { seconds: 0, launches: 0 }; dv.seconds += c.seconds || 0; dv.launches += c.launches || 0; days.set(dk, dv);
  }
  const p1 = [], v1 = [];
  for (const a of agg.values()) { p1.push(a.line_id, a.kind, a.item, a.month, Math.round(a.seconds), a.launches); v1.push(`($${p1.length - 5}::int,$${p1.length - 4}::varchar,$${p1.length - 3}::int,$${p1.length - 2}::date,$${p1.length - 1}::bigint,$${p1.length}::int)`); }
  await query(`INSERT INTO line_watch_stats (line_id, kind, item_id, month, seconds, launches, last_at) SELECT v.*, now() FROM (VALUES ${v1.join(',')}) AS v(line_id, kind, item_id, month, seconds, launches)
               WHERE EXISTS (SELECT 1 FROM lines l WHERE l.id = v.line_id)
               ON CONFLICT (line_id, kind, item_id, month) DO UPDATE SET seconds = line_watch_stats.seconds + EXCLUDED.seconds, launches = line_watch_stats.launches + EXCLUDED.launches, last_at = now()`, p1);
  if (hours.size) {
    const p = [], v = [];
    for (const [k, sec] of hours) { const [l, m, h] = k.split('|'); p.push(Number(l), m, Number(h), Math.round(sec)); v.push(`($${p.length - 3}::int,$${p.length - 2}::date,$${p.length - 1}::smallint,$${p.length}::bigint)`); }
    await query(`INSERT INTO line_watch_hours (line_id, month, hour, seconds) SELECT * FROM (VALUES ${v.join(',')}) AS v(line_id, month, hour, seconds) WHERE EXISTS (SELECT 1 FROM lines l WHERE l.id = v.line_id)
                 ON CONFLICT (line_id, month, hour) DO UPDATE SET seconds = line_watch_hours.seconds + EXCLUDED.seconds`, p);
  }
  if (days.size) {
    const p = [], v = [];
    for (const [k, dv] of days) { const [l, d] = k.split('|'); p.push(Number(l), d, Math.round(dv.seconds), dv.launches); v.push(`($${p.length - 3}::int,$${p.length - 2}::date,$${p.length - 1}::bigint,$${p.length}::int)`); }
    await query(`INSERT INTO line_watch_days (line_id, day, seconds, launches) SELECT * FROM (VALUES ${v.join(',')}) AS v(line_id, day, seconds, launches) WHERE EXISTS (SELECT 1 FROM lines l WHERE l.id = v.line_id)
                 ON CONFLICT (line_id, day) DO UPDATE SET seconds = line_watch_days.seconds + EXCLUDED.seconds, launches = line_watch_days.launches + EXCLUDED.launches`, p);
  }
}

/** Secondes à créditer pour une connexion depuis le dernier passage (ou son début) */
async function sliceSeconds(startedMs, nowMs) {
  const last = Number(await redis.get(LASTRUN).catch(() => 0)) || 0;
  const from = Math.max(Number(startedMs) || nowMs, last);
  return Math.max(0, Math.min((nowMs - from) / 1000, 24 * 3600));
}

/** Fermeture d'une connexion : crédite le reliquat depuis le dernier tick (appelé par endConnection, sur tous les serveurs) */
export async function creditConnectionEnd(h) {
  if (!enabled() || !h?.line_id) return;
  try {
    if (await isRestreamer(Number(h.line_id))) return;
    const n = await normalize(h.type, h.id); if (!n) return;
    const sec = await sliceSeconds(Number(h.started), Date.now());
    if (sec >= 1) await flush([{ line_id: Number(h.line_id), kind: n.kind, item: n.item, seconds: sec, at: Date.now() }]);
  } catch { /* stats best-effort */ }
}

/**
 * Lancement d'un film / épisode (direct source ou relayé) — un seul par line + contenu tant que la lecture continue.
 * Fenêtre glissante de 4 h (3.9.5) : chaque requête du lecteur (plage Range, reprise, avance rapide, reconnexion) la prolonge.
 * Avant : fenêtre fixe de 10 min, donc un film de 2 h comptait jusqu'à 12 lancements.
 */
export const LAUNCH_WINDOW_S = 4 * 3600;
export async function countLaunch(lineId, type, id) {
  if (!enabled() || !lineId) return;
  try {
    if (await isRestreamer(Number(lineId))) return;
    const n = await normalize(type, id); if (!n) return;
    const key = `launch:${lineId}:${type}:${id}`;
    const fresh = await redis.set(key, '1', 'EX', LAUNCH_WINDOW_S, 'NX');
    if (fresh !== 'OK') { await redis.expire(key, LAUNCH_WINDOW_S); return; }
    await flush([{ line_id: Number(lineId), kind: n.kind, item: n.item, seconds: 0, launches: 1, at: Date.now() }]);
  } catch { /* ignore */ }
}

/** Tick 5 min (main uniquement) : crédite toutes les connexions actives de tous les serveurs */
async function tick() {
  if (!enabled()) { await redis.set(LASTRUN, String(Date.now())); return; }
  const now = Date.now();
  const ids = await redis.smembers('conns:all');
  const credits = [];
  const pipe = redis.pipeline(); for (const c of ids) pipe.hgetall(`conn:${c}`);
  const res = await pipe.exec();
  for (const [, h] of res) {
    if (!h?.line_id || !h.type) continue;
    if (await isRestreamer(Number(h.line_id))) continue;
    const n = await normalize(h.type, h.id); if (!n) continue;
    const sec = await sliceSeconds(Number(h.started), now);
    if (sec >= 1) credits.push({ line_id: Number(h.line_id), kind: n.kind, item: n.item, seconds: sec, at: now });
  }
  await flush(credits);
  await redis.set(LASTRUN, String(now));
}
export function startWatchStats() {
  if (config.isEdge) return;
  redis.set(LASTRUN, String(Date.now()), 'NX').catch(() => {});
  setInterval(() => tick().catch((e) => console.error('[stats]', e.message)), TICK_MS).unref();
}

// ------------------------------------------------------------------ lecture
const y0 = (year) => `${year}-01-01`, y1 = (year) => `${year + 1}-01-01`;
const fmtRange = (year, month) => month ? [`${year}-${String(month).padStart(2, '0')}-01`, month === 12 ? y1(year) : `${year}-${String(month + 1).padStart(2, '0')}-01`] : [y0(year), y1(year)];

/** Statistiques d'une line sur une année (ou un mois) — base du « Bilan » */
export async function lineStats(lineId, { year, month = null, top = 10 } = {}) {
  year = Number(year) || new Date().getFullYear();
  const [from, to] = fmtRange(year, month ? Number(month) : null);
  const P = [lineId, from, to];
  const totals = await many(`SELECT kind, SUM(seconds)::bigint AS seconds, SUM(launches)::int AS launches, COUNT(DISTINCT item_id)::int AS items FROM line_watch_stats WHERE line_id=$1 AND month >= $2 AND month < $3 GROUP BY kind`, P);
  const t = Object.fromEntries(totals.map((r) => [r.kind, { seconds: Number(r.seconds), launches: r.launches, items: r.items }]));
  const channels = await many(`SELECT w.item_id AS id, s.name, s.logo, SUM(w.seconds)::bigint AS seconds, c.name AS category FROM line_watch_stats w LEFT JOIN streams s ON s.id=w.item_id LEFT JOIN categories c ON c.id=s.category_id
                               WHERE w.line_id=$1 AND w.kind='live' AND w.month >= $2 AND w.month < $3 GROUP BY 1,2,3,5 HAVING SUM(w.seconds) > 0 ORDER BY 4 DESC LIMIT ${Number(top)}`, P);
  const categories = await many(`SELECT COALESCE(c.name, 'Sans catégorie') AS name, SUM(w.seconds)::bigint AS seconds FROM line_watch_stats w LEFT JOIN streams s ON s.id=w.item_id LEFT JOIN categories c ON c.id=s.category_id
                               WHERE w.line_id=$1 AND w.kind='live' AND w.month >= $2 AND w.month < $3 GROUP BY 1 HAVING SUM(w.seconds) > 0 ORDER BY 2 DESC LIMIT 5`, P);
  const movies = await many(`SELECT w.item_id AS id, m.name, m.poster, m.year, SUM(w.launches)::int AS launches, SUM(w.seconds)::bigint AS seconds, MAX(w.last_at) AS last_at FROM line_watch_stats w LEFT JOIN movies m ON m.id=w.item_id
                             WHERE w.line_id=$1 AND w.kind='movie' AND w.month >= $2 AND w.month < $3 GROUP BY 1,2,3,4 ORDER BY 5 DESC, 6 DESC LIMIT ${Number(top)}`, P);
  const series = await many(`SELECT w.item_id AS id, s.name, s.poster, SUM(w.launches)::int AS launches, SUM(w.seconds)::bigint AS seconds, MAX(w.last_at) AS last_at FROM line_watch_stats w LEFT JOIN series s ON s.id=w.item_id
                             WHERE w.line_id=$1 AND w.kind='series' AND w.month >= $2 AND w.month < $3 GROUP BY 1,2,3 ORDER BY 4 DESC, 5 DESC LIMIT ${Number(top)}`, P);
  const hours = await many(`SELECT hour, SUM(seconds)::bigint AS seconds FROM line_watch_hours WHERE line_id=$1 AND month >= $2 AND month < $3 GROUP BY hour ORDER BY hour`, P);
  const days = await many(`SELECT day, seconds, launches FROM line_watch_days WHERE line_id=$1 AND day >= $2 AND day < $3 ORDER BY day`, P);
  const months = await many(`SELECT month, SUM(seconds)::bigint AS seconds, SUM(launches)::int AS launches FROM line_watch_stats WHERE line_id=$1 AND month >= $2 AND month < $3 GROUP BY month ORDER BY month`, P);
  const hourArr = Array.from({ length: 24 }, (_, h) => Number(hours.find((x) => x.hour === h)?.seconds || 0));
  const weekday = [0, 0, 0, 0, 0, 0, 0];
  let bestDay = null;
  for (const d of days) { const dt = new Date(d.day); weekday[dt.getDay()] += Number(d.seconds); if (!bestDay || Number(d.seconds) > Number(bestDay.seconds)) bestDay = d; }
  const liveSec = t.live?.seconds || 0, vodSec = (t.movie?.seconds || 0) + (t.series?.seconds || 0);
  const totalSec = liveSec + vodSec;
  const peakHour = hourArr.indexOf(Math.max(...hourArr));
  // comparaison avec les autres lines (rang par temps total sur la période)
  const rank = await one(`WITH tot AS (SELECT w.line_id, SUM(w.seconds) AS s FROM line_watch_stats w JOIN lines l ON l.id = w.line_id AND NOT l.is_restreamer WHERE w.month >= $2 AND w.month < $3 GROUP BY w.line_id)
                          SELECT (SELECT COUNT(*) FROM tot) AS lines, (SELECT COUNT(*) FROM tot WHERE s > (SELECT COALESCE(s, 0) FROM tot WHERE line_id=$1)) + 1 AS rank, (SELECT AVG(s) FROM tot) AS avg`, P);
  return {
    year, month, from, to,
    total_seconds: totalSec, live_seconds: liveSec, vod_seconds: vodSec,
    channels_watched: t.live?.items || 0, movies_launched: t.movie?.launches || 0, movies_distinct: t.movie?.items || 0, series_launched: t.series?.launches || 0, series_distinct: t.series?.items || 0,
    top_channels: channels.map((c) => ({ ...c, seconds: Number(c.seconds) })), top_categories: categories.map((c) => ({ ...c, seconds: Number(c.seconds) })),
    top_movies: movies.map((m) => ({ ...m, seconds: Number(m.seconds) })), top_series: series.map((s) => ({ ...s, seconds: Number(s.seconds) })),
    hours: hourArr, peak_hour: totalSec ? peakHour : null, weekday,
    active_days: days.length, best_day: bestDay ? { day: bestDay.day, seconds: Number(bestDay.seconds) } : null,
    months: months.map((m) => ({ month: m.month, seconds: Number(m.seconds), launches: m.launches })),
    first_day: days[0]?.day || null, last_day: days[days.length - 1]?.day || null,
    // le nombre total d'abonnés n'est jamais transmis (3.10.0) : seulement la position, et « ranked » = au moins deux abonnés classés
    rank: rank ? { position: Number(rank.rank), ranked: Number(rank.lines) > 1, avg_seconds: Math.round(Number(rank.avg) || 0) } : null,
  };
}

/** Audience globale (ou d'un revendeur) : top chaînes / films / séries / lines sur une période */
export async function audienceStats({ year, month = null, ownerIds = null, top = 20 } = {}) {
  year = Number(year) || new Date().getFullYear();
  const [from, to] = fmtRange(year, month ? Number(month) : null);
  const P = [from, to]; let scope = '';
  if (ownerIds?.length) { P.push(ownerIds.map(Number)); scope = ` AND w.line_id IN (SELECT id FROM lines WHERE owner_id = ANY($3))`; }
  const base = `FROM line_watch_stats w WHERE w.month >= $1 AND w.month < $2${scope} AND w.line_id NOT IN (SELECT id FROM lines WHERE is_restreamer)`;
  const totals = await one(`SELECT COALESCE(SUM(seconds),0)::bigint AS seconds, COALESCE(SUM(launches),0)::int AS launches, COUNT(DISTINCT line_id)::int AS lines ${base}`, P);
  const channels = await many(`SELECT w.item_id AS id, s.name, s.logo, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.line_id)::int AS viewers ${base} AND w.kind='live' GROUP BY 1,2,3 HAVING SUM(w.seconds) > 0 ORDER BY 4 DESC LIMIT ${Number(top)}`.replace('FROM line_watch_stats w', 'FROM line_watch_stats w LEFT JOIN streams s ON s.id=w.item_id'), P);
  const movies = await many(`SELECT w.item_id AS id, m.name, m.poster, SUM(w.launches)::int AS launches, COUNT(DISTINCT w.line_id)::int AS viewers ${base} AND w.kind='movie' GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT ${Number(top)}`.replace('FROM line_watch_stats w', 'FROM line_watch_stats w LEFT JOIN movies m ON m.id=w.item_id'), P);
  const series = await many(`SELECT w.item_id AS id, s.name, s.poster, SUM(w.launches)::int AS launches, COUNT(DISTINCT w.line_id)::int AS viewers ${base} AND w.kind='series' GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT ${Number(top)}`.replace('FROM line_watch_stats w', 'FROM line_watch_stats w LEFT JOIN series s ON s.id=w.item_id'), P);
  const lines = await many(`SELECT w.line_id AS id, l.username, u.username AS owner, SUM(w.seconds)::bigint AS seconds, SUM(w.launches)::int AS launches ${base} GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT ${Number(top)}`.replace('FROM line_watch_stats w', 'FROM line_watch_stats w JOIN lines l ON l.id=w.line_id LEFT JOIN users u ON u.id=l.owner_id'), P);
  const hours = await many(`SELECT hour, SUM(seconds)::bigint AS seconds FROM line_watch_hours w WHERE w.month >= $1 AND w.month < $2${scope} AND w.line_id NOT IN (SELECT id FROM lines WHERE is_restreamer) GROUP BY hour ORDER BY hour`, P);
  const months = await many(`SELECT month, SUM(seconds)::bigint AS seconds, SUM(launches)::int AS launches, COUNT(DISTINCT line_id)::int AS lines ${base} GROUP BY month ORDER BY month`, P);
  const num = (rows) => rows.map((r) => ({ ...r, seconds: r.seconds != null ? Number(r.seconds) : undefined }));
  return { year, month, from, to, total_seconds: Number(totals.seconds), total_launches: totals.launches, active_lines: totals.lines,
    top_channels: num(channels), top_movies: movies, top_series: series, top_lines: num(lines),
    hours: Array.from({ length: 24 }, (_, h) => Number(hours.find((x) => x.hour === h)?.seconds || 0)), months: num(months) };
}

/** Bilan général (tous abonnés, restreamers exclus) : chaînes / film / série les plus regardés, heures cumulées — pour la page Bilan */
export async function globalHighlights(year) {
  const a = await audienceStats({ year, top: 5 });
  return { total_seconds: a.total_seconds, active_lines: a.active_lines, total_launches: a.total_launches, top_channels: a.top_channels.slice(0, 5), top_movie: a.top_movies[0] || null, top_series: a.top_series[0] || null, top_movies: a.top_movies.slice(0, 3), top_series_list: a.top_series.slice(0, 3), peak_hour: a.total_seconds ? a.hours.indexOf(Math.max(...a.hours)) : null };
}
/** Remise à zéro : toutes les lines, un revendeur, ou une line ; optionnellement une seule année */
export async function resetStats({ lineId = null, ownerIds = null, year = null } = {}) {
  const params = []; const where = [];
  if (lineId) { params.push(Number(lineId)); where.push(`line_id = $${params.length}`); }
  else if (ownerIds?.length) { params.push(ownerIds.map(Number)); where.push(`line_id IN (SELECT id FROM lines WHERE owner_id = ANY($${params.length}))`); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const y = year ? Number(year) : null;
  const yw = (col) => y ? `${w ? w + ' AND' : 'WHERE'} ${col} >= '${y}-01-01' AND ${col} < '${y + 1}-01-01'` : w;
  const r1 = await query(`DELETE FROM line_watch_stats ${yw('month')}`, params);
  await query(`DELETE FROM line_watch_hours ${yw('month')}`, params);
  await query(`DELETE FROM line_watch_days ${yw('day')}`, params);
  return { deleted: r1.rowCount };
}

// ------------------------------------------------------------------ lien public « Bilan »
export async function createWrappedToken(lineId, { year, days } = {}) {
  const token = crypto.randomBytes(18).toString('base64url');
  const ttl = Math.max(1, Number(days || getSetting('wrapped_link_days', 60)) || 60) * 86400;
  await redis.set(`wrapped:${token}`, JSON.stringify({ line_id: Number(lineId), year: Number(year) || new Date().getFullYear() }), 'EX', ttl);
  return { token, expires_in_days: Math.round(ttl / 86400) };
}
export async function readWrappedToken(token) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(String(token || ''))) return null;
  const raw = await redis.get(`wrapped:${token}`); if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
