// Adresses IP des serveurs du panel (main, edges) — 3.12.1, correctif de sécurité.
// Servent à deux choses : 1) /internal/* (relais entre serveurs) n'est servi qu'à ces adresses ; 2) seul un serveur du panel peut annoncer
// l'adresse d'un client dans X-Forwarded-For. Avant, n'importe quel client pouvait se faire passer pour une autre adresse IP.
// Module sans dépendance (chargé par config.js) ; la liste est tenue à jour par plugins/security.js.
let ips = new Set();
export const normIp = (ip) => String(ip || '').trim().replace(/^::ffff:/i, '').toLowerCase();
export const isLoopback = (ip) => { const a = normIp(ip); return a === '127.0.0.1' || a === '::1'; };
export const isServerIp = (ip) => ips.has(normIp(ip));
export const setServerIps = (list) => { ips = new Set([...list].map(normIp).filter(Boolean)); };
export const serverIps = () => [...ips];

/**
 * Règle de confiance pour X-Forwarded-For (Fastify trustProxy) : rang 0 = le Nginx local (toujours cru) ;
 * rang 1 = l'adresse vue par Nginx : crue seulement si c'est un serveur du panel (il relaie alors l'adresse du vrai client).
 * Toute adresse ajoutée par le client lui-même dans l'en-tête est ignorée.
 */
export const trustHop = (addr, hop) => hop === 0 || (hop === 1 && isServerIp(addr));

/** Plages Cloudflare : CF-Connecting-IP n'est accepté que si la requête vient réellement de Cloudflare */
export const CLOUDFLARE_RANGES = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

/** Masque les liens (et leurs jetons) dans un texte renvoyé à un client ou écrit dans un journal */
export const redactUrls = (s) => String(s || '').replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, '[lien masqué]');
