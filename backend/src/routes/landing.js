// Page d'accueil publique de la racine du panel : brouillon / publication / aperçu + rendu HTML
import { randomBytes } from 'node:crypto';
import { getSetting, setSetting } from '../lib/settings.js';
import { redis } from '../lib/redis.js';
import { audit } from '../lib/logger.js';
import { defaultLanding, mergeLanding, renderLanding, LANDING_BLOCKS } from '../lib/landing.js';

const ctx = () => ({ name: getSetting('panel_name', 'NetCast'), logo: String(getSetting('client_portal_logo_url', '') || '') || '/icons/icon-192.png' });

/** Page publiée (ou brouillon si jeton d'aperçu valide) rendue en HTML ; null si la page est désactivée */
export async function landingHtml(req) {
  const tok = String(req.query?.draft || '');
  if (tok && await redis.get(`landing:preview:${tok}`).catch(() => null)) return renderLanding(getSetting('landing_page_draft', null) || getSetting('landing_page', null), ctx());
  const page = mergeLanding(getSetting('landing_page', null));
  if (!page.enabled) return null;
  return renderLanding(page, ctx());
}
export const landingEnabled = () => mergeLanding(getSetting('landing_page', null)).enabled;

export default async function landingRoutes(app) {
  const admin = app.requireRole('admin');
  app.get('/', { preHandler: admin }, async () => ({ published: mergeLanding(getSetting('landing_page', null)), draft: mergeLanding(getSetting('landing_page_draft', null) || getSetting('landing_page', null)), defaults: defaultLanding(), block_types: LANDING_BLOCKS, has_draft: !!getSetting('landing_page_draft', null), access_code: !!String(getSetting('panel_access_code', '') || '').trim(), logo: ctx().logo }));
  app.put('/draft', { preHandler: admin }, async (req) => { const page = mergeLanding(req.body?.page || req.body); await setSetting('landing_page_draft', page); return { ok: true, draft: page }; });
  app.post('/publish', { preHandler: admin }, async (req) => {
    const page = mergeLanding(req.body?.page || getSetting('landing_page_draft', null) || getSetting('landing_page', null));
    await setSetting('landing_page', page); await setSetting('landing_page_draft', null);
    await audit(req, 'landing.publish', 'settings', null, { blocks: page.blocks.length, enabled: page.enabled });
    return { ok: true, published: page };
  });
  app.post('/discard', { preHandler: admin }, async () => { await setSetting('landing_page_draft', null); return { ok: true }; });
  app.post('/reset', { preHandler: admin }, async (req) => { await setSetting('landing_page_draft', defaultLanding()); await audit(req, 'landing.reset', 'settings', null, {}); return { ok: true, draft: defaultLanding() }; });
  app.post('/preview-token', { preHandler: admin }, async () => { const tok = randomBytes(18).toString('hex'); await redis.set(`landing:preview:${tok}`, '1', 'EX', 600); return { token: tok, url: `/landing?draft=${tok}` }; });
  /** Rendu HTML du brouillon envoyé (aperçu en direct dans le builder, sans enregistrer) */
  app.post('/render', { preHandler: admin }, async (req, reply) => reply.type('text/html').send(renderLanding(req.body?.page || req.body, ctx())));
}
