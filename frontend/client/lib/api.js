// Client HTTP de l'espace client : JWT (localStorage sb_client_token), chemin absolu /client/api quel que soit le base du routeur.
import { STR } from '../strings.js';

const TOKEN_KEY = 'sb_client_token';
const API = '/client/api';

export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
export const setToken = (tok) => { try { if (tok) localStorage.setItem(TOKEN_KEY, tok); else localStorage.removeItem(TOKEN_KEY); } catch {} };

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const tok = getToken();
  if (tok) headers.authorization = `Bearer ${tok}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try { res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error(STR.errNetwork), { status: 0 }); }
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (res.status === 401 && tok && path !== '/login') { setToken(null); window.dispatchEvent(new Event('client:logout')); throw Object.assign(new Error(STR.errSession), { status: 401 }); }
  if (!res.ok) {
    const msg = res.status === 429 ? STR.errRateLimit : (data && typeof data.error === 'string' ? data.error : STR.errGeneric(res.status));
    throw Object.assign(new Error(msg), { status: res.status, data });
  }
  return data;
}
export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: 'POST', body });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = (p) => api(p, { method: 'DELETE' });

export const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('fr-FR') : '');
export const fmtDate = (d) => (d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
