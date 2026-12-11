// i18n minimal : les clés sont les textes français d'origine ; les dictionnaires src/locales/<lang>.json donnent la traduction.
// t('Texte {0}', x) remplace {n} par les arguments. Langue : localStorage 'lang' > langue du navigateur > fr ;
// la langue par défaut du panel (paramètre panel_language) s'applique tant que l'utilisateur n'a pas choisi lui-même.
const dict = {};
let lang = 'fr';
export const LANGS = [
  { code: 'fr', label: 'Français' }, { code: 'en', label: 'English' }, { code: 'es', label: 'Español' }, { code: 'it', label: 'Italiano' },
  { code: 'de', label: 'Deutsch' }, { code: 'nl', label: 'Nederlands' }, { code: 'ar', label: 'العربية', rtl: true },
];
export function t(key, ...args) {
  let s = dict[key] ?? key;
  if (args.length) s = s.replace(/\{(\d+)\}/g, (m, i) => (args[i] === undefined ? m : String(args[i])));
  return s;
}
export const getLang = () => lang;
export const isRtl = () => !!LANGS.find((x) => x.code === lang)?.rtl;
export function detectLang() {
  try { const l = localStorage.getItem('lang'); if (l && LANGS.some((x) => x.code === l)) return l; } catch {}
  const n = (navigator.language || 'fr').slice(0, 2).toLowerCase();
  return LANGS.some((x) => x.code === n) ? n : 'en';
}
export async function loadLang(l) {
  lang = LANGS.some((x) => x.code === l) ? l : 'fr';
  for (const k of Object.keys(dict)) delete dict[k];
  if (lang !== 'fr') { try { const m = await import(`../locales/${lang}.json`); Object.assign(dict, m.default || m); } catch {} }
  document.documentElement.lang = lang;
  document.documentElement.dir = isRtl() ? 'rtl' : 'ltr';
}
export function setLang(l) { try { localStorage.setItem('lang', l); } catch {} location.reload(); }
/** Langue par défaut du panel : appliquée une fois si l'utilisateur n'a jamais choisi */
export function applyPanelDefault(l) {
  try { if (l && l !== lang && !localStorage.getItem('lang') && LANGS.some((x) => x.code === l)) { localStorage.setItem('lang', l); location.reload(); } } catch {}
}
export const locale = () => ({ fr: 'fr-FR', en: 'en-GB', es: 'es-ES', it: 'it-IT', de: 'de-DE', nl: 'nl-NL', ar: 'ar' }[lang] || 'en-GB');
