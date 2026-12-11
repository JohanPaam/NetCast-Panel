// Edge : relais applicatif vers le main (v2.9.16). Remplace le bloc nginx « proxy-main » (certbot, listen, server_name… trop
// de pièces mobiles) : le domaine reste un domaine ordinaire de l'edge (server_name du site principal, certificat comme les
// autres) et c'est le Node de l'edge qui relaie.
//   mode « proxy » : toute la requête est relayée au main (espace client, API Xtream, panel).
//   mode « host »  : l'edge sert lui-même l'espace client (SPA) ;
//                    seules les API (/api/*, /client/api/*) et les chemins lecteurs sont relayés au main.
// Les hôtes et leur mode sont lus en base (table domains, server_id = cet edge) toutes les 30 s.
import { request as undiciRequest } from 'undici';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { many } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { sysLog } from '../lib/logger.js';
import { getSetting } from '../lib/settings.js';
import { classify } from './domainRedirect.js';

// ---------------------------------------------------------------------------------------------------------------------
// Hébergement des services — réglage `service_hosting` = { client: <server_id> }.
//   • Espace client (SPA) : servi par le serveur qui l'héberge ; tout autre serveur qui reçoit la requête
//     (parce qu'un domaine pointe vers lui) la relaie vers ce serveur. Son API (/client/api) vit sur le main.
//   • API & flux Xtream : chaque serveur sert lui-même (lecteurs, player_api, M3U/EPG, flux).
//   • Panel admin (+ /api) : toujours le main.
// Les domaines (page Domaines) ne font que dire quel domaine dessert quels services et vers quel serveur pointe son DNS.
// ---------------------------------------------------------------------------------------------------------------------
let servers = new Map(); // id → { host, type }
let mainId = null; let lastLoad = 0;
async function loadServers() {
  try {
    const rows = await many(`SELECT id, host, type FROM servers WHERE enabled = true`);
    servers = new Map(rows.map((r) => [Number(r.id), { host: r.host, type: r.type }]));
    mainId = rows.find((r) => r.type === 'main')?.id ?? mainId;
  } catch {}
  lastLoad = Date.now();
}
export const _setServers = (rows, main) => { servers = new Map(rows.map((r) => [Number(r.id), r])); mainId = main; lastLoad = Date.now(); }; // tests
const me = () => Number(config.serverId);
const theMain = () => (config.isEdge ? Number(mainId) : me());
/** Serveur qui héberge un service : client → réglage, panel → main, api → ce serveur */
export function hostingOf(svc) {
  if (svc === 'panel') return theMain();
  if (svc === 'api') return me();
  const h = getSetting('service_hosting', null); const v = h && h[svc];
  const id = Number(v); return id && servers.has(id) ? id : theMain();
}
export const hostsClientHere = () => hostingOf('client') === me();
/** Base HTTP d'un serveur (le main par son adresse directe, un edge par son IP/hôte) */
function serverBase(id) {
  if (id === theMain()) return mainBase();
  const s = servers.get(Number(id)); if (!s) return '';
  return /^https?:\/\//i.test(s.host) ? s.host.replace(/\/$/, '') : `http://${s.host}`;
}

