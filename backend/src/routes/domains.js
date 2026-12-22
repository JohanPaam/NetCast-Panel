// /api/domains : domaines individuels (admin : tous + approbation ; revendeur : les siens), /api/push, /api/mail
import { one, many, query } from '../db/pool.js';
import { audit, sysLog } from '../lib/logger.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { applyServer, refreshSslInfo, validDomain, renewExpiring } from '../services/domainService.js';
import { reloadRedirects } from '../services/domainRedirect.js';
import { readConfig, forgetDomain, addApiDomain } from '../lib/servicesConfig.js';
import { vapidPublicKey, subscribe, unsubscribe, notify } from '../services/push.js';
import { testSmtp, smtpConfigured, expiryEmailHtml, sendExpiryMail, sendExpiryReminders, renderTemplate, expiryVars } from '../services/mailer.js';

const ADMIN = ['admin', 'superadmin'];
const isAdmin = (req) => ADMIN.includes(req.user.role);

export default async function domainRoutes(app) {
  const auth = app.authenticate;
  const admin = app.requireRole('admin');
  const SEL = `d.*, s.name AS server_name, s.type AS server_type, s.host AS server_host, u.username AS owner_name, u.role AS owner_role, a.username AS approved_by_name`;
  const FROM = `FROM domains d JOIN servers s ON s.id = d.server_id LEFT JOIN users u ON u.id = d.owner_id LEFT JOIN users a ON a.id = d.approved_by`;

  /** Liste : admin = tout (filtre status / owner) ; revendeur = ses domaines (et ceux de ses sous-revendeurs) */
  app.get('/', { preHandler: auth }, async (req) => {
    const params = []; const where = [];
    if (!isAdmin(req)) { params.push(await app.scopeUserIds(req)); where.push(`d.owner_id = ANY($${params.length})`); }
    if (req.query.status) { params.push(req.query.status); where.push(`d.status = $${params.length}`); }
    if (req.query.server_id) { params.push(Number(req.query.server_id)); where.push(`d.server_id = $${params.length}`); }
    const rows = await many(`SELECT ${SEL} ${FROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.status = 'pending' DESC, d.is_admin DESC, d.name`, params);
    return { rows, pending: rows.filter((r) => r.status === 'pending').length, reseller_enabled: getSetting('reseller_domains_enabled', true) !== false, admin_domain: getSetting('admin_domain', ''), services: (({ _init, ...c }) => c)(readConfig()), primary: { admin: getSetting('admin_domain', ''), client: getSetting('client_portal_domain', ''), xtream: String(getSetting('player_public_url', '') || '').replace(/^https?:\/\//, '').replace(/\/$/, '') } };
  });
  /** Serveurs proposés aux revendeurs (nom + IP à faire pointer) */
  app.get('/servers', { preHandler: auth }, async () => many(`SELECT id, name, type, host FROM servers WHERE enabled = true ORDER BY type = 'main' DESC, id`));

  /** Ajout : admin -> approuvé et appliqué ; revendeur -> en attente d'approbation */
  app.post('/', { preHandler: auth }, async (req, reply) => {
    const name = String(req.body?.name || '').trim().toLowerCase();
    if (!validDomain(name)) return reply.code(400).send({ error: 'Nom de domaine invalide' });
    if (!isAdmin(req) && getSetting('reseller_domains_enabled', true) === false) return reply.code(403).send({ error: 'Les domaines revendeurs sont désactivés' });
    const server = await one('SELECT id, type FROM servers WHERE id=$1 AND enabled=true', [Number(req.body?.server_id)]);
    if (!server) return reply.code(400).send({ error: 'Serveur invalide' });
    const adminDomain = false;
    const ownerId = isAdmin(req) ? (req.body?.owner_id ? Number(req.body.owner_id) : null) : req.user.id;
    const status = isAdmin(req) ? 'approved' : 'pending';
    // mode « proxy » (edge uniquement, admin) : l'edge relaie ce domaine vers le main au lieu de diffuser lui-même
    let mode = isAdmin(req) && server.type !== 'main' && ['proxy', 'host'].includes(req.body?.mode) ? req.body.mode : 'serve';
    const kind = isAdmin(req) ? 'any' : 'reseller';
    // espace client / panel sur un edge : forcément hébergé ou relayé (le Node de l'edge sait quoi faire)
    const d = await one(`INSERT INTO domains (name, server_id, owner_id, status, ssl_enabled, force_https, is_admin, note, approved_at, approved_by, mode, kind)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [name, server.id, ownerId, status, !!req.body?.ssl_enabled, !!req.body?.force_https && !!req.body?.ssl_enabled, adminDomain, String(req.body?.note || '').slice(0, 255) || null, status === 'approved' ? new Date() : null, status === 'approved' ? req.user.id : null, mode, kind]).catch((e) => { throw new Error(/unique/i.test(e.message) ? 'Ce domaine existe déjà' : e.message); });
    await audit(req, 'domain.create', 'domains', d.id, { name, status });
    if (status === 'approved') { if (!isAdmin(req)) await addApiDomain(name).catch(() => {}); applyServer(server.id, { log: true }).catch(() => {}); }
    else { sysLog('panel', `Domaine ${name} demandé par ${req.user.username} — en attente d'approbation`); notify({ roles: ADMIN }, { title: 'Nouveau domaine à approuver', body: `${req.user.username} demande ${name}`, url: '/domains', tag: 'domain' }).catch(() => {}); }
    return d;
  });

  /** Modification (admin : tout ; revendeur : SSL souhaité / note sur son domaine — repasse en attente si le nom change) */
  app.put('/:id', { preHandler: auth }, async (req, reply) => {
    const d = await one('SELECT * FROM domains WHERE id=$1', [req.params.id]);
    if (!d) return reply.code(404).send({ error: 'Introuvable' });
    if (!isAdmin(req) && !(await app.scopeUserIds(req)).includes(d.owner_id)) return reply.code(403).send({ error: 'Accès refusé' });
    const b = req.body || {}; const set = {};
    if (b.ssl_enabled !== undefined) set.ssl_enabled = !!b.ssl_enabled;
    if (b.force_https !== undefined) set.force_https = !!b.force_https;
    if (b.note !== undefined) set.note = String(b.note).slice(0, 255) || null;
    if (isAdmin(req)) {
      if (b.redirect_to !== undefined) { const rt = String(b.redirect_to || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0]; if (rt && !validDomain(rt)) return reply.code(400).send({ error: 'Domaine de redirection invalide' }); if (rt && rt === d.name.toLowerCase()) return reply.code(400).send({ error: 'Un domaine ne peut pas se rediriger vers lui-même' }); set.redirect_to = rt || null; }
      if (b.owner_id !== undefined) set.owner_id = b.owner_id ? Number(b.owner_id) : null;
      if (b.server_id !== undefined) set.server_id = Number(b.server_id);
      if (b.mode !== undefined) set.mode = ['proxy', 'host'].includes(b.mode) ? b.mode : 'serve';
    }
    if (set.ssl_enabled === false) { set.force_https = false; set.ssl_status = 'none'; set.ssl_error = null; }
    const keys = Object.keys(set); if (!keys.length) return d;
    const r = await one(`UPDATE domains SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1 RETURNING *`, [d.id, ...keys.map((k) => set[k])]);
    await audit(req, 'domain.update', 'domains', d.id, set);
    if (set.redirect_to !== undefined) reloadRedirects().catch(() => {});
    if (r.status === 'approved') {
      if (set.force_https !== undefined && readConfig().api.primary === d.name.toLowerCase()) { const { saveConfig } = await import('../lib/servicesConfig.js'); await saveConfig({}); } // URL lecteurs http/https
      applyServer(r.server_id, { log: true }).catch(() => {});
      if (set.server_id && set.server_id !== d.server_id) applyServer(d.server_id).catch(() => {});
    }
    return r;
  });

  /** Approbation / refus (admin) */
  app.post('/:id/approve', { preHandler: admin }, async (req, reply) => {
    const d = await one(`UPDATE domains SET status='approved', approved_at=now(), approved_by=$2 WHERE id=$1 RETURNING *`, [req.params.id, req.user.id]);
    if (!d) return reply.code(404).send({ error: 'Introuvable' });
    await audit(req, 'domain.approve', 'domains', d.id, { name: d.name });
    sysLog('panel', `Domaine ${d.name} approuvé par ${req.user.username}`);
    if (d.owner_id) await addApiDomain(d.name).catch(() => {});
    if (d.owner_id) notify([d.owner_id], { title: 'Domaine approuvé', body: `${d.name} est actif${d.ssl_enabled ? ' — certificat SSL en cours' : ''}`, url: '/domains', tag: 'domain' }).catch(() => {});
    const out = await applyServer(d.server_id, { log: true }).catch((e) => ({ error: e.message }));
    return { ...d, apply: out };
  });
  app.post('/:id/reject', { preHandler: admin }, async (req, reply) => {
    const d = await one(`UPDATE domains SET status='rejected', note=COALESCE($2, note) WHERE id=$1 RETURNING *`, [req.params.id, req.body?.reason ? String(req.body.reason).slice(0, 255) : null]);
    if (!d) return reply.code(404).send({ error: 'Introuvable' });
    await audit(req, 'domain.reject', 'domains', d.id, { name: d.name });
    if (d.owner_id) notify([d.owner_id], { title: 'Domaine refusé', body: `${d.name}${req.body?.reason ? ' : ' + req.body.reason : ''}`, url: '/domains', tag: 'domain' }).catch(() => {});
    return d;
  });
  /** Certificat : relecture / (re)génération / renouvellement */
  app.get('/:id/ssl-info', { preHandler: auth }, async (req, reply) => {
    const d = await one('SELECT * FROM domains WHERE id=$1', [req.params.id]);
    if (!d) return reply.code(404).send({ error: 'Introuvable' });
    if (!isAdmin(req) && !(await app.scopeUserIds(req)).includes(d.owner_id)) return reply.code(403).send({ error: 'Accès refusé' });
    const info = await refreshSslInfo(d.id);
    return { ok: !!info?.expires, ...(info || {}) };
  });
  app.post('/:id/ssl', { preHandler: admin }, async (req, reply) => {
    const d = await one('SELECT * FROM domains WHERE id=$1', [req.params.id]);
    if (!d) return reply.code(404).send({ error: 'Introuvable' });
    if (d.status !== 'approved') return reply.code(400).send({ error: 'Domaine non approuvé' });
    if (!d.ssl_enabled) await query('UPDATE domains SET ssl_enabled=true WHERE id=$1', [d.id]);
    await audit(req, 'domain.ssl', 'domains', d.id, { name: d.name });
    return applyServer(d.server_id, { ssl: true, log: true });
  });
  app.post('/renew-all', { preHandler: admin }, async (req) => { await audit(req, 'domain.renew_all', 'domains', null); return renewExpiring(); });
  app.post('/apply/:serverId', { preHandler: admin }, async (req) => applyServer(Number(req.params.serverId), { log: true }));
  app.delete('/:id', { preHandler: auth }, async (req, reply) => {
    const d = await one('SELECT * FROM domains WHERE id=$1', [req.params.id]);
    if (!d) return reply.code(404).send({ error: 'Introuvable' });
    if (!isAdmin(req) && !(await app.scopeUserIds(req)).includes(d.owner_id)) return reply.code(403).send({ error: 'Accès refusé' });
    await query('DELETE FROM domains WHERE id=$1', [d.id]);
    await forgetDomain(d.name).catch(() => {}); // retiré de tous les services
    await audit(req, 'domain.delete', 'domains', d.id, { name: d.name });
    if (d.status === 'approved') applyServer(d.server_id, { ssl: false }).catch(() => {});
    return { ok: true };
  });
}

/** /api/push : clé publique, abonnement, désabonnement, test */
export async function pushRoutes(app) {
  const auth = app.authenticate;
  app.get('/vapid', { preHandler: auth }, async () => ({ key: vapidPublicKey() }));
  app.post('/subscribe', { preHandler: auth }, async (req) => { await subscribe(req.user.id, req.body?.subscription || req.body, req.headers['user-agent']); return { ok: true }; });
  app.post('/unsubscribe', { preHandler: auth }, async (req) => { if (req.body?.endpoint) await unsubscribe(req.body.endpoint); return { ok: true }; });
  app.post('/test', { preHandler: auth }, async (req) => ({ sent: await notify([req.user.id], { title: getSetting('panel_name', 'NetCast'), body: 'Les notifications fonctionnent sur cet appareil.', url: '/', tag: 'test' }) }));
  app.get('/status', { preHandler: auth }, async (req) => ({ subscriptions: (await one('SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id=$1', [req.user.id])).n }));
}

/** Line visible par le demandeur (admin : toutes ; revendeur : ses lines et celles de ses sous-revendeurs) */
async function scopedLineFor(app, req, id) {
  const line = await one('SELECT * FROM lines WHERE id=$1', [id]); if (!line) return null;
  if (req.user.role === 'superadmin' || req.user.role === 'admin') return line;
  const scope = await app.scopeUserIds(req); return scope && !scope.includes(line.owner_id) ? null : line;
}
/** /api/mail : test SMTP */
export async function mailRoutes(app) {
  const sa = app.requireRole('superadmin');
  app.get('/status', { preHandler: app.authenticate }, async () => ({ configured: smtpConfigured() }));
  /** Rappel d'expiration : aperçu (HTML rendu avec les valeurs d'exemple ou d'une line), test, exécution manuelle */
  app.post('/expiry-preview', { preHandler: sa }, async (req) => {
    const line = req.body?.line_id ? await one('SELECT * FROM lines WHERE id=$1', [req.body.line_id]) : null;
    const l = line || { username: 'client_demo', email: 'client@exemple.com', exp_date: new Date(Date.now() + 7 * 86400e3), max_connections: 1 };
    const days = req.body?.days === 0 ? 0 : Number(req.body?.days) || 7; // 0 = message du jour de l'expiration
    const v = expiryVars(l, days);
    const subject = renderTemplate(req.body?.subject ?? ((days === 0 && getSetting('expiry_mail_subject_0', '')) || getSetting('expiry_mail_subject', '')), v);
    const html = expiryEmailHtml(l, days, { body: req.body?.body ?? null });
    return { subject, html, vars: v };
  });
  app.post('/expiry-test', { preHandler: sa }, async (req, reply) => {
    const to = String(req.body?.to || '').trim(); if (!to) return reply.code(400).send({ error: 'Adresse requise' });
    const days = req.body?.days === 0 ? 0 : Number(req.body?.days) || 7;
    const l = { username: 'client_demo', email: to, exp_date: new Date(Date.now() + days * 86400e3), max_connections: 1 };
    try { return await sendExpiryMail(l, days, { to }); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** E-mail de création de compte : aperçu (gabarit du panel ou texte en cours d'édition) et test. Ouvert à tout utilisateur connecté :
   *  un revendeur prévisualise SON gabarit (ou celui qui s'appliquerait à ses lines) ; sujet / corps fournis = texte en cours d'édition. */
  app.post('/welcome-preview', { preHandler: app.authenticate }, async (req) => {
    const { welcomeEmailHtml, resolveMailConfig } = await import('../services/mailer.js');
    const line = req.body?.line_id ? await scopedLineFor(app, req, req.body.line_id) : null;
    const l = line || { username: 'client_demo', password: 'motdepasse123', email: 'client@exemple.com', exp_date: new Date(Date.now() + 30 * 86400e3), max_connections: 1 };
    const cfg = req.user.role === 'superadmin' && !line ? null : await resolveMailConfig(line ? line.owner_id : req.user.id);
    const sub = typeof req.body?.subject === 'string' && req.body.subject.trim() ? req.body.subject : null;
    const body = typeof req.body?.body === 'string' && req.body.body.trim() ? req.body.body : null;
    return welcomeEmailHtml(l, { subject: sub, body, config: cfg });
  });
  app.post('/welcome-test', { preHandler: app.authenticate }, async (req, reply) => {
    const to = String(req.body?.to || '').trim(); if (!to) return reply.code(400).send({ error: 'Adresse requise' });
    const { sendWelcomeMail, resolveMailConfig } = await import('../services/mailer.js');
    const l = { username: 'client_demo', password: 'motdepasse123', email: to, exp_date: new Date(Date.now() + 30 * 86400e3), max_connections: 1 };
    const cfg = req.user.role === 'superadmin' ? null : await resolveMailConfig(req.user.id);
    try { return await sendWelcomeMail(l, { to, config: cfg }); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** E-mail du Bilan : aperçu et test du gabarit en cours d'édition, sur des chiffres d'exemple */
  const wrappedSample = async (req) => {
    const { wrappedEmailHtml, wrappedSubject, WRAPPED_SAMPLE } = await import('../services/mailer.js');
    const panel = getSetting('panel_name', 'NetCast'); const year = new Date().getFullYear();
    const sub = typeof req.body?.subject === 'string' && req.body.subject.trim() ? req.body.subject : null;
    const body = typeof req.body?.body === 'string' && req.body.body.trim() ? req.body.body : null;
    return { subject: wrappedSubject(year, panel, sub), html: wrappedEmailHtml(WRAPPED_SAMPLE, { username: 'client_demo', panel, year, url: '#', body }) };
  };
  app.post('/wrapped-preview', { preHandler: sa }, async (req) => wrappedSample(req));
  app.post('/wrapped-test', { preHandler: sa }, async (req, reply) => {
    const to = String(req.body?.to || '').trim(); if (!to) return reply.code(400).send({ error: 'Adresse requise' });
    const { sendMail } = await import('../services/mailer.js');
    try { return await sendMail({ to, ...(await wrappedSample(req)) }); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  app.post('/reset-preview', { preHandler: app.authenticate }, async (req) => {
    const { resetEmailHtml, resolveMailConfig } = await import('../services/mailer.js');
    const { portalUrl } = await import('../services/clientMail.js');
    const l = { username: 'client_demo', email: 'client@exemple.com' };
    const cfg = req.user.role === 'superadmin' ? null : await resolveMailConfig(req.user.id);
    const sub = typeof req.body?.subject === 'string' && req.body.subject.trim() ? req.body.subject : null;
    const body = typeof req.body?.body === 'string' && req.body.body.trim() ? req.body.body : null;
    return resetEmailHtml(l, `${String(await portalUrl()).replace(/\/$/, '')}/reset/EXEMPLE-DE-JETON`, 60, { subject: sub, body, config: cfg });
  });
  app.post('/reset-test', { preHandler: app.authenticate }, async (req, reply) => {
    const to = String(req.body?.to || '').trim(); if (!to) return reply.code(400).send({ error: 'Adresse requise' });
    const { sendResetMail, resolveMailConfig } = await import('../services/mailer.js');
    const { portalUrl } = await import('../services/clientMail.js');
    const cfg = req.user.role === 'superadmin' ? null : await resolveMailConfig(req.user.id);
    try { return await sendResetMail({ username: 'client_demo', email: to }, `${String(await portalUrl()).replace(/\/$/, '')}/reset/EXEMPLE-DE-JETON`, 60, { to, config: cfg }); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  app.post('/expiry-run', { preHandler: sa }, async (req) => { await audit(req, 'mail.expiry_run', 'settings', null); return sendExpiryReminders(); });
  app.post('/test', { preHandler: sa }, async (req, reply) => {
    const to = String(req.body?.to || req.user.email || '').trim();
    if (!to) return reply.code(400).send({ error: 'Adresse de destination requise' });
    try { const r = await testSmtp(to); await audit(req, 'mail.test', 'settings', null, { to }); return r; } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
}
