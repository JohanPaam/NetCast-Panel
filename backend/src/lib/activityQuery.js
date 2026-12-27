// 3.24.0 — requête de l'historique des connexions (Connexions → Historique). Fonctions pures : aucune base, aucun réseau.
// Table de plusieurs millions de lignes : pas de comptage, pas d'OFFSET, pas de LIKE sur l'adresse, pas de jointure pour filtrer.
//   - la page est lue D'ABORD dans line_activity (index), les noms (line, chaîne) sont joints ensuite, sur 100 lignes ;
//   - la line et la chaîne sont résolues en identifiants avant (par la route), l'adresse IP devient des plages d'adresses ;
//   - page suivante par curseur (date, id) : ni doublon ni ligne manquante quand de nouvelles connexions arrivent.

export const ACTIVITY_RANGES = { '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
export const ACTIVITY_DEFAULT_RANGE = '24h';
export const ACTIVITY_MAX = 10000; // ancienne pagination par numéro de page (API) : bornée

/**
 * Début d'adresse IPv4 → plages [début, fin] qui couvrent exactement les adresses dont l'écriture commence par ce texte
 * (même résultat que l'ancien « host(ip) LIKE 'texte%' », mais lisible par l'index). null = pas une IPv4 (IPv6, texte libre).
 * « 81.12. » → 81.12.0.0–81.12.255.255 ; « 81.1 » → 81.1.x.x, 81.10–19.x.x, 81.100–199.x.x.
 */
export function ipRanges(text) {
  const s = String(text || '').trim();
  if (!/^\d{1,3}(\.\d{0,3}){0,3}$/.test(s)) return null;
  const parts = s.split('.'); const last = parts.pop(); const fixed = parts.map(Number);
  if (fixed.some((n) => n > 255) || parts.some((x) => x === '' || (x.length > 1 && x[0] === '0'))) return [];
  const pad = (octets, fill) => [...octets, ...Array(4 - octets.length).fill(fill)].join('.');
  if (last === '') return [[pad(fixed, 0), pad(fixed, 255)]];
  if (last.length > 1 && last[0] === '0') return [];
  const out = []; const n = Number(last);
  // l'octet en cours de saisie : lui-même, puis lui suivi d'un ou deux chiffres (« 1 » → 1, 10–19, 100–199) ; « 0 » ne se prolonge pas
  for (const [lo, hi] of [[n, n], [n * 10, n * 10 + 9], [n * 100, n * 100 + 99]]) {
    if (lo > 255 || (n === 0 && hi !== 0)) continue;
    out.push([pad([...fixed, lo], 0), pad([...fixed, Math.min(hi, 255)], 255)]);
  }
  return out;
}

/** Curseur « date_id » (date en microsecondes, telle que PostgreSQL la donne) */
export function parseCursor(c) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)_(\d+)$/.exec(String(c || ''));
  return m ? { ts: m[1], id: m[2] } : null;
}

/** Période demandée → { from, to, range }. Sans rien : les dernières 24 h. `range=all` : pas de limite. Des dates saisies priment. */
export function activityPeriod(q, now = Date.now()) {
  const d = (v) => { const x = new Date(v); return Number.isNaN(x.getTime()) ? null : x; };
  const from = q.from ? d(q.from) : null; const to = q.to ? d(q.to) : null;
  if (from || to) return { from, to, range: 'custom' };
  if (q.range === 'all') return { from: null, to: null, range: 'all' };
  const range = ACTIVITY_RANGES[q.range] ? q.range : ACTIVITY_DEFAULT_RANGE;
  return { from: new Date(now - ACTIVITY_RANGES[range]), to: null, range };
}

/**
 * Ce que la route doit chercher avant de lire l'historique : textes à résoudre en identifiants.
 * La recherche libre `q` devine : une adresse IP → filtre IP ; sinon un nom de line ou de chaîne.
 */
export function activityLookups(q) {
  const t = (v) => String(v ?? '').trim();
  const free = t(q.q); const freeIsIp = !!free && ipRanges(free) !== null;
  return { line: t(q.line) || null, stream: t(q.stream) || null, q: free && !freeIsIp ? free : null, qIp: freeIsIp ? free : null };
}

/**
 * La requête. `ids` = identifiants trouvés par la route : { lines, streams, movies, qLines, qStreams }.
 * Rend { empty: true } quand un filtre ne peut rien trouver (line inconnue…), sinon { sql, params, limit }.
 * La requête lit `limit + 1` lignes : la dernière ne sert qu'à savoir s'il y a une suite.
 */
