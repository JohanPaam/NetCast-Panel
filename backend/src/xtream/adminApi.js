// ============================================================
//  API d'administration compatible Xtream legacy (api.php?action=…, format XUI.ONE)
//
//   XUI :     GET/POST  /api.php?api_key=KEY&action=get_lines
//             GET/POST  /<access_code>/?api_key=KEY&action=create_line&username=…   (access_code = paramètre api_access_code)
//             réponse   { status: "STATUS_SUCCESS", data: … } | { status: "STATUS_ERROR", error: "…" }
//   Legacy :  GET/POST  /api.php?action=user&sub=create&api_key=KEY&user_data[username]=…&user_data[password]=…&user_data[bouquet]=[1,2]
//             réponse   { result: true, data: … } | { result: false, error: "…" }
//
//  La clé API appartient à un utilisateur du panel (Profil → Clé API) : les droits et le périmètre (revendeur) sont ceux de cet utilisateur.
// ============================================================
import { one, many, query, tx } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { randomString, hashPassword } from '../lib/crypto.js';
import { sysLog } from '../lib/logger.js';
import { ROLE_LEVEL, ancestorsOf } from '../plugins/auth.js';
import { maskDeep, stripIps } from '../lib/visibility.js';
import { ipInCidr } from '../plugins/security.js';
import { invalidateLine, killLineConnections, activeConnections, allConnections, allConnectionsCount } from '../services/lineAuth.js';
import { debit, addMonths } from '../routes/lines.js';
import * as sm from '../services/streamManager.js';
import { cacheDelPattern } from '../lib/redis.js';
import { config } from '../config.js';

/** user_data[username]=x → { user_data: { username: 'x' } } (le parseur de query de Fastify ne gère pas les crochets) */
function nestBrackets(q) {
  const out = {};
  for (const [k, v] of Object.entries(q)) {
    const m = /^(\w+)\[(\w*)\](\[\])?$/.exec(k);
    if (!m) { out[k] = v; continue; }
    if (m[2] === '') (out[m[1]] ||= []).push(...(Array.isArray(v) ? v : [v]));
    else (out[m[1]] ||= {})[m[2]] = v;
  }
  return out;
}
class ApiError extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }
const isAdmin = (u) => ROLE_LEVEL[u.role] >= ROLE_LEVEL.admin;
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const num = (v, d = null) => (v === undefined || v === null || v === '' ? d : Number(v));
const arr = (v) => { if (v === undefined || v === null || v === '') return []; if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const j = JSON.parse(v); if (Array.isArray(j)) return j; } catch {} return v.split(',').map((x) => x.trim()).filter(Boolean); } return [v]; };
const ints = (v) => arr(v).map(Number).filter((n) => Number.isFinite(n));
const ts = (d) => (d ? Math.floor(new Date(d).getTime() / 1000) : null);
/** exp_date : timestamp unix, "YYYY-MM-DD", "" (illimité) */
const parseExp = (v) => { if (v === undefined) return undefined; if (v === null || v === '' || v === '0' || v === 0) return null; if (/^\d{9,11}$/.test(String(v))) return new Date(Number(v) * 1000); const d = new Date(v); if (isNaN(d)) throw new ApiError('exp_date invalide'); return d; };

async function scopeOf(app, user) { return isAdmin(user) ? null : app.scopeUserIds({ user }); }
async function lineOf(app, user, id) {
  const l = await one('SELECT * FROM lines WHERE id=$1', [id]);
  if (!l) throw new ApiError('Line introuvable', 404);
  const scope = await scopeOf(app, user);
  if (scope && !scope.includes(l.owner_id)) throw new ApiError('Line hors périmètre', 403);
  return l;
}
const fmtLine = (l) => ({
  id: l.id, username: l.username, password: l.password, line_type: l.line_type, mac: l.mac_address, member_id: l.owner_id, package_id: l.package_id,
  exp_date: ts(l.exp_date), max_connections: l.max_connections, is_trial: l.is_trial ? 1 : 0, is_restreamer: l.is_restreamer ? 1 : 0,
  enabled: l.enabled ? 1 : 0, admin_enabled: l.admin_enabled ? 1 : 0, banned: l.admin_enabled ? 0 : 1, is_mag: l.line_type === 'mac' ? 1 : 0, is_e2: l.line_type === 'enigma2' ? 1 : 0,
  bouquet: l.bouquet_ids, bouquets_selected: l.bouquet_ids, allowed_ips: l.allowed_ips, allowed_ua: l.allowed_user_agents, allowed_outputs: l.allowed_outputs,
  forced_country: l.forced_country, force_server_id: l.forced_server_id, is_isplock: l.is_isplock ? 1 : 0, bypass_ua: l.bypass_ua ? 1 : 0,
  admin_notes: l.notes, reseller_notes: l.reseller_notes, contact: l.contact, created_at: ts(l.created_at), last_active: ts(l.last_active_at), last_ip: l.last_ip,
  status: !l.enabled || !l.admin_enabled ? 'Disabled' : l.exp_date && new Date(l.exp_date) < new Date() ? 'Expired' : 'Active',
});
const fmtUser = (u) => ({ id: u.id, username: u.username, email: u.email, role: u.role, member_group_id: { superadmin: 1, admin: 1, reseller: 2, subreseller: 3 }[u.role] || 2, credits: u.credits, owner_id: u.parent_id, status: u.status, notes: u.notes, created_at: ts(u.created_at), last_login: ts(u.last_login_at) });
const fmtStream = (s) => ({ id: s.id, stream_display_name: s.name, name: s.name, stream_source: s.sources, category_id: s.category_id, category_ids: s.category_ids, stream_icon: s.logo, epg_channel_id: s.epg_channel_id, on_demand: s.on_demand ? 1 : 0, direct_source: 0, tv_archive: s.tv_archive_duration > 0 ? 1 : 0, tv_archive_duration: s.tv_archive_duration, enabled: s.enabled ? 1 : 0, status: s.status, running: s.status === 'running' ? 1 : 0, clients: s.clients, bitrate: s.bitrate_kbps, server_ids: s.server_ids, notes: s.notes, admin_stopped: s.admin_stopped ? 1 : 0, order: s.stream_order });

