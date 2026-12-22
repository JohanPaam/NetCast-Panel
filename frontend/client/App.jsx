// Espace client : configuration publique, session (JWT de la line), routes.
import { Component, createContext, lazy, Suspense, useCallback, useContext, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { get, post, getToken, setToken } from './lib/api.js';
import { ToastProvider, Spinner } from './components/ui.jsx';
import { STR } from './strings.js';
import Login from './pages/Login.jsx';
import Reset from './pages/Reset.jsx';
import Home from './pages/Home.jsx';
import NewRequest from './pages/NewRequest.jsx';
import Status from './pages/Status.jsx';
import SpeedTest from './pages/SpeedTest.jsx';
// Import paresseux tolérant : un chunk manquant (page ouverte avant une mise à jour du panel) → rechargement de la page une fois
const lazyRetry = (fn) => lazy(() => fn().catch((e) => { const k = 'sb_chunk_reload'; if (!sessionStorage.getItem(k)) { sessionStorage.setItem(k, '1'); location.reload(); } throw e; }));
// Lecteur web chargé à la demande (hls.js est volumineux)
const WatchLayout = lazyRetry(() => import('./watch/WatchLayout.jsx'));
const TvPage = lazyRetry(() => import('./watch/TvPage.jsx'));
const GuidePage = lazyRetry(() => import('./watch/GuidePage.jsx'));
const VodGrid = lazyRetry(() => import('./watch/VodGrid.jsx'));
const MovieDetail = lazyRetry(() => import('./watch/MovieDetail.jsx'));
const SeriesDetail = lazyRetry(() => import('./watch/SeriesDetail.jsx'));
const ReplayPage = lazyRetry(() => import('./watch/ReplayPage.jsx'));
/** Garde-fou : une erreur de rendu affiche un message + bouton au lieu d'une page vide */
class Boundary extends Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { console.error('[client]', err); }
  render() {
    if (!this.state.err) return this.props.children;
    return <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[#0b0f1e] text-white p-6 text-center">
      <p className="font-semibold">Une erreur est survenue dans le lecteur.</p>
      <p className="text-xs text-white/60 max-w-md break-all">{String(this.state.err?.message || this.state.err)}</p>
      <div className="flex gap-2"><button type="button" className="btn-primary" onClick={() => location.reload()}>Recharger</button><a className="btn-secondary" href={(window.__CLIENT_BASE__ || '/client').replace(/\/$/, '') + '/'}>Espace client</a></div>
    </div>;
  }
}
const Lazy = ({ children }) => <Boundary><Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-[#0b0f1e]"><Spinner /></div>}>{children}</Suspense></Boundary>;

const Ctx = createContext(null);
const DEMO_ME = { username: 'demo', exp_date: new Date(Date.now() + 40 * 86400e3).toISOString(), days_left: 40, status: 'Active', max_connections: 2, email: 'client@example.com', mail_prefs: {}, demo: true };
/** Thème du site builder : couleurs (hex → triplet RGB pour Tailwind), police, rayon, CSS libre, mode clair/sombre imposé */
export function applySiteTheme(site) {
  const root = document.documentElement; const th = site?.theme || {};
  const rgb = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim()); if (!m) return null; const n = parseInt(m[1], 16); return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`; };
  const set = (k, v) => { if (v) root.style.setProperty(k, v); else root.style.removeProperty(k); };
  const acc = rgb(th.accent); set('--c-accent', acc); set('--c-accent-hover', acc ? acc.split(' ').map((x) => Math.max(0, Number(x) - 18)).join(' ') : null);
  set('--c-bg', rgb(th.bg)); set('--c-bg2', rgb(th.card)); set('--t-base', rgb(th.text)); set('--t-strong', rgb(th.text));
  set('--site-font', th.font || null); set('--site-radius', th.radius || null);
  root.style.fontFamily = th.font || ''; 
  let styleEl = document.getElementById('site-custom-css'); if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'site-custom-css'; document.head.appendChild(styleEl); }
  styleEl.textContent = (th.radius ? `.card,.btn,.input{border-radius:${th.radius} !important}` : '') + (th.css || '');
  if (th.mode === 'light' || th.mode === 'dark') { if (th.mode === 'light') root.dataset.theme = 'light'; else delete root.dataset.theme; root.dataset.themeLocked = '1'; } else delete root.dataset.themeLocked;
}
export const useClient = () => useContext(Ctx);

function ClientProvider({ children }) {
  const [config, setConfig] = useState(null);
  const [me, setMe] = useState(null);
  const [loading, setLoading] = useState(() => !!getToken() || /[?&]draft=/.test(window.location.search));

  // Site builder : ?draft=<jeton> → brouillon + mode aperçu (données de démonstration, sans connexion client)
  const [draftToken] = useState(() => { try { return new URLSearchParams(window.location.search).get('draft') || ''; } catch { return ''; } }); // figé au chargement (la navigation interne perd la query)
  const preview = !!draftToken;
  useEffect(() => {
    get(`/config${draftToken ? `?draft=${encodeURIComponent(draftToken)}` : ''}`).then((c) => { setConfig(c); applySiteTheme(c.site); document.title = `${STR.appTitle} — ${c.panel_name || 'NetCast'}`; }).catch(() => setConfig({ panel_name: 'NetCast', portal_enabled: true }));
    if (!draftToken) return;
    // aperçu : on recharge le brouillon quand l'éditeur (fenêtre parente) le demande
    const h = (e) => { if (e?.data?.type === 'site:reload') get(`/config?draft=${encodeURIComponent(draftToken)}`).then((c) => { setConfig(c); applySiteTheme(c.site); }).catch(() => {}); };
    window.addEventListener('message', h); return () => window.removeEventListener('message', h);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const refreshMe = useCallback(async () => {
    if (preview) { setMe(DEMO_ME); setLoading(false); return; }
    if (!getToken()) { setMe(null); setLoading(false); return; }
    try { setMe(await get('/me')); } catch { setMe(null); } finally { setLoading(false); }
  }, [preview]);
  useEffect(() => { refreshMe(); }, [refreshMe]);
  useEffect(() => { const h = () => setMe(null); window.addEventListener('client:logout', h); return () => window.removeEventListener('client:logout', h); }, []);

  const login = async (username, password) => { const r = await post('/login', { username, password }); setToken(r.token); setMe(r.line); };
  const logout = () => { setToken(null); setMe(null); };
  return <Ctx.Provider value={{ config, me, setMe, loading, login, logout, refreshMe, preview, site: config?.site || null }}>{children}</Ctx.Provider>;
}

function Guard({ children }) {
  const { me, loading } = useClient();
  if (loading) return <div className="min-h-screen flex items-center justify-center"><Spinner /></div>;
  if (!me) return <Navigate to="/login" replace />;
  return children;
}

export default function App() {
  const basename = window.__CLIENT_BASE__ || '/client';
  return (
    <ToastProvider>
      <ClientProvider>
        <BrowserRouter basename={basename === '/' ? undefined : basename}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/reset/:token" element={<Reset />} />
            <Route path="/" element={<Guard><Home /></Guard>} />
            <Route path="/new" element={<Guard><NewRequest /></Guard>} />
            <Route path="/status" element={<Guard><Status /></Guard>} />
            <Route path="/speedtest" element={<Guard><SpeedTest /></Guard>} />
            <Route path="/guide" element={<Guard><Lazy><GuidePage /></Lazy></Guard>} />
            <Route path="/watch" element={<Guard><Lazy><WatchLayout /></Lazy></Guard>}>
              <Route index element={<Navigate to="/watch/tv" replace />} />
              <Route path="tv" element={<Lazy><TvPage /></Lazy>} />
              <Route path="guide" element={<Navigate to="/guide" replace />} />
              <Route path="movies" element={<Lazy><VodGrid key="movies" kind="movies" /></Lazy>} />
              <Route path="movies/:id" element={<Lazy><MovieDetail /></Lazy>} />
              <Route path="series" element={<Lazy><VodGrid key="series" kind="series" /></Lazy>} />
              <Route path="series/:id" element={<Lazy><SeriesDetail /></Lazy>} />
              <Route path="replay" element={<Lazy><ReplayPage /></Lazy>} />
              <Route path="replay/:id" element={<Lazy><ReplayPage /></Lazy>} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </ClientProvider>
    </ToastProvider>
  );
}
