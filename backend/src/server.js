// ============================================================
//  IPTV Panel — point d'entrée
//  Mode main : panel + API + Xtream API + streaming + tâches planifiées
//  Mode edge (EDGE_MODE=true) : streaming + Xtream API de lecture uniquement
// ============================================================
import Fastify from 'fastify';
import cors from '@fastify/cors';
import compress from '@fastify/compress';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import formbody from '@fastify/formbody';
import websocket from '@fastify/websocket';
import fs from 'node:fs';
import path from 'node:path';
import cluster from 'node:cluster';
import os from 'node:os';
import { accessCodes } from './lib/accessCodes.js';
import { registerRpc, serveRpc, setRpcGate, setStateProvider, broadcastState } from './lib/rpc.js';
import { config } from './config.js';
import { startReachability } from './services/loadBalancer.js';
import { startRequestAutoClose } from './services/requestAutoClose.js';
import { perfHook } from './lib/perf.js';
import { migrate, ensureActivityIndexes } from './db/migrate.js';
import { pool, one, query } from './db/pool.js';
import { redis, redisSub } from './lib/redis.js';
import { clearLocalAuthCache } from './services/lineAuth.js';
import { loadSettings, getSetting, roleDomains } from './lib/settings.js';
import { initGeoIp } from './lib/geoip.js';
import { sysLog } from './lib/logger.js';
import { trackSockets, startDrain } from './lib/drain.js';
import { setOrphan } from './lib/rpc.js';
import securityPlugin from './plugins/security.js';
import { registerDomainRedirect } from './services/domainRedirect.js';
import authPlugin, { ROLE_LEVEL, ancestorsOf } from './plugins/auth.js';
import { maskResponse, maskDeep, isAdminUser } from './lib/visibility.js';
import { hasPermission } from './lib/permissions.js';
import * as sm from './services/streamManager.js';
import { startStatsReporter } from './services/serverService.js';
import { startEpgScheduler } from './services/epgService.js';
import { startCron, startArchivePurge } from './services/cron.js';
import { startBackupScheduler } from './services/backup.js';
import { syncOffairStreams, loadOffairIds } from './services/offair.js';
import adRoutes from './routes/ads.js';
import { vodIntroRoutes } from './routes/vodIntro.js';
import monitorRoutes from './routes/monitors.js';
import siteRoutes from './routes/site.js';
import landingRoutes, { landingHtml } from './routes/landing.js';
import { startMonitoring } from './services/monitoring.js';
import { CHANNEL as ADS_CHANNEL, handleAdsMessage, loadLiveAds, startAdScheduler, syncAllAds } from './services/ads.js';
import { backupRoutes, migrationRoutes, unifiedLogRoutes } from './routes/tools.js';
import updateRoutes from './routes/updates.js';
import eventRoutes from './routes/events.js';
import { startEvents } from './services/events.js';
import { startUpdateCheck } from './services/updater.js';

import authRoutes from './routes/auth.js';
import setupRoutes from './routes/setup.js';
import vodFolderRoutes from './routes/vodFolders.js';
import recordingRoutes from './routes/recordings.js';
import checkerRoutes from './routes/checker.js';
import searchRoutes from './routes/search.js';
import { startRecordings } from './services/recordings.js';
import { startActivityRollup } from './services/activityRollup.js';
import { startAsnLists } from './services/asnLists.js';
import { startDiscordStatus } from './services/discordStatus.js';
import { startAlerts } from './services/alerts.js';
import { startVodFoldersScheduler } from './services/vodFolders.js';
import streamRoutes, { categoryRoutes, profileRoutes } from './routes/streams.js';
import { movieRoutes, seriesRoutes, episodeRoutes, tmdbRoutes, importRoutes } from './routes/vod.js';
import epgRoutes from './routes/epg.js';
import lineRoutes, { packageRoutes, bouquetRoutes, diagnoseRoutes } from './routes/lines.js';
import userRoutes from './routes/users.js';
import serverRoutes, { agentRoutes } from './routes/servers.js';
import { dashboardRoutes, securityRoutes, settingsRoutes, logRoutes } from './routes/admin.js';
import playerApiRoutes from './xtream/playerApi.js';
import playbackRoutes from './xtream/playback.js';
import stalkerRoutes from './xtream/stalker.js';
import adminApiRoutes from './xtream/adminApi.js';
import wrappedRoutes, { statsRoutes } from './routes/wrapped.js';
import statsPages from './routes/stats.js';
import domainRoutes, { pushRoutes, mailRoutes } from './routes/domains.js';
import providerRoutes from './routes/providers.js';
import { ensureVapid } from './services/push.js';
import { startSslRenewal } from './services/domainService.js';
import { startEdgeAlerts, startEdgeAutoUpdate } from './services/serverService.js';
import { startWatchStats } from './services/watchStats.js';
import { ticketRoutes, watchUrlRoutes, vodInboxRoutes } from './routes/extras.js';
import clientPortalRoutes, { isClientHost, portalEnabled } from './routes/clientPortal.js';
import servicesRoutes from './routes/services.js';
import { registerEdgeProxy } from './services/edgeProxy.js';
import clientRequests from './routes/clientRequests.js';
import { clientCatalogRoutes, clientPlayRoutes } from './routes/clientPlayer.js';

const app = Fastify({
  forceCloseConnections: true, // à l'arrêt : coupe les connexions ouvertes (lecteurs .ts) au lieu d'attendre indéfiniment
  logger: { level: config.logLevel, transport: config.env !== 'production' ? { target: 'pino-pretty' } : undefined },
  trustProxy: config.trustProxy,
  bodyLimit: 50 * 1024 * 1024,
  disableRequestLogging: true,
  connectionTimeout: 0,
  keepAliveTimeout: 65000,
});

// 3.14.2 — refus de démarrer avec un secret public (valeur par défaut du code ou de .env.example) : il permet de fabriquer une session superadmin
if (['change-me-in-.env', 'CHANGE_ME', ''].includes(String(config.jwt.secret)) || String(config.encryptionKey).startsWith('change-me')) {
  console.error('[sécurité] JWT_SECRET ou ENCRYPTION_KEY absent de backend/.env (ou laissé à sa valeur d\'exemple). Mettez deux valeurs aléatoires (openssl rand -hex 32) puis relancez.');
  process.exit(1);
}

