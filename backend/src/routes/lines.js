import { playerPublicUrl, getSetting } from '../lib/settings.js';
// /api/lines : abonnements (M3U / MAC / Enigma2), crédits revendeurs, connexions, activité
import { lineStats, createWrappedToken } from '../services/watchStats.js';
import { sendWrappedToLine, sendExpiryMail, sendWelcomeMail, resolveMailConfig } from '../services/mailer.js';
import { one, many, query, tx, buildUpdate } from '../db/pool.js';
import { randomString } from '../lib/crypto.js';
import { audit, sysLog } from '../lib/logger.js';
import { cacheDelPattern, redis } from '../lib/redis.js';
import { activeConnections, killLineConnections, endConnection, invalidateLine } from '../services/lineAuth.js';
import { ROLE_LEVEL } from '../plugins/auth.js';
import { hiddenTest } from '../lib/visibility.js';
import { config } from '../config.js';
import { request as undiciRequest } from 'undici';

const ADMIN_FIELDS = ['token_mode', 'is_isplock', 'bypass_ua', 'contact', 'email', 'username', 'password', 'line_type', 'mac_address', 'owner_id', 'package_id', 'bouquet_ids', 'max_connections', 'exp_date', 'is_trial', 'enabled', 'admin_enabled', 'is_restreamer', 'allowed_ips', 'allowed_user_agents', 'forced_country', 'blocked_isps_bypass', 'allow_datacenter', 'allow_vpn', 'allowed_outputs', 'notes', 'reseller_notes', 'forced_server_id', 'low_latency_mode', 'contacts'];
/** « Toutes les lines » (3.13.4) : admin seulement, et jamais pour supprimer, bannir, désactiver ou couper */
export const bulkWide = (body, action, admin) => body?.all === true && admin === true && ['bouquets', 'add_bouquets', 'extend', 'set_exp', 'owner', 'max_connections', 'forced_server'].includes(action);
const RESELLER_FIELDS = ['password', 'mac_address', 'bouquet_ids', 'enabled', 'allowed_outputs', 'reseller_notes', 'forced_country', 'forced_server_id', 'email', 'contact', 'low_latency_mode', 'contacts'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
/** Moyens de contact structurés (lines.contacts, JSONB { méthode: valeur }) */
export const CONTACT_METHODS = ['phone', 'whatsapp', 'telegram', 'signal', 'discord', 'instagram', 'snapchat', 'other'];
/** Normalise e-mail / contact : chaîne vide → null, e-mail invalide → erreur ; contacts : clés connues, valeurs texte ≤ 255, vides retirées */
function normContact(data) {
  if (data.contacts !== undefined) {
    const src = data.contacts && typeof data.contacts === 'object' && !Array.isArray(data.contacts) ? data.contacts : {};
    const out = {}; for (const k of CONTACT_METHODS) { const v = src[k] == null ? '' : String(src[k]).trim(); if (v) out[k] = v.slice(0, 255); }
    data.contacts = JSON.stringify(out);
  }
  if (data.email !== undefined) { const v = data.email == null ? '' : String(data.email).trim(); if (v && !EMAIL_RE.test(v)) throw Object.assign(new Error('Adresse e-mail invalide'), { status: 400 }); data.email = v ? v.slice(0, 255) : null; }
  if (data.contact !== undefined) { const v = data.contact == null ? '' : String(data.contact).trim(); data.contact = v ? v.slice(0, 255) : null; }
}

const isAdmin = (req) => ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin;
/** Ajoute N mois calendaires (31 janv. + 1 mois = 28/29 fév.) */
export function addMonths(date, n) { const d = new Date(date); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d; }
const genMac = () => '00:1A:79:' + [0, 0, 0].map(() => Math.floor(Math.random() * 256).toString(16).padStart(2, '0').toUpperCase()).join(':');

async function scopedLine(app, req, id) {
  const line = await one('SELECT * FROM lines WHERE id=$1', [id]);
  if (!line) return null;
  if (!isAdmin(req)) {
    const scope = await app.scopeUserIds(req);
    if (!scope.includes(line.owner_id)) return null;
  }
  return line;
}

/** Débite des crédits (transactionnel). Lève une erreur si solde insuffisant. */
export async function debit(client, userId, amount, actorId, reason) {
  if (!amount || amount <= 0) return;
  const u = await client.query('SELECT credits FROM users WHERE id=$1 FOR UPDATE', [userId]);
  const bal = u.rows[0]?.credits ?? 0;
  if (bal < amount) throw Object.assign(new Error(`Crédits insuffisants (${bal} disponibles, ${amount} requis)`), { status: 402 });
  await client.query('UPDATE users SET credits = credits - $2 WHERE id=$1', [userId, amount]);
  await client.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$2,$3,$4,$5)', [userId, actorId, -amount, bal - amount, reason]);
}

