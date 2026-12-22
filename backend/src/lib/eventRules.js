// 3.20.0 — règles pures du mode événement (aucun accès base ni réseau : testables seules).
// États gardés en base : planned → prestart → running → ending → done. Le moteur ne décide que d'après l'état gardé et l'heure :
// un redémarrage du panel au milieu d'un événement ne le perd pas (l'état est en base) et ne le rejoue pas (l'étape faite n'est pas refaite).

export const DRAIN_MAX_MS = 2 * 3600e3; // fin d'événement : au plus 2 h d'attente des derniers lecteurs avant de remettre l'état d'avant
const MIN = 60e3;

/** Où en est l'événement d'après l'heure seule : planned | prestart | running | ending */
export function eventPhase(ev, now) {
  const start = new Date(ev.starts_at).getTime(), end = new Date(ev.ends_at).getTime() + (Number(ev.revert_minutes) || 0) * MIN;
  if (now >= end) return 'ending';
  if (now >= start) return 'running';
  if (now >= start - (Number(ev.prestart_minutes) || 0) * MIN) return 'prestart';
  return 'planned';
}

/**
 * Que faire maintenant ? → { phase, steps, next } ; steps dans l'ordre parmi :
 *  start_streams (démarrer les chaînes), activate (lines et serveurs), keepalive (garder les chaînes allumées),
 *  revert (remettre l'état d'avant), missed (événement entièrement passé pendant que le panel était arrêté : rien n'est fait).
 */
export function eventDecision(ev, now) {
  const phase = eventPhase(ev, now); const state = ev.state || 'planned';
  const out = (steps, next = state) => ({ phase, steps, next });
  if (state === 'done' || state === 'cancelled') return out([]);
  if (state === 'ending') return out(['revert']);
  if (state === 'planned') {
    if (phase === 'planned') return out([]);
    if (phase === 'prestart') return out(['start_streams', 'keepalive'], 'prestart');
    if (phase === 'running') return out(['start_streams', 'activate', 'keepalive'], 'running'); // panel arrêté pendant le pré-démarrage : rattrapage
    return out(['missed'], 'done');
  }
  if (phase === 'ending') return out(['revert'], 'ending');
  if (state === 'prestart' && phase === 'running') return out(['activate', 'keepalive'], 'running');
  return out(['keepalive']); // en cours (ou début repoussé après coup) : rien n'est rejoué
}

/**
 * Ressources (lines ou serveurs) dont l'événement devient responsable : celles qu'il active lui-même, plus celles qu'un autre
 * événement en cours a activées avant lui. C'est ce qui fait tenir un chevauchement : le dernier à finir remet l'état d'avant.
 */
export function claim(wanted, changedNow, others = []) {
  const held = new Set(others.flat().map(Number)); const mine = new Set(changedNow.map(Number));
  return wanted.map(Number).filter((id) => mine.has(id) || held.has(id));
}
/** À la fin : ce qu'il faut vraiment remettre maintenant = ce dont on est responsable, moins ce qu'un autre événement en cours utilise encore */
export function release(mine, others = []) {
  const held = new Set(others.flat().map(Number));
  return { now: mine.map(Number).filter((id) => !held.has(id)), kept: mine.map(Number).filter((id) => held.has(id)) };
}

/** On ne remet que ce que l'événement a changé, qui est toujours dans l'état qu'il a posé, et que personne n'a modifié à la main depuis */
export function revertAction({ stillOn, touchedByHand, viewers = 0, waitedMs = 0, gentle = false }) {
  if (!stillOn) return 'skip';            // déjà remis (ou changé) par quelqu'un : rien à faire
  if (touchedByHand) return 'leave';      // modifié à la main pendant l'événement : laissé tel quel
  if (gentle && viewers > 0 && waitedMs < DRAIN_MAX_MS) return 'wait'; // des lecteurs sont encore là : on n'accepte plus de nouveaux, on attend
  return 'revert';
}

/** Contrôle d'une fiche d'événement avant enregistrement → message d'erreur ou null */
export function validateEvent(b, now = Date.now()) {
  const name = String(b?.name || '').trim(); const s = new Date(b?.starts_at).getTime(), e = new Date(b?.ends_at).getTime();
  if (!name) return 'Nom de l\'événement obligatoire';
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 'Dates de début et de fin obligatoires';
  if (e <= s) return 'La fin doit être après le début';
  if (e <= now) return 'La fin de l\'événement est déjà passée';
  if (e - s > 48 * 3600e3) return 'Un événement dure 48 heures au plus';
  for (const k of ['prestart_minutes', 'revert_minutes']) { const n = Number(b?.[k] ?? 0); if (!Number.isInteger(n) || n < 0 || n > 240) return 'Les délais vont de 0 à 240 minutes'; }
  const n = ['stream_ids', 'line_ids', 'server_ids'].reduce((a, k) => a + (Array.isArray(b?.[k]) ? b[k].length : 0), 0);
  if (!n) return 'Choisissez au moins une chaîne, une line ou un serveur';
  return null;
}