let shuttingDown = false; let unixServer = null;
// 3.17.0 — redémarrage sans coupure des lecteurs :
//  - le socket Unix de nginx est tenu par systemd (iptv-panel.socket) et reçu ici en descripteur 3 : pendant le redémarrage,
//    les requêtes attendent dans sa file au lieu d'être refusées ;
//  - les workers de l'ancienne version finissent de servir leurs lecteurs (fin de service, lib/drain.js).
const listenFd = config.apiSocket && Number(process.env.LISTEN_FDS) >= 1 ? 3 : null;
const liveSockets = new Set(); let draining = false;
// ---- Rôle (mode cluster) ----
//  single   : un seul processus (machine à 1 cœur, ou CLUSTER_WORKERS=0)
//  primary  : processus principal du cluster — moteur de flux (FFmpeg), tâches planifiées, commandes Redis ; pas d'HTTP
//  worker   : API HTTP + WebSocket ; les actions sur les flux passent par RPC vers le principal
const wantedWorkers = (() => { const v = String(config.workers ?? 'auto'); if (v === 'auto') return os.cpus().length >= 2 ? Math.max(1, Math.min(os.cpus().length - 1, 8)) : 1; /* 3.17.0 : 1 worker même sur 1 cœur — les lecteurs ne sont jamais dans le processus principal, il redémarre sans les couper ; edges aussi : l'API (segments HLS, relais TS) sort du processus FFmpeg */ return Math.max(0, Math.min(Number(v) || 0, 32)); })();
const ROLE = cluster.isWorker ? 'worker' : wantedWorkers > 0 ? 'primary' : 'single';
const ownsStreams = ROLE !== 'worker';   // possède les FFmpeg + tâches de fond
const servesHttp = ROLE !== 'primary';   // écoute HTTP

// ---- Bootstrap ----
fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.hlsDir, { recursive: true });
// chronométrage du démarrage (journalctl -u iptv-panel) : pour savoir où part le temps si le panel met longtemps à revenir
const bootT0 = Date.now(); const bootStep = (what) => app.log.info(`[boot] ${what} — ${Date.now() - bootT0} ms`);
if (ownsStreams) { await migrate(); bootStep('migrations'); }
// Sel des jetons internes (3.12.1) : créé une fois par le main, AVANT le lancement des workers (ils le chargent avec les paramètres) ;
// les jetons d'avant cette version ne sont plus acceptés.
if (!config.isEdge && ROLE === 'primary') { const { query } = await import('./db/pool.js'); const { randomBytes } = await import('node:crypto'); await query(`INSERT INTO settings (key, value) VALUES ('relay_token_salt', $1::jsonb) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(randomBytes(16).toString('hex'))]).catch((e) => console.warn('relay_token_salt :', e.message)); }
// Workers lancés dès que la base est à jour : ils chargent le code pendant que le principal adopte les flux, le panel revient
// plus vite après une mise à jour. Leurs appels RPC attendent la fin de l'adoption (setRpcGate) : aucun flux lancé en double.
let primaryReady = () => {};
if (ROLE === 'primary') {
  setRpcGate(new Promise((r) => { primaryReady = r; })); serveRpc();
  cluster.on('exit', (w, code, sig) => {
    if (shuttingDown) return;
    // socket tenu par systemd : Node ferme le descripteur 3 de ce processus quand son dernier worker disparaît ; un nouveau worker
    // ne pourrait plus écouter dessus → redémarrage du service (les FFmpeg sont adoptés, comme à une mise à jour)
    if (listenFd != null && !Object.keys(cluster.workers || {}).length) { shuttingDown = true; app.log.error(`worker ${w.id} terminé (${sig || code}) : c'était le dernier, redémarrage du service`); setTimeout(() => process.exit(1), 200); return; }
    app.log.warn(`worker ${w.id} terminé (${sig || code}) : relance dans 1 s`);
    setTimeout(() => { if (!shuttingDown) cluster.fork(); }, 1000);
  });
  for (let i = 0; i < wantedWorkers; i++) cluster.fork();
  bootStep(`${wantedWorkers} worker(s) lancé(s)`);
}
await loadSettings(true); bootStep('paramètres');
if (!config.isEdge) { try { const { bootstrapConfig } = await import('./lib/servicesConfig.js'); await bootstrapConfig(); } catch (e) { console.warn('services_config :', e.message); } } // services (qui sert quoi) → réglages dérivés (v2.9.25)
const geo = await initGeoIp(); bootStep('GeoIP');
app.log.info({ geo }, 'GeoIP');
import('./services/ip2asnBase.js').then((m) => m.loadIp2asn()).catch((e) => console.warn('ip2asn :', e.message)); // 3.23.0 — troisième source ASN, chargée en arrière-plan

// enregistre ce serveur dans la table servers s'il n'existe pas
const me = await one('SELECT id FROM servers WHERE id=$1', [config.serverId]);
if (!me) {
  const host = (() => { try { return new URL(config.publicUrl).hostname; } catch { return '127.0.0.1'; } })();
  await query(`INSERT INTO servers (id, name, type, host, http_port, status) VALUES ($1, $2, $3, $4, 80, 'online') ON CONFLICT (id) DO NOTHING`, [config.serverId, config.isEdge ? `edge-${config.serverId}` : 'main', config.isEdge ? 'edge' : 'main', host]);
  await query(`SELECT setval('servers_id_seq', (SELECT max(id) FROM servers))`);
}