export default async function lineRoutes(app) {
  const auth = app.authenticate;

  app.get('/', { preHandler: auth }, async (req) => {
    const { q = '', page = 1, limit = 50, status, owner_id, sort, dir } = req.query;
    const params = []; const where = [];
    const scope = await app.scopeUserIds(req);
    if (scope) { params.push(scope); where.push(`l.owner_id = ANY($${params.length})`); }
    if (owner_id) { params.push(owner_id); where.push(`l.owner_id = $${params.length}`); }
    // recherche : chaque mot doit se trouver dans au moins un champ (identifiant, mot de passe, MAC, notes admin et revendeur, e-mail,
    // contact, dernière IP, propriétaire, package) ; un nombre trouve aussi l'identifiant de la line
    for (const term of String(q).trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
      params.push(`%${term.replace(/[\\%_]/g, '\\$&')}%`); const n = params.length;
      const like = ['l.username', 'l.password', 'l.mac_address', 'l.reseller_notes', 'l.email', 'l.contact', ...(scope ? [] : ['l.notes', 'l.last_ip::text'])].map((c) => `${c} ILIKE $${n}`);
      like.push(`EXISTS (SELECT 1 FROM users ou WHERE ou.id = l.owner_id AND ou.username ILIKE $${n})`, `EXISTS (SELECT 1 FROM packages pk WHERE pk.id = l.package_id AND pk.name ILIKE $${n})`);
      if (/^\d{1,9}$/.test(term)) { params.push(Number(term)); like.push(`l.id = $${params.length}`, `l.device_id = $${params.length}`); }
      where.push('(' + like.join(' OR ') + ')');
    }
    // type : 'm3u', 'mac' (MAG / Stalker) ou 'enigma2' — une page du menu par type ; 'line' = tout sauf MAC (ancien lien)
    if (['m3u', 'mac', 'enigma2'].includes(req.query.type)) where.push(`l.line_type = '${req.query.type}'`); else if (req.query.type === 'line') where.push(`l.line_type <> 'mac'`);
    if (req.query.package_id) { params.push(Number(req.query.package_id) || 0); where.push(`l.package_id = $${params.length}`); }
    if (req.query.bouquet_id) { params.push(Number(req.query.bouquet_id) || 0); where.push(`$${params.length} = ANY(l.bouquet_ids)`); }
    if (status === 'active') where.push(`l.enabled AND l.admin_enabled AND (l.exp_date IS NULL OR l.exp_date > now())`);
    if (status === 'expired') where.push(`l.exp_date IS NOT NULL AND l.exp_date <= now()`);
    if (status === 'expiring_7d') where.push(`l.enabled AND l.admin_enabled AND l.exp_date IS NOT NULL AND l.exp_date > now() AND l.exp_date <= now() + interval '7 days'`);
    if (status === 'expired_7d') where.push(`l.exp_date IS NOT NULL AND l.exp_date <= now() AND l.exp_date > now() - interval '7 days'`);
    if (status === 'expired_30d') where.push(`l.exp_date IS NOT NULL AND l.exp_date <= now() AND l.exp_date > now() - interval '30 days'`);
    if (status === 'disabled') where.push(`(NOT l.enabled OR NOT l.admin_enabled)`);
    if (status === 'trial') where.push(`l.is_trial`);
    if (status === 'online') where.push(`l.last_active_at > now() - interval '1 minute'`);
    if (status === 'expiring') where.push(`l.exp_date BETWEEN now() AND now() + ($${params.push(String(req.query.days || 7))} || ' days')::interval`);
    if (status === 'mac') where.push(`l.line_type = 'mac'`);
    if (status === 'enigma2') where.push(`l.line_type = 'enigma2'`);
    if (status === 'restreamer') where.push(`l.is_restreamer`);
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const order = sort && /^[a-z_]+$/.test(sort) && !(scope && hiddenTest('line', req.user, ['last_ip', 'allowed_ips', 'isp_lock_asn'])(sort)) ? `l.${sort} ${dir === 'asc' ? 'ASC' : 'DESC'}` : 'l.id DESC';
    const lim = Math.min(Number(limit) || 50, 500); const off = (Math.max(Number(page), 1) - 1) * lim;
    const total = (await one(`SELECT count(*)::int AS n FROM lines l ${w}`, params)).n;
    const rows = await many(`SELECT l.*, u.username AS owner_name, p.name AS package_name FROM lines l LEFT JOIN users u ON u.id=l.owner_id LEFT JOIN packages p ON p.id=l.package_id ${w} ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`, params);
    // connexions actives
    // connexions actives : nombre réel (membres de conns:line:<id> dont la clé conn:<id> existe encore) — un seul pipeline
    const counts = new Map();
    if (rows.length) {
      const pipe = redis.pipeline(); rows.forEach((r) => pipe.smembers(`conns:line:${r.id}`)); const res = await pipe.exec();
      const members = rows.map((r, i) => res[i]?.[1] || []);
      const all = members.flat();
      let alive = new Set();
      if (all.length) { const p2 = redis.pipeline(); all.forEach((c) => p2.exists(`conn:${c}`)); const r2 = await p2.exec(); alive = new Set(all.filter((c, i) => r2[i]?.[1])); }
      rows.forEach((r, i) => counts.set(r.id, members[i].filter((c) => alive.has(c)).length));
    }
    return { rows: rows.map((r) => ({ ...r, active_connections: counts.get(r.id) || 0, online: (counts.get(r.id) || 0) > 0 })), total, page: Number(page), limit: lim };
  });

  /** 3.21.0 — tests de connexion faits par le client depuis son espace (utile pour répondre à un ticket) */
  app.get('/:id/speedtests', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const rows = await many('SELECT id, created_at, level, mbps, latency_ms, results FROM line_speedtests WHERE line_id=$1 ORDER BY created_at DESC LIMIT 20', [line.id]);
    const names = new Map((await many('SELECT id, name FROM servers')).map((s) => [s.id, s.name]));
    return rows.map((r) => ({ ...r, results: (r.results || []).map((x) => ({ ...x, server: names.get(x.server_id) || `#${x.server_id}` })) }));
  });
  /** 3.21.0 — journal des rappels d'expiration envoyés (un revendeur ne voit que ses lines) */
  app.get('/reminders/log', { preHandler: auth }, async (req) => {
    const scope = await app.scopeUserIds(req); const params = []; let where = '';
    if (scope) { params.push(scope); where = 'WHERE l.owner_id = ANY($1)'; }
    return many(`SELECT r.line_id, l.username, r.tier, r.exp_date, r.ok, r.push, r.error, r.attempts, r.sent_at FROM line_reminder_log r JOIN lines l ON l.id = r.line_id ${where} ORDER BY r.sent_at DESC LIMIT 200`, params);
  });


  app.get('/:id', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const lastMail = await one(`SELECT max(sent_at) AS at FROM line_mail_log WHERE line_id=$1 AND kind LIKE 'expiry-%'`, [line.id]).catch(() => null);
    const lastWelcome = await one(`SELECT sent_at AS at FROM line_mail_log WHERE line_id=$1 AND kind='welcome'`, [line.id]).catch(() => null);
    return { ...line, connections: await activeConnections(line.id), last_expiry_mail_at: lastMail?.at || null, last_welcome_mail_at: lastWelcome?.at || null };
  });

  /** Rappel d'expiration envoyé à la main (SMTP / gabarit résolus : revendeur propriétaire → parent → panel) */
  /** E-mail de création de compte (identifiants + liens), envoyé à la main ou juste après la création (SMTP / gabarit résolus) */
  /** Création d'une line : l'e-mail de bienvenue est-il possible (SMTP configuré) et coché par défaut ? */
  app.get('/mail-status', { preHandler: auth }, async (req) => { const mc = await resolveMailConfig(req.user.id).catch(() => null); return { mail_available: !!(mc?.smtp_host && mc?.smtp_from), mail_source: mc?.source || null, welcome_mail_default: getSetting('welcome_mail_on_create', true) !== false }; });
  app.post('/:id/welcome-mail', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const to = String(req.body?.to || line.email || '').trim();
    if (!to) return reply.code(400).send({ error: 'Cette line n\'a pas d\'adresse e-mail' });
    if (!EMAIL_RE.test(to)) return reply.code(400).send({ error: 'Adresse e-mail du destinataire invalide' });
    try {
      const r = await sendWelcomeMail(line, { to });
      await query(`INSERT INTO line_mail_log (line_id, kind) VALUES ($1,'welcome') ON CONFLICT (line_id, kind) DO UPDATE SET sent_at = now()`, [line.id]);
      await audit(req, 'line.welcome_mail', 'lines', line.id, { to, source: r.source });
      return { ...r, to, sent_at: new Date().toISOString() };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  app.post('/:id/expiry-mail', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    if (!line.exp_date) return reply.code(400).send({ error: 'Cette line n\'a pas de date d\'expiration' });
    // destinataire au choix (body.to) : sinon l'e-mail du compte
    const to = String(req.body?.to || line.email || '').trim();
    if (!to) return reply.code(400).send({ error: 'Cette line n\'a pas d\'adresse e-mail' });
    if (!EMAIL_RE.test(to)) return reply.code(400).send({ error: 'Adresse e-mail du destinataire invalide' });
    const days = Math.max(0, Math.ceil((new Date(line.exp_date).getTime() - Date.now()) / 86400e3));
    try {
      const r = await sendExpiryMail(line, days, { to });
      await query(`INSERT INTO line_mail_log (line_id, kind) VALUES ($1,'expiry-manual') ON CONFLICT (line_id, kind) DO UPDATE SET sent_at = now()`, [line.id]);
      await audit(req, 'line.expiry_mail', 'lines', line.id, { to, days, source: r.source });
      return { ...r, to, days, sent_at: new Date().toISOString() };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  /**
   * Création : { package_id | (max_connections, exp_date/duration_days, bouquet_ids), line_type, username?, password?, mac_address?, notes }
   * Un revendeur paie package.credits_cost (0 si is_trial ou admin).
   */
  /** Vérifie qu'un revendeur n'attribue que des bouquets autorisés (users.allowed_bouquet_ids ; vide = tous). */
  const checkBouquets = (me, ids) => { const allowed = (me?.allowed_bouquet_ids || []).map(Number); if (!allowed.length) return null; const bad = (ids || []).map(Number).filter((b) => !allowed.includes(b)); return bad.length ? `Bouquet(s) non autorisé(s) pour votre compte : ${bad.join(', ')}` : null; };

  app.post('/', { preHandler: auth }, async (req, reply) => {
    const b = req.body || {};
    const admin = isAdmin(req);
    const me = admin ? null : await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    let pkg = null;
    if (b.package_id) pkg = await one('SELECT * FROM packages WHERE id=$1 AND enabled=true', [b.package_id]);
    // Essai revendeur (sans package) : autorisé par l'admin, quota par jour, durée et connexions imposées
    let trial = false;
    if (!admin) { const err = checkBouquets(me, pkg ? pkg.bouquet_ids : b.bouquet_ids); if (err) return reply.code(403).send({ error: err }); }
    // 3.14.2 — un package marqué « essai » passe par les mêmes contrôles (droit + quota par jour) : il était gratuit et sans limite
    if (!admin && (pkg ? pkg.is_trial : b.trial)) {
      if (!me.can_trial) return reply.code(403).send({ error: 'Les lines d\'essai ne sont pas autorisées pour votre compte' });
      if (me.trials_per_day > 0) { const n = (await one(`SELECT count(*)::int AS n FROM lines WHERE created_by=$1 AND is_trial AND created_at > now() - interval '1 day'`, [me.id])).n; if (n >= me.trials_per_day) return reply.code(429).send({ error: `Quota d'essais atteint (${me.trials_per_day} / 24 h)` }); }
      if (!pkg) trial = true;
    }
    if (!admin && !pkg && !trial) return reply.code(400).send({ error: 'Un package est requis' });
    const username = b.username || randomString(10);
    const password = b.password || randomString(10);
    const lineType = ['m3u', 'mac', 'enigma2'].includes(b.line_type) ? b.line_type : 'm3u';
    const mac = lineType === 'mac' ? (b.mac_address || genMac()).toUpperCase() : (b.mac_address ? String(b.mac_address).toUpperCase() : null);
    const duration = pkg ? pkg.duration_days : Number(b.duration_days || 0);
    // sécurité : un revendeur ne peut pas imposer exp_date (il paie la durée du package ; l'admin reste libre)
    const expDate = trial ? new Date(Date.now() + (me.trial_duration_hours || 24) * 3600e3) : admin && b.exp_date ? new Date(b.exp_date) : duration ? new Date(Date.now() + duration * 86400e3) : null;
    const maxConn = trial ? (me.trial_max_connections || 1) : pkg ? pkg.max_connections : Number(b.max_connections || 1);
    const bouquets = pkg ? pkg.bouquet_ids : b.bouquet_ids || [];
    const ownerId = admin && b.owner_id ? Number(b.owner_id) : req.user.id;
    const cost = admin || trial ? 0 : pkg.is_trial ? 0 : pkg.credits_cost;
    const forcedServer = b.forced_server_id ? Number(b.forced_server_id) : (me?.forced_server_id || null);
    const contact = { email: b.email, contact: b.contact, contacts: b.contacts };
    // e-mail obligatoire à la création manuelle (rappels d'expiration, Bilan) — sauf pour une line restreamer créée par un admin (pas un client final)
    const restreamer = admin && !!b.is_restreamer;
    if (!restreamer && (!contact.email || !String(contact.email).trim())) return reply.code(400).send({ error: 'L\'adresse e-mail est obligatoire' });
    try { normContact(contact); } catch (e) { return reply.code(400).send({ error: e.message }); }
    try {
      const row = await tx(async (c) => {
        await debit(c, req.user.id, cost, req.user.id, `Création line ${username}`);
        const r = await c.query(
          `INSERT INTO lines (username, password, line_type, mac_address, owner_id, package_id, bouquet_ids, max_connections, exp_date, is_trial, is_restreamer, allowed_outputs, notes, reseller_notes, forced_country, allowed_ips, email, contact, low_latency_mode, contacts)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
          [username, password, lineType, mac, ownerId, pkg?.id ?? null, bouquets, maxConn, expDate, trial || (pkg?.is_trial ?? !!b.is_trial), admin ? !!b.is_restreamer : false,
           b.allowed_outputs?.length ? b.allowed_outputs : ['m3u8', 'ts'], admin ? b.notes ?? null : null, b.reseller_notes ?? null, b.forced_country || null, admin ? b.allowed_ips || [] : [], contact.email ?? null, contact.contact ?? null, b.low_latency_mode === true, contact.contacts ?? '{}']);
        await c.query('UPDATE lines SET forced_server_id=$2, created_by=$3 WHERE id=$1', [r.rows[0].id, forcedServer, req.user.id]);
        // appareil MAC / Enigma2 : numéro d'appareil à la suite (indépendant de l'id de la line)
        if (lineType !== 'm3u') r.rows[0].device_id = (await c.query('UPDATE lines SET device_id = (SELECT COALESCE(MAX(device_id), 0) + 1 FROM lines) WHERE id=$1 RETURNING device_id', [r.rows[0].id])).rows[0].device_id;
        return r.rows[0];
      });
      await audit(req, 'line.create', 'lines', row.id, { username, cost });
      return row;
    } catch (e) {
      if (e.code === '23505') return reply.code(409).send({ error: 'Username ou MAC déjà utilisé' });
      return reply.code(e.status || 500).send({ error: e.message });
    }
  });

  app.put('/:id', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const admin = isAdmin(req);
    const data = { ...req.body };
    if (data.mac_address) data.mac_address = String(data.mac_address).toUpperCase();
    if (data.forced_server_id === '' ) data.forced_server_id = null;
    try { normContact(data); } catch (e) { return reply.code(400).send({ error: e.message }); }
    if (!admin && data.enabled === true && !line.admin_enabled) return reply.code(403).send({ error: 'Line désactivée par un administrateur' });
    if (!admin && Array.isArray(data.bouquet_ids)) { const me = await one('SELECT allowed_bouquet_ids FROM users WHERE id=$1', [req.user.id]); const err = checkBouquets(me, data.bouquet_ids); if (err) return reply.code(403).send({ error: err }); }
    const upd = buildUpdate('lines', data, admin ? ADMIN_FIELDS : RESELLER_FIELDS, line.id);
    if (!upd) return reply.code(400).send({ error: 'Aucun champ' });
    try {
      const row = await one(upd.text, upd.params);
      await invalidateLine(line, row);
      if (row.enabled === false || row.admin_enabled === false) await killLineConnections(row.id);
      await audit(req, 'line.update', 'lines', row.id, { fields: Object.keys(data) });
      return row;
    } catch (e) {
      if (e.code === '23505') return reply.code(409).send({ error: 'Username ou MAC déjà utilisé' });
      throw e;
    }
  });

  /** Prolongation : { package_id } (revendeur, débit crédits) ou { days } (admin) */
  app.post('/:id/extend', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const admin = isAdmin(req);
    const months = Number(req.body?.months || 0);
    let days = Number(req.body?.days || 0), cost = 0, pkg = null;
    if (months && admin) days = 0;
    else if (req.body?.package_id) { pkg = await one('SELECT * FROM packages WHERE id=$1 AND enabled=true', [req.body.package_id]); if (!pkg) return reply.code(400).send({ error: 'Package invalide' }); if (!admin && pkg.is_trial) return reply.code(400).send({ error: 'Un package d\'essai ne peut pas servir à prolonger une line' }); days = pkg.duration_days; cost = admin ? 0 : pkg.credits_cost; }
    else if (!admin) return reply.code(400).send({ error: 'Package requis' });
    if (!days && !months) return reply.code(400).send({ error: 'Durée invalide' });
    const base = line.exp_date && new Date(line.exp_date) > new Date() ? new Date(line.exp_date) : new Date();
    const newExp = months ? addMonths(base, months) : new Date(base.getTime() + days * 86400e3);
    try {
      const row = await tx(async (c) => {
        await debit(c, req.user.id, cost, req.user.id, `Prolongation line ${line.username} (+${days}j)`);
        const r = await c.query(`UPDATE lines SET exp_date=$2, is_trial=false, enabled=true, package_id=COALESCE($3, package_id), max_connections=COALESCE($4, max_connections), bouquet_ids=CASE WHEN $5::int[] IS NULL THEN bouquet_ids ELSE $5 END WHERE id=$1 RETURNING *`,
          [line.id, newExp, pkg?.id ?? null, pkg?.max_connections ?? null, pkg?.bouquet_ids ?? null]);
        return r.rows[0];
      });
      await invalidateLine(line, row);
      await audit(req, 'line.extend', 'lines', row.id, { days, cost, months });
      return row;
    } catch (e) { return reply.code(e.status || 500).send({ error: e.message }); }
  });

  app.delete('/:id', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    await killLineConnections(line.id);
    await query('DELETE FROM lines WHERE id=$1', [line.id]);
    await invalidateLine(line);
    await audit(req, 'line.delete', 'lines', line.id, { username: line.username });
    return { ok: true };
  });

  app.post('/bulk', { preHandler: auth }, async (req, reply) => {
    let { ids = [], action, data = {} } = req.body || {};
    ids = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger);
    const wide = bulkWide(req.body, action, !!isAdmin(req));
    if (req.body?.all && !wide) return reply.code(400).send({ error: 'Cette action ne peut pas viser toutes les lines' });
    if (wide) ids = (await many('SELECT id FROM lines')).map((r) => r.id);
    if (req.body?.exclude_restreamers) ids = (await many('SELECT id FROM lines WHERE id = ANY($1) AND NOT COALESCE(is_restreamer, false)', [ids])).map((r) => r.id);
    const scope = await app.scopeUserIds(req);
    // sécurité : un revendeur n'agit (kill / disable / invalidation comprises) que sur les lines de son périmètre
    if (scope && ids.length) ids = (await many('SELECT id FROM lines WHERE id = ANY($1) AND owner_id = ANY($2)', [ids, scope])).map((r) => r.id);
    if (!ids.length) return reply.code(400).send({ error: req.body?.exclude_restreamers || wide ? 'Aucune line concernée' : 'ids requis' });
    const params = [ids]; let scopeSql = '';
    if (scope) { params.push(scope); scopeSql = ' AND owner_id = ANY($2)'; }
    if (action === 'delete') await query(`DELETE FROM lines WHERE id = ANY($1)${scopeSql}`, params);
    else if (action === 'enable') await query(`UPDATE lines SET enabled=true WHERE id = ANY($1)${scopeSql}`, params);
    else if (action === 'disable') { await query(`UPDATE lines SET enabled=false WHERE id = ANY($1)${scopeSql}`, params); for (const id of ids) await killLineConnections(id); }
    else if (action === 'bouquets' && isAdmin(req)) await query(`UPDATE lines SET bouquet_ids=$2 WHERE id = ANY($1)`, [ids, data.bouquet_ids || []]);
    else if (action === 'add_bouquets' && isAdmin(req)) await query(`UPDATE lines SET bouquet_ids = (SELECT array_agg(DISTINCT x) FROM unnest(bouquet_ids || $2::int[]) x) WHERE id = ANY($1)`, [ids, data.bouquet_ids || []]);
    else if (action === 'extend' && isAdmin(req)) {
      const months = Number(data.months || 0), days = Number(data.days || 0);
      if (!months && !days) return reply.code(400).send({ error: 'Durée invalide' });
      const iv = months ? `${months} months` : `${days} days`;
      await query(`UPDATE lines SET exp_date = GREATEST(COALESCE(exp_date, now()), now()) + $2::interval, enabled = true, is_trial = false WHERE id = ANY($1)`, [ids, iv]);
    }
    else if (action === 'set_exp' && isAdmin(req)) await query(`UPDATE lines SET exp_date=$2 WHERE id = ANY($1)`, [ids, data.exp_date ? new Date(data.exp_date) : null]);
    else if (action === 'owner' && isAdmin(req)) await query(`UPDATE lines SET owner_id=$2 WHERE id = ANY($1)`, [ids, Number(data.owner_id)]);
    else if (action === 'max_connections' && isAdmin(req)) await query(`UPDATE lines SET max_connections=$2 WHERE id = ANY($1)`, [ids, Math.max(1, Number(data.max_connections) || 1)]);
    else if (action === 'ban' && isAdmin(req)) { await query(`UPDATE lines SET admin_enabled=false WHERE id = ANY($1)`, [ids]); for (const id of ids) await killLineConnections(id); }
    else if (action === 'unban' && isAdmin(req)) await query(`UPDATE lines SET admin_enabled=true WHERE id = ANY($1)`, [ids]);
    else if (action === 'kill') { for (const id of ids) await killLineConnections(id); }
    else if (action === 'forced_server' && isAdmin(req)) await query(`UPDATE lines SET forced_server_id=$2 WHERE id = ANY($1)`, [ids, data.server_id ? Number(data.server_id) : null]);
    else return reply.code(400).send({ error: 'action inconnue' });
    // toutes les lines : un seul vidage global du cache (le vidage line par line parcourt Redis une fois par line)
    if (wide) await invalidateLine(); else await invalidateLine(await many('SELECT id, username, password, mac_address FROM lines WHERE id = ANY($1)', [ids]));
    await audit(req, `line.bulk_${action}`, 'lines', null, wide ? { all: true, count: ids.length, exclude_restreamers: !!req.body?.exclude_restreamers, data } : { ids });
    return { ok: true, count: ids.length };
  });

  /** Événement pour un boîtier MAG (remis à son prochain passage, environ toutes les 2 minutes) : message à l'écran, redémarrage, rechargement du portail, mise à jour des chaînes */
  app.post('/:id/mag-event', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    if (line.line_type !== 'mac') return reply.code(400).send({ error: 'Cette line n\'est pas un appareil MAC' });
    const event = String(req.body?.event || ''); const msg = String(req.body?.msg || '').trim().slice(0, 500);
    if (!['send_msg', 'reboot', 'reload_portal', 'update_channels'].includes(event)) return reply.code(400).send({ error: 'Événement inconnu' });
    if (event === 'send_msg' && !msg) return reply.code(400).send({ error: 'Message requis' });
    const row = await one('INSERT INTO mag_events (line_id, event, msg, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [line.id, event, event === 'send_msg' ? msg : null, req.user.id]);
    await audit(req, 'line.mag_event', 'lines', line.id, { event });
    return { ok: true, id: row.id };
  });
  app.post('/:id/kill', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const n = await killLineConnections(line.id);
    await audit(req, 'line.kill', 'lines', line.id, { killed: n });
    return { ok: true, killed: n };
  });
  app.post('/connections/:connId/kill', { preHandler: auth }, async (req, reply) => {
    // sécurité : la connexion doit appartenir à une line du périmètre du demandeur (revendeur)
    const h = await redis.hgetall(`conn:${req.params.connId}`);
    if (!h?.line_id) return reply.code(404).send({ error: 'Connexion introuvable' });
    if (!(await scopedLine(app, req, Number(h.line_id)))) return reply.code(404).send({ error: 'Connexion introuvable' });
    await endConnection(req.params.connId, h); return { ok: true };
  });

  app.get('/:id/activity', { preHandler: auth }, async (req, reply) => {
    if (!app.hasPermission(req, 'lines_activity')) return reply.code(403).send({ error: 'Permission refusée' });
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    return many(`SELECT a.*, s.name AS stream_name FROM line_activity a LEFT JOIN streams s ON s.id = a.stream_id AND a.stream_type='live' WHERE line_id=$1 ORDER BY started_at DESC LIMIT 200`, [line.id]);
  });

  /** Statistiques de visionnage (temps par chaîne, lancements films / séries, heures, jours) — base du « Bilan » */
  app.get('/:id/stats', { preHandler: auth }, async (req, reply) => {
    if (!app.hasPermission(req, 'lines_activity')) return reply.code(403).send({ error: 'Permission refusée' });
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    return { line: { id: line.id, username: line.username, created_at: line.created_at }, ...(await lineStats(line.id, { year: req.query.year, month: req.query.month, top: Math.min(Number(req.query.top) || 10, 50) })) };
  });
  /** Lien public « Bilan » (jeton à durée limitée) à partager au client */
  app.post('/:id/wrapped-link', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const t = await createWrappedToken(line.id, { year: req.body?.year, days: req.body?.days });
    await audit(req, 'line.wrapped_link', 'lines', line.id, { year: req.body?.year });
    const base = String(req.body?.base_url || await playerPublicUrl()).replace(/\/$/, '');
    return { ...t, url: `${base}/wrapped/${t.token}` };
  });

  /** Envoi du Bilan par e-mail à cette line */
  app.post('/:id/wrapped-email', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    try { const r = await sendWrappedToLine(line.id, { year: req.body?.year, to: req.body?.to, base: req.body?.base_url }); await audit(req, 'line.wrapped_email', 'lines', line.id, { to: r.to }); return r; }
    catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  /** Sorties : URLs M3U, portail MAC, script Enigma2 */
  app.get('/:id/outputs', { preHandler: auth }, async (req, reply) => {
    const line = await scopedLine(app, req, req.params.id);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const base = await playerPublicUrl();
    const servers = await many(`SELECT name, host, http_port FROM servers WHERE enabled = true`);
    return {
      m3u: `${base}/get.php?username=${line.username}&password=${line.password}&type=m3u_plus&output=ts`,
      m3u_hls: `${base}/get.php?username=${line.username}&password=${line.password}&type=m3u_plus&output=m3u8`,
      xtream: { url: base, username: line.username, password: line.password },
      epg: `${base}/xmltv.php?username=${line.username}&password=${line.password}`,
      portal: line.mac_address ? { url: `${base}/c/`, mac: line.mac_address } : null,
      enigma2: `${base}/api/lines/${line.id}/enigma2.sh?u=${line.username}&p=${line.password}`,
      servers: servers.map((s) => `http://${s.host}${s.http_port === 80 ? '' : ':' + s.http_port}`),
    };
  });


  /** Script d'installation Enigma2 (bouquet userbouquet) */
  app.get('/:id/enigma2.sh', async (req, reply) => {
    const line = Number.isInteger(Number(req.params.id)) && req.query.u && req.query.p ? await one('SELECT * FROM lines WHERE id=$1 AND username=$2 AND password=$3', [Number(req.params.id), String(req.query.u), String(req.query.p)]) : null;
    if (!line) { const { lineAuthFailed } = await import('../services/lineAuth.js'); await lineAuthFailed(req, req.query.u); return reply.code(404).send('not found'); } // anti brute-force comme player_api
    const base = await playerPublicUrl();
    const script = `#!/bin/sh
# Enigma2 — installation du bouquet IPTV pour ${line.username}
wget -qO /tmp/iptv.m3u "${base}/get.php?username=${line.username}&password=${line.password}&type=m3u_plus&output=ts"
OUT=/etc/enigma2/userbouquet.iptv_${line.username}.tv
echo "#NAME IPTV ${line.username}" > $OUT
awk -F',' '/^#EXTINF/{name=$NF} /^http/{gsub(":","%3a",$0); printf "#SERVICE 4097:0:1:0:0:0:0:0:0:0:%s:%s\\n#DESCRIPTION %s\\n",$0,name,name}' /tmp/iptv.m3u >> $OUT
grep -q "userbouquet.iptv_${line.username}.tv" /etc/enigma2/bouquets.tv || echo '#SERVICE 1:7:1:0:0:0:0:0:0:0:FROM BOUQUET "userbouquet.iptv_${line.username}.tv" ORDER BY bouquet' >> /etc/enigma2/bouquets.tv
wget -qO- http://127.0.0.1/web/servicelistreload?mode=2 >/dev/null 2>&1
echo "Bouquet installé."
`;
    return reply.type('text/x-shellscript').send(script);
  });
}

// ---- Packages & bouquets (admin) ----
export async function packageRoutes(app) {
  const { registerCrud } = await import('../lib/crud.js');
  registerCrud(app, { table: 'packages', fields: ['name', 'duration_days', 'max_connections', 'credits_cost', 'bouquet_ids', 'is_trial', 'enabled'], orderBy: 'id' });
  // liste visible par les revendeurs
  app.get('/available/list', { preHandler: app.authenticate }, async () => many('SELECT id, name, duration_days, max_connections, credits_cost, is_trial FROM packages WHERE enabled = true ORDER BY duration_days'));
}
export async function bouquetRoutes(app) {
  const { registerCrud } = await import('../lib/crud.js');
  registerCrud(app, { guards: { read: app.requirePermission('bouquets_manage', 'streams_view_bouquets', 'vod_view_bouquets'), create: app.requirePermission('bouquets_manage'), update: app.requirePermission('bouquets_manage'), delete: app.requirePermission('bouquets_manage'), bulk: app.requirePermission('bouquets_manage') }, table: 'bouquets', fields: ['name', 'stream_ids', 'movie_ids', 'series_ids', 'sort_order'], orderBy: 'sort_order, id', invalidate: ['line:content:*'] });
  app.get('/available/list', { preHandler: app.authenticate }, async (req) => {
    const rows = await many('SELECT id, name, cardinality(stream_ids) AS streams, cardinality(movie_ids) AS movies, cardinality(series_ids) AS series FROM bouquets ORDER BY sort_order, id');
    if (ROLE_LEVEL[req.user.role] >= ROLE_LEVEL.admin) return rows;
    const me = await one('SELECT allowed_bouquet_ids FROM users WHERE id=$1', [req.user.id]);
    const allowed = (me?.allowed_bouquet_ids || []).map(Number);
    return allowed.length ? rows.filter((b) => allowed.includes(b.id)) : rows;
  });
  /** Réordonner les bouquets : { ids: [..] } dans l'ordre voulu */
  app.post('/reorder', { preHandler: app.requireRole('admin') }, async (req) => { const ids = (req.body?.ids || []).map(Number); for (let i = 0; i < ids.length; i++) await query('UPDATE bouquets SET sort_order=$2 WHERE id=$1', [ids[i], i]); await cacheDelPattern('line:content:*'); return { ok: true }; });
}

/** Diagnostic de lecture : teste player_api, m3u8, segment et .ts via l'URL publique (comme une application cliente). */
export async function diagnoseRoutes(app) {
  app.post('/:id/diagnose', { preHandler: app.requireRole('admin') }, async (req, reply) => {
    const line = await one('SELECT * FROM lines WHERE id=$1', [req.params.id]);
    if (!line) return reply.code(404).send({ error: 'Introuvable' });
    const base = String(req.body?.base_url || await playerPublicUrl()).replace(/\/$/, '');
    let streamId = Number(req.body?.stream_id) || null;
    if (!streamId) { const c = await many(`SELECT unnest(stream_ids) AS id FROM bouquets WHERE id = ANY($1) LIMIT 1`, [line.bouquet_ids || []]); streamId = c[0]?.id || null; }
    const out = { base, stream_id: streamId, steps: [] };
    const step = async (name, url, { readBytes = 0, seconds = 0 } = {}) => {
      const t0 = Date.now(); const r = { name, url };
      try {
        const res = await undiciRequest(url, { method: 'GET', headers: { 'user-agent': 'IPTV-Panel Diagnostic/1.0 (VLC-like)', 'accept-encoding': 'identity' }, headersTimeout: 20000, bodyTimeout: 20000, maxRedirections: 3 });
        r.status = res.statusCode; r.ttfb_ms = Date.now() - t0;
        r.headers = Object.fromEntries(['content-type', 'content-encoding', 'transfer-encoding', 'content-length', 'server', 'cf-ray', 'cf-cache-status'].filter((h) => res.headers[h]).map((h) => [h, res.headers[h]]));
        if (readBytes || seconds) {
          let n = 0; const end = Date.now() + seconds * 1000;
          for await (const chunk of res.body) { n += chunk.length; if ((readBytes && n >= readBytes) || (seconds && Date.now() > end)) break; }
          r.bytes = n; r.duration_ms = Date.now() - t0; r.kbps = Math.round((n * 8) / Math.max(1, r.duration_ms));
          try { res.body.destroy(); } catch {}
        } else { r.body = (await res.body.text()).slice(0, 2000); }
        r.ok = res.statusCode < 400;
      } catch (e) { r.ok = false; r.error = e.message; r.ttfb_ms = Date.now() - t0; }
      out.steps.push(r); return r;
    };
    await step('player_api', `${base}/player_api.php?username=${line.username}&password=${line.password}`);
    if (streamId) {
      const pl = await step('m3u8', `${base}/live/${line.username}/${line.password}/${streamId}.m3u8`);
      if (pl.ok && pl.body) {
        const seg = pl.body.split('\n').find((l) => l && !l.startsWith('#'));
        pl.segments = pl.body.split('\n').filter((l) => l && !l.startsWith('#')).length; pl.version = (pl.body.match(/#EXT-X-VERSION:(\d+)/) || [])[1];
        if (seg) await step('segment', seg.startsWith('http') ? seg : `${base}${seg}`, { readBytes: 512 * 1024 });
      }
      await step('ts', `${base}/live/${line.username}/${line.password}/${streamId}.ts`, { readBytes: 2 * 1024 * 1024, seconds: 4 });
    }
    out.hints = [];
    if (!streamId) out.hints.push('Aucun stream dans les bouquets de cette line : seul player_api a été testé. Attribuez un bouquet contenant au moins un stream live.');
    for (const st of out.steps) {
      if (st.headers?.['content-encoding'] && st.name === 'm3u8') out.hints.push('La playlist est compressée (gzip) : certains lecteurs (VLC / Smarters PC) échouent — vérifiez que le proxy/CDN ne compresse pas les .m3u8.');
      if (st.headers?.['cf-ray']) out.hints.push('Les requêtes passent par Cloudflare (proxy orange) : la vidéo via Cloudflare est lente/instable et contraire à leurs conditions — mettez le domaine des flux en « DNS only » (nuage gris).');
      if (st.name === 'ts' && st.ok && st.kbps && st.kbps < 500) out.hints.push('Débit .ts très faible : le flux source est peut-être lent, ou le tampon initial insuffisant (Paramètres → ts_initial_burst_kb).');
      if (st.name === 'ts' && st.ttfb_ms > 5000) out.hints.push('Premier octet .ts > 5 s : le flux démarrait à froid (source lente à répondre) — voir le log FFmpeg du stream.');
      if (!st.ok && st.status === 429) out.hints.push('Limite de connexions simultanées atteinte pour cette line.');
    }
    return out;
  });
}
