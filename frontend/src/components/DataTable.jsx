// Table générique : chargement serveur (pagination, recherche, tri), sélection multiple, actions de masse.
import { t } from '../lib/i18n.js';
import { useEffect, useState, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, ChevronLeft, ChevronRight, RefreshCw, ArrowUpDown, ArrowUp, ArrowDown, LayoutGrid, List } from 'lucide-react';
import { get, qs } from '../lib/api.js';
import { Spinner, Empty } from './ui.jsx';

export function useTable(endpoint, { limit = 50, filters = {}, initialQ = '' } = {}) {
  const [rows, setRows] = useState([]); const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1); const [q, setQ] = useState(initialQ || ''); const [sort, setSort] = useState(null);
  const [loading, setLoading] = useState(true); const [selected, setSelected] = useState(new Set());
  // ?q= dans l'adresse (recherche globale) : remplit la recherche du tableau, y compris quand on est déjà sur la page
  const { search } = useLocation();
  useEffect(() => { const v = new URLSearchParams(search).get('q'); if (v != null) { setQ(v); setPage(1); } }, [search]);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await get(`${endpoint}${qs({ page, limit, q, sort: sort?.col, dir: sort?.dir, ...filters })}`);
      setRows(r.rows || r); setTotal(r.total ?? (r.rows || r).length);
    } finally { setLoading(false); }
  }, [endpoint, page, limit, q, sort, JSON.stringify(filters)]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [q, JSON.stringify(filters)]);
  return { rows, setRows, total, page, setPage, q, setQ, sort, setSort, loading, reload: load, selected, setSelected, limit };
}