// ---- Plugins ----
await app.register(cors, { origin: true, credentials: true });
// gzip/brotli pour l'API et les assets (pas pour les flux vidéo)
await app.register(compress, { global: true, encodings: ['gzip', 'deflate'], threshold: 1024, customTypes: /^(text\/(?!vnd)|application\/(json|javascript|xml))/ }); // jamais les playlists m3u8 ni la vidéo (VLC / Smarters PC ne décompressent pas)
await app.register(rateLimit, {
  // 3000 req/min/IP : les opérateurs mobiles (CGNAT) partagent une IP entre des centaines d'abonnés.
  // Les flux eux-mêmes ne sont pas limités ici (auth line + limite de connexions + anti brute-force).
  global: true, max: Number(process.env.RATE_LIMIT_PER_MIN || 3000), timeWindow: '1 minute', redis,
  keyGenerator: (req) => req.ip,
  allowList: (req) => /^\/(hls|live|movie|series|timeshift|internal)\//.test(req.url) || req.url.startsWith('/api/streams/preview/') || req.url.startsWith('/client/api/play/'),
  errorResponseBuilder: () => ({ error: 'Trop de requêtes' }),
});
await app.register(formbody); // api.php en POST x-www-form-urlencoded (Xtream / XUI)
await app.register(multipart, { limits: { fileSize: 1024 * 1024 * 1024 } }); // 1 Go : envois volumineux (zips, vidéos)
await app.register(websocket);
perfHook(app);
await app.register(securityPlugin);
// Edge : relais applicatif des domaines « proxy » / « host » vers le main (avant tout routage local)
registerDomainRedirect(app); // redirections 301 entre domaines (v2.9.21), avant le relais edge
registerEdgeProxy(app);
await app.register(authPlugin);

// réponses API jamais mises en cache (navigateur, Cloudflare « cache everything »…) : une liste rafraîchie doit toujours être à jour
app.addHook('onSend', async (req, reply) => { if (draining) reply.header('connection', 'close'); }); // fin de service : nginx ne réutilise pas cette connexion
app.addHook('onSend', async (req, reply) => { if ((req.url.startsWith('/api/') || req.url.startsWith('/client/api/')) && !reply.getHeader('cache-control')) reply.header('Cache-Control', 'no-store'); });
// Revendeurs / sous-revendeurs : jamais d'adresse IP des utilisateurs dans les réponses API, et (3.25) seulement les informations que
// leurs sous-droits autorisent. Point unique : lib/visibility.js retire les champs selon l'adresse appelée, avant l'envoi au navigateur.
app.addHook('preSerialization', async (req, reply, payload) => (req.user && req.url.startsWith('/api/') ? maskResponse(req.user, req.url, payload, reply.statusCode) : payload));
app.setErrorHandler((err, req, reply) => {
  if (err.validation) return reply.code(400).send({ error: 'Requête invalide', details: err.validation });
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  app.log.error({ err, url: req.url }, 'unhandled');
  reply.code(500).send({ error: config.env === 'production' ? 'Erreur interne' : err.message });
});

// ---- Xtream / lecture (main + edge) ----
await app.register(playerApiRoutes);
await app.register(playbackRoutes);
await app.register(stalkerRoutes);
await app.register(adminApiRoutes);
await app.register(wrappedRoutes);
await app.register(clientPlayRoutes, { prefix: '/client/api' }); // lecteur web de l'espace client : lecture par jeton (segments servis par le serveur qui diffuse)

// ---- Espace client (SPA) : servie par le serveur qui l'héberge (main ou edge, réglage service_hosting) ----
  const wantsHtml = (req) => req.method === 'GET' && (req.headers.accept || '').includes('text/html');
  const looksAsset = (url) => /\.[a-z0-9]{1,8}$/i.test(url.split('?')[0]);
  // serveClientIndex(reply, base) : index de l'espace client avec window.__CLIENT_BASE__ = '/' (domaine dédié) ou '/client'. null si pas de build.
  let serveClientIndex = null;
  const clientIndexPath = path.join(config.clientDist, 'index.html');
  if (fs.existsSync(config.clientDist) && fs.existsSync(clientIndexPath)) {
    await app.register(fastifyStatic, { root: config.clientDist, prefix: '/client/', decorateReply: false, wildcard: false, index: false });
    let cRaw = fs.readFileSync(clientIndexPath, 'utf8'); let cMtime = fs.statSync(clientIndexPath).mtimeMs;
    const freshClientIndex = () => { try { const m = fs.statSync(clientIndexPath).mtimeMs; if (m !== cMtime) { cRaw = fs.readFileSync(clientIndexPath, 'utf8'); cMtime = m; } } catch {} return cRaw; };
    serveClientIndex = (reply, base) => reply.type('text/html').header('Cache-Control', 'no-store').send(freshClientIndex().replace('<head>', `<head><script>window.__CLIENT_BASE__=${JSON.stringify(base)};</script>`));
    // sur tout hôte : /client et /client/<route react> → index (les assets /client/assets/* sont servis par @fastify/static)
    const clientSpa = (req, reply) => {
      if (!portalEnabled() || !wantsHtml(req)) return reply.code(404).send(wantsHtml(req) ? 'Not found' : { error: 'Not found' });
      if (looksAsset(req.url)) return reply.code(404).send('Not found');
      return serveClientIndex(reply, isClientHost(req) ? '/' : '/client');
    };
    app.get('/client', clientSpa);
    app.get('/client/*', clientSpa);
  }
  // Domaine dédié (client_portal_domain) : « / » et toute route inconnue non-API → index de l'espace client ; le panel admin n'y est pas servi
  const clientHostFallback = (req, reply) => {
    if (serveClientIndex && portalEnabled() && wantsHtml(req) && !req.url.startsWith('/api/') && !req.url.startsWith('/client/api/') && !looksAsset(req.url)) return serveClientIndex(reply, '/');
    return reply.code(404).send(wantsHtml(req) ? 'Not found' : { error: 'Not found' });
  };