export function buildActivityQuery(q, ids = {}, now = Date.now()) {
  const params = []; const where = []; const p = (v) => { params.push(v); return `$${params.length}`; };
  const look = activityLookups(q); const period = activityPeriod(q, now);
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 2000);
  if (look.line) { if (!ids.lines?.length) return { empty: true, limit, period }; where.push(`a.line_id = ANY(${p(ids.lines)}::int[])`); }
  if (q.stream_id) where.push(`a.stream_id = ${p(Number(q.stream_id))}`);
  if (look.stream) {
    const s = ids.streams || [], m = ids.movies || [];
    if (!s.length && !m.length) return { empty: true, limit, period };
    const or = [];
    if (s.length) or.push(`(a.stream_type = 'live' AND a.stream_id = ANY(${p(s)}::int[]))`);
    if (m.length) or.push(`(a.stream_type = 'movie' AND a.stream_id = ANY(${p(m)}::int[]))`);
    where.push(`(${or.join(' OR ')})`);
  }
  const ipFilter = (text) => {
    const r = ipRanges(text);
    if (r === null) return `host(a.ip) LIKE ${p(`${text}%`)}`; // IPv6 ou saisie libre : comme avant
    if (!r.length) return 'false';
    return `(${r.map(([lo, hi]) => (lo === hi ? `a.ip = ${p(lo)}::inet` : `(a.ip >= ${p(lo)}::inet AND a.ip <= ${p(hi)}::inet)`)).join(' OR ')})`;
  };
  if (String(q.ip ?? '').trim()) where.push(ipFilter(String(q.ip).trim()));
  if (q.isp) where.push(`a.isp ILIKE ${p(`%${q.isp}%`)}`);
  if (q.ua) where.push(`a.user_agent ILIKE ${p(`%${q.ua}%`)}`);
  if (q.type) where.push(`a.stream_type = ${p(String(q.type))}`);
  if (look.qIp) where.push(ipFilter(look.qIp));
  if (look.q) {
    const l = ids.qLines || [], s = ids.qStreams || [];
    if (!l.length && !s.length) return { empty: true, limit, period };
    const or = [];
    if (l.length) or.push(`a.line_id = ANY(${p(l)}::int[])`);
    if (s.length) or.push(`(a.stream_type = 'live' AND a.stream_id = ANY(${p(s)}::int[]))`);
    where.push(`(${or.join(' OR ')})`);
  }
  if (period.from) where.push(`a.started_at >= ${p(period.from)}`);
  if (period.to) where.push(`a.started_at <= ${p(period.to)}`);
  const cur = parseCursor(q.cursor);
  if (cur) where.push(`(a.started_at, a.id) < (${p(cur.ts)}::timestamptz, ${p(cur.id)}::bigint)`);
  // ancienne pagination par numéro de page (API) : gardée, bornée ; le panel utilise le curseur
  const offset = cur ? 0 : Math.min((Math.max(Number(q.page) || 1, 1) - 1) * limit, ACTIVITY_MAX);
  const inner = `SELECT a.* FROM line_activity a ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.started_at DESC, a.id DESC LIMIT ${limit + 1}${offset ? ` OFFSET ${offset}` : ''}`;
  const sql = `SELECT a.*, host(a.ip) AS ip, to_char(a.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur_ts, l.username, l.owner_id, COALESCE(s.name, m.name) AS stream_name
    FROM (${inner}) a JOIN lines l ON l.id = a.line_id
    LEFT JOIN streams s ON s.id = a.stream_id AND a.stream_type = 'live' LEFT JOIN movies m ON m.id = a.stream_id AND a.stream_type = 'movie'
    ORDER BY a.started_at DESC, a.id DESC`;
  return { sql, params, limit, period, offset };
}

/** Résultat de la requête → réponse de l'API : la ligne en trop devient « il y a une suite » + le curseur de la page suivante */
export function activityPage(rows, limit) {
  const more = rows.length > limit; const page = more ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  return { rows: page.map(({ cur_ts, ...r }) => r), more, next: more && last ? `${last.cur_ts}_${last.id}` : null };
}

/**
 * Textes (line, chaîne, recherche libre) → identifiants, AVANT de lire l'historique : les tables lines / streams / movies sont petites,
 * line_activity ne l'est pas. `many(sql, params)` rend les lignes (fourni par la route : même transaction, même délai).
 */
export async function resolveActivityIds(q, many) {
  const look = activityLookups(q); const ids = {};
  const col = async (sql, v) => (await many(sql, [`%${v}%`])).map((r) => r.id);
  if (look.line) ids.lines = await col('SELECT id FROM lines WHERE username ILIKE $1', look.line);
  if (look.stream) { ids.streams = await col('SELECT id FROM streams WHERE name ILIKE $1', look.stream); ids.movies = await col('SELECT id FROM movies WHERE name ILIKE $1', look.stream); }
  if (look.q) { ids.qLines = await col('SELECT id FROM lines WHERE username ILIKE $1', look.q); ids.qStreams = await col('SELECT id FROM streams WHERE name ILIKE $1', look.q); }
  return ids;
}
