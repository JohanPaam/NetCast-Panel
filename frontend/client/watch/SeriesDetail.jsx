// Fiche série : infos + sélecteur de saison + épisodes (vignette, SxxExx titre, synopsis, durée) ; lecture avec épisode suivant/précédent.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Clapperboard, Play, Star, ExternalLink, ChevronDown } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';
import PlayerOverlay from './PlayerOverlay.jsx';
import { Chip, FavButton, LazyImg } from './shared.jsx';
import { Shell } from './MovieDetail.jsx';
import { FAV_KEYS, fmtDuration, fmtTime, getResume, resumeKey, resumePos, splitList, useFavorites, browserCaps } from './lib.js';

const S = STR.watch;
const pad2 = (n) => String(n ?? 0).padStart(2, '0');
const epLabel = (e) => `S${pad2(e.season)}E${pad2(e.episode)}`;

export default function SeriesDetail() {
  const { id } = useParams(); const navigate = useNavigate(); const toast = useToast();
  const [s, setS] = useState(null); const [err, setErr] = useState(null);
  const [season, setSeason] = useState(null);
  const [cur, setCur] = useState(null); // { ep, play, startAt }
  const [busy, setBusy] = useState(null);
  const [, toggleFav, hasFav] = useFavorites(FAV_KEYS.series);
  const [, setTick] = useState(0);
  useEffect(() => { window.scrollTo(0, 0); setS(null); setErr(null); setSeason(null); get(`/catalog/series/${id}`).then(setS).catch((e) => setErr(e.status === 404 ? S.notFound : e.message)); }, [id]);

  const seasons = s?.seasons || [];
  const episodes = useMemo(() => (seasons.find((x) => String(x.season) === String(season)) || seasons[0])?.episodes || [], [seasons, season]);
  const allEpisodes = useMemo(() => seasons.flatMap((x) => x.episodes || []), [seasons]);
  // Saison par défaut : celle du dernier épisode en cours de visionnage, sinon la première
  useEffect(() => {
    if (!s || season !== null) return;
    let best = null;
    for (const e of allEpisodes) { const r = getResume(resumeKey('episode', e.id)); if (r && (!best || r.at > best.at)) best = { ...r, season: e.season }; }
    setSeason(best ? best.season : (seasons[0]?.season ?? null));
  }, [s, season, allEpisodes, seasons]);

  const launch = useCallback(async (ep, from, audio = null) => {
    setBusy(ep.id);
    try { const r = await post('/play', { type: 'episode', id: ep.id, caps: browserCaps(), ...(audio != null ? { audio } : {}) }); setCur({ ep, play: r, startAt: from || 0 }); setSeason(ep.season); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  }, [toast]);
  const idx = cur ? allEpisodes.findIndex((e) => e.id === cur.ep.id) : -1;
  const nextEp = idx >= 0 ? allEpisodes[idx + 1] : null; const prevEp = idx > 0 ? allEpisodes[idx - 1] : null;
  const goNext = useMemo(() => (nextEp ? () => launch(nextEp, 0) : undefined), [nextEp, launch]);
  const goPrev = useMemo(() => (prevEp ? () => launch(prevEp, 0) : undefined), [prevEp, launch]);
  // 3.21.0 — arrivée depuis « Continuer à regarder » (?ep=<numéro>) : l'épisode reprend directement
  const [sp, setSp] = useSearchParams();
  useEffect(() => { const want = Number(sp.get('ep')); if (!s || !want) return; setSp({}, { replace: true }); const ep = allEpisodes.find((e) => e.id === want); if (ep) launch(ep, resumePos(resumeKey('episode', ep.id)) || 0); }, [s]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = useCallback(() => { setCur(null); setTick((t) => t + 1); }, []);

  if (err) return <Shell onBack={() => navigate(-1)}><div className="p-10 text-center text-ink-soft">{err}</div></Shell>;
  if (!s) return <Shell onBack={() => navigate(-1)}><div className="flex justify-center py-20"><Spinner /></div></Shell>;
  const genres = splitList(s.genre), cast = splitList(s.cast_list), directors = splitList(s.director);
  return (
    <Shell onBack={() => navigate(-1)} backdrop={s.backdrop || s.poster}>
      <div className="relative px-4 sm:px-8 pb-12 -mt-24 sm:-mt-40 max-w-6xl">
        <div className="flex flex-col sm:flex-row gap-6 sm:gap-8">
          <div className="w-40 sm:w-56 lg:w-64 shrink-0 mx-auto sm:mx-0"><LazyImg src={s.poster} alt={s.name} className="aspect-[2/3] rounded-xl shadow-2xl border border-line" iconSize={40} /></div>
          <div className="min-w-0 flex-1 sm:pt-16">
            <h1 className="text-2xl sm:text-4xl font-bold text-ink-strong break-words">{s.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-soft">
              {s.year && <span>{s.year}</span>}
              <span className="text-accent font-medium">{seasons.length} {seasons.length > 1 ? 'saisons' : 'saison'} · {S.episodes(allEpisodes.length)}</span>
              {s.rating > 0 && <span className="inline-flex items-center gap-1 text-amber-400"><Star size={14} fill="currentColor" />{Number(s.rating).toFixed(1)}</span>}
              {s.trailer && <a href={s.trailer} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-ink-strong"><Clapperboard size={14} />{S.trailer}</a>}
              <FavButton active={hasFav(s.id)} onClick={() => toggleFav(s)} className="p-1" size={18} />
            </div>
            {genres.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{genres.map((g) => <Chip key={g} accent>{g}</Chip>)}</div>}
            {s.plot && <p className="mt-5 text-sm sm:text-[15px] leading-relaxed text-ink whitespace-pre-line">{s.plot}</p>}
            {directors.length > 0 && <p className="mt-4 text-sm text-ink-soft">{S.director} : <span className="text-accent">{directors.join(', ')}</span></p>}
            {cast.length > 0 && <div className="mt-3"><div className="text-sm text-ink-soft mb-1.5">{S.actors} :</div><div className="flex flex-wrap gap-1.5">{cast.map((a) => <Chip key={a}>{a}</Chip>)}</div></div>}
          </div>
        </div>

        {/* Saisons + épisodes */}
        <div className="mt-8 flex items-center gap-3">
          <h2 className="text-lg font-bold text-ink-strong">{S.seasons}</h2>
          <div className="relative">
            <select className="input !w-auto !py-1.5 !pr-9 appearance-none font-semibold uppercase text-sm border-accent/60" value={season ?? ''} onChange={(e) => setSeason(e.target.value)} aria-label={S.seasons}>
              {seasons.map((x) => <option key={x.season} value={x.season}>{S.season(x.season)} ({(x.episodes || []).length})</option>)}
            </select>
            <ChevronDown size={16} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-ink-soft" />
          </div>
        </div>
        {episodes.length === 0 ? <div className="card p-6 mt-3 text-sm text-ink-muted text-center">{S.noEpisode}</div>
          : <ul className="mt-3 space-y-2">
            {episodes.map((e) => <EpisodeRow key={e.id} ep={e} seriesName={s.name} busy={busy === e.id} onPlay={launch} />)}
          </ul>}
      </div>
      {cur && <PlayerOverlay key={cur.ep.id} play={cur.play} title={`${s.name} — ${epLabel(cur.ep)}`} subtitle={cur.ep.title || ''} startAt={cur.startAt} resumeKey={resumeKey('episode', cur.ep.id)} onClose={close} onNext={goNext} onPrev={goPrev} onAudioChange={(idx, pos) => launch(cur.ep, Math.floor(pos || 0), idx)} />}
    </Shell>
  );
}

function EpisodeRow({ ep, busy, onPlay }) {
  const rkey = resumeKey('episode', ep.id);
  const resume = resumePos(rkey); const r = getResume(rkey);
  const pct = r && r.dur ? Math.min(100, Math.round((r.pos / r.dur) * 100)) : 0;
  return (
    <li className="card overflow-hidden flex gap-3 sm:gap-4 hover:border-accent/60 transition-colors">
      <button type="button" className="relative w-32 sm:w-48 shrink-0 group" onClick={() => onPlay(ep, resume || 0)} aria-label={`${S.play} ${epLabel(ep)}`}>
        <LazyImg src={ep.still} alt="" className="aspect-video w-full h-full" iconSize={22} />
        <span className="absolute inset-0 flex items-center justify-center bg-black/30 group-hover:bg-black/50 transition-colors"><span className="w-10 h-10 rounded-full bg-accent/90 text-white flex items-center justify-center">{busy ? <Spinner /> : <Play size={18} className="ml-0.5" />}</span></span>
        {pct > 0 && <span className="absolute bottom-0 inset-x-0 h-1 bg-black/50"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>}
      </button>
      <div className="min-w-0 flex-1 py-2.5 pr-3">
        <div className="font-semibold text-ink-strong truncate"><span className="text-accent">{epLabel(ep)}</span>{ep.title ? ` — ${ep.title}` : ''}</div>
        {ep.plot && <p className="text-xs sm:text-sm text-ink-soft mt-1 line-clamp-2">{ep.plot}</p>}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
          {ep.duration_secs > 0 && <span>{fmtDuration(ep.duration_secs)}</span>}
          {ep.rating > 0 && <span className="inline-flex items-center gap-0.5 text-amber-400"><Star size={11} fill="currentColor" />{Number(ep.rating).toFixed(1)}</span>}
          {ep.air_date && <span>{String(ep.air_date).slice(0, 10)}</span>}
          {ep.direct && <span className="inline-flex items-center gap-1"><ExternalLink size={11} />{S.direct}</span>}
          {resume && <button type="button" className="text-accent hover:underline font-medium" onClick={() => onPlay(ep, resume)}>{S.resumeAt(fmtTime(resume))}</button>}
        </div>
      </div>
    </li>
  );
}
