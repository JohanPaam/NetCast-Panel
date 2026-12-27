import { locale, t } from './i18n.js';
// Client API : JWT en mémoire + localStorage, refresh automatique, helpers
// 3.25 — aperçu « voir le panel comme ce compte » : jeton en lecture seule reçu dans l'adresse (#view=…), gardé pour CET onglet seulement
// (sessionStorage). Les autres onglets gardent la session du superadmin ; rien n'est écrit dans localStorage pendant l'aperçu.
const VIEW = (() => { try { const m = /^#view=(.+)$/.exec(window.location.hash); if (m) { sessionStorage.setItem('view_access', m[1]); window.history.replaceState(null, '', window.location.pathname); } return sessionStorage.getItem('view_access'); } catch { return null; } })();
export const viewOnly = () => !!VIEW;
export const endView = () => { try { sessionStorage.removeItem('view_access'); } catch {} window.close(); window.location.href = '/'; };
let access = VIEW || localStorage.getItem('access') || null;
let refresh = VIEW ? null : localStorage.getItem('refresh') || null;
let refreshing = null;

export const setTokens = (a, r) => {
  if (VIEW) { if (!a) endView(); return; }
  access = a; refresh = r;
  if (a) localStorage.setItem('access', a); else localStorage.removeItem('access');
  if (r) localStorage.setItem('refresh', r); else localStorage.removeItem('refresh');
};
export const getAccess = () => access;

// Plusieurs onglets : les jetons sont partagés via localStorage ; un autre onglet peut déjà avoir rafraîchi
window.addEventListener('storage', (e) => { if (VIEW) return; if (e.key === 'access') access = e.newValue; if (e.key === 'refresh') refresh = e.newValue; });
async function doRefresh() {
  const stored = localStorage.getItem('refresh'); if (stored && stored !== refresh) { refresh = stored; access = localStorage.getItem('access'); }
  if (!refresh) throw new Error('no refresh');
  if (!refreshing) {
    refreshing = fetch('/api/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh }) })
      .then(async (r) => { if (!r.ok) throw new Error('refresh failed'); const j = await r.json(); setTokens(j.access, j.refresh); return j; })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

export async function api(path, { method = 'GET', body, raw = false, retry = true } = {}) {
  const headers = {};
  if (access) headers.authorization = `Bearer ${access}`;
  let payload = body;
  if (body && !(body instanceof FormData)) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`/api${path}`, { method, headers, body: payload });
  if (res.status === 401 && VIEW) { endView(); throw new Error(t('Aperçu terminé')); } // jeton d'aperçu expiré (15 minutes)
  if (res.status === 401 && retry && refresh) {
    try { await doRefresh(); return api(path, { method, body, raw, retry: false }); }
    catch { setTokens(null, null); window.dispatchEvent(new Event('auth:logout')); throw new Error('Session expirée'); }
  }
  if (raw) return res;
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw Object.assign(new Error(data?.error ? t(data.error) : t('Erreur {0}', res.status)), { status: res.status, data });
  return data;
}

export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: 'POST', body });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = (p) => api(p, { method: 'DELETE' });

export const qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };

// ---- formatage ----
export const fmtDate = (d) => (d ? new Date(d).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : '—');
export const fmtDay = (d) => (d ? new Date(d).toLocaleDateString(locale()) : t('Illimité'));
export const fmtBytes = (b) => { if (!b && b !== 0) return '—'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let n = Number(b); while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; };
export const fmtBps = (b) => { if (!b && b !== 0) return '—'; const u = ['bps', t('Kbps'), t('Mbps'), t('Gbps')]; let i = 0; let n = Number(b); while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; };
export const fmtDuration = (s) => { s = Math.floor(Number(s) || 0); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}j ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };
export const daysLeft = (d) => (d ? Math.ceil((new Date(d) - Date.now()) / 86400e3) : null);
