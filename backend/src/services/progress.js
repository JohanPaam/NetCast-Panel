// Reprise de lecture de l'espace client (3.21.0) : la position d'un film / épisode est gardée côté serveur, par line.
// Le lecteur envoie sa position toutes les 15 s : elle est posée dans Redis (aucune requête en base par envoi), puis le processus
// principal du main écrit tout en une seule requête groupée toutes les 30 s. La lecture superpose Redis à la base : toujours à jour.
import { many, query } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { config } from '../config.js';
import { continueList, PROGRESS_KEEP_DAYS } from '../lib/clientRules.js';

const KEY = (lineId) => `cp:prog:${lineId}`; const DIRTY = 'cp:prog:dirty';

export async function saveProgress(lineId, { kind, id, pos, dur }) {
  await redis.pipeline().hset(KEY(lineId), `${kind}:${id}`, JSON.stringify({ pos, dur, at: Date.now() })).expire(KEY(lineId), 86400).sadd(DIRTY, lineId).exec();
}
export async function removeProgress(lineId, kind, id) {
  await redis.pipeline().hset(KEY(lineId), `${kind}:${id}`, 'x').expire(KEY(lineId), 86400).sadd(DIRTY, lineId).exec(); // 'x' = retiré (appliqué en base au prochain passage)
}

/** Positions d'une line : base + ce qui attend encore dans Redis (plus récent) */
export async function listProgress(lineId) {
  const rows = await many(`SELECT kind, item_id AS id, pos, dur, updated_at AS at FROM line_progress WHERE line_id=$1 AND updated_at > now() - ($2 || ' days')::interval ORDER BY updated_at DESC LIMIT 300`, [lineId, String(PROGRESS_KEEP_DAYS)]);
  const map = new Map(rows.map((r) => [`${r.kind}:${r.id}`, { kind: r.kind, id: r.id, pos: r.pos, dur: r.dur, at: new Date(r.at).toISOString() }]));
  const live = await redis.hgetall(KEY(lineId)).catch(() => ({}));
  for (const [f, raw] of Object.entries(live || {})) {
    if (raw === 'x') { map.delete(f); continue; }
    try { const v = JSON.parse(raw); const [kind, id] = f.split(':'); map.set(f, { kind, id: Number(id), pos: v.pos, dur: v.dur, at: new Date(v.at).toISOString() }); } catch { /* champ illisible : ignoré */ }
  }
  return [...map.values()];
}

/** Rangée « Continuer à regarder » d'une line : seulement ce qui est encore dans ses bouquets (content = lineContent(line)) */
export async function continueFor(lineId, content) {
  const all = await listProgress(lineId);
  const movieIds = all.filter((r) => r.kind === 'movie' && content.movies.includes(r.id)).map((r) => r.id);
  const epIds = all.filter((r) => r.kind === 'episode').map((r) => r.id);
  const eps = epIds.length ? await many('SELECT id, series_id FROM episodes WHERE id = ANY($1)', [epIds]) : [];
  const seriesOf = new Map(eps.filter((e) => content.series.includes(e.series_id)).map((e) => [e.id, e.series_id]));
  const rows = all.filter((r) => (r.kind === 'movie' ? movieIds.includes(r.id) : seriesOf.has(r.id))).map((r) => (r.kind === 'episode' ? { ...r, series_id: seriesOf.get(r.id) } : r));
  const seriesIds = [...new Set(seriesOf.values())];
  const allEps = seriesIds.length ? await many('SELECT id, series_id, season, episode, title FROM episodes WHERE series_id = ANY($1)', [seriesIds]) : [];
  const bySeries = {}; for (const e of allEps) (bySeries[e.series_id] ||= []).push(e);
  const list = continueList(rows, bySeries);
  const movies = new Map((movieIds.length ? await many('SELECT id, name, poster FROM movies WHERE id = ANY($1)', [movieIds]) : []).map((m) => [m.id, m]));
  const series = new Map((seriesIds.length ? await many('SELECT id, name, poster FROM series WHERE id = ANY($1)', [seriesIds]) : []).map((s) => [s.id, s]));
  const epInfo = new Map(allEps.map((e) => [e.id, e]));
  const items = list.map((x) => {
    if (x.kind === 'movie') { const m = movies.get(x.id); return m ? { ...x, name: m.name, poster: m.poster || null } : null; }
    const s = series.get(x.series_id), e = epInfo.get(x.id); return s && e ? { ...x, name: s.name, poster: s.poster || null, season: e.season, episode: e.episode, title: e.title || '' } : null;
  }).filter(Boolean);
  return { enabled: true, items, positions: rows.map(({ kind, id, pos, dur, at }) => ({ kind, id, pos, dur, at })) };
}

