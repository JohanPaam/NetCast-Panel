// Permissions granulaires des utilisateurs du panel (v2.9.1).
//  - Catalogue PERMISSIONS : clé, groupe, libellé (le frontend affiche le même catalogue, servi par GET /api/users/permissions).
//  - Défaut par rôle : superadmin = tout (non restreignable) ; admin = tout ; reseller / subreseller = rien.
//  - Groupe (v3.2) : users.group_id → user_groups.permissions (toutes les clés), copié dans users.group_permissions ; remplace le défaut du rôle.
//  - Surcharge par utilisateur : colonne users.permissions (JSONB { clé: true|false }). Une clé absente = défaut du rôle.
//    → on peut RETIRER des droits à un admin (ex. interdire la suppression de flux) ou en DONNER à un revendeur (ex. redémarrer un flux).
//  - Sous-droits (v3.25) : droits « par information affichée », pour les revendeurs et sous-revendeurs uniquement.
//      · `sub` d'un droit « Voir … » : n'existe que si le droit principal est accordé ;
//      · groupes marqués `info` : pages ouvertes à tout revendeur (lines, connexions, statistiques) ;
//      · défaut d'un revendeur : accordé, sauf `sensitive` (liens sources, chemins de fichiers, serveurs) = masqué ;
//      · un admin ou superadmin a toujours tous les sous-droits du droit principal qu'il possède ;
//      · un compte n'a jamais un droit que son revendeur parent n'a pas (user.ancestors, chargé par plugins/auth.js).
const ADMIN_ROLES = new Set(['admin', 'superadmin']);

export const PERMISSIONS = [
  { group: 'Streams live & radios', items: [
    { key: 'streams_view', label: 'Voir les flux (liste, état)', sub: [
      { key: 'streams_view_clients', label: 'Nombre de spectateurs' },
      { key: 'streams_view_state', label: 'Durée de fonctionnement et état détaillé (redémarrages, source en cours)' },
      { key: 'streams_view_sources', label: 'Liens sources, fournisseur et notes', sensitive: true },
      { key: 'streams_view_servers', label: 'Serveurs qui diffusent', sensitive: true },
      { key: 'streams_view_tech', label: 'Informations techniques (codec, débit, résolution, images par seconde)' },
      { key: 'streams_view_archive', label: 'Réglages de replay et taille d\'archive' },
      { key: 'streams_view_bouquets', label: 'Bouquets et catégories' },
    ] },
    { key: 'streams_create', label: 'Créer des flux' },
    { key: 'streams_edit', label: 'Modifier les paramètres d\'un flux' },
    { key: 'streams_sources', label: 'Modifier les sources d\'un flux (ajout, ordre, suppression)' },
    { key: 'streams_delete', label: 'Supprimer des flux' },
    { key: 'streams_start_stop', label: 'Démarrer / arrêter un flux' },
    { key: 'streams_restart', label: 'Redémarrer un flux' },
    { key: 'streams_bulk', label: 'Actions de masse (modifier, déplacer, réordonner, serveurs)' },
    { key: 'streams_logs', label: 'Voir les logs et l\'historique des redémarrages' },
    { key: 'streams_tools', label: 'Outils : analyser, tester, aperçu, scanner les sources' },
    { key: 'streams_archive', label: 'Gérer les archives catch-up' },
    { key: 'streams_import', label: 'Importer des playlists M3U' },
  ] },
  { group: 'VOD (films, séries, épisodes)', items: [
    { key: 'vod_view', label: 'Voir le catalogue VOD', sub: [
      { key: 'vod_view_sources', label: 'Liens sources et chemins de fichiers', sensitive: true },
      { key: 'vod_view_servers', label: 'Serveur qui héberge', sensitive: true },
      { key: 'vod_view_tech', label: 'Informations techniques (format, durée)' },
      { key: 'vod_view_bouquets', label: 'Bouquets et catégories' },
    ] },
    { key: 'vod_create', label: 'Ajouter des films / séries / épisodes' },
    { key: 'vod_edit', label: 'Modifier films / séries / épisodes (fiches TMDB incluses)' },
    { key: 'vod_delete', label: 'Supprimer films / séries / épisodes' },
    { key: 'vod_import', label: 'Boîte VOD, dossiers surveillés et import massif' },
  ] },
  { group: 'Catalogue', items: [
    { key: 'categories_manage', label: 'Gérer les catégories' },
    { key: 'bouquets_manage', label: 'Gérer les bouquets et packages' },
    { key: 'epg_manage', label: 'Gérer les sources EPG' },
  ] },
  { group: 'Système', items: [
    { key: 'servers_manage', label: 'Gérer les serveurs (main / edges)', sub: [
      { key: 'servers_view_network', label: 'Adresses, ports, domaines et accès des serveurs', sensitive: true },
      { key: 'servers_view_load', label: 'Charge des serveurs (processeur, mémoire, débit, spectateurs)' },
    ] },
    { key: 'monitors_manage', label: 'Gérer le status des services' },
    { key: 'logs_view', label: 'Consulter les logs du panel', sub: [
      { key: 'logs_view_detail', label: 'Texte complet des journaux (peut contenir liens sources, noms de serveurs, adresses IP)', sensitive: true },
    ] },
  ] },
  { group: 'Lines et connexions : informations affichées', info: true, items: [
    { key: 'conn_view', label: 'Connexions en cours de ses lines (tableau de bord, fiche d\'une line)' },
    { key: 'conn_network', label: 'Pays, opérateur et appareil des connexions' },
    { key: 'conn_server', label: 'Serveur qui sert chaque connexion', sensitive: true },
    { key: 'lines_activity', label: 'Historique de lecture et statistiques d\'une line' },
  ] },
  { group: 'Statistiques (Audience) : informations affichées', info: true, items: [
    { key: 'stats_channels', label: 'Audience des chaînes' },
    { key: 'stats_vod', label: 'Statistiques de lecture des films et séries' },
    { key: 'stats_lines', label: 'Classement et habitudes des lines' },
    { key: 'stats_live', label: 'En direct' },
    { key: 'stats_global', label: 'Chiffres de tout le panel (bilan global, taille du catalogue)' },
  ] },
];

