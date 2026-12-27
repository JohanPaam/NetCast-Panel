// Pages « Audience » (v2.4) : endpoints agrégés par période / périmètre revendeur, cache Redis 60 s.
// Sources : line_watch_days (précis au jour), line_watch_stats (cumuls par mois et par contenu), line_watch_hours,
// line_activity (sessions, pays, user-agent — soumis à la rétention), lines, client_requests, connexions Redis (temps réel).
import crypto from 'node:crypto';
import { many, one } from '../db/pool.js';
import { rollupPending } from '../services/activityRollup.js';
import { redis } from '../lib/redis.js';
import { allConnections } from '../services/lineAuth.js';
import { ROLE_LEVEL } from '../plugins/auth.js';

const CACHE_TTL = 60;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monthStart = (d) => new Date(d.getFullYear(), d.getMonth(), 1);

/** Période demandée : from/to (ISO, `to` exclusif ; une date seule = début de journée), ou year[/month]. Défaut : 30 derniers jours. */
export function parsePeriod(q = {}) {
  let from, to;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (q.from || q.to) {
    from = q.from ? new Date(q.from) : addDays(today, -29);
    to = q.to ? new Date(q.to) : addDays(today, 1);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.to))) to = addDays(new Date(q.to), 1); // date seule → fin de journée incluse
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw Object.assign(new Error('Période invalide'), { statusCode: 400 });
  } else if (q.year) {
    const y = Number(q.year), m = Number(q.month) || 0;
    if (!y || y < 2000 || y > 2100) throw Object.assign(new Error('Année invalide'), { statusCode: 400 });
    from = m ? new Date(y, m - 1, 1) : new Date(y, 0, 1);
    to = m ? new Date(y, m, 1) : new Date(y + 1, 0, 1);
  } else { from = addDays(today, -29); to = addDays(today, 1); }
  if (to <= from) throw Object.assign(new Error('Période invalide'), { statusCode: 400 });
  const spanMs = to - from;
  const maxDays = 3 * 366;
  if (spanMs > maxDays * 86400e3) throw Object.assign(new Error('Période trop longue (3 ans max)'), { statusCode: 400 });
  const days = Math.max(1, Math.round(spanMs / 86400e3));
  const prevFrom = new Date(from - spanMs);
  // bornes pour les tables mensuelles (line_watch_stats / line_watch_hours) : mois couverts, même partiellement, par la période
  const lastMonth = monthStart(addDays(to, -1));
  return { from, to, prevFrom, prevTo: from, days, monthFrom: monthStart(from), monthToExcl: new Date(lastMonth.getFullYear(), lastMonth.getMonth() + 1, 1) };
}

/** Périmètre : admin → tout (ou owner_id demandé) ; revendeur → lui et sa descendance */
async function scopeOf(app, req) {
  const isAdmin = ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin;
  if (isAdmin) return { isAdmin, ownerIds: req.query.owner_id ? [Number(req.query.owner_id)].filter(Boolean) : null };
  return { isAdmin, ownerIds: await app.scopeUserIds(req) };
}

/** Clause de périmètre pour une colonne line_id : ' AND x.line_id IN (…)' (restreamers exclus des stats de visionnage) */
function lineScope(P, ownerIds, col = 'w.line_id', { excludeRestream = true } = {}) {
  let sql = excludeRestream ? ` AND ${col} NOT IN (SELECT id FROM lines WHERE is_restreamer)` : '';
  if (ownerIds?.length) { P.push(ownerIds.map(Number)); sql += ` AND ${col} IN (SELECT id FROM lines WHERE owner_id = ANY($${P.length}))`; }
  return sql;
}
function ownerScope(P, ownerIds, col = 'owner_id') {
  if (!ownerIds?.length) return '';
  P.push(ownerIds.map(Number)); return ` AND ${col} = ANY($${P.length})`;
}
const num = (v) => (v == null ? 0 : Number(v));
const pct = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : cur > 0 ? null : 0);
const lim = (q, def = 20, max = 100) => Math.min(Math.max(Number(q.top) || def, 1), max);

/** Famille d'appareil depuis un user-agent */
export function deviceFamily(ua) {
  const u = String(ua || '').toLowerCase();
  if (!u) return 'unknown';
  if (u.includes('smarters') || u.includes('iptvsmarters')) return 'smarters';
  if (u.includes('tivimate')) return 'tivimate';
  if (u.includes('kodi') || u.includes('xbmc')) return 'kodi';
  if (u.includes('vlc') || u.includes('libvlc')) return 'vlc';
  if (u.includes('mag') && (u.includes('stb') || u.includes('mag2') || u.includes('mag3') || u.includes('mag4'))) return 'stb';
  if (u.includes('ott navigator') || u.includes('ottnavigator')) return 'ott';
  if (u.includes('xciptv') || u.includes('xc iptv')) return 'xciptv';
  if (u.includes('gse')) return 'gse';
  if (u.includes('perfect player')) return 'perfect';
  if (u.includes('exoplayer') || u.includes('dalvik') || u.includes('android')) return 'android';
  if (u.includes('iphone') || u.includes('ipad') || u.includes('ios') || u.includes('apple') || u.includes('avplayer') || u.includes('cfnetwork')) return 'ios';
  if (u.includes('mozilla') || u.includes('hls.js') || u.includes('webplayer') || u.includes('chrome') || u.includes('safari') || u.includes('firefox')) return 'web';
  if (u.includes('lavf') || u.includes('ffmpeg') || u.includes('curl') || u.includes('wget') || u.includes('python') || u.includes('okhttp') || u.includes('go-http')) return 'script';
  return 'other';
}