// ---- API panel (main uniquement) ----
if (!config.isEdge) {
  await app.register(async (api) => {
    await api.register(authRoutes, { prefix: '/auth' });
    await api.register(dashboardRoutes, { prefix: '/dashboard' });
    await api.register(streamRoutes, { prefix: '/streams' });
    await api.register(categoryRoutes, { prefix: '/categories' });
    await api.register(profileRoutes, { prefix: '/profiles' });
    await api.register(movieRoutes, { prefix: '/movies' });
    await api.register(seriesRoutes, { prefix: '/series' });
    await api.register(episodeRoutes, { prefix: '/episodes' });
    await api.register(tmdbRoutes, { prefix: '/tmdb' });
    await api.register(importRoutes, { prefix: '/import' });
    await api.register(epgRoutes, { prefix: '/epg' });
    await api.register(lineRoutes, { prefix: '/lines' });
    await api.register(diagnoseRoutes, { prefix: '/lines' });
    await api.register(packageRoutes, { prefix: '/packages' });
    await api.register(bouquetRoutes, { prefix: '/bouquets' });
    await api.register(userRoutes, { prefix: '/users' });
    await api.register(serverRoutes, { prefix: '/servers' });
    await api.register(providerRoutes, { prefix: '/providers' });
    await api.register(agentRoutes, { prefix: '/agent' });
    await api.register(securityRoutes, { prefix: '/security' });
    await api.register(settingsRoutes, { prefix: '/settings' });
    await api.register(logRoutes, { prefix: '/logs' });
    await api.register(ticketRoutes, { prefix: '/tickets' });
    await api.register(watchUrlRoutes, { prefix: '/watch-urls' });
    await api.register(vodInboxRoutes, { prefix: '/vod-inbox' });
    await api.register(vodFolderRoutes, { prefix: '/vod-folders' });
    await api.register(recordingRoutes, { prefix: '/recordings' });
    await api.register(checkerRoutes, { prefix: '/checker' });
    await api.register(searchRoutes, { prefix: '/search' });
    await api.register(unifiedLogRoutes, { prefix: '/logs' });
    await api.register(backupRoutes, { prefix: '/backup' });
    await api.register(updateRoutes, { prefix: '/updates' });
    await api.register(eventRoutes, { prefix: '/events' });
    await api.register(migrationRoutes, { prefix: '/migration' });
    await api.register(statsRoutes, { prefix: '/stats' });
    await api.register(statsPages, { prefix: '/stats' });
    await api.register(domainRoutes, { prefix: '/domains' });
    await api.register(pushRoutes, { prefix: '/push' });
    await api.register(mailRoutes, { prefix: '/mail' });
    await api.register(setupRoutes, { prefix: '/setup' });
    await api.register(clientRequests, { prefix: '/requests' });
    await api.register(adRoutes, { prefix: '/ads' });
    await api.register(vodIntroRoutes, { prefix: '/vod-intro' });
    await api.register(monitorRoutes, { prefix: '/monitors' });
    await api.register(siteRoutes, { prefix: '/site' });
    await api.register(landingRoutes, { prefix: '/landing' });
    await api.register(servicesRoutes, { prefix: '/services' });

    // ---- WebSocket temps réel : un seul calcul de tick partagé par tous les clients connectés ----
    const sockets = new Set();
    const broadcast = (type, data, filter, map) => { const msg = JSON.stringify({ type, data }); for (const s of sockets) { if (!filter || filter(s.user)) { try { s.send(map ? JSON.stringify({ type, data: map(s.user, data) }) : msg); } catch {} } } };
    // 3.25 — un compte non admin ne reçoit ni le total des connexions du panel, ni les serveurs (sauf s'il les gère, avec ses sous-droits)
    const tickFor = (u, d) => (isAdminUser(u) ? d : { ts: d.ts, servers: hasPermission(u, 'servers_manage') ? maskDeep('server', u, d.servers) : [] });
    redisSub.on('message', (channel, msg) => {
      if (!sockets.size) return;
      try {
        if (channel === 'logs') broadcast('log', JSON.parse(msg), (u) => ['superadmin', 'admin'].includes(u.role));
        if (channel === 'streams:changed') { const d = JSON.parse(msg); broadcast('streams', Array.isArray(d) ? d : [d], (u) => ['superadmin', 'admin'].includes(u.role)); }
      } catch {}
    });
    // fréquence réglable (Paramètres généraux → live_refresh_seconds, 2 à 60 s) : relue à chaque tour, sans redémarrage
    const tickLoop = async () => {
      setTimeout(tickLoop, Math.min(60, Math.max(2, Number(getSetting('live_refresh_seconds', 5)) || 5)) * 1000).unref();
      if (!sockets.size) return;
      try {
        const servers = [];
        for (const s of await query('SELECT id, name, type, status FROM servers WHERE enabled = true ORDER BY id').then((r) => r.rows)) {
          const st = await redis.hgetall(`server:${s.id}:stats`);
          servers.push({ ...s, stats: st && st.ts ? Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v !== '' && !isNaN(v) ? Number(v) : v])) : null });
        }
        const connections = await redis.scard('conns:all');
        broadcast('tick', { servers, connections, ts: Date.now() }, null, tickFor);
      } catch {}
    };
    tickLoop();
    api.get('/ws', { websocket: true }, (socket, req) => {
      let user = null;
      try { user = api.jwt.verify(new URL(req.url, 'http://x').searchParams.get('token') || ''); } catch {}
      if (!user || user.type !== 'access') { socket.close(4001, 'unauthorized'); return; }
      // 3.14.2 — le compte est vérifié en base (actif, rôle actuel) et le canal se ferme à l'expiration du jeton : le navigateur se reconnecte
      // avec un jeton frais. Avant, un compte désactivé ou rétrogradé gardait les journaux en direct tant que l'onglet restait ouvert.
      const until = setTimeout(() => { try { socket.close(4001, 'expired'); } catch {} }, Math.max(1000, Number(user.exp) * 1000 - Date.now())); until.unref?.();
      one('SELECT status, role, permissions, group_permissions FROM users WHERE id=$1', [user.id]).then(async (u) => {
        if (!u || u.status !== 'active') { try { socket.close(4001, 'unauthorized'); } catch {} return; }
        user.role = u.role; user.permissions = u.permissions || {}; user.group_permissions = u.group_permissions || null;
        user.ancestors = isAdminUser(user) ? [] : await ancestorsOf(user.id);
        socket.user = user; sockets.add(socket);
      }).catch(() => { try { socket.close(1011, 'error'); } catch {} });
      socket.on('close', () => { clearTimeout(until); sockets.delete(socket); });
      socket.on('error', () => sockets.delete(socket));
    });
  }, { prefix: '/api' });

  // ---- Espace client : API (/client/api) + SPA (build Vite dist-client, base /client/) ----
  await app.register(clientPortalRoutes, { prefix: '/client/api' });
  await app.register(clientCatalogRoutes, { prefix: '/client/api' }); // lecteur web : catalogue + POST /play (main uniquement)
  // ---- Frontend (build Vite) ----
  if (fs.existsSync(config.frontendDist)) {
    await app.register(fastifyStatic, { root: config.frontendDist, prefix: '/', wildcard: false, index: false });
    const indexPath = path.join(config.frontendDist, 'index.html');
    let indexRaw = fs.readFileSync(indexPath, 'utf8'); let indexMtime = fs.statSync(indexPath).mtimeMs;
    const freshIndex = () => { try { const m = fs.statSync(indexPath).mtimeMs; if (m !== indexMtime) { indexRaw = fs.readFileSync(indexPath, 'utf8'); indexMtime = m; } } catch {} return indexRaw; }; // rebuild du frontend sans redémarrage
    // Access code : quand panel_access_code est défini, le panel n'est servi que sous /<code>/ ;
    // « / » et les autres chemins renvoient 404, et le login exige le cookie posé en visitant /<code>/.
    const accessCode = () => String(getSetting('panel_access_code', '') || '').trim();
    // Domaine admin (main) : quand défini, le panel n'est servi que sur ce nom d'hôte (les flux / API lecteurs restent partout)
    const adminDomain = () => String(getSetting('admin_domain', '') || '').trim().toLowerCase();
    // jamais de panel admin sur le domaine dédié de l'espace client
    const hostOk = (req) => { if (isClientHost(req)) return false; const ad = adminDomain(); if (!ad && !roleDomains('admin').length) return true; const h = String(req.headers.host || '').split(':')[0].toLowerCase(); return h === ad || roleDomains('admin').includes(h) || h === 'localhost' || /^[\d.]+$|^\[/.test(h); }; // accès par IP toujours possible (porte de secours)
    app.addHook('onRequest', async (req, reply) => {
      if (!config.isEdge && (req.url.startsWith('/api/auth/login') || req.url.startsWith('/api/auth/refresh')) && !hostOk(req)) return reply.code(404).send({ error: 'Not found' });
    });
    // Manifest PWA (start_url tient compte de l'access code) + service worker servi sans cache
    app.get('/manifest.webmanifest', (req, reply) => {
      const name = getSetting('panel_name', 'NetCast'); const code = accessCode();
      return reply.type('application/manifest+json').header('Cache-Control', 'no-store').send({ name, short_name: name.slice(0, 12), start_url: code ? `/${code}/` : '/', scope: '/', display: 'standalone', orientation: 'portrait', background_color: '#0b0f17', theme_color: '#0b0f17', lang: 'fr',
        icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] });
    });
    const serveIndex = (reply, base) => {
      const html = freshIndex().replace('<head>', `<head><script>window.__BASE__=${JSON.stringify(base)};</script>`);
      if (base !== '/') reply.header('Set-Cookie', `pac=${encodeURIComponent(base.slice(1))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      return reply.type('text/html').header('Cache-Control', 'no-store').send(html);
    };
    // Page d'accueil publique (builder « Page d'accueil ») : servie sur « / » quand l'access code masque le panel, et toujours sur /landing
    const serveLanding = async (req, reply) => { const html = await landingHtml(req).catch(() => null); if (html == null) return reply.code(404).send('Not found'); return reply.type('text/html').header('Cache-Control', 'no-store').send(html); };
    app.get('/landing', (req, reply) => (isClientHost(req) ? clientHostFallback(req, reply) : serveLanding(req, reply)));
    app.get('/', (req, reply) => (isClientHost(req) ? clientHostFallback(req, reply) : accessCode() || !hostOk(req) ? serveLanding(req, reply) : serveIndex(reply, '/')));
    // SPA fallback : toute route inconnue non-API renvoie l'index (react-router) — sur le domaine client, celui de l'espace client
    app.setNotFoundHandler((req, reply) => {
      if (isClientHost(req)) return clientHostFallback(req, reply);
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/client/') && (req.headers.accept || '').includes('text/html')) {
        if (!hostOk(req)) return reply.code(404).send('Not found');
        const code = accessCode();
        const first = req.url.split('?')[0].split('/')[1] || '';
        if (!code) return serveIndex(reply, '/');
        if (accessCodes().some((c) => c.code === first)) return serveIndex(reply, '/' + first); // code principal ou code supplémentaire (3.3)
        return reply.code(404).send('Not found');
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  } else {
    app.get('/landing', async (req, reply) => { const html = await landingHtml(req).catch(() => null); return html == null ? reply.code(404).send('Not found') : reply.type('text/html').send(html); });
    app.get('/', async (req, reply) => (isClientHost(req) ? clientHostFallback(req, reply) : { name: 'NetCast API', hint: 'frontend non compilé : lancez install.sh' }));
    app.setNotFoundHandler((req, reply) => (isClientHost(req) ? clientHostFallback(req, reply) : reply.code(404).send({ error: 'Not found' })));
  }
}

if (config.isEdge) {
  // edge : « / » et routes inconnues → espace client si l'hôte a ce rôle (et que l'edge l'héberge), sinon 404
  app.get('/', async (req, reply) => (isClientHost(req) ? clientHostFallback(req, reply) : reply.code(404).send(wantsHtml(req) ? 'Not found' : { error: 'Not found' })));
  app.setNotFoundHandler((req, reply) => (isClientHost(req) ? clientHostFallback(req, reply) : reply.code(404).send(wantsHtml(req) ? 'Not found' : { error: 'Not found' })));
}

app.get('/health', async () => ({ ok: true, server_id: config.serverId, edge: config.isEdge, streams: sm.runningIds().length, role: ROLE, worker: cluster.isWorker ? cluster.worker.id : 0 }));

// socket Unix nginx : dossier + socket périmé nettoyés par le processus principal / unique avant toute écoute (les workers
// obtiennent le handle du principal ; il ne doit pas rester de fichier d'une instance précédente)
if (config.apiSocket && !cluster.isWorker && listenFd == null) { try { fs.mkdirSync(path.dirname(config.apiSocket), { recursive: true }); } catch {} try { fs.unlinkSync(config.apiSocket); } catch {} }

// ---- Profil CPU (Diagnostic) : dans ce processus, ou dans un worker API via IPC ----
const profileWaiters = new Map();
export async function profileHere(target = 'worker', seconds = 15) {
  const { cpuProfile } = await import('./lib/profile.js');
  const workers = Object.values(cluster.workers || {}).filter((w) => w.isConnected());
  if (target === 'worker' && ROLE === 'primary' && workers.length) {
    const w = workers[Math.floor(Math.random() * workers.length)]; const nonce = Math.random().toString(36).slice(2, 10);
    return new Promise((resolve) => { profileWaiters.set(nonce, resolve); setTimeout(() => { if (profileWaiters.delete(nonce)) resolve({ error: 'worker sans réponse' }); }, (Number(seconds) || 15) * 1000 + 15000); w.send({ profileReq: { nonce, seconds } }); });
  }
  return cpuProfile(seconds);
}
if (cluster.isWorker) process.on('message', async (msg) => { if (msg?.profileReq) { const { cpuProfile } = await import('./lib/profile.js'); const result = await cpuProfile(msg.profileReq.seconds).catch((e) => ({ error: e.message })); try { process.send({ profileReply: { nonce: msg.profileReq.nonce, result } }); } catch {} } });

// ---- Pub/Sub Redis ----
await loadLiveAds(); // pubs en cours (reprise après redémarrage d'un processus)
await redisSub.subscribe('logs', 'streams:changed', 'settings:changed', 'lines:changed', 'security:changed', 'geoip:updated', ADS_CHANNEL, ...(ownsStreams ? [`server:${config.serverId}:cmd`] : []));
let settingsTimer = null; // regroupe les rafales de modifications (une clé = un message)
redisSub.on('message', async (channel, msg) => {
  if (channel === ADS_CHANNEL) { handleAdsMessage(msg).catch(() => {}); return; }
  if (channel === 'lines:changed') { clearLocalAuthCache(); return; }
  // 3.22.0 — règle de sécurité modifiée sur le main : rechargée tout de suite dans chaque processus de chaque serveur (avant : au plus 15 s plus tard)
  if (channel === 'security:changed') { import('./plugins/security.js').then((m) => m.refreshSecurityLists(true)).catch(() => {}); return; }
  if (channel === 'geoip:updated') { initGeoIp().then(async (g) => { app.log.info({ geo: g }, 'GeoIP rechargé'); const b = await import('./services/ip2asnBase.js'); if (cluster.isPrimary) await b.ip2asnTick(); await b.loadIp2asn(); if (cluster.isPrimary) (await import('./services/geoUpdate.js')).reportGeo(); }).catch(() => {}); }
  if (channel === 'settings:changed') { clearTimeout(settingsTimer); settingsTimer = setTimeout(() => loadSettings(true).then(() => { import('./services/ip2asnBase.js').then((m) => m.applyAsnOrder()).catch(() => {}); if (ownsStreams) (config.isEdge ? loadOffairIds() : syncOffairStreams()).catch(() => {}); else loadOffairIds().catch(() => {}); }).catch(() => {}), 1500); }
  if (channel === `server:${config.serverId}:cmd`) {
    try {
      const { cmd, id, manual, nonce, target, seconds } = JSON.parse(msg);
      if (cmd === 'echo') { lastEcho = Date.now(); return; }
      const fail = (what) => (e) => sysLog('stream', `#${id} : ${what} demandé par le main a échoué sur ce serveur (${config.serverId}) : ${e.message}`, { level: 'error', meta: { stream_id: id, server_id: config.serverId } });
      if (cmd === 'self-update' && config.isEdge) {
        sysLog('server', `Mise à jour automatique demandée par le main (version ${config.version} → ${manual || '?'})`, { meta: { server_id: config.serverId } });
        const { spawn } = await import('node:child_process');
        const child = spawn('sudo', ['-n', '/usr/local/sbin/iptv-panel-helper', 'self-update'], { detached: true, stdio: 'ignore' }); child.unref();
        return;
      }
      if (cmd === 'log') { await redis.set(`stream:${id}:log:${nonce}`, sm.logTail(Number(id), 20000) || `(aucun log FFmpeg pour #${id} sur le serveur ${config.serverId} — flux jamais démarré ici)`, 'EX', 30); return; }
      if (cmd === 'procs') { const { procSnapshot } = await import('./lib/procList.js'); await redis.set(`server:${config.serverId}:procs:${nonce}`, JSON.stringify(await procSnapshot()), 'EX', 30); return; }
      if (cmd === 'kill-proc') { const { killProc } = await import('./lib/procList.js'); let r; try { r = killProc(JSON.parse(msg).pid); } catch (e) { r = { error: e.message }; } await redis.set(`server:${config.serverId}:kill:${nonce}`, JSON.stringify(r), 'EX', 30); return; }
      if (cmd === 'ip-test') { const p = JSON.parse(msg); const { ipTest } = await import('./services/ipTest.js'); const r = await ipTest({ ip: p.ip, line: p.line }).catch((e) => ({ error: e.message })); await redis.set(`server:${config.serverId}:iptest:${nonce}`, JSON.stringify(r), 'EX', 30); return; }
      if (cmd === 'geoip-update') { const { updateGeoHere } = await import('./services/geoUpdate.js'); updateGeoHere().catch(() => {}); return; }
      if (cmd === 'perf') { const { perfSnapshot } = await import('./lib/perf.js'); await redis.set(`server:${config.serverId}:perf:${nonce}`, JSON.stringify(await perfSnapshot()), 'EX', 30); return; }
      if (cmd === 'profile') { const r = await profileHere(target, seconds).catch((e) => ({ error: e.message })); await redis.set(`server:${config.serverId}:profile:${nonce}`, JSON.stringify(r), 'EX', 120); return; }
      if (cmd === 'ping') { await redis.set(`server:${config.serverId}:pong:${nonce}`, JSON.stringify({ server_id: config.serverId, version: config.version, edge: config.isEdge, streams: sm.runningIds().length, ts: Date.now() }), 'EX', 30); return; }
      if (cmd === 'stop') { sysLog('stream', `#${id} : arrêt demandé par le main → serveur ${config.serverId}`, { meta: { stream_id: id } }); sm.stop(id); }
      if (cmd === 'start') { sysLog('stream', `#${id} : démarrage demandé par le main → serveur ${config.serverId}`, { meta: { stream_id: id } }); sm.start(id, { manual: manual !== false }).catch(fail('démarrage')); }
      if (cmd === 'restart') { sysLog('stream', `#${id} : redémarrage demandé par le main → serveur ${config.serverId}`, { meta: { stream_id: id } }); sm.restart(id).catch(fail('redémarrage')); }
    } catch (e) { sysLog('stream', `Commande main illisible : ${e.message}`, { level: 'warn' }); }
  }
});

