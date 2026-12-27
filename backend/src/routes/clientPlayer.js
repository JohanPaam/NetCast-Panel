// Lecteur web de l'espace client (contrat : WEB_PLAYER_SPEC.md) — prefix /client/api
//  - clientCatalogRoutes (main uniquement) : catalogue live / EPG / films / séries + POST /play (émission des jetons de lecture)
//  - clientPlayRoutes (main ET edges) : lecture par jeton `cpt:<token>` (Redis partagé) : live (HLS « variante web »), fichier
//    (Range), VOD HLS (session FFmpeg à la demande). Les URLs de lecture sont lues par <video>/hls.js, donc sans en-tête.
// Sécurité : requêtes SQL paramétrées uniquement, ids entiers, jetons validés par regex, chemins de fichiers uniquement depuis la base,
// 403 sur tout contenu hors bouquets de la line.
import { redactUrls } from '../lib/trustedPeers.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { one, many } from '../db/pool.js';
import { redis, cacheGet, CONN_TTL } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { lineContent, lineStatus, checkLineAccess, globalBlock, touchConnection, endConnection } from '../services/lineAuth.js';
import { catalog } from '../xtream/playerApi.js';
import { serveLocalFile, proxyRemote } from '../xtream/playback.js';
import { resolveRemoteUrl } from '../lib/remoteUrl.js';
import { pickServer, pickVodServer, serverBaseUrl, onlineServers } from '../services/loadBalancer.js';
import { archiveHours } from '../lib/epgWindow.js';
import { archiveRanges, replayCovered, replayRefusal, chooseSegments, replayPlaylist } from '../lib/replay.js';
import { archiveTimes } from '../services/archiveIndex.js';
import { countLaunch } from '../services/watchStats.js';
import { saveProgress, removeProgress, continueFor } from '../services/progress.js';
import { cleanProgress, SPEED_MAX_MS, SPEED_MAX_BYTES } from '../lib/clientRules.js';
import { capacityState } from '../lib/alertRules.js';
import { probeVodFile, vodKindFor, vodKindByContainer, normCaps } from '../services/vodProbe.js';
import { webVodDir, currentVodDir } from '../services/webVod.js';
import * as sm from '../services/streamManager.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
const SEG_RE = /^(seg_\d{1,8}\.(ts|m4s)|init\.mp4)$/;
import { rewriteLivePlaylist, AD_SEG_RE } from '../services/ads.js';
const TOKEN_TTL = 6 * 3600;           // jetons de lecture : 6 h, rafraîchis à chaque accès
const PLAY_TYPES = ['live', 'movie', 'episode', 'replay'];
const MIME_M3U8 = 'application/vnd.apple.mpegurl';
const MIME_TS = 'video/mp2t';
const isHttp = (s) => /^https?:\/\//i.test(String(s || ''));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portalEnabled = () => getSetting('client_portal_enabled', true) !== false;
const hlsDir = (id) => path.join(config.hlsDir, String(id));
const toInt = (v, min = 1, max = 2147483647) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 20);
/** clé de cache dépendant du contenu de la line (bouquets / package) */
const contentKey = (line) => sha1(`${(line.bouquet_ids || []).slice().sort((a, b) => a - b).join(',')}|${line.package_id || ''}`);
const err = (reply, code, message) => reply.code(code).send({ error: message });
const baseUrl = (req) => `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const catIds = (row) => (row.category_ids?.length ? row.category_ids : row.category_id != null ? [row.category_id] : []).map(Number);
const iso = (d) => (d ? new Date(d).toISOString() : null);
const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => '\\' + c);

// ---------- Jetons de lecture (Redis partagé main / edges) ----------
async function issueToken(line, type, id, ua = '', caps = null, audio = null, extra = null) {
  const capsJson = JSON.stringify(normCaps(caps)); const audioStr = audio == null || audio === '' ? '' : String(Number(audio));
  const idxKey = `cpt:idx:${line.id}:${type}:${id}`; // 1 jeton actif par (line, type, id) : renouvelé
  const existing = await redis.get(idxKey);
  if (existing && TOKEN_RE.test(existing) && (await redis.exists(`cpt:${existing}`))) {
    await redis.expire(`cpt:${existing}`, TOKEN_TTL); await redis.expire(idxKey, TOKEN_TTL);
    await redis.hset(`cpt:${existing}`, { ...(ua ? { ua: String(ua).slice(0, 250) } : {}), caps: capsJson, audio: audioStr, ...(extra || {}) }).catch(() => {});
    return existing;
  }
  const token = crypto.randomBytes(24).toString('base64url');
  const pipe = redis.pipeline();
  pipe.hset(`cpt:${token}`, { line_id: line.id, type, id, created: Date.now(), ua: String(ua || '').slice(0, 250), caps: capsJson, audio: audioStr, ...(extra || {}) });
  pipe.expire(`cpt:${token}`, TOKEN_TTL);
  pipe.set(idxKey, token, 'EX', TOKEN_TTL);
  await pipe.exec();
  return token;
}
async function readToken(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const h = await redis.hgetall(`cpt:${token}`);
  if (!h || !h.line_id || !PLAY_TYPES.includes(h.type)) return null;
  const id = toInt(h.id), lineId = toInt(h.line_id);
  if (!id || !lineId) return null;
  await redis.expire(`cpt:${token}`, TOKEN_TTL);
  let caps = null; try { caps = h.caps ? JSON.parse(h.caps) : null; } catch {}
  return { token, line_id: lineId, type: h.type, id, created: Number(h.created) || 0, ua: h.ua || '', caps: normCaps(caps), audio: h.audio !== undefined && h.audio !== '' ? Number(h.audio) : null, via: h.via && /^https?:\/\//.test(h.via) ? h.via : '', start: Number(h.start) || 0, dur: Number(h.dur) || 0 };
}
/** Line par id (cache Redis 15 s : les segments arrivent toutes les 4 s) */
async function loadLine(id) {
  const key = `cpl:${id}`;
  const c = await redis.get(key);
  if (c) return c === 'null' ? null : JSON.parse(c);
  const line = await one('SELECT * FROM lines WHERE id=$1', [id]);
  await redis.set(key, line ? JSON.stringify(line) : 'null', 'EX', 15).catch(() => {});
  return line;
}
/** Film / épisode d'un jeton : { type, id, source, container, server_ids, direct_source, series_id, name } (source = chemin / URL de la base) */
async function loadItem(t) {
  if (t.type === 'movie') { const m = await one('SELECT id, name, source, container, server_ids, direct_source, duration_secs FROM movies WHERE id=$1 AND enabled=true', [t.id]); return m ? { ...m, type: 'movie' } : null; }
  const e = await one('SELECT e.id, e.title AS name, e.source, e.container, e.server_ids, e.direct_source, e.duration_secs, e.series_id, s.enabled FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id=$1', [t.id]);
  return e && e.enabled ? { ...e, type: 'episode' } : null;
}
const allowed = (content, item) => (item.type === 'movie' ? content.movies.includes(item.id) : content.series.includes(Number(item.series_id)));

/** Journal des refus (dédoublonné 1 min par line + motif) */
async function logRefusal(line, reason, req) {
  if (await redis.set(`plog:web:${line?.id || req.ip}:${reason}`, '1', 'EX', 60, 'NX')) sysLog('playback', `Lecteur web : ${line ? `line ${line.username}` : `IP ${req.ip}`} : ${reason} (${req.ip})`, { level: 'warn', meta: { line_id: line?.id, ip: req.ip } });
}

/**
 * Garde commune des routes de lecture : jeton valide du bon type, line active et autorisée (IP / UA / pays / ISP), pas de kick.
 * Retourne { t, line, content } ou null (réponse déjà envoyée).
 */
async function playGuard(req, reply, types) {
  const t = await readToken(req.params.token);
  if (!t || !types.includes(t.type)) { err(reply, 403, 'Jeton de lecture invalide ou expiré'); return null; }
  if (!portalEnabled()) { err(reply, 403, 'Espace client désactivé'); return null; }
  const line = await loadLine(t.line_id);
  if (!line) { err(reply, 401, 'Abonnement introuvable'); return null; }
  const st = lineStatus(line);
  if (st !== 'Active') { await logRefusal(line, st === 'Expired' ? 'abonnement expiré' : 'abonnement désactivé', req); err(reply, 403, st === 'Expired' ? 'Abonnement expiré' : 'Abonnement désactivé'); return null; }
  const access = await checkLineAccess(line, req);
  if (!access.ok) { await logRefusal(line, access.reason, req); err(reply, 403, access.reason); return null; }
  if (await redis.exists(`line:kick:${line.id}`)) { err(reply, 403, 'Connexion coupée par l\'administrateur'); return null; }
  const content = await lineContent(line);
  // iOS : la page (Safari) et les requêtes média (AppleCoreMedia) n'ont pas le même user-agent → on fixe celui du jeton
  // pour que toutes les requêtes d'une lecture comptent comme UNE connexion (sinon « Max connections » / « Max VOD »)
  if (t.ua) req.headers['user-agent'] = `${t.ua} [web]`.slice(0, 250);
  return { t, line, content };
}

/** Attend qu'une playlist HLS existe et contienne un segment (max maxMs) */
async function waitPlaylist(file, maxMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    try { const txt = fs.readFileSync(file, 'utf8'); if (/\.(ts|m4s)/.test(txt)) return txt; } catch {}
    await sleep(200);
  }
  return null;
}
/** Réécrit les lignes de segments d'une playlist en URLs absolues sous `prefix` */
const rewritePlaylist = (txt, prefix) => txt.split('\n').map((l) => (l && !l.startsWith('#') ? (prefix === '.' ? path.basename(l.trim()) : `${prefix}/${path.basename(l.trim())}`) : l)).join('\n'); // URLs relatives : résolues par le lecteur depuis l'URL de la playlist (HTTPS / reverse proxy)
/** Dernières lignes du log FFmpeg de la variante web (diagnostic dans les logs du panel) */
// FAILLE corrigée en 3.12.1 : FFmpeg écrit le lien d'entrée dans ses erreurs (« Error opening input file http://…/internal/relay/5.ts?token=… ») ;
// ce texte partait au client par le bouton « Diagnostic ». Les liens sont maintenant masqués avant toute sortie.
function readWebLog(id) { try { const t = fs.readFileSync(path.join(hlsDir(id), 'web.log'), 'utf8'); return redactUrls(t.trim().split('\n').filter((l) => l && !l.startsWith('====')).slice(-2).join(' | ')).slice(0, 300); } catch { return ''; } }
/** Récupère une playlist sur un edge (relais HTTPS→HTTP) */
async function fetchEdge(url, req) {
  try {
    const { request } = await import('undici');
    const r = await request(url, { method: 'GET', headers: { 'user-agent': req.headers['user-agent'] || '', 'x-forwarded-for': req.ip, 'x-forwarded-proto': 'http' }, headersTimeout: 30000, bodyTimeout: 30000, maxRedirections: 2 });
    const text = await r.body.text();
    if (r.statusCode !== 200) { let msg = text; try { msg = JSON.parse(text).error || text; } catch {} return { ok: false, status: r.statusCode, text: String(msg).slice(0, 200) }; }
    return { ok: true, text };
  } catch (e) { return { ok: false, status: 503, text: `Edge injoignable : ${e.message}` }; }
}
/** Réponse d'indisponibilité journalisée (diagnostic « Flux indisponible » côté client) */
async function unavailable(reply, code, retry, msg, ctx = '') {
  if (await redis.set(`slog:webplay:${code}:${ctx}`, '1', 'EX', 30, 'NX').catch(() => null)) sysLog('stream', `Lecteur web : ${msg}${ctx ? ` (${ctx})` : ''}`, { level: 'warn' });
  return reply.code(code).header('Retry-After', String(retry)).send({ error: msg });
}
function sendPlaylist(reply, txt) { return reply.header('Content-Type', MIME_M3U8).header('Cache-Control', 'no-cache, no-store').header('Access-Control-Allow-Origin', '*').send(txt); }
function sendSegment(req, reply, file, accel) {
  if (!SEG_RE.test(path.basename(file)) || !fs.existsSync(file)) return err(reply, 404, 'Segment introuvable');
  reply.header('Content-Type', /\.ts$/.test(file) ? MIME_TS : 'video/mp4').header('Cache-Control', 'no-cache').header('Access-Control-Allow-Origin', '*');
  if (accel && req.headers['x-nginx-accel'] === '1') return reply.header('X-Accel-Redirect', accel).send();
  return reply.send(fs.createReadStream(file));
}

// ============================================================
//  Catalogue + POST /play — main uniquement (JWT client)
// ============================================================
/** Fenêtre du guide de l'espace client : début arrondi à la demi-heure, 1 à 12 h, entre 8 jours en arrière et 15 jours en avant */
export function guideWindow(q = {}, now = Date.now()) {
  const half = (t) => Math.floor(t / 1800e3) * 1800e3;
  let from = Date.parse(String(q.from || '')); if (!Number.isFinite(from)) from = now;
  from = Math.min(Math.max(half(from), half(now) - 8 * 86400e3), half(now) + 15 * 86400e3);
  const h = Number(q.hours);
  return { from, hours: Number.isInteger(h) && h >= 1 ? Math.min(h, 12) : 6 };
}

export async function clientCatalogRoutes(app) {
  const clientAuth = async (req, reply) => {
    const h = String(req.headers.authorization || '');
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    let payload = null;
    try { payload = token ? app.jwt.verify(token) : null; } catch { payload = null; }
    if (!payload || payload.type !== 'client' || !payload.line_id) return err(reply, 401, 'Non authentifié');
    if (!portalEnabled()) return err(reply, 403, 'Espace client désactivé');
    { const gb = globalBlock(req); if (!gb.ok) return err(reply, 403, 'Accès refusé depuis ce réseau'); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    const line = await one('SELECT * FROM lines WHERE id=$1', [payload.line_id]);
    if (!line) return err(reply, 401, 'Abonnement introuvable');
    req.line = line;
  };

  // ---------- Live ----------
  app.get('/catalog/live', { preHandler: clientAuth }, async (req) => cacheGet(`cpc:live:${contentKey(req.line)}`, 60, async () => {
    const content = await lineContent(req.line);
    if (!content.streams.length) return { categories: [], channels: [] };
    const liveCats = await catalog.liveCategories();
    const known = new Map(liveCats.map((c) => [Number(c.id), c]));
    const rows = await many(`SELECT id, name, logo, epg_channel_id, category_id, category_ids, tv_archive_duration, tv_archive_hours, sources_info, deinterlace_mode, custom_ffmpeg_args, web_player, web_source FROM streams WHERE enabled = true AND system_key IS NULL AND id = ANY($1) ORDER BY array_position($1::int[], id)`, [content.streams]);
    const counts = new Map(); const channels = [];
    // chaînes entrelacées connues (sources_info ou détection en cache) : signalées « non compatibles » au lecteur web
    const allowIl = getSetting('web_player_deinterlace', false) === true;
    const pipe = redis.pipeline(); for (const s of rows) pipe.exists(`web:unsupported:${s.id}`); const unsup = await pipe.exec().catch(() => []);
    rows.forEach((s, i) => {
      const ids = catIds(s).filter((c) => known.has(c));
      for (const c of ids) counts.set(c, (counts.get(c) || 0) + 1);
      // choix admin (Paramètres → Espace client → Lecteur web) : off = incompatible, on = forcée, auto = détection
      const d = allowIl || s.web_player === 'on' ? null : sm.webDecisionFromRow(s);
      const unsupported = s.web_player === 'off' || (!s.web_source && s.web_player !== 'on' && !allowIl && (!!d?.deinterlace || !!unsup[i]?.[1])); // un lien lecteur web rend la chaîne lisible
      channels.push({ id: s.id, num: channels.length + 1, name: s.name, logo: s.logo || null, category_id: ids[0] ?? null, category_ids: ids, epg: !!s.epg_channel_id, archive_hours: Number(s.tv_archive_hours) || Number(s.tv_archive_duration) * 24 || 0, ...(unsupported ? { unsupported: true } : {}) });
    });
    return { categories: liveCats.filter((c) => counts.has(Number(c.id))).map((c) => ({ id: Number(c.id), name: c.name, count: counts.get(Number(c.id)) })), channels };
  }));

  /** Programmes d'une chaîne (filtre source / langue comme get_short_epg) */
  const epgFilter = (list, s) => {
    let rows = list;
    if (s.epg_source_id && rows.some((p) => Number(p.source_id) === Number(s.epg_source_id))) rows = rows.filter((p) => Number(p.source_id) === Number(s.epg_source_id));
    if (s.epg_lang && rows.some((p) => p.lang === s.epg_lang)) { const starts = new Set(rows.filter((p) => p.lang === s.epg_lang).map((p) => +new Date(p.start_at))); rows = rows.filter((p) => p.lang === s.epg_lang || !p.lang && !starts.has(+new Date(p.start_at))); }
    return rows;
  };
  app.get('/epg/now', { preHandler: clientAuth }, async (req, reply) => {
    const raw = String(req.query?.ids || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (raw.length > 100) return err(reply, 400, '100 chaînes maximum par appel');
    const content = await lineContent(req.line);
    const ids = [...new Set(raw.map((x) => toInt(x)).filter((x) => x && content.streams.includes(x)))];
    if (!ids.length) return {};
    return cacheGet(`cpc:epgnow:${sha1(ids.slice().sort((a, b) => a - b).join(','))}`, 30, async () => {
      const streams = await many('SELECT id, epg_channel_id, epg_source_id, epg_lang FROM streams WHERE id = ANY($1) AND epg_channel_id IS NOT NULL', [ids]);
      if (!streams.length) return {};
      const chans = [...new Set(streams.map((s) => s.epg_channel_id))];
      const progs = await many(`SELECT channel_id, source_id, lang, title, start_at, stop_at FROM epg_programmes WHERE channel_id = ANY($1) AND stop_at > now() AND start_at < now() + interval '8 hours' ORDER BY start_at`, [chans]);
      const byChan = new Map();
      for (const p of progs) { if (!byChan.has(p.channel_id)) byChan.set(p.channel_id, []); byChan.get(p.channel_id).push(p); }
      const now = Date.now(); const out = {};
      for (const s of streams) {
        const list = epgFilter(byChan.get(s.epg_channel_id) || [], s);
        const cur = list.find((p) => +new Date(p.start_at) <= now && +new Date(p.stop_at) > now) || null;
        const next = list.find((p) => +new Date(p.start_at) > now) || null;
        if (!cur && !next) continue;
        out[s.id] = { title: cur?.title || null, start: iso(cur?.start_at), stop: iso(cur?.stop_at), next_title: next?.title || null, next_start: iso(next?.start_at) };
      }
      return out;
    });
  });
  /** Guide des programmes (3.13.0) : programmes de 100 chaînes au plus sur une fenêtre de quelques heures */
  app.get('/epg/grid', { preHandler: clientAuth }, async (req, reply) => {
    const raw = String(req.query?.ids || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (raw.length > 100) return err(reply, 400, '100 chaînes maximum par appel');
    const content = await lineContent(req.line);
    const ids = [...new Set(raw.map((x) => toInt(x)).filter((x) => x && content.streams.includes(x)))];
    if (!ids.length) return {};
    const { from, hours } = guideWindow(req.query);
    return cacheGet(`cpc:epggrid:${from}:${hours}:${sha1(ids.slice().sort((a, b) => a - b).join(','))}`, 120, async () => {
      const streams = await many('SELECT id, epg_channel_id, epg_source_id, epg_lang FROM streams WHERE id = ANY($1) AND epg_channel_id IS NOT NULL', [ids]);
      if (!streams.length) return {};
      const progs = await many(`SELECT channel_id, source_id, lang, title, description, start_at, stop_at FROM epg_programmes WHERE channel_id = ANY($1) AND stop_at > $2 AND start_at < $3 ORDER BY start_at`, [[...new Set(streams.map((s) => s.epg_channel_id))], new Date(from), new Date(from + hours * 3600e3)]);
      const byChan = new Map();
      for (const p of progs) { if (!byChan.has(p.channel_id)) byChan.set(p.channel_id, []); byChan.get(p.channel_id).push(p); }
      const out = {};
      for (const s of streams) out[s.id] = epgFilter(byChan.get(s.epg_channel_id) || [], s).map((p) => ({ title: p.title || '', description: (p.description || '').slice(0, 600), start: iso(p.start_at), stop: iso(p.stop_at) }));
      return out;
    });
  });
  app.get('/epg/channel/:id', { preHandler: clientAuth }, async (req, reply) => {
    const id = toInt(req.params.id); if (!id) return err(reply, 400, 'Identifiant invalide');
    const hours = Math.min(Math.max(toInt(req.query?.hours, 1, 168) || 24, 1), 168);
    const content = await lineContent(req.line);
    if (!content.streams.includes(id)) return err(reply, 403, 'Chaîne hors de votre abonnement');
    const s = await one('SELECT id, epg_channel_id, epg_source_id, epg_lang FROM streams WHERE id=$1', [id]);
    if (!s?.epg_channel_id) return [];
    const rows = await many(`SELECT source_id, lang, title, description, start_at, stop_at FROM epg_programmes WHERE channel_id = $1 AND stop_at > now() - interval '2 hours' AND start_at < now() + ($2::int * interval '1 hour') ORDER BY start_at`, [s.epg_channel_id, hours]);
    return epgFilter(rows, s).map((p) => ({ title: p.title || '', description: p.description || '', start: iso(p.start_at), stop: iso(p.stop_at) }));
  });

  // ---------- Replay (3.16.0) : programmes passés ou en cours d'une chaîne, sur sa durée de catch-up ----------
  app.get('/replay/:id', { preHandler: clientAuth }, async (req, reply) => {
    const id = toInt(req.params.id); if (!id) return err(reply, 400, 'Identifiant invalide');
    const content = await lineContent(req.line);
    const s = await one('SELECT id, name, logo, epg_channel_id, epg_source_id, epg_lang, tv_archive_duration, tv_archive_hours, tv_archive_server_id FROM streams WHERE id=$1 AND enabled = true AND system_key IS NULL', [id]);
    const hours = archiveHours(s);
    const no = replayRefusal({ status: lineStatus(req.line), inBouquet: content.streams.includes(id), stream: s, hours });
    if (no) return err(reply, no.code, no.error);
    return cacheGet(`cpc:replay:${id}`, 120, async () => {
      const ranges = archiveRanges(await archiveTimes(s), Number(getSetting('archive_segment_seconds', 60)) || 60);
      const rows = s.epg_channel_id ? await many(`SELECT source_id, lang, title, description, category, start_at, stop_at FROM epg_programmes WHERE channel_id = $1 AND stop_at > now() - ($2::int * interval '1 hour') AND start_at < now() ORDER BY start_at`, [s.epg_channel_id, hours]) : [];
      const now = Date.now();
      return { id: s.id, name: s.name, logo: s.logo || null, hours, programmes: epgFilter(rows, s).map((p) => ({ title: p.title || '', description: (p.description || '').slice(0, 600), category: p.category || null, start: iso(p.start_at), stop: iso(p.stop_at), available: replayCovered(+new Date(p.start_at), +new Date(p.stop_at), ranges, now) })) };
    });
  });

  // ---------- Films / séries (paginés, SQL paramétré) ----------
  const SORTS = {
    movies: { added: 'm.added_at DESC NULLS LAST, m.id DESC', name: 'm.name ASC, m.id ASC', year: 'm.year DESC NULLS LAST, m.id DESC', rating: 'm.rating DESC NULLS LAST, m.id DESC' },
    series: { added: 'COALESCE(m.last_episode_at, m.updated_at) DESC NULLS LAST, m.id DESC', name: 'm.name ASC, m.id ASC', year: 'm.year DESC NULLS LAST, m.id DESC', rating: 'm.rating DESC NULLS LAST, m.id DESC' },
  };
  const listParams = (req) => ({
    page: Math.max(1, toInt(req.query?.page, 1, 100000) || 1),
    limit: Math.min(Math.max(toInt(req.query?.limit, 1, 200) || 60, 1), 200),
    q: String(req.query?.q || '').trim().slice(0, 100),
    category: toInt(req.query?.category) || null,
    sort: String(req.query?.sort || 'added'),
  });
  async function listVod(kind, line, p) {
    const content = await lineContent(line);
    const ids = kind === 'movies' ? content.movies : content.series;
    const sort = SORTS[kind][p.sort] || SORTS[kind].added;
    const empty = { rows: [], total: 0, page: p.page, limit: p.limit };
    if (!ids.length) return p.page === 1 && !p.q ? { ...empty, categories: [] } : empty;
    const params = [ids]; const where = ['m.enabled = true', 'm.id = ANY($1)'];
    if (p.q) { params.push(`%${likeEscape(p.q)}%`); where.push(`m.name ILIKE $${params.length} ESCAPE '\\'`); }
    if (p.category) { params.push(p.category); where.push(`(m.category_id = $${params.length} OR $${params.length} = ANY(m.category_ids))`); }
    params.push(p.limit, (p.page - 1) * p.limit);
    const cols = kind === 'movies'
      ? 'm.id, m.name, m.poster, m.year, m.rating, m.category_id, m.added_at, m.direct_source, m.source'
      : 'm.id, m.name, m.poster, m.year, m.rating, m.category_id, m.last_episode_at, (SELECT count(DISTINCT e.season) FROM episodes e WHERE e.series_id = m.id)::int AS seasons_count';
    const rows = await many(`SELECT ${cols}, count(*) OVER()::int AS total FROM ${kind} m WHERE ${where.join(' AND ')} ORDER BY ${sort} LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const total = rows[0]?.total || 0;
    const out = {
      rows: rows.map((m) => kind === 'movies'
        ? { id: m.id, name: m.name, poster: m.poster || null, year: m.year, rating: m.rating, category_id: m.category_id, added_at: iso(m.added_at), direct: !!(m.direct_source && isHttp(m.source)) }
        : { id: m.id, name: m.name, poster: m.poster || null, year: m.year, rating: m.rating, category_id: m.category_id, last_episode_at: iso(m.last_episode_at), seasons_count: m.seasons_count }),
      total, page: p.page, limit: p.limit,
    };
    if (p.page === 1 && !p.q) {
      out.categories = await cacheGet(`cpc:${kind}:cats:${contentKey(line)}`, 60, () => many(
        `SELECT c.id, c.name, count(*)::int AS count FROM categories c JOIN ${kind} m ON m.enabled = true AND m.id = ANY($1) AND (m.category_id = c.id OR c.id = ANY(m.category_ids))
         WHERE c.type = $2 GROUP BY c.id, c.name, c.sort_order ORDER BY c.sort_order, c.name`, [ids, kind === 'movies' ? 'movie' : 'series']));
    }
    return out;
  }
  app.get('/catalog/movies', { preHandler: clientAuth }, async (req) => listVod('movies', req.line, listParams(req)));
  app.get('/catalog/series', { preHandler: clientAuth }, async (req) => listVod('series', req.line, listParams(req)));

  app.get('/catalog/movies/:id', { preHandler: clientAuth }, async (req, reply) => {
    const id = toInt(req.params.id); if (!id) return err(reply, 400, 'Identifiant invalide');
    const content = await lineContent(req.line);
    if (!content.movies.includes(id)) return err(reply, 403, 'Film hors de votre abonnement');
    const m = await one('SELECT id, name, poster, backdrop, year, rating, plot, genre, director, cast_list, duration_secs, trailer, container, direct_source, source FROM movies WHERE id=$1 AND enabled=true', [id]);
    if (!m) return err(reply, 404, 'Film introuvable');
    return { id: m.id, name: m.name, poster: m.poster || null, backdrop: m.backdrop || null, year: m.year, rating: m.rating, plot: m.plot || '', genre: m.genre || '', director: m.director || '', cast_list: m.cast_list || '', duration_secs: m.duration_secs || null, trailer: m.trailer || '', container: m.container || 'mp4', direct: !!(m.direct_source && isHttp(m.source)) };
  });
  app.get('/catalog/series/:id', { preHandler: clientAuth }, async (req, reply) => {
    const id = toInt(req.params.id); if (!id) return err(reply, 400, 'Identifiant invalide');
    const content = await lineContent(req.line);
    if (!content.series.includes(id)) return err(reply, 403, 'Série hors de votre abonnement');
    const s = await one('SELECT id, name, poster, backdrop, year, rating, plot, genre, director, cast_list FROM series WHERE id=$1 AND enabled=true', [id]);
    if (!s) return err(reply, 404, 'Série introuvable');
    const eps = await many('SELECT id, season, episode, title, still, plot, duration_secs, air_date, rating, container, direct_source, source FROM episodes WHERE series_id=$1 ORDER BY season, episode', [id]);
    const seasons = new Map();
    for (const e of eps) {
      if (!seasons.has(e.season)) seasons.set(e.season, []);
      seasons.get(e.season).push({ id: e.id, season: e.season, episode: e.episode, title: e.title || `Épisode ${e.episode}`, still: e.still || null, plot: e.plot || '', duration_secs: e.duration_secs || null, air_date: e.air_date ? String(e.air_date).slice(0, 10) : null, rating: e.rating, container: e.container || 'mp4', direct: !!(e.direct_source && isHttp(e.source)) });
    }
    return { id: s.id, name: s.name, poster: s.poster || null, backdrop: s.backdrop || null, year: s.year, rating: s.rating, plot: s.plot || '', genre: s.genre || '', director: s.director || '', cast_list: s.cast_list || '', trailer: '', seasons: [...seasons.entries()].sort((a, b) => a[0] - b[0]).map(([season, episodes]) => ({ season, episodes })) };
  });

  // ---------- POST /play : décision du mode de lecture + jeton ----------
  // ---------- reprise de lecture (3.21.0) ----------
  // Position des films / épisodes gardée côté serveur, par line : elle suit le client d'un appareil à l'autre.
  // Une line ne lit et n'écrit que SES positions : le numéro de line vient toujours du jeton de connexion (req.line.id).
  const resumeOn = () => getSetting('client_resume_sync', false) === true;
  app.get('/progress', { preHandler: clientAuth }, async (req) => (resumeOn() ? continueFor(req.line.id, await lineContent(req.line)) : { enabled: false, items: [], positions: [] }));
  app.post('/progress', { preHandler: clientAuth, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!resumeOn()) return { ok: false };
    const p = cleanProgress(req.body); if (!p) return err(reply, 400, 'Position invalide');
    await saveProgress(req.line.id, p); // dans Redis ; écrit en base par lot (services/progress.js)
    return { ok: true };
  });
  app.delete('/progress/:kind/:id', { preHandler: clientAuth }, async (req, reply) => {
    const p = cleanProgress({ kind: req.params.kind, id: req.params.id, pos: 0 }); if (!p) return err(reply, 400, 'Titre invalide');
    await removeProgress(req.line.id, p.kind, p.id);
    return { ok: true };
  });
  // ---------- fin reprise de lecture ----------


  app.post('/play', { preHandler: clientAuth }, async (req, reply) => {
    const line = req.line; const b = req.body || {};
    const type = String(b.type || ''); const id = toInt(b.id);
    if (!PLAY_TYPES.includes(type) || !id) return err(reply, 400, 'Type ou identifiant invalide');
    const st = lineStatus(line);
    if (st !== 'Active') return err(reply, 403, st === 'Expired' ? 'Abonnement expiré' : 'Abonnement désactivé');
    const content = await lineContent(line);

    // Replay (3.16.0) : même archive et même playlist HLS que le replay des applications, avec un jeton de lecture à la place du mot de passe
    if (type === 'replay') {
      const s = await one('SELECT s.*, p.ffmpeg_args AS profile_args FROM streams s LEFT JOIN transcode_profiles p ON p.id = s.transcode_profile_id WHERE s.id=$1 AND s.enabled = true AND s.system_key IS NULL', [id]);
      const start = Date.parse(String(b.start || '')), stop = Date.parse(String(b.stop || ''));
      const no = replayRefusal({ status: st, inBouquet: content.streams.includes(id), stream: s, hours: archiveHours(s), start, stop });
      if (no) return err(reply, no.code, no.error);
      if (s.web_player === 'off') return err(reply, 415, 'Chaîne disponible uniquement depuis l\'application');
      const caps = normCaps(b.caps);
      if (String(getSetting('web_player_hevc_policy', 'require') || 'require') !== 'transcode' && !caps.hevc) return err(reply, 415, 'Votre navigateur ne prend pas en charge le décodage HEVC (x265). Utilisez votre application.');
      // archive enregistrée telle quelle : un son ou une image que le navigateur ne sait pas lire → refus clair plutôt qu'un écran noir ou muet
      const d = (s.tv_archive_quality || getSetting('archive_quality', 'off') || 'off') === 'off' ? sm.webDecisionFromRow(s) : null;
      if (d?.known && (!d.audio_copy || (!d.video_copy && !d.deinterlace))) return err(reply, 415, 'Replay de cette chaîne disponible uniquement depuis l\'application');
      const token = await issueToken(line, 'replay', id, req.headers['user-agent'], caps, null, { start: String(start), dur: String(Math.ceil((stop - start) / 1000)) });
      return { kind: 'hls', url: `/client/api/play/replay/${token}/index.m3u8`, token, expires_in: TOKEN_TTL, mime: MIME_M3U8, title: s.name, poster: s.logo || null, replay: { start: iso(start), stop: iso(stop) } };
    }

    if (type === 'live') {
      if (!content.streams.includes(id)) return err(reply, 403, 'Chaîne hors de votre abonnement');
      const s = await one('SELECT s.*, p.ffmpeg_args AS profile_args FROM streams s LEFT JOIN transcode_profiles p ON p.id = s.transcode_profile_id WHERE s.id=$1 AND s.enabled = true AND s.system_key IS NULL', [id]);
      if (!s) return err(reply, 404, 'Chaîne introuvable ou désactivée');
      const decision = sm.webDecisionFromRow(s);
      if (s.web_player === 'off') return err(reply, 415, 'Chaîne disponible uniquement depuis l\'application');
      if (!s.web_source && s.web_player !== 'on' && (decision?.deinterlace || await redis.exists(`web:unsupported:${id}`)) && getSetting('web_player_deinterlace', false) !== true) return err(reply, 415, 'Chaîne entrelacée (TNT / satellite) : non compatible avec le lecteur web pour le moment');
      const token = await issueToken(line, 'live', id, req.headers['user-agent']);
      return { kind: 'hls', url: `/client/api/play/live/${token}/index.m3u8`, token, expires_in: TOKEN_TTL, mime: MIME_M3U8, title: s.name, poster: s.logo || null, live: { web_transcode: !!s.web_source || !!decision?.transcode } };
    }

    const item = await loadItem({ type, id });
    if (!item) return err(reply, 404, type === 'movie' ? 'Film introuvable' : 'Épisode introuvable');
    if (!allowed(content, item)) return err(reply, 403, type === 'movie' ? 'Film hors de votre abonnement' : 'Série hors de votre abonnement');
    let title = item.name || '', poster = null;
    if (type === 'movie') { const m = await one('SELECT poster FROM movies WHERE id=$1', [id]); poster = m?.poster || null; }
    else { const s = await one('SELECT name, poster FROM series WHERE id=$1', [item.series_id]); const e = await one('SELECT season, episode FROM episodes WHERE id=$1', [id]); poster = s?.poster || null; title = `${s?.name || ''} S${String(e?.season ?? 1).padStart(2, '0')}E${String(e?.episode ?? 1).padStart(2, '0')}${item.name ? ' - ' + item.name : ''}`; }
    const caps = normCaps(b.caps);
    // politique HEVC « require » (défaut) : pas de réencodage — un navigateur sans décodeur HEVC est refusé
    const hevcRequire = String(getSetting('web_player_hevc_policy', 'require') || 'require') !== 'transcode';
    if (hevcRequire && !caps.hevc) return err(reply, 415, 'Votre navigateur ne prend pas en charge le décodage HEVC (x265). Utilisez Safari, Edge ou Chrome avec accélération matérielle, ou votre application.');
    // piste audio choisie (index du flux dans le fichier) : une piste autre que celle par défaut impose une session HLS (-map)
    const audioSel = Number.isInteger(Number(b.audio)) && b.audio !== null && b.audio !== '' ? Number(b.audio) : null;
    const token = await issueToken(line, type, id, req.headers['user-agent'], caps, audioSel);
    const srcForProbe = isHttp(item.source) ? await resolveRemoteUrl(item.source).catch(() => item.source) : item.source;
    const tinfo = await probeVodFile(srcForProbe).catch(() => null);
    const defaultAudio = (tinfo?.audios || []).find((a) => a.default) || (tinfo?.audios || [])[0] || null;
    const tracks = { audio: (tinfo?.audios || []).map((a) => ({ index: a.index, lang: a.lang, title: a.title, codec: a.codec, channels: a.channels, default: a === defaultAudio })), subs: (tinfo?.subs || []).filter((x) => x.text).map((x) => ({ index: x.index, lang: x.lang, title: x.title, forced: x.forced, default: x.default, url: `/client/api/play/sub/${token}/${x.index}.vtt` })) };
    const forceSession = audioSel != null && defaultAudio && audioSel !== defaultAudio.index && tracks.audio.some((a) => a.index === audioSel);
    const common = { token, expires_in: TOKEN_TTL, title, poster, tracks, audio: forceSession ? audioSel : (defaultAudio?.index ?? null) };
    if (forceSession) { countLaunch(line.id, type === 'movie' ? 'movie' : 'series', id).catch(() => {}); return { kind: 'hls', url: `/client/api/play/vod/${token}/index.m3u8?audio=${audioSel}`, mime: MIME_M3U8, ...common, vod: { seekable: true, duration_secs: tinfo?.duration || item.duration_secs || null }, via: 'session' }; }
    // direct source (URL externe) : le navigateur lit l'origine ; on compte le lancement
    if (item.direct_source && isHttp(item.source)) {
      countLaunch(line.id, type === 'movie' ? 'movie' : 'series', id).catch(() => {});
      const src = await resolveRemoteUrl(item.source);
      if (/\.m3u8(\?|$)/i.test(src)) return { kind: 'external', url: src, mime: MIME_M3U8, ...common, vod: { seekable: true, duration_secs: item.duration_secs || null } };
      // sonde de l'origine (cache 7 j) : audio AC3 / EAC3 / DTS ou conteneur MKV / AVI → session HLS (le navigateur n'aurait pas de son / pas d'image)
      const info = await probeVodFile(src);
      if (info && vodKindFor(info, caps) === 'hls') return { kind: 'hls', url: `/client/api/play/vod/${token}/index.m3u8`, mime: MIME_M3U8, ...common, vod: { seekable: true, duration_secs: info.duration || item.duration_secs || null }, via: 'session' };
      return { kind: 'external', url: src, mime: 'video/mp4', ...common, vod: { seekable: true, duration_secs: info?.duration || item.duration_secs || null } };
    }
    // source HTTP relayée (non direct) : servie via /play/file (proxy avec Range)
    if (isHttp(item.source)) {
      // sonde de l'origine (cache 7 j) : HEVC non décodable / AC3 / MKV → session HLS, sinon proxy direct avec Range
      const info = await probeVodFile(await resolveRemoteUrl(item.source)).catch(() => null);
      if (info && vodKindFor(info, caps) === 'hls') return { kind: 'hls', url: `/client/api/play/vod/${token}/index.m3u8`, mime: MIME_M3U8, ...common, vod: { seekable: true, duration_secs: info.duration || item.duration_secs || null }, via: 'session' };
      return { kind: 'file', url: `/client/api/play/file/${token}`, mime: 'video/mp4', ...common, vod: { seekable: true, duration_secs: info?.duration || item.duration_secs || null } };
    }
    // fichier local : sur ce serveur → sonde ffprobe (cache 7 j) ; sur un edge → décision par conteneur (l'edge sert le fichier)
    const { local } = await pickVodServer(item, req, line);
    let kind, duration = item.duration_secs || null;
    if (local) { const info = await probeVodFile(item.source); kind = vodKindFor(info, caps); if (info?.duration) duration = info.duration; if (!info) sysLog('vod', `Lecteur web : sonde impossible sur « ${path.basename(item.source)} » (${type} #${id})`, { level: 'warn' }); }
    else kind = vodKindByContainer(item.container, item.source);
    if (kind === 'file') return { kind: 'file', url: `/client/api/play/file/${token}`, mime: /\.mov$/i.test(item.source) ? 'video/quicktime' : 'video/mp4', ...common, vod: { seekable: true, duration_secs: duration } };
    return { kind: 'hls', url: `/client/api/play/vod/${token}/index.m3u8`, mime: MIME_M3U8, ...common, vod: { seekable: true, duration_secs: duration } };
  });
}

