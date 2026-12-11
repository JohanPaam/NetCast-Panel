// /api/services (main, admin) : qui sert quoi — espace client, API & flux Xtream, panel admin
import { many } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { audit } from '../lib/logger.js';
import { readConfig, saveConfig, SERVICE_KEYS } from '../lib/servicesConfig.js';
import { applyServer } from '../services/domainService.js';

export default async function servicesRoutes(app) {
  const admin = app.requireRole('admin');
  const state = async () => {
    const servers = await many(`SELECT id, name, type, host, status FROM servers WHERE enabled = true ORDER BY type = 'main' DESC, id`);
    const domains = await many(`SELECT d.id, d.name, d.server_id, d.ssl_status, d.force_https, d.owner_id, s.name AS server_name, s.type AS server_type FROM domains d JOIN servers s ON s.id = d.server_id WHERE d.status='approved' ORDER BY d.name`);
    const { _init, ...config } = readConfig();
    return { config, servers, domains };
  };
  app.get('/', { preHandler: admin }, state);
  app.put('/:svc', { preHandler: admin }, async (req, reply) => {
    const k = req.params.svc; if (!SERVICE_KEYS.includes(k)) return reply.code(404).send({ error: 'Service inconnu' });
    const b = req.body || {}; const patch = {};
    if (b.domains !== undefined) patch.domains = Array.isArray(b.domains) ? b.domains : [];
    if (b.primary !== undefined) patch.primary = b.primary;
    if (k === 'client' && b.server !== undefined) patch.server = Number(b.server) || null;
    if (k === 'api' && b.servers !== undefined) patch.servers = Array.isArray(b.servers) ? b.servers.map(Number) : [];
    const c = await saveConfig({ [k]: patch });
    await audit(req, 'services.update', 'settings', null, { service: k, ...c[k] });
    // nginx des serveurs concernés : les noms relayés vers eux sont ajoutés au server_name (sans certificat)
    const ids = new Set(); const main = await many(`SELECT id FROM servers WHERE type='main'`); main.forEach((m) => ids.add(m.id));
    if (c.client.server) ids.add(c.client.server);
    for (const id of ids) applyServer(id, { ssl: false }).catch(() => {});
    return state();
  });
}