/** Candidats pour joindre le main : adresse DIRECTE (hôte de PostgreSQL, port 80 nginx) d'abord, puis MAIN_URL du .env */
function mainCandidates() {
  const out = [];
  try { const h = new URL(config.db.connectionString).hostname; if (h && !/^(127\.|localhost$)/.test(h)) out.push(`http://${h}`); } catch {}
  const u = String(config.mainUrl || '').trim().replace(/\/$/, ''); if (u && !out.includes(u)) out.push(u);
  return out;
}
let _main = { base: '', at: 0, probing: null };
/** Adresse du main réellement joignable (sondée via /health toutes les 5 min, ou à la demande) */
export async function resolveMainBase(force = false) {
  if (!config.isEdge) return '';
  if (!force && _main.base && Date.now() - _main.at < 300_000) return _main.base;
  if (_main.probing) return _main.probing;
  _main.probing = (async () => {
    for (const base of mainCandidates()) {
      try {
        const r = await undiciRequest(`${base}/health`, { headersTimeout: 5000, bodyTimeout: 5000 });
        const txt = await r.body.text(); if (r.statusCode === 200 && /"ok":true/.test(txt) && !/"edge":true/.test(txt)) { _main = { base, at: Date.now(), probing: null }; return base; }
      } catch {}
    }
    _main.probing = null; _main.at = Date.now();
    return _main.base || mainCandidates()[0] || '';
  })();
  return _main.probing;
}
function mainBase() { if (_main.base) return _main.base; resolveMainBase().catch(() => {}); return mainCandidates()[0] || ''; }

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host']);

async function relay(req, reply, base) {
  if (!base) return false;
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase()) && v != null) headers[k] = v;
  headers.host = req.headers.host;
  headers['x-forwarded-for'] = [req.headers['x-forwarded-for'], req.ip].filter(Boolean).join(', ');
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  headers['x-forwarded-host'] = req.headers.host;
  headers['x-iptv-edge'] = String(config.serverId);
  try {
    const r = await undiciRequest(base + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.raw, headersTimeout: 30000, bodyTimeout: 3600000, maxRedirections: 0 });
    reply.hijack();
    const out = {}; for (const [k, v] of Object.entries(r.headers)) if (!['connection', 'keep-alive', 'transfer-encoding'].includes(k)) out[k] = v;
    req.raw.socket?.setTimeout?.(0);
    reply.raw.writeHead(r.statusCode, out);
    if (req.method === 'HEAD') { r.body.resume(); reply.raw.end(); return true; }
    await pipeline(r.body, reply.raw).catch(() => { try { reply.raw.destroy(); } catch {} });
    return true;
  } catch (e) {
    if (reply.sent) return true;
    reply.code(502).type('text/plain').send(`Serveur hébergeant ce service injoignable (${base} : ${e.code || e.message})`);
    return true;
  }
}

/** Hook onRequest (tous les serveurs) : relaie la requête vers le serveur qui héberge le service demandé, si ce n'est pas celui-ci */
export function registerEdgeProxy(app) {
  loadServers(); setInterval(loadServers, 30_000).unref();
  app.addHook('onRequest', async (req, reply) => {
    if (Date.now() - lastLoad > 60_000) loadServers();
    if (req.url.startsWith('/health') || req.url.startsWith('/.well-known/') || req.url.startsWith('/api/agent/')) return;
    if (req.headers['x-iptv-edge']) return; // déjà relayée par un autre serveur : on sert ici, jamais de rebond
    const h = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (!h || h === 'localhost' || /^[\d.]+$|^\[/.test(h)) return; // accès direct par IP : jamais relayé (agents, tests)
    const svc = classify(req);
    let target = me();
    if (svc === 'panel') {
      // hors /api/ et assets : seules les pages HTML partent au main ; URL courtes de flux (/<user>/<pass>/<id>), codes courts… restent ici
      const page = req.method === 'GET' && String(req.headers.accept || '').includes('text/html') && !/\.[a-z0-9]{1,8}(\?|$)/i.test(req.url);
      if (req.url.startsWith('/api/') || req.url.startsWith('/assets/') || req.url.startsWith('/icons/') || page) target = theMain();
    } else if (svc === 'client') {
      if (/^\/client\/api\/(play\/|vod-intro\.mp4)/.test(req.url)) target = me(); // lecteur web : segments servis par le serveur qui diffuse
      else target = req.url.startsWith('/client/api/') ? theMain() : hostingOf('client');
    }

    if (!target || target === me()) return;
    const base = serverBase(target); if (!base) return;
    const done = await relay(req, reply, base); if (done) return reply;
  });
}

