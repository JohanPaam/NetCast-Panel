// Layout : sidebar responsive + topbar avec indicateurs temps réel
import { t, LANGS, getLang, setLang } from '../lib/i18n.js';
import ErrorBoundary from './ErrorBoundary.jsx';
import GlobalSearch from './GlobalSearch.jsx';
import { useState, useEffect } from 'react';
import { get, viewOnly, endView } from '../lib/api.js';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Bell, LogOut, Menu, X, Wifi, WifiOff, Coins, Radio, ChevronDown, ChevronRight, Users, Play, ArrowDownUp } from 'lucide-react';
import { visibleNav, isActive, groupHasActive, groupBadge } from './nav.js';
import { themeLayout } from '../lib/theme.js';
import { useAuth } from '../lib/auth.jsx';
import { useRealtime } from '../lib/ws.js';
import { pushSupported, pushState, enablePush, registerSw, isIOS, isStandalone } from '../lib/push.js';


export default function Layout() {
  const { user, logout, hasRole, hasPerm, panelName } = useAuth();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();
  const [badges, setBadges] = useState({});
  useEffect(() => { if (user?.role === 'superadmin' && (user.must_change_password || user.setup_done === false)) nav('/setup', { replace: true }); }, [user?.id, user?.must_change_password, user?.setup_done]);
  useEffect(() => {
    const load = async () => { const b = {}; try { b.tickets = (await get('/tickets/unread')).n; } catch {} try { b.requests = (await get('/requests/count')).pending; } catch {} if (hasRole('admin')) { try { b.inbox = (await get('/vod-inbox/count')).n; } catch {} try { b.domains = (await get('/domains?status=pending')).pending; } catch {} } setBadges(b); };
    load(); const t = setInterval(load, 60000); return () => clearInterval(t);
  }, [user?.id]);

  // PWA : service worker + invitation à activer les notifications (tickets, domaines) à la première ouverture
  const [pushAsk, setPushAsk] = useState(null); // null | 'ask' | 'ios-install' | 'busy' | 'error'
  const [pushErr, setPushErr] = useState('');
  useEffect(() => {
    registerSw();
    (async () => {
      let dismissed = false; try { dismissed = localStorage.getItem('push_dismissed') === '1'; } catch {}
      if (dismissed) return;
      if (isIOS() && !isStandalone()) { if (pushSupported()) return; setPushAsk('ios-install'); return; }   // Safari iOS : push seulement en Web App installée
      const st = await pushState();
      if (st === 'off') setPushAsk('ask');
    })();
  }, [user?.id]);
  const dismissPush = () => { try { localStorage.setItem('push_dismissed', '1'); } catch {} setPushAsk(null); };
  const doEnable = async () => { setPushAsk('busy'); try { await enablePush(); setPushAsk(null); } catch (e) { setPushErr(e.message); setPushAsk('error'); } };
  const PushPrompt = pushAsk && pushAsk !== null ? (
    <div className="fixed inset-x-3 bottom-3 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-96 z-30 card p-4 shadow-2xl border-accent/40">
      <div className="flex items-start gap-3"><div className="w-10 h-10 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0"><Bell size={18} /></div>
        <div className="min-w-0 text-sm">
          {pushAsk === 'ios-install' ? <><div className="font-medium">{t('Installer')} {panelName} {t('sur l\'écran d\'accueil')}</div><p className="text-xs text-slate-400 mt-1">{t('Dans Safari :')} <b>{t('Partager')}</b> → <b>{t('Sur l\'écran d\'accueil')}</b>. Vous pourrez ensuite activer les notifications (tickets, domaines) — Safari ne les autorise qu'en Web App.</p></>
            : <><div className="font-medium">{t('Activer les notifications')}</div><p className="text-xs text-slate-400 mt-1">{t('Recevez une alerte à chaque nouveau ticket ou réponse, et pour les domaines à approuver — même quand le panel est fermé.')}</p>{pushAsk === 'error' && <p className="text-xs text-red-400 mt-1">{pushErr}</p>}</>}
          <div className="flex gap-2 mt-3">{pushAsk !== 'ios-install' && <button className="btn-primary !py-1.5" disabled={pushAsk === 'busy'} onClick={doEnable}>{pushAsk === 'busy' ? t('Activation…') : t('Activer')}</button>}<button className="btn-secondary !py-1.5" onClick={dismissPush}>{t('Plus tard')}</button></div>
        </div></div>
    </div>) : null;

  // ---- menu : groupes repliables (un seul ouvert à la fois, celui de la page courante par défaut) ----
  const groups = visibleNav({ hasRole, hasPerm });
  const activeGroup = groups.findIndex((g) => groupHasActive(g, loc));
  const [openGroup, setOpenGroup] = useState(activeGroup); const [openSub, setOpenSub] = useState({});
  useEffect(() => { if (activeGroup >= 0) setOpenGroup(activeGroup); setTopMenu(null); }, [loc.pathname, loc.search]);
  const [layout, setLayout] = useState(themeLayout());
  useEffect(() => { const f = () => setLayout(themeLayout()); window.addEventListener('themechange', f); return () => window.removeEventListener('themechange', f); }, []);
  const [topMenu, setTopMenu] = useState(null);
  const Badge = ({ n }) => (n > 0 ? <span className="ml-auto text-[10px] font-semibold bg-red-500 text-white rounded-full px-1.5 py-0.5">{n}</span> : null);
  const item = (n, cls = '') => <Link key={n.to} to={n.to} onClick={() => { setOpen(false); setTopMenu(null); }} className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${isActive(n, loc) ? 'nav-active bg-accent text-white' : 'text-slate-300 hover:bg-bg-3'} ${cls}`}>
    <n.icon size={16} className="shrink-0" /><span className="truncate">{n.label}</span><Badge n={n.badge ? badges[n.badge] : 0} />
  </Link>;
  const subKey = (g, n) => `${g.label}/${n.label}`;
  const entries = (g, items) => items.map((n) => n.items
    ? <div key={n.label}>
        <button type="button" onClick={() => setOpenSub((o) => ({ ...o, [subKey(g, n)]: !(o[subKey(g, n)] ?? groupHasActive(n, loc)) }))} className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-300 hover:bg-bg-3">
          <n.icon size={16} className="shrink-0" /><span className="truncate">{n.label}</span><Badge n={groupBadge(n, badges)} /><ChevronRight size={14} className={`${groupBadge(n, badges) ? '' : 'ml-auto'} transition-transform ${(openSub[subKey(g, n)] ?? groupHasActive(n, loc)) ? 'rotate-90' : ''}`} />
        </button>
        {(openSub[subKey(g, n)] ?? groupHasActive(n, loc)) && <div className="ml-4 pl-2 border-l border-line space-y-0.5">{n.items.map((x) => item(x))}</div>}
      </div>
    : item(n));

  const UserBox = (
    <div className="p-3 border-t border-line">
      <button onClick={() => { nav('/profile'); setOpen(false); }} className="w-full flex items-center gap-3 px-2 py-2 rounded-lg hover:bg-bg-3 text-left">
        <div className="w-8 h-8 rounded-full bg-bg-4 flex items-center justify-center text-sm font-semibold uppercase">{user.username[0]}</div>
        <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{user.username}</div><div className="text-xs text-slate-500 capitalize">{user.role}</div></div>
      </button>
      <select value={getLang()} onChange={(e) => setLang(e.target.value)} className="input mt-1 text-xs py-1" title={t('Langue')} aria-label={t('Langue')}>{LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}</select>
      <button onClick={logout} className="btn-ghost w-full mt-1 text-sm justify-start"><LogOut size={16} />{t('Déconnexion')}</button>
    </div>
  );
  const Side = (
    <aside className="w-60 shrink-0 h-full flex flex-col bg-bg-2 border-r border-line">
      <div className="h-14 flex items-center gap-2 px-4 border-b border-line">
        <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center text-white font-bold">▶</div>
        <span className="font-semibold truncate">{panelName}</span>
        <button className="btn-icon ml-auto lg:hidden" onClick={() => setOpen(false)}><X size={18} /></button>
      </div>
      <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-1">
        {groups.map((g, gi) => g.items.length === 1 && !g.items[0].items ? item(g.items[0]) : <div key={g.label}>
          <button type="button" aria-expanded={openGroup === gi} onClick={() => setOpenGroup(openGroup === gi ? -1 : gi)} className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors hover:bg-bg-3 ${groupHasActive(g, loc) ? 'text-accent' : 'text-slate-200'}`}>
            <g.icon size={17} className="shrink-0" /><span className="truncate">{g.label}</span>{openGroup !== gi && <Badge n={groupBadge(g, badges)} />}<ChevronDown size={15} className={`${openGroup !== gi && groupBadge(g, badges) ? '' : 'ml-auto'} text-slate-500 transition-transform ${openGroup === gi ? 'rotate-180' : ''}`} />
          </button>
          {openGroup === gi && <div className="mt-0.5 ml-3 pl-2 border-l border-line space-y-0.5">{entries(g, g.items)}</div>}
        </div>)}
      </nav>
      {UserBox}
    </aside>
  );
  // ---- thème Horizon : menu horizontal en haut (grand écran) ; sur mobile, le tiroir latéral reste utilisé ----
  const top = layout === 'top';
  const TopNav = (
    <nav className="hidden xl:flex items-center gap-0.5 min-w-0">
      {groups.map((g, gi) => g.items.length === 1 && !g.items[0].items
        ? <Link key={g.label} to={g.items[0].to} className={`topnav-btn ${groupHasActive(g, loc) ? 'topnav-on' : ''}`}>{g.label}</Link>
        : <div key={g.label} className="relative" onMouseEnter={() => setTopMenu(gi)} onMouseLeave={() => setTopMenu((m) => (m === gi ? null : m))}>
            <button type="button" aria-expanded={topMenu === gi} onClick={() => setTopMenu(topMenu === gi ? null : gi)} className={`topnav-btn ${groupHasActive(g, loc) ? 'topnav-on' : ''}`}>{g.label}{groupBadge(g, badges) > 0 && <span className="text-[10px] font-semibold bg-red-500 text-white rounded-full px-1.5">{groupBadge(g, badges)}</span>}<ChevronDown size={13} className="opacity-70 hidden 2xl:block" /></button>
            {topMenu === gi && <div className={`absolute top-full z-40 pt-1 ${gi > groups.length - 4 ? 'right-0' : 'left-0'}`}><div className="card shadow-2xl p-1.5 w-60 space-y-0.5 max-h-[75vh] overflow-y-auto">
              {g.items.map((n) => n.items ? <div key={n.label}><div className="flex items-center gap-2 px-3 pt-2 pb-1 text-[10px] uppercase tracking-widest text-slate-500"><n.icon size={12} />{n.label}</div><div className="ml-3 pl-2 border-l border-line space-y-0.5">{n.items.map((x) => item(x, '!py-1.5'))}</div></div> : item(n, '!py-1.5'))}
            </div></div>}
          </div>)}
    </nav>
  );

  return (
    <div className="h-screen flex overflow-hidden">
      {!top && <div className="hidden lg:block h-full">{Side}</div>}
      {open && <div className={`fixed inset-0 z-40 flex ${top ? 'xl:hidden' : 'lg:hidden'}`}><div className="h-full">{Side}</div><div className="flex-1 bg-black/60" onClick={() => setOpen(false)} /></div>}
      <div className="flex-1 flex flex-col min-w-0">
        <header className={`shrink-0 flex items-center gap-3 px-4 border-b border-line relative z-30 ${top ? 'topnav' : 'bg-bg-2/60 backdrop-blur'}`} style={{ height: 'calc(3.5rem + env(safe-area-inset-top))', paddingTop: 'env(safe-area-inset-top)' }}>
          <button className={`btn-icon ${top ? 'xl:hidden' : 'lg:hidden'}`} onClick={() => setOpen(true)}><Menu size={20} /></button>
          {top && <><Link to="/" className="hidden xl:flex items-center gap-2 mr-2 shrink-0"><div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center text-white font-bold">▶</div><span className="font-semibold max-w-[9rem] truncate">{panelName}</span></Link>{TopNav}</>}
          <GlobalSearch compact={top} />
          <TopbarLive admin={hasRole('admin')} credits={user.credits} compact={top} />
          {top && <div className="hidden xl:flex items-center gap-1 shrink-0">
            <select value={getLang()} onChange={(e) => setLang(e.target.value)} className="topnav-select" title={t('Langue')} aria-label={t('Langue')}>{LANGS.map((l) => <option key={l.code} value={l.code}>{l.code.toUpperCase()}</option>)}</select>
            <button onClick={() => nav('/profile')} className="topnav-btn" title={t('Profil')}><span className="w-6 h-6 rounded-full bg-white/15 flex items-center justify-center text-xs font-semibold uppercase">{user.username[0]}</span><span className="max-w-[7rem] truncate">{user.username}</span></button>
            <button onClick={logout} className="topnav-btn" title={t('Déconnexion')} aria-label={t('Déconnexion')}><LogOut size={15} /></button>
          </div>}
        </header>
        <ViewBanner />
        <UpdateBanner />
        <main className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6 max-w-full" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}><ErrorBoundary resetKey={loc.pathname}><Outlet /></ErrorBoundary></main>
        {PushPrompt}
      </div>
    </div>
  );
}

