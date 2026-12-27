// 3.24.0 — pages « Utilisateurs » et « Admins & Resellers » : filtre par rôle et nombre de comptes par rôle.
// Le serveur ne renvoie que les comptes que le compte connecté a le droit de voir : ici on ne fait que trier ce qu'il a renvoyé.
export const ROLES = ['superadmin', 'admin', 'reseller', 'subreseller'];

/** Nombre de comptes par rôle, dans l'ordre des rôles ; les rôles sans compte sont absents */
export const roleCounts = (rows) => ROLES.map((role) => ({ role, n: rows.filter((r) => r.role === role).length })).filter((x) => x.n > 0);

/** Comptes du rôle choisi ; '' = tous les rôles */
export const byRole = (rows, role) => (role ? rows.filter((r) => r.role === role) : rows);
