// Versions du panel : comparaison, lecture de la dernière release publiée, état d'une mise à jour (fonctions sans base ni Redis, testées).
import { UPDATE_REPO, UPDATE_PRIVATE } from './edition.js';

/** Numéro de version accepté partout (assistant root compris) : vX.Y.Z, rien d'autre. */
export const isTag = (s) => typeof s === 'string' && /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(s);

/** 1 si a est plus récente que b, -1 si plus ancienne, 0 si égales (3.14.10 est plus récente que 3.14.9). */
export function cmpVersions(a, b) {
  const p = (v) => String(v).replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  return 0;
}

/** Dernière release publiée du dépôt de l'édition : { latest, published_at, notes }. Les erreurs sont en clair et ne contiennent jamais le jeton. */
export async function fetchLatest({ token = '', fetchFn = fetch } = {}) {
  let r;
  try {
    r = await fetchFn(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'panel-update-check', ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(8000) });
  } catch (e) {
    throw new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'GitHub ne répond pas (délai dépassé)' : `GitHub injoignable${e?.cause?.code ? ` (${e.cause.code})` : ''}`);
  }
  if (r.status === 401) throw new Error('GitHub refuse le jeton (401) : jeton invalide ou expiré');
  if (r.status === 404) throw new Error(UPDATE_PRIVATE ? 'Release introuvable (404) : le jeton n\'a pas accès au dépôt, ou aucune release n\'est publiée' : 'Aucune release publiée (404)');
  if (r.status === 403 || r.status === 429) throw new Error(`GitHub limite les requêtes (${r.status}) : réessayez plus tard`);
  if (!r.ok) throw new Error(`GitHub a répondu ${r.status}`);
  const j = await r.json().catch(() => null);
  if (!isTag(j?.tag_name)) throw new Error('Dernière release : numéro de version inattendu');
  return { latest: j.tag_name.slice(1), published_at: j.published_at || null, notes: String(j.body || '').slice(0, 20000) };
}

/**
 * État affiché d'une mise à jour : étapes du service (backup, launch) puis celles de l'assistant root (download, verify, install, done).
 *  - run   : ce que le service a noté au lancement { version, from, started, step, status, error, backup }
 *  - state : fichier écrit par l'assistant { version: 'vX.Y.Z', step, status: running|failed|ok, error, at (s) }
 */
export function mergeRun(run, state, now = Date.now()) {
  if (!run) return null;
  const out = { version: run.version, from: run.from, started_at: run.started, backup: run.backup || null, step: run.step, status: run.status, error: run.error || null };
  if (run.step === 'helper') {
    const mine = state && state.version === `v${run.version}` && state.at * 1000 >= run.started - 5000;
    Object.assign(out, mine ? { step: state.step, status: state.status === 'ok' ? 'done' : state.status, error: state.error || null } : { step: 'download', status: 'running' });
  }
  // 3.18.0 — étape de sauvegarde : avancement, sauvegarde passée, et processus disparu (panel redémarré pendant la sauvegarde)
  if (run.step === 'backup' && run.status === 'running' && run.progress) out.progress = run.progress;
  if (run.backup_skipped) out.backup_skipped = true;
  if (out.status === 'running' && run.step === 'backup' && run.beat && now - run.beat > 60e3) Object.assign(out, { status: 'failed', error: 'La sauvegarde s\'est interrompue (panel redémarré ?). Rien n\'a été installé.' });
  if (out.status === 'running' && now - run.started > 45 * 60e3) Object.assign(out, { status: 'failed', error: 'Aucune nouvelle de la mise à jour depuis 45 minutes' });
  return out;
}