// Chien de garde pub/sub : on s'envoie un « echo » toutes les 20 s ; s'il n'arrive plus pendant 60 s, l'abonnement est mort
// (connexion coupée silencieusement par un NAT/pare-feu) → reconnexion forcée, sinon les commandes du main n'arrivent plus jamais.
let lastEcho = Date.now();
if (ownsStreams) setInterval(async () => {
  await redis.publish(`server:${config.serverId}:cmd`, JSON.stringify({ cmd: 'echo' })).catch(() => {});
  if (Date.now() - lastEcho > 60_000) {
    lastEcho = Date.now();
    sysLog('server', `Abonnement Redis (commandes du main) muet depuis 60 s sur le serveur ${config.serverId} : reconnexion forcée`, { level: 'warn', meta: { server_id: config.serverId } });
    try { redisSub.disconnect(true); } catch {}
  }
}, 20_000).unref();

// ---- Services (uniquement dans le processus qui possède les flux) ----
if (ownsStreams) {
  sm.startMaintenance();
  sm.startWebVod(); // sessions VOD HLS du lecteur web : nettoyage des sessions précédentes + GC
  startArchivePurge();
  import('./services/archiveStorage.js').then((m) => m.startArchiveStorage()).catch((e) => console.warn('archiveStorage :', e.message)); // stockage SFTP des archives (v1.1.3)
  startStatsReporter();
  import('./services/ip2asnBase.js').then((m) => m.startIp2asn()).catch((e) => console.warn('ip2asn :', e.message)); // dépôt, téléchargement hebdomadaire (main), reprise de la base du main (edges)
  import('./services/geoUpdate.js').then((m) => { m.reportGeo(); m.startGeoAutoUpdate(); }).catch((e) => console.warn('geoUpdate :', e.message)); // bases pays / ASN de ce serveur (3.22.0)
  if (!config.isEdge) import('./services/serverService.js').then((m) => m.realignMainAddress()).catch((e) => console.warn('realignMainAddress :', e.message)); // base restaurée depuis un autre serveur (v1.1.13)
  if (!config.isEdge) { startReachability(); startRequestAutoClose(); startEpgScheduler(); startCron(); startVodFoldersScheduler(); startRecordings(); startActivityRollup(); startAsnLists(); startDiscordStatus(); startAlerts(); startEvents(); import('./services/progress.js').then((m) => m.startProgressFlush()); setTimeout(() => ensureActivityIndexes(), 60_000).unref(); startBackupScheduler(); startUpdateCheck(); startWatchStats(); startSslRenewal(); startEdgeAutoUpdate(); startEdgeAlerts(); await ensureVapid().catch((e) => app.log.warn(`VAPID : ${e.message}`)); }
}

