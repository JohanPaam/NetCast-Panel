// /api/updates : page Versions (superadmin) — version installée, dernière release publiée, mise à jour du main
import { audit } from '../lib/logger.js';
import { config } from '../config.js';
import { UPDATE_PRIVATE } from '../lib/edition.js';
import { updateStatus, checkNow, saveToken, tokenSet, startUpdate, controlUpdate, newerVersion } from '../services/updater.js';

export default async function updateRoutes(app) {
  const sa = app.requireRole('superadmin');
  app.get('/status', { preHandler: sa }, async () => updateStatus());
  app.post('/check', { preHandler: sa }, async () => { await checkNow(); return updateStatus(); });
  // le jeton n'est jamais renvoyé : seulement « défini » ou non
  app.put('/token', { preHandler: sa }, async (req, reply) => {
    if (!UPDATE_PRIVATE) return reply.code(404).send({ error: 'Introuvable' });
    saveToken(req.body?.token);
    await audit(req, 'update.token', 'settings', null, { set: tokenSet() });
    return { token_set: tokenSet() };
  });
  // la version installée est toujours la dernière release publiée : la requête ne porte aucun paramètre
  app.post('/run', { preHandler: sa }, async (req) => {
    const backup = req.body?.backup !== false; // seul paramètre : sauvegarder la base avant (oui par défaut)
    const r = await startUpdate(req.user?.username || `#${req.user?.id}`, { backup });
    await audit(req, 'update.run', 'settings', null, { from: config.version, to: r.version, backup });
    return r;
  });
  // pendant l'étape de sauvegarde seulement (3.18.0)
  app.post('/cancel', { preHandler: sa }, async (req) => { const r = await controlUpdate('cancel'); await audit(req, 'update.cancel', 'settings', null); return r; });
  app.post('/skip-backup', { preHandler: sa }, async (req) => { const r = await controlUpdate('skip'); await audit(req, 'update.skip_backup', 'settings', null); return r; });
  // bandeau « version disponible » (admins) : lit le dernier résultat enregistré, n'appelle jamais GitHub
  app.get('/banner', { preHandler: app.requireRole('admin') }, async () => ({ latest: config.isEdge ? null : newerVersion() }));
}