/** Lecture / écriture du cache Redis (60 s) par endpoint + paramètres + périmètre */
async function cached(name, parts, fn) {
  const key = `stats:page:${name}:${crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex')}`;
  const hit = await redis.get(key).catch(() => null);
  if (hit) { try { return JSON.parse(hit); } catch { /* recalcul */ } }
  const data = await fn();
  redis.set(key, JSON.stringify(data), 'EX', CACHE_TTL).catch(() => {});
  return data;
}

/** Totaux d'une sous-période (jours précis + sessions + lines / demandes) */
async function totalsBetween(from, to, ownerIds) {
  const P = [from, to];
  const days = await one(`SELECT COALESCE(SUM(seconds),0)::bigint AS seconds, COALESCE(SUM(launches),0)::int AS launches, COUNT(DISTINCT line_id)::int AS lines, COUNT(DISTINCT day)::int AS active_days
                          FROM line_watch_days w WHERE w.day >= $1 AND w.day < $2${lineScope(P, ownerIds)}`, P);
  const P2 = [ymd(from), ymd(to)];
  // sessions / IP : résumés journaliers (activity_daily, services/activityRollup.js) — plus de lecture de la table brute
  const sess = await one(`SELECT COALESCE(SUM(sessions),0)::int AS sessions, COALESCE(SUM(sessions) FILTER (WHERE stream_type='movie'),0)::int AS movie_sessions, COALESCE(SUM(sessions) FILTER (WHERE stream_type='series'),0)::int AS series_sessions,
                                 COALESCE(SUM(sessions) FILTER (WHERE stream_type='live'),0)::int AS live_sessions, COUNT(DISTINCT ip)::int AS ips, 0::bigint AS bytes
                          FROM activity_daily a WHERE a.day >= $1 AND a.day < $2${lineScope(P2, ownerIds, 'a.line_id')}`, P2);
  const P3 = [from, to];
  const own = ownerScope(P3, ownerIds);
  const lines = await one(`SELECT COUNT(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::int AS new_lines, COUNT(*) FILTER (WHERE exp_date >= $1 AND exp_date < $2)::int AS expired_lines,
                                  COUNT(*) FILTER (WHERE is_trial AND created_at >= $1 AND created_at < $2)::int AS new_trials FROM lines WHERE true${own}`, P3);
  const P4 = [from, to];
  const reqs = await one(`SELECT COUNT(*)::int AS requests FROM client_requests WHERE created_at >= $1 AND created_at < $2${ownerScope(P4, ownerIds)}`, P4);
  return { seconds: num(days.seconds), launches: days.launches, lines: days.lines, active_days: days.active_days, sessions: sess.sessions, live_sessions: sess.live_sessions, movie_sessions: sess.movie_sessions, series_sessions: sess.series_sessions, ips: sess.ips, bytes: num(sess.bytes),
    new_lines: lines.new_lines, expired_lines: lines.expired_lines, new_trials: lines.new_trials, requests: reqs.requests };
}

