// ============================================================
//  Lecture : /live/:u/:p/:id.(m3u8|ts)  /hls/:u/:p/:id/:seg  /movie/...  /series/...  /internal/relay/:id.ts
//  - validation de la line, quota de connexions, serveur forcé, load balancing (302 vers l'edge)
//  - HLS servi via X-Accel-Redirect (Nginx) quand disponible, sinon par Node
//  - relais MPEG-TS continu PROGRESSIF : suit le segment en cours d'écriture (démarrage < 1 s)
//  - relais interne entre serveurs (serveur maître)
// ============================================================
import fs from 'node:fs';
import { Transform } from 'node:stream';
import { resolveRemoteUrl } from '../lib/remoteUrl.js';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import net from 'node:net';
import { request as undiciRequest } from 'undici';
import { config } from '../config.js';
import { one } from '../db/pool.js';
import { redis, CONN_TTL, ttlCache } from '../lib/redis.js';
import { findLine, checkLineAccess, globalBlock, relayBlocked, resolveOutput, serverOutput, lineIsFull, showRefusalVideo, touchConnection, endConnection, lineContent, lineAuthFailed, lineStatus, touchLastAccess } from '../services/lineAuth.js';
import * as sm from '../services/streamManager.js';
import { pickServer, pickVodServer, serverBaseUrl, onlineServers } from '../services/loadBalancer.js';
import { countLaunch } from '../services/watchStats.js';
import { sysLog } from '../lib/logger.js';
import { getSetting } from '../lib/settings.js';
import { offairStreamId, isOffairStream, isExpiringSoon, expiringTsPath } from '../services/offair.js';
import { rewriteLivePlaylist, adPlaying, adTsPath, tsResumeSegment } from '../services/ads.js';
import { abrFile, masterPlaylist } from '../services/abr.js';
import { RetimeTs, firstPts, retimePacket, probeTs, lastPtsAsync } from '../lib/tsRetime.js';

const hlsDir = (id) => path.join(config.hlsDir, String(id));
// ---- Segments HLS live : lissage du débit sortant ----
// Sans lissage, tous les spectateurs d'une même chaîne téléchargent le nouveau segment au même instant à pleine vitesse :
// pics à 2× la moyenne puis creux (nload en dents de scie). On plafonne chaque téléchargement à N × le débit du flux
// (réglage hls_pacing_factor, 2 par défaut) : un segment de 6 s est reçu en ~3 s, le lecteur garde ses 2-3 segments d'avance,
// et la sortie devient quasi constante. Nginx : X-Accel-Limit-Rate ; Node seul : transform à débit limité.
const rateCache = new Map(); // id -> { kbps, at }
async function streamKbps(id) {
  const c = rateCache.get(id); if (c && Date.now() - c.at < 30000) return c.kbps;
  const r = await one('SELECT bitrate_kbps FROM streams WHERE id=$1', [id]).catch(() => null);
  const kbps = Number(r?.bitrate_kbps) || 0; rateCache.set(id, { kbps, at: Date.now() }); return kbps;
}
/** Débit cible (octets/s) pour un segment : max(débit du flux, taille / durée) × facteur, plancher 300 ko/s */
async function segmentRate(id, file) {
  if (getSetting('hls_pacing', true) === false) return 0;
  const factor = Math.max(1.2, Number(getSetting('hls_pacing_factor', 2)) || 2);
  const segDur = Number(getSetting('hls_segment_duration', 6)) || 6;
  let size = 0; try { size = fs.statSync(file).size; } catch {}
  const fromFile = size / segDur, fromStream = (await streamKbps(id)) * 125;
  return Math.max(300_000, Math.round(Math.max(fromFile, fromStream) * factor));
}
class Throttle extends Transform {
  constructor(bytesPerSec) { super({ highWaterMark: 64 * 1024 }); this.rate = bytesPerSec; this.t0 = Date.now(); this.sent = 0; }
  _transform(chunk, enc, cb) {
    this.sent += chunk.length;
    const ahead = this.sent / this.rate * 1000 - (Date.now() - this.t0); // ms d'avance sur le débit cible
    if (ahead > 20) setTimeout(() => cb(null, chunk), ahead); else cb(null, chunk);
  }
}
async function sendHlsSegment(req, reply, id, seg) {
  seg = seg.replace(/^(q\d+)_/, '$1/'); // qualité adaptative : q2_seg_00012.ts → q2/seg_00012.ts
  const file = path.join(hlsDir(id), seg);
  if (!fs.existsSync(file)) return reply.code(404).send('Segment not found');
  reply.header('Content-Type', MIME.ts).header('Cache-Control', 'no-cache').header('Access-Control-Allow-Origin', '*');
  const rate = await segmentRate(id, file);
  if (req.headers['x-nginx-accel'] === '1') { if (rate) reply.header('X-Accel-Limit-Rate', String(rate)); return reply.header('X-Accel-Redirect', `/__hls_internal/${id}/${seg}`).send(); }
  const rs = fs.createReadStream(file);
  return reply.send(rate ? rs.pipe(new Throttle(rate)) : rs);
}

const MIME = { ts: 'video/mp2t', m3u8: 'application/vnd.apple.mpegurl', mp4: 'video/mp4', mkv: 'video/x-matroska', avi: 'video/x-msvideo', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/mp4' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function authLine(req, reply, { type, id }) {
  const { username, password } = req.params;
  const line = await findLine(username, password);
  if (!line) { await lineAuthFailed(req, username); reply.code(401).send('Unauthorized'); return null; }
  if (line.token_mode && !req.playToken) { reply.code(403).send('Token required: use /play/token.php'); return null; }
  const access = await checkLineAccess(line, req);
  if (!access.ok) { reply.code(403).send(access.reason); return null; }
  const content = await lineContent(line);
  const set = type === 'live' ? content.streams : type === 'movie' ? content.movies : content.series;
  if (!set.includes(Number(id))) { reply.code(403).send('Not in bouquet'); return null; }
  return line;
}

/** Lit la playlist HLS depuis le cache du veilleur partagé (invalidé à chaque nouveau segment).
 *  Évite un existsSync + readFileSync × N viewers par requête m3u8 (éliminer le syscall principal
 *  qui causait 34 % de CPU système sur l'edge à 500 viewers). */
function readPlaylist(id) {
  const w = watchers.get(id);
  if (w && w.playlist && w.playlistSeg === w.seg) return w.playlist; // cache chaud
  const f = path.join(hlsDir(id), 'index.m3u8');
  let txt = null;
  try { txt = fs.readFileSync(f, 'utf8'); } catch { return null; }
  if (!txt.includes('.ts')) return null;
  if (w) { w.playlist = txt; w.playlistSeg = w.seg; } // mise en cache
  return txt;
}
/** Qualité adaptative : qualités prêtes d'un flux sur ce serveur (cache 5 s : appelé à chaque demande de playlist) ; null = flux à qualité unique */
const abrCache = new Map();
function abrReady(id) {
  const c = abrCache.get(id); if (c && Date.now() - c.at < 5000) return c.v;
  let v = null;
  try {
    const { renditions } = JSON.parse(fs.readFileSync(abrFile(hlsDir(id)), 'utf8'));
    const ok = renditions.filter((r) => r.q === 0 || (() => { try { return fs.readFileSync(path.join(hlsDir(id), `q${r.q}`, 'index.m3u8'), 'utf8').includes('.ts'); } catch { return false; } })());
    if (ok.length >= 2) v = ok;
  } catch { /* pas d'adaptatif */ }
  abrCache.set(id, { at: Date.now(), v }); if (abrCache.size > 5000) abrCache.clear();
  return v;
}
// fiche du flux gardée 5 s en mémoire (lue en base à chaque ouverture de chaîne et à chaque playlist HLS)
const streamRow = ttlCache((id) => one('SELECT id, name, enabled, server_ids, on_demand, status, server_modes FROM streams WHERE id=$1', [id]), 5000);
const tsOpen = new Map(); // connId → nombre de relais TS ouverts dans ce processus
/** Attend que la playlist HLS existe (max ~15 s) */
async function waitPlaylist(id, maxMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const txt = readPlaylist(id);
    if (txt) return txt;
    await sleep(200);
  }
  return null;
}

/** Journal des refus / échecs de lecture (dédoublonné 1 min par line+motif) */
async function logPlayback(line, reason, req, extra = '') {
  const key = `plog:${line?.id || req.ip}:${reason}`;
  if (await redis.set(key, '1', 'EX', 60, 'NX')) sysLog('playback', `${line ? `Line ${line.username}` : `IP ${req.ip}`} : ${reason}${extra ? ' — ' + extra : ''} (${req.ip}, ${(req.headers['user-agent'] || '').slice(0, 60)})`, { level: 'warn', meta: { line_id: line?.id, ip: req.ip, ua: req.headers['user-agent'] } });
}