// ============================================================
//  Lecture par jeton — main ET edges
// ============================================================
export async function clientPlayRoutes(app) {
  // ---------- test de connexion : mesure (3.21.0) ----------
  // Servie par CHAQUE serveur de diffusion, avec le jeton remis au client connecté par le main (3 min, une mesure par serveur).
  // Données sans intérêt (aléatoires : non compressibles). Limites : 10 s et 25 Mo ; refus si ce serveur est proche de sa limite.
  const speedToken = async (t) => { if (!/^[a-f0-9]{32}$/.test(String(t || ''))) return null; const raw = await redis.get(`cp:speed:tok:${t}`); const v = raw ? JSON.parse(raw) : null; return v && v.servers.includes(config.serverId) ? v : null; };
  const SPEED_CHUNK = crypto.randomBytes(64 * 1024);
  app.get('/speedtest/:token/ping', async (req, reply) => {
    if (!(await speedToken(req.params.token))) return reply.code(403).send({ error: 'Jeton invalide' });
    if ((await redis.incr(`cp:speed:ping:${req.params.token}:${config.serverId}`)) > 8) return reply.code(429).send({ error: 'Trop de requêtes' });
    await redis.expire(`cp:speed:ping:${req.params.token}:${config.serverId}`, 180);
    return reply.header('Cache-Control', 'no-store').send({ ok: true });
  });
  app.get('/speedtest/:token/data', async (req, reply) => {
    if (!(await speedToken(req.params.token))) return reply.code(403).send({ error: 'Jeton invalide' });
    if (!(await redis.set(`cp:speed:used:${req.params.token}:${config.serverId}`, '1', 'EX', 180, 'NX'))) return reply.code(429).send({ error: 'Mesure déjà faite sur ce serveur' });
    // serveur déjà proche de sa limite (même seuil que le tableau de capacité) : pas de trafic de test en plus
    const me = (await onlineServers().catch(() => [])).find((s) => s.id === config.serverId);
    if (me && ['near', 'full'].includes(capacityState(me, { clients: me.clients, net_out_bps: me.net_out }, Number(getSetting('alerts_limit_pct', 85)) || 85).state)) return reply.code(503).send({ error: 'Serveur occupé', busy: true });
    reply.hijack(); const res = reply.raw; const t0 = Date.now(); let sentBytes = 0, closed = false;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'X-Accel-Buffering': 'no' });
    res.on('close', () => { closed = true; });
    const pump = () => {
      while (!closed) {
        if (sentBytes >= SPEED_MAX_BYTES || Date.now() - t0 >= SPEED_MAX_MS) return res.end();
        sentBytes += SPEED_CHUNK.length;
        if (!res.write(SPEED_CHUNK)) return res.once('drain', pump); // on attend le client : jamais de mémoire tampon qui gonfle
      }
    };
    pump();
  });
  // ---------- fin mesure ----------

  // Intro VOD (clip public, joué par le lecteur web avant un film / épisode) — supporte les requêtes Range
  app.get('/vod-intro.mp4', async (req, reply) => {
    const file = path.join(config.dataDir, 'intro', 'intro.mp4');
    let st; try { st = fs.statSync(file); } catch { return reply.code(404).send('Not found'); }
    reply.header('Content-Type', 'video/mp4').header('Accept-Ranges', 'bytes').header('Cache-Control', 'public, max-age=86400').header('Access-Control-Allow-Origin', '*');
    const range = req.headers.range;
    if (range) { const m = /bytes=(\d*)-(\d*)/.exec(range); if (m) { const start = m[1] ? Number(m[1]) : 0; const end = m[2] ? Number(m[2]) : st.size - 1; if (start <= end && end < st.size) { reply.code(206).header('Content-Range', `bytes ${start}-${end}/${st.size}`).header('Content-Length', end - start + 1); return reply.send(fs.createReadStream(file, { start, end })); } } }
    reply.header('Content-Length', st.size); return reply.send(fs.createReadStream(file));
  });

  // ---------- Live : HLS « variante web » ----------
  app.get('/play/live/:token/index.m3u8', async (req, reply) => {
    const g = await playGuard(req, reply, ['live']); if (!g) return;
    const { t, line, content } = g; const id = t.id;
    if (!content.streams.includes(id)) { await logRefusal(line, `chaîne #${id} hors bouquet`, req); return err(reply, 403, 'Chaîne hors de votre abonnement'); }
    const stream = await one('SELECT id, name, enabled, server_ids, on_demand, status, server_modes, web_source, web_player FROM streams WHERE id=$1', [id]);
    if (!stream || !stream.enabled) return err(reply, 404, 'Chaîne introuvable ou désactivée');
    if (stream.web_source && stream.web_player !== 'off') {
      // lien dédié au lecteur web (3.4) : lu à la demande par ce serveur, le flux principal n'est ni démarré ni modifié
      const conn = await touchConnection(line, req, { type: 'live', id, container: 'm3u8' });
      if (!conn.ok) { await logRefusal(line, conn.reason, req); return err(reply, 429, conn.reason); }
      try { await sm.ensureWebVariantSource(id, stream.web_source); } catch (e) { return unavailable(reply, 503, 3, `Chaîne indisponible : ${e.message}`, `#${id} lien lecteur web`); }
      const txt = await waitPlaylist(path.join(sm.webPath(id), 'index.m3u8'), 25000);
      if (!txt) { const log = readWebLog(id); return unavailable(reply, 503, 2, 'Playlist pas encore prête (le lien lecteur web démarre)', `#${id} lien lecteur web${log ? ' — ffmpeg : ' + log : ''}`); }
      return sendPlaylist(reply, rewritePlaylist(txt, 'web'));
    }
    const { server, local, offline } = await pickServer(stream, req, line);
    if (offline) return unavailable(reply, 503, 10, 'Chaîne indisponible (serveur hors ligne)', `#${id}`);
    if (!local) {
      // Flux diffusé par un edge. Par défaut (« relais par le main ») : le main lit le relais MPEG-TS interne de l'edge
      // (/internal/relay, disponible sur toutes les versions) et produit lui-même la variante web → aucun souci de CORS,
      // de HTTPS, de version d'edge. Option « direct » : redirection du navigateur vers l'edge (économise la bande passante du main).
      // Mode « auto » (défaut) : lecture directe sur l'edge quand c'est sûr (edge à la même version que le main, pas de contenu
      // mixte HTTPS→HTTP, edge joignable publiquement), sinon relais par le main. « direct » / « relay » forcent le comportement.
      const mode = String(getSetting('client_player_edge_mode', 'auto') || 'auto');
      const base = serverBaseUrl(server, req);
      const pageHttps = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
      const mixed = pageHttps && /^http:\/\//i.test(base);
      let direct = mode === 'direct' ? !mixed : false;
      if (mode === 'auto' && !mixed) {
        const st = await redis.hgetall(`server:${server.id}:stats`).catch(() => ({}));
        direct = !!st?.version && st.version === config.version && !(server.reach && !server.reach.ok);
        if (!direct && await redis.set(`slog:webplay:edge:${server.id}`, '1', 'EX', 600, 'NX').catch(() => null)) sysLog('stream', `Lecteur web : edge ${server.name || server.id} relayé par le main (version ${st?.version || '?'} ≠ ${config.version} ou injoignable) — il repassera en direct une fois à jour`, { level: 'info' });
      }
      if (direct) return reply.redirect(`${base}/client/api/play/live/${t.token}/index.m3u8`, 302);
      const conn = await touchConnection(line, req, { type: 'live', id, container: 'm3u8' });
      if (!conn.ok) { await logRefusal(line, conn.reason, req); return err(reply, 429, conn.reason); }
      const relayUrl = `http://${server.host}${server.http_port === 80 || !server.http_port ? '' : ':' + server.http_port}/internal/relay/${id}.ts?token=${sm.relayToken(id)}&from=${config.serverId}`;
      let st;
      try { st = await sm.ensureWebVariantRemote(id, relayUrl); } catch (e) { if (/entrelacée/.test(e.message)) return err(reply, 415, e.message); return unavailable(reply, 503, 3, `Chaîne indisponible : ${e.message}`, `#${id} relais edge`); }
      const txt = await waitPlaylist(path.join(sm.webPath(id), 'index.m3u8'), 25000);
      if (!txt) { const log = readWebLog(id); return unavailable(reply, 503, 2, `Playlist pas encore prête (relais de ${server.name || 'l\'edge'})`, `#${id} relais edge${log ? ' — ffmpeg : ' + log : ''}`); }
      return sendPlaylist(reply, rewritePlaylist(txt, 'web'));
    }
    const conn = await touchConnection(line, req, { type: 'live', id, container: 'm3u8' });
    if (!conn.ok) { await logRefusal(line, conn.reason, req); return err(reply, 429, conn.reason); }
    try { await sm.start(id); } catch (e) {
      if (await redis.set(`slog:start:${id}`, '1', 'EX', 60, 'NX')) sysLog('stream', `Impossible de démarrer #${id} "${stream.name}" (lecteur web) : ${e.message}`, { level: 'error', meta: { stream_id: id } });
      await endConnection(conn.connId).catch(() => {});
      return unavailable(reply, 503, 5, `Chaîne indisponible : ${e.message}`, `#${id}`);
    }
    let st;
    try { st = await sm.ensureWebVariant(id); } catch (e) { if (/entrelacée/.test(e.message)) return err(reply, 415, e.message); return unavailable(reply, 503, 3, `Chaîne indisponible : ${e.message}`, `#${id} variante`); }
    const variant = st?.mode === 'variant';
    const txt = await waitPlaylist(path.join(variant ? sm.webPath(id) : hlsDir(id), 'index.m3u8'), 25000);
    if (!txt) { const log = variant ? readWebLog(id) : ''; return unavailable(reply, 503, 2, 'Playlist pas encore prête (la variante web démarre)', `#${id} ${variant ? 'variante' : 'passthrough'}${log ? ' — ffmpeg : ' + log : ''}`); }
    return sendPlaylist(reply, rewritePlaylist(variant ? txt : await rewriteLivePlaylist(txt, id), variant ? 'web' : '.')); // pub en cours insérée en passthrough
  });
  // segments relayés depuis un edge HTTP (voir ci-dessus) : /play/live/<token>/p/<seg> ou /p/web/<seg>
  app.get('/play/live/:token/p/*', async (req, reply) => {
    const g = await playGuard(req, reply, ['live']); if (!g) return;
    const rest = String(req.params['*'] || ''); if (!/^(web\/)?seg_\d+\.ts$/.test(rest)) return err(reply, 404, 'Segment introuvable');
    const base = g.t.via; if (!base) return err(reply, 404, 'Relais inconnu');
    return proxyRemote(req, reply, `${base}/client/api/play/live/${g.t.token}/${rest}`);
  });
  /** Diagnostic (bouton « Diagnostic » du lecteur) : décision, état de la variante, ffprobe du dernier segment servi */
  app.get('/play/live/:token/diag', async (req, reply) => {
    const g = await playGuard(req, reply, ['live']); if (!g) return;
    const id = g.t.id; const out = { server_id: config.serverId, version: config.version, stream_id: id };
    try { out.variant = await sm.webVariantState(id); } catch (e) { out.variant_error = e.message; }
    const row = await one('SELECT name, sources_info, deinterlace_mode, custom_ffmpeg_args, transcode_profile_id, server_ids FROM streams WHERE id=$1', [id]);
    out.stream = row ? { name: row.name, deinterlace_mode: row.deinterlace_mode, server_ids: row.server_ids, profile: row.transcode_profile_id || null, source_video: row.sources_info?.[0]?.video || null, source_audio: row.sources_info?.[0]?.audio || null } : null;
    const dir = out.variant?.mode === 'variant' ? sm.webPath(id) : hlsDir(id);
    try { const segs = fs.readdirSync(dir).filter((f) => /^seg_\d+\.ts$/.test(f)).sort(); const last = segs.at(-2) || segs.at(-1); if (last) out.segment = { file: last, probe: await sm.probe(path.join(dir, last), { timeoutMs: 15000 }) }; } catch (e) { out.segment_error = e.message; }
    out.ffmpeg_log = readWebLog(id) || null;
    return out;
  });
  app.get('/play/vod/:token/diag', async (req, reply) => {
    const g = await vodGuard(req, reply); if (!g) return;
    const { t, item } = g; const out = { server_id: config.serverId, version: config.version, item: { id: item.id, container: item.container, direct_source: !!item.direct_source, source_kind: isHttp(item.source) ? 'http' : 'file', exists: !isHttp(item.source) && fs.existsSync(item.source) } };
    let resolved = null; if (isHttp(item.source)) resolved = await resolveRemoteUrl(item.source); // jamais renvoyé au client (lien de la source)
    out.caps = t.caps;
    try { out.probe = await probeVodFile(resolved || item.source); if (out.probe) { const { vodTranscodeArgs } = await import('../services/vodProbe.js'); out.transcode = vodTranscodeArgs(out.probe, t.caps).reason || 'copy'; } } catch (e) { out.probe_error = e.message; }
    try { out.session = await sm.vodSessionState(t.token); } catch (e) { out.session_error = e.message; }
    try { const d = (await currentVodDir(t.token)) || webVodDir(t.token); out.session_files = fs.readdirSync(d).slice(-5); out.ffmpeg_log = redactUrls(fs.readFileSync(path.join(d, 'ffmpeg.log'), 'utf8').trim().split('\n').filter((l) => l && !l.startsWith('====')).slice(-5).join(' | ')).slice(0, 600); } catch {}
    return out;
  });
  const liveSegment = (web) => async (req, reply) => {
    const seg = String(req.params.seg || '');
    const ad = !web && AD_SEG_RE.exec(seg);
    if (!ad && !SEG_RE.test(seg)) return err(reply, 404, 'Segment introuvable');
    const g = await playGuard(req, reply, ['live']); if (!g) return;
    const { t, line, content } = g; const id = t.id;
    if (!content.streams.includes(id)) return err(reply, 403, 'Chaîne hors de votre abonnement');
    const conn = await touchConnection(line, req, { type: 'live', id, container: 'm3u8' });
    if (!conn.ok) return err(reply, 429, conn.reason);
    if (web) await redis.set(sm.webLastKey(id), String(Date.now()), 'EX', 600).catch(() => {});
    if (ad) return sendSegment(req, reply, path.join(hlsDir(id), seg), `/__hls_internal/${id}/${seg}`); // segment de pub recalé (dossier HLS de la chaîne)
    return sendSegment(req, reply, path.join(web ? sm.webPath(id) : hlsDir(id), seg), `/__hls_internal/${id}/${web ? 'web/' : ''}${seg}`);
  };
  app.get('/play/live/:token/web/:seg', liveSegment(true));
  app.get('/play/live/:token/:seg', liveSegment(false));

  /** Garde VOD : jeton film / épisode + élément de la base + bouquet */
  async function vodGuard(req, reply) {
    const g = await playGuard(req, reply, ['movie', 'episode']); if (!g) return null;
    const item = await loadItem(g.t);
    if (!item) { err(reply, 404, 'Contenu introuvable'); return null; }
    if (!allowed(g.content, item)) { await logRefusal(g.line, `${item.type} #${item.id} hors bouquet`, req); err(reply, 403, 'Contenu hors de votre abonnement'); return null; }
    return { ...g, item, connType: item.type === 'movie' ? 'movie' : 'series' };
  }

  // ---------- Fichier avec Range (proxy pour une source HTTP relayée) ----------
  app.get('/play/file/:token', async (req, reply) => {
    const g = await vodGuard(req, reply); if (!g) return;
    const { t, line, item, connType } = g;
    if (item.direct_source && isHttp(item.source)) { countLaunch(line.id, connType, item.id).catch(() => {}); return reply.redirect(await resolveRemoteUrl(item.source), 302); }
    if (!isHttp(item.source)) {
      const { server, local } = await pickVodServer(item, req, line);
      if (!local) return reply.redirect(`${serverBaseUrl(server, req)}/client/api/play/file/${t.token}`, 302);
    }
    const conn = await touchConnection(line, req, { type: connType, id: item.id, container: item.container });
    if (!conn.ok) { await logRefusal(line, conn.reason, req); return err(reply, 429, conn.reason); }
    const hb = setInterval(() => redis.expire(`conn:${conn.connId}`, CONN_TTL).catch(() => {}), 10000);
    req.raw.on('close', () => clearInterval(hb));
    reply.header('Access-Control-Allow-Origin', '*');
    if (isHttp(item.source)) return proxyRemote(req, reply, item.source);
    return serveLocalFile(req, reply, item.source, item.container);
  });

  // ---------- VOD HLS : session FFmpeg à la demande ----------
  app.get('/play/vod/:token/index.m3u8', async (req, reply) => {
    const g = await vodGuard(req, reply); if (!g) return;
    const { t, line, connType } = g; let item = g.item;
    const remote = isHttp(item.source);
    const start = Math.max(0, toInt(req.query?.start, 0, 10 * 86400) || 0);
    if (!remote) {
      const { server, local } = await pickVodServer(item, req, line);
      if (!local) { const qp = []; if (start) qp.push(`start=${start}`); if (req.query?.audio !== undefined && req.query.audio !== '') qp.push(`audio=${Number(req.query.audio)}`); return reply.redirect(`${serverBaseUrl(server, req)}/client/api/play/vod/${t.token}/index.m3u8${qp.length ? '?' + qp.join('&') : ''}`, 302); }
      if (!fs.existsSync(item.source)) return err(reply, 404, 'Fichier introuvable');
    } else item = { ...item, source: await resolveRemoteUrl(item.source) };
    const conn = await touchConnection(line, req, { type: connType, id: item.id, container: item.container });
    if (!conn.ok) { await logRefusal(line, conn.reason, req); return err(reply, 429, conn.reason); }
    const info = await probeVodFile(item.source);
    const safeStart = info?.duration && start > info.duration - 5 ? Math.max(0, info.duration - 5) : start;
    let st;
    const audioQ = req.query?.audio !== undefined && req.query.audio !== '' && Number.isInteger(Number(req.query.audio)) ? Number(req.query.audio) : t.audio;
    try { st = await sm.ensureVodSession(t.token, item.source, { start: safeStart, info, connId: conn.connId, caps: t.caps, audio: audioQ }); }
    catch (e) { sysLog('vod', `Lecteur web : session VOD impossible (${path.basename(item.source)}) : ${e.message}`, { level: 'error' }); return reply.code(503).header('Retry-After', '3').send({ error: 'Lecture indisponible' }); }
    const txt = await waitPlaylist(path.join(st?.dir || (await currentVodDir(t.token)) || webVodDir(t.token), 'index.m3u8'), 20000);
    if (!txt) return reply.code(503).header('Retry-After', '2').send({ error: 'Playlist pas encore prête' });
    await sm.touchVodSession(t.token, conn.connId);
    // position réelle du début de la session (image clé ≤ start demandé) : le lecteur cale sa chronologie dessus et se positionne localement
    const tagged = rewritePlaylist(txt, '.').replace(/^#EXTM3U\r?\n/, `#EXTM3U\n#EXT-X-PANEL-START:${Number(st?.start) || 0}\n`);
    return sendPlaylist(reply, tagged);
  });
  /** Battement du lecteur (toutes les 30 s, même en pause) : garde la session FFmpeg et le jeton vivants — sans ça, 90 s de pause
   *  suffisaient à faire supprimer la session, d'où « erreur de lecture » à la reprise. */
  app.get('/play/vod/:token/keepalive', async (req, reply) => {
    const g = await vodGuard(req, reply); if (!g) return;
    await sm.touchVodSession(g.t.token, null);
    return { ok: true };
  });
  // ---------- Replay (3.16.0) : playlist HLS des fichiers minute de l'archive + fichiers, servis par le serveur qui enregistre ----------
  const segMs = () => (Number(getSetting('archive_segment_seconds', 60)) || 60) * 1000;
  const replayGuard = async (req, reply) => {
    const g = await playGuard(req, reply, ['replay']); if (!g) return null;
    if (!g.t.start || !g.t.dur) { err(reply, 403, 'Jeton de lecture invalide ou expiré'); return null; }
    if (!g.content.streams.includes(g.t.id)) { await logRefusal(g.line, `replay chaîne #${g.t.id} hors bouquet`, req); err(reply, 403, 'Chaîne hors de votre abonnement'); return null; }
    return g;
  };
  const archiveServer = async (sid) => (await onlineServers().catch(() => [])).find((s) => Number(s.id) === Number(sid) && s.enabled !== false) || await one('SELECT * FROM servers WHERE id=$1 AND enabled=true', [sid]);
  app.get('/play/replay/:token/index.m3u8', async (req, reply) => {
    const g = await replayGuard(req, reply); if (!g) return;
    const { t, line } = g; const id = t.id;
    const stream = await one('SELECT id, tv_archive_duration, tv_archive_hours, tv_archive_server_id FROM streams WHERE id=$1 AND enabled = true', [id]);
    if (!stream || !archiveHours(stream)) return err(reply, 404, 'Replay indisponible pour cette chaîne');
    const elsewhere = async (sid, again) => { const srv = await archiveServer(sid); return srv ? `${serverBaseUrl(srv, req)}/client/api/play/replay/${t.token}/index.m3u8${again ? '?_r=1' : ''}` : null; };
    // archive enregistrée sur un serveur précis : on y redirige
    if (stream.tv_archive_server_id && Number(stream.tv_archive_server_id) !== config.serverId) { const to = await elsewhere(stream.tv_archive_server_id, false); if (to) return reply.redirect(to, 302); }
    let files = [];
    try { files = (await fs.promises.readdir(sm.archivePath(id))).filter((f) => /^\d+\.ts$/.test(f)).map((f) => ({ t: Number(f.slice(0, -3)) * 1000 })).sort((a, b) => a.t - b.t); } catch {}
    const chosen = chooseSegments(files, t.start, t.start + t.dur * 1000, segMs());
    if (!chosen.length && !stream.tv_archive_server_id && !req.query?._r) {
      // pas d'archive ici : la chaîne (et son archive) est peut-être sur un autre serveur — on y redirige une fois
      const others = (await sm.runningServers(id).catch(() => [])).filter((x) => Number(x) !== config.serverId);
      if (others.length) { const to = await elsewhere(others[0], true); if (to) return reply.redirect(to, 302); }
    }
    if (!chosen.length) return err(reply, 404, 'Enregistrement indisponible pour cette période');
    const conn = await touchConnection(line, req, { type: 'timeshift', id, container: 'm3u8' });
    if (!conn.ok) { await logRefusal(line, conn.reason, req); return err(reply, 429, conn.reason); }
    return sendPlaylist(reply, replayPlaylist(chosen, segMs(), t.start, (x) => `${x.t / 1000}.ts`));
  });
  app.get('/play/replay/:token/:seg', async (req, reply) => {
    const m = /^(\d{9,11})\.ts$/.exec(String(req.params.seg || '')); if (!m) return err(reply, 404, 'Segment introuvable');
    const g = await replayGuard(req, reply); if (!g) return;
    // le jeton ne donne accès qu'à la période demandée
    const at = Number(m[1]) * 1000; if (!(at + segMs() > g.t.start && at < g.t.start + g.t.dur * 1000)) return err(reply, 403, 'Segment hors de la période demandée');
    const file = path.join(sm.archivePath(g.t.id), `${m[1]}.ts`); let st = null; try { st = fs.statSync(file); } catch {}
    if (!st?.isFile()) return err(reply, 404, 'Enregistrement expiré');
    const conn = await touchConnection(g.line, req, { type: 'timeshift', id: g.t.id, container: 'm3u8' });
    if (!conn.ok) return err(reply, 429, conn.reason);
    reply.header('Content-Type', MIME_TS).header('Content-Length', String(st.size)).header('Cache-Control', 'private, max-age=3600').header('Access-Control-Allow-Origin', '*');
    return reply.send(fs.createReadStream(file));
  });
  // ---------- Sous-titres texte extraits en WebVTT (cache disque par fichier + piste) ----------
  // L'extraction lit TOUT le fichier (les sous-titres sont entrelacés) : plusieurs minutes sur un gros MKV distant → lancée en
  // arrière-plan ; le lecteur interroge /play/sub/<token>/<idx>.json (pending / ready / error) puis charge le .vtt.
  const subJobs = new Map(); // out -> { startedAt, error } (extractions lancées par CE worker)
  // 3.16.0 — état partagé (Redis) entre les workers de ce serveur. Avant, chaque worker lançait son propre FFmpeg sur le même fichier
  // et ne voyait pas l'échec des autres : une extraction impossible restait « en préparation » sans fin.
  const subKey = (out) => `websub:${config.serverId}:${path.basename(out, '.vtt')}`;
  const subPaths = async (req, reply, g, idx) => {
    let src = g.item.source;
    if (isHttp(src)) src = await resolveRemoteUrl(src);
    else if (!fs.existsSync(src)) { const { server, local } = await pickVodServer(g.item, req, g.line); if (!local) return { redirect: `${serverBaseUrl(server, req)}/client/api/play/sub/${g.t.token}/${idx}` }; return { error: 'Fichier introuvable' }; }
    const dir = path.join(config.dataDir, 'subcache'); fs.mkdirSync(dir, { recursive: true });
    return { src, out: path.join(dir, `${crypto.createHash('sha1').update(`${src}#${idx}`).digest('hex').slice(0, 32)}.vtt`) };
  };
  const startSubJob = async (src, idx, out) => {
    if (fs.existsSync(out) || subJobs.has(out)) return;
    if (!(await redis.set(subKey(out), 'pending', 'EX', 31 * 60, 'NX').catch(() => 'OK'))) return; // déjà lancée par un autre worker
    const job = { startedAt: Date.now(), error: null }; subJobs.set(out, job);
    const tmp = `${out}.${process.pid}.tmp`;
    execFile(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...(isHttp(src) ? ['-user_agent', 'NetCast-WebVod', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5'] : []), '-i', src, '-map', `0:${idx}`, '-c:s', 'webvtt', '-f', 'webvtt', tmp], { timeout: 30 * 60000, maxBuffer: 4 * 1024 * 1024 }, (e, so, se) => {
      if (e) { job.error = (se || e.message).trim().slice(-200) || 'extraction impossible'; try { fs.unlinkSync(tmp); } catch {} sysLog('vod', `Lecteur web : sous-titres piste ${idx} impossibles (${path.basename(src)}) : ${job.error}`, { level: 'warn' }); subJobs.delete(out); redis.set(subKey(out), 'error', 'EX', 600).catch(() => {}); return; }
      try { fs.renameSync(tmp, out); redis.del(subKey(out)).catch(() => {}); } catch { redis.set(subKey(out), 'error', 'EX', 600).catch(() => {}); }
      subJobs.delete(out);
    });
  };
  app.get('/play/sub/:token/:file', async (req, reply) => {
    const m = /^(\d{1,3})\.(vtt|json)$/.exec(String(req.params.file || '')); if (!m) return err(reply, 404, 'Piste introuvable');
    const g = await vodGuard(req, reply); if (!g) return;
    const idx = Number(m[1]); const p = await subPaths(req, reply, g, `${idx}.${m[2]}`);
    if (p.redirect) return reply.redirect(p.redirect, 302); if (p.error) return err(reply, 404, p.error);
    let state = fs.existsSync(p.out) ? 'ready' : await redis.get(subKey(p.out)).catch(() => null);
    if (!state) { await startSubJob(p.src, idx, p.out); state = 'pending'; }
    if (m[2] === 'json') return { status: state, error: state === 'error' ? 'Sous-titres indisponibles' : null, url: `/client/api/play/sub/${g.t.token}/${idx}.vtt` };
    if (state !== 'ready') return reply.code(state === 'error' ? 415 : 202).header('Retry-After', '5').send({ error: state === 'error' ? 'Sous-titres indisponibles' : 'Sous-titres en préparation' });
    reply.header('Content-Type', 'text/vtt; charset=utf-8').header('Cache-Control', 'private, max-age=3600').header('Access-Control-Allow-Origin', '*');
    return reply.send(fs.createReadStream(p.out));
  });
  app.get('/play/vod/:token/:seg', async (req, reply) => {
    const seg = String(req.params.seg || '');
    if (!SEG_RE.test(seg)) return err(reply, 404, 'Segment introuvable');
    const g = await vodGuard(req, reply); if (!g) return;
    const { t, line, item, connType } = g;
    const conn = await touchConnection(line, req, { type: connType, id: item.id, container: item.container });
    if (!conn.ok) return err(reply, 429, conn.reason);
    await sm.touchVodSession(t.token, conn.connId);
    const dir = (await currentVodDir(t.token)) || webVodDir(t.token);
    return sendSegment(req, reply, path.join(dir, seg), null);
  });
}

export default clientPlayRoutes;
