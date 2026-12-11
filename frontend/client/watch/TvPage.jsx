// /watch/tv : lecteur + EPG de la chaîne + liste des chaînes (virtualisée, EPG « maintenant » chargé par lots de 100 ids visibles).
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, History, Tv, ListVideo, CalendarClock } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';
import Player from './Player.jsx';
import { CategoryModal, FavButton, SearchBox } from './shared.jsx';
import { FAV_KEYS, fmtClock, fmtDayLong, norm, padNum, useFavorites, browserCaps } from './lib.js';

const S = STR.watch;
const ROW_H = 64; // hauteur d'une ligne de chaîne (px)
const OVERSCAN = 8;
const LAST_KEY = 'sb_last_live';

export default function TvPage() {
  const toast = useToast(); const toastRef = useRef(toast); toastRef.current = toast;
  const [data, setData] = useState(null); // { categories, channels }
  const [cat, setCat] = useState(() => { try { return localStorage.getItem('sb_live_cat') || 'all'; } catch { return 'all'; } });
  const [catOpen, setCatOpen] = useState(false);
  const [q, setQ] = useState('');
  const [favs, toggleFav, hasFav] = useFavorites(FAV_KEYS.live);
  const [current, setCurrent] = useState(null); // chaîne sélectionnée
  const [play, setPlay] = useState(null);
  const [mobileTab, setMobileTab] = useState('list'); // list | epg
  const [epgNow, setEpgNow] = useState({}); // { [id]: { title, start, stop, next_title, next_start } }
  const epgRef = useRef({}); const pendingRef = useRef(new Set());
  const playerRef = useRef(null);

  useEffect(() => { get('/catalog/live').then(setData).catch((e) => { toast.error(e); setData({ categories: [], channels: [] }); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem('sb_live_cat', String(cat)); } catch {} }, [cat]);

  const channels = data?.channels || [];
  const catItems = useMemo(() => [
    { id: 'all', name: S.allChannels, count: channels.length },
    { id: 'fav', name: S.favorites, count: channels.filter((c) => favs[c.id]).length },
    ...(data?.categories || []),
  ], [data, channels, favs]);
  const catName = useMemo(() => catItems.find((c) => String(c.id) === String(cat))?.name || S.allChannels, [catItems, cat]);

  const list = useMemo(() => {
    let l = channels;
    if (cat === 'fav') l = l.filter((c) => favs[c.id]);
    else if (cat !== 'all') l = l.filter((c) => String(c.category_id) === String(cat) || (c.category_ids || []).some((x) => String(x) === String(cat)));
    const nq = norm(q.trim());
    if (nq) l = l.filter((c) => norm(c.name).includes(nq) || String(c.num) === nq);
    return l;
  }, [channels, cat, favs, q]);

  // EPG « maintenant » pour les ids visibles (par lots de 100), rechargé quand le programme est terminé
  const requestNow = useCallback((ids) => {
    const now = Date.now();
    const need = ids.filter((id) => { const e = epgRef.current[id]; if (pendingRef.current.has(id)) return false; if (!e) return true; return e.stop && new Date(e.stop).getTime() < now; });
    if (!need.length) return;
    for (let i = 0; i < need.length; i += 100) {
      const batch = need.slice(i, i + 100); batch.forEach((id) => pendingRef.current.add(id));
      get(`/epg/now?ids=${batch.join(',')}`).then((r) => {
        batch.forEach((id) => { pendingRef.current.delete(id); epgRef.current[id] = (r && r[id]) || { title: '', stop: new Date(now + 10 * 60000).toISOString() }; });
        setEpgNow({ ...epgRef.current });
      }).catch(() => { batch.forEach((id) => pendingRef.current.delete(id)); });
    }
  }, []);
  // Rafraîchissement périodique du programme de la chaîne en cours
  useEffect(() => { if (!current) return; const id = setInterval(() => requestNow([current.id]), 60000); return () => clearInterval(id); }, [current, requestNow]);

  const select = useCallback(async (ch) => {
    if (!ch) return;
    setCurrent(ch); requestNow([ch.id]);
    try { localStorage.setItem(LAST_KEY, String(ch.id)); } catch {}
    try { const r = await post('/play', { type: 'live', id: ch.id, caps: browserCaps() }); setPlay({ ...r, type: 'live', _chId: ch.id }); }
    catch (e) { toastRef.current.error(e); setPlay(null); }
  }, [requestNow]);

  // Dernière chaîne regardée : on la sélectionne sans lancer la lecture (autoplay bloqué sans interaction), juste l'EPG
  useEffect(() => { if (!data || current) return; let last = null; try { last = localStorage.getItem(LAST_KEY); } catch {} const ch = channels.find((c) => String(c.id) === String(last)); if (ch) { setCurrent(ch); requestNow([ch.id]); } }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const keyNav = useCallback((dir) => { if (!current) return select(list[0]); const i = list.findIndex((c) => c.id === current.id); const n = list[(i + dir + list.length) % list.length]; if (n) select(n); }, [current, list, select]);

  const nowOf = current ? epgNow[current.id] : null;
  const subtitle = nowOf?.title ? `${fmtClock(nowOf.start)} ${nowOf.title}` : '';

  return (
    <div className="md:h-screen md:grid md:grid-cols-[minmax(0,1fr)_420px] lg:grid-cols-[minmax(0,1fr)_460px] xl:grid-cols-[minmax(0,1fr)_520px] md:grid-rows-[auto_minmax(0,1fr)] md:overflow-hidden">
      {/* Lecteur (sticky sur mobile) */}
      <div className="sticky top-0 z-20 md:static bg-bg md:col-start-1 md:row-start-1 md:border-r border-line">
          <div className="h-11 px-3 md:px-4 flex items-center gap-3 border-b border-line">
            <span className="font-bold text-ink-strong truncate">{current ? `${padNum(current.num)} · ${current.name}` : S.tv}</span>
            <span className="ml-auto text-sm text-ink-soft truncate hidden sm:block">{subtitle}</span>
          </div>
          {play ? <Player key={play.url} play={play} subtitle={nowOf?.title || ''} onKeyNav={keyNav} className="aspect-video w-full max-h-[62vh] md:max-h-[56vh]" />
            : <div ref={playerRef} className="aspect-video w-full max-h-[62vh] bg-black flex flex-col items-center justify-center text-ink-soft gap-2 px-4 text-center">
              {current ? <button type="button" className="btn-primary" onClick={() => select(current)}><Tv size={18} />{S.play} · {current.name}</button> : <><Tv size={36} className="opacity-50" /><span className="text-sm">{S.selectChannel}</span></>}
            </div>}
          {/* Onglets mobile */}
          <div className="md:hidden flex border-b border-line bg-bg-2" role="tablist">
            {[['list', S.channels, ListVideo], ['epg', S.guide, CalendarClock]].map(([k, l, I]) => <button key={k} type="button" role="tab" aria-selected={mobileTab === k} className={`flex-1 py-2.5 text-sm font-medium inline-flex items-center justify-center gap-1.5 border-b-2 ${mobileTab === k ? 'border-accent text-ink-strong' : 'border-transparent text-ink-soft'}`} onClick={() => setMobileTab(k)}><I size={16} />{l}</button>)}
          </div>
      </div>
      {/* EPG de la chaîne */}
      <div className={`${mobileTab === 'epg' ? '' : 'hidden'} md:block md:col-start-1 md:row-start-2 md:min-h-0 md:overflow-y-auto md:border-r border-line`}>
        <ChannelEpg channel={current} />
      </div>

      {/* Liste des chaînes */}
      <div className={`${mobileTab === 'list' ? '' : 'hidden'} md:flex md:flex-col md:col-start-2 md:row-start-1 md:row-span-2 md:min-h-0`}>
        <div className="h-12 px-3 flex items-center gap-2 border-b border-line bg-bg-2/60 shrink-0">
          <button type="button" className="min-w-0 flex items-center gap-1.5 font-bold uppercase tracking-wide text-sm text-ink-strong" onClick={() => setCatOpen(true)} aria-haspopup="dialog">
            <span className="shrink-0">{S.category} :</span><span className="text-accent truncate">{catName}</span><ChevronDown size={16} className="shrink-0 text-ink-soft" />
          </button>
          <div className="ml-auto"><SearchBox value={q} onChange={setQ} placeholder={S.searchChannels} /></div>
        </div>
        {!data ? <div className="flex justify-center py-12"><Spinner /></div>
          : list.length === 0 ? <div className="p-8 text-center text-sm text-ink-muted">{cat === 'fav' ? S.noFav : q ? S.noResult : S.noChannel}</div>
            : <ChannelList list={list} currentId={current?.id} epgNow={epgNow} onSelect={select} onVisible={requestNow} hasFav={hasFav} toggleFav={toggleFav} />}
      </div>
      <CategoryModal open={catOpen} onClose={() => setCatOpen(false)} items={catItems} value={cat} onSelect={setCat} />
    </div>
  );
}

/** Liste virtualisée : seules les lignes visibles (+ overscan) sont rendues ; fonctionne dans un conteneur scrollable (desktop) ou la fenêtre (mobile). */
function ChannelList({ list, currentId, epgNow, onSelect, onVisible, hasFav, toggleFav }) {
  const boxRef = useRef(null);
  const [range, setRange] = useState([0, 30]);
  const [winMode, setWinMode] = useState(false);
  const compute = useCallback(() => {
    const el = boxRef.current; if (!el) return;
    const inWindow = el.clientHeight === 0 || getComputedStyle(el).overflowY !== 'auto';
    setWinMode(inWindow);
    let top, h;
    if (inWindow) { const r = el.getBoundingClientRect(); top = Math.max(0, -r.top); h = window.innerHeight; } else { top = el.scrollTop; h = el.clientHeight; }
    const start = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
    const end = Math.min(list.length, Math.ceil((top + h) / ROW_H) + OVERSCAN);
    setRange((r) => (r[0] === start && r[1] === end ? r : [start, end]));
  }, [list.length]);
  useEffect(() => {
    compute();
    const el = boxRef.current; let raf = 0;
    const h = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; compute(); }); };
    el?.addEventListener('scroll', h, { passive: true }); window.addEventListener('scroll', h, { passive: true }); window.addEventListener('resize', h);
    return () => { el?.removeEventListener('scroll', h); window.removeEventListener('scroll', h); window.removeEventListener('resize', h); if (raf) cancelAnimationFrame(raf); };
  }, [compute]);
  // EPG des lignes visibles (débounce léger)
  useEffect(() => { const id = setTimeout(() => onVisible(list.slice(range[0], range[1]).map((c) => c.id)), 200); return () => clearTimeout(id); }, [range, list, onVisible]);
  // Défilement vers la chaîne courante à l'ouverture
  const didScroll = useRef(false);
  useEffect(() => { if (didScroll.current || !currentId || !boxRef.current) return; const i = list.findIndex((c) => c.id === currentId); if (i < 0) return; didScroll.current = true; if (!winMode) boxRef.current.scrollTop = Math.max(0, i * ROW_H - 100); }, [currentId, list, winMode]);

  const slice = list.slice(range[0], range[1]);
  return (
    <div ref={boxRef} className="md:flex-1 md:min-h-0 md:overflow-y-auto" role="listbox" aria-label={S.channels}>
      <div style={{ height: list.length * ROW_H, position: 'relative' }}>
        <div style={{ transform: `translateY(${range[0] * ROW_H}px)` }}>
          {slice.map((c) => <ChannelRow key={c.id} ch={c} active={c.id === currentId} now={epgNow[c.id]} onSelect={onSelect} fav={hasFav(c.id)} toggleFav={toggleFav} />)}
        </div>
      </div>
    </div>
  );
}

