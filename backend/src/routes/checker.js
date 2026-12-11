// /api/checker : IPTV Checker (état de lines Xtream, test des chaînes d'une playlist M3U)
import { audit } from '../lib/logger.js';
import { lineStatus, loadPlaylist, playlistChannels, checkChannel, pool } from '../services/checker.js';

const list = (v, max) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/\s+/)).map((x) => String(x).trim()).filter(Boolean))].slice(0, max);

export default async function checkerRoutes(app) {
  const admin = app.requireRole('admin');
  /** { links: [...] } (50 maximum) → état de chaque line */
  app.post('/status', { preHandler: admin }, async (req) => { const links = list(req.body?.links, 50); await audit(req, 'checker.status', 'checker', null, { count: links.length }); return pool(links, 8, lineStatus); });
  /** { urls: [...] } (10 playlists maximum) → catégories de chaque playlist */
  app.post('/playlists', { preHandler: admin }, async (req) => pool(list(req.body?.urls, 10), 3, (url) => loadPlaylist(url, !!req.body?.refresh).then((r) => ({ url, ...r }), (e) => ({ url, error: e.message }))));
  app.get('/playlists/:id/channels', { preHandler: admin }, async (req) => playlistChannels(req.params.id, String(req.query.group || '')));
  /** { urls: [...], parallel: 1–5 } (20 chaînes par appel : la page enchaîne les appels et affiche l'avancement). parallel = 1 par défaut : une line à 1 connexion refuserait les tests simultanés. */
  app.post('/scan', { preHandler: admin }, async (req) => pool(list(req.body?.urls, 20), Math.min(5, Math.max(1, Number(req.body?.parallel) || 1)), checkChannel));
}
