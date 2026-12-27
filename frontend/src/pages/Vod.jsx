import { t } from '../lib/i18n.js';
import { Fragment, useEffect, useRef, useState } from 'react';
import SearchSelect from '../components/SearchSelect.jsx';
import { Plus, Pencil, Trash2, Sparkles, Search, ListVideo, ExternalLink, Settings2, HardDrive, FolderOpen } from 'lucide-react';
import { get, post, put, del, fmtBytes } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
// 3.25 — colonnes retirées selon les sous-droits du compte (le serveur n'envoie de toute façon pas ces informations)
const visibleCols = (cols, hasPerm) => cols.filter((c) => !(c.key === 'container' && !hasPerm('vod_view_tech')) && !(c.key === 'server' && !hasPerm('vod_view_servers')) && !(c.key === 'source' && !hasPerm('vod_view_sources')));
import FileBrowser from '../components/FileBrowser.jsx';
import { useTable, DataTable } from '../components/DataTable.jsx';
import { CategoryQuickAdd } from './Categories.jsx';
import SeriesPicker from '../components/SeriesPicker.jsx';
import { Modal, Field, Input, Textarea, Select, Toggle, MultiSelect, Badge, PageHeader, useToast, useConfirm, Empty, Spinner } from '../components/ui.jsx';

// nom du serveur qui stocke un fichier VOD (server_ids) ; liste vide + chemin local = le main
let srvCache = null;
function useServers() {
  const [list, setList] = useState(srvCache || []);
  useEffect(() => { if (srvCache) return; get('/servers?limit=100').then((r) => { srvCache = r.rows || r; setList(srvCache); }).catch(() => {}); }, []);
  return list;
}
function srvNames(servers, ids, source) {
  if (/^https?:\/\//i.test(source || '')) return '';
  if (!ids?.length) { const m = servers.find((x) => x.type === 'main'); return m ? m.name : ''; }
  return ids.map((id) => { const x = servers.find((y) => Number(y.id) === Number(id)); return x ? `${x.name} (#${id})` : `#${id}`; }).join(', ');
}
function SrvCell({ servers, r }) { const n = srvNames(servers, r.server_ids, r.source); return n ? <span className="inline-flex items-center gap-1 text-xs text-slate-300 whitespace-nowrap"><HardDrive size={11} className="text-sky-400" />{n}</span> : <span className="text-slate-600">—</span>; }
const idCol = { key: 'id', label: 'ID', width: 70, sortable: true, render: (r) => <span className="font-mono text-xs text-slate-400">{r.id}</span> };

const MOVIE_EMPTY = { name: '', category_ids: [], bouquet_ids: [], direct_source: false, source: '', container: 'mp4', year: '', plot: '', poster: '', backdrop: '', rating: '', genre: '', director: '', cast_list: '', enabled: true };

export function Movies() {
  const { hasPerm } = useAuth(); const seeB = hasPerm('vod_view_bouquets');
  const [cat, setCat] = useState(''); const [bq, setBq] = useState(''); const [grouped, setGrouped] = useState(false);
  const table = useTable('/movies', { filters: { f_cat: cat, f_bouquet: bq } });
  const [edit, setEdit] = useState(null); const [cats, setCats] = useState([]); const [bouquets, setBouquets] = useState([]); const [bulkOpen, setBulkOpen] = useState(false); const [massOpen, setMassOpen] = useState(false);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const loadCats = () => Promise.all([get('/categories?limit=1000&f_type=movie').catch(() => ({ rows: [] })), get('/bouquets/available/list').catch(() => [])]).then(([r, b]) => { setCats(r.rows); setBouquets(b); });
  useEffect(() => { loadCats(); }, []);
  const tmdb = async (r, tmdb_id) => { try { await post(`/movies/${r.id}/tmdb`, tmdb_id ? { tmdb_id } : {}); toast.success(t('Métadonnées TMDB appliquées')); table.reload(); } catch (e) { toast.error(e); } };
  const bulkTmdb = async (ids) => { toast.info(t('Matching TMDB de {0} films…', ids.length)); for (const id of ids) { try { await post(`/movies/${id}/tmdb`, {}); } catch {} } table.setSelected(new Set()); table.reload(); toast.success(t('Terminé')); };
  const servers = useServers();
  const columns = [
    idCol,
    { key: 'poster', label: '', width: 50, render: (r) => r.poster ? <img src={r.poster} alt="" className="w-9 h-13 object-cover rounded" /> : <div className="w-9 h-12 bg-bg-4 rounded" /> },
    { key: 'name', label: t('Titre'), sortable: true, render: (r) => <div><div className="font-medium">{r.name} {r.year && <span className="text-slate-500">({r.year})</span>}</div><div className="text-xs text-slate-500 truncate max-w-md">{r.category_names?.length ? r.category_names.join(' · ') : '—'} · {r.genre || 'genre ?'}{r.tmdb_id ? ` · TMDB ${r.tmdb_id}` : ''}{r.bouquet_ids?.length ? ` · ${r.bouquet_ids.length} bouquet(s)` : ''}</div></div> },
    { key: 'rating', label: t('Note'), render: (r) => r.rating ? <Badge color="yellow">★ {r.rating}</Badge> : '—' },
    { key: 'container', label: t('Format'), render: (r) => <span className="flex items-center gap-1 font-mono text-xs">{r.container}{r.direct_source && <Badge color="purple"><ExternalLink size={10} className="mr-1" />direct</Badge>}</span> },
    { key: 'server', label: t('Serveur'), render: (r) => <SrvCell servers={servers} r={r} /> },
    { key: 'source', label: t('Source'), render: (r) => <span className="text-xs text-slate-400 truncate block max-w-[240px]" title={r.source}>{r.source}</span> },
    { key: 'enabled', label: t('Actif'), render: (r) => <Badge color={r.enabled ? 'green' : 'gray'}>{r.enabled ? 'oui' : 'non'}</Badge> },
  ];
  return <div>
    <PageHeader title={t('Films (VOD)')} sub={t('Catalogue de films avec métadonnées TMDB')}><div className="flex flex-wrap gap-2"><button className="btn-secondary" onClick={() => setMassOpen(true)}><Settings2 size={16} />{t('Édition en masse')}</button><button className="btn-primary" onClick={() => setEdit({ ...MOVIE_EMPTY })}><Plus size={16} />{t('Nouveau film')}</button></div></PageHeader>
    <div className="flex flex-wrap items-center gap-2 mb-3">
      {seeB && <SearchSelect className="w-72" value={cat} onChange={setCat} allLabel={t('Toutes les catégories')} placeholder={t('Filtrer par catégorie…')} options={[{ value: 'none', label: t('— Sans catégorie —') }, ...cats.map((c) => ({ value: c.id, label: c.name }))]} />}
      {seeB && <SearchSelect className="w-64" value={bq} onChange={setBq} allLabel={t('Tous les bouquets')} placeholder={t('Filtrer par bouquet…')} options={[{ value: 'none', label: t('— Dans aucun bouquet —') }, ...bouquets.map((b) => ({ value: b.id, label: b.name }))]} />}
      {seeB && <div className="flex rounded-lg border border-line overflow-hidden text-sm"><button className={`px-3 py-1.5 ${!grouped ? 'bg-accent text-white' : 'hover:bg-bg-4'}`} onClick={() => setGrouped(false)}>{t('Liste')}</button><button className={`px-3 py-1.5 ${grouped ? 'bg-accent text-white' : 'hover:bg-bg-4'}`} onClick={() => setGrouped(true)}>{t('Par catégorie')}</button></div>}
    </div>
    {grouped ? <MoviesByCategory cats={cats} cat={cat} onEdit={(r) => setEdit({ ...r, category_ids: r.category_ids || [], bouquet_ids: r.bouquet_ids || [] })} refreshKey={table.rows} /> :
    <DataTable table={table} columns={visibleCols(columns, hasPerm)}
      bulk={[{ label: t('Match TMDB'), onClick: bulkTmdb }, { label: t('✎ Modifier…'), onClick: () => setBulkOpen(true) }, { label: t('Activer'), onClick: async (ids) => { await post('/movies/bulk', { ids, action: 'update', data: { enabled: true } }); table.reload(); } }, { label: t('Désactiver'), onClick: async (ids) => { await post('/movies/bulk', { ids, action: 'update', data: { enabled: false } }); table.reload(); } }, { label: t('Supprimer'), danger: true, onClick: async (ids) => { if (await confirm(t('Supprimer {0} film(s) ?', ids.length))) { await post('/movies/bulk', { ids, action: 'delete' }); table.setSelected(new Set()); table.reload(); } } }]}
      actions={(r) => <>
        <button className="btn-icon text-violet-400" title={t('Auto-match TMDB')} onClick={() => tmdb(r)}><Sparkles size={16} /></button>
        <button className="btn-icon" onClick={() => setEdit({ ...r, category_ids: r.category_ids || [], bouquet_ids: r.bouquet_ids || [] })}><Pencil size={16} /></button>
        <button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', r.name))) { await del(`/movies/${r.id}`); table.reload(); } }}><Trash2 size={16} /></button>
      </>} />}
    {confirmDialog}
    <VodForm data={edit} type="movie" cats={cats} bouquets={bouquets} onCatsChanged={loadCats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); table.reload(); }} />
    <VodBulkEdit open={bulkOpen} type="movie" ids={[...table.selected]} cats={cats} bouquets={bouquets} onClose={() => setBulkOpen(false)} onDone={() => { setBulkOpen(false); table.setSelected(new Set()); table.reload(); }} />
    <VodBulkEdit open={massOpen} type="movie" mass cats={cats} bouquets={bouquets} onClose={() => setMassOpen(false)} onDone={() => { setMassOpen(false); table.reload(); }} />
  </div>;
}

