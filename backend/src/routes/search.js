// /api/search?q= : recherche globale du panel (barre du haut). Quelques résultats par type, selon les droits de l'utilisateur.
import { many } from '../db/pool.js';
import { hasPermission } from '../lib/permissions.js';
import { ROLE_LEVEL } from '../plugins/auth.js';

/** Types cherchés : { key, label, perm (clé de droit, ou 'admin'), to(row) → page ouverte avec la recherche déjà remplie } — exporté pour le test */
export const SEARCH_TYPES = [
  { key: 'lines', label: 'Lines', perm: null, to: (r) => `${r.line_type === 'mac' ? '/mac' : r.line_type === 'enigma2' ? '/enigma2' : '/lines'}?q=${encodeURIComponent(r.name)}` },
  { key: 'streams', label: 'Chaînes', perm: 'streams_view', to: (r) => `${r.is_radio ? '/radios' : '/streams'}?q=${encodeURIComponent(r.name)}` },
  { key: 'movies', label: 'Films', perm: 'vod_view', to: (r) => `/movies?q=${encodeURIComponent(r.name)}` },
  { key: 'series', label: 'Séries', perm: 'vod_view', to: (r) => `/series?q=${encodeURIComponent(r.name)}` },
  { key: 'users', label: 'Utilisateurs', perm: 'admin', to: (r) => (['admin', 'superadmin'].includes(r.role) ? '/admins' : '/users') },
  { key: 'bouquets', label: 'Bouquets', perm: 'bouquets_manage', to: (r) => `/bouquets?q=${encodeURIComponent(r.name)}` },
  { key: 'servers', label: 'Serveurs', perm: 'servers_manage', to: () => '/servers' },
];
// Repli des accents : mêmes tables côté JavaScript (recherche) et côté SQL (colonnes)
const ACC_FROM = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', ACC_TO = 'aaaaaaceeeeiiiinooooouuuuyy';
export const fold = (s) => [...String(s || '').toLowerCase()].map((c) => { const i = ACC_FROM.indexOf(c); return i < 0 ? c : ACC_TO[i]; }).join('').replace(/œ/g, 'oe').replace(/æ/g, 'ae');
const U = (col) => `replace(replace(translate(lower(${col}), '${ACC_FROM}', '${ACC_TO}'), 'œ', 'oe'), 'æ', 'ae')`;
export const allowedTypes = (user) => SEARCH_TYPES.filter((t) => !t.perm || (t.perm === 'admin' ? ROLE_LEVEL[user.role] >= ROLE_LEVEL.admin : ROLE_LEVEL[user.role] >= ROLE_LEVEL.admin && hasPermission(user, t.perm)));

export default async function searchRoutes(app) {
  app.get('/', { preHandler: app.authenticate, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q.length < 2) return { q, groups: [] };
    // Insensible aux accents et à la casse (3.10.1) : « serie » trouve « Série ». Fait en SQL simple (translate), sans extension PostgreSQL.
    const qn = fold(q); const esc = qn.replace(/[\\%_]/g, '\\$&'); const like = `%${esc}%`, pre = `${esc}%`; const id = /^\d{1,9}$/.test(q) ? Number(q) : 0; const N = 6;
    const any = (...cols) => '(' + cols.map((c) => `${U(c)} LIKE $1`).join(' OR ') + ')';
    // ordre : nom exact, puis nom qui commence par la recherche, puis les plus courts ($3 = recherche, $4 = préfixe)
    const rank = (col, idCol = 'id') => `(${U(col)} = $3) DESC, (${U(col)} LIKE $4) DESC, length(${col}), ${idCol} DESC`;
    const P = [like, id, qn, pre];
    const scope = await app.scopeUserIds(req); // revendeur : ses lines et celles de ses sous-revendeurs uniquement
    const SQL = {
      lines: () => many(`SELECT l.id, l.username AS name, l.line_type, COALESCE(NULLIF(l.email, ''), l.mac_address, '') AS sub, (l.enabled AND l.admin_enabled AND (l.exp_date IS NULL OR l.exp_date > now())) AS active
                         FROM lines l WHERE (${any('l.username', 'l.email', 'l.mac_address', ...(scope ? [] : ['l.notes']), 'l.reseller_notes')} OR l.id = $2)${scope ? ' AND l.owner_id = ANY($5)' : ''}
                         ORDER BY ${rank('l.username', 'l.id')} LIMIT ${N}`, scope ? [...P, scope] : P),
      streams: () => many(`SELECT id, name, is_radio, status AS sub FROM streams WHERE system_key IS NULL AND (${any('name')} OR id = $2) ORDER BY ${rank('name')} LIMIT ${N}`, P),
      movies: () => many(`SELECT id, name, year::text AS sub FROM movies WHERE ${any('name')} OR id = $2 OR tmdb_id = $2 ORDER BY ${rank('name')} LIMIT ${N}`, P),
      series: () => many(`SELECT id, name, year::text AS sub FROM series WHERE ${any('name')} OR id = $2 OR tmdb_id = $2 ORDER BY ${rank('name')} LIMIT ${N}`, P),
      users: () => many(`SELECT id, username AS name, role, role AS sub FROM users WHERE ${any('username', 'email')} OR id = $2 ORDER BY ${rank('username')} LIMIT ${N}`, P),
      bouquets: () => many(`SELECT id, name, '' AS sub FROM bouquets WHERE ${any('name')} OR id = $2 ORDER BY ${rank('name')} LIMIT ${N}`, P),
      servers: () => many(`SELECT id, name, host AS sub FROM servers WHERE ${any('name', 'host')} OR id = $2 ORDER BY ${rank('name')} LIMIT ${N}`, P),
    };
    const groups = [];
    for (const t of allowedTypes(req.user)) {
      const rows = await SQL[t.key]().catch(() => []);
      if (rows.length) groups.push({ key: t.key, label: t.label, items: rows.map((r) => ({ id: r.id, name: r.name, sub: r.sub || '', active: r.active, to: t.to(r) })) });
    }
    return { q, groups };
  });
}
