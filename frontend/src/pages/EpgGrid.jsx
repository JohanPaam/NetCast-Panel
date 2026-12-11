import { t, locale } from '../lib/i18n.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Circle, Clock, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { RecordingForm } from './Recordings.jsx';
import { get } from '../lib/api.js';
import { Input, Select, Toggle, Badge, Spinner, Empty, Modal } from '../components/ui.jsx';

const PX_PER_MIN_BASE = 4; // 6 h = 1440 px à 1×
const ROW_H = 56; const LEFT_W = 200;
const fmtHM = (d) => new Date(d).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const fmtDay = (d) => new Date(d).toLocaleDateString(locale(), { weekday: 'short', day: '2-digit', month: 'short' });
const floorHalfHour = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() < 30 ? 0 : 30, 0, 0); return x; };

/** Grille TV : chaînes en lignes, temps en colonnes, programmes positionnés à la minute, ligne « maintenant ». */
export default function EpgGrid({ categories = [] }) {
  const [from, setFrom] = useState(() => new Date(floorHalfHour(Date.now() - 30 * 60000)));
  const [hours, setHours] = useState(6);
  const [zoom, setZoom] = useState(1);
  const [q, setQ] = useState(''); const [cat, setCat] = useState(''); const [onlyMapped, setOnlyMapped] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null); const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState(null); const [rec, setRec] = useState(null);
  const [now, setNow] = useState(Date.now());
  const scroller = useRef(null);
  const pxMin = PX_PER_MIN_BASE * zoom;
  const width = hours * 60 * pxMin;

  const load = () => {
    setLoading(true);
    const qs = new URLSearchParams({ from: from.toISOString(), hours, page, limit: 40, q, category_id: cat, only_mapped: onlyMapped ? '1' : '' });
    get(`/epg/grid?${qs}`).then(setData).catch(() => setData({ streams: [], total: 0 })).finally(() => setLoading(false));
  };
  useEffect(() => { const tm = setTimeout(load, q ? 300 : 0); return () => clearTimeout(tm); }, [from, hours, page, q, cat, onlyMapped]);
  useEffect(() => { const iv = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(iv); }, []);
  useEffect(() => { setPage(1); }, [q, cat, onlyMapped]);
  // au chargement : centre la vue sur « maintenant »
  useEffect(() => { if (!data || !scroller.current) return; const x = ((now - from.getTime()) / 60000) * pxMin; if (x > 0 && x < width) scroller.current.scrollLeft = Math.max(0, x - 200); }, [data?.from, pxMin]);

  const ticks = useMemo(() => { const out = []; for (let m = 0; m <= hours * 60; m += 30) out.push(m); return out; }, [hours]);
  const shift = (h) => setFrom((f) => new Date(f.getTime() + h * 3600e3));
  const goNow = () => setFrom(new Date(floorHalfHour(Date.now() - 30 * 60000)));
  const nowX = ((now - from.getTime()) / 60000) * pxMin;
  const pages = data ? Math.max(1, Math.ceil(data.total / (data.limit || 40))) : 1;

  return <div className="space-y-3">
    <div className="card p-3 flex flex-wrap items-center gap-2 text-sm">
      <div className="flex items-center gap-1">
        <button className="btn-secondary btn-sm" onClick={() => shift(-hours)} title={t('Plus tôt')}><ChevronLeft size={16} /></button>
        <button className="btn-secondary btn-sm" onClick={goNow}><Clock size={14} />{t('Maintenant')}</button>
        <button className="btn-secondary btn-sm" onClick={() => shift(hours)} title={t('Plus tard')}><ChevronRight size={16} /></button>
      </div>
      <input type="datetime-local" className="input !w-auto text-xs py-1" value={new Date(from.getTime() - from.getTimezoneOffset() * 60000).toISOString().slice(0, 16)} onChange={(e) => { const d = new Date(e.target.value); if (!Number.isNaN(d.getTime())) setFrom(floorHalfHour(d)); }} />
      <Select className="!w-28" value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} options={[3, 6, 12, 24].map((h) => ({ value: String(h), label: `${h} h` }))} />
      <div className="flex items-center gap-1"><button className="btn-icon" title={t('Zoom −')} onClick={() => setZoom((z) => Math.max(0.5, z / 1.5))}><ZoomOut size={15} /></button><button className="btn-icon" title={t('Zoom +')} onClick={() => setZoom((z) => Math.min(4, z * 1.5))}><ZoomIn size={15} /></button></div>
      <div className="relative"><Search size={14} className="absolute left-2 top-2.5 text-slate-500" /><Input className="!pl-7 !w-48 text-xs" placeholder={t('Chaîne…')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Select className="!w-44" value={cat} onChange={(e) => setCat(e.target.value)} placeholder={t('Toutes catégories')} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
      <Toggle checked={onlyMapped} onChange={setOnlyMapped} label={t('Avec EPG seulement')} />
      <div className="ml-auto flex items-center gap-2 text-xs text-slate-500">
        {loading && <Spinner className="!w-4 !h-4" />}
        {data && <span>{t('{0} chaîne(s)', data.total)}</span>}
        {pages > 1 && <span className="flex items-center gap-1"><button className="btn-icon" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /></button>{page} / {pages}<button className="btn-icon" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={14} /></button></span>}
      </div>
    </div>

    <div className="card overflow-hidden">
      {data && !data.streams.length && <Empty text={t('Aucune chaîne')} />}
      {data && data.streams.length > 0 && <div ref={scroller} className="overflow-auto max-h-[70vh] relative">
        <div style={{ width: LEFT_W + width, minWidth: '100%' }}>
          {/* axe des heures */}
          <div className="sticky top-0 z-20 flex bg-bg-2 border-b border-line" style={{ height: 34 }}>
            <div className="sticky left-0 z-30 bg-bg-2 border-r border-line shrink-0 px-3 flex items-center text-xs text-slate-500" style={{ width: LEFT_W }}>{fmtDay(from)}</div>
            <div className="relative" style={{ width }}>
              {ticks.map((m) => <div key={m} className="absolute top-0 h-full border-l border-line/60 text-[11px] text-slate-500 pl-1 pt-2" style={{ left: m * pxMin }}>{m % 60 === 0 || pxMin >= 6 ? fmtHM(from.getTime() + m * 60000) : ''}</div>)}
              {nowX > 0 && nowX < width && <div className="absolute top-0 h-full w-px bg-red-500 z-10" style={{ left: nowX }}><span className="absolute -top-0 left-1 text-[10px] text-red-400 font-medium">{fmtHM(now)}</span></div>}
            </div>
          </div>
          {/* lignes chaînes */}
          {data.streams.map((s) => <div key={s.id} className="flex border-b border-line/50 hover:bg-bg-3/40" style={{ height: ROW_H }}>
            <div className="sticky left-0 z-10 bg-bg-2 border-r border-line shrink-0 px-2 flex items-center gap-2 overflow-hidden" style={{ width: LEFT_W }}>
              <div className="w-9 h-9 rounded bg-black/30 border border-line/60 flex items-center justify-center shrink-0 overflow-hidden">{s.logo ? <img src={s.logo} alt="" className="max-w-full max-h-full object-contain" loading="lazy" /> : <span className="text-[10px] text-slate-500">TV</span>}</div>
              <div className="min-w-0"><div className="text-sm font-medium truncate">{s.name}</div><div className="text-[10px] text-slate-500 flex items-center gap-1">{s.status === 'running' ? <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" /> : null}{!s.mapped ? <span className="text-amber-400">{t('sans EPG')}</span> : s.programmes.length ? `${s.programmes.length} ${t('prog.')}` : <span className="text-slate-500">{t('aucun programme')}</span>}</div></div>
            </div>
            <div className="relative" style={{ width }}>
              {ticks.filter((m) => m % 60 === 0).map((m) => <div key={m} className="absolute top-0 h-full border-l border-line/30" style={{ left: m * pxMin }} />)}
              {s.programmes.map((p, i) => {
                const st = (new Date(p.start) - from) / 60000, en = (new Date(p.stop) - from) / 60000;
                const left = Math.max(0, st) * pxMin, right = Math.min(hours * 60, en) * pxMin; const w = right - left;
                if (w <= 0) return null;
                const live = now >= new Date(p.start) && now < new Date(p.stop); const past = now >= new Date(p.stop);
                return <button key={i} type="button" onClick={() => setSel({ ...p, channel: s.name, stream_id: s.id, archive: Number(s.tv_archive_hours) > 0 })} title={`${fmtHM(p.start)} – ${fmtHM(p.stop)} · ${p.title || ''}`}
                  className={`absolute top-1.5 bottom-1.5 rounded-md border px-2 text-left overflow-hidden transition ${live ? 'bg-accent/20 border-accent/60' : past ? 'bg-bg-4/70 border-line/60 text-slate-500' : 'bg-bg-3 border-line hover:border-slate-400'}`} style={{ left, width: Math.max(w - 2, 2) }}>
                  <div className={`text-xs truncate ${live ? 'font-semibold' : 'font-medium'}`}>{p.title || '—'}</div>
                  {w > 70 && <div className="text-[10px] text-slate-500 truncate">{fmtHM(p.start)} – {fmtHM(p.stop)}{p.category ? ` · ${p.category}` : ''}</div>}
                </button>;
              })}
              {nowX > 0 && nowX < width && <div className="absolute top-0 h-full w-px bg-red-500/70 pointer-events-none" style={{ left: nowX }} />}
            </div>
          </div>)}
        </div>
      </div>}
    </div>

    <Modal open={!!sel} onClose={() => setSel(null)} title={sel?.title || t('Programme')} size="md"
      footer={sel && (new Date(sel.stop) > Date.now() || sel.archive) ? <button className="btn-primary" onClick={() => { setRec({ stream_id: sel.stream_id, stream_name: sel.channel, start: sel.start, end: sel.stop, title: sel.title || sel.channel, plot: sel.description || '' }); setSel(null); }}><Circle size={14} />{new Date(sel.stop) > Date.now() ? t('Enregistrer') : t('Enregistrer en VOD')}</button> : undefined}>
      {sel && <div className="space-y-2 text-sm">
        <div className="text-slate-400">{sel.channel} · {fmtDay(sel.start)} {fmtHM(sel.start)} – {fmtHM(sel.stop)}{sel.category && <> · <Badge>{sel.category}</Badge></>}</div>
        <p className="text-slate-300 whitespace-pre-wrap">{sel.description || t('Pas de description.')}</p>
      </div>}
    </Modal>
    <RecordingForm data={rec} onClose={() => setRec(null)} />
  </div>;
}