/** Films regroupés par catégorie (sections repliables) ; un film multi-catégories apparaît dans chacune */
function MoviesByCategory({ cats, cat, onEdit, refreshKey }) {
  const [rows, setRows] = useState(null); const [open, setOpen] = useState({}); const [q, setQ] = useState('');
  useEffect(() => { get(`/movies?limit=50000&sort=name&dir=asc${cat ? `&f_cat=${cat}` : ''}`).then((r) => setRows(r.rows)).catch(() => setRows([])); }, [cat, refreshKey]);
  if (!rows) return <div className="py-10 flex justify-center"><Spinner /></div>;
  const byCat = new Map(); const nameOf = (id) => cats.find((c) => c.id === id)?.name || `#${id}`;
  for (const r of rows) { if (q && !r.name.toLowerCase().includes(q.toLowerCase())) continue; const ids = (r.category_ids?.length ? r.category_ids : r.category_id ? [r.category_id] : [0]); for (const id of ids) { if (!byCat.has(id)) byCat.set(id, []); byCat.get(id).push(r); } }
  const groups = [...byCat.entries()].map(([id, list]) => ({ id, name: id ? nameOf(id) : t('Sans catégorie'), list })).sort((a, b) => (a.id === 0) - (b.id === 0) || a.name.localeCompare(b.name));
  const toggle = (id) => setOpen((o) => ({ ...o, [id]: !(o[id] ?? true) }));
  return <div className="space-y-3">
    <div className="flex items-center gap-2"><Input className="!w-72" placeholder={t('Filtrer les titres…')} value={q} onChange={(e) => setQ(e.target.value)} /><span className="text-xs text-slate-500">{t('{0} film(s) dans {1} catégorie(s)', rows.length, groups.length)}</span><button className="btn-secondary btn-sm ml-auto" onClick={() => setOpen(Object.fromEntries(groups.map((g) => [g.id, false])))}>{t('Tout replier')}</button><button className="btn-secondary btn-sm" onClick={() => setOpen({})}>{t('Tout déplier')}</button></div>
    {groups.map((g) => { const isOpen = open[g.id] ?? true; return <div key={g.id} className="card overflow-hidden">
      <button className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-bg-3/60" onClick={() => toggle(g.id)}><span className="font-medium">{g.name}</span><Badge color="blue">{g.list.length}</Badge><span className="ml-auto text-slate-500 text-xs">{isOpen ? '▲' : '▼'}</span></button>
      {isOpen && <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 p-3 pt-0">{g.list.map((r) => <button key={r.id} className="flex items-center gap-2 rounded-lg border border-line p-2 text-left hover:border-accent" onClick={() => onEdit(r)}>{r.poster ? <img src={r.poster} alt="" className="w-8 h-12 object-cover rounded" loading="lazy" /> : <div className="w-8 h-12 bg-bg-4 rounded" />}<span className="min-w-0"><span className="block text-sm font-medium truncate">{r.name}</span><span className="block text-xs text-slate-500">{r.year || ''}{r.enabled ? '' : ` · ${t('inactif')}`}</span></span></button>)}</div>}
    </div>; })}
    {!groups.length && <Empty text={t('Aucun film')} />}
  </div>;
}

export function Series() {
  const { hasPerm } = useAuth(); const seeB = hasPerm('vod_view_bouquets');
  const [cat, setCat] = useState(''); const [bq, setBq] = useState(''); const [grouped, setGrouped] = useState(false);
  const table = useTable('/series', { filters: { f_cat: cat, f_bouquet: bq } });
  const [edit, setEdit] = useState(null); const [eps, setEps] = useState(null); const [cats, setCats] = useState([]); const [bouquets, setBouquets] = useState([]); const [bulkOpen, setBulkOpen] = useState(false); const [merge, setMerge] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const loadCats = () => Promise.all([get('/categories?limit=1000&f_type=series'), get('/bouquets/available/list')]).then(([r, b]) => { setCats(r.rows); setBouquets(b); });
  useEffect(() => { loadCats(); }, []);
  const tmdb = async (r) => { try { toast.info(t('Récupération TMDB (série + épisodes)…')); await post(`/series/${r.id}/tmdb`, {}); toast.success('OK'); table.reload(); } catch (e) { toast.error(e); } };
  const columns = [
    idCol,
    { key: 'poster', label: '', width: 50, render: (r) => r.poster ? <img src={r.poster} alt="" className="w-9 h-13 object-cover rounded" /> : <div className="w-9 h-12 bg-bg-4 rounded" /> },
    { key: 'name', label: t('Série'), sortable: true, render: (r) => <div><div className="font-medium">{r.name} {r.year && <span className="text-slate-500">({r.year})</span>}</div><div className="text-xs text-slate-500">{r.category_names?.length ? r.category_names.join(' · ') : '—'} · {r.genre || 'genre ?'}{r.tmdb_id ? ` · TMDB ${r.tmdb_id}` : ''}{r.bouquet_ids?.length ? ` · ${r.bouquet_ids.length} bouquet(s)` : ''}</div></div> },
    { key: 'seasons_count', label: t('Saisons'), sortable: true, render: (r) => <Badge>{r.seasons_count ?? 0}</Badge> },
    { key: 'episodes_count', label: t('Épisodes'), sortable: true, render: (r) => <Badge color="blue">{r.episodes_count}</Badge> },
    { key: 'rating', label: t('Note'), sortable: true, render: (r) => r.rating ? <Badge color="yellow">★ {r.rating}</Badge> : '—' },
    { key: 'enabled', label: t('Actif'), render: (r) => <Badge color={r.enabled ? 'green' : 'gray'}>{r.enabled ? 'oui' : 'non'}</Badge> },
  ];
  return <div>
    <PageHeader title={t('Séries (VOD)')} sub={t('Séries et épisodes — utilisez l\'import massif pour ajouter des saisons entières')}><button className="btn-primary" onClick={() => setEdit({ name: '', category_ids: [], bouquet_ids: [], enabled: true })}><Plus size={16} />{t('Nouvelle série')}</button></PageHeader>
    <div className="flex flex-wrap items-center gap-2 mb-3">
      {seeB && <SearchSelect className="w-72" value={cat} onChange={setCat} allLabel={t('Toutes les catégories')} placeholder={t('Filtrer par catégorie…')} options={[{ value: 'none', label: t('— Sans catégorie —') }, ...cats.map((c) => ({ value: c.id, label: c.name }))]} />}
      {seeB && <SearchSelect className="w-64" value={bq} onChange={setBq} allLabel={t('Tous les bouquets')} placeholder={t('Filtrer par bouquet…')} options={[{ value: 'none', label: t('— Dans aucun bouquet —') }, ...bouquets.map((b) => ({ value: b.id, label: b.name }))]} />}
      {seeB && <div className="flex rounded-lg border border-line overflow-hidden text-sm"><button className={`px-3 py-1.5 ${!grouped ? 'bg-accent text-white' : 'hover:bg-bg-4'}`} onClick={() => setGrouped(false)}>{t('Liste')}</button><button className={`px-3 py-1.5 ${grouped ? 'bg-accent text-white' : 'hover:bg-bg-4'}`} onClick={() => setGrouped(true)}>{t('Par catégorie')}</button></div>}
    </div>
    {grouped ? <SeriesByCategory cats={cats} cat={cat} onEdit={(r) => setEdit({ ...r, category_ids: r.category_ids || [], bouquet_ids: r.bouquet_ids || [] })} refreshKey={table.rows} /> :
    <DataTable table={table} columns={columns}
      bulk={[{ label: t('✎ Modifier…'), onClick: () => setBulkOpen(true) }, { label: t('⇄ Fusionner en une série…'), onClick: (ids) => setMerge(table.rows.filter((r) => ids.includes(r.id))) }, { label: t('Supprimer'), danger: true, onClick: async (ids) => { if (await confirm(t('Supprimer {0} série(s) et leurs épisodes ?', ids.length))) { await post('/series/bulk', { ids, action: 'delete' }); table.setSelected(new Set()); table.reload(); } } }]}
      actions={(r) => <>
        <button className="btn-icon" title={t('Épisodes')} onClick={() => setEps(r)}><ListVideo size={16} /></button>
        <button className="btn-icon text-violet-400" title="TMDB" onClick={() => tmdb(r)}><Sparkles size={16} /></button>
        <button className="btn-icon" onClick={() => setEdit({ ...r, category_ids: r.category_ids || [], bouquet_ids: r.bouquet_ids || [] })}><Pencil size={16} /></button>
        <button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', r.name))) { await del(`/series/${r.id}`); table.reload(); } }}><Trash2 size={16} /></button>
      </>} />}
    {confirmDialog}
    <VodForm data={edit} type="series" cats={cats} bouquets={bouquets} onCatsChanged={loadCats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); table.reload(); }} />
    <VodBulkEdit open={bulkOpen} type="series" ids={[...table.selected]} cats={cats} bouquets={bouquets} onClose={() => setBulkOpen(false)} onDone={() => { setBulkOpen(false); table.setSelected(new Set()); table.reload(); }} />
    <EpisodesModal series={eps} onClose={() => setEps(null)} />
    <SeriesMerge rows={merge} onClose={() => setMerge(null)} onDone={() => { setMerge(null); table.setSelected(new Set()); table.reload(); }} />
  </div>;
}

