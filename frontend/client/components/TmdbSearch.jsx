// Champ titre avec autocomplétion TMDB (debounce 300 ms). Sélection = remplit title/tmdb_id/poster/year ; titre libre toujours possible.
import { useEffect, useId, useRef, useState } from 'react';
import { Film, X } from 'lucide-react';
import { get } from '../lib/api.js';
import { Input, Spinner } from './ui.jsx';
import { STR } from '../strings.js';

/** value = { title, tmdb_id, poster, year } ; onChange(next) */
export default function TmdbSearch({ id, type = 'movie', value, onChange, placeholder }) {
  const listId = useId();
  const [items, setItems] = useState([]); const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false); const [active, setActive] = useState(-1); const [searched, setSearched] = useState('');
  const wrap = useRef(null); const seq = useRef(0);
  const q = value.title || '';

  useEffect(() => {
    if (value.tmdb_id || q.trim().length < 2) { setItems([]); setBusy(false); return; }
    const my = ++seq.current; setBusy(true);
    const tm = setTimeout(async () => {
      try { const r = await get(`/tmdb/search?q=${encodeURIComponent(q.trim())}&type=${type}`); if (my === seq.current) { setItems(Array.isArray(r) ? r : []); setSearched(q.trim()); setOpen(true); setActive(-1); } }
      catch { if (my === seq.current) setItems([]); }
      finally { if (my === seq.current) setBusy(false); }
    }, 300);
    return () => clearTimeout(tm);
  }, [q, type, value.tmdb_id]);
  useEffect(() => { const h = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);

  const pick = (it) => { onChange({ title: it.title, tmdb_id: it.tmdb_id, poster: it.poster || null, year: it.year || '' }); setOpen(false); setItems([]); };
  const clear = () => { onChange({ ...value, tmdb_id: null, poster: null }); };
  const onKey = (e) => {
    if (!open || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a <= 0 ? items.length - 1 : a - 1)); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(items[active]); }
    else if (e.key === 'Escape') setOpen(false);
  };
  const showList = open && !value.tmdb_id && q.trim().length >= 2 && (items.length > 0 || (!busy && searched === q.trim()));

  return (
    <div ref={wrap} className="relative">
      <div className="relative">
        <Input id={id} value={q} placeholder={placeholder} autoComplete="off" role="combobox" aria-expanded={showList} aria-controls={listId} aria-autocomplete="list" className={value.tmdb_id ? 'pr-10 border-accent/60' : busy ? 'pr-10' : ''}
          onChange={(e) => onChange({ ...value, title: e.target.value, tmdb_id: null, poster: null })} onFocus={() => items.length && setOpen(true)} onKeyDown={onKey} />
        {busy && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted"><Spinner /></span>}
        {value.tmdb_id && <button type="button" className="btn-icon absolute right-1 top-1/2 -translate-y-1/2" onClick={clear} title={STR.tmdbClear} aria-label={STR.tmdbClear}><X size={16} /></button>}
      </div>
      {value.tmdb_id ? <div className="mt-2 flex items-center gap-3 text-sm text-ink-soft">{value.poster ? <img src={value.poster} alt="" className="w-8 h-12 rounded object-cover bg-bg-3" /> : <div className="w-8 h-12 rounded bg-bg-3 flex items-center justify-center text-ink-muted"><Film size={14} /></div>}<span><span className="text-accent font-medium">{STR.tmdbSelected}</span> : {value.title}{value.year ? ` (${value.year})` : ''}</span></div>
        : <p className="text-xs text-ink-muted mt-1">{STR.tmdbHint}</p>}
      {showList && <ul id={listId} role="listbox" className="absolute z-30 left-0 right-0 mt-1 card overflow-hidden max-h-80 overflow-y-auto shadow-2xl">
        {items.length === 0 && <li className="px-4 py-3 text-sm text-ink-muted">{STR.tmdbNoResult}</li>}
        {items.map((it, i) => <li key={`${it.tmdb_id}-${i}`} role="option" aria-selected={active === i} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(it); }}
          className={`flex items-center gap-3 px-3 py-2 cursor-pointer border-b border-line/60 last:border-0 ${active === i ? 'bg-accent/15' : 'hover:bg-bg-3'}`}>
          {it.poster ? <img src={it.poster} alt="" loading="lazy" className="w-10 h-14 rounded object-cover bg-bg-3 shrink-0" /> : <div className="w-10 h-14 rounded bg-bg-3 flex items-center justify-center text-ink-muted shrink-0"><Film size={16} /></div>}
          <div className="min-w-0"><div className="font-semibold text-ink-strong truncate">{it.title}</div>{it.year && <div className="text-sm text-ink-soft">{it.year}</div>}</div>
        </li>)}
      </ul>}
    </div>
  );
}
