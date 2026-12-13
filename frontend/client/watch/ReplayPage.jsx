// /watch/replay : chaînes avec replay (grille) ; /watch/replay/:id : programmes passés d'une chaîne, jour par jour (3.16.0).
// La lecture passe par POST /play (type « replay ») et le lecteur commun, comme le direct, les films et les séries.
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronDown, ChevronLeft, History, Play, Tv } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';
import PlayerOverlay from './PlayerOverlay.jsx';
import { CategoryModal, SearchBox } from './shared.jsx';
import { fmtClock, fmtDuration, norm, browserCaps } from './lib.js';
import { replayDays, programmesOfDay } from './pure.js';

const S = STR.watch;
const Logo = ({ src, className = '' }) => (
  <div className={`flex items-center justify-center bg-bg-3 rounded-lg overflow-hidden text-ink-muted ${className}`}>
    {src ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="max-w-full max-h-full object-contain" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <Tv size={24} />}
  </div>
);

export default function ReplayPage() {
  const { id } = useParams();
  return id ? <ReplayChannel key={id} id={Number(id)} /> : <ReplayGrid />;
}

function ReplayGrid() {
  const toast = useToast();
  const [data, setData] = useState(null); const [cat, setCat] = useState('all'); const [catOpen, setCatOpen] = useState(false); const [q, setQ] = useState('');
  useEffect(() => { get('/catalog/live').then(setData).catch((e) => { toast.error(e); setData({ categories: [], channels: [] }); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const channels = useMemo(() => (data?.channels || []).filter((c) => c.archive_hours > 0), [data]);
  const catItems = useMemo(() => {
    const n = new Map(); for (const c of channels) for (const k of c.category_ids || []) n.set(k, (n.get(k) || 0) + 1);
    return [{ id: 'all', name: S.allChannels, count: channels.length }, ...(data?.categories || []).filter((c) => n.has(c.id)).map((c) => ({ id: c.id, name: c.name, count: n.get(c.id) }))];
  }, [data, channels]);
  const catName = catItems.find((c) => String(c.id) === String(cat))?.name || S.allChannels;
  const list = useMemo(() => { const nq = norm(q); return channels.filter((c) => (cat === 'all' || (c.category_ids || []).includes(Number(cat))) && (!nq || norm(c.name).includes(nq))); }, [channels, cat, q]);
  return (
    <div className="p-3 sm:p-5">
      <div className="flex items-center gap-2 mb-4 min-w-0">
        <h1 className="text-xl sm:text-2xl font-bold text-ink-strong inline-flex items-center gap-2 shrink-0"><History size={22} className="text-accent" />{S.replay}</h1>
        <button type="button" className="chip !py-1.5 border border-line inline-flex items-center gap-1.5 min-w-0 max-w-[220px]" onClick={() => setCatOpen(true)} aria-haspopup="dialog"><span className="text-accent truncate">{catName}</span><ChevronDown size={14} className="shrink-0" /></button>
        <div className="ml-auto"><SearchBox value={q} onChange={setQ} placeholder={S.searchChannels} /></div>
      </div>
      {!data ? <div className="flex justify-center py-12"><Spinner /></div>
        : list.length === 0 ? <div className="p-8 text-center text-sm text-ink-muted">{channels.length === 0 ? S.replayNone : q ? S.noResult : S.noChannel}</div>
          : <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
            {list.map((c) => (
              <Link key={c.id} to={`/watch/replay/${c.id}`} className={`group block rounded-xl bg-bg-2 border border-line hover:border-accent/70 focus-visible:border-accent transition-colors p-3 ${c.unsupported ? 'opacity-60' : ''}`} title={c.name}>
                <Logo src={c.logo} className="w-full aspect-video" />
                <div className="mt-2 text-sm font-medium text-ink-strong truncate">{c.name}</div>
                <div className="text-[11px] text-ink-muted">{S.replayDepth(c.archive_hours)}</div>
              </Link>
            ))}
          </div>}
      <CategoryModal open={catOpen} onClose={() => setCatOpen(false)} items={catItems} value={cat} onSelect={setCat} />
    </div>
  );
}

function ReplayChannel({ id }) {
  const toast = useToast();
  const [d, setD] = useState(null); const [error, setError] = useState(''); const [day, setDay] = useState(null);
  const [cur, setCur] = useState(null); // { p, play }
  const [busy, setBusy] = useState(null);
  useEffect(() => { get(`/replay/${id}`).then(setD).catch((e) => setError(e.message || S.replayNone)); }, [id]);
  const days = useMemo(() => (d ? replayDays(d.hours) : []), [d]);
  const key = day || days[0]?.key;
  const list = useMemo(() => programmesOfDay(d?.programmes, key), [d, key]);
  const now = Date.now();
  const launch = async (p) => {
    if (busy) return; setBusy(p.start);
    try { const r = await post('/play', { type: 'replay', id, start: p.start, stop: p.stop, caps: browserCaps() }); setCur({ p, play: r }); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  const dayLabel = (x) => (x.index === 0 ? S.today : x.index === 1 ? S.yesterday : new Date(x.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' }));
  return (
    <div className="p-3 sm:p-5 max-w-4xl mx-auto">
      <div className="flex items-center gap-3 mb-4 min-w-0">
        <Link to="/watch/replay" className="btn-icon !p-2 rounded-full bg-bg-3 border border-line shrink-0" aria-label={STR.back} title={STR.back}><ChevronLeft size={20} /></Link>
        {d && <Logo src={d.logo} className="w-16 h-10 shrink-0" />}
        <div className="min-w-0"><h1 className="text-lg sm:text-xl font-bold text-ink-strong truncate">{d?.name || S.replay}</h1>{d && <div className="text-xs text-ink-muted">{S.replay} · {S.replayDepth(d.hours)}</div>}</div>
      </div>
      {error ? <div className="p-8 text-center text-sm text-ink-muted">{error}</div>
        : !d ? <div className="flex justify-center py-12"><Spinner /></div>
          : <>
            <div className="flex gap-2 overflow-x-auto pb-2 mb-3" role="tablist" aria-label={S.replayDays}>
              {days.map((x) => <button key={x.key} type="button" role="tab" aria-selected={x.key === key} onClick={() => setDay(x.key)} className={`shrink-0 px-3.5 py-2 rounded-full text-sm font-medium capitalize border transition-colors ${x.key === key ? 'bg-accent text-white border-accent' : 'bg-bg-2 text-ink-soft border-line hover:text-ink-strong'}`}>{dayLabel(x)}</button>)}
            </div>
            {list.length === 0 ? <div className="card p-8 text-center text-sm text-ink-muted">{S.replayNoProg}</div>
              : <ul className="card divide-y divide-line overflow-hidden">
                {list.map((p) => {
                  const live = +new Date(p.stop) > now;
                  return (
                    <li key={p.start}>
                      <button type="button" disabled={!p.available || !!busy} onClick={() => launch(p)} className={`w-full text-left px-3 sm:px-4 py-3 flex items-start gap-3 transition-colors ${p.available ? 'hover:bg-bg-3' : 'opacity-50 cursor-not-allowed'}`}>
                        <span className="w-12 shrink-0 tabular-nums text-sm font-semibold text-ink-strong pt-0.5">{fmtClock(p.start)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium text-ink-strong">{p.title || '—'}{live && <span className="ml-2 text-[10px] font-medium px-1.5 py-px rounded bg-accent/20 text-accent align-middle">{S.replayLive}</span>}</span>
                          <span className="block text-xs text-ink-muted">{fmtDuration((+new Date(p.stop) - +new Date(p.start)) / 1000)}{p.category ? ` · ${p.category}` : ''}{!p.available && <span className="text-amber-400"> · {S.replayUnavailable}</span>}</span>
                          {p.description && <span className="block text-sm text-ink-soft mt-1 line-clamp-2">{p.description}</span>}
                        </span>
                        {p.available && <span className="shrink-0 mt-1 text-accent">{busy === p.start ? <Spinner /> : <Play size={20} />}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>}
          </>}
      {cur && <PlayerOverlay noIntro play={cur.play} title={d?.name || ''} subtitle={`${cur.p.title || ''} · ${fmtClock(cur.p.start)}`} onClose={() => setCur(null)} />}
    </div>
  );
}