/** Clé → { parent, info, def } : info = sous-droit ou droit d'information (revendeurs seulement), def = défaut d'un revendeur */
const META = {};
for (const g of PERMISSIONS) for (const i of g.items) {
  META[i.key] = { parent: null, info: !!g.info, def: !!g.info && !i.sensitive };
  for (const s of i.sub || []) META[s.key] = { parent: i.key, info: true, def: !s.sensitive };
}
export const PERMISSION_KEYS = Object.keys(META);
const KEY_SET = new Set(PERMISSION_KEYS);

/** Valeur par défaut d'une permission pour un rôle (sans surcharge utilisateur) */
export const roleDefault = (role, key) => ADMIN_ROLES.has(role) || !!META[key]?.def;

/** Permission du compte seul (rôle, groupe, exception), sans regarder ses parents */
function own(user, key) {
  if (user.role === 'superadmin') return true;
  const m = META[key];
  if (m?.parent && !own(user, m.parent)) return false;
  if (m?.info && ADMIN_ROLES.has(user.role)) return true; // les sous-droits ne restreignent que les revendeurs
  const o = user.permissions && typeof user.permissions === 'object' ? user.permissions : {};
  if (typeof o[key] === 'boolean') return o[key];
  // groupe (3.2) : ses droits remplacent le défaut du rôle ; la surcharge de l'utilisateur ci-dessus reste prioritaire
  const g = user.group_permissions; if (g && typeof g === 'object' && typeof g[key] === 'boolean') return g[key];
  return roleDefault(user.role, key);
}

/** Permission effective d'un utilisateur { role, permissions, group_permissions, ancestors } pour une clé */
export function hasPermission(user, key) {
  if (!user) return false;
  if (!own(user, key)) return false;
  // 3.25 — jamais plus que son revendeur parent (les parents admin ne limitent pas)
  for (const a of Array.isArray(user.ancestors) ? user.ancestors : []) if (a && !ADMIN_ROLES.has(a.role) && !own(a, key)) return false;
  return true;
}

/** Toutes les permissions effectives (pour le frontend) */
export function effectivePermissions(user) {
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, hasPermission(user, k)]));
}

/** Nettoie une surcharge reçue du panel : clés connues uniquement, booléens uniquement ; null = retour au défaut du rôle */
export function cleanPermissions(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input)) if (KEY_SET.has(k) && typeof v === 'boolean') out[k] = v;
  return out;
}

/** Droits d'un groupe : toutes les clés, explicitement true ou false (clé absente : refusé, ou défaut revendeur pour un sous-droit) */
export const groupPermissions = (input) => Object.fromEntries(PERMISSION_KEYS.map((k) => [k, input && typeof input[k] === 'boolean' ? input[k] : !!META[k].def]));