/** Une seule écriture groupée pour toutes les positions en attente. Renvoie le nombre de positions écrites. */
export async function flushProgress() {
  const lines = await redis.spop(DIRTY, 500); if (!lines?.length) return 0;
  const up = { l: [], k: [], i: [], p: [], d: [], a: [] }; const gone = { l: [], k: [], i: [] }; const cleared = [];
  for (const lineId of lines) {
    const h = await redis.hgetall(KEY(lineId)).catch(() => ({}));
    for (const [f, raw] of Object.entries(h || {})) {
      const [kind, id] = f.split(':'); if (!/^(movie|episode)$/.test(kind) || !Number(id)) continue;
      if (raw === 'x') { gone.l.push(Number(lineId)); gone.k.push(kind); gone.i.push(Number(id)); cleared.push([lineId, f, raw]); continue; }
      try { const v = JSON.parse(raw); up.l.push(Number(lineId)); up.k.push(kind); up.i.push(Number(id)); up.p.push(v.pos | 0); up.d.push(v.dur | 0); up.a.push(new Date(v.at).toISOString()); cleared.push([lineId, f, raw]); } catch { /* ignoré */ }
    }
  }
  try {
    // une line supprimée entre-temps est ignorée (jointure), au lieu de faire échouer tout le lot
    if (up.l.length) await query(`INSERT INTO line_progress (line_id, kind, item_id, pos, dur, updated_at)
      SELECT v.l, v.k, v.i, v.p, v.d, v.a FROM unnest($1::int[], $2::text[], $3::int[], $4::int[], $5::int[], $6::timestamptz[]) AS v(l, k, i, p, d, a) JOIN lines ON lines.id = v.l
      ON CONFLICT (line_id, kind, item_id) DO UPDATE SET pos = EXCLUDED.pos, dur = EXCLUDED.dur, updated_at = EXCLUDED.updated_at`, [up.l, up.k, up.i, up.p, up.d, up.a]);
    if (gone.l.length) await query(`DELETE FROM line_progress p USING unnest($1::int[], $2::text[], $3::int[]) AS v(l, k, i) WHERE p.line_id = v.l AND p.kind = v.k AND p.item_id = v.i`, [gone.l, gone.k, gone.i]);
  } catch (e) { await redis.sadd(DIRTY, ...lines).catch(() => {}); throw e; } // rien n'est perdu : nouvel essai au prochain passage
  // le champ n'est retiré de Redis que s'il n'a pas changé depuis (le lecteur a pu renvoyer une position entre-temps)
  const pipe = redis.pipeline();
  for (const [lineId, f, raw] of cleared) pipe.eval("if redis.call('hget',KEYS[1],ARGV[1])==ARGV[2] then return redis.call('hdel',KEYS[1],ARGV[1]) end return 0", 1, KEY(lineId), f, raw);
  await pipe.exec();
  return up.l.length + gone.l.length;
}

export function startProgressFlush() {
  if (config.isEdge) return;
  setInterval(() => flushProgress().catch((e) => console.warn('[reprise]', e.message)), 30_000).unref();
  const purge = () => query(`DELETE FROM line_progress WHERE updated_at < now() - ($1 || ' days')::interval`, [String(PROGRESS_KEEP_DAYS)]).catch(() => {});
  setTimeout(purge, 10 * 60_000).unref(); setInterval(purge, 24 * 3600e3).unref();
}