export default async function playbackRoutes(app) {
  // ---------- LIVE ----------
  const liveHandler = async (req, reply) => {
    const m = /^(\d+)\.(m3u8|ts)$/.exec(req.params.file || '');
    if (!m) return reply.code(404).send('Not found');
    const id = Number(m[1]); let ext = m[2];
    const { username, password } = req.params;
    const line = await findLine(username, password);
    if (!line) { await lineAuthFailed(req, username); await logPlayback(null, 'identifiants invalides', req, username); return reply.code(401).send('Unauthorized'); }
    // restreamers : toujours du MPEG-TS continu, même si leur playlist demande du .m3u8 (flux stable, une seule connexion, préchargement restreamer)
    if (line.is_restreamer && ext === 'm3u8' && getSetting('restreamer_force_ts', true) !== false) ext = 'ts';
    // Line en mode jetons (restreamer) : seuls les liens /play/<token>/ sont acceptés
    if (line.token_mode && !req.playToken) { await logPlayback(line, 'lien direct refusé (mode jetons)', req); return reply.code(403).send('Token required: use /play/token.php'); }
    return playLive(req, reply, line, id, ext);
  };

  /** Lecture live d'une line authentifiée (utilisé par /live/… et par /play/<token>/…) */
  async function playLive(req, reply, line, id, ext) {
    // vidéo de substitution (off-air) : sert le flux système à la place, sans compter de connexion supplémentaire
    const substitute = async (key, code, reason) => {
      await logPlayback(line, reason, req);
      const sid = offairStreamId(key);
      if (!sid) return reply.code(code).send(reason);
      return serveLive(req, reply, sid, ext, { line, conn: null, keepAlive: false });
    };
    const refuseFull = () => (showRefusalVideo(line) ? substitute('2ndip', 429, 'Max connections reached') : logPlayback(line, 'Max connections reached', req).then(() => reply.code(429).header('retry-after', '30').send('Max connections reached')));

    const st = lineStatus(line);
    if (st === 'Expired') return substitute('expired', 403, 'Line expirée');
    if (st === 'Disabled') return substitute('banned', 403, 'Line désactivée');
    const access = await checkLineAccess(line, req);
    if (!access.ok) { await logPlayback(line, access.reason, req); return reply.code(403).send(access.reason); }
    // 3.13.3 — format non autorisé sur la line : au lieu d'un refus, la chaîne part dans le format autorisé.
    // .m3u8 demandé, .ts imposé : le flux continu est servi à la même adresse (comme pour les restreamers).
    // .ts demandé, .m3u8 imposé : redirection vers la playlist (un lecteur ne peut pas recevoir une playlist à la place d'un flux sans le savoir).
    const out = line.is_restreamer && getSetting('restreamer_force_ts', true) !== false ? ext : resolveOutput(line, ext); // restreamer : .ts déjà imposé plus haut
    if (!out) { await logPlayback(line, `format ${ext} non autorisé`, req); return reply.code(403).send('Output not allowed'); }
    if (out !== ext && out === 'm3u8') return reply.redirect(req.raw.url.replace(/\.ts(?=\?|$)/, '.m3u8'));
    ext = out;
    // line pleine : refus ici, avant les requêtes en base et la redirection vers un edge (sinon chaque tentative fait travailler deux serveurs)
    if (await lineIsFull(line, req)) return refuseFull();
    const content = await lineContent(line);
    if (!content.streams.includes(id)) { if (getSetting('log_out_of_bouquet', true) !== false) await logPlayback(line, `stream #${id} hors bouquet`, req); return reply.code(403).send('Not in bouquet'); }

    const stream = await streamRow(id);
    if (!stream || !stream.enabled) return substitute('down', 404, `stream #${id} introuvable ou désactivé`);

    const { server, local, offline } = await pickServer(stream, req, line);
    if (offline) { await logPlayback(line, `stream #${id} : serveur(s) imposé(s) hors ligne`, req); return substitute('down', 503, `stream #${id} : serveur(s) hors ligne`); }
    const qs = /^\d$/.test(String(req.query?.q ?? '')) ? `?q=${req.query.q}` : ''; // qualité demandée : conservée dans la redirection
    // 3.20.0 — format de sortie imposé par le serveur choisi (fiche du serveur) : le lecteur reçoit ce format, même s'il en a demandé un autre.
    // La restriction de la line (plus haut) passe avant, et un restreamer reste en .ts.
    const fo = serverOutput(line, server, ext, !!line.is_restreamer && getSetting('restreamer_force_ts', true) !== false);
    if (!local) return reply.redirect(req.playToken ? `${serverBaseUrl(server, req)}/play/${req.playToken.token}/${id}.${fo}${qs}` : `${serverBaseUrl(server, req)}/live/${line.username}/${line.password}/${id}.${fo}${qs}`, 302);
    // même conversion que pour une line limitée à un format (3.13.3) : .ts → playlist par redirection ; .m3u8 → flux continu à la même adresse
    if (fo !== ext && fo === 'm3u8') return reply.redirect(req.raw.url.replace(/\.ts(?=\?|$)/, '.m3u8'));
    ext = fo;

    // flux continu : toujours vérifié dans Redis (le cache local de 10 s laissait repartir sans fiche une chaîne quittée puis rouverte aussitôt)
    const conn = await touchConnection(line, req, { type: 'live', id, container: ext }, { force: ext === 'ts', fullChecked: true });
    if (!conn.ok) return conn.full ? refuseFull() : substitute('2ndip', 429, conn.reason);

    try { await sm.start(id); } catch (e) {
      if (await redis.set(`slog:start:${id}`, '1', 'EX', 60, 'NX')) sysLog('stream', `Impossible de démarrer #${id} "${stream.name}" : ${e.message}`, { level: 'error', meta: { stream_id: id } });
      await endConnection(conn.connId);
      return substitute('down', 503, `stream #${id} indisponible`);
    }
    const prepend = ext === 'ts' && isExpiringSoon(line) && fs.existsSync(expiringTsPath()) ? expiringTsPath() : null;
    if (req.playToken) await bindToken(req.playToken, conn.connId);
    return serveLive(req, reply, id, ext, { line, conn, prepend });
  }
  app.get('/live/:username/:password/:file', liveHandler);
  app.get('/:username/:password/:file', liveHandler);

  /** Sert un flux (déjà autorisé) en HLS ou TS. */
  async function serveLive(req, reply, id, ext, { line, conn, prepend = null }) {
    try { await sm.start(id); } catch (e) { return reply.code(503).header('Retry-After', '3').send('Stream unavailable'); }
    if (ext === 'm3u8') {
      const proto = req.headers['x-forwarded-proto'] || 'http';
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      // Qualité adaptative : sans ?q=, le lecteur reçoit la playlist maîtresse (une entrée par qualité) ; avec ?q=n, la playlist de cette qualité
      const q = /^\d$/.test(String(req.query?.q ?? '')) ? Number(req.query.q) : null;
      let raw = await waitPlaylist(id);
      if (!raw) return reply.code(503).header('Retry-After', '2').send('Playlist not ready');
      if (q === null && req.query?.abr !== '0') {
        const rend = abrReady(id);
        if (rend) return reply.header('Content-Type', MIME.m3u8).header('Cache-Control', 'no-cache, no-store').header('Access-Control-Allow-Origin', '*')
          .send(masterPlaylist(rend, (n) => (req.playToken ? `${proto}://${host}/play/${req.playToken.token}/${id}.m3u8?q=${n}` : `${proto}://${host}/live/${line.username}/${line.password}/${id}.m3u8?q=${n}`)));
      }
      const sub = q > 0 ? `q${q}_` : '';
      if (q > 0) { try { raw = fs.readFileSync(path.join(hlsDir(id), `q${q}`, 'index.m3u8'), 'utf8'); } catch { return reply.code(404).send('Quality not available'); } }
      const txt = q > 0 ? raw : await rewriteLivePlaylist(raw, id); // pub en cours : segments remplacés (EXT-X-DISCONTINUITY)
      const legacy = getSetting('hls_legacy_compat', true);
      const rewritten = txt.split('\n')
        .filter((l) => !(legacy && l.startsWith('#EXT-X-INDEPENDENT-SEGMENTS')))
        .map((l) => (legacy && l.startsWith('#EXT-X-VERSION') ? '#EXT-X-VERSION:3' : l && !l.startsWith('#') ? (req.playToken ? `${proto}://${host}/play/${req.playToken.token}/hls/${id}/${sub}${l.trim()}` : `${proto}://${host}/hls/${line.username}/${line.password}/${id}/${sub}${l.trim()}`) : l))
        .join('\n');
      return reply.header('Content-Type', MIME.m3u8).header('Cache-Control', 'no-cache, no-store').header('Access-Control-Allow-Origin', '*').send(rewritten);
    }
    if (conn) tsOpen.set(conn.connId, (tsOpen.get(conn.connId) || 0) + 1);
    return tsRelay(req, reply, id, {
      prepend, line,
      onTick: async () => {
        if (!conn) return true;
        // un seul aller-retour Redis par tick (sur un edge, Redis est distant : 10–30 ms par commande)
        const pipe = redis.pipeline().expire(`conn:${conn.connId}`, CONN_TTL).exists(`line:kick:${line.id}`).exists(`kick:conn:${conn.connId}`);
        if (req.playToken) pipe.exists(`ptok:${req.playToken.token}`).expire(`ptok:${req.playToken.token}`, CONN_TTL * 2);
        const r = await pipe.exec();
        if (r[1]?.[1] || r[2]?.[1]) return false;
        if (req.playToken && !r[3]?.[1]) return false;
        // 3.22.0 — lecteur déjà connecté qui tombe sous une règle ISP / ASN ajoutée pendant sa lecture : coupé à ce contrôle (10 s)
        if (relayBlocked(line, req)) { logPlayback(line, 'ISP blocked (lecture en cours coupée)', req).catch(() => {}); return false; }
        // 3.12.2 — un flux qui coule doit toujours avoir sa connexion dans le panel : si la fiche a disparu (fermeture d'une autre connexion
        // identique — sonde puis lecture d'un restreamer —, expiration), elle est recréée avec les mêmes contrôles ; refus = flux coupé.
        if (r[0]?.[1] === 0 && !isOffairStream(id)) { const again = await touchConnection(line, req, { type: 'live', id, container: 'ts' }, { force: true, replace: false }); if (!again.ok) return false; conn.tok = again.tok; }
        return true;
      },
      // plusieurs connexions identiques (même line, IP, user-agent, chaîne) partagent une fiche : elle n'est fermée qu'avec la dernière
      onEnd: () => { if (!conn) return null; const n = (tsOpen.get(conn.connId) || 1) - 1; if (n > 0) { tsOpen.set(conn.connId, n); return null; } tsOpen.delete(conn.connId);
        // fiche reprise depuis par un flux plus récent (lecteur reconnecté sur la même chaîne, sonde puis lecture) : elle n'est plus à ce relais
        return redis.hget(`conn:${conn.connId}`, 'tok').then((t) => (t && conn.tok && t !== conn.tok ? null : endConnection(conn.connId))).catch(() => null); },
    });
  }

  // ---------- Jetons de lecture à usage unique (restreamers : line.token_mode) ----------
  //  GET /play/token.php?username&password&stream=ID&type=live&output=ts|m3u8&viewer=<id spectateur>&ip=<IP du spectateur>
  //    -> { url, token, expires_in }. Les jetons précédents du même spectateur sont révoqués (sa lecture en cours est coupée).
  //    &ip= : le jeton est lié d'avance à cette adresse (le serveur du partenaire demande le jeton, le lecteur du spectateur —
  //    autre IP — lit directement l'URL). Sans &ip=, le jeton se lie à la première origine qui l'utilise.
  //  GET /play/<token>/<id>.ts|.m3u8   et   /play/<token>/hls/<id>/<seg>
  //    Le jeton se lie à la première adresse IP + User-Agent qui l'utilise ; toute autre origine est refusée ; il expire
  //    avec la connexion et ne peut pas être rejoué : un lien récupéré et partagé ne fonctionne pas.
  const normIp = (ip) => String(ip || '').trim().replace(/^::ffff:/i, '').toLowerCase();
  const tokenTtl = () => Math.max(15, Number(getSetting('play_token_ttl_seconds', 90)) || 90);
  async function bindToken(t, connId) { await redis.hset(`ptok:${t.token}`, { conn_id: connId, bound_ip: t.bound_ip || t.req_ip, bound_ua: t.req_ua, bound_at: Date.now() }); await redis.expire(`ptok:${t.token}`, CONN_TTL * 2); }
  async function revokeViewer(lineId, viewer, except = null) {
    const key = `ptok:viewer:${lineId}:${viewer}`;
    const toks = await redis.smembers(key);
    for (const tk of toks) {
      if (tk === except) continue;
      const h = await redis.hgetall(`ptok:${tk}`);
      if (h?.conn_id) { await redis.set(`kick:conn:${h.conn_id}`, '1', 'EX', 60); await endConnection(h.conn_id).catch(() => {}); }
      await redis.del(`ptok:${tk}`); await redis.srem(key, tk);
    }
  }
  app.get('/play/token.php', async (req, reply) => {
    const q = req.query || {};
    const line = await findLine(q.username, q.password);
    if (!line) { await lineAuthFailed(req, q.username); return reply.code(401).send({ error: 'Unauthorized' }); }
    if (!line.token_mode) return reply.code(403).send({ error: 'Token mode disabled for this line' });
    { const gb = globalBlock(req); if (!gb.ok) { await logPlayback(line, `${gb.reason} (règle ${gb.rule})`, req); return reply.code(403).send({ error: gb.reason }); } } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    if (lineStatus(line) !== 'Active') return reply.code(403).send({ error: lineStatus(line) });
    const type = ['live', 'movie', 'series'].includes(q.type) ? q.type : 'live';
    const id = Number(q.stream || q.id); if (!id) return reply.code(400).send({ error: 'stream required' });
    let ext = type === 'live' ? (q.output === 'm3u8' || q.output === 'hls' ? 'm3u8' : 'ts') : null;
    if (ext === 'm3u8' && line?.is_restreamer && getSetting('restreamer_force_ts', true) !== false) ext = 'ts';
    if (ext) ext = resolveOutput(line, ext) || ext; // format imposé par la line
    const content = await lineContent(line);
    if (type === 'live' && !content.streams.includes(id)) return reply.code(403).send({ error: 'Not in bouquet' });
    const viewerIp = normIp(q.ip || q.client_ip || q.viewer_ip);
    if (viewerIp && !net.isIP(viewerIp)) return reply.code(400).send({ error: 'ip must be a valid IPv4/IPv6 address' });
    const viewer = String(q.viewer || q.session || viewerIp || req.ip).slice(0, 128);
    const token = crypto.randomBytes(18).toString('base64url');
    await revokeViewer(line.id, viewer);
    await redis.hset(`ptok:${token}`, { line_id: line.id, type, id, ext: ext || '', viewer, issued_ip: req.ip, created: Date.now(), ...(viewerIp ? { bound_ip: viewerIp, prebound: '1' } : {}) });
    await redis.expire(`ptok:${token}`, tokenTtl());
    await redis.sadd(`ptok:viewer:${line.id}:${viewer}`, token); await redis.expire(`ptok:viewer:${line.id}:${viewer}`, 86400);
    const proto = req.headers['x-forwarded-proto'] || 'http'; const host = req.headers['x-forwarded-host'] || req.headers.host;
    const url = type === 'live' ? `${proto}://${host}/play/${token}/${id}.${ext}` : `${proto}://${host}/play/${token}/${type}/${id}`;
    reply.header('Access-Control-Allow-Origin', '*');
    return { token, url, expires_in: tokenTtl(), type, id, viewer, ...(viewerIp ? { bound_ip: viewerIp } : {}) };
  });
  /** Vérifie un jeton et son lien avec l'origine ; renvoie le hash ou envoie l'erreur. */
  async function checkToken(req, reply, token, { type, id }) {
    const h = await redis.hgetall(`ptok:${token}`);
    if (!h || !h.line_id) { reply.code(403).send('Token expired or already used'); return null; }
    if (h.type !== type || (Number(h.id) !== Number(id) && !isOffairStream(id))) { reply.code(403).send('Token mismatch'); return null; }
    const ua = (req.headers['user-agent'] || '').slice(0, 250);
    // jeton lié d'avance (&ip=) : seule l'adresse compte tant que le lecteur ne l'a pas utilisé ; ensuite IP + User-Agent comme les autres
    if (h.bound_ip && (normIp(h.bound_ip) !== normIp(req.ip) || (h.bound_ua != null && h.bound_ua !== ua))) { await logPlayback(null, `jeton réutilisé depuis une autre origine (${req.ip}${h.prebound ? `, attendue ${h.bound_ip}` : ''})`, req, `line#${h.line_id}`); reply.code(403).send(h.prebound ? `Token bound to another client (expected ${h.bound_ip})` : 'Token bound to another client'); return null; }
    // MPEG-TS : un jeton = une seule session HTTP (la 2e demande, même origine, est refusée)
    if (h.bound_ua != null && h.conn_id && type === 'live' && h.ext === 'ts') { if (!(await redis.exists(`conn:${h.conn_id}`))) await redis.del(`ptok:${token}`); reply.code(403).send('Token already used'); return null; }
    return { ...h, token, req_ip: req.ip, req_ua: ua, used: h.bound_ua != null };
  }
  app.get('/play/:token/:file', async (req, reply) => {
    const m = /^(\d+)\.(m3u8|ts)$/.exec(req.params.file || '');
    if (!m) return reply.code(404).send('Not found');
    const t = await checkToken(req, reply, req.params.token, { type: 'live', id: m[1] });
    if (!t) return;
    if (t.ext && t.ext !== m[2]) return reply.code(403).send('Token output mismatch');
    const line = await one('SELECT * FROM lines WHERE id=$1', [t.line_id]);
    if (!line) return reply.code(401).send('Unauthorized');
    req.playToken = t;
    if (!t.used) await bindToken(t, ''); // lie l'origine dès la 1re requête (playlist HLS incluse)
    return playLive(req, reply, line, Number(m[1]), m[2]);
  });
  app.get('/play/:token/hls/:id/:seg', async (req, reply) => {
    const { id, seg } = req.params;
    if (!/^\d+$/.test(String(id)) || !/^((q\d_)?seg_\d+|ad_\d+_\d+)\.ts$/.test(seg)) return reply.code(404).send('Not found'); // sécurité : id numérique (pas de ../ dans le chemin)
    const t = await checkToken(req, reply, req.params.token, { type: 'live', id });
    if (!t) return;
    { const gb = globalBlock(req); if (!gb.ok) return reply.code(403).send(gb.reason); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    const line = await one('SELECT * FROM lines WHERE id=$1', [t.line_id]);
    if (!line || lineStatus(line) !== 'Active') return reply.code(401).send('Unauthorized');
    if (!isOffairStream(id)) { const conn = await touchConnection(line, req, { type: 'live', id: Number(id), container: 'm3u8' }); if (!conn.ok) return reply.code(429).send(conn.reason); if (!t.conn_id) await redis.hset(`ptok:${t.token}`, { conn_id: conn.connId }); }
    await redis.expire(`ptok:${t.token}`, CONN_TTL * 2);
    return sendHlsSegment(req, reply, id, seg);
  });
  app.get('/play/:token/:type/:id', async (req, reply) => {
    const { type, id } = req.params;
    if (type !== 'movie' && type !== 'series') return reply.code(404).send('Not found');
    const t = await checkToken(req, reply, req.params.token, { type, id });
    if (!t) return;
    const line = await one('SELECT * FROM lines WHERE id=$1', [t.line_id]);
    if (!line) return reply.code(401).send('Unauthorized');
    if (!t.used) await bindToken(t, '');
    await redis.expire(`ptok:${t.token}`, 6 * 3600); // un film : le jeton vit le temps de la lecture
    req.params = { username: line.username, password: line.password, file: `${id}.${(await one(`SELECT container FROM ${type === 'movie' ? 'movies' : 'episodes'} WHERE id=$1`, [id]))?.container || 'mp4'}` };
    return vodHandler(type)(req, reply);
  });

  // ---------- Segments HLS ----------
  app.get('/hls/:username/:password/:id/:seg', async (req, reply) => {
    const { id, seg } = req.params;
    if (!/^\d+$/.test(String(id)) || !/^((q\d_)?seg_\d+|ad_\d+_\d+)\.ts$/.test(seg)) return reply.code(404).send('Not found'); // sécurité : id numérique (pas de ../ dans le chemin)
    const line = await findLine(req.params.username, req.params.password);
    if (!line) return reply.code(401).send('Unauthorized');
    { const gb = globalBlock(req); if (!gb.ok) return reply.code(403).send(gb.reason); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    if (!isOffairStream(id)) { // les vidéos off-air ne comptent pas comme connexion
      if (lineStatus(line) !== 'Active') return reply.code(401).send('Unauthorized');
      if (!(await lineContent(line)).streams.includes(Number(id))) return reply.code(403).send('Not in bouquet'); // sécurité : segments d'un flux hors bouquet
      const conn = await touchConnection(line, req, { type: 'live', id: Number(id), container: 'm3u8' });
      if (!conn.ok) return reply.code(429).send(conn.reason);
    } else touchLastAccess(id).catch(() => {});
    return sendHlsSegment(req, reply, id, seg);
  });

  // ---------- Accès interne aux fichiers HLS d'un flux (aperçu admin depuis le main, jeton de relais) ----------
  app.get('/internal/hls/:id/:file', async (req, reply) => {
    const id = Number(req.params.id);
    if (!id || req.query.token !== sm.relayToken(id)) return reply.code(403).send('Forbidden');
    const file = String(req.params.file || '').replace(/[^a-z0-9_.]/gi, '');
    if (!/^(index\.m3u8|seg_\d+\.ts)$/.test(file)) return reply.code(404).send('Not found');
    const f = path.join(config.hlsDir, String(id), file);
    if (!fs.existsSync(f)) return reply.code(404).send('Not found');
    reply.header('Cache-Control', 'no-cache');
    if (file.endsWith('.m3u8')) return reply.type('application/vnd.apple.mpegurl').send(fs.readFileSync(f, 'utf8'));
    return reply.type('video/mp2t').send(fs.createReadStream(f));
  });

  // ---------- Archives catch-up : inventaire / suppression locale (appelé par le main, jeton de relais) ----------
  const archiveSegments = (id) => { const dir = sm.archivePath(id); let out = []; try { out = fs.readdirSync(dir).filter((f) => /^\d+\.ts$/.test(f)).map((f) => { let size = 0; try { size = fs.statSync(path.join(dir, f)).size; } catch {} return { t: Number(f.slice(0, -3)), size }; }).sort((a, b) => a.t - b.t); } catch {} return out; };
  app.get('/internal/archive/:id', async (req, reply) => {
    const id = Number(req.params.id);
    if (!id || req.query.token !== sm.relayToken(id)) return reply.code(403).send('Forbidden');
    const segs = archiveSegments(id);
    return { server_id: config.serverId, segments: segs, archiver: sm.archiverState ? await sm.archiverState(id) : null };
  });
  // fichier minute d'une archive (enregistrement « déjà diffusé » assemblé par le main, v3.8.0)
  app.get('/internal/archive/:id/seg/:t', async (req, reply) => {
    const id = Number(req.params.id), t = Number(req.params.t);
    if (!id || !Number.isInteger(t) || req.query.token !== sm.relayToken(id)) return reply.code(403).send('Forbidden');
    const f = path.join(sm.archivePath(id), `${t}.ts`);
    if (!fs.existsSync(f)) return reply.code(404).send('Not found');
    return reply.type('video/mp2t').send(fs.createReadStream(f));
  });
  app.delete('/internal/archive/:id', async (req, reply) => {
    const id = Number(req.params.id);
    if (!id || req.query.token !== sm.relayToken(id)) return reply.code(403).send('Forbidden');
    const from = Number(req.query.from) || 0, to = Number(req.query.to) || Infinity; const dir = sm.archivePath(id); let n = 0, bytes = 0;
    for (const s of archiveSegments(id)) if (s.t >= from && s.t <= to) { try { fs.unlinkSync(path.join(dir, `${s.t}.ts`)); n++; bytes += s.size; } catch {} }
    return { deleted: n, bytes };
  });

  // ---------- Relais interne entre serveurs (serveur maître -> serveur relais) ----------
  app.get('/internal/relay/:file', async (req, reply) => {
    const m = /^(\d+)\.ts$/.exec(req.params.file || '');
    if (!m) return reply.code(404).send('Not found');
    const id = Number(m[1]);
    if (req.query.token !== sm.relayToken(id)) return reply.code(403).send('Forbidden');
    const from = Number(req.query.from || 0);
    try { await sm.start(id); } catch (e) { return reply.code(503).send('Stream unavailable'); }
    const key = `stream:${id}:relays:${config.serverId}`;
    await redis.sadd(key, String(from || req.ip)); await redis.expire(key, 60);
    return tsRelay(req, reply, id, { onTick: async () => { if (req.query.token !== sm.relayToken(id)) return false; /* jetons régénérés : relais coupé */ await redis.sadd(key, String(from || req.ip)); await redis.expire(key, 60); return true; }, onEnd: () => redis.srem(key, String(from || req.ip)) });
  });

  // ---------- VOD ----------
  const vodHandler = (type) => async (req, reply) => {
    const m = /^(\d+)\.([a-z0-9]+)$/i.exec(req.params.file || '');
    if (!m) return reply.code(404).send('Not found');
    const id = Number(m[1]);
    let item;
    if (type === 'movie') {
      const line = await authLine(req, reply, { type: 'movie', id });
      if (!line) return;
      item = await one('SELECT id, source, container, server_ids, direct_source FROM movies WHERE id=$1 AND enabled=true', [id]);
      req.line = line;
    } else {
      const ep = await one('SELECT e.*, s.enabled FROM episodes e JOIN series s ON s.id=e.series_id WHERE e.id=$1', [id]);
      if (!ep || !ep.enabled) return reply.code(404).send('Not found');
      const line = await authLine(req, reply, { type: 'series', id: ep.series_id });
      if (!line) return;
      item = ep; req.line = line;
    }
    if (!item) return reply.code(404).send('Not found');
    // direct source : on compte le lancement (le lecteur passe par ici grâce à vod_count_launches) puis on renvoie vers l'origine
    if (item.direct_source && /^https?:\/\//i.test(item.source)) { if (req.method !== 'HEAD') countLaunch(req.line.id, type, id).catch(() => {}); // HEAD = simple vérification du lien par l'application, pas une lecture
      return reply.redirect(await resolveRemoteUrl(item.source), 302); }
    const { server, local } = await pickVodServer(item, req, req.line);
    if (!local) return reply.redirect(`${serverBaseUrl(server, req)}/${type}/${req.line.username}/${req.line.password}/${req.params.file}`, 302);

    const conn = await touchConnection(req.line, req, { type, id, container: item.container });
    if (!conn.ok) return reply.code(429).send(conn.reason);
    const hb = setInterval(() => redis.expire(`conn:${conn.connId}`, CONN_TTL).catch(() => {}), 10000);
    req.raw.on('close', () => { clearInterval(hb); });

    const src = item.source;
    if (/^https?:\/\//i.test(src)) return proxyRemote(req, reply, src);
    return serveLocalFile(req, reply, src, item.container);
  };
  app.get('/movie/:username/:password/:file', vodHandler('movie'));
  app.get('/series/:username/:password/:file', vodHandler('series'));

  // ---- Catch-up / timeshift (Xtream) ----
  //   /timeshift/{u}/{p}/{duration_min}/{YYYY-MM-DD:HH-MM}/{stream_id}.ts
  //   /streaming/timeshift.php?username&password&stream&start=YYYY-MM-DD:HH-MM&duration=min
  // v1.1.2 : serveur de redirection AVEC son URL publique vérifiée (comme le direct). Avant, le timeshift redirigeait vers l'URL
  // « par défaut » (https://domaine) même quand le main l'avait constatée injoignable et envoyait le direct sur http://IP :
  // VLC / libVLC échouait sur la redirection puis retentait en MMSH (agent « NSPlayer »), d'où un replay qui ne démarrait jamais.
  const redirectServer = async (sid) => {
    const list = await onlineServers().catch(() => []);
    return list.find((s) => Number(s.id) === Number(sid) && s.enabled !== false) || await one('SELECT * FROM servers WHERE id=$1 AND enabled=true', [sid]);
  };
  const timeshift = async (req, reply, p) => {
    // v1.1.1 : TOUTE requête est journalisée dès l'entrée (méthode, Range, protocole) et toute erreur interne aussi — plus aucune
    // tentative « invisible » (un lecteur qui coupe pendant l'attente ne laissait aucune trace)
    const tag0 = `timeshift ${p.username || '?'} stream ${p.streamId} start=${p.start} duration=${p.duration} (${req.ip}, ${String(req.headers['user-agent'] || '').slice(0, 60)})`;
    sysLog('timeshift', `${tag0} → requête ${req.method} ${req.url.split('?')[0]}${req.headers.range ? ' Range: ' + req.headers.range : ''} via ${req.headers['x-forwarded-proto'] || 'http'} ${req.headers.host || ''}`, { meta: { server: config.serverId, headers: { accept: req.headers.accept, connection: req.headers.connection, icy: req.headers['icy-metadata'] } } });
    try { return await timeshiftInner(req, reply, p, tag0); } catch (e) {
      sysLog('timeshift', `${tag0} → ERREUR interne : ${e.message}`, { level: 'error', meta: { stack: String(e.stack || '').slice(0, 800) } });
      if (!reply.sent && !reply.raw.headersSent) return reply.code(500).send('Timeshift error');
      try { reply.raw.end(); } catch {}
    }
  };
  const timeshiftInner = async (req, reply, { username, password, duration, start, streamId }, tag) => {
    // journal détaillé (Journaux → source « timeshift ») : chaque étape et chaque refus, pour diagnostiquer un replay qui ne démarre pas
    const refuse = (code, msg, extra = {}) => { sysLog('timeshift', `${tag} → ${code} ${msg}`, { level: 'warn', meta: { url: req.url, ...extra } }); return reply.code(code).send(msg); };
    const line = await findLine(username, password);
    if (!line) { await lineAuthFailed(req, username); return refuse(401, 'Unauthorized'); }
    const access = await checkLineAccess(line, req);
    if (!access.ok) { await logPlayback(line, access.reason, req); return refuse(403, access.reason); }
    const id = Number(String(streamId || '').replace(/\.[a-z0-9]+$/i, '')); // 123.ts / 123.m3u8 / 123 (certaines apps demandent .m3u8)
    if (!id) return refuse(400, 'Bad stream id');
    const content = await lineContent(line);
    if (!content.streams.includes(id)) return refuse(403, 'Not in bouquet');
    const stream = await one('SELECT id, name, tv_archive_duration, tv_archive_hours, tv_archive_server_id FROM streams WHERE id=$1', [id]);
    if (!stream || !(stream.tv_archive_hours || stream.tv_archive_duration)) return refuse(404, 'No archive for this stream', { stream: stream ? { hours: stream.tv_archive_hours, days: stream.tv_archive_duration } : null });
    // archive enregistrée sur un serveur précis : on y redirige
    if (stream.tv_archive_server_id && Number(stream.tv_archive_server_id) !== config.serverId) {
      const srv = await redirectServer(stream.tv_archive_server_id);
      if (srv) { const to = `${serverBaseUrl(srv, req)}/timeshift/${username}/${password}/${duration}/${start}/${id}.ts`; sysLog('timeshift', `${tag} → 302 vers le serveur d'archive ${srv.name} (${to.replace(password, '***')})`, { meta: { server: config.serverId } }); return reply.redirect(to, 302); }
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})[:T ](\d{2})[-:](\d{2})/.exec(String(start || '')); // YYYY-MM-DD:HH-MM (Xtream), tolère HH:MM et secondes
    if (!m) return refuse(400, 'Bad start (YYYY-MM-DD:HH-MM)');
    const tz = getSetting('timezone', 'Europe/Paris');
    const startMs = zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), tz);
    const endMs = startMs + Math.max(1, Math.min(Number(duration) || 60, 24 * 60)) * 60000;
    const dir = sm.archivePath(id);
    let files = [];
    try { files = (await fs.promises.readdir(dir)).filter((f) => /^\d+\.ts$/.test(f)).map((f) => ({ f, t: Number(f.slice(0, -3)) * 1000 })).sort((a, b) => a.t - b.t); } catch {}
    const segSecs = (Number(getSetting('archive_segment_seconds', 60)) || 60) * 1000;
    let chosen = files.filter((x) => x.t + segSecs > startMs && x.t < endMs);
    if (!chosen.length && !stream.tv_archive_server_id && !req.query._r) {
      // pas d'archive ici : le flux (et donc son archive) est peut-être diffusé par un autre serveur (edge) — on y redirige une fois
      const others = (await sm.runningServers(id).catch(() => [])).filter((x) => x !== config.serverId);
      if (others.length) { const srv = await redirectServer(others[0]); if (srv) { const to = `${serverBaseUrl(srv, req)}/timeshift/${username}/${password}/${duration}/${start}/${id}.ts?_r=1`; sysLog('timeshift', `${tag} → pas d'archive ici, 302 vers ${srv.name} (${to.replace(password, '***')})`, { meta: { server: config.serverId } }); return reply.redirect(to, 302); } }
    }
    const fmtT = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
    const archInfo = { dir, files: files.length, first: files.length ? fmtT(files[0].t) : null, last: files.length ? fmtT(files[files.length - 1].t) : null, wanted: `${fmtT(startMs)} → ${fmtT(endMs)} UTC`, tz, server: config.serverId, chosen: chosen.length };
    if (!chosen.length) return refuse(404, 'Archive not available for this period', archInfo);
    // ---- v1.1.2 : UN SEUL mode de lecture, celui de XC_VM / XUI One — enchaînement direct des fichiers minute, sans FFmpeg,
    // sans fichier de cache, sans marqueur. Réponse immédiate avec Content-Length + Range (projeté sur les fichiers).
    // Quand les horodatages ne s'enchaînent pas d'un fichier au suivant (anciens segments repartant de 0, archiveur relancé),
    // PTS/DTS/PCR sont recalés À LA VOLÉE (décalage par fichier, octets inchangés en taille) : le lecteur voit un flux continu.
    const wantsHls = /\.m3u8$/i.test(String(streamId || '')) || String(req.query.output || req.query.type || '').toLowerCase() === 'm3u8' || /\.m3u8(\?|$)/i.test(req.url.split('?')[0]);
    const conn = await touchConnection(line, req, { type: 'timeshift', id, container: wantsHls ? 'm3u8' : 'ts' });
    if (!conn.ok) return refuse(429, conn.reason);
    if (wantsHls) {
      // Variante HLS (apps qui demandent .m3u8) : playlist VOD pointant sur les fichiers minute, EXT-X-DISCONTINUITY entre chacun
      const offset = Math.max(0, (startMs - chosen[0].t) / 1000);
      const base = `/timeshift/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${duration}/${start}/seg/`;
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(segSecs / 1000) + 10}`, '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-INDEPENDENT-SEGMENTS'];
      if (offset >= 1) lines.push(`#EXT-X-START:TIME-OFFSET=${offset.toFixed(1)},PRECISE=YES`);
      chosen.forEach((x, i) => { if (i) lines.push('#EXT-X-DISCONTINUITY'); const next = chosen[i + 1]; const dur = next ? Math.max(1000, next.t - x.t) / 1000 : segSecs / 1000; lines.push(`#EXTINF:${dur.toFixed(3)},`, `${base}${id}_${x.t / 1000}.ts`); });
      lines.push('#EXT-X-ENDLIST');
      sysLog('timeshift', `${tag} → playlist HLS : ${chosen.length} segment(s) ${fmtT(chosen[0].t)} → ${fmtT(chosen[chosen.length - 1].t)} UTC`, { meta: { ...archInfo, line_id: line.id } });
      endConnection(conn.connId).catch(() => {});
      return reply.type('application/vnd.apple.mpegurl').header('Cache-Control', 'no-cache').header('Access-Control-Allow-Origin', '*').send(lines.join('\n') + '\n');
    }
    // ---- Mode « suivi » (v1.1.3) : le programme demandé n'est pas terminé (sa fin est dans le futur). On envoie ce qui est déjà
    // enregistré puis, au fur et à mesure, chaque nouvelle minute — jusqu'à l'heure de fin du programme. Pas de Content-Length
    // (taille inconnue à l'avance) : le lecteur le lit comme un direct décalé. Une requête de saut (Range au milieu) garde le mode fichier.
    const rg0 = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
    if (endMs > Date.now() + 5000 && !(rg0 && (Number(rg0[1]) > 0 || !rg0[1]))) {
      const lastStart = chosen[chosen.length - 1].t;
      sysLog('timeshift', `${tag} → lecture en suivi : programme en cours d'enregistrement (${chosen.length} fichier(s) minute disponibles depuis ${fmtT(chosen[0].t)} UTC, fin prévue ${fmtT(endMs)} UTC)`, { meta: { ...archInfo, line_id: line.id } });
      reply.hijack();
      reply.raw.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*', 'X-Accel-Buffering': 'no', Connection: 'keep-alive', 'Transfer-Encoding': 'chunked' });
      if (req.method === 'HEAD') { reply.raw.end(); endConnection(conn.connId).catch(() => {}); return reply; }
      const keep = setInterval(() => redis.expire(`conn:${conn.connId}`, CONN_TTL).catch(() => {}), 20000);
      let sent = 0, closed = false, nFiles = 0; const t1 = Date.now();
      const finish = (why = '') => { if (closed) return; closed = true; clearInterval(keep); endConnection(conn.connId).catch(() => {}); sysLog('timeshift', `${tag} → suivi terminé${why ? ' (' + why + ')' : ''} après ${Math.round((Date.now() - t1) / 1000)} s : ${nFiles} fichier(s), ${Math.round(sent / 1024 / 1024)} Mo envoyés`, { meta: { ua: req.headers['user-agent'] } }); };
      req.raw.once('close', () => finish('lecteur déconnecté'));
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      const write = (buf) => new Promise((resolve) => { if (closed) return resolve(); if (reply.raw.write(buf)) return resolve(); const tm = setTimeout(() => { try { req.raw.socket?.destroy(); } catch {} resolve(); }, 60000); reply.raw.once('drain', () => { clearTimeout(tm); resolve(); }); });
      const listNow = async () => { try { return (await fs.promises.readdir(dir)).filter((f) => /^\d+\.ts$/.test(f)).map((f) => ({ f, t: Number(f.slice(0, -3)) * 1000 })).filter((x) => x.t + segSecs > startMs && x.t < endMs).sort((a, b) => a.t - b.t); } catch { return []; } };
      (async () => {
        let prev = null, lastT = 0, idle = 0, why = 'fin du programme';
        const CH = 188 * 1394; // ≈ 256 Ko, multiple de 188 : chaque lecture est alignée sur les paquets TS
        try {
          while (!closed) {
            const cand = (await listNow()).filter((x) => x.t > lastT);
            if (!cand.length) { if (Date.now() > endMs + segSecs) break; if (idle > segSecs * 3) { why = 'enregistrement arrêté'; break; } await pause(1000); idle += 1000; continue; }
            const x = cand[0]; const file = path.join(dir, x.f);
            let size = 0; try { size = fs.statSync(file).size; } catch {}
            if (cand.length === 1 && size < 188 * 400) { if (idle > segSecs * 3) { why = 'enregistrement arrêté'; break; } await pause(500); idle += 500; continue; } // fichier tout juste créé : on attend ses premiers paquets
            const fp = (await probeTs(file)).fp;
            let off = prev ? prev.off : 0;
            if (prev && fp != null && prev.fp != null) { const d = fp - prev.fp; if (!(d > 0.5 && d < (segSecs / 1000) * 3 && Math.abs(d - (x.t - prev.t) / 1000) < 20)) { const lp = await lastPtsAsync(prev.file); off = (lp != null && lp >= prev.fp ? lp + 0.1 : prev.fp + Math.max(1, (x.t - prev.t) / 1000)) + prev.off - fp; } }
            const offT = off ? BigInt(Math.round(off * 90000)) : null;
            const fh = await fs.promises.open(file, 'r'); let pos = 0, stall = 0;
            try {
              while (!closed) {
                const buf = Buffer.allocUnsafe(CH);
                let { bytesRead: n } = await fh.read(buf, 0, CH, pos); n -= n % 188;
                if (n > 0) { const chunk = buf.subarray(0, n); if (offT) for (let i = 0; i < n; i += 188) retimePacket(chunk.subarray(i, i + 188), offT); await write(chunk); pos += n; sent += n; stall = 0; idle = 0; continue; }
                if ((await listNow()).some((y) => y.t > x.t)) { const st = await fh.stat(); if (st.size - pos < 188) break; continue; } // un fichier plus récent existe : celui-ci est complet
                if (Date.now() > endMs + segSecs) break;
                stall += 500; if (stall > segSecs * 3) { why = 'enregistrement arrêté'; break; }
                await pause(500);
              }
            } finally { await fh.close().catch(() => {}); }
            nFiles++; prev = { file, fp, off, t: x.t }; lastT = x.t;
            if (why === 'enregistrement arrêté') break;
          }
        } catch (e) { why = `erreur : ${e.message}`; }
        try { reply.raw.end(); } catch {}
        finish(why);
      })();
      return reply;
    }
    // fichiers + décalage d'horodatage de chacun
    // Sonde de chaque fichier (taille + premier horodatage) EN PARALLÈLE et sans bloquer le processus : 16 Ko lus par fichier, résultat
    // mémorisé. (Avant : lecture synchrone de 256 Ko par fichier, l'un après l'autre — des minutes pour un programme de 2 h sur SFTP.)
    const tProbe = Date.now(); const probes = new Array(chosen.length); let nextIdx = 0;
    await Promise.all(Array.from({ length: Math.min(16, chosen.length) }, async () => { while (nextIdx < chosen.length) { const k = nextIdx++; probes[k] = await probeTs(path.join(dir, chosen[k].f)); } }));
    const parts = []; let total = 0, retimed = 0, prev = null;
    for (let k = 0; k < chosen.length; k++) {
      const x = chosen[k]; const file = path.join(dir, x.f); let sz = probes[k].size; const fp = probes[k].fp;
      sz -= sz % 188; if (sz < 188 * 20) continue;
      let off = prev ? prev.off : 0;
      if (prev && fp != null && prev.fp != null) {
        const d = fp - prev.fp; // écart brut entre les débuts de deux fichiers consécutifs
        if (!(d > 0.5 && d < (segSecs / 1000) * 3 && Math.abs(d - (x.t - prev.t) / 1000) < 20)) { // rupture (segment repartant de 0, archiveur relancé) : on enchaîne juste après la fin du précédent
          const lp = await lastPtsAsync(prev.file);
          off = (lp != null && lp >= prev.fp ? lp + 0.1 : prev.fp + Math.max(1, (x.t - prev.t) / 1000)) + prev.off - fp;
        }
      }
      if (off !== 0) retimed++;
      const part = { file, size: sz, from: total, off, fp, t: x.t }; parts.push(part); total += sz; prev = part;
    }
    const probeMs = Date.now() - tProbe;
    if (!total) return refuse(404, 'Archive files unreadable', archInfo);
    let a = 0, b = total - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
    if (range && (range[1] || range[2])) {
      a = range[1] ? Number(range[1]) : null; b = range[2] ? Number(range[2]) : null;
      if (a === null) { a = Math.max(0, total - b); b = total - 1; } else if (b === null || b >= total) b = total - 1;
      if (a > b || a >= total) { endConnection(conn.connId).catch(() => {}); return reply.code(416).header('Content-Range', `bytes */${total}`).send(''); }
      status = 206;
    }
    sysLog('timeshift', `${tag} → lecture directe ${status} : ${parts.length} fichier(s) minute, ${Math.round(total / 1024 / 1024)} Mo (${fmtT(chosen[0].t)} → ${fmtT(chosen[chosen.length - 1].t)} UTC)${retimed ? `, horodatages recalés sur ${retimed} fichier(s)` : ', horodatages continus'}, préparé en ${probeMs} ms${req.headers.range ? ' ; Range: ' + req.headers.range : ''}`, { meta: { ...archInfo, line_id: line.id } });
    const headers = { 'Content-Type': 'video/mp2t', 'Accept-Ranges': 'bytes', 'Content-Length': String(b - a + 1), 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*', 'X-Accel-Buffering': 'no' };
    if (status === 206) headers['Content-Range'] = `bytes ${a}-${b}/${total}`;
    reply.hijack(); reply.raw.writeHead(status, headers);
    if (req.method === 'HEAD') { reply.raw.end(); endConnection(conn.connId).catch(() => {}); return reply; }
    const keep = setInterval(() => redis.expire(`conn:${conn.connId}`, CONN_TTL).catch(() => {}), 20000);
    let sent = 0, closed = false; const t1 = Date.now();
    const finish = () => { if (closed) return; closed = true; clearInterval(keep); endConnection(conn.connId).catch(() => {}); sysLog('timeshift', `${tag} → ${req.method}${status === 206 ? ' ' + req.headers.range : ''} : connexion fermée après ${Math.round((Date.now() - t1) / 1000)} s, ${Math.round(sent / 1024)} ko envoyés sur ${Math.round((b - a + 1) / 1024)} ko`, { meta: { ua: req.headers['user-agent'] } }); };
    req.raw.once('close', finish);
    (async () => {
      try {
        for (const p of parts) {
          if (closed) break;
          const pEnd = p.from + p.size - 1; if (pEnd < a || p.from > b) continue;
          const s0 = Math.max(a, p.from) - p.from, e0 = Math.min(b, pEnd) - p.from;
          const off = p.off ? BigInt(Math.round(p.off * 90000)) : null;
          let pos = s0, carry = null; // carry : paquet à cheval sur deux lectures (recalage paquet par paquet, aligné sur 188 octets depuis le début du fichier)
          await new Promise((res, rej) => {
            const rs = fs.createReadStream(p.file, { start: s0, end: e0, highWaterMark: 256 * 1024 });
            const out = (d) => { sent += d.length; if (!reply.raw.write(d)) { rs.pause(); reply.raw.once('drain', () => rs.resume()); } };
            rs.on('data', (d) => {
              if (!off) return out(d);
              let buf = carry ? Buffer.concat([carry, d]) : d; let bufPos = pos - (carry ? carry.length : 0); carry = null; pos += d.length;
              const lead = (188 - (bufPos % 188)) % 188; // octets d'un paquet entamé avant le début de la plage : transmis tels quels
              const n = lead >= buf.length ? 0 : Math.floor((buf.length - lead) / 188) * 188;
              for (let i = lead; i < lead + n; i += 188) retimePacket(buf.subarray(i, i + 188), off);
              const done = lead >= buf.length ? buf.length : lead + n;
              if (done < buf.length) carry = Buffer.from(buf.subarray(done));
              if (done) out(buf.subarray(0, done));
            });
            rs.on('end', () => { if (carry) { out(carry); carry = null; } res(); }); rs.on('error', rej);
            req.raw.once('close', () => { rs.destroy(); res(); });
          });
        }
      } catch (e) { sysLog('timeshift', `${tag} → erreur de lecture : ${e.message}`, { level: 'warn' }); }
      try { reply.raw.end(); } catch {}
      finish();
    })();
    return reply;
  };
  /** Segment d'archive pour la variante HLS du timeshift : /timeshift/u/p/dur/start/seg/<id>_<epoch>.ts (Range supporté) */
  app.get('/timeshift/:username/:password/:duration/:start/seg/:seg', async (req, reply) => {
    const m = /^(\d+)_(\d+)\.ts$/.exec(String(req.params.seg || '')); if (!m) return reply.code(404).send('Not found');
    const line = await findLine(req.params.username, req.params.password); if (!line) return reply.code(401).send('Unauthorized');
    { const gb = globalBlock(req); if (!gb.ok) return reply.code(403).send(gb.reason); } // 3.22.0 — ISP / ASN bloqué « Toutes les lines »
    const id = Number(m[1]); const content = await lineContent(line); if (!content.streams.includes(id)) return reply.code(403).send('Not in bouquet');
    const file = path.join(sm.archivePath(id), `${m[2]}.ts`); let st = null; try { st = fs.statSync(file); } catch {}
    if (!st?.isFile()) return reply.code(404).send('Segment expired');
    touchConnection(line, req, { type: 'timeshift', id, container: 'm3u8' }).catch(() => {});
    reply.header('Accept-Ranges', 'bytes').header('Cache-Control', 'public, max-age=3600').header('Access-Control-Allow-Origin', '*').type('video/mp2t');
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (range) { let a = range[1] ? Number(range[1]) : null, b = range[2] ? Number(range[2]) : null; if (a === null) { a = Math.max(0, st.size - b); b = st.size - 1; } else if (b === null || b >= st.size) b = st.size - 1; if (a > b || a >= st.size) return reply.code(416).header('Content-Range', `bytes */${st.size}`).send(''); reply.code(206).header('Content-Range', `bytes ${a}-${b}/${st.size}`).header('Content-Length', String(b - a + 1)); return reply.send(fs.createReadStream(file, { start: a, end: b })); }
    reply.header('Content-Length', String(st.size)); return reply.send(fs.createReadStream(file));
  });
  app.get('/timeshift/:username/:password/:duration/:start/:file', (req, reply) => timeshift(req, reply, { ...req.params, streamId: String(req.params.file) }));
  app.get('/streaming/timeshift.php', (req, reply) => timeshift(req, reply, { username: req.query.username, password: req.query.password, duration: req.query.duration, start: req.query.start, streamId: req.query.stream }));
}

