// Thème clair / sombre de l'espace client (sombre par défaut), mémorisé dans localStorage.
const KEY = 'sb_client_theme';
export function getTheme() { try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } }
export function applyTheme(theme) {
  const th = theme === 'light' ? 'light' : 'dark';
  if (th === 'light') document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', th === 'light' ? '#f4f5fa' : '#0b0f1e');
  try { localStorage.setItem(KEY, th); } catch {}
  return th;
}
