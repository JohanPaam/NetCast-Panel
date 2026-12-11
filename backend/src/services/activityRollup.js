// Résumés journaliers de line_activity (3.9.4). Les pages Audience lisaient la table brute (plusieurs millions de lignes par mois) :
// chaque ouverture relançait des COUNT(DISTINCT) sur toute la période. Elles lisent maintenant deux petites tables, tenues à jour ici :
//   activity_daily : sessions par jour / line / type / IP / pays / user-agent      activity_heat : sessions et durée live par jour / heure / line
//   activity_streams : sessions et durée live par jour / chaîne / line / IP
// Aujourd'hui et hier sont recalculés toutes les 5 min ; l'historique est rempli un jour à la fois, du plus récent au plus ancien.
import { one, many, query, tx } from '../db/pool.js';

export const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; // les jours suivent le fuseau du panel, comme les périodes demandées
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const KEEP_DAYS = 400;

/** Jours à (re)calculer : aujourd'hui, hier tant qu'il n'a pas été recalculé après sa fin, puis les jours jamais faits (récents d'abord). Fonction pure. */
export function daysToBuild({ today, first, built }) {
  const out = [today]; if (!first) return out;
  const d = new Date(`${today}T12:00:00`); d.setDate(d.getDate() - 1);
  for (let i = 0; ymd(d) >= first && i < KEEP_DAYS; i++, d.setDate(d.getDate() - 1)) {
    const k = ymd(d); const at = built.get(k);
    if (!at || (i === 0 && ymd(new Date(at)) <= k)) out.push(k);
  }
  return out;
}

export async function buildDay(day) {
  await tx(async (c) => {
    await c.query('SET LOCAL max_parallel_workers_per_gather = 0'); // un seul cœur : jamais au détriment des flux
    const range = `started_at >= ($1::date::timestamp AT TIME ZONE $2) AND started_at < (($1::date + 1)::timestamp AT TIME ZONE $2)`;
    await c.query('DELETE FROM activity_daily WHERE day = $1', [day]);
    await c.query(`INSERT INTO activity_daily (day, line_id, stream_type, ip, country, user_agent, sessions)
                   SELECT $1::date, line_id, stream_type, ip, country, user_agent, count(*)::int FROM line_activity WHERE ${range} GROUP BY 2,3,4,5,6`, [day, TZ]);
    await c.query('DELETE FROM activity_heat WHERE day = $1', [day]);
    await c.query(`INSERT INTO activity_heat (day, hour, line_id, sessions, seconds)
                   SELECT $1::date, EXTRACT(HOUR FROM started_at AT TIME ZONE $2)::int, line_id, count(*)::int,
                          SUM(LEAST(21600, GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ended_at, started_at + interval '10 minutes') - started_at)))))::bigint
                   FROM line_activity WHERE stream_type = 'live' AND ${range} GROUP BY 2,3`, [day, TZ]);
    await c.query('DELETE FROM activity_streams WHERE day = $1', [day]);
    await c.query(`INSERT INTO activity_streams (day, stream_id, line_id, ip, sessions, seconds)
                   SELECT $1::date, stream_id, line_id, ip, count(*)::int, SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ended_at, started_at + interval '10 minutes') - started_at))))::bigint
                   FROM line_activity WHERE stream_type = 'live' AND stream_id IS NOT NULL AND ${range} GROUP BY 2,3,4`, [day, TZ]);
    await c.query('INSERT INTO activity_rollup_days (day, built_at) VALUES ($1, now()) ON CONFLICT (day) DO UPDATE SET built_at = now()', [day]);
  });
}

const firstDay = async () => (await one(`SELECT (min(started_at) AT TIME ZONE $1)::date::text AS d FROM line_activity`, [TZ]))?.d || null;

let running = false;
export async function tickRollup() {
  if (running) return; running = true;
  try {
    const today = ymd(new Date());
    const built = new Map((await many('SELECT day::text AS day, built_at FROM activity_rollup_days')).map((r) => [r.day, r.built_at]));
    for (const day of daysToBuild({ today, first: await firstDay(), built })) { await buildDay(day); await new Promise((r) => setTimeout(r, 300)); }
    const old = new Date(); old.setDate(old.getDate() - KEEP_DAYS); const lim = ymd(old);
    for (const t of ['activity_daily', 'activity_heat', 'activity_streams', 'activity_rollup_days']) await query(`DELETE FROM ${t} WHERE day < $1`, [lim]);
  } catch (e) { console.warn('activityRollup :', e.message); } finally { running = false; }
}

/** Jours de la période [from, to[ pas encore résumés (historique en cours de préparation) */
export async function rollupPending(from, to) {
  const first = await firstDay(); if (!first) return 0;
  return (await one(`SELECT count(*)::int AS n FROM generate_series(GREATEST($1::date, $3::date), LEAST($2::date - 1, current_date), interval '1 day') g WHERE NOT EXISTS (SELECT 1 FROM activity_rollup_days r WHERE r.day = g::date)`, [from, to, first])).n;
}

export function startActivityRollup() { setTimeout(tickRollup, 20_000).unref(); setInterval(tickRollup, 5 * 60_000).unref(); }