/** Séries regroupées par catégorie (sections repliables) ; une série multi-catégories apparaît dans chacune */
function SeriesByCategory({ cats, cat, onEdit, refreshKey }) {
  const [rows, setRows] = useState(null); const [open, setOpen] = useState({}); const [q, setQ] = useState('');
  useEffect(() => { get(`/series?limit=50000&sort=name&dir=asc${cat ? `&f_cat=${cat}` : ''}`).then((r) => setRows(r.rows)).catch(() => setRows([])); }, [cat, refreshKey]);
  if (!rows) return <div className="py-10 flex justify-center"><Spinner /></div>;
  const byCat = new Map(); const nameOf = (id) => cats.find((c) => c.id === id)?.name || `#${id}`;
  for (const r of rows) { if (q && !r.name.toLowerCase().includes(q.toLowerCase())) continue; const ids = (r.category_ids?.length ? r.category_ids : r.category_id ? [r.category_id] : [0]); for (const id of ids) { if (!byCat.has(id)) byCat.set(id, []); byCat.get(id).push(r); } }
  const groups = [...byCat.entries()].map(([id, list]) => ({ id, name: id ? nameOf(id) : t('Sans catégorie'), list })).sort((a, b) => (a.id === 0) - (b.id === 0) || a.name.localeCompare(b.name));
  const toggle = (id) => setOpen((o) => ({ ...o, [id]: !(o[id] ?? true) }));
  return <div className="space-y-3">
    <div className="flex items-center gap-2"><Input className="!w-72" placeholder={t('Filtrer les titres…')} value={q} onChange={(e) => setQ(e.target.value)} /><span className="text-xs text-slate-500">{t('{0} série(s) dans {1} catégorie(s)', rows.length, groups.length)}</span><button className="btn-secondary btn-sm ml-auto" onClick={() => setOpen(Object.fromEntries(groups.map((g) => [g.id, false])))}>{t('Tout replier')}</button><button className="btn-secondary btn-sm" onClick={() => setOpen({})}>{t('Tout déplier')}</button></div>
    {groups.map((g) => { const isOpen = open[g.id] ?? true; return <div key={g.id} className="card overflow-hidden">
      <button className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-bg-3/60" onClick={() => toggle(g.id)}><span className="font-medium">{g.name}</span><Badge color="blue">{g.list.length}</Badge><span className="ml-auto text-slate-500 text-xs">{isOpen ? '▲' : '▼'}</span></button>
      {isOpen && <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 p-3 pt-0">{g.list.map((r) => <button key={r.id} className="flex items-center gap-2 rounded-lg border border-line p-2 text-left hover:border-accent" onClick={() => onEdit(r)}>{r.poster ? <img src={r.poster} alt="" className="w-8 h-12 object-cover rounded" loading="lazy" /> : <div className="w-8 h-12 bg-bg-4 rounded" />}<span className="min-w-0"><span className="block text-sm font-medium truncate">{r.name}</span><span className="block text-xs text-slate-500">{r.year || ''}{r.enabled ? '' : ` · ${t('inactif')}`}{r.episodes_count ? ` · ${r.episodes_count} ép.` : ''}</span></span></button>)}</div>}
    </div>; })}
    {!groups.length && <Empty text={t('Aucune série')} />}
  </div>;
}

function VodForm({ data, type, cats, bouquets = [], onCatsChanged, onClose, onSaved }) {
  const servers = useServers();
  const [f, setF] = useState(data); const [catAdd, setCatAdd] = useState(false); const [busy, setBusy] = useState(false); const [results, setResults] = useState(null); const [browse, setBrowse] = useState(false); const toast = useToast();
  const typed = useRef(false); const seq = useRef(0);
  useEffect(() => { setF(data); setResults(null); typed.current = false; }, [data]);
  const search = async (silent) => { const n = ++seq.current; try { const r = await get(`/tmdb/search?q=${encodeURIComponent(f.name)}&type=${type}${f.year ? `&year=${f.year}` : ''}`); if (n === seq.current) setResults(r); } catch (e) { if (!silent) toast.error(e); } };
  // recherche TMDB au fil de la frappe (400 ms après la dernière touche, 3 caractères minimum) — seulement quand le titre est tapé, pas à l'ouverture
  useEffect(() => { if (!typed.current) return; if (String(f?.name || '').trim().length < 3) { seq.current++; setResults(null); return; } const tm = setTimeout(() => search(true), 400); return () => clearTimeout(tm); }, [f?.name]);
  if (!f) return null;
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ep = type === 'movie' ? '/movies' : '/series';
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, category_ids: (f.category_ids || []).map(Number), bouquet_ids: (f.bouquet_ids || []).map(Number), year: f.year ? Number(f.year) : null, rating: f.rating ? Number(f.rating) : null };
      ['category_id', 'category_name', 'category_names', 'episodes_count', 'added_at', 'updated_at', 'tmdb_data', 'id'].forEach((k) => delete body[k]);
      if (!f._server_picked) delete body.server_ids; else delete body._server_picked;
      if (f.id) { await put(`${ep}/${f.id}`, body); if (type === 'series' && f.direct_source !== undefined && f.direct_source !== data.direct_source) await post(`/series/${f.id}/direct-source`, { direct_source: !!f.direct_source }); } else await post(ep, body);
      toast.success(t('Enregistré')); onSaved();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const apply = async (r) => {
    typed.current = false; seq.current++; setResults(null);
    if (!f.id) { // fiche complète : genre, réalisateur, casting, fond… remplis tout de suite
      let d = {}; try { d = await get(`/tmdb/details?id=${r.tmdb_id}&type=${type}`); } catch {}
      setF((x) => ({ ...x, name: d.name || r.title, year: d.year ?? r.year, poster: d.poster || r.poster, backdrop: d.backdrop || '', plot: d.plot || r.plot, rating: d.rating ?? r.rating, genre: d.genre || '', director: d.director || '', cast_list: d.cast_list || '', tmdb_id: r.tmdb_id }));
      return;
    }
    try { await post(`${ep}/${f.id}/tmdb`, { tmdb_id: r.tmdb_id }); toast.success(t('Appliqué')); onSaved(); } catch (e) { toast.error(e); } };
  return <Modal open={!!data} onClose={onClose} title={f.id ? t('Modifier « {0} »', f.name) : type === 'movie' ? t('Nouveau film') : t('Nouvelle série')} size="lg"
    footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={save}>{t('Enregistrer')}</button></>}>
    <div className="grid sm:grid-cols-3 gap-4">
      <Field label={t('Titre')} className="sm:col-span-2"><div className="flex gap-2"><Input value={f.name} onChange={(e) => { typed.current = true; setF({ ...f, name: e.target.value }); }} placeholder={t('Tapez un titre : les résultats TMDB s\'affichent')} /><button className="btn-secondary" onClick={() => search()} title={t('Chercher sur TMDB')}><Search size={15} />TMDB</button></div></Field>
      <Field label={t('Année')}><Input type="number" value={f.year || ''} onChange={s('year')} /></Field>
      {results && <div className="sm:col-span-3 bg-bg-3 rounded-lg p-2 max-h-56 overflow-y-auto space-y-1">
        {results.length === 0 && <Empty text={t('Aucun résultat TMDB')} />}
        {results.map((r) => <button key={r.tmdb_id} onClick={() => apply(r)} className="w-full flex gap-3 items-center p-2 rounded hover:bg-bg-4 text-left">{r.poster && <img src={r.poster} className="w-8 h-12 object-cover rounded" alt="" />}<div className="min-w-0"><div className="text-sm font-medium">{r.title} <span className="text-slate-500">({r.year || '?'})</span></div><div className="text-xs text-slate-500 truncate">{r.plot}</div></div><Badge color="yellow">★ {r.rating}</Badge></button>)}
      </div>}
      <Field label={t('Catégories')} className="sm:col-span-2"><div className="flex gap-2 items-start"><div className="flex-1"><MultiSelect options={cats.map((c) => ({ value: c.id, label: c.name }))} value={f.category_ids || []} onChange={(v) => setF({ ...f, category_ids: v })} placeholder={t('Rechercher une catégorie…')} /></div><button type="button" className="btn-secondary px-2" title={t('Nouvelle catégorie')} onClick={() => setCatAdd(true)}><Plus size={16} /></button></div></Field>
      <Field label={t('Bouquets')}><MultiSelect options={bouquets.map((b) => ({ value: b.id, label: b.name }))} value={f.bouquet_ids || []} onChange={(v) => setF({ ...f, bouquet_ids: v })} placeholder={t('Rechercher un bouquet…')} /></Field>
      <CategoryQuickAdd open={catAdd} type={type} onClose={() => setCatAdd(false)} onCreated={(c) => { setCatAdd(false); onCatsChanged?.(); setF((x) => ({ ...x, category_ids: [...(x.category_ids || []), c.id] })); }} />
      {type === 'movie' && <><Field label={t('Source (chemin ou URL)')} hint={srvNames(servers, f.server_ids, f.source) ? t('Fichier lu sur place (sans copie) par le serveur : {0}', srvNames(servers, f.server_ids, f.source)) : undefined}><div className="flex gap-2"><Input className="flex-1 min-w-0" value={f.source || ''} onChange={s('source')} placeholder="/media/films/film.mkv" /><button type="button" className="btn-secondary shrink-0 !px-2" title={t('Parcourir un serveur')} onClick={() => setBrowse(true)}><HardDrive size={15} /></button></div></Field><Field label={t('Conteneur')}><Select value={f.container || 'mp4'} onChange={s('container')} options={['mp4', 'mkv', 'avi', 'mov', 'm3u8', 'ts', 'webm', 'm4v', 'mpg', 'wmv', 'flv']} /></Field></>}
      <Field label={t('Genre')}><Input value={f.genre || ''} onChange={s('genre')} /></Field>
      <Field label={t('Note /10')}><Input type="number" step="0.1" value={f.rating ?? ''} onChange={s('rating')} /></Field>
      <Field label={t('Réalisateur')}><Input value={f.director || ''} onChange={s('director')} /></Field>
      <Field label={t('Affiche (URL)')} className="sm:col-span-2"><Input value={f.poster || ''} onChange={s('poster')} /></Field>
      <Field label={t('Fond (URL)')}><Input value={f.backdrop || ''} onChange={s('backdrop')} /></Field>
      <Field label={t('Casting')} className="sm:col-span-3"><Input value={f.cast_list || ''} onChange={s('cast_list')} /></Field>
      <Field label={t('Synopsis')} className="sm:col-span-3"><Textarea rows={3} value={f.plot || ''} onChange={s('plot')} className="!font-sans !text-sm" /></Field>
      <div className="sm:col-span-3 flex flex-wrap gap-6"><Toggle checked={f.enabled !== false} onChange={(v) => setF({ ...f, enabled: v })} label={t('Activé (visible dans les bouquets)')} /><Toggle checked={!!f.direct_source} onChange={(v) => setF({ ...f, direct_source: v })} label={type === 'movie' ? t('Direct source : le client lit l\'URL directement (sans passer par le serveur)') : t('Direct source pour tous les épisodes (le client lit les URLs directement)')} /></div>
    </div>
    {type === 'movie' && <FileBrowser open={browse} mode="file" title={t('Parcourir un serveur — choisir le fichier du film')} serverId={f.server_ids?.[0]} path={f.source?.startsWith('/') ? f.source.replace(/\/[^/]*$/, '') || '/' : '/'} onClose={() => setBrowse(false)}
      onSelect={({ server_id, files }) => { const file = files[0]; const ext = (file.name.split('.').pop() || 'mp4').toLowerCase(); setF((x) => ({ ...x, source: file.path, server_ids: [server_id], container: ext, _server_picked: true, name: x.name || file.name.replace(/\.[^.]+$/, '').replace(/[._]/g, ' ') })); setBrowse(false); }} />}
  </Modal>;
}