/** Indicateurs temps réel isolés : leurs mises à jour (toutes les 5 s) ne re-rendent pas le reste de la page. */
function TopbarLive({ admin, credits, compact }) {
  const [live, setLive] = useState({ connections: 0, servers: [] });
  const connected = useRealtime((m) => { if (m.type === 'tick') setLive(m.data); });
  const totalOut = live.servers?.reduce((a, s) => a + (s.stats?.net_out_bps || 0), 0) || 0;
  const totalIn = live.servers?.reduce((a, s) => a + (s.stats?.net_in_bps || 0), 0) || 0;
  const running = live.servers?.reduce((a, s) => a + (Number(s.stats?.streams_running) || 0), 0) || 0;
  const short = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} G` : b >= 1e6 ? `${Math.round(b / 1e6)} M` : `${Math.round(b / 1e3)} k`); // débit compact pour la barre mobile
  return (
    <div className="flex items-center gap-3 sm:gap-4 text-xs text-slate-400 ml-auto shrink-0">
      {admin && <>
        {/* mobile : connexions, flux allumés, débit — mis à jour à chaque tick (5 s) */}
        <span className="sm:hidden inline-flex items-center gap-3 whitespace-nowrap">
          <span className="inline-flex items-center gap-1" title={t('Connexions actives')}><Users size={13} className="text-emerald-400" aria-label={t('Connexions actives')} />{live.connections}</span>
          <span className="inline-flex items-center gap-1" title={t('Streams allumés')}><Play size={13} className="text-sky-400" aria-label={t('Streams allumés')} />{running}</span>
          <span className="inline-flex items-center gap-1" title={t('Débit entrant / sortant')}><ArrowDownUp size={13} className="text-violet-400" aria-label={t('Débit entrant / sortant')} />↓{short(totalIn)} ↑{short(totalOut)}</span>
        </span>
        <span className={`${compact ? 'hidden sm:inline-flex xl:hidden 2xl:inline-flex' : 'hidden sm:inline-flex'} items-center gap-1 whitespace-nowrap`}><Radio size={14} className="text-emerald-400" />{live.connections} {t('connexion(s)')}</span>
        <span className={compact ? 'hidden' : 'hidden md:inline'}>↑ {(totalOut / 1e6).toFixed(1)} {t('Mbps')}</span>
        <span className={compact ? 'hidden' : 'hidden md:inline'}>{live.servers?.filter((s) => s.stats).length || 0}/{live.servers?.length || 0} serveurs</span>
      </>}
      {!admin && <span className="inline-flex items-center gap-1"><Coins size={14} className="text-amber-400" />{credits} {t('crédits')}</span>}
      <span title={connected ? t('Temps réel connecté') : t('Temps réel déconnecté')}>{connected ? <Wifi size={15} className="text-emerald-400" /> : <WifiOff size={15} className="text-red-400" />}</span>
    </div>
  );
}

/** 3.25 — Bandeau de l'aperçu « voir le panel comme ce compte » (superadmin) : rappelle que rien ne peut être modifié */
function ViewBanner() {
  const { user } = useAuth();
  if (!viewOnly()) return null;
  return <div className="flex items-center gap-3 px-4 sm:px-6 py-2 text-sm bg-amber-500/20 border-b border-line text-slate-100" role="status">
    <span className="min-w-0 flex-1">{t('Aperçu en lecture seule : vous voyez le panel comme « {0} ». Aucune action n\'est possible.', user?.username)}</span>
    <button className="btn-secondary !py-1 text-xs shrink-0" onClick={endView}>{t('Quitter l\'aperçu')}</button>
  </div>;
}

/** Bandeau « version disponible » (admins et superadmins). Lit le résultat de la vérification quotidienne ; fermé, il ne revient que pour la version suivante. */
function UpdateBanner() {
  const { hasRole } = useAuth(); const [v, setV] = useState(null);
  useEffect(() => { if (hasRole('admin')) get('/updates/banner').then((r) => { if (r?.latest && localStorage.getItem('update_dismissed') !== r.latest) setV(r.latest); }).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!v) return null;
  return <div className="flex items-center gap-3 px-4 sm:px-6 py-2 text-sm bg-accent/15 border-b border-line text-slate-100" role="status">
    <span className="min-w-0 flex-1">{t('La version {0} est disponible', v)}{hasRole('superadmin') && <> — <Link to="/versions" className="underline font-medium">{t('Voir la page Versions')}</Link></>}</span>
    <button className="btn-icon !p-1" title={t('Fermer')} aria-label={t('Fermer')} onClick={() => { localStorage.setItem('update_dismissed', v); setV(null); }}><X size={15} /></button>
  </div>;
}
