import { applyPanelDefault } from './i18n.js';
import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, setTokens, getAccess } from './api.js';
import { applyTheme } from './theme.js';

const Ctx = createContext(null);
export const ROLE_LEVEL = { superadmin: 4, admin: 3, reseller: 2, subreseller: 1 };

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [panelName, setPanelName] = useState('NetCast');
  const [loading, setLoading] = useState(!!getAccess());

  const refreshMe = useCallback(async () => {
    try { const r = await api('/auth/me');
      // interface plus ancienne que le serveur (cache navigateur / CDN après une mise à jour) : rechargement forcé une seule fois
      try { if (r.version && r.version !== __APP_VERSION__ && sessionStorage.getItem('nc:reloaded') !== r.version) { sessionStorage.setItem('nc:reloaded', r.version); location.replace(location.pathname + '?v=' + encodeURIComponent(r.version)); return; } } catch {} setUser(r.user ? { ...r.user, setup_done: r.setup_done ?? r.user.setup_done } : null); setPanelName(r.settings?.panel_name || 'NetCast'); document.title = r.settings?.panel_name || 'NetCast'; applyPanelDefault(r.settings?.panel_language); if (r.user?.theme) applyTheme(r.user.theme); else if (r.settings?.panel_theme) applyTheme(r.settings.panel_theme); }
    catch { setUser(null); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { if (getAccess()) refreshMe(); }, [refreshMe]);
  useEffect(() => { const h = () => setUser(null); window.addEventListener('auth:logout', h); return () => window.removeEventListener('auth:logout', h); }, []);

  const login = async (username, password, totp) => {
    const r = await api('/auth/login', { method: 'POST', body: { username, password, totp }, retry: false });
    if (r.totp_required) return { totp: true };
    setTokens(r.access, r.refresh);
    setUser(r.user);
    await refreshMe();
    return { ok: true };
  };
  const logout = async () => { try { await api('/auth/logout', { method: 'POST', body: { refresh: localStorage.getItem('refresh') } }); } catch {} setTokens(null, null); setUser(null); };
  const hasRole = (min) => !!user && ROLE_LEVEL[user.role] >= ROLE_LEVEL[min];
  /** Permission granulaire effective (défaut du rôle + surcharge par utilisateur, calculée côté serveur) ; plusieurs clés = au moins une */
  const hasPerm = (...keys) => !!user && (user.role === 'superadmin' || keys.some((k) => user.effective_permissions?.[k] === true));

  return <Ctx.Provider value={{ user, loading, login, logout, hasRole, hasPerm, refreshMe, panelName }}>{children}</Ctx.Provider>;
}
export const useAuth = () => useContext(Ctx);
