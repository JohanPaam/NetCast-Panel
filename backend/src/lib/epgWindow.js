// EPG : durée de conservation des programmes passés et remplacement des programmes à l'import (3.16.0).
// Aucun import : ces fonctions sont testées telles quelles (test/v3160.test.mjs).

/** Durée de catch-up d'une chaîne, en heures (0 = pas de catch-up) */
export const archiveHours = (s) => Number(s?.tv_archive_hours) || Number(s?.tv_archive_duration) * 24 || 0;

/** Jours de programmes passés à garder : la plus longue durée de catch-up des chaînes + 1 jour de marge, 2 jours au minimum */
export function epgKeepDays(maxArchiveHours) {
  const h = Number(maxArchiveHours);
  return Math.max(2, (h > 0 ? Math.ceil(h / 24) : 0) + 1);
}

/**
 * Après l'insertion des programmes d'une source (ceux dont l'id dépasse lastOld) : retire les anciens programmes qu'ils remplacent.
 * Les programmes passés que la source ne fournit plus sont gardés (le replay en a besoin) ; la purge périodique les retire plus tard.
 * db : client PostgreSQL (méthode query).
 */
export async function replaceOldProgrammes(db, sourceId, lastOld) {
  // chaîne fournie par la source : tout ce qui commence à partir de son premier programme fourni est remplacé (pas de doublon)
  await db.query(`DELETE FROM epg_programmes o USING (SELECT channel_id, min(start_at) AS first FROM epg_programmes WHERE source_id = $1 AND id > $2 GROUP BY channel_id) n
    WHERE o.source_id = $1 AND o.id <= $2 AND o.channel_id = n.channel_id AND o.start_at >= n.first`, [sourceId, lastOld]);
  // programme pas encore terminé que la source ne fournit plus (chaîne retirée de la source) : supprimé, comme avant
  await db.query('DELETE FROM epg_programmes WHERE source_id = $1 AND id <= $2 AND stop_at > now()', [sourceId, lastOld]);
}
