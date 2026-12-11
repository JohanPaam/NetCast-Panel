// Espace client (portail abonné) — API publique sous /client/api : connexion avec les identifiants de la line, abonnement,
// demandes d'ajout de films / séries, signalements de bugs. Auth = JWT { type: 'client', line_id, username } (7 jours).
import { one, many, query } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { monitorsSummary } from '../services/monitoring.js';
import { mergeSite } from '../lib/siteDefaults.js';
import { redis as redisCli } from '../lib/redis.js';
import fs from 'node:fs';
import path from 'node:path';
import { config as appConfig } from '../config.js';
import { getSetting, hostHasRole } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { findLine, lineAuthFailed, lineContent, lineStatus, invalidateLine } from '../services/lineAuth.js';
import { searchMovie, searchSeries } from '../services/tmdbService.js';
import { KINDS, BUG_TYPE_LABELS, sendRequestMail, sendAdminNotify, sendDiscordNotify, requestTitle, MAIL_EVENTS, mailPrefs } from '../services/clientMail.js';
import { notify } from '../services/push.js';
import { sha256, randomToken } from '../lib/crypto.js';
import { sendResetMail, resolveMailConfig } from '../services/mailer.js';
import { portalUrl } from '../services/clientMail.js';

/** Empreinte courte du mot de passe de la line (dans le JWT client : invalidation à la modification du mot de passe) */
const pwFingerprint = (line) => sha256(`client:${line.id}:${line.password}`).slice(0, 16);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
const MAX_PENDING = 20;      // demandes en attente max par line
const CREATE_COOLDOWN = 20;  // secondes entre deux créations
const REQUEST_COLS = 'id, line_id, username, email, kind, title, tmdb_id, poster, year, season, episode, platform, stream_id, channel_name, bug_type, description, status, admin_note, created_at, updated_at, status_changed_at, owner_id';

/** Domaine dédié de l'espace client (sans port, minuscules) ; '' = pas de domaine dédié */
export const clientDomain = () => String(getSetting('client_portal_domain', '') || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
/** Vrai si la requête arrive sur le domaine dédié de l'espace client */
export function isClientHost(req) { return hostHasRole(req, 'client', 'client_portal_domain'); }
export const portalEnabled = () => getSetting('client_portal_enabled', true) !== false;

const daysLeft = (exp) => (exp ? Math.ceil((new Date(exp).getTime() - Date.now()) / 86400e3) : null);
/** Représentation publique de la line (jamais le mot de passe ni les IP) */
export function lineMe(line) {
  return {
    username: line.username, email: line.email || '', exp_date: line.exp_date, days_left: daysLeft(line.exp_date), max_connections: line.max_connections,
    status: lineStatus(line), created_at: line.created_at,
    mail_prefs: mailPrefs(line), low_latency_mode: !!line.low_latency_mode,
  };
}

const str = (v, max) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
const int = (v, min, max) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : undefined; };


/** Film déjà au catalogue ? (par tmdb_id, sinon titre normalisé + année ±1) */
const normTitle = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
async function findExistingMovie({ tmdb_id, title, year }) {
  if (tmdb_id) { const m = await one('SELECT id, name, year FROM movies WHERE tmdb_id=$1 AND enabled = true LIMIT 1', [Number(tmdb_id)]); if (m) return m; }
  const nt = normTitle(title); if (nt.length < 2) return null;
  const rows = await many(`SELECT id, name, year FROM movies WHERE enabled = true AND lower(name) LIKE $1 LIMIT 50`, ['%' + nt.split(' ')[0] + '%']);
  const y = Number(year) || null;
  return rows.find((m) => normTitle(m.name) === nt && (!y || !m.year || Math.abs(Number(m.year) - y) <= 1)) || null;
}

