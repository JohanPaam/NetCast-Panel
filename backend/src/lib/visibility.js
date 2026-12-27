// 3.25 — Masquage des informations par sous-droit (lib/permissions.js), pour les revendeurs et sous-revendeurs.
// UN SEUL ENDROIT : toute réponse JSON de l'API passe par maskResponse() (hook preSerialization de server.js), qui retire
// les champs non autorisés selon l'adresse appelée. Un champ retiré n'est jamais envoyé au navigateur.
// Fichier pur (aucun accès base / Redis) : testé par test/v3250.test.mjs.
import { hasPermission } from './permissions.js';

const ADMIN_ROLES = new Set(['admin', 'superadmin']);
export const isAdminUser = (u) => !!u && ADMIN_ROLES.has(u.role);

/** Revendeurs / sous-revendeurs : jamais d'adresse IP des utilisateurs dans les réponses API (connexions, lines, activité, logs…) */
const IP_KEYS = new Set(['ip', 'last_ip', 'client_ip', 'remote_ip', 'issued_ip', 'bound_ip', 'ips', 'ip_list', 'ip_addresses', 'x_forwarded_for', 'peer_ip', 'user_ip', 'source_ip']);
export function stripIps(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 8) return v;
  if (Array.isArray(v)) return v.map((x) => stripIps(x, depth + 1));
  if (v instanceof Date) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = IP_KEYS.has(k) ? (x == null ? x : Array.isArray(x) ? [] : '') : stripIps(x, depth + 1);
  return out;
}

const each = (perm, keys) => Object.fromEntries(keys.map((k) => [k, perm]));
const NEVER = false; // jamais envoyé à un compte non admin

/** Par type de donnée : champ → sous-droit requis (tableau = tous requis, NEVER = réservé aux admins) */
export const RULES = {
  stream: {
    ...each('streams_view_clients', ['clients']),
    ...each('streams_view_state', ['started_at', 'startedAt', 'restart_count', 'restarts', 'restarts_24h', 'current_source_idx', 'sourceIdx', 'source_idx', 'next_source_idx', 'pid', 'uptime_s', 'adopted', 'scanned_at']),
    ...each('streams_view_sources', ['sources', 'sources_info', 'source_maps', 'source_type', 'source', 'web_source', 'user_agent', 'http_headers', 'custom_ffmpeg_args', 'notes', 'log', 'reason', 'platform', 'app_url']),
    last_error: ['streams_view_state', 'streams_view_sources'], // texte FFmpeg : peut citer le lien source
    ...each('streams_view_servers', ['server_ids', 'server_modes', 'relay_map', 'server_id', 'tv_archive_server_id', 'running_servers', 'relay_from', 'started_on', 'targets', 'servers', 'server', 'location']),
    ...each('streams_view_tech', ['codec_info', 'bitrate_kbps', 'transcode_profile_id', 'profile_name', 'forced_fps', 'deinterlace', 'deinterlace_mode', 'abr', 'read_native', 'stats', 'video', 'audio']),
    ...each('streams_view_archive', ['tv_archive_duration', 'tv_archive_hours', 'tv_archive_quality']),
    ...each('streams_view_bouquets', ['category_id', 'category_ids', 'category_name', 'category_names', 'bouquet_ids', 'category']),
  },
  vod: {
    ...each('vod_view_sources', ['source', 'direct_source', 'file', 'path']),
    ...each('vod_view_servers', ['server_ids', 'server_id', 'server_name']),
    ...each('vod_view_tech', ['container', 'duration_secs']),
    ...each('vod_view_bouquets', ['category_id', 'category_ids', 'category_name', 'category_names', 'bouquet_ids']),
  },
  line: {
    connections: 'conn_view',
    ...each('conn_network', ['country', 'isp', 'asn', 'ua', 'user_agent', 'datacenter', 'geo_checked']),
    ...each('conn_server', ['server_id', 'server', 'servers', 'forced_server_id']),
    ...each(NEVER, ['notes', 'tok', 'token']), // note interne de l'administrateur, jetons de lecture
  },
  stats: {
    ...each('conn_network', ['by_country', 'by_isp', 'by_device', 'countries', 'devices', 'country', 'isp', 'device']),
    ...each('conn_server', ['by_server', 'server']),
    catalog: 'stats_global',
  },
  server: {
    ...each('servers_view_network', ['host', 'private_ip', 'ssh_host', 'ssh_port', 'ssh_user', 'ssh_password', 'has_ssh_key', 'domains', 'http_port', 'http_ports', 'https_port', 'https_ports', 'rtmp_port', 'base', 'tried', 'candidates', 'hostname', 'net_iface', 'network_interface', 'ssl_info']),
    ...each('servers_view_load', ['stats', 'live', 'now', 'margins', 'peaks', 'clients', 'net_out', 'cpu', 'ram', 'net', 'streams_running']),
  },
  epg: {
    ...each('epg_manage', ['url', 'last_status', 'source_name']), // l'adresse d'une source EPG contient souvent les identifiants du fournisseur
    clients: 'streams_view_clients',
  },
  log: { ...each('logs_view_detail', ['message', 'meta']) },
  profile: { ffmpeg_args: NEVER },
};
RULES.rec = { ...RULES.vod, error: 'vod_view_sources' };
// API par clé (/api.php) : mêmes règles que les lines du panel, avec les noms de champs de cette API
RULES.api = { ...each('conn_network', ['country', 'isp', 'asn', 'ua', 'user_agent', 'datacenter', 'geo_checked']), ...each('conn_server', ['server_id', 'force_server_id']), ...each(NEVER, ['admin_notes', 'tok', 'token']) };

