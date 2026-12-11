// Recherche globale (barre du haut, Ctrl+K) : pages du menu + lines, chaînes, films, séries, utilisateurs, bouquets, serveurs.
// Une seule fenêtre centrée, pleine largeur sur téléphone ; flèches + Entrée au clavier.
import { t } from '../lib/i18n.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X, CornerDownLeft } from 'lucide-react';
import { get } from '../lib/api.js';
import { visibleNav } from './nav.js';
import { useAuth } from '../lib/auth.jsx';

const leaves = (items, group = '') => items.flatMap((i) => (i.items ? leaves(i.items, i.label) : [{ ...i, group }]));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export default function GlobalSearch({ compact }) {
  const { hasRole, hasPerm } = useAuth(); const nav = useNavigate();
  const [open, setOpen] = useState(false); const [q, setQ] = useState(''); const [groups, setGroups] = useState([]); const [busy, setBusy] = useState(false); const [sel, setSel] = useState(0);
  const input = useRef(null); const seq = useRef(0);
  const pages = useMemo(() => leaves(visibleNav({ hasRole, hasPerm })), [open]);
  useEffect(() => { const k = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(true); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  useEffect(() => { if (open) { setQ(''); setGroups([]); setSel(0); setTimeout(() => input.current?.focus(), 30); } }, [open]);
  useEffect(() => {
    const s = q.trim(); const n = ++seq.current;
    if (s.length < 2) { setGroups([]); setBusy(false); return; }
    setBusy(true);
    const tm = setTimeout(() => get(`/search?q=${encodeURIComponent(s)}`).then((r) => { if (n === seq.current) setGroups(r.groups || []); }).catch(() => {}).finally(() => { if (n === seq.current) setBusy(false); }), 250);
    return () => clearTimeout(tm);
  }, [q]);
  const pageHits = q.trim() ? pages.filter((p) => norm(`${p.label} ${p.group}`).includes(norm(q.trim()))).slice(0, 6) : [];
  const all = [...(pageHits.length ? [{ key: 'pages', label: t('Pages'), items: pageHits.map((p) => ({ id: p.to, name: p.label, sub: p.group, to: p.to })) }] : []), ...groups.map((g) => ({ ...g, label: t(g.label) }))];
  const flat = all.flatMap((g) => g.items);
  useEffect(() => { setSel(0); }, [q, groups.length]);
  const go = (it) => { if (!it) return; setOpen(false); nav(it.to); };
  const onKey = (e) => {
    if (e.key === 'Escape') setOpen(false);
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(flat.length - 1, x + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
    else if (e.key === 'Enter') go(flat[sel]);
  };
  let idx = -1;
  return <>
    <button type="button" onClick={() => setOpen(true)} title={t('Rechercher (Ctrl+K)')} aria-label={t('Rechercher')} className={compact ? 'topnav-btn' : 'inline-flex items-center gap-2 h-9 px-2 md:px-3 md:w-64 rounded-lg md:border md:border-line md:bg-bg-3/60 text-slate-400 hover:text-white text-sm shrink-0'}>
      <Search size={compact ? 15 : 17} />{!compact && <><span className="hidden md:inline flex-1 text-left">{t('Rechercher…')}</span><kbd className="hidden md:inline text-[10px] border border-line rounded px-1 text-slate-500">Ctrl K</kbd></>}
    </button>
    {open && <div className="fixed inset-0 z-[60] bg-black/60 p-3 sm:pt-[10vh]" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }} onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div role="dialog" aria-label={t('Recherche globale')} className="mx-auto w-full max-w-xl card overflow-hidden shadow-2xl flex flex-col" style={{ maxHeight: 'min(80vh, 640px)' }}>
        <div className="flex items-center gap-2 px-3 border-b border-line"><Search size={17} className="text-slate-500 shrink-0" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder={t('Line, chaîne, film, série, utilisateur, page…')} aria-label={t('Recherche globale')} className="flex-1 min-w-0 bg-transparent outline-none py-3 text-base" autoComplete="off" autoCapitalize="none" spellCheck={false} />
          {busy && <span className="w-4 h-4 border-2 border-slate-500 border-t-transparent rounded-full animate-spin shrink-0" />}
          <button type="button" className="btn-icon shrink-0" onClick={() => setOpen(false)} aria-label={t('Fermer')}><X size={17} /></button></div>
        <div className="overflow-y-auto">
          {all.map((g) => <div key={g.key}><div className="px-3 pt-3 pb-1 text-[11px] uppercase tracking-wider text-slate-500">{g.label}</div>
            {g.items.map((it) => { idx++; const me = idx; return <button key={`${g.key}-${it.id}`} type="button" onMouseEnter={() => setSel(me)} onClick={() => go(it)} className={`w-full flex items-center gap-3 px-3 py-2 text-left text-sm ${sel === me ? 'bg-accent/15' : ''}`}>
              <span className="min-w-0 flex-1"><span className="font-medium truncate block">{it.name}</span>{it.sub ? <span className="text-xs text-slate-500 truncate block">{it.sub}</span> : null}</span>
              {it.active === false && <span className="badge bg-red-500/15 text-red-300 shrink-0">{t('inactive')}</span>}
              {sel === me && <CornerDownLeft size={14} className="text-slate-500 shrink-0 hidden sm:block" />}</button>; })}</div>)}
          {!flat.length && <div className="px-3 py-8 text-center text-sm text-slate-500">{q.trim().length < 2 ? t('Tapez au moins 2 caractères. Le résultat ouvre la page concernée avec la recherche déjà remplie.') : busy ? t('Recherche…') : t('Aucun résultat')}</div>}
        </div>
      </div>
    </div>}
  </>;
}
