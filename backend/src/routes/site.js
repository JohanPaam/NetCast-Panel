// Site builder de l'espace client : brouillon / publication de la mise en page, aperçu (jeton), images téléversées
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { redis } from '../lib/redis.js';
import { audit } from '../lib/logger.js';
import { defaultSite, mergeSite, BLOCK_TYPES } from '../lib/siteDefaults.js';

export const siteAssetsDir = () => path.join(config.dataDir, 'site');
const MAX_IMG = 15 * 1024 * 1024;

export default async function siteRoutes(app) {
  const admin = app.requireRole('admin');
  app.get('/', { preHandler: admin }, async () => ({ published: mergeSite(getSetting('client_site', null)), draft: mergeSite(getSetting('client_site_draft', null) || getSetting('client_site', null)), defaults: defaultSite(), block_types: BLOCK_TYPES, has_draft: !!getSetting('client_site_draft', null) }));
  app.put('/draft', { preHandler: admin }, async (req) => { const site = mergeSite(req.body?.site || req.body); await setSetting('client_site_draft', site); return { ok: true, draft: site }; });
  app.post('/publish', { preHandler: admin }, async (req) => {
    const site = mergeSite(req.body?.site || getSetting('client_site_draft', null) || getSetting('client_site', null));
    await setSetting('client_site', site); await setSetting('client_site_draft', null);
    await audit(req, 'site.publish', 'settings', null, { blocks: site.home.blocks.length });
    return { ok: true, published: site };
  });
  app.post('/discard', { preHandler: admin }, async () => { await setSetting('client_site_draft', null); return { ok: true }; });
  app.post('/reset', { preHandler: admin }, async (req) => { await setSetting('client_site_draft', defaultSite()); await audit(req, 'site.reset', 'settings', null, {}); return { ok: true, draft: defaultSite() }; });
  /** Jeton d'aperçu (10 min) : l'espace client ouvert avec ?draft=<jeton> affiche le brouillon sans connexion client */
  app.post('/preview-token', { preHandler: admin }, async () => { const tok = randomBytes(18).toString('hex'); await redis.set(`site:preview:${tok}`, '1', 'EX', 600); return { token: tok, url: `/client/?draft=${tok}` }; });
  /** Images (logo, hero, cartes) : stockées dans DATA_DIR/site, servies sur /client/api/site-assets/<nom> */
  app.post('/upload', { preHandler: admin }, async (req, reply) => {
    const part = await req.file({ limits: { fileSize: MAX_IMG } });
    if (!part) return reply.code(400).send({ error: 'Fichier requis' });
    const ext = (path.extname(part.filename || '').toLowerCase() || '.png');
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4', '.webm'].includes(ext)) { part.file.resume(); return reply.code(400).send({ error: 'Image (png, jpg, webp, gif, svg) ou vidéo (mp4, webm) attendue' }); }
    fs.mkdirSync(siteAssetsDir(), { recursive: true });
    const name = `${Date.now().toString(36)}-${path.basename(part.filename || 'image', ext).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}${ext}`;
    const dest = path.join(siteAssetsDir(), name);
    await new Promise((res, rej) => { const w = fs.createWriteStream(dest); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); });
    if (part.file.truncated) { try { fs.unlinkSync(dest); } catch {} return reply.code(400).send({ error: 'Fichier trop volumineux (15 Mo max)' }); }
    return { ok: true, url: `/client/api/site-assets/${name}`, name };
  });
  app.get('/assets', { preHandler: admin }, async () => { try { return fs.readdirSync(siteAssetsDir()).map((n) => ({ name: n, url: `/client/api/site-assets/${n}`, size: fs.statSync(path.join(siteAssetsDir(), n)).size })); } catch { return []; } });
  app.delete('/assets/:name', { preHandler: admin }, async (req) => { const n = path.basename(String(req.params.name)); try { fs.unlinkSync(path.join(siteAssetsDir(), n)); } catch {} return { ok: true }; });
}
