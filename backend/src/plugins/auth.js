// Authentification JWT (access + refresh), rôles et portée revendeur.
import fp from 'fastify-plugin';
import fastifyJwt from '@fastify/jwt';
import { config } from '../config.js';
import { one, many } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { hasPermission } from '../lib/permissions.js';

export const ROLE_LEVEL = { superadmin: 4, admin: 3, reseller: 2, subreseller: 1 };

/** 3.25 — Revendeurs parents d'un compte (du plus proche au plus lointain) : un compte n'a jamais un droit que son parent n'a pas */
export const ancestorsOf = (id) => many(
  `WITH RECURSIVE up AS (
     SELECT id, parent_id, role, permissions, group_permissions, 0 AS d FROM users WHERE id = $1
     UNION ALL
     SELECT u.id, u.parent_id, u.role, u.permissions, u.group_permissions, up.d + 1 FROM users u JOIN up ON u.id = up.parent_id WHERE up.d < 10
   ) SELECT role, permissions, group_permissions FROM up WHERE d > 0 AND role IN ('reseller', 'subreseller') ORDER BY d`, [id]);

export default fp(async function authPlugin(app) {
  await app.register(fastifyJwt, { secret: config.jwt.secret });

  /** preHandler : exige un utilisateur connecté (access token) */
  app.decorate('authenticate', async (req, reply) => {
    try {
      await req.jwtVerify();
    } catch {
      return reply.code(401).send({ error: 'Non authentifié' });
    }
    if (req.user.type !== 'access') return reply.code(401).send({ error: 'Token invalide' });
    // 3.25 — jeton d'aperçu « voir le panel comme ce compte » : lecture seule, aucune action possible
    if (req.user.ro && !['GET', 'HEAD'].includes(req.method)) return reply.code(403).send({ error: 'Aperçu en lecture seule : aucune action possible' });
    // Vérifie que le compte existe toujours et est actif (cache 30s en Redis)
    const key = `user:${req.user.id}:state`;
    let state = await redis.get(key);
    if (!state) {
      const u = await one('SELECT status, role, parent_id, permissions, group_permissions FROM users WHERE id=$1', [req.user.id]);
      if (u && u.parent_id && ROLE_LEVEL[u.role] < ROLE_LEVEL.admin) u.ancestors = await ancestorsOf(req.user.id);
      state = u ? JSON.stringify(u) : 'null';
      await redis.set(key, state, 'EX', 30);
    }
    const u = JSON.parse(state);
    if (!u || u.status !== 'active') return reply.code(401).send({ error: 'Compte désactivé' });
    if (getSetting('sec_logout_on_ip_change', true) && req.user.ip && req.user.ip !== req.ip) return reply.code(401).send({ error: 'Session invalidée : adresse IP modifiée' });
    req.user.role = u.role;
    req.user.parent_id = u.parent_id;
    req.user.permissions = u.permissions || {};
    req.user.group_permissions = u.group_permissions || null;
    req.user.ancestors = u.ancestors || [];
  });

  /** preHandler factory : exige un rôle minimum. app.requireRole('admin') */
  app.decorate('requireRole', (minRole) => async (req, reply) => {
    await app.authenticate(req, reply);
    if (reply.sent) return;
    if (ROLE_LEVEL[req.user.role] < ROLE_LEVEL[minRole]) {
      return reply.code(403).send({ error: 'Droits insuffisants' });
    }
  });

  /**
   * preHandler factory : exige une permission effective (voir lib/permissions.js : défaut du rôle + surcharge utilisateur).
   * Plusieurs clés = au moins une suffit. app.requirePermission('streams_restart')
   */
  app.decorate('requirePermission', (...perms) => async (req, reply) => {
    await app.authenticate(req, reply);
    if (reply.sent) return;
    if (!perms.some((p) => hasPermission(req.user, p))) return reply.code(403).send({ error: 'Permission refusée' });
  });
  /** Permission effective de l'utilisateur connecté (après authenticate) */
  app.decorate('hasPermission', (req, perm) => hasPermission(req.user, perm));

  /**
   * Retourne la liste des IDs d'utilisateurs visibles par req.user
   * (lui-même + toute sa descendance). null = tous (admin+).
   */
  app.decorate('scopeUserIds', async (req) => {
    if (ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin) return null;
    const rows = await many(
      `WITH RECURSIVE tree AS (
         SELECT id FROM users WHERE id = $1
         UNION ALL
         SELECT u.id FROM users u JOIN tree t ON u.parent_id = t.id
       ) SELECT id FROM tree`,
      [req.user.id],
    );
    return rows.map((r) => r.id);
  });

  app.decorate('signTokens', async (user, ip = null) => {
    const jti = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const access = app.jwt.sign({ id: user.id, username: user.username, role: user.role, type: 'access', ip: ip || null }, { expiresIn: config.jwt.accessTtl });
    const refresh = app.jwt.sign({ id: user.id, type: 'refresh', jti }, { expiresIn: config.jwt.refreshTtl });
    await redis.set(`refresh:${jti}`, user.id, 'EX', 7 * 24 * 3600);
    return { access, refresh };
  });
});
