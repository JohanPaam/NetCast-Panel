// /guide (espace client, hors lecteur web) : guide des programmes — chaînes en lignes, heures en colonnes, programmes placés à la minute, trait « maintenant ».
// Les chaînes viennent de /catalog/live (déjà filtrées par l'abonnement) ; les programmes sont chargés par lots de 40 chaînes.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useClient } from '../App.jsx';
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Clock, LogOut, Play, X } from 'lucide-react';
import { get } from '../lib/api.js';
import { Brand, Spinner, ThemeToggle, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';
import { CategoryModal, SearchBox, LazyImg } from './shared.jsx';
import { FAV_KEYS, fmtClock, fmtDayLong, norm, useFavorites, useIntersection } from './lib.js';

const S = STR.watch;
const HOURS = 6; const PX_MIN = 4; const ROW_H = 60; const BATCH = 40;
const WIDTH = HOURS * 60 * PX_MIN;
const halfHour = (t) => { const d = new Date(t); d.setMinutes(d.getMinutes() < 30 ? 0 : 30, 0, 0); return d.getTime(); };
const startNow = () => halfHour(Date.now() - 30 * 60000);

export default function GuidePage() {
  const toast = useToast(); const nav = useNavigate(); const { config, logout } = useClient();
  const [data, setData] = useState(null);
  const [cat, setCat] = useState('all'); const [catOpen, setCatOpen] = useState(false); const [q, setQ] = useState('');
  const [favs] = useFavorites(FAV_KEYS.live);
  const [from, setFrom] = useState(startNow);
  const [shown, setShown] = useState(BATCH);
  const [progs, setProgs] = useState({}); // { [id chaîne]: [{ title, description, start, stop }] } pour la fenêtre affichée
  const [sel, setSel] = useState(null); // { ch, p }
  const [now, setNow] = useState(Date.now());
  const loaded = useRef(new Set()); const scroller = useRef(null);

  useEffect(() => { get('/catalog/live').then(setData).catch((e) => { toast.error(e); setData({ categories: [], channels: [] }); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const iv = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(iv); }, []);
  useEffect(() => { if (!sel) return; const h = (e) => e.key === 'Escape' && setSel(null); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [sel]);

  const channels = useMemo(() => (data?.channels || []).filter((c) => c.epg), [data]);
  const catItems = useMemo(() => {
    const count = new Map(); for (const c of channels) for (const id of c.category_ids || []) count.set(id, (count.get(id) || 0) + 1);
    return [{ id: 'all', name: S.allChannels, count: channels.length }, { id: 'fav', name: S.favorites, count: channels.filter((c) => favs[c.id]).length }, ...(data?.categories || []).filter((c) => count.has(c.id)).map((c) => ({ ...c, count: count.get(c.id) }))];
  }, [data, channels, favs]);
  const list = useMemo(() => {
    let l = channels;
    if (cat === 'fav') l = l.filter((c) => favs[c.id]); else if (cat !== 'all') l = l.filter((c) => (c.category_ids || []).some((x) => String(x) === String(cat)));
    const nq = norm(q.trim()); if (nq) l = l.filter((c) => norm(c.name).includes(nq) || String(c.num) === nq);
    return l;
  }, [channels, cat, favs, q]);
  const rows = list.slice(0, shown);

  // nouvelle fenêtre ou nouveau filtre : on repart de zéro
  useEffect(() => { loaded.current = new Set(); setProgs({}); }, [from]);
  useEffect(() => { setShown(BATCH); }, [cat, q]);
  useEffect(() => {
    const need = rows.map((c) => c.id).filter((id) => !loaded.current.has(id)); if (!need.length) return;
    need.forEach((id) => loaded.current.add(id)); const at = from;
    get(`/epg/grid?ids=${need.join(',')}&from=${new Date(from).toISOString()}&hours=${HOURS}`)
      .then((r) => setProgs((p) => (at === from ? { ...p, ...Object.fromEntries(need.map((id) => [id, r?.[id] || []])) } : p)))
      .catch(() => need.forEach((id) => loaded.current.delete(id)));
  }, [rows, from]);
  // à l'ouverture et à chaque retour sur « maintenant » : l'heure courante est amenée à gauche de la grille
  useEffect(() => { const el = scroller.current; if (!el || !data) return; const x = ((Date.now() - from) / 60000) * PX_MIN; el.scrollLeft = x > 0 && x < WIDTH ? Math.max(0, x - 60) : 0; }, [from, !!data]); // eslint-disable-line react-hooks/exhaustive-deps

  const more = useIntersection(() => setShown((n) => (n < list.length ? n + BATCH : n)));
  const ticks = useMemo(() => Array.from({ length: HOURS * 2 }, (_, i) => from + i * 30 * 60000), [from]);
  const nowX = ((now - from) / 60000) * PX_MIN;
  const days = useMemo(() => Array.from({ length: 9 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() + i - 1); d.setHours(i === 1 ? new Date().getHours() : 6, 0, 0, 0); return d.getTime(); }), []);
  const dayOf = (t) => new Date(t).toDateString();
  const watch = (ch) => { try { localStorage.setItem('sb_last_live', String(ch.id)); } catch {} nav('/watch/tv'); }; // même clé que TvPage : la chaîne y est présélectionnée
  const block = (p) => { const a = Math.max(+new Date(p.start), from); const b = Math.min(+new Date(p.stop), from + HOURS * 3600e3); return { left: ((a - from) / 60000) * PX_MIN, width: Math.max(2, ((b - a) / 60000) * PX_MIN - 2) }; };

  if (!data) return <div className="min-h-[60vh] flex items-center justify-center"><Spinner /></div>;
  return (
    <div className="h-[100dvh] flex flex-col">
      <header className="shrink-0 bg-bg border-b border-line" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="px-3 md:px-4 h-14 flex items-center gap-2">
          <Link to="/" className="btn-icon" aria-label={STR.back}><ArrowLeft size={18} /></Link>
          <Brand config={config} />
          <div className="ml-auto flex items-center gap-1"><ThemeToggle /><button type="button" className="btn-secondary !py-1.5 !px-3" onClick={logout} aria-label={STR.logout}><LogOut size={16} /><span className="hidden sm:inline">{STR.logout}</span></button></div>
        </div>
      </header>
      <div className="px-3 md:px-4 py-2 flex flex-wrap items-center gap-2 border-b border-line bg-bg-2/60 shrink-0">
        <h1 className="font-bold text-ink-strong mr-1">{S.guide}</h1>
        <div className="flex items-center gap-1">
          <button type="button" className="btn-icon" onClick={() => setFrom((f) => f - HOURS * 3600e3)} aria-label={S.guideEarlier} title={S.guideEarlier}><ChevronLeft size={18} /></button>
          <button type="button" className="btn-secondary !py-1.5 !px-3 text-sm" onClick={() => setFrom(startNow())}><Clock size={15} />{S.guideNow}</button>
          <button type="button" className="btn-icon" onClick={() => setFrom((f) => f + HOURS * 3600e3)} aria-label={S.guideLater} title={S.guideLater}><ChevronRight size={18} /></button>
        </div>
        <select id="guide-day" className="input !w-auto !py-1.5 text-sm capitalize" aria-label={S.guideDay} value={days.find((d) => dayOf(d) === dayOf(from)) ?? ''} onChange={(e) => setFrom(dayOf(Number(e.target.value)) === dayOf(Date.now()) ? startNow() : halfHour(Number(e.target.value)))}>
          {days.every((d) => dayOf(d) !== dayOf(from)) && <option value="">{fmtDayLong(from)}</option>}
          {days.map((d) => <option key={d} value={d}>{fmtDayLong(d)}</option>)}
        </select>
        <button type="button" className="min-w-0 flex items-center gap-1.5 font-bold uppercase tracking-wide text-sm text-ink-strong" onClick={() => setCatOpen(true)} aria-haspopup="dialog">
          <span className="text-accent truncate max-w-[40vw]">{catItems.find((c) => String(c.id) === String(cat))?.name || S.allChannels}</span><ChevronDown size={16} className="shrink-0 text-ink-soft" />
        </button>
        <div className="ml-auto"><SearchBox value={q} onChange={setQ} placeholder={S.searchChannels} /></div>
      </div>

      {!list.length ? <p className="p-8 text-center text-ink-soft">{channels.length ? S.guideNoMatch : S.guideEmpty}</p> : (
        <div ref={scroller} className="flex-1 min-h-0 overflow-auto overscroll-contain">
          <div className="relative" style={{ width: `calc(var(--gl) + ${WIDTH}px)`, '--gl': 'clamp(96px, 26vw, 200px)' }}>
            {/* Heures */}
            <div className="sticky top-0 z-20 flex h-9 bg-bg-2 border-b border-line text-xs text-ink-soft">
              <div className="sticky left-0 z-10 shrink-0 bg-bg-2 border-r border-line flex items-center px-2 font-medium capitalize truncate" style={{ width: 'var(--gl)' }}>{new Date(from).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}</div>
              {ticks.map((t) => <div key={t} className="shrink-0 border-l border-line/60 pl-1.5 flex items-center tabular-nums" style={{ width: 30 * PX_MIN }}>{fmtClock(t)}</div>)}
            </div>
            {/* Trait « maintenant » */}
            {nowX > 0 && nowX < WIDTH && <div className="absolute top-9 bottom-0 w-0.5 bg-accent z-10 pointer-events-none" style={{ left: `calc(var(--gl) + ${nowX}px)` }} aria-hidden="true" />}
            {rows.map((ch) => (
              <div key={ch.id} className="flex border-b border-line/60" style={{ height: ROW_H }}>
                <button type="button" onClick={() => watch(ch)} title={`${S.guideWatch} ${ch.name}`} className="sticky left-0 z-[15] shrink-0 bg-bg border-r border-line flex items-center gap-2 px-2 text-left hover:bg-bg-3" style={{ width: 'var(--gl)' }}>
                  <LazyImg src={ch.logo} className="w-9 h-9 shrink-0 rounded bg-bg-3 object-contain hidden sm:block" iconSize={18} />
                  <span className="text-xs sm:text-sm font-medium text-ink-strong line-clamp-2 break-words min-w-0">{ch.name}</span>
                </button>
                <div className="relative" style={{ width: WIDTH }}>
                  {!progs[ch.id] ? null : !progs[ch.id].length ? <span className="absolute inset-y-0 left-3 flex items-center text-xs text-ink-muted">{S.guideNoProg}</span>
                    : progs[ch.id].map((p) => { const b = block(p); const live = +new Date(p.start) <= now && +new Date(p.stop) > now; return (
                      <button type="button" key={p.start} onClick={() => setSel({ ch, p })} title={`${fmtClock(p.start)} – ${fmtClock(p.stop)} · ${p.title}`}
                        className={`absolute top-1 bottom-1 rounded-md px-2 text-left overflow-hidden border transition-colors ${live ? 'bg-accent/20 border-accent/60 text-ink-strong' : +new Date(p.stop) <= now ? 'bg-bg-2 border-line text-ink-muted' : 'bg-bg-3 border-line text-ink hover:border-accent/60'}`} style={b}>
                        {b.width > 44 && <><span className="block text-xs font-medium truncate">{p.title}</span><span className="block text-[11px] text-ink-soft tabular-nums truncate">{fmtClock(p.start)} – {fmtClock(p.stop)}</span></>}
                      </button>); })}
                </div>
              </div>
            ))}
            {shown < list.length && <div ref={more} className="h-16 flex items-center justify-center"><Spinner /></div>}
          </div>
        </div>
      )}

      <CategoryModal open={catOpen} onClose={() => setCatOpen(false)} items={catItems} value={cat} onSelect={setCat} />
      {sel && (
        <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && setSel(null)} role="dialog" aria-modal="true" aria-label={sel.p.title}>
          <div className="card w-full sm:max-w-lg p-5 space-y-3 rounded-b-none sm:rounded-b-2xl max-h-[85dvh] overflow-y-auto">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1"><p className="text-xs text-accent font-semibold uppercase tracking-wide truncate">{sel.ch.name}</p><h2 className="text-lg font-bold text-ink-strong">{sel.p.title}</h2></div>
              <button type="button" className="btn-icon shrink-0" onClick={() => setSel(null)} aria-label={S.close}><X size={20} /></button>
            </div>
            <p className="text-sm text-ink-soft capitalize">{fmtDayLong(sel.p.start)} · <span className="tabular-nums">{fmtClock(sel.p.start)} – {fmtClock(sel.p.stop)}</span></p>
            {sel.p.description && <p className="text-sm text-ink whitespace-pre-line">{sel.p.description}</p>}
            <button type="button" className="btn-primary w-full" onClick={() => watch(sel.ch)}><Play size={17} />{S.guideWatch} {sel.ch.name}</button>
          </div>
        </div>
      )}
    </div>
  );
}