const ChannelRow = memo(function ChannelRow({ ch, active, now, onSelect, fav, toggleFav }) {
  return (
    <div role="option" aria-selected={active} tabIndex={0} onClick={() => onSelect(ch)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(ch); } }}
      className={`group flex items-center gap-3 px-3 border-b border-line cursor-pointer transition-colors ${ch.unsupported ? 'opacity-60' : ''} ${active ? 'bg-accent/15 border-l-4 border-l-accent' : 'hover:bg-bg-3 border-l-4 border-l-transparent'}`} style={{ height: ROW_H }}>
      <span className="w-9 text-right font-mono text-sm text-ink-soft shrink-0">{padNum(ch.num)}</span>
      <Logo src={ch.logo} />
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-ink-strong truncate text-[15px] flex items-center gap-1.5">{ch.name}{ch.unsupported && <span className="text-[10px] font-medium px-1.5 py-px rounded bg-amber-500/15 text-amber-400 shrink-0" title={S.unsupportedHint}>{S.unsupported}</span>}</div>
        <div className="text-sm text-ink-soft truncate">{now?.title ? <>{now.title}</> : <span className="text-ink-muted">{now ? '—' : '…'}</span>}</div>
      </div>
      {ch.archive_hours > 0 && <History size={18} className="text-ink-soft shrink-0" title={S.archive} aria-label={S.archive} />}
      <FavButton active={fav} onClick={() => toggleFav(ch)} className={`p-1.5 shrink-0 ${fav ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`} size={17} />
    </div>
  );
});

