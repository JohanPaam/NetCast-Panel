import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { trustHop } from './lib/trustedPeers.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);

export const config = {
  env: env('NODE_ENV', 'production'),
  host: env('HOST', '127.0.0.1'),
  port: Number(env('PORT', 3000)),
  publicUrl: env('PUBLIC_URL', 'http://localhost'),     // URL publique du serveur main (utilisée dans les playlists)
  rootDir: path.resolve(__dirname, '..'),
  frontendDist: env('FRONTEND_DIST', path.resolve(__dirname, '../../frontend/dist')),
  clientDist: env('CLIENT_DIST', path.resolve(__dirname, '../../frontend/dist-client')), // SPA de l'espace client (servie sous /client/ et sur client_portal_domain)
  dataDir: env('DATA_DIR', '/var/lib/iptv-panel'),       // HLS, uploads, geoip
  hlsDir: env('HLS_DIR', '/var/lib/iptv-panel/hls'),
  db: {
    connectionString: env('DATABASE_URL', 'postgres://iptv:iptv@127.0.0.1:5432/iptv'),
    max: Number(env('DB_POOL_MAX', 40)),
  },
  redis: { url: env('REDIS_URL', 'redis://127.0.0.1:6379/0') },
  jwt: {
    secret: env('JWT_SECRET', 'change-me-in-.env'),
    accessTtl: env('JWT_ACCESS_TTL', '15m'),
    refreshTtl: env('JWT_REFRESH_TTL', '7d'),
  },
  encryptionKey: env('ENCRYPTION_KEY', 'change-me-32-bytes-hex-key-change-me-now'), // secrets SSH / TOTP
  ffmpeg: env('FFMPEG_PATH', '/usr/bin/ffmpeg'),
  ffprobe: env('FFPROBE_PATH', '/usr/bin/ffprobe'),
  version: (() => { try { return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')).version; } catch { return '?'; } })(),
  serverId: Number(env('SERVER_ID', 1)),                 // id de CE serveur dans la table servers
  isEdge: env('EDGE_MODE', 'false') === 'true',
  workers: env('CLUSTER_WORKERS', 'auto'), // auto = cœurs-1 (max 8), main comme edge ; 0 = processus unique
  mainUrl: env('MAIN_URL', ''),                           // en mode edge : URL du main
  agentToken: env('AGENT_TOKEN', ''),
  geoipDb: env('GEOIP_ASN_DB', '/var/lib/iptv-panel/geoip/GeoLite2-ASN.mmdb'),
  geoipCountryDb: env('GEOIP_COUNTRY_DB', '/var/lib/iptv-panel/geoip/GeoLite2-Country.mmdb'),
  // 'true' (défaut) : Nginx local + serveurs du panel seulement (lib/trustedPeers.js) ; un nombre : ce nombre de proxys en amont ; 'false' : aucun.
  // Avant la 3.12.1, 'true' croyait tout l'en-tête X-Forwarded-For : un client pouvait choisir son adresse IP.
  trustProxy: env('TRUST_PROXY', 'true') === 'true' ? trustHop : /^\d+$/.test(env('TRUST_PROXY', '')) ? ((n) => (addr, hop) => hop < n)(Number(env('TRUST_PROXY'))) : false,
  apiSocket: env('API_SOCKET', '/run/iptv-panel/api.sock'), // socket Unix pour nginx ('' = désactivé)
  logLevel: env('LOG_LEVEL', 'info'),
};
