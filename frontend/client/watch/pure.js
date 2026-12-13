// Fonctions pures du lecteur web (3.16.0), sans import : testées telles quelles par backend/test/v3160.test.mjs.

const toSecs = (s) => { const p = s.split(':'); return p.length === 3 ? Number(p[0]) * 3600 + Number(p[1]) * 60 + Number(p[2]) : Number(p[0]) * 60 + Number(p[1]); };
const fromSecs = (t) => { const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`; };
const TIMING = /^((?:\d+:)?\d{2}:\d{2}\.\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}\.\d{3})(.*)$/;

/**
 * Décale les sous-titres WebVTT de delta secondes (négatif = plus tôt). Les répliques terminées avant 0 sont retirées.
 * Sert quand la vidéo ne commence pas au début du fichier (reprise de lecture, changement de piste audio).
 */
export function shiftVtt(text, delta) {
  const blocks = String(text || '').replace(/\r/g, '').split(/\n{2,}/);
  if (!delta) return blocks.join('\n\n');
  const out = [];
  for (const b of blocks) {
    const lines = b.split('\n'); const i = lines.findIndex((l) => TIMING.test(l));
    if (i < 0) { out.push(b); continue; }
    const m = TIMING.exec(lines[i]); const start = toSecs(m[1]) + delta, end = toSecs(m[2]) + delta;
    if (end <= 0) continue;
    lines[i] = `${fromSecs(Math.max(0, start))} --> ${fromSecs(end)}${m[3]}`;
    out.push(lines.join('\n'));
  }
  return out.join('\n\n');
}

const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Jours proposés en replay (heure locale) : aujourd'hui puis les jours précédents, jusqu'à la durée de catch-up (heures) */
export function replayDays(hours, now = Date.now()) {
  const out = []; const first = new Date(now - hours * 3600e3); const d = new Date(now);
  for (let i = 0; i < 31; i++) { out.push({ key: dayKey(d), date: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), index: i }); if (dayKey(d) === dayKey(first)) break; d.setDate(d.getDate() - 1); }
  return out;
}

/** Programmes d'un jour (clé de replayDays) : ceux qui commencent ce jour-là, en heure locale */
export const programmesOfDay = (programmes, key) => (programmes || []).filter((p) => dayKey(new Date(p.start)) === key);
