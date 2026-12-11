// Codes d'accès du panel (3.3). Le code principal (Paramètres → Général & accès) ouvre le panel à tous les comptes sous /<code>/.
// Les codes supplémentaires (Sécurité & accès → Access Codes) ouvrent la même page mais limitent QUI peut s'y connecter.
// Ils ne comptent que si le code principal existe : un administrateur garde ainsi toujours une porte d'entrée.
import { getSetting } from './settings.js';

const ROUTE_WORDS = new Set(['enigma2']);
/** Code supplémentaire valide : 6 à 64 caractères, lettres / chiffres / - / _, au moins un chiffre (aucune adresse du panel n'en contient) */
export const validCode = (c) => typeof c === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(c) && /\d/.test(c) && !ROUTE_WORDS.has(c.toLowerCase());
const scopeOf = (s) => (s === 'admin' || s === 'reseller' ? s : 'all');

export function accessCodes() {
  const main = String(getSetting('panel_access_code', '') || '').trim();
  if (!main) return [];
  const out = [{ code: main, scope: 'all', label: '' }];
  const extra = getSetting('panel_access_codes', []);
  for (const c of Array.isArray(extra) ? extra : []) if (c && c.enabled !== false && validCode(c.code) && !out.some((o) => o.code === c.code)) out.push({ code: c.code, scope: scopeOf(c.scope), label: String(c.label || '') });
  return out;
}
/** Le rôle peut-il se connecter par un code de cette portée ? admin = admin + superadmin ; reseller = revendeur + sous-revendeur */
export const codeAllows = (scope, role) => scope === 'all' || (scope === 'admin') === (role === 'admin' || role === 'superadmin');
/** Nettoie la liste reçue du panel ; lève une erreur lisible si un code est invalide ou en double */
export function cleanCodes(list, main = '') {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    const code = String(c?.code || '').trim();
    if (!validCode(code)) throw new Error(`Code « ${code} » invalide : 6 à 64 caractères (lettres, chiffres, - ou _) dont au moins un chiffre`);
    if (code === main || out.some((o) => o.code === code)) throw new Error(`Code « ${code} » en double`);
    out.push({ code, label: String(c.label || '').trim().slice(0, 64), scope: scopeOf(c.scope), enabled: c.enabled !== false });
  }
  return out;
}
