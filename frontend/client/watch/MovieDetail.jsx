// Fiche film : backdrop flou, affiche, infos, genres, réalisateur, acteurs, synopsis, Lire / Reprendre, favori.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft, Clapperboard, Play, Star, Clock, ExternalLink } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';
import PlayerOverlay from './PlayerOverlay.jsx';
import { Chip, FavButton, LazyImg } from './shared.jsx';
import { FAV_KEYS, fmtDuration, fmtTime, resumeKey, resumePos, splitList, useFavorites, browserCaps } from './lib.js';

const S = STR.watch;

export default function MovieDetail() {
  const { id } = useParams(); const navigate = useNavigate(); const toast = useToast();
  const [m, setM] = useState(null); const [err, setErr] = useState(null);
  const [play, setPlay] = useState(null); const [startAt, setStartAt] = useState(0); const [busy, setBusy] = useState(false);
  const [, toggleFav, hasFav] = useFavorites(FAV_KEYS.movies);
  const [resumeTick, setResumeTick] = useState(0);
  useEffect(() => { window.scrollTo(0, 0); setM(null); setErr(null); get(`/catalog/movies/${id}`).then(setM).catch((e) => setErr(e.status === 404 ? S.notFound : e.message)); }, [id]);
  const rkey = resumeKey('movie', id);
  const resume = resumePos(rkey); // recalculé à chaque rendu (resumeTick force le rendu après fermeture du lecteur)
  const launch = async (from, audio = null) => {
    setBusy(true);
    try { const r = await post('/play', { type: 'movie', id: Number(id), caps: browserCaps(), ...(audio != null ? { audio } : {}) }); setStartAt(from || 0); setPlay(r); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const close = useCallback(() => { setPlay(null); setResumeTick((t) => t + 1); }, []);
  // 3.21.0 — arrivée depuis « Continuer à regarder » (?resume=1) : la lecture reprend directement
  const [sp, setSp] = useSearchParams();
  useEffect(() => { if (!m || !sp.has('resume')) return; setSp({}, { replace: true }); launch(resumePos(rkey) || 0); }, [m]); // eslint-disable-line react-hooks/exhaustive-deps

  if (err) return <Shell onBack={() => navigate(-1)}><div className="p-10 text-center text-ink-soft">{err}</div></Shell>;
  if (!m) return <Shell onBack={() => navigate(-1)}><div className="flex justify-center py-20"><Spinner /></div></Shell>;
  const genres = splitList(m.genre), cast = splitList(m.cast_list), directors = splitList(m.director);
  return (
    <Shell onBack={() => navigate(-1)} backdrop={m.backdrop || m.poster}>
      <div className="relative px-4 sm:px-8 pb-12 -mt-24 sm:-mt-40 max-w-6xl">
        <div className="flex flex-col sm:flex-row gap-6 sm:gap-8">
          <div className="w-40 sm:w-56 lg:w-64 shrink-0 mx-auto sm:mx-0">
            <LazyImg src={m.poster} alt={m.name} className="aspect-[2/3] rounded-xl shadow-2xl border border-line" iconSize={40} />
          </div>
          <div className="min-w-0 flex-1 sm:pt-16">
            <h1 className="text-2xl sm:text-4xl font-bold text-ink-strong break-words">{m.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-soft">
              {m.year && <span>{m.year}</span>}
              {m.duration_secs > 0 && <span className="text-accent font-medium inline-flex items-center gap-1"><Clock size={14} />{fmtDuration(m.duration_secs)}</span>}
              {m.rating > 0 && <span className="inline-flex items-center gap-1 text-amber-400"><Star size={14} fill="currentColor" />{Number(m.rating).toFixed(1)}</span>}
              {m.direct && <span className="inline-flex items-center gap-1" title={S.direct}><ExternalLink size={13} />{S.direct}</span>}
              {m.trailer && <a href={m.trailer} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-ink-strong"><Clapperboard size={14} />{S.trailer}</a>}
              <FavButton active={hasFav(m.id)} onClick={() => toggleFav(m)} className="p-1" size={18} />
            </div>
            {genres.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{genres.map((g) => <Chip key={g} accent>{g}</Chip>)}</div>}
            <div className="mt-5 flex flex-wrap gap-2">
              {resume ? <>
                <button type="button" className="btn-primary" disabled={busy} onClick={() => launch(resume)}><Play size={18} />{S.resumeAt(fmtTime(resume))}</button>
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => launch(0)}>{S.playFromStart}</button>
              </> : <button type="button" className="btn-primary" disabled={busy} onClick={() => launch(0)}>{busy ? <Spinner /> : <Play size={18} />}{S.play}</button>}
            </div>
            {m.plot && <p className="mt-5 text-sm sm:text-[15px] leading-relaxed text-ink whitespace-pre-line">{m.plot}</p>}
            {directors.length > 0 && <p className="mt-4 text-sm text-ink-soft">{S.director} : <span className="text-accent">{directors.join(', ')}</span></p>}
            {cast.length > 0 && <div className="mt-3"><div className="text-sm text-ink-soft mb-1.5">{S.actors} :</div><div className="flex flex-wrap gap-1.5">{cast.map((a) => <Chip key={a}>{a}</Chip>)}</div></div>}
          </div>
        </div>
      </div>
      {play && <PlayerOverlay play={play} title={m.name} subtitle={m.year ? String(m.year) : ''} startAt={startAt} resumeKey={rkey} onClose={close} onAudioChange={(idx, pos) => launch(Math.floor(pos || 0), idx)} />}
    </Shell>
  );
}

/** Cadre commun des fiches : bouton retour + backdrop flouté en haut */
export function Shell({ children, onBack, backdrop }) {
  return (
    <div className="min-h-screen relative">
      <div className="relative h-56 sm:h-80 lg:h-96 overflow-hidden bg-bg-2">
        {backdrop && <img src={backdrop} alt="" className="absolute inset-0 w-full h-full object-cover scale-105 blur-[2px] opacity-70" referrerPolicy="no-referrer" />}
        <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/60 to-bg/20" />
        <button type="button" onClick={onBack} className="absolute top-3 left-3 z-10 inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-black/50 hover:bg-black/70 text-white text-sm font-medium backdrop-blur" style={{ marginTop: 'env(safe-area-inset-top)' }}><ChevronLeft size={18} />{S.back}</button>
      </div>
      {children}
    </div>
  );
}
