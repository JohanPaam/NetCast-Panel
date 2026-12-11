// Politique par domaine (main et edges) — v2.9.21/22 :
//   • redirect_to : 301 vers un autre domaine, même chemin (ex. ancien.exemple.com → nouveau.exemple.com)
//   • services    : liste des services autorisés sur le domaine (NULL = tout) — client (espace client), showcase (site vitrine),
//                   api (API & flux Xtream, lecteurs, M3U/EPG, MAG), panel (panel admin + /api). Le reste répond 404.
// Hook onRequest placé avant le relais edge et avant les routes ; la table domains est relue toutes les 30 s.
import { many } from '../db/pool.js';
import { roleDomains, reqHost } from '../lib/settings.js';
import { servicesOfHost, apiServedHere } from '../lib/servicesConfig.js';
import { config } from '../config.js';

export const SERVICES = ['client', 'api', 'panel'];
let redirects = new Map(); // host → { to, https }
let known = new Set();     // tous les domaines approuvés (toutes machines) : un hôte connu ne sert que les services où il est coché
let lastLoad = 0;
async function load() {
  try {
    const rows = await many(`SELECT d.name, d.redirect_to, t.force_https AS t_force, t.ssl_status AS t_ssl FROM domains d LEFT JOIN domains t ON lower(t.name) = lower(d.redirect_to) WHERE d.status='approved'`);
    const r = new Map(); const k = new Set();
    for (const d of rows) {
      const h = String(d.name).toLowerCase(); k.add(h);
      if (d.redirect_to) r.set(h, { to: String(d.redirect_to).toLowerCase(), https: !!d.t_force || d.t_ssl === 'ok' });
    }
    redirects = r; known = k;
  } catch {}
  lastLoad = Date.now();
}
export const _setRedirects = (m) => { redirects = new Map(Object.entries(m)); lastLoad = Date.now(); }; // tests
export const _setKnown = (arr) => { known = new Set(arr); lastLoad = Date.now(); };
export const reloadRedirects = () => load();

// Classement d'une requête par service
const API_RE = /^\/(live\/|movie\/|series\/|timeshift\/|streaming\/|play\/|c\/|hls\/|internal\/|wrapped\/|stalker_portal\/|portal\/|vod-intro\.mp4)|^\/(player_api|panel_api|get|xmltv|api|enigma2|portal|stalker_portal)\.php|^\/player_api(\?|$)/;
export function classify(req) {
  const u = req.url;
  if (u.startsWith('/client/api/') || u === '/client' || u.startsWith('/client/')) return 'client';
  if (u.startsWith('/api/')) return 'panel';
  if (API_RE.test(u)) return 'api';
  const h = reqHost(req);
  if (roleDomains('client').includes(h)) return 'client';
  return 'panel';
}

export function registerDomainRedirect(app) {
  load(); setInterval(load, 30_000).unref();
  app.addHook('onRequest', async (req, reply) => {
    if (Date.now() - lastLoad > 60_000) load();
    const host = reqHost(req); if (!host) return;
    if (req.url.startsWith('/.well-known/') || req.url.startsWith('/health') || req.url.startsWith('/api/agent/')) return;
    const r = redirects.get(host);
    if (r && r.to !== host) {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
      const scheme = r.https ? 'https' : proto === 'https' ? 'https' : 'http';
      return reply.code(301).header('Location', `${scheme}://${r.to}${req.url}`).header('Cache-Control', 'no-store').send();
    }
    const allowed = servicesOfHost(host, known); if (allowed === null) return; // IP / hôte inconnu : pas de restriction
    if (allowed.includes('panel')) return; // domaine du panel admin : tout est accessible (aperçus du builder, /client/, API…)
    const svc = classify(req);
    const html = String(req.headers.accept || '').includes('text/html');
    let ok = allowed.includes(svc);
    if (ok && svc === 'api' && !apiServedHere(config.serverId)) ok = false; // ce serveur n'est pas coché pour l'API & flux
    if (ok) return;
    // domaine « espace client » : « / » et les pages inconnues vont à l'espace client (le hook SPA s'en charge) plutôt qu'une 404
    if (svc === 'panel' && allowed.includes('client') && html && req.method === 'GET') return;
    return reply.code(404).type(html ? 'text/html; charset=utf-8' : 'application/json').send(html ? `<!doctype html><title>404</title><p style="font-family:system-ui;margin:3em">404 — ${host} ne sert pas ce service</p>` : { error: 'Not found' });
  });
}