/** Données de création / édition d'une line à partir des paramètres XUI ou legacy (user_data[...]) */
function lineParams(q) {
  const d = q.user_data && typeof q.user_data === 'object' ? { ...q, ...q.user_data } : q;
  const out = {};
  if (d.username !== undefined) out.username = String(d.username);
  if (d.password !== undefined) out.password = String(d.password);
  if (d.exp_date !== undefined) out.exp_date = parseExp(d.exp_date);
  if (d.max_connections !== undefined) out.max_connections = Math.max(1, num(d.max_connections, 1));
  const bq = d.bouquets_selected ?? d.bouquet ?? d.bouquet_ids;
  if (bq !== undefined) out.bouquet_ids = ints(bq);
  if (d.admin_notes !== undefined || d.notes !== undefined) out.notes = d.admin_notes ?? d.notes;
  if (d.reseller_notes !== undefined) out.reseller_notes = d.reseller_notes;
  if (d.is_trial !== undefined) out.is_trial = bool(d.is_trial);
  if (d.is_restreamer !== undefined) out.is_restreamer = bool(d.is_restreamer);
  if (d.allowed_ips !== undefined) out.allowed_ips = arr(d.allowed_ips);
  if (d.allowed_ua !== undefined || d.allowed_user_agents !== undefined) out.allowed_user_agents = arr(d.allowed_ua ?? d.allowed_user_agents);
  if (d.allowed_outputs !== undefined) out.allowed_outputs = arr(d.allowed_outputs).map(String);
  if (d.forced_country !== undefined) out.forced_country = d.forced_country || null;
  if (d.force_server_id !== undefined || d.forced_server_id !== undefined) out.forced_server_id = num(d.force_server_id ?? d.forced_server_id);
  if (d.is_isplock !== undefined) out.is_isplock = bool(d.is_isplock);
  if (d.bypass_ua !== undefined) out.bypass_ua = bool(d.bypass_ua);
  if (d.contact !== undefined) out.contact = d.contact || null;
  if (d.enabled !== undefined) out.enabled = bool(d.enabled, true);
  if (d.member_id !== undefined || d.owner_id !== undefined) out.owner_id = num(d.member_id ?? d.owner_id);
  if (d.package_id !== undefined) out.package_id = num(d.package_id);
  if (d.mac !== undefined || d.mac_address !== undefined) out.mac_address = String(d.mac ?? d.mac_address).toUpperCase();
  if (bool(d.is_mag)) out.line_type = 'mac'; else if (bool(d.is_e2)) out.line_type = 'enigma2'; else if (d.line_type) out.line_type = d.line_type;
  return out;
}

