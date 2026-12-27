// /api/auth : login (+2FA TOTP), refresh, logout, profil, activation 2FA
import { authenticator } from 'otplib';
import { one, query } from '../db/pool.js';
import { verifyPassword, hashPassword, encrypt, decrypt, randomToken } from '../lib/crypto.js';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { registerFailure } from '../plugins/security.js';
import { ipInCidr } from '../plugins/security.js';
import { audit, sysLog } from '../lib/logger.js';
import { getSetting } from '../lib/settings.js';
import { effectivePermissions } from '../lib/permissions.js';
import { ancestorsOf } from '../plugins/auth.js';
import { accessCodes, codeAllows } from '../lib/accessCodes.js';

export default async function authRoutes(app) {
  app.post('/login', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['username', 'password'], properties: {
      username: { type: 'string', maxLength: 64 }, password: { type: 'string', maxLength: 128 }, totp: { type: 'string', maxLength: 8 } } } },
  }, async (req, reply) => {
    const { username, password, totp } = req.body;
    // Access code : le login n'est possible que depuis le panel servi sous /<code>/ (cookie pac)
    const codes = accessCodes(); let via = null;
    if (codes.length) { const m = /(?:^|;\s*)pac=([^;]+)/.exec(req.headers.cookie || ''); via = m && codes.find((c) => c.code === decodeURIComponent(m[1])); if (!via) { await registerFailure(req.ip, 'login'); return reply.code(404).send({ error: 'Not found' }); } }
    const user = await one('SELECT * FROM users WHERE username=$1', [username]);
    // code réservé aux admins ou aux revendeurs (3.3) : un compte de l'autre famille est refusé comme un mauvais mot de passe
    if (!user || !(await verifyPassword(user.password_hash, password)) || (via && !codeAllows(via.scope, user.role))) {
      await registerFailure(req.ip, 'login');
      sysLog('auth', `Échec de connexion '${username}' depuis ${req.ip}`, { level: 'warn' });
      return reply.code(401).send({ error: 'Identifiants invalides' });
    }
    if (user.status !== 'active') return reply.code(403).send({ error: 'Compte désactivé' });
    if (user.allowed_ips?.length && !user.allowed_ips.some((c) => ipInCidr(req.ip, c))) {
      return reply.code(403).send({ error: 'IP non autorisée pour ce compte' });
    }
    if (user.totp_enabled) {
      if (!totp) return reply.code(200).send({ totp_required: true });
      const ok = authenticator.check(totp, decrypt(user.totp_secret));
      if (!ok) { await registerFailure(req.ip, 'login'); return reply.code(401).send({ error: 'Code 2FA invalide' }); }
    }
    await query('UPDATE users SET last_login_at=now(), last_login_ip=$2 WHERE id=$1', [user.id, req.ip]);
    const tokens = await app.signTokens(user, req.ip);
    user.ancestors = await ancestorsOf(user.id);
    await audit({ user, ip: req.ip }, 'login', 'user', user.id);
    return { ...tokens, user: publicUser(user), ...setupFlags(user) };
  });

  app.post('/refresh', async (req, reply) => {
    const { refresh } = req.body || {};
    try {
      const payload = app.jwt.verify(refresh);
      const state = await redis.get(`refresh:${payload.jti}`);
      if (payload.type !== 'refresh' || !state) throw new Error();
      const user = await one('SELECT * FROM users WHERE id=$1 AND status=$2', [payload.id, 'active']);
      if (!user) throw new Error();
      // rotation avec délai de grâce : un jeton déjà utilisé reste accepté 60 s (deux onglets / deux appareils qui rafraîchissent
      // en même temps ne se déconnectent plus mutuellement) ; chaque appareil garde ensuite sa propre chaîne de jetons
      if (state !== 'used') await redis.set(`refresh:${payload.jti}`, 'used', 'EX', 60);
      const tokens = await app.signTokens(user, req.ip);
      user.ancestors = await ancestorsOf(user.id);
      return { ...tokens, user: publicUser(user) };
    } catch {
      return reply.code(401).send({ error: 'Refresh token invalide' });
    }
  });

  app.post('/logout', { preHandler: app.authenticate }, async (req) => {
    const { refresh } = req.body || {};
    try { const p = app.jwt.decode(refresh); if (p?.jti) await redis.del(`refresh:${p.jti}`); } catch {}
    return { ok: true };
  });

  app.get('/me', { preHandler: app.authenticate }, async (req) => {
    const user = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (user) user.ancestors = await ancestorsOf(user.id);
    return { view_only: !!req.user.ro, user: publicUser(user), version: config.version, settings: { panel_name: getSetting('panel_name'), panel_theme: getSetting('panel_theme', 'clair'), panel_language: getSetting('panel_language', 'fr') }, ...setupFlags(user) };
  });

  // Changement de mot de passe : { current, next } (historique) ou { current_password, new_password }. Lève must_change_password.
  const changePassword = async (req, reply) => {
    const b = req.body || {};
    const current = b.current ?? b.current_password; const next = b.next ?? b.new_password;
    if (!next || String(next).length < 8) return reply.code(400).send({ error: 'Mot de passe trop court (8 min)' });
    const user = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!(await verifyPassword(user.password_hash, current || ''))) return reply.code(400).send({ error: 'Mot de passe actuel incorrect' });
    await query('UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1', [user.id, await hashPassword(String(next))]);
    await audit(req, 'password_change', 'user', user.id);
    return { ok: true };
  };
  app.post('/password', { preHandler: app.authenticate }, changePassword);
  app.post('/change-password', { preHandler: app.authenticate }, changePassword);

  // --- 2FA TOTP ---
  app.post('/2fa/setup', { preHandler: app.authenticate }, async (req) => {
    const secret = authenticator.generateSecret();
    await redis.set(`totp:setup:${req.user.id}`, secret, 'EX', 600);
    const otpauth = authenticator.keyuri(req.user.username, getSetting('panel_name', 'NetCast'), secret);
    return { secret, otpauth };
  });

  app.post('/2fa/enable', { preHandler: app.authenticate }, async (req, reply) => {
    const secret = await redis.get(`totp:setup:${req.user.id}`);
    if (!secret) return reply.code(400).send({ error: 'Setup expiré, recommencez' });
    if (!authenticator.check(String(req.body?.code || ''), secret)) return reply.code(400).send({ error: 'Code invalide' });
    await query('UPDATE users SET totp_secret=$2, totp_enabled=true WHERE id=$1', [req.user.id, encrypt(secret)]);
    await redis.del(`totp:setup:${req.user.id}`);
    await audit(req, '2fa_enable', 'user', req.user.id);
    return { ok: true };
  });

  app.put('/theme', { preHandler: app.authenticate }, async (req) => { const t = String(req.body?.theme || '').slice(0, 32); await query('UPDATE users SET theme=$2 WHERE id=$1', [req.user.id, t || null]); return { ok: true, theme: t }; });

  // ---- Clé API (API admin XUI / Xtream legacy) ----
  app.get('/api-key', { preHandler: app.authenticate }, async (req) => { const u = await one('SELECT api_key, api_allowed_ips FROM users WHERE id=$1', [req.user.id]); return { api_key: u.api_key, api_allowed_ips: u.api_allowed_ips || [], access_code: getSetting('api_access_code', ''), base: config.publicUrl.replace(/\/$/, '') }; });
  app.post('/api-key', { preHandler: app.authenticate }, async (req) => {
    const key = randomToken(24);
    await query('UPDATE users SET api_key=$2 WHERE id=$1', [req.user.id, key]);
    await audit(req, 'api_key_generate', 'user', req.user.id);
    return { api_key: key };
  });
  app.delete('/api-key', { preHandler: app.authenticate }, async (req) => { await query('UPDATE users SET api_key=NULL WHERE id=$1', [req.user.id]); await audit(req, 'api_key_revoke', 'user', req.user.id); return { ok: true }; });
  app.put('/api-key/ips', { preHandler: app.authenticate }, async (req) => { const ips = (req.body?.ips || []).map((x) => String(x).trim()).filter(Boolean); await query('UPDATE users SET api_allowed_ips=$2 WHERE id=$1', [req.user.id, ips]); return { ok: true, ips }; });

  app.post('/2fa/disable', { preHandler: app.authenticate }, async (req, reply) => {
    const user = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!(await verifyPassword(user.password_hash, req.body?.password || ''))) return reply.code(400).send({ error: 'Mot de passe incorrect' });
    await query('UPDATE users SET totp_secret=NULL, totp_enabled=false WHERE id=$1', [req.user.id]);
    await audit(req, '2fa_disable', 'user', req.user.id);
    return { ok: true };
  });
}

/** Drapeaux de première installation renvoyés au login / GET /me : setup_done (setting) et must_change_password (compte). */
function setupFlags(u) {
  return { must_change_password: !!u.must_change_password, setup_done: getSetting('setup_done', true) !== false };
}

export function publicUser(u) {
  return { permissions: u.permissions && typeof u.permissions === 'object' ? u.permissions : {}, effective_permissions: effectivePermissions(u), group_id: u.group_id ?? null, id: u.id, username: u.username, email: u.email, role: u.role, credits: u.credits, totp_enabled: u.totp_enabled, totp_required: u.totp_required, parent_id: u.parent_id, status: u.status, created_at: u.created_at, last_login_at: u.last_login_at,
    allowed_bouquet_ids: u.allowed_bouquet_ids || [], can_trial: !!u.can_trial, trials_per_day: u.trials_per_day ?? 0, trial_duration_hours: u.trial_duration_hours ?? 24, trial_max_connections: u.trial_max_connections ?? 1, forced_server_id: u.forced_server_id ?? null, theme: u.theme || null, must_change_password: !!u.must_change_password };
}
