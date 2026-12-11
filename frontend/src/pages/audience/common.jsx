// Utilitaires partagés des pages Audience : période, chargement, formats, tableau triable + export CSV
import { t, locale } from '../../lib/i18n.js';
import { useEffect, useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { ArrowUpDown, ArrowUp, ArrowDown, Download, TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { get } from '../../lib/api.js';
import { Spinner, Empty } from '../../components/ui.jsx';

export const fmtWatch = (s) => { s = Math.round(Number(s) || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); if (h >= 48) return `${Math.floor(h / 24)} j ${h % 24} h`; if (h) return `${h} h ${String(m).padStart(2, '0')}`; return `${m} min`; };
export const fmtShort = (s) => { s = Math.round(Number(s) || 0); if (s >= 86400 * 2) return `${(s / 86400).toFixed(1)} j`; if (s >= 3600) return `${(s / 3600).toFixed(1)} h`; return `${Math.round(s / 60)} min`; };
export const fmtNum = (n) => new Intl.NumberFormat(locale()).format(Math.round(Number(n) || 0));
export const fmtDelay = (s) => { if (s == null) return '—'; s = Number(s); if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`; if (s < 86400) return `${(s / 3600).toFixed(1)} h`; return `${(s / 86400).toFixed(1)} j`; };
export const fmtDayLabel = (d) => new Date(d).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
export const fmtMonthLabel = (d) => new Date(d).toLocaleDateString(locale(), { month: 'short', year: '2-digit' });
export const MONTHS = () => Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString(locale(), { month: 'long' }));
export const WEEKDAYS = () => Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i).toLocaleDateString(locale(), { weekday: 'short' })); // 1er janv. 2023 = dimanche
export const DEVICE_LABEL = { smarters: 'IPTV Smarters', tivimate: 'TiviMate', kodi: 'Kodi', vlc: 'VLC', stb: 'MAG / STB', ott: 'OTT Navigator', xciptv: 'XCIPTV', gse: 'GSE', perfect: 'Perfect Player', android: 'Android (autre)', ios: 'iOS / Apple', web: 'Web', script: 'Script / outil', other: 'Autre', unknown: 'Inconnu' };
export const deviceLabel = (f) => t(DEVICE_LABEL[f] || DEVICE_LABEL.other);
export const PALETTE = ['rgb(var(--c-accent))', '#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6', '#ef4444', '#84cc16', '#f97316', '#64748b'];

/** Contexte fourni par AudienceLayout : { query, period, owner, admin, refresh } */
export const useAudience = () => useOutletContext();

/** Charge un endpoint /stats/<name> avec la période / le périmètre courants ; recharge quand ils changent */
export function useStats(name, extra = '') {
  const { query, refresh } = useAudience();
  const [data, setData] = useState(null); const [error, setError] = useState(null); const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true; setLoading(true); setError(null);
    get(`/stats/${name}${query}${extra}`).then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [name, query, extra, refresh]);
  return { data, error, loading };
}

/** Enveloppe d'état : spinner au premier chargement, message d'erreur, contenu sinon */
export function Loaded({ loading, error, data, children, empty }) {
  if (error) return <div className="card p-6 text-sm text-red-400">{error}</div>;
  if (!data) return <div className="card p-10 flex justify-center"><Spinner /></div>;
  if (empty && empty(data)) return <div className="card"><Empty text={t('Aucune donnée sur cette période — les statistiques se remplissent au fil des visionnages.')} /></div>;
  return <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>{data.building > 0 && <div className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2 mb-3">{t('Statistiques de sessions en cours de préparation : {0} jour(s) de la période restent à calculer. Les chiffres se complètent tout seuls (rechargez dans quelques minutes).', data.building)}</div>}{children(data)}</div>;
}

/** Variation en % vs période précédente */
export function Delta({ value, invert = false }) {
  if (value == null) return <span className="text-xs text-slate-500">{t('nouveau')}</span>;
  const up = value > 0, flat = value === 0;
  const good = flat ? null : invert ? !up : up;
  const cls = flat ? 'text-slate-500' : good ? 'text-emerald-400' : 'text-red-400';
  const Icon = flat ? Minus : up ? TrendingUp : TrendingDown;
  return <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${cls}`} title={t('par rapport à la période précédente')}><Icon size={12} />{up ? '+' : ''}{value} %</span>;
}

/** Carte de chiffre avec variation */
export function KpiCard({ icon: Icon, label, value, sub, delta, invert, color = 'text-accent' }) {
  return <div className="card p-4 flex items-center gap-3 min-w-0">
    {Icon && <div className={`w-10 h-10 shrink-0 rounded-xl bg-bg-3 flex items-center justify-center ${color}`}><Icon size={18} /></div>}
    <div className="min-w-0 flex-1">
      <div className="text-[11px] text-slate-400 uppercase tracking-wide truncate">{label}</div>
      <div className="flex items-baseline gap-2 flex-wrap"><span className="text-xl font-semibold text-slate-100 truncate">{value}</span>{delta !== undefined && <Delta value={delta} invert={invert} />}</div>
      {sub && <div className="text-xs text-slate-500 truncate">{sub}</div>}
    </div>
  </div>;
}

export function Section({ title, sub, right, children, className = '' }) {
  return <div className={`card p-4 min-w-0 ${className}`}>
    <div className="flex items-start justify-between gap-2 mb-3 flex-wrap"><div><h3 className="font-medium">{title}</h3>{sub && <div className="text-xs text-slate-500">{sub}</div>}</div>{right}</div>
    {children}
  </div>;
}

/** Export CSV côté client (séparateur ; pour Excel FR, BOM UTF-8) */
export function exportCsv(filename, columns, rows) {
  const esc = (v) => { if (v == null) return ''; const s = String(v); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = columns.map((c) => esc(c.label)).join(';');
  const body = rows.map((r) => columns.map((c) => esc(c.csv ? c.csv(r) : typeof c.value === 'function' ? c.value(r) : r[c.key])).join(';')).join('\n');
  const blob = new Blob(['﻿' + head + '\n' + body], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

export function CsvButton({ filename, columns, rows, className = '' }) {
  return <button type="button" className={`btn-secondary !py-1 text-xs ${className}`} disabled={!rows?.length} onClick={() => exportCsv(filename, columns, rows)} title={t('Exporter le tableau en CSV')}><Download size={14} />CSV</button>;
}

/**
 * Tableau triable : columns = [{ key, label, value?(row), render?(row), sortValue?(row), csv?(row), align?, className?, width? }]
 * Tri client sur sortValue ?? value ?? row[key]. Export CSV intégré (bouton dans l'en-tête ou via `toolbar`).
 */
export function SortTable({ columns, rows = [], rowKey = 'id', defaultSort, csvName, title, sub, right, max = 0, rank = true, emptyText }) {
  const [sort, setSort] = useState(defaultSort || { key: columns.find((c) => c.sortable !== false && c.key !== '#')?.key, dir: 'desc' });
  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key); if (!col) return rows;
    const val = (r) => (col.sortValue ? col.sortValue(r) : typeof col.value === 'function' ? col.value(r) : r[col.key]);
    const arr = [...rows].sort((a, b) => { const x = val(a), y = val(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; if (typeof x === 'number' && typeof y === 'number') return x - y; return String(x).localeCompare(String(y), undefined, { numeric: true }); });
    return sort.dir === 'desc' ? arr.reverse() : arr;
  }, [rows, sort, columns]);
  const shown = max ? sorted.slice(0, max) : sorted;
  const toggle = (c) => { if (c.sortable === false) return; setSort((s) => (s.key === c.key ? { key: c.key, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { key: c.key, dir: 'desc' })); };
  const cols = rank ? [{ key: '#', label: '#', sortable: false, className: 'w-8 text-slate-500', render: (_r, i) => i + 1 }, ...columns] : columns;
  return <div className="card min-w-0">
    {(title || csvName) && <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2 flex-wrap"><div><h3 className="font-medium">{title}</h3>{sub && <div className="text-xs text-slate-500">{sub}</div>}</div><div className="flex gap-2 items-center">{right}{csvName && <CsvButton filename={csvName} columns={columns.filter((c) => c.key !== '#')} rows={sorted} />}</div></div>}
    <div className="overflow-x-auto">
      <table className="w-full text-sm"><thead><tr>{cols.map((c) => <th key={c.key} className={`th whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''} ${c.sortable === false ? '' : 'cursor-pointer select-none hover:text-slate-200'} ${c.width || ''}`} onClick={() => toggle(c)}>
        <span className="inline-flex items-center gap-1">{c.label}{c.sortable !== false && (sort.key === c.key ? (sort.dir === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />) : <ArrowUpDown size={12} className="opacity-30" />)}</span></th>)}</tr></thead>
        <tbody>{shown.map((r, i) => <tr key={r[rowKey] ?? i}>{cols.map((c) => <td key={c.key} className={`td ${c.align === 'right' ? 'text-right tabular-nums' : ''} ${c.className || ''}`}>{c.render ? c.render(r, i) : typeof c.value === 'function' ? c.value(r) : r[c.key]}</td>)}</tr>)}</tbody></table>
      {!shown.length && <Empty text={emptyText || t('Aucune donnée sur cette période')} />}
    </div>
  </div>;
}

/** Barre de proportion (sous un chiffre) */
export const Bar = ({ v, max, color = 'bg-accent' }) => <div className="h-1.5 rounded-full bg-bg-4 overflow-hidden mt-1 min-w-[80px]"><div className={`h-full ${color} rounded-full`} style={{ width: `${Math.max(2, Math.round(((Number(v) || 0) / (Number(max) || 1)) * 100))}%` }} /></div>;
export const Thumb = ({ src, poster = false }) => (src ? <img src={src} alt="" loading="lazy" className={poster ? 'w-8 h-12 object-cover rounded shrink-0' : 'w-12 h-8 object-contain bg-black/40 rounded shrink-0'} onError={(e) => (e.target.style.visibility = 'hidden')} /> : <span className={poster ? 'w-8 shrink-0' : 'w-12 shrink-0'} />);
