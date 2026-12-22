// Rangée « Continuer à regarder » (3.21.0) : films et épisodes commencés, sur tous les appareils du client. Reprise au clic.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Play } from 'lucide-react';
import { STR } from '../strings.js';
import { LazyImg } from './shared.jsx';
import { pullResume, dropResume, fmtTime } from './lib.js';

const S = STR.watch;

export default function ContinueRow() {
  const [items, setItems] = useState([]); const navigate = useNavigate();
  useEffect(() => { let on = true; pullResume().then((l) => on && setItems(l)).catch(() => {}); return () => { on = false; }; }, []);
  if (!items.length) return null;
  const open = (x) => navigate(x.kind === 'movie' ? `/watch/movies/${x.id}?resume=1` : `/watch/series/${x.series_id}?ep=${x.id}`);
  const remove = (x) => { setItems((l) => l.filter((y) => y !== x)); dropResume(x.kind, x.id); };
  return <section className="px-4 sm:px-6 pt-4" aria-label={S.continueTitle}>
    <h2 className="text-base font-semibold text-ink-strong mb-2">{S.continueTitle}</h2>
    <ul className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4 sm:-mx-6 sm:px-6 snap-x">{items.map((x) => {
      const pct = x.dur ? Math.min(100, Math.round((x.pos / x.dur) * 100)) : 0;
      const sub = x.kind === 'episode' ? `S${x.season} E${x.episode}${x.next ? ` · ${S.continueNext}` : ''}` : (x.dur ? S.continueLeft(fmtTime(Math.max(0, x.dur - x.pos))) : '');
      return <li key={`${x.kind}:${x.id}`} className="relative shrink-0 w-28 sm:w-32 snap-start">
        <button type="button" className="group block w-full text-left" onClick={() => open(x)} aria-label={`${S.play} ${x.name}`}>
          <div className="relative aspect-[2/3] rounded-xl overflow-hidden bg-bg-3 border border-line">
            <LazyImg src={x.poster} alt="" className="w-full h-full object-cover" />
            <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"><Play size={30} className="text-white" /></span>
            <span className="absolute inset-x-0 bottom-0 h-1 bg-black/60"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
          </div>
          <div className="mt-1.5 text-xs font-medium text-ink-strong truncate">{x.name}</div>
          <div className="text-[11px] text-ink-muted truncate">{sub}</div>
        </button>
        <button type="button" className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-black" onClick={() => remove(x)} aria-label={`${S.continueRemove} : ${x.name}`} title={S.continueRemove}><X size={14} /></button>
      </li>; })}</ul>
  </section>;
}
