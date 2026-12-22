// 3.21.0 — règles pures de l'espace client (aucun accès base ni réseau : testables seules) :
// verdict du test de connexion, rappel d'expiration à envoyer, reprise de lecture.

// ---------- test de connexion ----------
export const SPEED_MAX_MS = 10_000;          // durée maximale d'une mesure
export const SPEED_MAX_BYTES = 25 * 1024 * 1024; // volume maximal d'une mesure
export const SPEED_PER_HOUR = 5;             // tests par heure et par compte
const HD_OK = 10, HD_MIN = 5;                // Mbps : confortable pour la HD / minimum pour la HD

/** Nettoie une mesure envoyée par le navigateur (on ne fait pas confiance aux nombres reçus) */
export function cleanMeasure(m) {
  const n = (v, max) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.min(max, Math.round(x * 10) / 10) : null; };
  return { latency_ms: n(m?.latency_ms, 60_000), mbps: n(m?.mbps, 10_000), error: m?.error ? String(m.error).slice(0, 80) : null };
}

/**
 * Verdict en clair d'après les mesures par serveur [{ latency_ms, mbps, error }] :
 * level = 'ok' (suffit pour la HD) | 'limit' (limite) | 'bad' (insuffisante) | 'none' (aucune mesure) ; advice = conseil court.
 * On juge sur le MEILLEUR serveur : c'est vers lui que le client peut être envoyé.
 */
export function speedVerdict(results = []) {
  const ok = results.filter((r) => r && !r.error && Number(r.mbps) > 0);
  if (!ok.length) return { level: 'none', mbps: null, latency_ms: null, advice: 'retry' };
  const best = ok.reduce((a, b) => (Number(b.mbps) > Number(a.mbps) ? b : a));
  const mbps = Number(best.mbps), lat = best.latency_ms == null ? null : Number(best.latency_ms);
  const level = mbps >= HD_OK ? 'ok' : mbps >= HD_MIN ? 'limit' : 'bad';
  // conseil : latence élevée → VPN ou réseau mobile ; débit faible → Wi-Fi ; tout va bien → rien
  const advice = lat != null && lat > 250 ? 'vpn' : level === 'bad' ? 'wifi' : level === 'limit' ? 'wifi_or_mobile' : 'none';
  return { level, mbps, latency_ms: lat, advice };
}

// ---------- rappel d'expiration ----------
const DAY = 86400e3;
export const uniqDays = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= 365))].sort((a, b) => b - a);

/**
 * Quel rappel envoyer à cette line maintenant ? → { tier, days_left } ou null.
 *  line : { exp_date, enabled, is_trial, email } ; days : paliers en jours (ex. [7, 3, 1]) ; dayOf : message le jour de l'expiration (palier 0)
 *  sent : paliers déjà envoyés POUR CETTE DATE DE FIN ([7, 3]) — un renouvellement change la date, donc remet les paliers à zéro
 *  optOut : le client s'est désinscrit ; trials : prévenir aussi les essais.
 * Un seul envoi par palier ; si plusieurs paliers sont dépassés d'un coup (panel arrêté, line créée tard), seul le plus proche part.
 */
export function reminderDue(line, { days = [7, 3, 1], dayOf = true, sent = [], optOut = false, trials = false } = {}, now = Date.now()) {
  if (!line?.exp_date || !line.email || line.enabled === false || optOut) return null;
  if (line.is_trial && !trials) return null;
  const left = new Date(line.exp_date).getTime() - now; const done = new Set(sent.map(Number));
  if (left <= 0) return dayOf && left > -DAY && !done.has(0) ? { tier: 0, days_left: 0 } : null; // le jour de l'expiration seulement
  const due = uniqDays(days).filter((n) => left <= n * DAY); // paliers atteints, du plus large au plus proche
  if (!due.length) return null;
  const tier = due[due.length - 1];
  // un palier plus proche (ou celui-ci) déjà envoyé : on ne revient pas en arrière
  if ([...done].some((n) => n <= tier)) return null;
  return { tier, days_left: Math.max(1, Math.ceil(left / DAY)) };
}

// ---------- reprise de lecture ----------
export const DONE_RATIO = 0.9;      // vu à plus de 90 % = terminé
export const RESUME_MIN_S = 60;     // en dessous d'une minute, rien à reprendre
export const PROGRESS_KEEP_DAYS = 183; // positions gardées 6 mois

/** 'none' (à peine commencé) | 'resume' (à reprendre) | 'done' (terminé) */
export function progressState(pos, dur) {
  const p = Number(pos) || 0, d = Number(dur) || 0;
  if (d > 0 && p / d >= DONE_RATIO) return 'done';
  return p >= RESUME_MIN_S ? 'resume' : 'none';
}
/** Position reçue du lecteur → valeurs sûres, ou null si inutilisable */
export function cleanProgress(b) {
  const kind = b?.kind === 'movie' || b?.kind === 'episode' ? b.kind : null; const id = Number(b?.id), pos = Math.floor(Number(b?.pos)), dur = Math.floor(Number(b?.dur) || 0);
  if (!kind || !Number.isInteger(id) || id <= 0 || !Number.isFinite(pos) || pos < 0 || pos > 86400 || dur < 0 || dur > 86400) return null;
  return { kind, id, pos: dur ? Math.min(pos, dur) : pos, dur };
}
/** Épisode suivant d'une série (ordre saison puis épisode), ou null après le dernier */
export function nextEpisode(episodes, currentId) {
  const list = [...episodes].sort((a, b) => a.season - b.season || a.episode - b.episode || a.id - b.id);
  const i = list.findIndex((e) => e.id === Number(currentId));
  return i >= 0 && i < list.length - 1 ? list[i + 1] : null;
}
/**
 * Rangée « Continuer à regarder ». rows : positions de la line [{ kind, id, pos, dur, at, series_id? }] ;
 * episodesBySeries : { [series_id]: [{ id, season, episode }] }. Une entrée par film et UNE par série (sa position la plus récente) :
 * épisode à reprendre, ou épisode suivant si le dernier regardé est terminé. Plus récent d'abord.
 */
export function continueList(rows, episodesBySeries = {}, max = 20) {
  const out = []; const seenSeries = new Set();
  for (const r of [...rows].sort((a, b) => new Date(b.at) - new Date(a.at))) {
    const st = progressState(r.pos, r.dur);
    if (r.kind === 'movie') { if (st === 'resume') out.push({ kind: 'movie', id: r.id, pos: r.pos, dur: r.dur, at: r.at }); continue; }
    if (seenSeries.has(r.series_id)) continue; // seule la position la plus récente de la série compte
    seenSeries.add(r.series_id);
    if (st === 'resume') out.push({ kind: 'episode', id: r.id, series_id: r.series_id, pos: r.pos, dur: r.dur, at: r.at });
    else if (st === 'done') { const n = nextEpisode(episodesBySeries[r.series_id] || [], r.id); if (n) out.push({ kind: 'episode', id: n.id, series_id: r.series_id, pos: 0, dur: 0, at: r.at, next: true }); }
  }
  return out.slice(0, max);
}
