// Choix de la série pour un épisode (boîte VOD, onglet Épisodes) : recherche dans les séries existantes du panel et sur TMDB,
// ou création avec le nom saisi. value = { series_id, series_name, tmdb_id, series_label, candidates?, tmdb? } ; onChange(partial).
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { get } from '../lib/api.js';
import { Input, Badge } from './ui.jsx';

/** Choix de la série pour un épisode : recherche dans les séries existantes et sur TMDB, ou création avec le nom saisi */
export default function SeriesPicker({ value, onChange }) {
  const [q, setQ] = useState(value.series_label || value.series_name || ''); const [open, setOpen] = useState(false); const [res, setRes] = useState({ existing: value.candidates || [], tmdb: value.tmdb || [] }); const [loading, setLoading] = useState(false);
  useEffect(() => { if (!open) return; const tm = setTimeout(() => { if (q.trim().length < 2) return; setLoading(true); get(`/vod-inbox/series-search?q=${encodeURIComponent(q.trim())}`).then(setRes).catch(() => {}).finally(() => setLoading(false)); }, 300); return () => clearTimeout(tm); }, [q, open]);
  const pickExisting = (c) => { setQ(c.name); onChange({ series_id: c.id, series_name: c.name, tmdb_id: '', series_label: c.name }); setOpen(false); };
  const pickTmdb = (m) => { const nm = m.title || m.name; setQ(nm); onChange({ series_id: '', series_name: nm, tmdb_id: m.tmdb_id, series_label: nm }); setOpen(false); };
  const pickNew = () => { onChange({ series_id: '', series_name: q.trim(), tmdb_id: '', series_label: q.trim() }); setOpen(false); };
  return <div className="relative">
    <div className="flex items-center gap-2">
      <Input value={q} onChange={(e) => { setQ(e.target.value); onChange({ series_id: '', series_name: e.target.value, tmdb_id: '', series_label: e.target.value }); setOpen(true); }} onFocus={() => setOpen(true)} placeholder={t('Nom de la série…')} />
      {value.series_id ? <Badge color="green">{t('existante')}</Badge> : value.tmdb_id ? <Badge color="blue">TMDB</Badge> : <Badge>{t('nouvelle')}</Badge>}
    </div>
    {open && <div className="absolute z-30 mt-1 w-full max-h-72 overflow-y-auto bg-bg-2 border border-line rounded-lg shadow-xl text-sm" onMouseDown={(e) => e.preventDefault()}>
      {loading && <div className="p-2 text-xs text-slate-500">{t('Recherche…')}</div>}
      {res.existing?.length > 0 && <div className="px-2 pt-2 text-[10px] uppercase tracking-wide text-slate-500">{t('Séries du panel')}</div>}
      {(res.existing || []).map((c) => <button type="button" key={'e' + c.id} className={`w-full text-left px-2 py-1.5 hover:bg-bg-3 flex items-center gap-2 ${value.series_id === c.id ? 'bg-accent/10' : ''}`} onClick={() => pickExisting(c)}>{c.poster ? <img src={c.poster} alt="" className="w-6 h-9 object-cover rounded" loading="lazy" /> : <div className="w-6 h-9 rounded bg-bg-4" />}<span className="truncate">{c.name}</span>{c.year && <span className="text-xs text-slate-500">{c.year}</span>}{c.score != null && <span className="ml-auto text-[11px] text-slate-500">{Math.round(c.score * 100)} %</span>}</button>)}
      {res.tmdb?.length > 0 && <div className="px-2 pt-2 text-[10px] uppercase tracking-wide text-slate-500">TMDB — {t('créer la série avec cette fiche')}</div>}
      {(res.tmdb || []).map((m) => <button type="button" key={'t' + m.tmdb_id} className={`w-full text-left px-2 py-1.5 hover:bg-bg-3 flex items-center gap-2 ${value.tmdb_id === m.tmdb_id ? 'bg-accent/10' : ''}`} onClick={() => pickTmdb(m)}>{m.poster ? <img src={m.poster} alt="" className="w-6 h-9 object-cover rounded" loading="lazy" /> : <div className="w-6 h-9 rounded bg-bg-4" />}<span className="truncate">{m.title || m.name}</span>{m.year && <span className="text-xs text-slate-500">{m.year}</span>}</button>)}
      {q.trim().length >= 2 && <button type="button" className="w-full text-left px-2 py-1.5 hover:bg-bg-3 text-accent" onClick={pickNew}>{t('Créer « {0} » (sans fiche TMDB)', q.trim())}</button>}
      <button type="button" className="w-full text-left px-2 py-1 text-xs text-slate-500 hover:bg-bg-3" onClick={() => setOpen(false)}>{t('Fermer')}</button>
    </div>}
  </div>;
}