export default async function statsPages(app) {
  const auth = app.authenticate;
  /** Prépare période + périmètre, exécute `fn` sous cache */
  const PERM = { channels: 'stats_channels', vod: 'stats_vod', lines: 'stats_lines' }; // 3.25 — sous-droits des revendeurs
  const handler = (name, fn) => async (req, reply) => {
    if (PERM[name] && !app.hasPermission(req, PERM[name])) return reply.code(403).send({ error: 'Permission refusée' });
    const p = parsePeriod(req.query);
    const sc = await scopeOf(app, req);
    const top = lim(req.query);
    const data = await cached(name, [ymd(p.from), ymd(p.to), sc.ownerIds, top, req.query.extra || '', sc.isAdmin ? 'a' : 'r'], () => fn({ ...p, ...sc, top, q: req.query }));
    // building = jours de la période dont le résumé n'est pas encore calculé (premier remplissage après la mise à jour)
    return { period: { from: ymd(p.from), to: ymd(p.to), days: p.days, prev_from: ymd(p.prevFrom), prev_to: ymd(p.prevTo) }, building: await rollupPending(ymd(p.from), ymd(p.to)).catch(() => 0), ...data };
  };

  // ---------------------------------------------------------------- Vue d'ensemble
  app.get('/overview', { preHandler: auth }, handler('overview', async ({ from, to, prevFrom, prevTo, ownerIds, monthFrom, monthToExcl }) => {
    const cur = await totalsBetween(from, to, ownerIds);
    const prev = await totalsBetween(prevFrom, prevTo, ownerIds);
    const P = [from, to];
    const byDay = await many(`SELECT day, SUM(seconds)::bigint AS seconds, SUM(launches)::int AS launches, COUNT(DISTINCT line_id)::int AS lines FROM line_watch_days w WHERE w.day >= $1 AND w.day < $2${lineScope(P, ownerIds)} GROUP BY day ORDER BY day`, P);
    const P2 = [ymd(from), ymd(to)];
    const sessDay = await many(`SELECT day, SUM(sessions)::int AS sessions, COUNT(DISTINCT ip)::int AS ips FROM activity_daily a WHERE a.day >= $1 AND a.day < $2${lineScope(P2, ownerIds, 'a.line_id')} GROUP BY 1`, P2);
    const sm = new Map(sessDay.map((r) => [ymd(new Date(r.day)), r]));
    const dm = new Map(byDay.map((r) => [ymd(new Date(r.day)), r]));
    const series = [];
    for (let d = new Date(from); d < to; d = addDays(d, 1)) { const k = ymd(d); const a = dm.get(k), s = sm.get(k); series.push({ day: k, seconds: num(a?.seconds), launches: a?.launches || 0, lines: a?.lines || 0, sessions: s?.sessions || 0, ips: s?.ips || 0 }); }
    const P3 = [monthFrom, monthToExcl];
    const kinds = await many(`SELECT kind, SUM(seconds)::bigint AS seconds, SUM(launches)::int AS launches, COUNT(DISTINCT item_id)::int AS items FROM line_watch_stats w WHERE w.month >= $1 AND w.month < $2${lineScope(P3, ownerIds)} GROUP BY kind`, P3);
    const kindMap = Object.fromEntries(kinds.map((k) => [k.kind, { seconds: num(k.seconds), launches: k.launches, items: k.items }]));
    const P4 = [monthFrom, monthToExcl];
    const hours = await many(`SELECT hour, SUM(seconds)::bigint AS seconds FROM line_watch_hours w WHERE w.month >= $1 AND w.month < $2${lineScope(P4, ownerIds)} GROUP BY hour ORDER BY hour`, P4);
    const hourArr = Array.from({ length: 24 }, (_, h) => num(hours.find((x) => x.hour === h)?.seconds));
    const weekday = [0, 0, 0, 0, 0, 0, 0]; for (const r of series) weekday[new Date(r.day).getDay()] += r.seconds;
    const P5 = [monthFrom, monthToExcl];
    const topChannel = await one(`SELECT w.item_id AS id, s.name, s.logo, SUM(w.seconds)::bigint AS seconds FROM line_watch_stats w LEFT JOIN streams s ON s.id=w.item_id WHERE w.kind='live' AND w.month >= $1 AND w.month < $2${lineScope(P5, ownerIds)} GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 1`, P5);
    const P6 = [monthFrom, monthToExcl];
    const topMovie = await one(`SELECT w.item_id AS id, m.name, m.poster, SUM(w.launches)::int AS launches FROM line_watch_stats w LEFT JOIN movies m ON m.id=w.item_id WHERE w.kind='movie' AND w.month >= $1 AND w.month < $2${lineScope(P6, ownerIds)} GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 1`, P6);
    const P7 = [monthFrom, monthToExcl];
    const topSeries = await one(`SELECT w.item_id AS id, s.name, s.poster, SUM(w.launches)::int AS launches FROM line_watch_stats w LEFT JOIN series s ON s.id=w.item_id WHERE w.kind='series' AND w.month >= $1 AND w.month < $2${lineScope(P7, ownerIds)} GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 1`, P7);
    const P8 = [from, to];
    const topLine = await one(`SELECT w.line_id AS id, l.username, SUM(w.seconds)::bigint AS seconds FROM line_watch_days w JOIN lines l ON l.id=w.line_id WHERE w.day >= $1 AND w.day < $2${lineScope(P8, ownerIds)} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 1`, P8);
    const base = ownerIds?.length ? [ownerIds] : [];
    const fleet = await one(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE enabled AND admin_enabled AND (exp_date IS NULL OR exp_date > now()))::int AS active, COUNT(*) FILTER (WHERE exp_date IS NOT NULL AND exp_date <= now())::int AS expired,
                                    COUNT(*) FILTER (WHERE exp_date BETWEEN now() AND now() + interval '7 days')::int AS expiring_soon, COUNT(*) FILTER (WHERE is_trial)::int AS trials FROM lines WHERE true${ownerIds?.length ? ' AND owner_id = ANY($1)' : ''}`, base);
    const peak = series.reduce((b, r) => (r.seconds > (b?.seconds || 0) ? r : b), null);
    return {
      totals: cur, previous: prev,
      change: Object.fromEntries(Object.keys(cur).map((k) => [k, pct(cur[k], prev[k])])),
      kinds: kindMap, series, hours: hourArr, weekday, fleet,
      highlights: { top_channel: topChannel ? { ...topChannel, seconds: num(topChannel.seconds) } : null, top_movie: topMovie || null, top_series: topSeries || null, top_line: topLine ? { ...topLine, seconds: num(topLine.seconds) } : null,
        peak_day: peak && peak.seconds ? { day: peak.day, seconds: peak.seconds } : null, peak_hour: cur.seconds ? hourArr.indexOf(Math.max(...hourArr)) : null,
        avg_per_line: cur.lines ? Math.round(cur.seconds / cur.lines) : 0, avg_per_day: Math.round(cur.seconds / Math.max(1, series.length)) },
    };
  }));

  // ---------------------------------------------------------------- Chaînes
  app.get('/channels', { preHandler: auth }, handler('channels', async ({ from, to, ownerIds, isAdmin, monthFrom, monthToExcl, top }) => {
    const P = [monthFrom, monthToExcl];
    const scope = lineScope(P, ownerIds);
    const total = await one(`SELECT COALESCE(SUM(seconds),0)::bigint AS seconds, COUNT(DISTINCT item_id)::int AS channels, COUNT(DISTINCT line_id)::int AS viewers FROM line_watch_stats w WHERE w.kind='live' AND w.month >= $1 AND w.month < $2${scope}`, P);
    const totalSec = num(total.seconds) || 1;
    const rows = await many(`SELECT w.item_id AS id, s.name, s.logo, c.name AS category, s.enabled, s.status, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.line_id)::int AS viewers, MAX(w.last_at) AS last_at
                             FROM line_watch_stats w LEFT JOIN streams s ON s.id=w.item_id LEFT JOIN categories c ON c.id=s.category_id
                             WHERE w.kind='live' AND w.month >= $1 AND w.month < $2${scope} GROUP BY 1,2,3,4,5,6 HAVING SUM(w.seconds) > 0 ORDER BY 7 DESC LIMIT ${top}`, P);
    const ids = rows.map((r) => r.id);
    const P2 = [ymd(from), ymd(to), ids];
    const sess = ids.length ? await many(`SELECT stream_id AS id, SUM(sessions)::int AS sessions, COUNT(DISTINCT ip)::int AS ips, (SUM(seconds) / GREATEST(1, SUM(sessions)))::int AS avg_session
                                           FROM activity_streams a WHERE a.day >= $1 AND a.day < $2 AND a.stream_id = ANY($3)${lineScope(P2, ownerIds, 'a.line_id')} GROUP BY 1`, P2) : [];
    const sm = new Map(sess.map((s) => [s.id, s]));
    const channels = rows.map((r) => ({ ...r, seconds: num(r.seconds), share: Math.round((num(r.seconds) / totalSec) * 1000) / 10, sessions: sm.get(r.id)?.sessions || 0, ips: sm.get(r.id)?.ips || 0, avg_session: sm.get(r.id)?.avg_session || null }));
    const P3 = [monthFrom, monthToExcl];
    const categories = await many(`SELECT COALESCE(c.name, 'Sans catégorie') AS name, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.item_id)::int AS channels, COUNT(DISTINCT w.line_id)::int AS viewers
                                   FROM line_watch_stats w LEFT JOIN streams s ON s.id=w.item_id LEFT JOIN categories c ON c.id=s.category_id
                                   WHERE w.kind='live' AND w.month >= $1 AND w.month < $2${lineScope(P3, ownerIds)} GROUP BY 1 HAVING SUM(w.seconds) > 0 ORDER BY 2 DESC LIMIT 50`, P3);
    // Heatmap jour de semaine × heure (sessions live de line_activity, pondérées par la durée, plafonnée à 6 h)
    const P4 = [ymd(from), ymd(to)];
    const heat = await many(`SELECT EXTRACT(DOW FROM day)::int AS dow, hour::int AS hour, SUM(sessions)::int AS sessions, SUM(seconds)::bigint AS seconds
                             FROM activity_heat a WHERE a.day >= $1 AND a.day < $2${lineScope(P4, ownerIds, 'a.line_id')} GROUP BY 1,2`, P4);
    const heatmap = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ sessions: 0, seconds: 0 })));
    for (const h of heat) heatmap[h.dow][h.hour] = { sessions: h.sessions, seconds: num(h.seconds) };
    const P5 = [monthFrom, monthToExcl];
    const hours = await many(`SELECT hour, SUM(seconds)::bigint AS seconds FROM line_watch_hours w WHERE w.month >= $1 AND w.month < $2${lineScope(P5, ownerIds)} GROUP BY hour ORDER BY hour`, P5);
    const P6 = [from, to];
    const restarts = isAdmin ? await many(`SELECT r.stream_id AS id, s.name, COUNT(*)::int AS restarts FROM stream_restarts r LEFT JOIN streams s ON s.id=r.stream_id WHERE r.created_at >= $1 AND r.created_at < $2 GROUP BY 1,2 ORDER BY 3 DESC LIMIT 10`, P6).catch(() => []) : [];
    const never = !isAdmin ? { n: null } : await one(`SELECT COUNT(*)::int AS n FROM streams s WHERE s.system_key IS NULL AND s.enabled AND NOT EXISTS (SELECT 1 FROM line_watch_stats w WHERE w.kind='live' AND w.item_id=s.id AND w.month >= $1 AND w.month < $2)`, [monthFrom, monthToExcl]).catch(() => ({ n: 0 }));
    return { total_seconds: num(total.seconds), channels_watched: total.channels, viewers: total.viewers, channels, categories: categories.map((c) => ({ ...c, seconds: num(c.seconds), share: Math.round((num(c.seconds) / totalSec) * 1000) / 10 })),
      heatmap, hours: Array.from({ length: 24 }, (_, h) => num(hours.find((x) => x.hour === h)?.seconds)), restarts, unwatched_channels: never.n, granularity: 'month' };
  }));

  // ---------------------------------------------------------------- VOD
  app.get('/vod', { preHandler: auth }, handler('vod', async ({ ownerIds, monthFrom, monthToExcl, top }) => {
    const P = [monthFrom, monthToExcl];
    const scope = lineScope(P, ownerIds);
    const totals = await many(`SELECT kind, SUM(seconds)::bigint AS seconds, SUM(launches)::int AS launches, COUNT(DISTINCT item_id)::int AS items, COUNT(DISTINCT line_id)::int AS viewers FROM line_watch_stats w WHERE w.kind IN ('movie','series') AND w.month >= $1 AND w.month < $2${scope} GROUP BY kind`, P);
    const tm = Object.fromEntries(totals.map((r) => [r.kind, { seconds: num(r.seconds), launches: r.launches, items: r.items, viewers: r.viewers }]));
    const movies = await many(`SELECT w.item_id AS id, m.name, m.poster, m.year, m.added_at, m.duration_secs, c.name AS category, SUM(w.launches)::int AS launches, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.line_id)::int AS viewers, MAX(w.last_at) AS last_at
                               FROM line_watch_stats w LEFT JOIN movies m ON m.id=w.item_id LEFT JOIN categories c ON c.id=m.category_id WHERE w.kind='movie' AND w.month >= $1 AND w.month < $2${scope} GROUP BY 1,2,3,4,5,6,7 ORDER BY 8 DESC, 9 DESC LIMIT ${top}`, P);
    const series = await many(`SELECT w.item_id AS id, s.name, s.poster, s.added_at, c.name AS category, (SELECT COUNT(*) FROM episodes e WHERE e.series_id=s.id)::int AS episodes, SUM(w.launches)::int AS launches, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.line_id)::int AS viewers, MAX(w.last_at) AS last_at
                               FROM line_watch_stats w LEFT JOIN series s ON s.id=w.item_id LEFT JOIN categories c ON c.id=s.category_id WHERE w.kind='series' AND w.month >= $1 AND w.month < $2${scope} GROUP BY 1,2,3,4,5,6 ORDER BY 7 DESC, 8 DESC LIMIT ${top}`, P);
    const fresh = await many(`SELECT w.kind, w.item_id AS id, COALESCE(m.name, s.name) AS name, COALESCE(m.poster, s.poster) AS poster, COALESCE(m.added_at, s.added_at) AS added_at, SUM(w.launches)::int AS launches, COUNT(DISTINCT w.line_id)::int AS viewers
                              FROM line_watch_stats w LEFT JOIN movies m ON w.kind='movie' AND m.id=w.item_id LEFT JOIN series s ON w.kind='series' AND s.id=w.item_id
                              WHERE w.kind IN ('movie','series') AND w.month >= $1 AND w.month < $2${scope} AND COALESCE(m.added_at, s.added_at) >= now() - interval '30 days' GROUP BY 1,2,3,4,5 ORDER BY 6 DESC LIMIT ${top}`, P);
    const catMovies = await many(`SELECT COALESCE(c.name, 'Sans catégorie') AS name, SUM(w.launches)::int AS launches, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.item_id)::int AS items FROM line_watch_stats w LEFT JOIN movies m ON m.id=w.item_id LEFT JOIN categories c ON c.id=m.category_id
                                  WHERE w.kind='movie' AND w.month >= $1 AND w.month < $2${scope} GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, P);
    const catSeries = await many(`SELECT COALESCE(c.name, 'Sans catégorie') AS name, SUM(w.launches)::int AS launches, SUM(w.seconds)::bigint AS seconds, COUNT(DISTINCT w.item_id)::int AS items FROM line_watch_stats w LEFT JOIN series s ON s.id=w.item_id LEFT JOIN categories c ON c.id=s.category_id
                                  WHERE w.kind='series' AND w.month >= $1 AND w.month < $2${scope} GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, P);
    // Taux de complétion (VOD relayée uniquement) : temps moyen par lancement / durée du film
    const completion = await one(`SELECT AVG(LEAST(1, (w.seconds::float / GREATEST(1, w.launches)) / m.duration_secs)) AS rate, COUNT(*)::int AS samples FROM line_watch_stats w JOIN movies m ON m.id=w.item_id
                                  WHERE w.kind='movie' AND w.seconds > 0 AND w.launches > 0 AND m.duration_secs > 300 AND w.month >= $1 AND w.month < $2${scope}`, P);
    const catalog = await one(`SELECT (SELECT COUNT(*) FROM movies)::int AS movies, (SELECT COUNT(*) FROM series)::int AS series, (SELECT COUNT(*) FROM episodes)::int AS episodes,
                                      (SELECT COUNT(*) FROM movies WHERE added_at >= now() - interval '30 days')::int AS movies_30d, (SELECT COUNT(*) FROM series WHERE added_at >= now() - interval '30 days')::int AS series_30d`);
    const n = (rows) => rows.map((r) => ({ ...r, seconds: num(r.seconds) }));
    return { movie: tm.movie || { seconds: 0, launches: 0, items: 0, viewers: 0 }, series: tm.series || { seconds: 0, launches: 0, items: 0, viewers: 0 },
      top_movies: n(movies).map((m) => ({ ...m, completion: m.duration_secs > 300 && m.seconds > 0 ? Math.min(1, m.seconds / Math.max(1, m.launches) / m.duration_secs) : null })), top_series: n(series), new_content: fresh,
      categories_movies: n(catMovies), categories_series: n(catSeries), completion: completion?.rate != null ? { rate: Number(completion.rate), samples: completion.samples } : null, catalog, granularity: 'month' };
  }));

  // ---------------------------------------------------------------- Lines
  app.get('/lines', { preHandler: auth }, handler('lines', async ({ from, to, ownerIds, isAdmin, top }) => {
    const P = [from, to];
    const topLines = await many(`SELECT w.line_id AS id, l.username, l.exp_date, l.enabled, l.is_trial, l.last_active_at, u.username AS owner, SUM(w.seconds)::bigint AS seconds, SUM(w.launches)::int AS launches, COUNT(DISTINCT w.day)::int AS active_days
                                 FROM line_watch_days w JOIN lines l ON l.id=w.line_id LEFT JOIN users u ON u.id=l.owner_id WHERE w.day >= $1 AND w.day < $2${lineScope(P, ownerIds)} GROUP BY 1,2,3,4,5,6,7 ORDER BY 8 DESC LIMIT ${top}`, P);
    const ids = topLines.map((l) => l.id);
    const P2 = [ymd(from), ymd(to), ids];
    const sess = ids.length ? await many(`SELECT line_id AS id, SUM(sessions)::int AS sessions, COUNT(DISTINCT ip)::int AS ips, COUNT(DISTINCT user_agent)::int AS devices, MAX(country) AS country FROM activity_daily a WHERE a.day >= $1 AND a.day < $2 AND a.line_id = ANY($3) GROUP BY 1`, P2) : [];
    const sm = new Map(sess.map((s) => [s.id, s]));
    const P3 = [from, to];
    const resellers = isAdmin ? await many(`SELECT u.id, u.username, u.role, COUNT(l.id)::int AS lines, COUNT(l.id) FILTER (WHERE l.enabled AND l.admin_enabled AND (l.exp_date IS NULL OR l.exp_date > now()))::int AS active,
                                                   COUNT(l.id) FILTER (WHERE l.created_at >= $1 AND l.created_at < $2)::int AS new_lines, COUNT(l.id) FILTER (WHERE l.exp_date >= $1 AND l.exp_date < $2)::int AS expired,
                                                   COALESCE((SELECT SUM(w.seconds) FROM line_watch_days w WHERE w.day >= $1 AND w.day < $2 AND w.line_id IN (SELECT id FROM lines WHERE owner_id=u.id AND NOT is_restreamer)),0)::bigint AS seconds,
                                                   (SELECT COUNT(DISTINCT w.line_id) FROM line_watch_days w WHERE w.day >= $1 AND w.day < $2 AND w.line_id IN (SELECT id FROM lines WHERE owner_id=u.id AND NOT is_restreamer))::int AS watching
                                            FROM users u LEFT JOIN lines l ON l.owner_id=u.id ${ownerIds?.length ? 'WHERE u.id = ANY($3)' : ''} GROUP BY 1,2,3 ORDER BY seconds DESC, lines DESC LIMIT 100`, ownerIds?.length ? [...P3, ownerIds] : P3) : [];
    const P4 = [];
    const inactive = await many(`SELECT l.id, l.username, l.exp_date, l.created_at, l.last_active_at, u.username AS owner FROM lines l LEFT JOIN users u ON u.id=l.owner_id
                                 WHERE l.enabled AND l.admin_enabled AND NOT l.is_restreamer AND (l.exp_date IS NULL OR l.exp_date > now()) AND (l.last_active_at IS NULL OR l.last_active_at < now() - interval '30 days')
                                   AND NOT EXISTS (SELECT 1 FROM line_watch_days w WHERE w.line_id=l.id AND w.day >= (now() - interval '30 days')::date)${ownerScope(P4, ownerIds, 'l.owner_id')} ORDER BY l.last_active_at NULLS FIRST, l.created_at LIMIT 200`, P4);
    const inactiveCount = await one(`SELECT COUNT(*)::int AS n FROM lines l WHERE l.enabled AND l.admin_enabled AND NOT l.is_restreamer AND (l.exp_date IS NULL OR l.exp_date > now()) AND (l.last_active_at IS NULL OR l.last_active_at < now() - interval '30 days')
                                     AND NOT EXISTS (SELECT 1 FROM line_watch_days w WHERE w.line_id=l.id AND w.day >= (now() - interval '30 days')::date)${ownerIds?.length ? ' AND l.owner_id = ANY($1)' : ''}`, ownerIds?.length ? [ownerIds] : []);
    const ownM = ownerIds?.length ? ' AND owner_id = ANY($1)' : '';
    const months = await many(`SELECT m.month, (SELECT COUNT(*) FROM lines WHERE date_trunc('month', created_at) = m.month${ownM})::int AS created,
                                      (SELECT COUNT(*) FROM lines WHERE exp_date IS NOT NULL AND date_trunc('month', exp_date) = m.month${ownM})::int AS expired,
                                      (SELECT COUNT(*) FROM lines WHERE is_trial AND date_trunc('month', created_at) = m.month${ownM})::int AS trials
                               FROM generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') AS m(month) ORDER BY 1`, ownerIds?.length ? [ownerIds] : []);
    const P6 = [ymd(from), ymd(to)];
    const uas = await many(`SELECT user_agent, SUM(sessions)::int AS sessions, COUNT(DISTINCT line_id)::int AS lines FROM activity_daily a WHERE a.day >= $1 AND a.day < $2${lineScope(P6, ownerIds, 'a.line_id')} GROUP BY 1 ORDER BY 2 DESC LIMIT 2000`, P6);
    const fam = new Map();
    for (const r of uas) { const f = deviceFamily(r.user_agent); const e = fam.get(f) || { family: f, sessions: 0, lines: 0, samples: [] }; e.sessions += r.sessions; e.lines += r.lines; if (e.samples.length < 3 && r.user_agent) e.samples.push(String(r.user_agent).slice(0, 80)); fam.set(f, e); }
    const devices = [...fam.values()].sort((a, b) => b.sessions - a.sessions);
    const totalSessions = devices.reduce((s, d) => s + d.sessions, 0) || 1;
    const P7 = [ymd(from), ymd(to)];
    const countries = await many(`SELECT COALESCE(country, '??') AS country, SUM(sessions)::int AS sessions, COUNT(DISTINCT line_id)::int AS lines FROM activity_daily a WHERE a.day >= $1 AND a.day < $2${lineScope(P7, ownerIds, 'a.line_id')} GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, P7);
    const P8 = [ymd(from), ymd(to)];
    const multiIp = await many(`SELECT a.line_id AS id, l.username, COUNT(DISTINCT a.ip)::int AS ips, COUNT(DISTINCT a.country)::int AS countries FROM activity_daily a JOIN lines l ON l.id=a.line_id WHERE a.day >= $1 AND a.day < $2 AND NOT l.is_restreamer${lineScope(P8, ownerIds, 'a.line_id')} GROUP BY 1,2 HAVING COUNT(DISTINCT a.ip) >= 3 ORDER BY 3 DESC LIMIT 20`, P8);
    const base = ownerIds?.length ? [ownerIds] : [];
    const fleet = await one(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE enabled AND admin_enabled AND (exp_date IS NULL OR exp_date > now()))::int AS active, COUNT(*) FILTER (WHERE exp_date IS NOT NULL AND exp_date <= now())::int AS expired,
                                    COUNT(*) FILTER (WHERE is_trial)::int AS trials, COUNT(*) FILTER (WHERE is_restreamer)::int AS restreamers, COUNT(*) FILTER (WHERE exp_date BETWEEN now() AND now() + interval '7 days')::int AS expiring_7d,
                                    COUNT(*) FILTER (WHERE exp_date BETWEEN now() AND now() + interval '30 days')::int AS expiring_30d, COUNT(*) FILTER (WHERE NOT enabled OR NOT admin_enabled)::int AS disabled FROM lines WHERE true${ownerIds?.length ? ' AND owner_id = ANY($1)' : ''}`, base);
    return { top_lines: topLines.map((l) => ({ ...l, seconds: num(l.seconds), sessions: sm.get(l.id)?.sessions || 0, ips: sm.get(l.id)?.ips || 0, devices: sm.get(l.id)?.devices || 0, country: sm.get(l.id)?.country || null })),
      resellers: resellers.map((r) => ({ ...r, seconds: num(r.seconds) })), inactive, inactive_count: inactiveCount.n, months: months.map((m) => ({ month: ymd(new Date(m.month)), created: m.created, expired: m.expired, trials: m.trials })),
      devices: devices.map((d) => ({ ...d, share: Math.round((d.sessions / totalSessions) * 1000) / 10 })), countries, multi_ip: multiIp, fleet };
  }));

  // ---------------------------------------------------------------- En direct (pas de cache : instantané)
  app.get('/live', { preHandler: auth }, async (req, reply) => {
    if (!app.hasPermission(req, 'stats_live')) return reply.code(403).send({ error: 'Permission refusée' });
    const { isAdmin, ownerIds } = await scopeOf(app, req);
    let conns = await allConnections();
    if (ownerIds?.length) { const ids = new Set((await many('SELECT id FROM lines WHERE owner_id = ANY($1)', [ownerIds])).map((l) => String(l.id))); conns = conns.filter((c) => ids.has(String(c.line_id))); }
    const liveIds = [...new Set(conns.filter((c) => c.type === 'live').map((c) => Number(c.id)).filter(Boolean))];
    const streams = liveIds.length ? await many('SELECT s.id, s.name, s.logo, s.bitrate_kbps, s.server_id, c.name AS category FROM streams s LEFT JOIN categories c ON c.id=s.category_id WHERE s.id = ANY($1)', [liveIds]) : [];
    const smap = new Map(streams.map((s) => [String(s.id), s]));
    const servers = await many('SELECT id, name, type FROM servers').catch(() => []);
    const srvName = new Map(servers.map((s) => [String(s.id), s.name]));
    const group = (keyFn, labelFn) => { const m = new Map(); for (const c of conns) { const k = keyFn(c) ?? '—'; const e = m.get(k) || { key: k, label: labelFn ? labelFn(c, k) : k, connections: 0, lines: new Set(), kbps: 0 }; e.connections++; e.lines.add(c.line_id); e.kbps += c.type === 'live' ? Number(smap.get(String(c.id))?.bitrate_kbps || 0) : 0; m.set(k, e); } return [...m.values()].map((e) => ({ ...e, lines: e.lines.size })).sort((a, b) => b.connections - a.connections); };
    const byStream = group((c) => (c.type === 'live' ? `live:${c.id}` : c.type), (c) => (c.type === 'live' ? smap.get(String(c.id))?.name || `#${c.id}` : c.type)).map((e) => ({ ...e, id: e.key.startsWith('live:') ? Number(e.key.slice(5)) : null, logo: e.key.startsWith('live:') ? smap.get(e.key.slice(5))?.logo : null, category: e.key.startsWith('live:') ? smap.get(e.key.slice(5))?.category : null, type: e.key.startsWith('live:') ? 'live' : e.key })).slice(0, 100);
    const byServer = group((c) => String(c.server_id || 1), (c, k) => srvName.get(k) || `#${k}`);
    const byCountry = group((c) => c.country || '??');
    const byType = group((c) => c.type || '?');
    const byIsp = group((c) => c.isp || '—').slice(0, 20);
    const byDevice = group((c) => deviceFamily(c.ua)).slice(0, 20);
    const estKbps = conns.reduce((s, c) => s + (c.type === 'live' ? Number(smap.get(String(c.id))?.bitrate_kbps || 0) : 0), 0);
    let bandwidth = { estimated_bps: estKbps * 1000, measured_out_bps: null, measured_in_bps: null, servers: [] };
    if (isAdmin) {
      let out = 0, inn = 0; const list = [];
      for (const s of servers) { const st = await redis.hgetall(`server:${s.id}:stats`).catch(() => null); if (st && st.ts) { out += Number(st.net_out_bps) || 0; inn += Number(st.net_in_bps) || 0; list.push({ id: s.id, name: s.name, type: s.type, net_out_bps: Number(st.net_out_bps) || 0, net_in_bps: Number(st.net_in_bps) || 0, clients: Number(st.clients) || 0, cpu: Number(st.cpu) || 0, streams_running: Number(st.streams_running) || 0 }); } }
      bandwidth = { ...bandwidth, measured_out_bps: out, measured_in_bps: inn, servers: list };
    }
    const now = Date.now();
    const durations = conns.map((c) => Math.max(0, now - Number(c.started || now)) / 1000);
    const recent = conns.map((c) => ({ line_id: c.line_id, username: c.username, type: c.type, name: c.type === 'live' ? smap.get(String(c.id))?.name || `#${c.id}` : c.type, country: c.country || null, isp: c.isp || null, server: srvName.get(String(c.server_id || 1)) || null, device: deviceFamily(c.ua), ip: isAdmin ? c.ip : null, started: Number(c.started) || null, container: c.container || null })).sort((a, b) => (b.started || 0) - (a.started || 0)).slice(0, 200);
    return { at: now, total: conns.length, lines: new Set(conns.map((c) => c.line_id)).size, by_stream: byStream, by_server: byServer, by_country: byCountry, by_type: byType, by_isp: byIsp, by_device: byDevice, bandwidth,
      avg_duration: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0, connections: recent, datacenter: conns.filter((c) => c.datacenter === '1').length };
  });

  // ---------------------------------------------------------------- Demandes clients
  app.get('/requests', { preHandler: auth }, handler('requests', async ({ from, to, ownerIds, top }) => {
    const P = [from, to];
    const own = ownerScope(P, ownerIds);
    const base = `FROM client_requests r WHERE r.created_at >= $1 AND r.created_at < $2${own}`;
    const totals = await one(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='pending')::int AS pending, COUNT(*) FILTER (WHERE status IN ('added','processed','bug_fixed'))::int AS done, COUNT(*) FILTER (WHERE status='unavailable')::int AS unavailable,
                                     COUNT(DISTINCT line_id)::int AS lines, AVG(EXTRACT(EPOCH FROM (status_changed_at - created_at))) FILTER (WHERE status_changed_at IS NOT NULL AND status <> 'pending')::int AS avg_delay,
                                     PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (status_changed_at - created_at))) FILTER (WHERE status_changed_at IS NOT NULL AND status <> 'pending')::int AS median_delay,
                                     AVG(EXTRACT(EPOCH FROM (now() - created_at))) FILTER (WHERE status='pending')::int AS pending_age ${base}`, P);
    const byStatus = await many(`SELECT status, COUNT(*)::int AS n ${base} GROUP BY 1 ORDER BY 2 DESC`, P);
    const byKind = await many(`SELECT kind, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE status='pending')::int AS pending, AVG(EXTRACT(EPOCH FROM (status_changed_at - created_at))) FILTER (WHERE status_changed_at IS NOT NULL AND status <> 'pending')::int AS avg_delay ${base} GROUP BY 1 ORDER BY 2 DESC`, P);
    const byMonth = await many(`SELECT date_trunc('month', created_at)::date AS month, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE kind LIKE 'add_%')::int AS adds, COUNT(*) FILTER (WHERE kind LIKE 'bug_%')::int AS bugs, COUNT(*) FILTER (WHERE status IN ('added','processed','bug_fixed'))::int AS done ${base} GROUP BY 1 ORDER BY 1`, P);
    const byDay = await many(`SELECT created_at::date AS day, COUNT(*)::int AS n ${base} GROUP BY 1 ORDER BY 1`, P);
    const topTitles = await many(`SELECT kind, COALESCE(NULLIF(title, ''), channel_name, '—') AS title, tmdb_id, MAX(poster) AS poster, MAX(year) AS year, COUNT(*)::int AS n, COUNT(DISTINCT line_id)::int AS lines, MAX(status) AS status ${base} AND (title IS NOT NULL OR channel_name IS NOT NULL) GROUP BY 1,2,3 ORDER BY 6 DESC LIMIT ${top}`, P);
    const topLines = await many(`SELECT r.line_id AS id, r.username, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE r.status='pending')::int AS pending ${base} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 20`, P);
    const platforms = await many(`SELECT COALESCE(NULLIF(platform, ''), '—') AS platform, COUNT(*)::int AS n ${base} GROUP BY 1 ORDER BY 2 DESC LIMIT 15`, P);
    const bugChannels = await many(`SELECT COALESCE(NULLIF(channel_name, ''), title, '—') AS name, stream_id, COUNT(*)::int AS n ${base} AND kind='bug_channel' GROUP BY 1,2 ORDER BY 3 DESC LIMIT 15`, P);
    return { totals, by_status: byStatus, by_kind: byKind, by_month: byMonth.map((m) => ({ ...m, month: ymd(new Date(m.month)) })), by_day: byDay.map((d) => ({ day: ymd(new Date(d.day)), n: d.n })), top_titles: topTitles, top_lines: topLines, platforms, bug_channels: bugChannels };
  }));
}
