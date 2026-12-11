// Helpers communs streams / films / séries : catégories multiples et appartenance aux bouquets
import { query, many } from '../db/pool.js';
import { cacheDelPattern } from './redis.js';

const COL = { stream: 'stream_ids', movie: 'movie_ids', series: 'series_ids' };

/** Normalise category_ids (+ category_id principal) à partir du body */
export function normalizeCategories(b) {
  let ids = b.category_ids;
  if (ids === undefined && b.category_id !== undefined) ids = b.category_id ? [b.category_id] : [];
  if (ids === undefined) return {};
  ids = [...new Set((Array.isArray(ids) ? ids : [ids]).map(Number).filter((n) => n > 0))];
  return { category_ids: ids, category_id: ids[0] ?? null };
}

/** IDs des bouquets contenant un élément */
export async function bouquetsOf(kind, id) {
  return (await many(`SELECT id FROM bouquets WHERE $1 = ANY(${COL[kind]})`, [Number(id)])).map((r) => r.id);
}

/** Remplace l'ensemble des bouquets d'un élément */
export async function syncBouquets(kind, id, bouquetIds) {
  if (!Array.isArray(bouquetIds)) return;
  const col = COL[kind]; id = Number(id);
  const want = new Set(bouquetIds.map(Number));
  const current = new Set(await bouquetsOf(kind, id));
  for (const b of want) if (!current.has(b)) await query(`UPDATE bouquets SET ${col} = array_append(${col}, $2) WHERE id = $1 AND NOT ($2 = ANY(${col}))`, [b, id]);
  for (const b of current) if (!want.has(b)) await query(`UPDATE bouquets SET ${col} = array_remove(${col}, $2) WHERE id = $1`, [b, id]);
  await cacheDelPattern('line:content:*');
}

/** Ajoute / retire plusieurs éléments à des bouquets (édition de masse) */
export async function bulkBouquets(kind, ids, { add = [], remove = [], set } = {}) {
  const col = COL[kind]; ids = ids.map(Number);
  if (Array.isArray(set)) {
    const all = (await many('SELECT id FROM bouquets')).map((r) => r.id);
    add = set.map(Number); remove = all.filter((b) => !add.includes(b));
  }
  // ajout en fin de liste, sans toucher à l'ordre existant du bouquet (array_agg(DISTINCT …) le réordonnait)
  for (const b of add.map(Number)) await query(`UPDATE bouquets SET ${col} = ${col} || COALESCE((SELECT array_agg(x) FROM unnest($2::int[]) x WHERE NOT (x = ANY(${col}))), '{}') WHERE id = $1`, [b, ids]);
  for (const b of remove.map(Number)) await query(`UPDATE bouquets SET ${col} = COALESCE((SELECT array_agg(x) FROM unnest(${col}) x WHERE NOT (x = ANY($2::int[]))), '{}') WHERE id = $1`, [b, ids]);
  await cacheDelPattern('line:content:*');
}

/** Sous-requête SQL : tableau des bouquets d'un élément (pour les listes) */
export const bouquetIdsSql = (kind, alias) => `(SELECT COALESCE(array_agg(b.id ORDER BY b.id), '{}') FROM bouquets b WHERE ${alias}.id = ANY(b.${COL[kind]})) AS bouquet_ids`;
/** Sous-requête SQL : noms des catégories */
export const categoryNamesSql = (alias) => `(SELECT COALESCE(array_agg(c.name ORDER BY array_position(${alias}.category_ids, c.id)), '{}') FROM categories c WHERE c.id = ANY(${alias}.category_ids)) AS category_names`;

/** Bouquets par défaut pour les ajouts VOD (boîte VOD, pages surveillées, import) : réglage inbox_movie_bouquets /
 *  inbox_series_bouquets (ids) ; à défaut, détection par nom : « NetCast » + « Movies Only » / « Séries Only ». */
export async function defaultVodBouquets(kind) {
  const { getSetting } = await import('./settings.js');
  const key = kind === 'movie' ? 'inbox_movie_bouquets' : 'inbox_series_bouquets';
  const set = getSetting(key, null);
  if (Array.isArray(set) && set.length) return set.map(Number).filter(Boolean);
  const rows = await many('SELECT id, name FROM bouquets');
  const re = kind === 'movie' ? /movies?\s*only|films?\s*only|films?\s*seulement/i : /s[ée]ries?\s*only|s[ée]ries?\s*seulement/i;
  return rows.filter((b) => /netcast/i.test(b.name) || re.test(b.name)).map((b) => b.id);
}
export async function applyDefaultBouquets(kind, id) {
  const ids = await defaultVodBouquets(kind);
  if (!ids.length) return [];
  const col = COL[kind];
  for (const b of ids) await query(`UPDATE bouquets SET ${col} = array_append(${col}, $2) WHERE id = $1 AND NOT ($2 = ANY(${col}))`, [b, Number(id)]);
  await cacheDelPattern('line:content:*').catch(() => {});
  return ids;
}