const Logo = memo(function Logo({ src }) {
  const [err, setErr] = useState(false);
  useEffect(() => setErr(false), [src]);
  return <div className="w-14 h-10 shrink-0 rounded bg-white/5 flex items-center justify-center overflow-hidden">
    {src && !err ? <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setErr(true)} className="max-w-full max-h-full object-contain" /> : <Tv size={18} className="text-ink-muted" />}
  </div>;
});

/** EPG de la chaîne sélectionnée (-2 h → +24 h), « maintenant » surligné, bouton « Aller au programme actuel » */
function ChannelEpg({ channel }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState(false);
  const nowRef = useRef(null); const boxRef = useRef(null);
  const [tick, setTick] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setTick(Date.now()), 30000); return () => clearInterval(id); }, []);
  useEffect(() => {
    if (!channel) { setRows(null); return; }
    let alive = true; setRows(null); setErr(false);
    get(`/epg/channel/${channel.id}?hours=24`).then((r) => { if (alive) setRows(Array.isArray(r) ? r : []); }).catch(() => { if (alive) { setRows([]); setErr(true); } });
    return () => { alive = false; };
  }, [channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const goNow = useCallback(() => nowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), []);
  useEffect(() => { if (rows?.length) setTimeout(goNow, 50); }, [rows, goNow]);
  if (!channel) return <div className="p-6 text-sm text-ink-muted text-center">{S.chooseChannel}</div>;
  if (rows === null) return <div className="flex justify-center py-8"><Spinner /></div>;
  if (!rows.length) return <div className="p-6 text-sm text-ink-muted text-center">{err ? S.noEpg : S.noEpg}</div>;
  const now = tick; let lastDay = '';
  return (
    <div ref={boxRef} className="relative">
      <ul className="divide-y divide-line pb-16">
        {rows.map((p, i) => {
          const st = new Date(p.start).getTime(), en = new Date(p.stop).getTime();
          const isNow = st <= now && now < en; const past = en <= now;
          const day = new Date(p.start).toDateString(); const showDay = day !== lastDay && i > 0; lastDay = day;
          const pct = isNow ? Math.round(((now - st) / (en - st)) * 100) : 0;
          return <li key={`${p.start}-${i}`}>
            {showDay && <div className="text-center text-sm font-semibold text-ink py-2 bg-bg-2 border-b border-line capitalize">{fmtDayLong(p.start)}</div>}
            <div ref={isNow ? nowRef : undefined} className={`px-4 py-2.5 flex gap-3 items-start ${isNow ? 'bg-accent/15 border-l-4 border-accent' : 'border-l-4 border-transparent'} ${past ? 'opacity-50' : ''}`}>
              <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${isNow ? 'bg-emerald-400' : 'bg-sky-400'}`} aria-hidden="true" />
              <span className="font-mono text-sm text-ink-soft shrink-0 w-12">{fmtClock(p.start)}</span>
              <div className="min-w-0 flex-1">
                <div className={`font-medium truncate ${isNow ? 'text-ink-strong' : 'text-ink'}`}>{p.title}</div>
                {isNow && <>
                  {p.description && <p className="text-xs text-ink-soft mt-1 line-clamp-3">{p.description}</p>}
                  <div className="h-1 rounded-full bg-bg-4 mt-2 overflow-hidden"><div className="h-full bg-accent" style={{ width: `${pct}%` }} /></div>
                </>}
              </div>
            </div>
          </li>;
        })}
      </ul>
      <button type="button" onClick={goNow} className="sticky bottom-3 float-right mr-3 btn-primary !py-2 !px-3 text-sm shadow-xl"><ListVideo size={16} />{S.goNow}</button>
    </div>
  );
}