/** Numéro de volume en fin de nom (« Nom-Vol 3 », « Nom Saison 2 ») — même règle que l'import côté serveur (splitVolume) */
const volumeOf = (name) => { const m = /^(.+?)[\s._-]*[\[(]?\s*(?:vol(?:ume)?|saison|season|tome)\.?\s*(\d{1,2})\s*[\])]?$/i.exec(String(name || '').trim()); return m && m[1].trim() ? { name: m[1].trim(), season: Number(m[2]) } : { name: String(name || '').trim(), season: null }; };
/** Fusion de plusieurs séries en une : chaque série sélectionnée devient une saison (numéro lu dans le nom, modifiable) */
function SeriesMerge({ rows, onClose, onDone }) {
  const [items, setItems] = useState([]); const [name, setName] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => {
    if (!rows) return;
    const list = rows.map((r) => ({ ...r, vol: volumeOf(r.name) })).sort((a, b) => (a.vol.season ?? 999) - (b.vol.season ?? 999) || a.name.localeCompare(b.name, 'fr', { numeric: true }));
    const used = new Set(list.map((x) => x.vol.season).filter((n) => n != null)); let next = 1;
    setItems(list.map((x) => { let s = x.vol.season; if (s == null) { while (used.has(next)) next++; s = next; used.add(s); } return { id: x.id, name: x.name, episodes: x.episodes_count, seasons: x.seasons_count, tmdb_id: x.tmdb_id, season: s }; }));
    setName(list.find((x) => x.tmdb_id)?.vol.name || list[0]?.vol.name || '');
  }, [rows]);
  if (!rows) return null;
  const dup = items.some((x, i) => items.findIndex((y) => String(y.season) === String(x.season)) !== i);
  const sorted = [...items].sort((a, b) => Number(a.season) - Number(b.season));
  const run = async () => { setBusy(true); try { const r = await post('/series/merge', { name: name.trim(), items: sorted.map((x) => ({ id: x.id, season: Number(x.season) })) }); toast.success(t('{0} séries fusionnées : {1} épisode(s) dans « {2} »', r.merged + 1, r.episodes, name.trim())); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <Modal open onClose={onClose} title={t('Fusionner {0} séries en une seule', items.length)} size="lg" footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy || items.length < 2 || !name.trim()} onClick={run}>{busy ? t('Fusion…') : t('Fusionner')}</button></>}>
    <div className="space-y-3 text-sm">
      <Field label={t('Nom de la série fusionnée')}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="overflow-x-auto border border-line rounded-lg"><table className="w-full text-sm"><thead><tr><th className="th">{t('Série actuelle')}</th><th className="th">{t('Épisodes')}</th><th className="th w-32">{t('Devient la saison')}</th></tr></thead>
        <tbody>{items.map((x) => <tr key={x.id}><td className="td"><span className="font-medium">{x.name}</span> <span className="text-xs text-slate-500">#{x.id}{x.seasons > 1 ? ` · ${t('{0} saisons regroupées en une', x.seasons)}` : ''}</span></td><td className="td">{x.episodes}</td><td className="td"><Input type="number" min={0} max={99} className="!w-20 !py-1" aria-label={t('Saison de {0}', x.name)} value={x.season} onChange={(e) => setItems(items.map((y) => (y.id === x.id ? { ...y, season: e.target.value } : y)))} /></td></tr>)}</tbody></table></div>
      {dup && <p className="text-xs text-amber-400">{t('Deux séries ont le même numéro de saison : accepté seulement si leurs numéros d\'épisode ne se recouvrent pas.')}</p>}
      <p className="text-xs text-slate-500">{t('La série de la plus petite saison est conservée (fiche, affiche, catégories) et renommée ; les épisodes des autres y sont déplacés, puis ces séries sont supprimées. Les bouquets et les statistiques suivent. Opération non réversible. Cliquez ensuite sur TMDB pour compléter la fiche et les titres d\'épisodes.')}</p>
    </div>
  </Modal>;
}

/** Champ source d'un épisode : URL saisie à la main, ou fichier choisi dans le navigateur de fichiers d'un serveur (lu sur place, sans copie) */
function SourceInput({ value, onChange, onPick, serverId, placeholder, className = '' }) {
  const [open, setOpen] = useState(false);
  return <><div className="flex gap-2"><Input className={`flex-1 min-w-0 ${className}`} value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} /><button type="button" className="btn-secondary shrink-0 !px-2" title={t('Parcourir un serveur')} onClick={() => setOpen(true)}><HardDrive size={15} /></button></div>
    <FileBrowser open={open} mode="file" title={t('Parcourir un serveur — choisir le fichier de l\'épisode')} serverId={serverId} path={String(value || '').startsWith('/') ? value.replace(/\/[^/]*$/, '') || '/' : '/'} onClose={() => setOpen(false)}
      onSelect={({ server_id, files }) => { const file = files[0]; onPick({ source: file.path, server_ids: [server_id], container: (file.name.split('.').pop() || 'mp4').toLowerCase(), direct_source: false }); setOpen(false); }} /></>;
}

