// Layout du lecteur web : barre latérale (desktop) / barre d'onglets en bas (mobile). Thème sombre forcé (.watch-root).
import { useEffect, useState } from 'react';
import { NavLink, Outlet, Link, useLocation } from 'react-router-dom';
import { Tv, Film, Clapperboard, Home, MonitorX, History } from 'lucide-react';
import { get } from '../lib/api.js';
import { browserCaps, setResumeSync } from './lib.js';
import ContinueRow from './ContinueRow.jsx';
import { useClient } from '../App.jsx';
import { STR } from '../strings.js';

const S = STR.watch;
const NAV = [['/watch/tv', S.tv, Tv], ['/watch/movies', S.movies, Film], ['/watch/series', S.series, Clapperboard]];

export default function WatchLayout() {
  const { config } = useClient();
  const { pathname } = useLocation(); setResumeSync(config?.resume_sync); // 3.21.0 — reprise de lecture entre appareils
  useEffect(() => {
    // Fond noir bleuté pendant toute la session lecteur (même en thème clair)
    const meta = document.querySelector('meta[name="theme-color"]'); const prev = meta?.getAttribute('content');
    meta?.setAttribute('content', '#0b0f1e'); document.documentElement.classList.add('watch-mode');
    return () => { meta?.setAttribute('content', prev || '#0b0f1e'); document.documentElement.classList.remove('watch-mode'); };
  }, []);
  // rubrique Replay (3.16.0) : seulement si la line a au moins une chaîne avec catch-up
  const [hasReplay, setHasReplay] = useState(false);
  useEffect(() => { get('/catalog/live').then((d) => setHasReplay((d?.channels || []).some((c) => c.archive_hours > 0))).catch(() => {}); }, []);
  const nav = hasReplay ? [...NAV, ['/watch/replay', S.replay, History]] : NAV;
  const item = (to, label, Icon, cls) => (
    <NavLink key={to} to={to} className={({ isActive }) => `${cls} ${isActive ? 'text-white bg-accent/90 shadow-[0_6px_18px_-6px_rgb(var(--c-accent)/.8)]' : 'text-ink-soft hover:text-ink-strong hover:bg-bg-3'}`} title={label}>
      <Icon size={22} /><span className="text-[11px] md:text-xs font-medium leading-none">{label}</span>
    </NavLink>
  );
  // politique HEVC « obligatoire » : navigateur sans décodeur HEVC → écran d'information (pas de lecteur)
  if (config && config.hevc_policy !== 'transcode' && !browserCaps().hevc) {
    return <div className="watch-root min-h-screen bg-bg text-ink flex items-center justify-center p-6">
      <div className="card max-w-md w-full p-6 sm:p-8 text-center space-y-4">
        <MonitorX size={40} className="mx-auto text-amber-400" />
        <h1 className="text-xl font-bold text-ink-strong">{S.hevcTitle}</h1>
        <p className="text-sm text-ink-soft">{S.hevcText}</p>
        <p className="text-sm text-ink">{S.hevcHint}</p>
        {config?.contact_email && <p className="text-xs text-ink-muted">{STR.contactUs} <a className="text-accent hover:underline" href={`mailto:${config.contact_email}`}>{config.contact_email}</a></p>}
        <Link to="/" className="btn-primary w-full"><Home size={17} />{S.hevcBack}</Link>
      </div>
    </div>;
  }
  return (
    <div className="watch-root min-h-screen bg-bg text-ink flex">
      {/* Barre latérale desktop */}
      <aside className="hidden md:flex flex-col items-center w-20 shrink-0 fixed inset-y-0 left-0 border-r border-line bg-bg-2/90 backdrop-blur z-30 py-3 gap-2" aria-label={S.cta}>
        <Link to="/watch/tv" className="mb-3 w-11 h-11 rounded-xl bg-accent text-white flex items-center justify-center font-bold text-lg overflow-hidden" title={config?.panel_name || 'NetCast'}>
          {config?.logo_url ? <img src={config.logo_url} alt="" className="w-full h-full object-contain" /> : '▶'}
        </Link>
        {nav.map(([to, label, Icon]) => item(to, label, Icon, 'w-16 py-2.5 rounded-xl flex flex-col items-center gap-1 transition-colors'))}
        <div className="mt-auto">
          <Link to="/" className="w-16 py-2.5 rounded-xl flex flex-col items-center gap-1 text-ink-soft hover:text-ink-strong hover:bg-bg-3 transition-colors" title={S.backPortalLong}><Home size={22} /><span className="text-[11px] font-medium leading-none text-center">{S.backPortal}</span></Link>
        </div>
      </aside>
      {/* Contenu */}
      <div className="flex-1 min-w-0 md:pl-20 pb-[72px] md:pb-0">
        {config?.player_notice && <div className="sticky top-0 z-40 bg-accent/15 border-b border-accent/40 text-sm text-ink-strong px-4 py-2 text-center backdrop-blur" role="status">{config.player_notice}</div>}
        {config?.resume_sync && /^\/watch\/(movies|series)\/?$/.test(pathname) && <ContinueRow />}
        <Outlet />
      </div>
      {/* Barre d'onglets mobile */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-bg-2/95 backdrop-blur border-t border-line flex items-stretch" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }} aria-label={S.cta}>
        {nav.map(([to, label, Icon]) => item(to, label, Icon, 'flex-1 py-2 flex flex-col items-center gap-1 rounded-none'))}
        <Link to="/" className="flex-1 py-2 flex flex-col items-center gap-1 text-ink-soft hover:text-ink-strong" title={S.backPortalLong}><Home size={22} /><span className="text-[11px] font-medium leading-none">{S.backPortal}</span></Link>
      </nav>
    </div>
  );
}
