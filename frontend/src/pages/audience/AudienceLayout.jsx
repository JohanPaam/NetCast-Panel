// Layout des pages Audience : en-tête, sélecteur de période, filtre revendeur (admin), sous-navigation par onglets, contexte pour les sous-pages
import { t } from '../../lib/i18n.js';
import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { RefreshCw, LayoutDashboard, Tv, Film, Users, Radio, Inbox, Sparkles, CalendarRange } from 'lucide-react';
import { get } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { Select, PageHeader, Input } from '../../components/ui.jsx';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

/** Bornes [from, to] (dates incluses, format YYYY-MM-DD) d'un préréglage */
export function presetRange(key, custom) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  switch (key) {
    case '7d': return [ymd(addDays(today, -6)), ymd(today)];
    case '30d': return [ymd(addDays(today, -29)), ymd(today)];
    case 'month': return [ymd(new Date(today.getFullYear(), today.getMonth(), 1)), ymd(today)];
    case 'prev': return [ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1)), ymd(new Date(today.getFullYear(), today.getMonth(), 0))];
    case 'year': return [ymd(new Date(today.getFullYear(), 0, 1)), ymd(today)];
    case 'custom': return [custom?.from || ymd(addDays(today, -29)), custom?.to || ymd(today)];
    default: return [ymd(addDays(today, -29)), ymd(today)];
  }
}

// 3.25 — onglets soumis à un sous-droit (les autres restent ouverts à tout compte)
const TAB_PERM = { '/audience/channels': 'stats_channels', '/audience/vod': 'stats_vod', '/audience/lines': 'stats_lines', '/audience/live': 'stats_live' };
const TABS = () => [
  { to: '/audience', end: true, label: t('Vue d\'ensemble'), icon: LayoutDashboard },
  { to: '/audience/channels', label: t('Chaînes'), icon: Tv },
  { to: '/audience/vod', label: t('VOD'), icon: Film },
  { to: '/audience/lines', label: t('Lines'), icon: Users },
  { to: '/audience/live', label: t('En direct'), icon: Radio },
  { to: '/audience/requests', label: t('Demandes'), icon: Inbox },
  { to: '/audience/wrapped', label: t('Bilan'), icon: Sparkles },
];

export default function AudienceLayout() {
  const { hasRole, hasPerm } = useAuth(); const admin = hasRole('admin');
  const loc = useLocation();
  const [preset, setPreset] = useState(() => { try { return sessionStorage.getItem('aud:preset') || '30d'; } catch { return '30d'; } });
  const [custom, setCustom] = useState(() => { try { return JSON.parse(sessionStorage.getItem('aud:custom') || 'null') || {}; } catch { return {}; } });
  const [owner, setOwner] = useState(() => { try { return sessionStorage.getItem('aud:owner') || ''; } catch { return ''; } });
  const [owners, setOwners] = useState([]);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => { try { sessionStorage.setItem('aud:preset', preset); sessionStorage.setItem('aud:custom', JSON.stringify(custom)); sessionStorage.setItem('aud:owner', owner); } catch { /* privé */ } }, [preset, custom, owner]);
  useEffect(() => { if (admin) get('/users?limit=500').then((r) => setOwners((r.rows || r).filter((u) => u.role !== 'superadmin' || true))).catch(() => {}); }, [admin]);
  const [from, to] = presetRange(preset, custom);
  const period = useMemo(() => ({ key: preset, from, to, days: Math.round((new Date(to) - new Date(from)) / 86400e3) + 1 }), [preset, from, to]);
  const query = `?from=${from}&to=${to}${owner ? `&owner_id=${owner}` : ''}`;
  const ctx = useMemo(() => ({ query, period, owner, owners, admin, refresh, reload: () => setRefresh((n) => n + 1) }), [query, period, owner, owners, admin, refresh]);
  const isWrapped = loc.pathname.endsWith('/wrapped');
  const isLive = loc.pathname.endsWith('/live');
  const PRESETS = [['7d', t('7 jours')], ['30d', t('30 jours')], ['month', t('Ce mois')], ['prev', t('Mois précédent')], ['year', t('Cette année')], ['custom', t('Personnalisé')]];
  return <div>
    <PageHeader title={t('Audience')} sub={t('Ce que regardent vos abonnés : chaînes, films et séries, lines, temps réel, demandes — et le Bilan annuel de chaque line')}>
      {!isWrapped && !isLive && <>
        <div className="flex rounded-lg border border-line overflow-hidden text-xs">{PRESETS.map(([k, l]) => <button key={k} type="button" className={`px-2.5 py-1.5 whitespace-nowrap ${preset === k ? 'bg-accent text-white' : 'hover:bg-bg-3 text-slate-300'}`} onClick={() => setPreset(k)}>{l}</button>)}</div>
        {preset === 'custom' && <div className="flex items-center gap-1"><CalendarRange size={14} className="text-slate-500" /><Input type="date" className="!w-36 !py-1 text-xs" value={custom.from || from} max={custom.to || to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /><span className="text-slate-500 text-xs">→</span><Input type="date" className="!w-36 !py-1 text-xs" value={custom.to || to} min={custom.from || from} max={ymd(new Date())} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></div>}
      </>}
      {admin && <Select className="!w-44" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder={t('Tous les revendeurs')} options={owners.map((u) => ({ value: u.id, label: `${u.username} (${u.role})` }))} />}
      <button type="button" className="btn-icon" title={t('Actualiser')} onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={16} /></button>
    </PageHeader>
    <div className="flex gap-1 border-b border-line mb-4 overflow-x-auto -mx-1 px-1">
      {TABS().filter((tab) => !TAB_PERM[tab.to] || hasPerm(TAB_PERM[tab.to])).map((tab) => <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => `px-3 py-2 text-sm border-b-2 -mb-px whitespace-nowrap inline-flex items-center gap-1.5 ${isActive ? 'border-accent text-white' : 'border-transparent text-slate-400 hover:text-slate-200'}`}><tab.icon size={14} />{tab.label}</NavLink>)}
    </div>
    {!isWrapped && !isLive && <div className="text-xs text-slate-500 mb-3">{t('Période')} : <b className="text-slate-300">{new Date(from).toLocaleDateString()} → {new Date(to).toLocaleDateString()}</b> ({period.days} {t('jours')}){owner && owners.length ? <> · {t('Revendeur')} : <b className="text-slate-300">{owners.find((u) => String(u.id) === String(owner))?.username}</b></> : null}</div>}
    <Outlet context={ctx} />
  </div>;
}
