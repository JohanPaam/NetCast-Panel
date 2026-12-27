// /api/users : comptes du panel (admins, revendeurs, sous-revendeurs) + crédits
import { one, many, query, tx } from '../db/pool.js';
import { hashPassword, encrypt } from '../lib/crypto.js';
import { audit } from '../lib/logger.js';
import { redis, cacheDelPattern } from '../lib/redis.js';
import { ROLE_LEVEL } from '../plugins/auth.js';
import { publicUser } from './auth.js';
import { PERMISSIONS, cleanPermissions, groupPermissions } from '../lib/permissions.js';

const canManage = (req, targetRole) => ROLE_LEVEL[req.user.role] > ROLE_LEVEL[targetRole]; // on ne gère que des rôles inférieurs
const allowedChildRole = (req) => (req.user.role === 'superadmin' ? ['superadmin', 'admin', 'reseller', 'subreseller'] : req.user.role === 'admin' ? ['reseller', 'subreseller'] : ['subreseller']);

const MAIL_KEYS = ['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_password', 'smtp_from', 'smtp_from_name', 'expiry_mail_enabled', 'expiry_mail_days', 'expiry_mail_subject', 'expiry_mail_body', 'welcome_mail_subject', 'welcome_mail_body', 'reset_mail_subject', 'reset_mail_body'];
/** Réglages e-mail d'un revendeur sans le mot de passe (has_password à la place) */
const publicMail = (m) => { const { smtp_password, ...rest } = m || {}; return { ...rest, has_password: !!smtp_password }; };

