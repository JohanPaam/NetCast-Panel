// Permissions granulaires des utilisateurs du panel (v2.9.1).
//  - Catalogue PERMISSIONS : clé, groupe, libellé (le frontend affiche le même catalogue, servi par GET /api/users/permissions).
//  - Défaut par rôle : superadmin = tout (non restreignable) ; admin = tout ; reseller / subreseller = rien.
//  - Groupe (v3.2) : users.group_id → user_groups.permissions (toutes les clés), copié dans users.group_permissions ; remplace le défaut du rôle.
//  - Surcharge par utilisateur : colonne users.permissions (JSONB { clé: true|false }). Une clé absente = défaut du rôle.
//    → on peut RETIRER des droits à un admin (ex. interdire la suppression de flux) ou en DONNER à un revendeur (ex. redémarrer un flux).
const ADMIN_ROLES = new Set(['admin', 'superadmin']);

export const PERMISSIONS = [
  { group: 'Streams live & radios', items: [
    { key: 'streams_view', label: 'Voir les flux (liste, état, spectateurs)' },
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
    { key: 'vod_view', label: 'Voir le catalogue VOD' },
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
    { key: 'servers_manage', label: 'Gérer les serveurs (main / edges)' },
    { key: 'monitors_manage', label: 'Gérer le status des services' },
    { key: 'logs_view', label: 'Consulter les logs du panel' },
  ] },
];
export const PERMISSION_KEYS = PERMISSIONS.flatMap((g) => g.items.map((i) => i.key));
const KEY_SET = new Set(PERMISSION_KEYS);

/** Valeur par défaut d'une permission pour un rôle (sans surcharge utilisateur) */
export const roleDefault = (role) => ADMIN_ROLES.has(role);

/** Permission effective d'un utilisateur { role, permissions } pour une clé */
export function hasPermission(user, key) {
  if (!user) return false;
  if (user.role === 'superadmin') return true;
  const o = user.permissions && typeof user.permissions === 'object' ? user.permissions : {};
  if (typeof o[key] === 'boolean') return o[key];
  // groupe (3.2) : ses droits remplacent le défaut du rôle ; la surcharge de l'utilisateur ci-dessus reste prioritaire
  const g = user.group_permissions; if (g && typeof g === 'object' && typeof g[key] === 'boolean') return g[key];
  return roleDefault(user.role);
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

/** Droits d'un groupe : toutes les clés, explicitement true ou false */
export const groupPermissions = (input) => Object.fromEntries(PERMISSION_KEYS.map((k) => [k, !!input && input[k] === true]));