/** Adresse de l'API → type de donnée */
const PREFIX = [
  ['/api/streams', 'stream'], ['/api/movies', 'vod'], ['/api/series', 'vod'], ['/api/episodes', 'vod'], ['/api/import', 'vod'], ['/api/recordings', 'rec'],
  ['/api/lines', 'line'], ['/api/dashboard', 'line'], ['/api/stats', 'stats'], ['/api/servers', 'server'], ['/api/epg', 'epg'], ['/api/logs', 'log'], ['/api/profiles', 'profile'],
];
export function typeOf(url) {
  const path = String(url || '').split('?')[0];
  for (const [p, type] of PREFIX) if (path === p || path.startsWith(p + '/')) return type;
  return null;
}

const allowed = (user, perm) => (perm === NEVER ? false : Array.isArray(perm) ? perm.every((p) => hasPermission(user, p)) : hasPermission(user, perm));

/** Champs masqués pour ce compte et ce type de donnée (Set vide pour un admin) */
export function hiddenKeys(type, user) {
  const out = new Set();
  if (isAdminUser(user)) return out;
  for (const [k, perm] of Object.entries(RULES[type] || {})) if (!allowed(user, perm)) out.add(k);
  return out;
}

function strip(v, hidden, depth) {
  if (!v || typeof v !== 'object' || depth > 8 || v instanceof Date || Buffer.isBuffer(v)) return v;
  if (Array.isArray(v)) return v.map((x) => strip(x, hidden, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!hidden.has(k)) out[k] = strip(x, hidden, depth + 1);
  return out;
}

/** Retire d'une réponse (objet, liste, imbriqué) les champs masqués pour ce compte */
export function maskDeep(type, user, payload) {
  const hidden = hiddenKeys(type, user);
  return hidden.size ? strip(payload, hidden, 0) : payload;
}

/** Liste des serveurs pour un compte qui ne les gère pas : seulement de quoi nommer un serveur dans une liste déroulante */
const PICK = ['id', 'name', 'type', 'enabled', 'status'];
const pickServer = (s) => Object.fromEntries(PICK.filter((k) => k in s).map((k) => [k, s[k]]));
export const canNameServers = (user) => ['servers_manage', 'streams_view_servers', 'vod_view_servers', 'conn_server'].some((p) => hasPermission(user, p));
function maskServers(user, payload) {
  if (hasPermission(user, 'servers_manage')) return maskDeep('server', user, payload);
  if (!payload || typeof payload !== 'object') return payload;
  const ok = canNameServers(user);
  if (Array.isArray(payload)) return ok ? payload.map(pickServer) : [];
  if (Array.isArray(payload.rows)) return { ...payload, rows: ok ? payload.rows.map(pickServer) : [], total: ok ? payload.total : 0 };
  return ok && 'id' in payload ? pickServer(payload) : {};
}

/** Liste générique des serveurs : colonnes interdites au tri, au filtre et à la recherche pour ce compte */
export function serverColTest(user) {
  if (isAdminUser(user)) return null;
  return hasPermission(user, 'servers_manage') ? hiddenTest('server', user) : (col) => !PICK.includes(String(col).replace(/^servers\./, ''));
}

/**
 * Point unique : réponse de l'API (/api/…) pour un compte connecté. Les admins et superadmins reçoivent tout.
 * Les réponses d'erreur (4xx, 5xx) ne sont pas touchées : leur champ « error » doit rester lisible.
 */
export function maskResponse(user, url, payload, status = 200) {
  if (!user || isAdminUser(user) || !payload || typeof payload !== 'object') return payload;
  const out = stripIps(payload);
  if (status >= 400) return out;
  const type = typeOf(url);
  if (!type) return out;
  return type === 'server' ? maskServers(user, out) : maskDeep(type, user, out);
}

/**
 * Tri, filtre et recherche : un champ masqué ne doit pas pouvoir être deviné.
 * Renvoie un test « cette colonne (ou cette expression SQL de recherche) est-elle interdite à ce compte ? », ou null pour un admin.
 */
export function hiddenTest(type, user, extra = []) {
  if (isAdminUser(user)) return null;
  const hidden = new Set([...hiddenKeys(type, user), ...extra]);
  if (!hidden.size) return null;
  const words = (s) => String(s || '').toLowerCase().match(/[a-z_]+/g) || [];
  return (col) => words(col).some((w) => hidden.has(w));
}