export default async function userRoutes(app) {
  const auth = app.authenticate;
  /** Catalogue des permissions granulaires (groupes, clés, libellés) pour l'éditeur du panel */
  app.get('/permissions', { preHandler: auth }, async () => PERMISSIONS);
  /** 3.25 — « Voir le panel comme ce compte » (superadmin) : jeton de 15 minutes, lecture seule (plugins/auth.js refuse toute action),
   *  sans mot de passe du compte. Chaque utilisation est écrite dans le journal d'audit. */
  app.post('/:id/view-as', { preHandler: app.requireRole('superadmin') }, async (req, reply) => {
    const u = await one('SELECT id, username, role, status FROM users WHERE id=$1', [Number(req.params.id) || 0]);
    if (!u) return reply.code(404).send({ error: 'Introuvable' });
    if (u.role === 'superadmin') return reply.code(400).send({ error: 'Aperçu impossible sur un superadmin' });
    if (u.status !== 'active') return reply.code(400).send({ error: 'Aperçu impossible : ce compte est désactivé' });
    await audit(req, 'user.view_as', 'users', u.id, { username: u.username });
    return { access: app.jwt.sign({ id: u.id, username: u.username, role: u.role, type: 'access', ip: req.ip, ro: true, by: req.user.id }, { expiresIn: '15m' }), username: u.username, role: u.role, minutes: 15 };
  });

  // ---- Groupes (3.2) : droits communs à plusieurs utilisateurs. Lecture : admin ; modification : superadmin. ----
  const sa = app.requireRole('superadmin');
  const syncGroup = async (id) => { // recopie les droits du groupe sur ses membres et vide leur cache de session
    const members = await many('UPDATE users u SET group_permissions = g.permissions FROM user_groups g WHERE u.group_id = g.id AND g.id = $1 RETURNING u.id', [id]);
    if (members.length) await redis.del(...members.map((m) => `user:${m.id}:state`));
  };
  app.get('/groups', { preHandler: app.requireRole('admin') }, async () => many('SELECT g.*, (SELECT count(*)::int FROM users u WHERE u.group_id = g.id) AS members FROM user_groups g ORDER BY g.name'));
  const groupBody = (b) => ({ name: String(b?.name || '').trim().slice(0, 64), description: String(b?.description || '').trim().slice(0, 255) || null, permissions: JSON.stringify(groupPermissions(b?.permissions)) });
  app.post('/groups', { preHandler: sa }, async (req, reply) => {
    const g = groupBody(req.body); if (!g.name) return reply.code(400).send({ error: 'Nom requis' });
    try { const row = await one('INSERT INTO user_groups (name, description, permissions) VALUES ($1,$2,$3) RETURNING *', [g.name, g.description, g.permissions]); await audit(req, 'group.create', 'users', row.id, { name: g.name }); return row; }
    catch (e) { return reply.code(e.code === '23505' ? 409 : 500).send({ error: e.code === '23505' ? 'Un groupe porte déjà ce nom' : e.message }); }
  });
  app.put('/groups/:id', { preHandler: sa }, async (req, reply) => {
    const g = groupBody(req.body); if (!g.name) return reply.code(400).send({ error: 'Nom requis' });
    let row; try { row = await one('UPDATE user_groups SET name=$2, description=$3, permissions=$4 WHERE id=$1 RETURNING *', [Number(req.params.id), g.name, g.description, g.permissions]); }
    catch (e) { return reply.code(e.code === '23505' ? 409 : 500).send({ error: e.code === '23505' ? 'Un groupe porte déjà ce nom' : e.message }); }
    if (!row) return reply.code(404).send({ error: 'Introuvable' });
    await syncGroup(row.id); await audit(req, 'group.update', 'users', row.id, { name: g.name });
    return row;
  });
  app.delete('/groups/:id', { preHandler: sa }, async (req, reply) => {
    const id = Number(req.params.id);
    const members = await many('UPDATE users SET group_id = NULL, group_permissions = NULL WHERE group_id = $1 RETURNING id', [id]);
    if (members.length) await redis.del(...members.map((m) => `user:${m.id}:state`));
    const row = await one('DELETE FROM user_groups WHERE id=$1 RETURNING name', [id]);
    if (!row) return reply.code(404).send({ error: 'Introuvable' });
    await audit(req, 'group.delete', 'users', id, { name: row.name, members: members.length });
    return { ok: true };
  });
  // affectation d'un utilisateur à un groupe (admin+, jamais un superadmin) : renvoie les colonnes à écrire
  const groupCols = async (groupId) => { if (!groupId) return [null, null]; const g = await one('SELECT id, permissions FROM user_groups WHERE id=$1', [Number(groupId)]); if (!g) throw Object.assign(new Error('Groupe introuvable'), { status: 400 }); return [g.id, JSON.stringify(g.permissions)]; };

  // ---- /me/mail-settings : SMTP et rappel d'expiration propres au revendeur (déclaré avant /:id) ----
  app.get('/me/mail-settings', { preHandler: auth }, async (req) => {
    const u = await one('SELECT id, role, parent_id, mail_settings FROM users WHERE id=$1', [req.user.id]);
    const own = publicMail(u?.mail_settings);
    // config effective (pour information) : la sienne, celle du parent, ou le panel
    const { resolveMailConfig } = await import('../services/mailer.js');
    const eff = await resolveMailConfig(u.id);
    return { ...own, effective: { source: eff.source, owner_name: eff.owner_name || null, smtp_host: eff.smtp_host, smtp_from: eff.smtp_from, expiry_mail_enabled: eff.expiry_mail_enabled, expiry_mail_days: eff.expiry_mail_days } };
  });
  app.put('/me/mail-settings', { preHandler: auth }, async (req, reply) => {
    const u = await one('SELECT id, mail_settings FROM users WHERE id=$1', [req.user.id]);
    const b = req.body || {}; const cur = u?.mail_settings || {}; const next = {};
    for (const k of MAIL_KEYS) if (b[k] !== undefined) next[k] = b[k];
    if (next.smtp_host !== undefined) next.smtp_host = String(next.smtp_host || '').trim();
    if (next.smtp_port !== undefined) next.smtp_port = Number(next.smtp_port) || 587;
    if (next.smtp_secure !== undefined) next.smtp_secure = next.smtp_secure === true;
    for (const k of ['smtp_user', 'smtp_from', 'smtp_from_name', 'expiry_mail_subject', 'expiry_mail_body', 'welcome_mail_subject', 'welcome_mail_body', 'reset_mail_subject', 'reset_mail_body']) if (next[k] !== undefined) next[k] = String(next[k] ?? '').trim();
    if (next.smtp_from && !/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(next.smtp_from)) return reply.code(400).send({ error: 'Adresse expéditeur invalide' });
    if (next.expiry_mail_enabled !== undefined) next.expiry_mail_enabled = next.expiry_mail_enabled === true;
    if (next.expiry_mail_days !== undefined) next.expiry_mail_days = [...new Set((Array.isArray(next.expiry_mail_days) ? next.expiry_mail_days : String(next.expiry_mail_days || '').split(/[\s,;]+/)).map(Number).filter((n) => n > 0))].sort((a, c) => c - a);
    // mot de passe : vide = conservé, sinon chiffré
    if (next.smtp_password !== undefined) { if (next.smtp_password === '' || next.smtp_password == null) delete next.smtp_password; else next.smtp_password = encrypt(String(next.smtp_password)); }
    if (b.clear_password === true) next.smtp_password = null;
    if ((next.expiry_mail_body && next.expiry_mail_body.length > 20000) || (next.welcome_mail_body && next.welcome_mail_body.length > 20000)) return reply.code(400).send({ error: 'Corps trop long' });
    let merged = b.reset === true ? {} : { ...cur, ...next };
    if (merged.smtp_password === null) delete merged.smtp_password;
    if (!merged.smtp_host) { delete merged.smtp_host; } // sans hôte → la config du panel / du parent s'applique
    const row = await one('UPDATE users SET mail_settings=$2 WHERE id=$1 RETURNING mail_settings', [u.id, JSON.stringify(merged)]);
    await audit(req, 'user.mail_settings', 'users', u.id, { fields: Object.keys(next), reset: b.reset === true });
    return publicMail(row.mail_settings);
  });

  /** Envoi de test avec la config enregistrée de CE revendeur (pas celle du panel) */
  app.post('/me/mail-settings/test', { preHandler: auth }, async (req, reply) => {
    const to = String(req.body?.to || req.user.email || '').trim();
    if (!to) return reply.code(400).send({ error: 'Adresse de destination requise' });
    const u = await one('SELECT id, username, role, parent_id, mail_settings FROM users WHERE id=$1', [req.user.id]);
    const { userMailConfig, testSmtp } = await import('../services/mailer.js');
    const cfg = userMailConfig(u);
    if (!cfg) return reply.code(400).send({ error: 'Enregistrez d\'abord un hôte SMTP' });
    try { const r = await testSmtp(to, { config: cfg }); await audit(req, 'user.mail_test', 'users', u.id, { to }); return r; } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  app.get('/', { preHandler: auth }, async (req) => {
    const scope = await app.scopeUserIds(req);
    const params = []; let where = '';
    if (scope) { params.push(scope.filter((id) => id !== req.user.id)); where = 'WHERE u.id = ANY($1)'; }
    if (req.query.q) { params.push(`%${req.query.q}%`); where += `${where ? ' AND' : 'WHERE'} (u.username ILIKE $${params.length} OR u.email ILIKE $${params.length})`; }
    const rows = await many(`SELECT u.*, p.username AS parent_name,
        (SELECT count(*)::int FROM lines l WHERE l.owner_id = u.id) AS lines_count,
        (SELECT count(*)::int FROM users c WHERE c.parent_id = u.id) AS children_count,
        (SELECT count(*)::int FROM lines l WHERE l.created_by = u.id AND l.is_trial AND l.created_at > now() - interval '1 day') AS trials_today
      FROM users u LEFT JOIN users p ON p.id = u.parent_id ${where} ORDER BY u.id DESC`, params);
    return rows.map((u) => ({ ...publicUser(u), parent_name: u.parent_name, lines_count: u.lines_count, children_count: u.children_count, allowed_ips: u.allowed_ips, notes: u.notes, last_login_ip: u.last_login_ip, trials_today: u.trials_today }));
  });

  app.post('/', { preHandler: auth }, async (req, reply) => {
    const { username, password, role = 'reseller', email, credits = 0, notes, allowed_ips = [], parent_id } = req.body || {};
    if (!username || !password || password.length < 8) return reply.code(400).send({ error: 'username et password (8+) requis' });
    if (!allowedChildRole(req).includes(role)) return reply.code(403).send({ error: `Vous ne pouvez pas créer un ${role}` });
    const isAdmin = ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin;
    const parent = isAdmin && parent_id ? Number(parent_id) : req.user.id;
    const initial = Number(credits) || 0;
    try {
      const row = await tx(async (c) => {
        if (!isAdmin && initial > 0) {
          const me = await c.query('SELECT credits FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
          if (me.rows[0].credits < initial) throw Object.assign(new Error('Crédits insuffisants'), { status: 402 });
          await c.query('UPDATE users SET credits = credits - $2 WHERE id=$1', [req.user.id, initial]);
          await c.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$1,$2,$3,$4)', [req.user.id, -initial, me.rows[0].credits - initial, `Transfert vers ${username}`]);
        }
        const admin = ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin; const b = req.body || {};
        const me = admin ? {} : (await c.query('SELECT * FROM users WHERE id=$1', [req.user.id])).rows[0] || {}; // un revendeur transmet ses propres restrictions à ses sous-revendeurs
        const r = await c.query(`INSERT INTO users (username, email, password_hash, role, parent_id, credits, notes, allowed_ips, allowed_bouquet_ids, can_trial, trials_per_day, trial_duration_hours, trial_max_connections, forced_server_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
          [username, email || null, await hashPassword(password), role, parent, initial, notes || null, allowed_ips,
           admin ? (b.allowed_bouquet_ids || []).map(Number).filter(Boolean) : (me.allowed_bouquet_ids || []), admin ? !!b.can_trial : !!me.can_trial, admin ? Number(b.trials_per_day) || 0 : Number(me.trials_per_day) || 0,
           admin ? Number(b.trial_duration_hours) || 24 : Number(me.trial_duration_hours) || 24, admin ? Number(b.trial_max_connections) || 1 : Number(me.trial_max_connections) || 1, admin && b.forced_server_id ? Number(b.forced_server_id) : null]);
        if (initial > 0) await c.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$2,$3,$3,$4)', [r.rows[0].id, req.user.id, initial, 'Crédits initiaux']);
        // permissions granulaires à la création (admin+ uniquement, jamais sur un superadmin)
        if (admin && b.group_id && role !== 'superadmin') { const [gid, gp] = await groupCols(b.group_id); await c.query('UPDATE users SET group_id=$2, group_permissions=$3 WHERE id=$1', [r.rows[0].id, gid, gp]); r.rows[0].group_id = gid; r.rows[0].group_permissions = gp && JSON.parse(gp); }
        if (admin && b.permissions && role !== 'superadmin') { const upd = await c.query('UPDATE users SET permissions=$2 WHERE id=$1 RETURNING *', [r.rows[0].id, JSON.stringify(cleanPermissions(b.permissions))]); return upd.rows[0]; }
        return r.rows[0];
      });
      await audit(req, 'user.create', 'users', row.id, { username, role });
      return publicUser(row);
    } catch (e) {
      if (e.code === '23505') return reply.code(409).send({ error: 'Username déjà utilisé' });
      return reply.code(e.status || 500).send({ error: e.message });
    }
  });

  async function target(app, req, id) {
    const u = await one('SELECT * FROM users WHERE id=$1', [id]);
    if (!u) return null;
    const scope = await app.scopeUserIds(req);
    if (scope && !scope.includes(u.id)) return null;
    if (u.id !== req.user.id && !canManage(req, u.role)) return null;
    return u;
  }

  app.put('/:id', { preHandler: auth }, async (req, reply) => {
    const u = await target(app, req, req.params.id);
    if (!u || u.id === req.user.id) return reply.code(404).send({ error: 'Introuvable' });
    const b = req.body || {};
    const sets = []; const params = [u.id];
    const set = (col, val) => { params.push(val); sets.push(`${col}=$${params.length}`); };
    if (b.email !== undefined) set('email', b.email || null);
    if (b.status && ['active', 'disabled', 'banned'].includes(b.status)) set('status', b.status);
    if (b.notes !== undefined) set('notes', b.notes);
    if (b.allowed_ips !== undefined) set('allowed_ips', b.allowed_ips);
    if (b.role && allowedChildRole(req).includes(b.role)) set('role', b.role);
    if (b.parent_id !== undefined && ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin) set('parent_id', b.parent_id || null);
    if (b.password) { if (b.password.length < 8) return reply.code(400).send({ error: 'Mot de passe trop court' }); set('password_hash', await hashPassword(b.password)); }
    if (b.totp_reset) { set('totp_enabled', false); set('totp_secret', null); }
    if (typeof b.totp_required === 'boolean') set('totp_required', b.totp_required);
    // Restrictions revendeur (admin uniquement) : bouquets autorisés, essais, serveur forcé par défaut
    if (ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin) {
      if (Array.isArray(b.allowed_bouquet_ids)) set('allowed_bouquet_ids', b.allowed_bouquet_ids.map(Number).filter(Boolean));
      if (typeof b.can_trial === 'boolean') set('can_trial', b.can_trial);
      if (b.trials_per_day !== undefined) set('trials_per_day', Math.max(0, Number(b.trials_per_day) || 0));
      if (b.trial_duration_hours !== undefined) set('trial_duration_hours', Math.max(1, Number(b.trial_duration_hours) || 24));
      if (b.trial_max_connections !== undefined) set('trial_max_connections', Math.max(1, Number(b.trial_max_connections) || 1));
      if (b.forced_server_id !== undefined) set('forced_server_id', b.forced_server_id ? Number(b.forced_server_id) : null);
      if (b.apply_forced_server_to_lines && b.forced_server_id) await query('UPDATE lines SET forced_server_id=$2 WHERE owner_id=$1', [u.id, Number(b.forced_server_id)]).then(() => cacheDelPattern('line:auth:*'));
      // Permissions granulaires (lib/permissions.js) : { clé: true|false } — clé absente = défaut du rôle. Un superadmin n'est jamais restreint.
      if (b.permissions !== undefined && u.role !== 'superadmin') set('permissions', JSON.stringify(cleanPermissions(b.permissions)));
      if (b.group_id !== undefined && u.role !== 'superadmin') { let gc; try { gc = await groupCols(b.group_id); } catch (e) { return reply.code(400).send({ error: e.message }); } set('group_id', gc[0]); set('group_permissions', gc[1]); }
    }
    if (!sets.length) return reply.code(400).send({ error: 'Aucun champ' });
    const row = await one(`UPDATE users SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, params);
    await redis.del(`user:${u.id}:state`);
    await audit(req, 'user.update', 'users', u.id, { fields: Object.keys(b) });
    return publicUser(row);
  });

  app.delete('/:id', { preHandler: auth }, async (req, reply) => {
    const u = await target(app, req, req.params.id);
    if (!u || u.id === req.user.id) return reply.code(404).send({ error: 'Introuvable' });
    // ses lines sont réattribuées au parent
    await query('UPDATE lines SET owner_id=$2 WHERE owner_id=$1', [u.id, u.parent_id || req.user.id]);
    await query('UPDATE users SET parent_id=$2 WHERE parent_id=$1', [u.id, u.parent_id || req.user.id]);
    await query('DELETE FROM users WHERE id=$1', [u.id]);
    await audit(req, 'user.delete', 'users', u.id, { username: u.username });
    return { ok: true };
  });

  /** Crédits : { amount } positif = ajout (admin gratuit / revendeur transfert), négatif = retrait */
  app.post('/:id/credits', { preHandler: auth }, async (req, reply) => {
    const u = await target(app, req, req.params.id);
    if (!u) return reply.code(404).send({ error: 'Introuvable' });
    const amount = Number(req.body?.amount);
    if (!amount) return reply.code(400).send({ error: 'amount requis' });
    const isAdmin = ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin;
    try {
      const row = await tx(async (c) => {
        if (!isAdmin) {
          const me = await c.query('SELECT credits FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
          if (amount > 0 && me.rows[0].credits < amount) throw Object.assign(new Error('Crédits insuffisants'), { status: 402 });
          await c.query('UPDATE users SET credits = credits - $2 WHERE id=$1', [req.user.id, amount]);
          await c.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$1,$2,$3,$4)', [req.user.id, -amount, me.rows[0].credits - amount, `${amount > 0 ? 'Transfert vers' : 'Retrait depuis'} ${u.username}`]);
        }
        const t = await c.query('SELECT credits FROM users WHERE id=$1 FOR UPDATE', [u.id]);
        if (t.rows[0].credits + amount < 0) throw Object.assign(new Error('Solde cible insuffisant'), { status: 400 });
        const r = await c.query('UPDATE users SET credits = credits + $2 WHERE id=$1 RETURNING *', [u.id, amount]);
        await c.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$2,$3,$4,$5)', [u.id, req.user.id, amount, r.rows[0].credits, req.body?.reason || (amount > 0 ? 'Ajout de crédits' : 'Retrait de crédits')]);
        return r.rows[0];
      });
      await audit(req, 'user.credits', 'users', u.id, { amount });
      return publicUser(row);
    } catch (e) { return reply.code(e.status || 500).send({ error: e.message }); }
  });

  app.get('/:id/credits', { preHandler: auth }, async (req, reply) => {
    const u = req.params.id === 'me' ? { id: req.user.id } : await target(app, req, req.params.id);
    if (!u) return reply.code(404).send({ error: 'Introuvable' });
    return many('SELECT c.*, a.username AS actor_name FROM credit_logs c LEFT JOIN users a ON a.id=c.actor_id WHERE c.user_id=$1 ORDER BY c.id DESC LIMIT 200', [u.id]);
  });
}
