// Clôture automatique des demandes d'ajout (espace client) quand le film / la série arrive au catalogue.
// Correspondance par identifiant TMDB : demande.tmdb_id = movies.tmdb_id (add_movie) ou series.tmdb_id (add_series).
//  - closeRequestsByTmdb() : appelé immédiatement par les points d'ajout (création manuelle, Boîte VOD, import massif,
//    import XUI, rattachement TMDB d'une fiche existante) ;
//  - sweep périodique (toutes les 2 min, serveur main) : filet de sécurité qui rattrape tout chemin d'ajout non instrumenté.
// Chaque demande clôturée passe en « added » et reçoit l'e-mail de statut habituel (selon les préférences du client).
import { many, query } from '../db/pool.js';
import { sysLog } from '../lib/logger.js';
import { sendRequestMail } from './clientMail.js';

const TABLE = { add_movie: 'movies', add_series: 'series' };

/** Passe les demandes en « added » et envoie l'e-mail de statut. Retourne le nombre de demandes clôturées. */
async function closeRows(rows, why) {
  if (!rows.length) return 0;
  await query(`UPDATE client_requests SET status = 'added', updated_at = now(), status_changed_at = now() WHERE id = ANY($1)`, [rows.map((r) => r.id)]);
  for (const r of rows) {
    const mail = await sendRequestMail({ ...r, status: 'added' }, 'added').catch(() => null);
    sysLog('panel', `Demande #${r.id} (${r.username}) : ${r.status} → added automatiquement (${why})${mail?.sent ? ` · e-mail envoyé à ${mail.to}` : ''}`, { meta: { request_id: r.id, tmdb_id: r.tmdb_id } });
  }
  return rows.length;
}

/**
 * Clôture les demandes d'ajout en attente pour ce TMDB ID.
 * @param {'add_movie'|'add_series'} kind
 * @param {number|string|null} tmdbId
 */
export async function closeRequestsByTmdb(kind, tmdbId) {
  const id = Number(tmdbId);
  if (!TABLE[kind] || !Number.isInteger(id) || id <= 0) return 0;
  try {
    const rows = await many(`SELECT * FROM client_requests WHERE kind = $1 AND tmdb_id = $2 AND status <> 'added'`, [kind, id]);
    return await closeRows(rows, `${TABLE[kind]} TMDB #${id} ajouté au catalogue`);
  } catch (e) { sysLog('panel', `Auto-clôture (${kind} TMDB #${id}) : ${e.message}`, { level: 'warn' }); return 0; }
}

/** Filet de sécurité : toute demande dont le TMDB ID est désormais présent (et actif) au catalogue */
export async function sweepAddedRequests() {
  let n = 0;
  for (const [kind, table] of Object.entries(TABLE)) {
    const rows = await many(`SELECT r.* FROM client_requests r WHERE r.kind = $1 AND r.status <> 'added' AND r.tmdb_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM ${table} x WHERE x.tmdb_id = r.tmdb_id AND x.enabled = true)`, [kind]);
    n += await closeRows(rows, 'présent au catalogue');
  }
  return n;
}

let timer = null;
export function startRequestAutoClose() {
  if (timer) return;
  const run = () => sweepAddedRequests().catch((e) => sysLog('panel', `Auto-clôture des demandes : ${e.message}`, { level: 'warn' }));
  setTimeout(run, 20_000).unref();
  timer = setInterval(run, 120_000); timer.unref();
}
