// Thèmes du panel : appliqués via data-theme sur <html>, mémorisés en local et dans le profil utilisateur.
import { t } from './i18n.js';
export const THEMES = [
  ['clair', t('Clair (défaut)')], ['horizon', t('Horizon (bleu)')], ['sable', t('Sable (chaud)')], ['menthe', t('Menthe')],
  ['neon', t('Néon (bleu nuit)')], ['indigo', t('Sombre indigo')], ['ocean', t('Océan (bleu)')], ['emerald', t('Émeraude (vert)')], ['purple', t('Violet')], ['sunset', t('Sunset (orange)')], ['crimson', t('Crimson (rouge)')], ['graphite', t('Graphite (gris)')],
];
export function applyTheme(t) {
  const theme = THEMES.some(([k]) => k === t) ? t : 'clair';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch {}
  try { window.dispatchEvent(new Event('themechange')); } catch {}
  return theme;
}
export function initTheme(fallback) { let t = null; try { t = localStorage.getItem('theme'); } catch {} applyTheme(t || fallback || 'clair'); }
// Position du menu : choix explicite (Profil → Position du menu, mémorisé dans ce navigateur), sinon horizontal pour le thème Horizon
export const themeLayout = () => { let l = null; try { l = localStorage.getItem('menu_layout'); } catch {} return l === 'top' || l === 'side' ? l : document.documentElement.dataset.theme === 'horizon' ? 'top' : 'side'; };
export function setMenuLayout(l) { try { localStorage.setItem('menu_layout', l); } catch {} try { window.dispatchEvent(new Event('themechange')); } catch {} }