export default async function clientPortalRoutes(app) {
  /** preHandler : Bearer JWT client → req.line (line rechargée en base à chaque appel : suppression / modification prises en compte) */
  const clientAuth = async (req, reply) => {
    const h = String(req.headers.authorization || '');
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    let payload = null;
    try { payload = token ? app.jwt.verify(token) : null; } catch { payload = null; }
    if (!payload || payload.type !== 'client' || !payload.line_id) return reply.code(401).send({ error: 'Non authentifié' });
    if (!portalEnabled()) return reply.code(403).send({ error: 'Espace client désactivé' });
    const line = await one('SELECT * FROM lines WHERE id=$1', [payload.line_id]);
    if (!line) return reply.code(401).send({ error: 'Abonnement introuvable' });
    // sécurité : un changement de mot de passe de la line invalide les jetons émis avant (empreinte pw dans le JWT)
    if (payload.pw && payload.pw !== pwFingerprint(line)) return reply.code(401).send({ error: 'Session expirée' });
    req.line = line;
  };

  app.get('/config', async (req) => {
    // aperçu du site builder : ?draft=<jeton> (10 min, créé par l'admin) → brouillon + mode aperçu (sans connexion client)
    let site = mergeSite(getSetting('client_site', null)), preview = false;
    const dt = String(req.query?.draft || ''); if (dt && /^[a-f0-9]{36}$/.test(dt) && (await redisCli.get(`site:preview:${dt}`))) { site = mergeSite(getSetting('client_site_draft', null) || getSetting('client_site', null)); preview = true; }
    return { ...(await baseConfig(req)), site, preview };
  });
  const baseConfig = async (req) => ({
    panel_name: getSetting('panel_name', 'NetCast'),
    portal_enabled: portalEnabled(),
    contact_email: String(getSetting('client_portal_contact_email', '') || ''),
    renew_url: String(getSetting('client_portal_renew_url', '') || ''),
    notice: String(getSetting('client_portal_notice', '') || ''),
    player_notice: String(getSetting('client_player_notice', '') || ''),
    hevc_policy: String(getSetting('web_player_hevc_policy', 'require') || 'require'), // require = navigateur HEVC obligatoire, transcode = réencodage H.264
    logo_url: String(getSetting('client_portal_logo_url', '') || '') || null,
    vod_intro: getSetting('vod_intro_enabled', false) ? `/client/api/vod-intro.mp4?v=${Number(getSetting('vod_intro_version', 0)) || 0}` : null,
    base_path: isClientHost(req) ? '/' : '/client',
  });

  app.post('/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => { // sécurité : anti brute-force dédié (en plus du ban par échecs)
    if (!portalEnabled()) return reply.code(403).send({ error: 'Espace client désactivé' });
    const username = String(req.body?.username || '').trim(), password = String(req.body?.password || '');
    if (!username || !password) return reply.code(400).send({ error: 'Identifiant et mot de passe requis' });
    // identifiant, ou e-mail du compte (3.9.1) : si plusieurs lines partagent l'e-mail et le mot de passe, la line active qui expire le plus tard
    const line = await findLine(username, password) || (username.includes('@') ? await one(`SELECT * FROM lines WHERE lower(email) = lower($1) AND password = $2 ORDER BY (enabled AND admin_enabled) DESC, exp_date DESC NULLS FIRST, id LIMIT 1`, [username, password]) : null);
    if (!line) { await lineAuthFailed(req, username); return reply.code(401).send({ error: 'Identifiants incorrects' }); }
    const token = app.jwt.sign({ type: 'client', line_id: line.id, username: line.username, pw: pwFingerprint(line) }, { expiresIn: '7d' });
    sysLog('security', `Espace client : connexion de ${line.username}`, { meta: { line_id: line.id, ip: req.ip } });
    return { token, line: lineMe(line) };
  });

  app.get('/me', { preHandler: clientAuth }, async (req) => lineMe(req.line));
  /** Images du site builder (publiques) */
  app.get('/site-assets/:name', async (req, reply) => {
    const n = path.basename(String(req.params.name || '')); const f = path.join(appConfig.dataDir, 'site', n);
    if (!n || !fs.existsSync(f)) return reply.code(404).send('Not found');
    const ext = path.extname(n).toLowerCase(); const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm' }[ext] || 'application/octet-stream';
    reply.header('Content-Type', mime).header('Cache-Control', 'public, max-age=86400'); return reply.send(fs.createReadStream(f));
  });
  /** Status des services (moniteurs publics) */
  app.get('/status', { preHandler: clientAuth }, async () => ({ services: await monitorsSummary({ publicOnly: true, points: 40 }), now: new Date().toISOString() }));

  // ---------- Mot de passe oublié / réinitialisation ----------
  const RESET_TTL_MIN = 60;
  const PW_POLICY = { re: /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@$*_.,:;-])[A-Za-z0-9!@$*_.,:;-]{8,64}$/, msg: 'Mot de passe : 8 caractères minimum, avec au moins une majuscule, une minuscule, un chiffre et un caractère spécial parmi ! @ $ * _ . , : ; -' };
  /** Demande : e-mail ou identifiant. Réponse TOUJOURS identique (pas de fuite sur l'existence d'un compte) ; 1 envoi / 10 min par line */
  app.post('/forgot', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req, reply) => {
    if (!portalEnabled()) return reply.code(403).send({ error: 'Espace client désactivé' });
    const login = String(req.body?.login || '').trim().toLowerCase().slice(0, 255);
    const generic = { ok: true, message: 'Si cette adresse (ou cet identifiant) est reliée à un compte avec une adresse e-mail, un lien de réinitialisation vient d\'être envoyé.' };
    if (!login) return generic;
    try {
      // identifiant exact, sinon e-mail (si plusieurs lines partagent l'adresse : un e-mail par line, max 3)
      let lines = await many('SELECT * FROM lines WHERE lower(username)=$1 LIMIT 1', [login]);
      if (!lines.length && login.includes('@')) lines = await many('SELECT * FROM lines WHERE lower(email)=$1 ORDER BY id DESC LIMIT 3', [login]);
      for (const line of lines) {
        if (!line.email || !EMAIL_RE.test(line.email)) continue;
        if (await redis.set(`cpr:cool:${line.id}`, '1', 'EX', 600, 'NX') !== 'OK') continue; // anti-spam : un envoi par line / 10 min
        const token = randomToken(32);
        await redis.set(`cpr:${token}`, String(line.id), 'EX', RESET_TTL_MIN * 60);
        const url = `${String(await portalUrl()).replace(/\/$/, '')}/reset/${token}`;
        await sendResetMail(line, url, RESET_TTL_MIN);
        sysLog('security', `Espace client : lien de réinitialisation envoyé à la line ${line.username}`, { meta: { line_id: line.id, ip: req.ip } });
      }
    } catch (e) { sysLog('security', `Espace client : réinitialisation impossible (${e.message})`, { level: 'warn', meta: { ip: req.ip } }); }
    return generic;
  });
  const tokenLine = async (token) => { if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null; const id = await redis.get(`cpr:${token}`); return id ? one('SELECT * FROM lines WHERE id=$1', [Number(id)]) : null; };
  /** Validité d'un lien (page de saisie) : identifiant masqué */
  app.get('/reset/:token', async (req, reply) => {
    const line = await tokenLine(req.params.token);
    if (!line) return reply.code(404).send({ error: 'Lien invalide ou expiré' });
    const u = String(line.username); return { ok: true, username: u.length > 3 ? u.slice(0, 2) + '•'.repeat(Math.min(6, u.length - 3)) + u.slice(-1) : u, policy: PW_POLICY.msg };
  });
  /** Nouveau mot de passe de la line */
  app.post('/reset', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const line = await tokenLine(req.body?.token);
    if (!line) return reply.code(404).send({ error: 'Lien invalide ou expiré' });
    const password = String(req.body?.password || '');
    if (!PW_POLICY.re.test(password)) return reply.code(400).send({ error: PW_POLICY.msg });
    if (password === line.password) return reply.code(400).send({ error: 'Choisissez un mot de passe différent de l\'actuel' });
    const row = await one('UPDATE lines SET password=$2, updated_at=now() WHERE id=$1 RETURNING *', [line.id, password]);
    await invalidateLine(line, row).catch(() => {});
    await redis.del(`cpr:${req.body.token}`);
    sysLog('security', `Espace client : mot de passe de la line ${row.username} réinitialisé par le client`, { meta: { line_id: row.id } });
    return { ok: true, token, line: lineMe(row) };
  });

  app.put('/me/email', { preHandler: clientAuth }, async (req, reply) => {
    const email = String(req.body?.email ?? '').trim().slice(0, 255);
    if (email && !EMAIL_RE.test(email)) return reply.code(400).send({ error: 'Adresse e-mail invalide' });
    const row = await one('UPDATE lines SET email=$2, updated_at=now() WHERE id=$1 RETURNING *', [req.line.id, email || null]);
    await invalidateLine(req.line, row).catch(() => {});
    return lineMe(row);
  });

  /** Préférences e-mail : quels événements de ses demandes le client souhaite recevoir (défaut : « Ajouté » uniquement) */
  app.put('/me/mail-prefs', { preHandler: clientAuth }, async (req, reply) => {
    const b = req.body || {}; const prefs = {};
    for (const ev of MAIL_EVENTS) if (b[ev] !== undefined) prefs[ev] = b[ev] === true || b[ev] === 'true' || b[ev] === 1;
    const merged = { ...mailPrefs(req.line), ...prefs };
    const row = await one('UPDATE lines SET mail_prefs=$2, updated_at=now() WHERE id=$1 RETURNING *', [req.line.id, JSON.stringify(merged)]);
    await invalidateLine(req.line, row).catch(() => {});
    return lineMe(row);
  });

  /** Mode faible latence : le client active / désactive le préchargement réduit (défini par l'admin dans les paramètres) */
  app.put('/me/low-latency', { preHandler: clientAuth }, async (req) => {
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true' || req.body?.enabled === 1;
    const row = await one('UPDATE lines SET low_latency_mode=$2, updated_at=now() WHERE id=$1 RETURNING *', [req.line.id, enabled]);
    await invalidateLine(req.line, row).catch(() => {});
    return lineMe(row);
  });

  /** Quotas films / séries d'une line : { movie: { used, limit, period, remaining }, series: {...} } (fenêtre glissante 24 h ou 7 j) */
  async function requestQuotas(lineId) {
    const out = {};
    for (const [key, kind] of [['movie', 'add_movie'], ['series', 'add_series']]) {
      const limit = Math.max(0, Number(getSetting(`client_quota_${key}_count`, 0)) || 0);
      const period = String(getSetting(`client_quota_${key}_period`, 'week') || '').replace(/"/g, '').trim() === 'day' ? 'day' : 'week';
      const r = limit > 0 ? await one(`SELECT count(*)::int AS n FROM client_requests WHERE line_id=$1 AND kind=$2 AND created_at > now() - ($3)::interval`, [lineId, kind, period === 'day' ? '24 hours' : '7 days']) : { n: 0 };
      out[key] = { used: r.n, limit, period, remaining: limit > 0 ? Math.max(0, limit - r.n) : null };
    }
    return out;
  }
  app.get('/requests/quota', { preHandler: clientAuth }, async (req) => requestQuotas(req.line.id));
  app.get('/requests', { preHandler: clientAuth }, async (req) => ({
    rows: await many(`SELECT ${REQUEST_COLS} FROM client_requests WHERE line_id=$1 ORDER BY created_at DESC LIMIT 200`, [req.line.id]),
  }));

  app.post('/requests', { preHandler: clientAuth }, async (req, reply) => {
    const line = req.line; const b = req.body || {};
    const kind = String(b.kind || '');
    if (!KINDS.includes(kind)) return reply.code(400).send({ error: 'Type de demande invalide' });
    const d = {
      title: str(b.title, 255), tmdb_id: int(b.tmdb_id, 1, 2147483647), poster: str(b.poster, 1000), year: int(b.year, 1800, 2100),
      season: str(b.season, 64), episode: str(b.episode, 64), platform: str(b.platform, 64), stream_id: int(b.stream_id, 1, 2147483647),
      channel_name: str(b.channel_name, 255), bug_type: str(b.bug_type, 32), description: str(b.description, 4000),
    };
    for (const k of ['tmdb_id', 'year', 'stream_id']) if (d[k] === undefined) return reply.code(400).send({ error: `Valeur invalide : ${k}` });
    if (d.poster && !/^https?:\/\//i.test(d.poster)) d.poster = null;
    if ((kind === 'add_movie' || kind === 'add_series') && !d.title) return reply.code(400).send({ error: 'Le titre est requis' });
    if (kind === 'bug_channel') {
      if (!d.stream_id && !d.channel_name) return reply.code(400).send({ error: 'Indiquez la chaîne concernée' });
      if (d.bug_type && !BUG_TYPE_LABELS[d.bug_type]) return reply.code(400).send({ error: 'Type de problème invalide' });
      if (d.stream_id) {
        // la chaîne doit faire partie des bouquets de la line ; son nom est repris si non fourni
        const content = await lineContent(line);
        if (!content.streams.includes(d.stream_id)) return reply.code(400).send({ error: 'Chaîne inconnue' });
        const s = await one('SELECT name FROM streams WHERE id=$1', [d.stream_id]);
        if (!s) return reply.code(400).send({ error: 'Chaîne inconnue' });
        if (!d.channel_name) d.channel_name = s.name;
      }
    }
    if (!d.title && !d.channel_name && !d.description) return reply.code(400).send({ error: 'Décrivez votre demande' });
    // anti-spam : 1 création / 20 s / line, 20 demandes en attente max
    const ok = await redis.set(`client:req:cooldown:${line.id}`, '1', 'EX', CREATE_COOLDOWN, 'NX');
    if (!ok) return reply.code(429).send({ error: `Merci de patienter ${CREATE_COOLDOWN} secondes entre deux demandes` });
    const maxPending = Math.max(0, Number(getSetting('client_max_pending', MAX_PENDING)) || 0); // 0 = illimité
    const pending = await one(`SELECT count(*)::int AS n FROM client_requests WHERE line_id=$1 AND status='pending'`, [line.id]);
    if (maxPending > 0 && pending.n >= maxPending) return reply.code(429).send({ error: `Vous avez déjà ${maxPending} demande${maxPending > 1 ? 's' : ''} en attente : patientez qu'elles soient traitées` });
    // quota global (réglage client_requests_per_day, 0 = illimité)
    const perDay = Number(getSetting('client_requests_per_day', 10)) || 0;
    if (perDay > 0) {
      const day = await one(`SELECT count(*)::int AS n FROM client_requests WHERE line_id=$1 AND created_at > now() - interval '24 hours'`, [line.id]);
      if (day.n >= perDay) { await redis.del(`client:req:cooldown:${line.id}`); return reply.code(429).send({ error: `Limite atteinte : ${perDay} demande${perDay > 1 ? 's' : ''} par 24 h. Réessayez plus tard.` }); }
    }
    // quotas séparés films / séries (par jour ou par semaine glissante, 0 = illimité)
    if (kind === 'add_movie' || kind === 'add_series') {
      const q = (await requestQuotas(line.id))[kind === 'add_movie' ? 'movie' : 'series'];
      if (q.limit > 0 && q.used >= q.limit) { await redis.del(`client:req:cooldown:${line.id}`); return reply.code(429).send({ error: `Limite atteinte : ${q.limit} demande${q.limit > 1 ? 's' : ''} ${kind === 'add_movie' ? 'de film' : 'de série'} par ${q.period === 'week' ? 'semaine' : 'jour'}. Réessayez ${q.period === 'week' ? 'la semaine prochaine' : 'demain'}.`, quota: q }); }
    }
    // film déjà présent dans le catalogue → on refuse l'ajout (le client peut signaler un bug à la place)
    if (kind === 'add_movie') {
      const dup = await findExistingMovie(d);
      if (dup) return reply.code(409).send({ error: `« ${dup.name} »${dup.year ? ` (${dup.year})` : ''} est déjà disponible sur l'application`, existing: { id: dup.id, name: dup.name, year: dup.year } });
    }
    const row = await one(
      `INSERT INTO client_requests (line_id, username, email, kind, title, tmdb_id, poster, year, season, episode, platform, stream_id, channel_name, bug_type, description, owner_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING ${REQUEST_COLS}`,
      [line.id, line.username, line.email || null, kind, d.title, d.tmdb_id, d.poster, d.year, d.season, d.episode, d.platform, d.stream_id, d.channel_name, d.bug_type, d.description, line.owner_id ?? null],
    );
    sysLog('panel', `Espace client : demande #${row.id} (${kind}) de ${line.username} : ${requestTitle(row)}`, { meta: { line_id: line.id, request_id: row.id } });
    // e-mails (accusé de réception + alerte admin) et push : jamais bloquants
    (async () => {
      try { await sendRequestMail(row, 'received', { line }); } catch (e) { sysLog('panel', `Espace client : accusé de réception #${row.id} : ${e.message}`, { level: 'warn' }); }
      try { await sendDiscordNotify(row, line); } catch {}
      try { await sendAdminNotify(row, line); } catch (e) { sysLog('panel', `Espace client : alerte admin #${row.id} : ${e.message}`, { level: 'warn' }); }
      try {
        // ajouts et bugs de contenu → admins ; bug appareil / autre → revendeur propriétaire (et admins)
        const forReseller = kind === 'other';
        if (forReseller && line.owner_id) await notify([line.owner_id], { title: `Nouvelle demande #${row.id}`, body: `${line.username} : ${requestTitle(row).slice(0, 80)}`, url: '/requests', tag: `request-${row.id}` });
        await notify({ roles: ['admin', 'superadmin'] }, { title: `Nouvelle demande #${row.id}`, body: `${line.username} : ${requestTitle(row).slice(0, 80)}`, url: '/requests', tag: `request-${row.id}` });
      } catch {}
    })();
    return row;
  });

  app.delete('/requests/:id', { preHandler: clientAuth }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = await one(`DELETE FROM client_requests WHERE id=$1 AND line_id=$2 AND status='pending' RETURNING id`, [id, req.line.id]);
    if (!r) return reply.code(404).send({ error: 'Demande introuvable ou déjà prise en charge' });
    return { ok: true };
  });

  app.get('/tmdb/search', { preHandler: clientAuth }, async (req) => {
    const q = String(req.query?.q || '').trim().slice(0, 120);
    const type = req.query?.type === 'tv' ? 'tv' : 'movie';
    if (q.length < 2) return [];
    if (!getSetting('tmdb_api_key', '')) return [];
    const key = `client:tmdb:${type}:${q.toLowerCase()}`;
    const cached = await redis.get(key);
    if (cached) return JSON.parse(cached);
    let rows = [];
    try { rows = (type === 'tv' ? await searchSeries(q) : await searchMovie(q)).slice(0, 8).map((m) => ({ tmdb_id: m.tmdb_id, title: m.title, year: m.year, poster: m.poster })); }
    catch (e) { sysLog('vod', `Espace client : recherche TMDB « ${q} » : ${e.message}`, { level: 'warn' }); return []; }
    await redis.set(key, JSON.stringify(rows), 'EX', 600);
    return rows;
  });

  /** Le film demandé existe-t-il déjà ? → { exists, movie? } (affiché avant l'envoi) */
  app.get('/check', { preHandler: clientAuth }, async (req) => {
    const q = req.query || {};
    if (q.type !== 'movie') return { exists: false };
    const m = await findExistingMovie({ tmdb_id: q.tmdb_id, title: q.title, year: q.year });
    return m ? { exists: true, movie: { id: m.id, name: m.name, year: m.year } } : { exists: false };
  });
  app.get('/channels', { preHandler: clientAuth }, async (req) => {
    const content = await lineContent(req.line);
    if (!content.streams.length) return [];
    return many(`SELECT s.id, s.name, c.name AS category FROM streams s LEFT JOIN categories c ON c.id = s.category_id WHERE s.enabled = true AND s.id = ANY($1) ORDER BY array_position($1::int[], s.id)`, [content.streams]); // ordre des bouquets de la line
  });
}
