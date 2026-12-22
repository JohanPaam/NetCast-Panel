// Utilitaires du lecteur web : favoris et reprise de lecture (localStorage), formatage, hooks légers.
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, del } from '../lib/api.js';

const readJson = (key, fallback) => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const writeJson = (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} };

export const FAV_KEYS = { live: 'sb_fav_live', movies: 'sb_fav_movies', series: 'sb_fav_series' };

/**
 * Favoris : objet { [id]: { id, name, poster?, year?, … } } (on garde les infos d'affichage pour pouvoir lister
 * les favoris sans requête serveur). Retourne [map, toggle(item), has(id)].
 */
export function useFavorites(key) {
  const [map, setMap] = useState(() => readJson(key, {}));
  useEffect(() => {
    const h = (e) => { if (e.key === key) setMap(readJson(key, {})); };
    window.addEventListener('storage', h); return () => window.removeEventListener('storage', h);
  }, [key]);
  const toggle = useCallback((item) => {
    setMap((m) => {
      const next = { ...m };
      if (next[item.id]) delete next[item.id]; else next[item.id] = { id: item.id, name: item.name, poster: item.poster || null, year: item.year || null, rating: item.rating || null, category_id: item.category_id ?? null, at: Date.now() };
      writeJson(key, next); return next;
    });
  }, [key]);
  const has = useCallback((id) => !!map[id], [map]);
  return [map, toggle, has];
}

/** Reprise de lecture : sb_resume = { [key]: { pos, dur, at } } ; key = 'movie:ID' | 'episode:ID' */
const RESUME_KEY = 'sb_resume';
export const resumeKey = (type, id) => `${type}:${id}`;
export function getResume(key) { const all = readJson(RESUME_KEY, {}); return all[key] || null; }
// 3.21.0 — la position suit le client d'un appareil à l'autre (si l'exploitant l'a activé) : envoyée au serveur au plus toutes les 15 s,
// et tout de suite à la pause ou à la fermeture du lecteur. Le navigateur garde sa copie : c'est le repli si le serveur ne répond pas.
const DONE = 0.9; // vu à plus de 90 % = terminé
let syncOn = false, lastSent = 0, pending = null;
export const setResumeSync = (on) => { syncOn = !!on; };
const sendResume = () => { if (!pending) return; const p = pending; pending = null; lastSent = Date.now(); const [kind, id] = p.key.split(':'); post('/progress', { kind, id: Number(id), pos: p.pos, dur: p.dur }).catch(() => {}); };
export const flushResume = () => { if (syncOn) sendResume(); };
/** Positions du serveur fusionnées dans le navigateur (la plus récente gagne) ; renvoie la rangée « Continuer à regarder » */
export async function pullResume() {
  if (!syncOn) return [];
  const r = await get('/progress'); const all = readJson(RESUME_KEY, {});
  for (const p of r.positions || []) {
    const k = `${p.kind}:${p.id}`, at = new Date(p.at).getTime();
    if (all[k] && (all[k].at || 0) >= at) continue;
    if (p.dur && p.pos / p.dur > DONE) delete all[k]; else all[k] = { pos: p.pos, dur: p.dur, at };
  }
  writeJson(RESUME_KEY, all);
  return r.items || [];
}
export function dropResume(kind, id) { clearResume(`${kind}:${id}`); if (syncOn) del(`/progress/${kind}/${id}`).catch(() => {}); }
export function setResume(key, pos, dur, now = false) {
  if (syncOn) { pending = { key, pos: Math.floor(pos), dur: Math.floor(dur || 0) }; if (now || Date.now() - lastSent >= 15000) sendResume(); }
  const all = readJson(RESUME_KEY, {});
  if (dur && pos / dur > DONE) delete all[key]; else all[key] = { pos: Math.floor(pos), dur: Math.floor(dur || 0), at: Date.now() };
  // On limite la taille (les 200 entrées les plus récentes)
  const keys = Object.keys(all);
  if (keys.length > 200) keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0)).slice(0, keys.length - 200).forEach((k) => delete all[k]);
  writeJson(RESUME_KEY, all);
}
export function clearResume(key) { const all = readJson(RESUME_KEY, {}); delete all[key]; writeJson(RESUME_KEY, all); }
/** Position à proposer en reprise (> 60 s et < 95 %), sinon null */
export function resumePos(key) { const r = getResume(key); if (!r || r.pos < 60) return null; if (r.dur && r.pos / r.dur >= DONE) return null; return r.pos; }

/** Volume mémorisé */
const VOL_KEY = 'sb_volume';
export const getVolume = () => readJson(VOL_KEY, { vol: 1, muted: false });
export const saveVolume = (vol, muted) => writeJson(VOL_KEY, { vol, muted });

// ---- Formatage ----
export const fmtNum = (n) => (Number(n) || 0).toLocaleString('fr-FR');
export const fmtTime = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(sec).padStart(2, '0'); };
export const fmtDuration = (s) => { if (!s) return ''; const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`; };
export const fmtClock = (d) => (d ? new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '');
export const fmtDayLong = (d) => (d ? new Date(d).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) : '');
export const padNum = (n) => String(n ?? '').padStart(3, '0');
export const splitList = (s) => (Array.isArray(s) ? s : String(s || '').split(/\s*[,/|]\s*/)).map((x) => String(x).trim()).filter(Boolean);
export const qs = (obj) => { const p = new URLSearchParams(); Object.entries(obj).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, v); }); const s = p.toString(); return s ? `?${s}` : ''; };

// ---- Hooks ----
export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}
/** Observe un élément sentinelle (scroll infini) */
export function useIntersection(onVisible, { root = null, rootMargin = '600px' } = {}) {
  const ref = useRef(null); const cb = useRef(onVisible); cb.current = onVisible;
  useEffect(() => {
    const el = ref.current; if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) cb.current(); }, { root, rootMargin });
    io.observe(el); return () => io.disconnect();
  }, [root, rootMargin]);
  return ref;
}
/** Normalisation pour recherche locale (accents, casse) */
export const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Capacités de décodage du navigateur (envoyées avec POST /play) : HEVC 8 bits (hvc1 Main) et 10 bits (Main 10).
 *  MSE (Chrome / Edge / Firefox), ManagedMediaSource (iOS 17+), ou lecture native HLS (Safari iPhone / iPad : pas de MSE classique) */
export function browserCaps() {
  const out = { hevc: false, hevc10: false };
  try {
    const sources = [typeof MediaSource !== 'undefined' ? MediaSource : null, typeof ManagedMediaSource !== 'undefined' ? ManagedMediaSource : null].filter((m) => m && typeof m.isTypeSupported === 'function');
    const v = document.createElement('video');
    const native = !!v.canPlayType('application/vnd.apple.mpegurl');
    const can = (c) => {
      const t = `video/mp4; codecs="${c}"`;
      for (const m of sources) { try { if (m.isTypeSupported(t)) return true; } catch {} }
      if (native) { try { return !!v.canPlayType(t); } catch {} } // Safari : lecteur natif (pas via MSE)
      return false;
    };
    out.hevc = can('hvc1.1.6.L93.B0') || can('hev1.1.6.L93.B0');
    out.hevc10 = can('hvc1.2.4.L120.B0') || can('hev1.2.4.L120.B0');
  } catch {}
  return out;
}