export default async function adminApiRoutes(app) {
  // ---------- authentification par clé API ----------
  async function authenticate(req) {
    if (!getSetting('api_enabled', true)) throw new ApiError('API désactivée', 403);
    const q = nestBrackets({ ...(req.query || {}), ...(req.body || {}) });
    const key = q.api_key || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'];
    if (!key) throw new ApiError('api_key requis', 401);
    const user = await one(`SELECT * FROM users WHERE api_key=$1 AND status='active'`, [key]);
    if (!user) { const { registerFailure } = await import('../plugins/security.js'); await registerFailure(req.ip, 'api'); throw new ApiError('api_key invalide', 401); }
    if (user.api_allowed_ips?.length && !user.api_allowed_ips.some((c) => ipInCidr(req.ip, c))) throw new ApiError('IP non autorisée pour cette clé', 403);
    if (!isAdmin(user)) user.ancestors = await ancestorsOf(user.id); // 3.25 — jamais plus de droits que son revendeur parent
    return { user, q };
  }

  // ---------- actions ----------
  const actions = {
    // --- infos ---
    user_info: async ({ user }) => fmtUser(user),
    // sécurité : secrets (SMTP, TMDB, tokens) → superadmin uniquement, comme GET /api/settings
    get_settings: async ({ user }) => { if (user.role !== 'superadmin') throw new ApiError('superadmin requis', 403); const { allSettings } = await import('../lib/settings.js'); return allSettings(); },
    server_info: async () => ({ server_id: config.serverId, version: '1.4', public_url: config.publicUrl }),

    // --- lines ---
    get_lines: async ({ app, user, q }) => {
      const scope = await scopeOf(app, user); const params = []; const where = [];
      if (scope) { params.push(scope); where.push(`owner_id = ANY($${params.length})`); }
      if (q.member_id) { params.push(Number(q.member_id)); where.push(`owner_id = $${params.length}`); }
      if (q.username) { params.push(String(q.username)); where.push(`username = $${params.length}`); }
      if (q.mac) { params.push(String(q.mac).toUpperCase()); where.push(`mac_address = $${params.length}`); }
      if (q.line_type) { params.push(q.line_type); where.push(`line_type = $${params.length}`); }
      if (q.status === 'active') where.push(`enabled AND admin_enabled AND (exp_date IS NULL OR exp_date > now())`);
      if (q.status === 'expired') where.push(`exp_date <= now()`);
      const lim = Math.min(Number(q.limit) || 1000, 10000), off = Number(q.offset) || 0;
      const rows = await many(`SELECT * FROM lines ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${lim} OFFSET ${off}`, params);
      return rows.map(fmtLine);
    },
    get_line: async ({ app, user, q }) => { const l = q.id ? await lineOf(app, user, q.id) : await one('SELECT * FROM lines WHERE username=$1', [q.username]); if (!l) throw new ApiError('Line introuvable', 404); await lineOf(app, user, l.id); return { ...fmtLine(l), connections: await activeConnections(l.id) }; },
    create_line: async ({ app, user, q }) => {
      const p = lineParams(q); const admin = isAdmin(user);
      let pkg = p.package_id ? await one('SELECT * FROM packages WHERE id=$1 AND enabled=true', [p.package_id]) : null;
      if (!admin && !pkg) throw new ApiError('package_id requis pour un revendeur');
      const username = p.username || randomString(10), password = p.password || randomString(10);
      const lineType = p.line_type || 'm3u';
      const mac = lineType === 'mac' ? (p.mac_address || ('00:1A:79:' + [0, 0, 0].map(() => Math.floor(Math.random() * 256).toString(16).padStart(2, '0').toUpperCase()).join(':'))) : p.mac_address || null;
      const exp = pkg ? new Date(Date.now() + pkg.duration_days * 86400e3) : p.exp_date ?? (q.duration_days ? new Date(Date.now() + Number(q.duration_days) * 86400e3) : q.months ? addMonths(new Date(), Number(q.months)) : null);
      const ownerId = admin && p.owner_id ? p.owner_id : user.id;
      const cost = admin || pkg?.is_trial ? 0 : pkg?.credits_cost || 0;
      const row = await tx(async (c) => {
        await debit(c, user.id, cost, user.id, `API : création line ${username}`);
        const r = await c.query(`INSERT INTO lines (username, password, line_type, mac_address, owner_id, package_id, bouquet_ids, max_connections, exp_date, is_trial, is_restreamer, allowed_outputs, notes, reseller_notes, forced_country, allowed_ips, allowed_user_agents, forced_server_id, is_isplock, bypass_ua, contact, enabled, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING *`,
          [username, password, lineType, mac, ownerId, pkg?.id ?? null, pkg ? pkg.bouquet_ids : p.bouquet_ids || [], pkg ? pkg.max_connections : p.max_connections || 1, exp, pkg ? pkg.is_trial : !!p.is_trial,
           admin ? !!p.is_restreamer : false, p.allowed_outputs?.length ? p.allowed_outputs : ['m3u8', 'ts'], admin ? p.notes ?? null : null, p.reseller_notes ?? null, p.forced_country ?? null, admin ? p.allowed_ips || [] : [],
           p.allowed_user_agents || [], p.forced_server_id ?? null, !!p.is_isplock, admin ? !!p.bypass_ua : false, p.contact ?? null, p.enabled !== false, user.id]);
        return r.rows[0];
      }).catch((e) => { if (e.code === '23505') throw new ApiError('Username ou MAC déjà utilisé', 409); throw e; });
      sysLog('api', `Line ${username} créée via API par ${user.username}`);
      return fmtLine(row);
    },
    edit_line: async ({ app, user, q }) => {
      const l = await lineOf(app, user, q.id); const p = lineParams(q); const admin = isAdmin(user);
      const allowed = admin ? Object.keys(p) : ['password', 'bouquet_ids', 'reseller_notes', 'enabled', 'allowed_outputs', 'forced_country', 'mac_address', 'contact'];
      const keys = Object.keys(p).filter((k) => allowed.includes(k));
      if (!keys.length) throw new ApiError('Aucun champ à modifier');
      const row = await one(`UPDATE lines SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id=$1 RETURNING *`, [l.id, ...keys.map((k) => p[k])]).catch((e) => { if (e.code === '23505') throw new ApiError('Username ou MAC déjà utilisé', 409); throw e; });
      await invalidateLine(l, row);
      if (row.enabled === false) await killLineConnections(row.id);
      return fmtLine(row);
    },
    extend_line: async ({ app, user, q }) => {
      const l = await lineOf(app, user, q.id);
      const months = Number(q.months || 0), days = Number(q.days || 0);
      let pkg = q.package_id ? await one('SELECT * FROM packages WHERE id=$1 AND enabled=true', [q.package_id]) : null;
      if (!isAdmin(user) && !pkg) throw new ApiError('package_id requis pour un revendeur');
      const base = l.exp_date && new Date(l.exp_date) > new Date() ? new Date(l.exp_date) : new Date();
      const exp = pkg ? new Date(base.getTime() + pkg.duration_days * 86400e3) : months ? addMonths(base, months) : days ? new Date(base.getTime() + days * 86400e3) : null;
      if (!exp) throw new ApiError('months, days ou package_id requis');
      const row = await tx(async (c) => { await debit(c, user.id, isAdmin(user) || pkg?.is_trial ? 0 : pkg?.credits_cost || 0, user.id, `API : prolongation ${l.username}`); return (await c.query('UPDATE lines SET exp_date=$2, enabled=true, is_trial=false WHERE id=$1 RETURNING *', [l.id, exp])).rows[0]; });
      await invalidateLine(l, row);
      return fmtLine(row);
    },
    delete_line: async ({ app, user, q }) => { const l = await lineOf(app, user, q.id); await killLineConnections(l.id); await query('DELETE FROM lines WHERE id=$1', [l.id]); await invalidateLine(l); return { id: l.id, deleted: true }; },
    enable_line: async ({ app, user, q }) => { const l = await lineOf(app, user, q.id); const row = await one('UPDATE lines SET enabled=true WHERE id=$1 RETURNING *', [l.id]); await invalidateLine(l); return fmtLine(row); },
    disable_line: async ({ app, user, q }) => { const l = await lineOf(app, user, q.id); const row = await one('UPDATE lines SET enabled=false WHERE id=$1 RETURNING *', [l.id]); await invalidateLine(l); await killLineConnections(l.id); return fmtLine(row); },
    ban_line: async ({ app, user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const l = await lineOf(app, user, q.id); const row = await one('UPDATE lines SET admin_enabled=false WHERE id=$1 RETURNING *', [l.id]); await invalidateLine(l); await killLineConnections(l.id); return fmtLine(row); },
    unban_line: async ({ app, user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const l = await lineOf(app, user, q.id); const row = await one('UPDATE lines SET admin_enabled=true WHERE id=$1 RETURNING *', [l.id]); await invalidateLine(l); return fmtLine(row); },
    kill_line: async ({ app, user, q }) => { const l = await lineOf(app, user, q.id); return { killed: await killLineConnections(l.id) }; },
    get_line_activity: async ({ app, user, q }) => { const l = await lineOf(app, user, q.id); return many('SELECT * FROM line_activity WHERE line_id=$1 ORDER BY id DESC LIMIT $2', [l.id, Math.min(Number(q.limit) || 100, 1000)]); },

    // --- MAG / Enigma2 (mêmes lines, line_type) ---
    get_mags: (c) => actions.get_lines({ ...c, q: { ...c.q, line_type: 'mac' } }),
    get_mag: (c) => actions.get_line(c),
    create_mag: (c) => actions.create_line({ ...c, q: { ...c.q, is_mag: 1 } }),
    edit_mag: (c) => actions.edit_line(c), delete_mag: (c) => actions.delete_line(c), enable_mag: (c) => actions.enable_line(c), disable_mag: (c) => actions.disable_line(c), ban_mag: (c) => actions.ban_line(c), unban_mag: (c) => actions.unban_line(c),
    convert_mag_to_line: async ({ app, user, q }) => { const l = await lineOf(app, user, q.id); const row = await one(`UPDATE lines SET line_type='m3u' WHERE id=$1 RETURNING *`, [l.id]); await invalidateLine(l); return fmtLine(row); },
    get_enigmas: (c) => actions.get_lines({ ...c, q: { ...c.q, line_type: 'enigma2' } }),
    get_enigma: (c) => actions.get_line(c),
    create_enigma: (c) => actions.create_line({ ...c, q: { ...c.q, is_e2: 1 } }),
    edit_enigma: (c) => actions.edit_line(c), delete_enigma: (c) => actions.delete_line(c), enable_enigma: (c) => actions.enable_line(c), disable_enigma: (c) => actions.disable_line(c), ban_enigma: (c) => actions.ban_line(c), unban_enigma: (c) => actions.unban_line(c),
    convert_enigma_to_line: (c) => actions.convert_mag_to_line(c),

    // --- users (admins / revendeurs) ---
    get_users: async ({ app, user }) => { const scope = await scopeOf(app, user); return (await many(`SELECT * FROM users ${scope ? 'WHERE id = ANY($1)' : ''} ORDER BY id`, scope ? [scope] : [])).map(fmtUser); },
    get_user: async ({ app, user, q }) => { const scope = await scopeOf(app, user); const u = await one('SELECT * FROM users WHERE id=$1', [q.id]); if (!u || (scope && !scope.includes(u.id))) throw new ApiError('Utilisateur introuvable', 404); return fmtUser(u); },
    create_user: async ({ user, q }) => {
      if (ROLE_LEVEL[user.role] < ROLE_LEVEL.reseller) throw new ApiError('droits insuffisants', 403);
      const roleMap = { 1: 'admin', 2: 'reseller', 3: 'subreseller' };
      let role = q.role || roleMap[Number(q.member_group_id)] || (isAdmin(user) ? 'reseller' : 'subreseller');
      if (!isAdmin(user)) role = 'subreseller';
      if (ROLE_LEVEL[role] >= ROLE_LEVEL[user.role] && user.role !== 'superadmin') throw new ApiError('rôle trop élevé', 403);
      if (!q.username || !q.password || String(q.password).length < 8) throw new ApiError('username et password (8+) requis');
      const parent = isAdmin(user) && q.owner_id ? Number(q.owner_id) : user.id;
      const credits = Number(q.credits || 0);
      const row = await tx(async (c) => {
        if (!isAdmin(user) && credits > 0) await debit(c, user.id, credits, user.id, `API : crédits initiaux ${q.username}`);
        const r = await c.query(`INSERT INTO users (username, email, password_hash, role, parent_id, credits, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [q.username, q.email || null, await hashPassword(String(q.password)), role, parent, credits, q.notes || null]);
        if (credits > 0) await c.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$2,$3,$4,$5)', [r.rows[0].id, user.id, credits, credits, 'API : crédits initiaux']);
        return r.rows[0];
      }).catch((e) => { if (e.code === '23505') throw new ApiError('Username déjà utilisé', 409); throw e; });
      return fmtUser(row);
    },
    edit_user: async ({ app, user, q }) => {
      const scope = await scopeOf(app, user); const u = await one('SELECT * FROM users WHERE id=$1', [q.id]);
      if (!u || (scope && !scope.includes(u.id))) throw new ApiError('Utilisateur introuvable', 404);
      const sets = []; const params = [u.id];
      const set = (k, v) => { params.push(v); sets.push(`${k} = $${params.length}`); };
      if (q.username) set('username', q.username); if (q.email !== undefined) set('email', q.email || null); if (q.notes !== undefined) set('notes', q.notes);
      if (q.password) { if (String(q.password).length < 8) throw new ApiError('mot de passe trop court'); set('password_hash', await hashPassword(String(q.password))); }
      if (q.status && isAdmin(user)) set('status', q.status);
      if (!sets.length) throw new ApiError('Aucun champ');
      return fmtUser(await one(`UPDATE users SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, params));
    },
    delete_user: async ({ app, user, q }) => { const scope = await scopeOf(app, user); const u = await one('SELECT * FROM users WHERE id=$1', [q.id]); if (!u || (scope && !scope.includes(u.id)) || u.id === user.id || u.role === 'superadmin') throw new ApiError('Utilisateur introuvable', 404); await query('DELETE FROM users WHERE id=$1', [u.id]); return { id: u.id, deleted: true }; },
    enable_user: async ({ app, user, q }) => { const scope = await scopeOf(app, user); const u = await one(`UPDATE users SET status='active' WHERE id=$1 ${scope ? 'AND id = ANY($2)' : ''} RETURNING *`, scope ? [q.id, scope] : [q.id]); if (!u) throw new ApiError('Utilisateur introuvable', 404); return fmtUser(u); },
    disable_user: async ({ app, user, q }) => { const scope = await scopeOf(app, user); const u = await one(`UPDATE users SET status='disabled' WHERE id=$1 ${scope ? 'AND id = ANY($2)' : ''} RETURNING *`, scope ? [q.id, scope] : [q.id]); if (!u) throw new ApiError('Utilisateur introuvable', 404); return fmtUser(u); },
    add_credits: async ({ app, user, q }) => {
      const scope = await scopeOf(app, user); const target = Number(q.user_id || q.id); const amount = Number(q.amount);
      if (!amount) throw new ApiError('amount requis');
      const u = await one('SELECT * FROM users WHERE id=$1', [target]); if (!u || (scope && !scope.includes(u.id))) throw new ApiError('Utilisateur introuvable', 404);
      const row = await tx(async (c) => {
        if (!isAdmin(user) && amount > 0) await debit(c, user.id, amount, user.id, `API : transfert de crédits vers ${u.username}`);
        const r = await c.query('UPDATE users SET credits = credits + $2 WHERE id=$1 RETURNING *', [u.id, amount]);
        await c.query('INSERT INTO credit_logs (user_id, actor_id, amount, balance, reason) VALUES ($1,$2,$3,$4,$5)', [u.id, user.id, amount, r.rows[0].credits, q.reason || 'API']);
        return r.rows[0];
      });
      return fmtUser(row);
    },
    credit_logs: async ({ app, user, q }) => { const scope = await scopeOf(app, user); const params = []; const where = []; if (scope) { params.push(scope); where.push(`user_id = ANY($${params.length})`); } if (q.user_id) { params.push(Number(q.user_id)); where.push(`user_id = $${params.length}`); } return many(`SELECT * FROM credit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${Math.min(Number(q.limit) || 200, 5000)}`, params); },

    // --- streams (admin) ---
    get_streams: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const params = []; const where = ['system_key IS NULL']; if (q.category_id) { params.push(Number(q.category_id)); where.push(`(category_id = $1 OR $1 = ANY(category_ids))`); } return (await many(`SELECT * FROM streams WHERE ${where.join(' AND ')} ORDER BY stream_order, id LIMIT ${Math.min(Number(q.limit) || 5000, 50000)} OFFSET ${Number(q.offset) || 0}`, params)).map(fmtStream); },
    get_stream: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const s = await one('SELECT * FROM streams WHERE id=$1 AND system_key IS NULL', [q.id]); if (!s) throw new ApiError('Stream introuvable', 404); return { ...fmtStream(s), sources_info: s.sources_info, restarts_24h: (await one('SELECT count(*)::int AS n FROM stream_restarts WHERE stream_id=$1 AND created_at > now() - interval \'24 hours\'', [s.id])).n }; },
    create_stream: async ({ user, q }) => {
      if (!isAdmin(user)) throw new ApiError('admin requis', 403);
      const name = q.stream_display_name || q.name; const sources = arr(q.stream_source ?? q.sources);
      if (!name || !sources.length) throw new ApiError('stream_display_name et stream_source requis');
      const cat = num(q.category_id); const cats = ints(q.category_ids); if (cat && !cats.includes(cat)) cats.unshift(cat);
      const s = await one(`INSERT INTO streams (name, sources, category_id, category_ids, logo, epg_channel_id, on_demand, enabled, tv_archive_duration, notes, server_ids, stream_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [name, sources, cats[0] ?? null, cats, q.stream_icon || null, q.epg_channel_id || null, !bool(q.stream_all) && bool(q.on_demand, true), bool(q.enabled, true), bool(q.tv_archive) ? Number(q.tv_archive_duration) || 1 : Number(q.tv_archive_duration) || 0, q.notes || null, ints(q.server_ids), Number(q.order) || 0]);
      if (ints(q.bouquets_selected ?? q.bouquets).length) { const { syncBouquets } = await import('../lib/content.js'); await syncBouquets('stream', s.id, ints(q.bouquets_selected ?? q.bouquets)); }
      await cacheDelPattern('cat:*');
      if (bool(q.start)) sm.start(s.id, { manual: true }).catch(() => {});
      return fmtStream(s);
    },
    edit_stream: async ({ user, q }) => {
      if (!isAdmin(user)) throw new ApiError('admin requis', 403);
      const s = await one('SELECT * FROM streams WHERE id=$1 AND system_key IS NULL', [q.id]); if (!s) throw new ApiError('Stream introuvable', 404);
      const sets = []; const params = [s.id]; const set = (k, v) => { params.push(v); sets.push(`${k} = $${params.length}`); };
      if (q.stream_display_name || q.name) set('name', q.stream_display_name || q.name);
      if (q.stream_source !== undefined || q.sources !== undefined) set('sources', arr(q.stream_source ?? q.sources));
      if (q.category_id !== undefined || q.category_ids !== undefined) { const cat = num(q.category_id); const cats = ints(q.category_ids); if (cat && !cats.includes(cat)) cats.unshift(cat); set('category_id', cats[0] ?? null); set('category_ids', cats); }
      if (q.stream_icon !== undefined) set('logo', q.stream_icon || null); if (q.epg_channel_id !== undefined) set('epg_channel_id', q.epg_channel_id || null);
      if (q.on_demand !== undefined) set('on_demand', bool(q.on_demand)); if (q.stream_all !== undefined) set('on_demand', !bool(q.stream_all));
      if (q.enabled !== undefined) set('enabled', bool(q.enabled)); if (q.tv_archive_duration !== undefined) set('tv_archive_duration', Number(q.tv_archive_duration) || 0);
      if (q.notes !== undefined) set('notes', q.notes); if (q.server_ids !== undefined) set('server_ids', ints(q.server_ids)); if (q.order !== undefined) set('stream_order', Number(q.order) || 0);
      if (!sets.length) throw new ApiError('Aucun champ');
      const row = await one(`UPDATE streams SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, params);
      if (ints(q.bouquets_selected ?? q.bouquets).length) { const { syncBouquets } = await import('../lib/content.js'); await syncBouquets('stream', s.id, ints(q.bouquets_selected ?? q.bouquets)); }
      await cacheDelPattern('cat:*');
      if (bool(q.restart, false) && sm.isRunning(s.id)) sm.restart(s.id).catch(() => {});
      return fmtStream(row);
    },
    delete_stream: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const s = await one('SELECT id FROM streams WHERE id=$1 AND system_key IS NULL', [q.id]); if (!s) throw new ApiError('Stream introuvable', 404); await sm.stop(s.id).catch(() => {}); await query('DELETE FROM streams WHERE id=$1', [s.id]); await cacheDelPattern('cat:*'); return { id: s.id, deleted: true }; },
    start_stream: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [q.id]); await sm.start(q.id, { manual: true }); return { id: Number(q.id), started: true }; },
    stop_stream: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); await query('UPDATE streams SET admin_stopped=true WHERE id=$1', [q.id]); for (const sid of await sm.runningServers(q.id)) if (sid !== config.serverId) await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'stop', id: Number(q.id) })); await sm.stop(q.id); return { id: Number(q.id), stopped: true }; },
    restart_stream: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [q.id]); await sm.restart(q.id); return { id: Number(q.id), restarted: true }; },
    stream_errors: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return many(`SELECT r.*, s.name FROM stream_restarts r JOIN streams s ON s.id=r.stream_id ${q.stream_id ? 'WHERE r.stream_id=$1' : ''} ORDER BY r.id DESC LIMIT ${Math.min(Number(q.limit) || 200, 5000)}`, q.stream_id ? [Number(q.stream_id)] : []); },
    watch_output: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return { stream_id: Number(q.stream_id || q.id), state: sm.localState(Number(q.stream_id || q.id)), log: sm.logTail(Number(q.stream_id || q.id), 4000) }; },

    // --- catégories ("channels" XUI = catégories live ; movie / series via type) ---
    get_categories: async ({ q }) => many(`SELECT id, type, name AS category_name, parent_id, sort_order FROM categories ${q.type ? 'WHERE type=$1' : ''} ORDER BY type, sort_order, name`, q.type ? [q.type] : []),
    create_channel: (c) => actions.create_category({ ...c, q: { ...c.q, type: c.q.type || 'live' } }),
    edit_channel: (c) => actions.edit_category(c), delete_channel: (c) => actions.delete_category(c),
    create_category: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); if (!q.category_name && !q.name) throw new ApiError('category_name requis'); const r = await one(`INSERT INTO categories (type, name, parent_id, sort_order) VALUES ($1,$2,$3,$4) RETURNING id, type, name AS category_name, parent_id, sort_order`, [['live', 'movie', 'series'].includes(q.type) ? q.type : 'live', q.category_name || q.name, num(q.parent_id), Number(q.sort_order) || 0]); await cacheDelPattern('cat:*'); return r; },
    edit_category: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const r = await one(`UPDATE categories SET name = COALESCE($2, name), parent_id = COALESCE($3, parent_id), sort_order = COALESCE($4, sort_order) WHERE id=$1 RETURNING id, type, name AS category_name, parent_id, sort_order`, [q.id, q.category_name || q.name || null, num(q.parent_id), num(q.sort_order)]); if (!r) throw new ApiError('Catégorie introuvable', 404); await cacheDelPattern('cat:*'); return r; },
    delete_category: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); await query('DELETE FROM categories WHERE id=$1', [q.id]); await cacheDelPattern('cat:*'); return { id: Number(q.id), deleted: true }; },

    // --- bouquets / packages ---
    get_bouquets: async ({ user }) => { const only = !isAdmin(user) && user.allowed_bouquet_ids?.length ? user.allowed_bouquet_ids : null; return many(`SELECT id, name AS bouquet_name, stream_ids AS bouquet_channels, movie_ids AS bouquet_movies, series_ids AS bouquet_series, sort_order FROM bouquets ${only ? 'WHERE id = ANY($1)' : ''} ORDER BY sort_order, id`, only ? [only] : []); },
    create_bouquet: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const r = await one('INSERT INTO bouquets (name, stream_ids, movie_ids, series_ids, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *', [q.bouquet_name || q.name, ints(q.bouquet_channels ?? q.stream_ids), ints(q.bouquet_movies ?? q.movie_ids), ints(q.bouquet_series ?? q.series_ids), Number(q.sort_order) || 0]); await cacheDelPattern('line:content:*'); return r; },
    edit_bouquet: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const r = await one(`UPDATE bouquets SET name = COALESCE($2, name), stream_ids = COALESCE($3, stream_ids), movie_ids = COALESCE($4, movie_ids), series_ids = COALESCE($5, series_ids) WHERE id=$1 RETURNING *`, [q.id, q.bouquet_name || q.name || null, (q.bouquet_channels ?? q.stream_ids) !== undefined ? ints(q.bouquet_channels ?? q.stream_ids) : null, (q.bouquet_movies ?? q.movie_ids) !== undefined ? ints(q.bouquet_movies ?? q.movie_ids) : null, (q.bouquet_series ?? q.series_ids) !== undefined ? ints(q.bouquet_series ?? q.series_ids) : null]); if (!r) throw new ApiError('Bouquet introuvable', 404); await cacheDelPattern('line:content:*'); return r; },
    delete_bouquet: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); await query('DELETE FROM bouquets WHERE id=$1', [q.id]); await cacheDelPattern('line:content:*'); return { id: Number(q.id), deleted: true }; },
    get_packages: async () => many('SELECT * FROM packages WHERE enabled = true ORDER BY duration_days'),

    // --- VOD ---
    get_vods: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return many(`SELECT id, name, year, category_id, category_ids, container, source, direct_source, tmdb_id, rating, enabled, added_at FROM movies ${q.category_id ? 'WHERE category_id=$1 OR $1 = ANY(category_ids)' : ''} ORDER BY id DESC LIMIT ${Math.min(Number(q.limit) || 5000, 50000)} OFFSET ${Number(q.offset) || 0}`, q.category_id ? [Number(q.category_id)] : []); },
    get_series_list: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return many(`SELECT id, name, year, category_id, category_ids, tmdb_id, rating, enabled FROM series ORDER BY id DESC LIMIT ${Math.min(Number(q.limit) || 5000, 50000)} OFFSET ${Number(q.offset) || 0}`); },

    // --- serveurs & monitoring ---
    get_servers: async ({ user }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); const rows = await many('SELECT id, name, type, host, http_port, https_port, status, max_clients, max_bandwidth_mbps, weight, enabled, domains, ssl_status, last_seen_at, stats FROM servers ORDER BY id'); return rows; },
    live_connections: async ({ app, user, q }) => {
      const scope = await scopeOf(app, user);
      let conns = await allConnections(scope ? {} : { limit: Math.min(Number(q.limit) || 1000, 10000), offset: Number(q.offset) || 0 });
      if (scope) { const owners = new Set((await many('SELECT id FROM lines WHERE owner_id = ANY($1)', [scope])).map((o) => String(o.id))); conns = conns.filter((c) => owners.has(String(c.line_id))); }
      return { total: scope ? conns.length : await allConnectionsCount(), connections: conns };
    },
    activity_logs: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return many(`SELECT a.*, u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT ${Math.min(Number(q.limit) || 200, 5000)} OFFSET ${Number(q.offset) || 0}`); },
    client_logs: async ({ app, user, q }) => { const scope = await scopeOf(app, user); const params = []; const where = []; if (scope) { params.push(scope); where.push(`l.owner_id = ANY($${params.length})`); } if (q.id || q.line_id) { params.push(Number(q.id || q.line_id)); where.push(`a.line_id = $${params.length}`); } return many(`SELECT a.*, l.username FROM line_activity a JOIN lines l ON l.id=a.line_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ${Math.min(Number(q.limit) || 200, 5000)}`, params); },
    system_logs: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return many(`SELECT * FROM system_logs ORDER BY id DESC LIMIT ${Math.min(Number(q.limit) || 200, 5000)}`); },
    login_logs: async ({ user, q }) => { if (!isAdmin(user)) throw new ApiError('admin requis', 403); return many(`SELECT a.*, u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.action IN ('login', 'login_failed', '2fa_failed', '2fa_enable', '2fa_disable') ORDER BY a.id DESC LIMIT ${Math.min(Number(q.limit) || 200, 5000)}`); },
    stats: async ({ app, user }) => {
      const scope = await scopeOf(app, user);
      const lines = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE enabled AND admin_enabled AND (exp_date IS NULL OR exp_date > now()))::int AS active, count(*) FILTER (WHERE exp_date <= now())::int AS expired FROM lines ${scope ? 'WHERE owner_id = ANY($1)' : ''}`, scope ? [scope] : []);
      const out = { lines, connections: await allConnectionsCount() };
      if (isAdmin(user)) out.streams = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status='running')::int AS running FROM streams WHERE system_key IS NULL`);
      return out;
    },
  };

  // ---------- Xtream Codes legacy : action=user|line|stream&sub=create|edit|info|delete|list|activate|disable ----------
  function legacyMap(q) {
    const a = String(q.action || ''), sub = String(q.sub || '');
    if (!sub) return null;
    const res = { user: 'line', line: 'line', reg_user: 'user', member: 'user', stream: 'stream' }[a];
    if (!res) return null;
    const map = { create: `create_${res}`, add: `create_${res}`, edit: `edit_${res}`, update: `edit_${res}`, info: `get_${res}`, get: `get_${res}`, delete: `delete_${res}`, remove: `delete_${res}`, list: `get_${res}s`, activate: `enable_${res}`, enable: `enable_${res}`, disable: `disable_${res}`, ban: `ban_${res}`, unban: `unban_${res}`, extend: `extend_${res}`, start: `start_${res}`, stop: `stop_${res}`, restart: `restart_${res}` };
    return map[sub] || null;
  }

  const handler = async (req, reply) => {
    let legacy = false;
    try {
      const { user, q } = await authenticate(req);
      if (q.user_id && !q.id) q.id = q.user_id;
      if (q.line_id && !q.id) q.id = q.line_id;
      let action = String(q.action || '');
      const mapped = legacyMap(q);
      if (mapped) { legacy = true; action = mapped; if (q.user_data?.id) q.id = q.user_data.id; }
      const fn = actions[action];
      if (!fn) throw new ApiError(`action inconnue : ${action || '(vide)'} — actions : ${Object.keys(actions).join(', ')}`, 400);
      // 3.25 — même masquage que le panel : pas d'adresse IP, pas de note admin, sous-droits des connexions
      const raw = await fn({ app, user, q, req });
      const data = isAdmin(user) ? raw : maskDeep('api', user, stripIps(raw));
      if (!/^(get_|user_info|server_info|live_connections|stats|credit_logs|.*_logs$|stream_errors|watch_output)/.test(action)) sysLog('api', `${user.username} : ${action}${q.id ? ' #' + q.id : ''}${q.username ? ' ' + q.username : ''}`, { meta: { ip: req.ip, action } });
      return legacy ? { result: true, data } : { status: 'STATUS_SUCCESS', data };
    } catch (e) {
      const code = e.code && Number.isInteger(e.code) ? e.code : 500;
      if (code === 500) console.error('[adminApi]', e);
      return reply.code(code).send(legacy ? { result: false, error: e.message } : { status: 'STATUS_ERROR', error: e.message });
    }
  };
  app.get('/api.php', handler);
  app.post('/api.php', handler);
  // XUI : /<access_code>/?api_key=…  (le code est comparé au paramètre api_access_code)
  const codeHandler = async (req, reply) => {
    const code = getSetting('api_access_code', '');
    if (!code || req.params.code !== code) return reply.callNotFound(); // laisse la main au panel (/<code_panel>/) ou au 404
    return handler(req, reply);
  };
  app.get('/:code/', codeHandler);
  app.post('/:code/', codeHandler);
  app.get('/:code/api', codeHandler);
  app.post('/:code/api', codeHandler);
}
