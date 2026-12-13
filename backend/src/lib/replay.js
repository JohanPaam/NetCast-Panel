// Replay du lecteur web (3.16.0) : décisions pures, testées telles quelles (test/v3160.test.mjs). Aucun import.

/** Plages continues de l'archive. times : débuts des fichiers minute (secondes), triés. Même règle que la fenêtre « Enregistrements ». */
export function archiveRanges(times, segSecs = 60) {
  const out = [];
  for (const t of times) { const r = out.at(-1); if (r && t - r.last <= segSecs * 2.5) { r.last = t; r.end = t + segSecs; } else out.push({ start: t, last: t, end: t + segSecs }); }
  return out.map(({ start, end }) => ({ start, end }));
}

/**
 * Le programme est-il couvert par l'archive ? start / stop / now en millisecondes, ranges = archiveRanges() (secondes).
 * Un programme en cours est jugé sur sa partie déjà diffusée. Couvert = au moins 90 % de cette partie et au moins 1 minute.
 */
export function replayCovered(start, stop, ranges, now = Date.now()) {
  const a = start / 1000, b = Math.min(stop, now) / 1000;
  if (!(b - a >= 60)) return false;
  let covered = 0;
  for (const r of ranges) { const x = Math.max(a, r.start), y = Math.min(b, r.end); if (y > x) covered += y - x; }
  return covered >= 60 && covered >= (b - a) * 0.9;
}

/**
 * Contrôle d'accès du replay. Retourne null si la lecture est permise, sinon { code, error }.
 * status : lineStatus(line) ; inBouquet : la chaîne est dans les bouquets de la line ; stream : ligne de la base (ou null) ;
 * hours : durée de catch-up de la chaîne ; start / stop (ms) : période demandée (omis pour la simple liste des programmes).
 */
export function replayRefusal({ status, inBouquet, stream, hours, start, stop, now = Date.now() }) {
  if (status !== 'Active') return { code: 403, error: status === 'Expired' ? 'Abonnement expiré' : 'Abonnement désactivé' };
  if (!inBouquet) return { code: 403, error: 'Chaîne hors de votre abonnement' };
  if (!stream || !(hours > 0)) return { code: 404, error: 'Replay indisponible pour cette chaîne' };
  if (start === undefined && stop === undefined) return null;
  if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= start || stop - start > 24 * 3600e3) return { code: 400, error: 'Période invalide' };
  if (start >= now) return { code: 400, error: 'Ce programme n\'a pas encore commencé' };
  if (start < now - hours * 3600e3 - 3600e3) return { code: 404, error: 'Ce programme n\'est plus disponible en replay' };
  return null;
}

/** Fichiers minute couvrant la période. files : [{ t }] (ms) triés */
export const chooseSegments = (files, startMs, endMs, segMs) => files.filter((x) => x.t + segMs > startMs && x.t < endMs);

/** Playlist HLS (VOD) des fichiers minute, comme la variante HLS du replay des applications. urlOf(x) : adresse d'un fichier. */
export function replayPlaylist(chosen, segMs, startMs, urlOf) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(segMs / 1000) + 10}`, '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-INDEPENDENT-SEGMENTS'];
  const offset = Math.max(0, (startMs - chosen[0].t) / 1000);
  if (offset >= 1) lines.push(`#EXT-X-START:TIME-OFFSET=${offset.toFixed(1)},PRECISE=YES`);
  chosen.forEach((x, i) => { if (i) lines.push('#EXT-X-DISCONTINUITY'); const next = chosen[i + 1]; const dur = next ? Math.max(1000, next.t - x.t) / 1000 : segMs / 1000; lines.push(`#EXTINF:${dur.toFixed(3)},`, urlOf(x)); });
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n') + '\n';
}