export function DataTable({ table, columns, actions, bulk, rowKey = 'id', onRowClick, emptyText, searchPlaceholder = t('Rechercher…'), toolbar, cardRender, viewKey }) {
  // Vue « cartes » (sans défilement horizontal) : automatique sous 768 px quand cardRender est fourni ; au choix sur grand écran (mémorisé)
  const [forceCards, setForceCards] = useState(() => { try { return cardRender && viewKey ? localStorage.getItem(`dt:cards:${viewKey}`) === '1' : false; } catch { return false; } });
  const toggleCards = () => { const v = !forceCards; setForceCards(v); try { if (viewKey) localStorage.setItem(`dt:cards:${viewKey}`, v ? '1' : '0'); } catch {} };
  const { rows, total, page, setPage, q, setQ, sort, setSort, loading, reload, selected, setSelected, limit } = table;
  const pages = Math.max(1, Math.ceil(total / limit));
  const allSel = rows.length > 0 && rows.every((r) => selected.has(r[rowKey]));
  const toggleAll = () => setSelected(allSel ? new Set() : new Set(rows.map((r) => r[rowKey])));
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const [qi, setQi] = useState(q);
  useEffect(() => { setQi(q); }, [q]); // recherche changée de l'extérieur (?q= de la recherche globale)
  useEffect(() => { const t = setTimeout(() => setQ(qi), 300); return () => clearTimeout(t); }, [qi]);

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search size={15} className="absolute left-3 top-2.5 text-slate-500" />
          <input className="input pl-9" placeholder={searchPlaceholder} value={qi} onChange={(e) => setQi(e.target.value)} />
        </div>
        {toolbar}
        {bulk && selected.size > 0 && (
          <div className="flex items-center gap-2 ml-auto bg-accent-soft px-3 py-1.5 rounded-lg text-sm">
            <span className="text-slate-200">{selected.size} {t('sélectionné(s)')}</span>
            {bulk.map((b) => <button key={b.label} className={`text-xs px-2 py-1 rounded ${b.danger ? 'bg-red-600/80 hover:bg-red-600 text-white' : 'bg-bg-3 hover:bg-bg-4'}`} onClick={() => b.onClick([...selected])}>{b.label}</button>)}
          </div>
        )}
        <div className="ml-auto flex items-center gap-1">
          {cardRender && <button className="btn-icon hidden md:inline-flex" onClick={toggleCards} title={forceCards ? t('Vue tableau') : t('Vue cartes (sans défilement horizontal)')}>{forceCards ? <List size={16} /> : <LayoutGrid size={16} />}</button>}
          <button className="btn-icon" onClick={reload} title={t('Rafraîchir')}><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      </div>
      {cardRender && <div className={`${forceCards ? '' : 'md:hidden'} max-h-[calc(100vh-260px)] overflow-y-auto overflow-x-hidden`}>
        {bulk && rows.length > 0 && <label className="flex items-center gap-2 px-3 py-2 text-xs text-slate-400 border-b border-line"><input type="checkbox" className="accent-indigo-500" checked={allSel} onChange={toggleAll} />{t('Tout sélectionner')}</label>}
        <div className={`grid grid-cols-1 gap-2 p-2 min-w-0 ${forceCards ? 'md:grid-cols-2 xl:grid-cols-3' : ''}`}>
          {rows.map((r) => <div key={r[rowKey]} className={`rounded-xl border border-line bg-bg-2/40 p-3 min-w-0 overflow-hidden ${selected.has(r[rowKey]) ? 'ring-1 ring-accent' : ''}`} onClick={() => onRowClick?.(r)}>
            {cardRender(r, { selected: selected.has(r[rowKey]), toggle: bulk ? () => toggle(r[rowKey]) : null, actions: actions ? actions(r) : null })}
          </div>)}
        </div>
        {loading && rows.length === 0 && <div className="flex justify-center py-10"><Spinner /></div>}
        {!loading && rows.length === 0 && <Empty text={emptyText} />}
      </div>}
      <div className={`${cardRender ? (forceCards ? 'hidden' : 'hidden md:block') : ''} overflow-x-auto max-h-[calc(100vh-260px)] overflow-y-auto`}>
        <table className="w-full min-w-[700px]">
          <thead>
            <tr>
              {bulk && <th className="th w-8"><input type="checkbox" className="accent-indigo-500" checked={allSel} onChange={toggleAll} /></th>}
              {columns.map((c) => (
                <th key={c.key} className={`th ${c.className || ''}`} style={{ width: c.width }}>
                  {c.sortable ? <button className="inline-flex items-center gap-1 hover:text-white" onClick={() => setSort(sort?.col === c.key && sort.dir === 'asc' ? { col: c.key, dir: 'desc' } : { col: c.key, dir: 'asc' })}>{c.label}{sort?.col === c.key ? (sort.dir === 'asc' ? <ArrowUp size={12} className="text-accent" /> : <ArrowDown size={12} className="text-accent" />) : <ArrowUpDown size={12} className="opacity-40" />}</button> : c.label}
                </th>
              ))}
              {actions && <th className="th text-right">{t('Actions')}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[rowKey]} className={`hover:bg-bg-3/60 ${selected.has(r[rowKey]) ? 'bg-accent-soft' : ''} ${onRowClick ? 'cursor-pointer' : ''}`} onClick={() => onRowClick?.(r)}>
                {bulk && <td className="td" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="accent-indigo-500" checked={selected.has(r[rowKey])} onChange={() => toggle(r[rowKey])} /></td>}
                {columns.map((c) => <td key={c.key} className={`td ${c.className || ''}`}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}
                {actions && <td className="td text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}><div className="inline-flex gap-0.5">{actions(r)}</div></td>}
              </tr>
            ))}
          </tbody>
        </table>
        {loading && rows.length === 0 && <div className="flex justify-center py-10"><Spinner /></div>}
        {!loading && rows.length === 0 && <Empty text={emptyText} />}
      </div>
      <div className="flex items-center justify-between px-3 py-2 border-t border-line text-xs text-slate-400">
        <span>{total} {t('résultat(s)')}</span>
        <div className="flex items-center gap-1">
          <button className="btn-icon" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
          <span>{t('Page')} {page} / {pages}</span>
          <button className="btn-icon" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
        </div>
      </div>
    </div>
  );
}