/** Convertit une date/heure locale (fuseau du panel) en epoch ms UTC. */
function zonedToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
    const g = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const local = Date.UTC(Number(g.year), Number(g.month) - 1, Number(g.day), Number(g.hour) % 24, Number(g.minute));
    return guess - (local - guess);
  } catch { return guess; }
}

// ---- Fichier local avec support Range (X-Accel si Nginx) ----
export async function serveLocalFile(req, reply, file, container) {
  let st;
  try { st = fs.statSync(file); } catch { return reply.code(404).send('File not found'); }
  const mime = MIME[(container || path.extname(file).slice(1)).toLowerCase()] || 'application/octet-stream';
  if (req.headers['x-nginx-accel'] === '1') return reply.header('Content-Type', mime).header('X-Accel-Redirect', `/__vod_internal${file}`).send();
  const range = req.headers.range;
  reply.header('Accept-Ranges', 'bytes').header('Content-Type', mime);
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m[1] ? Number(m[1]) : 0;
    let end = m[2] ? Number(m[2]) : st.size - 1;
    if (start >= st.size) return reply.code(416).header('Content-Range', `bytes */${st.size}`).send();
    end = Math.min(end, st.size - 1);
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${st.size}`).header('Content-Length', end - start + 1);
    return reply.send(fs.createReadStream(file, { start, end }));
  }
  reply.header('Content-Length', st.size);
  return reply.send(fs.createReadStream(file));
}

export async function proxyRemote(req, reply, url) {
  url = await resolveRemoteUrl(url); // liens distants : encodage / mojibake (N°, accents, parenthèses) résolus et mémorisés
  const headers = { 'user-agent': getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20') };
  if (req.headers.range) headers.range = req.headers.range;
  try {
    const res = await undiciRequest(url, { method: 'GET', headers, maxRedirections: 5 });
    reply.code(res.statusCode);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (res.headers[h]) reply.header(h, res.headers[h]);
    return reply.send(res.body);
  } catch { return reply.code(502).send('Upstream error'); }
}

// ------------------------------------------------------------
//  Relais MPEG-TS continu : enchaîne les segments HLS (seg_N, seg_N+1…) en suivant celui en cours d'écriture.
//  Démarrage immédiat si le flux tourne déjà ; ~1-2 s sinon.
// ------------------------------------------------------------
// ---- Veilleur par flux (relais TS) : UN seul suivi du segment en cours par flux et par processus, partagé par tous ses spectateurs.
// Avant : chaque spectateur faisait sa propre boucle « fstat + attente 100 ms » → avec 500 spectateurs, 5 000 réveils / s et autant
// de fstat, même quand rien ne changeait : c'était l'essentiel du CPU « utilisateur » des workers. Maintenant : un tick de 150 ms
// par flux (fs.watch en plus pour ne rien manquer), et les spectateurs dorment sur une promesse réveillée seulement quand le segment
// courant a grossi ou que le suivant existe.
const watchers = new Map(); // id -> { seg, size, dirty, refs, waiters, timer, fsw, playlist, playlistSeg }
function acquireWatch(id) {
  let w = watchers.get(id);
  if (!w) {
    const dir = hlsDir(id);
    w = { id, seg: -1, size: -1, dirty: true, refs: 0, waiters: new Set(), fsw: null, timer: null, lastList: 0, notifSeg: -1, notifSize: 0, notifAt: 0, playlist: null, playlistSeg: -2 };
    try { w.fsw = fs.watch(dir, { persistent: false }, () => { w.dirty = true; }); w.fsw.on('error', () => { try { w.fsw.close(); } catch {} w.fsw = null; }); } catch { w.fsw = null; }
    const segPath = (n) => path.join(dir, `seg_${String(n).padStart(5, '0')}.ts`);
    const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return -1; } };
    w.tick = () => {
      if (w.fsw && !w.dirty) return; // rien n'a bougé dans le dossier
      w.dirty = false;
      let seg = w.seg, size = -1;
      if (seg < 0 || sizeOf(segPath(seg)) < 0 || Date.now() - w.lastList > 5000) { // (re)démarrage / numérotation qui saute : on relit le dossier (max 1 fois / 5 s)
        w.lastList = Date.now();
        try { const segs = fs.readdirSync(dir).filter((f) => /^seg_\d+\.ts$/.test(f)).map((f) => Number(f.slice(4, -3))); seg = segs.length ? Math.max(...segs) : -1; } catch { seg = -1; }
      }
      while (seg >= 0 && sizeOf(segPath(seg + 1)) >= 0) seg++; // le suivant existe : FFmpeg a fermé le précédent
      size = seg >= 0 ? sizeOf(segPath(seg)) : -1;
      // réveil des spectateurs : nouveau segment, ou ≥ 128 Ko de plus (FFmpeg écrit par blocs de 32 Ko : sans ce seuil, chaque spectateur
      // au direct faisait 3–4 petites écritures par seconde), ou au plus tard 1 s après le dernier réveil
      const changed = seg !== w.seg || size !== w.size;
      if (changed) { w.seg = seg; w.size = size; if (seg !== w.playlistSeg) w.playlist = null; /* invalide le cache playlist dès que le segment change */ }
      const now = Date.now();
      if (changed && (seg !== w.notifSeg || size - w.notifSize >= 131072 || now - w.notifAt >= 1000)) { w.notifSeg = seg; w.notifSize = size; w.notifAt = now; const ws = [...w.waiters]; w.waiters.clear(); for (const r of ws) r(); }
    };
    w.timer = setInterval(w.tick, 150); w.timer.unref();
    w.tick();
    watchers.set(id, w);
  }
  w.refs++;
  return w;
}
function releaseWatch(w) { if (!w) return; w.refs--; if (w.refs <= 0) { clearInterval(w.timer); try { w.fsw?.close(); } catch {} for (const r of w.waiters) r(); watchers.delete(w.id); } }
/** Attend un changement (segment courant plus gros / nouveau segment) ou `ms` au plus */
const waitWatch = (w, ms) => new Promise((res) => { const t = setTimeout(() => { w.waiters.delete(r); res(); }, ms); const r = () => { clearTimeout(t); res(); }; w.waiters.add(r); });

async function tsRelay(req, reply, id, { onTick, onEnd, prepend = null, line = null }) {
  // Relais MPEG-TS continu construit à partir des SEGMENTS HLS on enchaîne seg_N, seg_N+1… en suivant le segment
  // en cours d'écriture. Plus de fichier live.ts géant ni de fallocate (perçage de trous) : sur un disque, ces fallocate
  // s'empilaient par dizaines (charge 74 sur 4 cœurs, boucle Node bloquée 18 s) et rendaient tout le panel lent.
  const dir = hlsDir(id);
  const segPath = (n) => path.join(dir, `seg_${String(n).padStart(5, '0')}.ts`);
  const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return -1; } };
  const listSegs = () => { try { return fs.readdirSync(dir).filter((f) => /^seg_\d+\.ts$/.test(f)).map((f) => Number(f.slice(4, -3))).sort((a, b) => a - b); } catch { return []; } };
  reply.hijack();
  reply.raw.writeHead(200, { 'Content-Type': MIME.ts, 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Transfer-Encoding': 'chunked', 'X-Accel-Buffering': 'no' });
  let closed = false; let lastDrain = Date.now();
  const sock = req.raw.socket;
  const die = () => { if (closed) return; closed = true; try { sock?.destroy(); } catch {} };
  req.raw.on('close', () => { closed = true; });
  // client disparu sans fermer la connexion (réseau mobile coupé, box éteinte) : la socket ne renvoie jamais FIN et les écritures
  // s'empilent sans jamais « drainer » — sans ces garde-fous la connexion restait « active » indéfiniment dans le panel
  try { sock?.setKeepAlive(true, 20000); sock?.setTimeout(120000, die); } catch {}
  const hb = setInterval(async () => {
    if (Date.now() - lastDrain > 60000) { die(); return; } // aucune écriture acceptée par le client depuis 60 s : connexion morte
    try { if (!(await onTick())) die(); } catch {}
    touchLastAccess(id).catch(() => {});
  }, 10000);
  const write = (buf, done = null) => new Promise((resolve) => {
    if (closed) { if (done) done(); return resolve(); }
    if (reply.raw.write(buf, done || undefined)) { lastDrain = Date.now(); return resolve(); }
    const tm = setTimeout(() => { die(); resolve(); }, 45000); // pas de drain en 45 s : on coupe
    reply.raw.once('drain', () => { clearTimeout(tm); lastDrain = Date.now(); resolve(); });
  });
  // Préchargement  : nombre de segments COMPLETS envoyés d'un coup au départ
  const segDur = Number(getSetting('hls_segment_duration', 6)) || 6;
  const preSec = line?.low_latency_mode
    ? Number(getSetting('low_latency_prebuffer_seconds', 1)) || 0
    : Number(getSetting(line?.is_restreamer ? 'restreamer_prebuffer_seconds' : 'client_prebuffer_seconds', line?.is_restreamer ? 2 : 3)) || 0;
  const preSegs = Math.max(1, Math.round(preSec / segDur));
  // Coût CPU par spectateur = nombre d'itérations : gros morceaux (128 Ko lissés, 256 Ko sinon), un seul fstat par itération
  // (sur le descripteur ouvert, pas de résolution de chemin), existence du segment suivant vérifiée au plus 5 fois / s.
  const CHUNK = 512 * 1024; const PACED_CHUNK = Math.max(32, Math.min(1024, Number(getSetting('ts_chunk_kb', 256)) || 256)) * 1024;
  // tampon réutilisé tant que l'écriture précédente est partie au noyau d'un coup (writableLength 0) : plus d'allocation de
  // 128–512 Ko par morceau (à 2 Gbit/s, c'était ~250 Mo/s d'allocations à ramasser par le GC)
  // pool de tampons par spectateur : un tampon n'est réutilisé qu'une fois son écriture terminée (callback de write) → zéro allocation
  // en régime établi (les allocations de 256 Ko étaient libérées par le GC en arrière-plan : CPU « invisible » dans le profil JS)
  const MAXBUF = Math.max(CHUNK, PACED_CHUNK); const pool = []; let pooled = 0;
  const takeBuf = () => pool.pop() || (pooled < 6 ? (pooled++, Buffer.allocUnsafeSlow(MAXBUF)) : null);
  let fd = null; let fdSize = 0; const closeFd = () => { if (fd != null) { try { fs.closeSync(fd); } catch {} fd = null; fdSize = 0; } };
  const gone = async () => !sm.isRunning(id) && !(await sm.locate(id));
  const watch = acquireWatch(id);
  try {
    if (prepend) { try { for await (const chunk of fs.createReadStream(prepend, { highWaterMark: 256 * 1024 })) { if (closed) break; await write(chunk); } } catch {} } // vidéo "expiration proche" avant le direct
    // attente du premier segment (démarrage du flux)
    let segs = listSegs(); let waited = 0;
    while (!closed && (!segs.length || sizeOf(segPath(segs[segs.length - 1])) < 188 * 64) && waited < 60000) { await sleep(150); waited += 150; segs = listSegs(); }
    if (!segs.length) throw new Error('no segment');
    // départ : preSegs segments complets avant le segment en cours (le dernier est en cours d'écriture)
    let cur = segs.length > 1 ? segs[Math.max(0, segs.length - 1 - preSegs)] : segs[0];
    let nextKnown = false, nextCheckedAt = 0; // le segment suivant existe-t-il ? (mis en cache : une fois créé il ne disparaît pas avant longtemps)
    const nextExists = () => { if (nextKnown) return true; if (watch.seg > cur) { nextKnown = true; return true; } const now = Date.now(); if (now - nextCheckedAt < 1000) return false; nextCheckedAt = now; nextKnown = sizeOf(segPath(cur + 1)) >= 0; return nextKnown; };
    // taille du segment courant : celle vue par le veilleur partagé quand c'est le segment en cours d'écriture (pas de fstat par spectateur)
    const curSize = () => { if (watch.seg === cur && watch.size >= 0) return Math.max(watch.size, fdSize); if (fd != null) { try { return fs.fstatSync(fd).size; } catch { return -1; } } return sizeOf(segPath(cur)); };
    let offset = 0, stall = 0, lastScan = Date.now();
    let sentSegs = 0, segStart = Date.now(), segSent = 0, segInterval = segDur * 1000, lastAdvance = 0; // durée réelle des segments (mesurée)
    const pacing = getSetting('ts_pacing', true) !== false;
    const playedAds = new Set();
    while (!closed) {
      const size = offset < fdSize ? fdSize : curSize(); if (fd != null && size > fdSize) fdSize = size; // fstat seulement quand on a tout envoyé
      if (size < 0) { // segment supprimé (lecteur trop lent) ou dossier recréé (redémarrage) : on se recale sur le direct
        closeFd(); nextKnown = false; segs = listSegs();
        if (!segs.length) { stall += 200; await sleep(200); if (stall > 30000 && (await gone())) break; continue; }
        cur = segs.length > 1 ? segs[segs.length - 2] : segs[0]; offset = 0; continue;
      }
      if (size > offset) {
        stall = 0;
        if (fd == null) { fd = fs.openSync(segPath(cur), 'r'); fdSize = size; segStart = Date.now(); segSent = 0; }
        // Lissage : un segment COMPLET (FFmpeg les écrit d'un bloc) est étalé sur ~segDur/1.3 s au lieu d'être envoyé à pleine
        // vitesse à tous les lecteurs en même temps (pics de débit toutes les 6 s = N clients × taille du segment).
        // Pas de lissage pendant le préchargement initial ni quand on est en retard (segment suivant déjà disponible).
        const paced = pacing && sentSegs >= preSegs && !nextExists();
        const want = Math.min(paced ? PACED_CHUNK : CHUNK, size - offset);
        // une seule attente par morceau (plafonnée à 2 s) : les tranches de 250 ms multipliaient par 8 les tours de boucle par morceau
        if (paced) { const shouldMs = ((segSent + want) / size) * (segInterval / 1.3); const ahead = shouldMs - (Date.now() - segStart); if (ahead > 5) await sleep(Math.min(ahead, 2000)); if (closed) break; }
        let buf = takeBuf(); let own = true; if (!buf) { buf = Buffer.allocUnsafe(want); own = false; } // pool épuisé (client très lent) : tampon jetable
        const n = fs.readSync(fd, buf, 0, want, offset); // un seul tampon : pas de copie
        if (n > 0) { await write(buf.subarray(0, n), own ? () => { if (!closed) pool.push(buf); } : null); offset += n; segSent += n; continue; }
        if (own) pool.push(buf);
      }
      // rien de nouveau dans ce segment : FFmpeg n'ouvre le suivant qu'après avoir fermé celui-ci -> s'il existe, on avance
      if (nextExists()) {
        // Pub en cours : insérée à la frontière de segment (fin du segment courant, le suivant commence sur une image clé), avec
        // les horodatages recalés sur ceux du segment suivant → pour le lecteur, le flux reste continu (pas de discontinuité)
        {
          const ad = adPlaying(id);
          if (ad && !playedAds.has(ad.run_id) && (line ? (ad.restreamers || !line.is_restreamer) : true)) {
            playedAds.add(ad.run_id);
            const late = (Date.now() - ad.started_at) / 1000; const adFile = adTsPath(ad.ad_id);
            const entryPts = late < 8 && fs.existsSync(adFile) ? firstPts(segPath(cur + 1)) : null; // lecteur arrivé en cours de pub (> 8 s) : on ne la joue pas
            if (entryPts != null) {
              closeFd();
              const adOffset = entryPts - ad.pts_start; const total = sizeOf(adFile); const t0 = Date.now(); let sentAd = 0;
              try {
                for await (const chunk of fs.createReadStream(adFile, { highWaterMark: PACED_CHUNK }).pipe(new RetimeTs(adOffset))) {
                  if (closed) break;
                  if (pacing) { const shouldMs = ((sentAd + chunk.length) / total) * (ad.dur * 1000 / 1.3); const ahead = shouldMs - (Date.now() - t0); if (ahead > 5) await sleep(Math.min(ahead, 250)); }
                  await write(chunk); sentAd += chunk.length;
                }
              } catch {}
              // reprise sur le segment live dont le PTS suit la fin de la pub (continuité des horodatages)
              segs = listSegs(); const complete = segs.length > 1 ? segs.slice(0, -1) : segs;
              const pick = tsResumeSegment(id, complete.slice(-4), adOffset + ad.pts_end);
              cur = pick ?? (segs.length > 1 ? segs[segs.length - 2] : segs[0] ?? cur); offset = 0; nextKnown = false; sentSegs = Math.max(sentSegs, preSegs);
              continue;
            }
          }
        }
        closeFd(); nextKnown = false; cur++; offset = 0; sentSegs++; const now = Date.now(); if (lastAdvance && sentSegs > preSegs) { const gap = now - lastAdvance; if (gap > 500 && gap < 30000) segInterval = segInterval * 0.5 + gap * 0.5; } lastAdvance = now; continue; }
      // redémarrage (numérotation qui saute) : le veilleur voit un segment bien plus récent → on se recale
      if (watch.seg > cur + 1 && Date.now() - lastScan > 2000) { lastScan = Date.now(); closeFd(); nextKnown = false; cur = watch.seg - 1; offset = 0; continue; }
      const t0w = Date.now(); await waitWatch(watch, 1000); stall += Date.now() - t0w;
      if (stall > 30000 && (await gone())) break;
    }
  } catch {}
  closeFd(); releaseWatch(watch);
  clearInterval(hb);
  try { await onEnd?.(); } catch {}
  try { reply.raw.end(); } catch {}
  return reply;
}
