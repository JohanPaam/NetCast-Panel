// Déplacements d'une sélection dans une liste ordonnée d'identifiants (ordre des chaînes). Fonctions pures : la liste d'entrée n'est jamais modifiée.
const key = (x) => String(x);
const setOf = (sel) => new Set([...sel].map(key));

/** Monte chaque élément sélectionné d'un cran (un bloc collé en haut ne bouge plus) */
export function moveUp(ids, sel) { const s = setOf(sel); const a = [...ids]; for (let i = 1; i < a.length; i++) if (s.has(key(a[i])) && !s.has(key(a[i - 1]))) [a[i - 1], a[i]] = [a[i], a[i - 1]]; return a; }
/** Descend chaque élément sélectionné d'un cran */
export function moveDown(ids, sel) { const s = setOf(sel); const a = [...ids]; for (let i = a.length - 2; i >= 0; i--) if (s.has(key(a[i])) && !s.has(key(a[i + 1]))) [a[i + 1], a[i]] = [a[i], a[i + 1]]; return a; }
/** Sélection en tête / en fin de liste, dans son ordre actuel */
export function toTop(ids, sel) { const s = setOf(sel); return [...ids.filter((x) => s.has(key(x))), ...ids.filter((x) => !s.has(key(x)))]; }
export function toBottom(ids, sel) { const s = setOf(sel); return [...ids.filter((x) => !s.has(key(x))), ...ids.filter((x) => s.has(key(x)))]; }
/** Place la sélection juste avant ou juste après la cible ; sans effet si la cible est absente ou fait partie de la sélection */
export function placeAt(ids, sel, target, after = true) {
  const s = setOf(sel); if (!s.size || target == null || s.has(key(target))) return ids;
  const rest = ids.filter((x) => !s.has(key(x))); const at = rest.findIndex((x) => key(x) === key(target)); if (at < 0) return ids;
  rest.splice(after ? at + 1 : at, 0, ...ids.filter((x) => s.has(key(x)))); return rest;
}