/** Détection saison / numéro dans un nom de fichier : S01E02, 1x02, « Season 1 » (dossier), « 03 » */
function parseEpName(p) {
  const name = p.split('/').pop().replace(/\.[^.]+$/, ''); const dir = p.split('/').slice(-2, -1)[0] || '';
  let m = /S(\d{1,2})[\s._-]*E(\d{1,3})/i.exec(name) || /(?:^|\D)(\d{1,2})x(\d{1,3})(?!\d)/i.exec(name);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  const sd = /^(?:season|saison|s)\s*[._-]?\s*(\d{1,2})$/i.exec(dir);
  const e = /(?:^|\D)(?:e|ep|episode|épisode)?\s*(\d{1,3})(?!\d)/i.exec(name);
  return { season: sd ? Number(sd[1]) : null, episode: e ? Number(e[1]) : null };
}

function EpisodesModal({ series, onClose }) {
  const { hasPerm } = useAuth(); const seeS = hasPerm('vod_view_sources');
  const servers = useServers();
  const [eps, setEps] = useState([]); const [f, setF] = useState(null); const [browse, setBrowse] = useState(false); const [pick, setPick] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  const [season, setSeason] = useState('');
  const load = () => series && get(`/series/${series.id}/episodes`).then(setEps);
  useEffect(() => { load(); setF(null); setPick(null); setSeason(''); }, [series]);
  if (!series) return null;
  const save = async () => { try { const body = { ...f, series_id: series.id, season: Number(f.season), episode: Number(f.episode), direct_source: !!f.direct_source }; delete body.id; if (f.id) await put(`/episodes/${f.id}`, body); else await post('/episodes', body); setF(null); load(); } catch (e) { toast.error(e); } };
  const onPicked = ({ server_id, files }) => {
    setBrowse(false);
    const list = [...files].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true })).map((x) => ({ ...x, ...parseEpName(x.path) }));
    const season = list.find((x) => x.season != null)?.season ?? 1;
    const used = new Set(); let next = 1;
    for (const x of list) { if (x.episode && !used.has(x.episode)) used.add(x.episode); else x.episode = null; }
    for (const x of list) { if (x.episode) continue; while (used.has(next)) next++; x.episode = next; used.add(next); }
    setPick({ server_id, season, direct_source: false, files: list });
  };
  const addPicked = async () => {
    setBusy(true);
    try { const r = await post('/vod-folders/add-files', { server_id: pick.server_id, kind: 'episode', series_id: series.id, season: Number(pick.season), direct_source: !!pick.direct_source, files: pick.files.map((x) => ({ path: x.path, size: x.size, episode: Number(x.episode) || undefined })) }); toast.success(t('{0} épisode(s) ajouté(s){1}', r.count, r.errors?.length ? ` · ${r.errors.length} erreur(s)` : '')); if (r.errors?.length) toast.error(r.errors.slice(0, 3).join(' | ')); setPick(null); load(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  // toujours rangé par saison puis par numéro ; filtre par saison quand il y en a plusieurs
  const seasons = [...new Set(eps.map((e) => e.season))].sort((a, b) => a - b);
  const shown = eps.filter((e) => season === '' || e.season === season).sort((a, b) => a.season - b.season || a.episode - b.episode);
  return <Modal open={!!series} onClose={onClose} title={t('Épisodes — {0}', series.name)} size="lg">
    <div className="flex flex-wrap items-center justify-end gap-2 mb-3">{seasons.length > 1 && <div className="flex flex-wrap gap-1 mr-auto">{['', ...seasons].map((n) => <button key={n} className={`px-2.5 py-1 rounded-md text-xs border ${season === n ? 'bg-accent text-white border-accent' : 'border-line hover:bg-bg-4'}`} onClick={() => setSeason(n)}>{n === '' ? t('Toutes') : `S${String(n).padStart(2, '0')}`}</button>)}</div>}<button className="btn-secondary" onClick={() => setBrowse(true)}><HardDrive size={15} />{t('Ajouter depuis un serveur')}</button><button className="btn-primary" onClick={() => setF({ season: 1, episode: (eps.at(-1)?.episode || 0) + 1, title: '', source: '', container: 'mp4' })}><Plus size={15} />{t('Ajouter')}</button></div>
    {pick && <div className="card p-3 mb-3 space-y-3">
      <div className="flex flex-wrap items-end gap-3"><div className="text-sm font-medium flex-1">{pick.files.length} {t('fichier(s) sélectionné(s) sur le serveur #')}{pick.server_id}</div><Field label={t('Saison')}><Input type="number" min={0} className="!w-24" value={pick.season} onChange={(e) => setPick({ ...pick, season: e.target.value })} /></Field><Toggle checked={!!pick.direct_source} onChange={(v) => setPick({ ...pick, direct_source: v })} label={t('Source directe')} /></div>
      <div className="overflow-x-auto max-h-60 overflow-y-auto border border-line rounded-lg"><table className="w-full text-xs"><thead><tr><th className="th">N°</th><th className="th">{t('Fichier')}</th><th className="th">{t('Taille')}</th></tr></thead><tbody>
        {pick.files.map((x, i) => <tr key={x.path}><td className="td"><Input type="number" min={1} className="!w-16 !py-1" value={x.episode} onChange={(e) => setPick({ ...pick, files: pick.files.map((y, j) => (j === i ? { ...y, episode: e.target.value } : y)) })} /></td><td className="td font-mono truncate max-w-[300px]" title={x.path}>{x.name}</td><td className="td text-slate-500">{fmtBytes(x.size)}</td></tr>)}
      </tbody></table></div>
      <div className="flex flex-wrap gap-2 justify-between items-center"><span className="text-xs text-slate-500">{t('Numéros détectés depuis le nom (SxxEyy, 1x02…), sinon ordre alphabétique — modifiables. Un épisode existant (même saison / numéro) est remplacé.')}</span><div className="flex gap-2"><button className="btn-secondary" onClick={() => setPick(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={addPicked}><Plus size={15} />{t('Créer')} {pick.files.length} {t('épisode(s)')}</button></div></div>
    </div>}
    <FileBrowser open={browse} mode="file" multiple title={t('Ajouter des épisodes à « {0} » depuis un serveur', series.name)} onClose={() => setBrowse(false)} onSelect={onPicked} />
    {f && <div className="card p-3 mb-3 grid sm:grid-cols-6 gap-2 items-end">
      <Field label={t('Saison')}><Input type="number" value={f.season} onChange={(e) => setF({ ...f, season: e.target.value })} /></Field>
      <Field label={t('Épisode')}><Input type="number" value={f.episode} onChange={(e) => setF({ ...f, episode: e.target.value })} /></Field>
      <Field label={t('Titre')} className="sm:col-span-2"><Input value={f.title || ''} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <Field label={t('Source (URL ou fichier d\'un serveur)')} className="sm:col-span-2"><SourceInput value={f.source} serverId={f.server_ids?.[0]} onChange={(v) => setF({ ...f, source: v })} onPick={(v) => setF((x) => ({ ...x, ...v }))} /></Field>
      <div className="sm:col-span-6 flex gap-2 justify-between items-center"><Toggle checked={!!f.direct_source} onChange={(v) => setF({ ...f, direct_source: v })} label={t('Direct source')} /><div className="flex gap-2"><button className="btn-secondary" onClick={() => setF(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></div></div>
    </div>}
    <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-sm"><thead><tr><th className="th">ID</th><th className="th">S/E</th><th className="th">{t('Titre')}</th>{seeS && <th className="th">{t('Source')}</th>}<th className="th"></th></tr></thead>
      <tbody>{shown.map((e, i) => <Fragment key={e.id}>{(i === 0 || shown[i - 1].season !== e.season) && <tr><td colSpan={seeS ? 5 : 4} className="px-3 py-1.5 bg-bg-3 text-xs font-semibold text-slate-300">{t('Saison {0}', e.season)} <span className="text-slate-500 font-normal">· {eps.filter((x) => x.season === e.season).length} {t('épisode(s)')}</span></td></tr>}<tr><td className="td font-mono text-xs text-slate-400">{e.id}</td><td className="td font-mono">S{String(e.season).padStart(2, '0')}E{String(e.episode).padStart(2, '0')}</td><td className="td">{e.title || '—'}</td>{seeS && <td className="td text-xs text-slate-400 truncate max-w-[280px]" title={e.source}>{e.direct_source && <Badge color="purple">direct</Badge>}{hasPerm('vod_view_servers') && srvNames(servers, e.server_ids, e.source) && <Badge color="blue"><HardDrive size={10} className="mr-1" />{srvNames(servers, e.server_ids, e.source)}</Badge>} {e.source}</td>}<td className="td text-right"><button className="btn-icon" onClick={() => setF(e)}><Pencil size={14} /></button><button className="btn-icon text-red-400" onClick={async () => { await del(`/episodes/${e.id}`); load(); }}><Trash2 size={14} /></button></td></tr></Fragment>)}</tbody></table></div>
    {!eps.length && <Empty text={t('Aucun épisode')} />}
  </Modal>;
}

/** Édition de masse films / séries */
function VodBulkEdit({ open, type, ids = [], mass = false, cats, bouquets, onClose, onDone }) {
  const [f, setF] = useState({}); const [busy, setBusy] = useState(false); const toast = useToast();
  const [filter, setFilter] = useState({}); const [count, setCount] = useState(null);
  const base = type === 'movie' ? 'movies' : 'series';
  useEffect(() => { if (open) { setF({ catMode: 'add', category_ids: [], bqMode: 'add', bouquet_ids: [] }); setFilter({ category_id: '', q: '', enabled: '', bouquet_id: '', not_in_bouquet: '', no_category: false }); setCount(null); } }, [open]);
  const filterBody = () => ({ category_id: filter.category_id || undefined, q: filter.q || undefined, enabled: filter.enabled === '' ? undefined : filter.enabled === 'true', bouquet_id: filter.bouquet_id || undefined, not_in_bouquet: filter.not_in_bouquet || undefined, no_category: filter.no_category || undefined });
  useEffect(() => { if (!open || !mass) return; const t = setTimeout(() => post(`/${base}/bulk-edit`, { filter: filterBody(), count_only: true, set: {} }).then((r) => setCount(r.count)).catch(() => setCount(null)), 300); return () => clearTimeout(t); }, [JSON.stringify(filter), open, mass]);
  const run = async () => {
    setBusy(true);
    try {
      const set = {};
      if (f.category_ids.length) set[f.catMode === 'set' ? 'category_ids' : f.catMode === 'remove' ? 'remove_category_ids' : 'add_category_ids'] = f.category_ids;
      if (f.enabled !== undefined) set.enabled = f.enabled === 'true';
      if (f.direct_source !== undefined) set.direct_source = f.direct_source === 'true';
      const bq = f.bouquet_ids.length ? { [f.bqMode]: f.bouquet_ids } : undefined;
      if (!Object.keys(set).length && !bq) throw new Error('Aucune modification renseignée');
      const r = await post(`/${base}/bulk-edit`, mass ? { filter: filterBody(), set, bouquets: bq } : { ids, set, bouquets: bq });
      toast.success(t('{0} élément(s) modifié(s)', r.count)); onDone();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const modeSel = (k) => <Select className="!w-36" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} options={[{ value: 'add', label: t('Ajouter') }, { value: 'remove', label: t('Retirer') }, { value: 'set', label: t('Remplacer') }]} />;
  return <Modal open={open} onClose={onClose} size={mass ? 'lg' : 'md'} title={mass ? t('Édition en masse — {0}', type === 'movie' ? 'films' : 'séries') : t('Modifier {0} {1}', ids.length, type === 'movie' ? 'film(s)' : 'série(s)')} footer={<><span className="flex-1 text-xs text-slate-500">{mass ? (count == null ? t('Calcul de la sélection…') : t('{0} élément(s) concerné(s) par le filtre', count)) : ''}</span><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy || (mass && !count)} onClick={run}><Settings2 size={15} />{t('Appliquer')}{mass && count ? ` à ${count}` : ''}</button></>}>
    {mass && <div className="rounded-xl border border-line bg-bg-3/50 p-3 mb-4">
      <div className="text-xs font-medium text-slate-300 mb-2">{t('1. Sélection : quels éléments modifier')}</div>
      <div className="grid sm:grid-cols-3 gap-3">
        <Field label={t('Catégorie')}><Select value={filter.category_id} onChange={(e) => setFilter({ ...filter, category_id: e.target.value })} placeholder={t('Toutes')} options={cats.map((c) => ({ value: c.id, label: c.name }))} /></Field>
        <Field label={t('Titre contient')}><Input value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} placeholder={t('ex. 2024, VF, 4K…')} /></Field>
        <Field label={t('État')}><Select value={filter.enabled} onChange={(e) => setFilter({ ...filter, enabled: e.target.value })} options={[{ value: '', label: t('Tous') }, { value: 'true', label: t('Activés') }, { value: 'false', label: t('Désactivés') }]} /></Field>
        <Field label={t('Dans le bouquet')}><Select value={filter.bouquet_id} onChange={(e) => setFilter({ ...filter, bouquet_id: e.target.value })} placeholder={t('Indifférent')} options={bouquets.map((b) => ({ value: b.id, label: b.name }))} /></Field>
        <Field label={t('Absent du bouquet')}><Select value={filter.not_in_bouquet} onChange={(e) => setFilter({ ...filter, not_in_bouquet: e.target.value })} placeholder={t('Indifférent')} options={bouquets.map((b) => ({ value: b.id, label: b.name }))} /></Field>
        <div className="flex items-end pb-1"><Toggle checked={!!filter.no_category} onChange={(v) => setFilter({ ...filter, no_category: v })} label={t('Sans catégorie')} /></div>
      </div>
      <div className="text-xs font-medium text-slate-300 mt-4">{t('2. Modifications à appliquer')}</div>
    </div>}
    <div className="grid sm:grid-cols-2 gap-4">
      <Field label={<span className="flex items-center gap-2">{t('Catégories')} {modeSel('catMode')}</span>}><MultiSelect options={cats.map((c) => ({ value: c.id, label: c.name }))} value={f.category_ids || []} onChange={(v) => setF({ ...f, category_ids: v })} /></Field>
      <Field label={<span className="flex items-center gap-2">{t('Bouquets')} {modeSel('bqMode')}</span>}><MultiSelect options={bouquets.map((b) => ({ value: b.id, label: b.name }))} value={f.bouquet_ids || []} onChange={(v) => setF({ ...f, bouquet_ids: v })} /></Field>
      <Field label={t('Activé')}><Select value={f.enabled ?? '__'} onChange={(e) => setF({ ...f, enabled: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: 'true', label: t('Oui') }, { value: 'false', label: t('Non') }]} /></Field>
      <Field label={t('Direct source')}><Select value={f.direct_source ?? '__'} onChange={(e) => setF({ ...f, direct_source: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: 'true', label: t('Activé') }, { value: 'false', label: t('Désactivé') }]} /></Field>
    </div>
  </Modal>;
}

// ---------------- Épisodes (vue globale, filtres série / saison, édition de masse) ----------------
export function Episodes() {
  const { hasPerm } = useAuth();
  const [filters, setFilters] = useState({});
  const table = useTable('/episodes/list', { filters });
  const [seriesList, setSeriesList] = useState([]); const [seasons, setSeasons] = useState([]); const [edit, setEdit] = useState(null); const [bulk, setBulk] = useState(null); const [add, setAdd] = useState(null); const [busy, setBusy] = useState(false);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const extOf = (src) => { const m = /\.([a-z0-9]{2,5})(?:\?.*)?$/i.exec(String(src || '').trim()); return m ? m[1].toLowerCase() : ''; };
  const openAdd = () => setAdd({ series_id: filters.series_id ? Number(filters.series_id) : '', series_name: filters.series_id ? (seriesList.find((x) => String(x.value) === String(filters.series_id))?.label || '') : '', series_label: '', tmdb_id: '', season: filters.season || 1, episode: 1, title: '', source: '', container: '', direct_source: true });
  const doAdd = async () => {
    setBusy(true);
    try {
      if (!add.series_id && !String(add.series_name || '').trim()) throw new Error(t('Série requise'));
      if (!String(add.source || '').trim()) throw new Error(t('Source requise'));
      const r = await post('/episodes', { series_id: add.series_id || undefined, series_name: add.series_id ? undefined : add.series_name.trim(), tmdb_id: add.series_id ? undefined : add.tmdb_id || undefined, season: Number(add.season), episode: Number(add.episode), title: add.title.trim() || undefined, source: add.source.trim(), container: add.container || extOf(add.source) || 'mp4', direct_source: !!add.direct_source, server_ids: add.server_ids });
      toast.success(t('Épisode ajouté : S{0}E{1} — {2}', String(r.season).padStart(2, '0'), String(r.episode).padStart(2, '0'), r.title || '')); setAdd(null); table.reload();
      if (!add.series_id) get('/series?limit=50000').then((x) => setSeriesList(x.rows.map((y) => ({ value: y.id, label: y.name }))));
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  useEffect(() => { get('/series?limit=50000').then((r) => setSeriesList(r.rows.map((s) => ({ value: s.id, label: s.name })))); }, []);
  useEffect(() => { get(`/episodes/seasons${filters.series_id ? `?series_id=${filters.series_id}` : ''}`).then((r) => setSeasons(r.map((x) => x.season))); }, [filters.series_id]);
  const save = async () => { try { const b = { ...edit, season: Number(edit.season), episode: Number(edit.episode), series_id: Number(edit.series_id), direct_source: !!edit.direct_source }; ['series_name', 'series_poster', 'id', 'added_at'].forEach((k) => delete b[k]); await put(`/episodes/${edit.id}`, b); setEdit(null); table.reload(); toast.success(t('Épisode enregistré')); } catch (e) { toast.error(e); } };
  const runBulk = async () => { try { const set = {}; if (bulk.series_id) set.series_id = Number(bulk.series_id); if (bulk.season !== '' && bulk.season !== undefined) set.season = Number(bulk.season); if (bulk.container) set.container = bulk.container; if (bulk.direct_source !== '') set.direct_source = bulk.direct_source === 'true'; if (bulk.shift_episode) set.shift_episode = Number(bulk.shift_episode); const r = await post('/episodes/bulk-edit', { ids: [...table.selected], set }); toast.success(t('{0} épisode(s) modifié(s)', r.count)); setBulk(null); table.setSelected(new Set()); table.reload(); } catch (e) { toast.error(e); } };
  const servers = useServers();
  const columns = [
    idCol,
    { key: 'series_name', label: t('Série'), sortable: true, render: (r) => <div className="flex items-center gap-2">{r.series_poster && <img src={r.series_poster} alt="" className="w-7 h-10 object-cover rounded" loading="lazy" />}<span className="font-medium">{r.series_name}</span></div> },
    { key: 'season', label: 'S/E', sortable: true, render: (r) => <span className="font-mono">S{String(r.season).padStart(2, '0')}E{String(r.episode).padStart(2, '0')}</span> },
    { key: 'title', label: t('Titre'), sortable: true, render: (r) => r.title || <span className="text-slate-500">—</span> },
    { key: 'source', label: t('Source'), render: (r) => <div className="text-xs text-slate-400 font-mono truncate max-w-[320px]" title={r.source}>{r.direct_source && <Badge color="purple">direct</Badge>} {r.source}</div> },
    { key: 'server', label: t('Serveur'), render: (r) => <SrvCell servers={servers} r={r} /> },
    { key: 'container', label: t('Format'), render: (r) => <Badge>{r.container}</Badge> },
    { key: 'added_at', label: t('Ajouté'), sortable: true, render: (r) => <span className="text-xs text-slate-400">{r.added_at ? new Date(r.added_at).toLocaleDateString('fr-FR') : '—'}</span> },
  ];
  return <div>
    <PageHeader title={t('Épisodes')} sub={t('Tous les épisodes ({0}) — filtrez par série et saison, modifiez en masse', table.total)}><button className="btn-primary" onClick={openAdd}><Plus size={16} />{t('Ajouter un épisode')}</button></PageHeader>
    <DataTable table={table} columns={visibleCols(columns, hasPerm)} searchPlaceholder={hasPerm('vod_view_sources') ? t('Titre, série ou source…') : t('Titre ou série…')}
      toolbar={<>
        <SearchSelect className="w-72" value={filters.series_id || ''} onChange={(v) => setFilters({ ...filters, series_id: v, season: '' })} allLabel={t('Toutes les séries')} placeholder={t('Rechercher une série…')} options={seriesList} />
        <Select className="!w-36" value={filters.season || ''} onChange={(e) => setFilters({ ...filters, season: e.target.value })} placeholder={t('Toutes saisons')} options={seasons.map((s) => ({ value: s, label: `Saison ${s}` }))} />
        {hasPerm('vod_view_sources') && <Select className="!w-40" value={filters.direct_source || ''} onChange={(e) => setFilters({ ...filters, direct_source: e.target.value })} placeholder={t('Direct / relayé')} options={[{ value: 'true', label: t('Direct source') }, { value: 'false', label: t('Relayé') }]} />}
      </>}
      bulk={[{ label: t('✎ Modifier…'), onClick: () => setBulk({ series_id: '', season: '', container: '', direct_source: '', shift_episode: '' }) }, { label: t('Supprimer'), danger: true, onClick: async (ids) => { if (await confirm(t('Supprimer {0} épisode(s) ?', ids.length))) { await post('/episodes/bulk-delete', { ids }); table.setSelected(new Set()); table.reload(); } } }]}
      actions={(r) => <><button className="btn-icon" onClick={() => setEdit({ ...r })}><Pencil size={16} /></button><button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer cet épisode ?'))) { await del(`/episodes/${r.id}`); table.reload(); } }}><Trash2 size={16} /></button></>} />
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? `${edit.series_name} — S${String(edit.season).padStart(2, '0')}E${String(edit.episode).padStart(2, '0')}` : ''} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="grid sm:grid-cols-4 gap-3">
        <Field label={t('Série')} className="sm:col-span-4"><SearchSelect value={edit.series_id} onChange={(v) => setEdit({ ...edit, series_id: v })} options={seriesList} placeholder={t('Rechercher une série…')} /></Field>
        <Field label={t('Saison')}><Input type="number" value={edit.season} onChange={(e) => setEdit({ ...edit, season: e.target.value })} /></Field>
        <Field label={t('Épisode')}><Input type="number" value={edit.episode} onChange={(e) => setEdit({ ...edit, episode: e.target.value })} /></Field>
        <Field label={t('Titre')} className="sm:col-span-2"><Input value={edit.title || ''} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
        <Field label={t('Source (URL ou fichier d\'un serveur)')} className="sm:col-span-3"><SourceInput value={edit.source} serverId={edit.server_ids?.[0]} onChange={(v) => setEdit({ ...edit, source: v })} onPick={(v) => setEdit((x) => ({ ...x, ...v }))} /></Field>
        <Field label={t('Conteneur')}><Input value={edit.container || ''} onChange={(e) => setEdit({ ...edit, container: e.target.value })} /></Field>
        <Field label={t('Résumé')} className="sm:col-span-4"><Textarea rows={2} className="!font-sans" value={edit.plot || ''} onChange={(e) => setEdit({ ...edit, plot: e.target.value })} /></Field>
        <div className="sm:col-span-4"><Toggle checked={!!edit.direct_source} onChange={(v) => setEdit({ ...edit, direct_source: v })} label={t('Direct source (l\'application lit l\'URL directement)')} /></div>
      </div>}
    </Modal>
    <Modal open={!!add} onClose={() => setAdd(null)} title={t('Ajouter un épisode')} footer={<><button className="btn-secondary" onClick={() => setAdd(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy || !add?.source || !(add?.episode >= 1) || (!add?.series_id && !add?.series_name)} onClick={doAdd}><Plus size={15} />{t('Ajouter l\'épisode')}</button></>}>
      {add && <div className="space-y-3">
        <Field label={t('Série')} hint={add.series_id ? t('Série existante du panel') : add.tmdb_id ? t('Nouvelle série créée à partir de la fiche TMDB choisie') : t('Nouvelle série créée avec ce nom (fiche TMDB automatique si possible) — une série existante du même nom est réutilisée')}>
          <SeriesPicker value={add} onChange={(v) => setAdd((x) => ({ ...x, ...v }))} />
        </Field>
        <div className="grid grid-cols-3 gap-3"><Field label={t('Saison')}><Input type="number" min={0} value={add.season} onChange={(e) => setAdd({ ...add, season: e.target.value })} /></Field><Field label={t('Épisode')}><Input type="number" min={1} value={add.episode} onChange={(e) => setAdd({ ...add, episode: e.target.value })} /></Field><Field label={t('Titre (optionnel)')}><Input value={add.title} onChange={(e) => setAdd({ ...add, title: e.target.value })} placeholder={t('TMDB si vide')} /></Field></div>
        <div className="grid sm:grid-cols-[1fr_120px] gap-3"><Field label={t('Source (URL ou fichier d\'un serveur)')}><SourceInput className="font-mono text-xs" value={add.source} serverId={add.server_ids?.[0]} onChange={(v) => setAdd({ ...add, source: v, container: extOf(v) || add.container })} onPick={(v) => setAdd((x) => ({ ...x, ...v }))} placeholder="https://…/Serie/S01/S01E01.mkv ou /media/series/…" /></Field><Field label={t('Conteneur')} hint={t('déduit de la source')}><Select value={add.container || extOf(add.source) || 'mp4'} onChange={(e) => setAdd({ ...add, container: e.target.value })} options={['mp4', 'mkv', 'avi', 'mov', 'm3u8', 'ts', 'webm', 'm4v', 'mpg', 'wmv', 'flv']} /></Field></div>
        <Toggle checked={!!add.direct_source} onChange={(v) => setAdd({ ...add, direct_source: v })} label={t('Source directe (l\'application lit l\'URL directement)')} />
        <p className="text-xs text-slate-500">{t('Le titre, le résumé et la vignette de l\'épisode sont complétés depuis TMDB quand la série a une fiche ; sans titre, l\'épisode s\'appelle « Épisode N ».')}</p>
      </div>}
    </Modal>
    <Modal open={!!bulk} onClose={() => setBulk(null)} title={t('Modifier {0} épisode(s)', table.selected.size)} size="sm" footer={<><button className="btn-secondary" onClick={() => setBulk(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={runBulk}>{t('Appliquer')}</button></>}>
      {bulk && <div className="space-y-3">
        <Field label={t('Déplacer vers la série')}><SearchSelect value={bulk.series_id} onChange={(v) => setBulk({ ...bulk, series_id: v })} allLabel={t('— inchangé —')} options={seriesList} placeholder={t('Rechercher une série…')} /></Field>
        <Field label={t('Saison')}><Input type="number" placeholder={t('inchangée')} value={bulk.season} onChange={(e) => setBulk({ ...bulk, season: e.target.value })} /></Field>
        <Field label={t('Décaler les numéros d\'épisode de')} hint={t('ex. -1 ou +2')}><Input type="number" placeholder="0" value={bulk.shift_episode} onChange={(e) => setBulk({ ...bulk, shift_episode: e.target.value })} /></Field>
        <Field label={t('Conteneur')}><Input placeholder={t('inchangé')} value={bulk.container} onChange={(e) => setBulk({ ...bulk, container: e.target.value })} /></Field>
        <Field label={t('Direct source')}><Select value={bulk.direct_source} onChange={(e) => setBulk({ ...bulk, direct_source: e.target.value })} placeholder={t('— inchangé —')} options={[{ value: 'true', label: t('Oui') }, { value: 'false', label: t('Non') }]} /></Field>
      </div>}
    </Modal>
  </div>;
}