// ---- Démarrage ----
try {
  if (servesHttp) {
    trackSockets(app.server, liveSockets); // avant l'écoute : une connexion peut arriver dès l'ouverture
    await app.listen({ port: config.port, host: config.host }); bootStep(ROLE === 'worker' ? `worker ${cluster.worker.id} en écoute` : 'API en écoute');
    // Socket Unix pour nginx (deploy/nginx.conf : upstream unix:/run/iptv-panel/api.sock, repli 127.0.0.1:3000) : évite la pile
    // TCP loopback entre nginx et Node — à 2 Gbit/s de relais TS, c'est une part importante du CPU « système » des workers.
    // Même routeur Fastify ; les WebSocket (/api/ws) restent sur le port TCP (nginx les y envoie).
    if (config.apiSocket) {
      try {
        const http = await import('node:http');
        const srv2 = http.createServer({ keepAliveTimeout: 65000 }, (req, res) => app.routing(req, res));
        srv2.on('clientError', (e, sock) => { try { sock.destroy(); } catch {} });
        trackSockets(srv2, liveSockets); // avant l'écoute : les requêtes qui attendaient dans le socket de systemd arrivent dès l'ouverture
        const listenOn = (target) => new Promise((res, rej) => { srv2.once('error', rej); srv2.listen(target, () => { srv2.off('error', rej); res(); }); });
        let onFd = listenFd != null;
        if (onFd) { try { await listenOn({ fd: listenFd, backlog: 4096 }); } catch (e) { onFd = false; app.log.error(`socket tenu par systemd inutilisable (${e.message}) : écoute directe sur ${config.apiSocket}`); try { fs.unlinkSync(config.apiSocket); } catch {} } }
        if (!onFd) { await listenOn(config.apiSocket); try { fs.chmodSync(config.apiSocket, 0o666); } catch {} }
        unixServer = srv2; bootStep(`API en écoute sur ${config.apiSocket}`);
      } catch (e) { app.log.warn(`socket Unix ${config.apiSocket} indisponible (${e.message}) : nginx utilisera 127.0.0.1:${config.port}`); }
    }
    if (config.isEdge && (!cluster.isWorker || cluster.worker?.id === 1)) { const { announceBooted } = await import('./services/loadBalancer.js'); announceBooted(); }
  }
  if (ownsStreams) {
    sysLog('system', `Serveur ${config.isEdge ? 'edge' : 'main'} #${config.serverId} démarré${ROLE === 'primary' ? ` (cluster : ${wantedWorkers} worker(s) API)` : ` sur ${config.host}:${config.port}`} (${Date.now() - bootT0} ms)`);
    await sm.bootPermanentStreams(); bootStep('flux permanents relancés / adoptés');
    if (listenFd == null && config.apiSocket && fs.existsSync('/usr/local/sbin/iptv-panel-helper')) { const { execFile } = await import('node:child_process'); execFile('sudo', ['-n', '/usr/local/sbin/iptv-panel-helper', 'units'], { timeout: 30000 }, () => {}); }
    (config.isEdge ? loadOffairIds() : syncOffairStreams()).catch((e) => app.log.warn(e, 'offair sync'));
    if (config.isEdge) syncAllAds().catch(() => {}); else { startAdScheduler(); startMonitoring(); }
  }
  if (ROLE === 'primary') {
    // RPC + miroir d'état pour les workers, puis lancement des workers (après migrations et adoption des flux)
    sm.registerClusterRpc(registerRpc, setStateProvider);
    registerRpc('ping', () => 'pong');
    registerRpc('sys.profile', (seconds) => import('./lib/profile.js').then((m) => m.cpuProfile(seconds)));
    // profil CPU d'un worker demandé par le principal (commande edge « profile » cible worker) : réponse par IPC
    cluster.on('message', (w, msg) => { if (msg?.profileReply) { const p = profileWaiters.get(msg.profileReply.nonce); if (p) { profileWaiters.delete(msg.profileReply.nonce); p(msg.profileReply.result); } } });
    setInterval(broadcastState, 1000).unref();
    cluster.on('listening', (w) => { broadcastState(); });
    broadcastState(); primaryReady(); bootStep('principal prêt (RPC ouvert aux workers)');
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

const shutdown = async (sig) => {
  if (shuttingDown) return; shuttingDown = true;
  if (ROLE !== 'worker') app.log.info(`${sig} : arrêt du panel (les flux FFmpeg continuent et seront adoptés au redémarrage)`);
  // cluster : systemd n'envoie SIGTERM qu'au principal (KillMode=process) → on arrête nous-mêmes les workers
  if (ROLE === 'primary') for (const w of Object.values(cluster.workers || {})) { try { w.process.kill('SIGTERM'); } catch {} }
  // app.close() attend la fin de TOUTES les connexions ouvertes (lecteurs .ts, websockets) : ça ne finit jamais et systemd
  // devait tuer le processus après son délai (20-90 s à chaque redémarrage / mise à jour). On coupe net après 2 s maximum.
  const hard = setTimeout(() => process.exit(0), 2000);
  try {
    sm.stopAllVodSessions();
    if (unixServer) { try { unixServer.closeAllConnections?.(); unixServer.close(); } catch {} }
    await sm.shutdownAll({ keep: process.env.STOP_STREAMS !== 'true' });
    // connexions keep-alive / WebSocket coupées tout de suite : sinon app.close() attendait systématiquement la seconde de délai ci-dessous (1 s de plus à chaque mise à jour)
    try { app.server?.closeAllConnections?.(); } catch {}
    await Promise.race([app.close(), new Promise((r) => setTimeout(r, 1000))]);
    await Promise.race([pool.end(), new Promise((r) => setTimeout(r, 500))]);
    redis.disconnect(); redisSub.disconnect();
  } catch {}
  clearTimeout(hard);
  process.exit(0);
};
// ---- Fin de service d'un worker (3.17.0) ----
// Le principal s'arrête (redémarrage, mise à jour, crash) : ce worker n'accepte plus rien, ferme WebSocket et connexions inactives,
// mais garde ses lecteurs en cours (.ts, replay, films). Il s'arrête au dernier lecteur parti, ou après drain_max_minutes (2 h).
// La nouvelle version tourne à côté : elle pilote les FFmpeg et prend les nouvelles connexions. Les fiches de connexion, la limite
// par line et « Couper connexions » passent par Redis, que ce worker continue d'utiliser.
const drain = (why) => {
  if (draining) { if (why === 'SIGTERM') process.exit(0); return; } // second SIGTERM : arrêt immédiat
  draining = true; shuttingDown = true; setOrphan();
  const maxMin = Math.max(1, Number(getSetting('drain_max_minutes', 120)) || 120);
  const meta = { server_id: config.serverId };
  startDrain({
    servers: [app.server, unixServer].filter(Boolean), sockets: liveSockets, maxMs: maxMin * 60_000,
    closeExtra: () => { for (const c of app.websocketServer?.clients || []) { try { c.terminate(); } catch {} } },
    log: (n) => sysLog('server', `Redémarrage : ${n} lecteur(s) en cours restent servis par l'ancienne version (worker ${cluster.worker.id}, ${maxMin} min au plus)`, { meta }),
    exit: async (reason, cut) => {
      if (cut) await Promise.race([sysLog('server', `Ancienne version (worker ${cluster.worker.id}) : ${reason}, ${cut} lecteur(s) coupé(s)`, { level: 'warn', meta }), new Promise((r) => setTimeout(r, 1000))]).catch(() => {});
      process.exit(0);
    },
  });
};
if (ROLE === 'worker') {
  try { cluster.worker.exitedAfterDisconnect = true; } catch {} // sans cela, Node arrête le worker dès que son principal disparaît
  process.on('error', () => {}); // canal IPC fermé : un envoi au principal disparu ne doit pas arrêter ce worker
  process.on('disconnect', () => (process.env.STOP_STREAMS === 'true' ? process.exit(0) : drain('disconnect')));
}
process.on('SIGTERM', () => (ROLE === 'worker' && process.env.STOP_STREAMS !== 'true' ? drain('SIGTERM') : shutdown('SIGTERM')));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => app.log.error({ err: e }, 'unhandledRejection'));
// exception non rattrapée : on la journalise, on arrête proprement les workers (sinon ils survivent au principal, orphelins,
// en gardant des connexions PostgreSQL) et systemd relance le service
process.on('uncaughtException', (e) => {
  try { app.log.fatal({ err: e }, 'uncaughtException'); } catch {}
  if (draining) return; // worker en fin de service : il garde ses lecteurs
  if (ROLE === 'primary') for (const w of Object.values(cluster.workers || {})) { try { w.process.kill('SIGTERM'); } catch {} }
  setTimeout(() => process.exit(1), 300).unref();
});
