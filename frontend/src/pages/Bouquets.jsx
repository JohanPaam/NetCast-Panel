import DualOrder from '../components/DualOrder.jsx';
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, ArrowUp, ArrowDown, ChevronsUp, ChevronsDown, GripVertical, X, ArrowDownAZ } from 'lucide-react';
import { get, post, put, del } from '../lib/api.js';
import { useTable, DataTable } from '../components/DataTable.jsx';
import { Modal, Field, Input, Toggle, MultiSelect, Badge, PageHeader, useToast, useConfirm, Tabs } from '../components/ui.jsx';

export function Bouquets() {
  const table = useTable('/bouquets');
  const [edit, setEdit] = useState(null); const [tab, setTab] = useState('streams');
  const [refs, setRefs] = useState({ streams: [], movies: [], series: [] });
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  useEffect(() => { Promise.all([get('/streams?limit=50000'), get('/movies?limit=50000'), get('/series?limit=50000')]).then(([s, m, x]) => setRefs({ streams: s.rows, movies: m.rows, series: x.rows })); }, []);
  const save = async () => { try { const b = { name: edit.name, stream_ids: edit.stream_ids.map(Number), movie_ids: edit.movie_ids.map(Number), series_ids: edit.series_ids.map(Number), sort_order: Number(edit.sort_order) || 0 }; if (edit.id) await put(`/bouquets/${edit.id}`, b); else await post('/bouquets', b); setEdit(null); table.reload(); } catch (e) { toast.error(e); } };
  const byCat = (rows) => { const g = {}; rows.forEach((r) => (g[r.category_name || t('Sans catégorie')] ||= []).push(r)); return g; };
  const columns = [
    { key: 'name', label: t('Bouquet'), render: (r) => <span className="font-medium">{r.name}</span> },
    { key: 'stream_ids', label: t('Chaînes'), render: (r) => <Badge color="blue">{r.stream_ids.length}</Badge> },
    { key: 'movie_ids', label: t('Films'), render: (r) => <Badge color="purple">{r.movie_ids.length}</Badge> },
    { key: 'series_ids', label: t('Séries'), render: (r) => <Badge color="yellow">{r.series_ids.length}</Badge> },
    { key: 'sort_order', label: t('Ordre'), render: (r) => <span className="inline-flex items-center gap-1"><span className="font-mono text-slate-400 w-6">{r.sort_order}</span><button className="btn-icon !p-0.5" title={t('Monter')} onClick={(e) => { e.stopPropagation(); moveB(r, -1); }}><ArrowUp size={13} /></button><button className="btn-icon !p-0.5" title={t('Descendre')} onClick={(e) => { e.stopPropagation(); moveB(r, 1); }}><ArrowDown size={13} /></button></span> },
  ];
  /** Réordonne les bouquets (ordre = celui vu par les lines / packages / apps) */
  const moveB = async (r, d) => { const ids = table.rows.map((x) => x.id); const i = ids.indexOf(r.id); const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; await post('/bouquets/reorder', { ids }); table.reload(); };
  const opts = (rows) => rows.map((r) => ({ value: r.id, label: `${r.name}${r.category_name ? ` — ${r.category_name}` : ''}` }));
  const addCategory = (key, rows, cat) => setEdit({ ...edit, [key]: [...new Set([...edit[key], ...rows.filter((r) => (r.category_name || t('Sans catégorie')) === cat).map((r) => r.id)])] });
  return <div>
    <PageHeader title={t('Bouquets')} sub={t('Groupes de chaînes / VOD assignés aux lines et packages')}><button className="btn-primary" onClick={() => setEdit({ name: '', stream_ids: [], movie_ids: [], series_ids: [], sort_order: 0 })}><Plus size={16} />{t('Nouveau bouquet')}</button></PageHeader>
    <DataTable table={table} columns={columns} actions={(r) => <><button className="btn-icon" onClick={() => setEdit(r)}><Pencil size={16} /></button><button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', r.name))) { await del(`/bouquets/${r.id}`); table.reload(); } }}><Trash2 size={16} /></button></>} />
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? `Bouquet « ${edit.name} »` : t('Nouveau bouquet')} size="xl" footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="space-y-4">
        <div className="grid sm:grid-cols-3 gap-4"><Field label="Nom" className="sm:col-span-2"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field><Field label={t('Ordre')}><Input type="number" value={edit.sort_order} onChange={(e) => setEdit({ ...edit, sort_order: e.target.value })} /></Field></div>
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'streams', label: t('Chaînes ({0})', edit.stream_ids.length) }, { value: 'movies', label: t('Films ({0})', edit.movie_ids.length) }, { value: 'series', label: t('Séries ({0})', edit.series_ids.length) }]} />
        {[['streams', 'stream_ids'], ['movies', 'movie_ids'], ['series', 'series_ids']].filter(([tb]) => tb === tab).map(([tb, key]) => <div key={tb} className="grid md:grid-cols-2 gap-4">
          <div>
            <div className="label">{t('Ajouter')}</div>
            <div className="flex flex-wrap gap-1 mb-2 text-xs"><span className="text-slate-500 py-1">{t('Catégorie :')}</span>{Object.keys(byCat(refs[tb])).map((c) => <button key={c} className="px-2 py-1 rounded bg-bg-3 hover:bg-bg-4" onClick={() => addCategory(key, refs[tb], c)}>{c} (+{byCat(refs[tb])[c].length})</button>)}</div>
            <MultiSelect options={opts(refs[tb])} value={edit[key]} onChange={(v) => setEdit({ ...edit, [key]: v })} />
          </div>
          <OrderedList ids={edit[key]} rows={refs[tb]} onChange={(ids) => setEdit({ ...edit, [key]: ids })} label={tb === 'streams' ? t('Ordre des chaînes (tel qu\'affiché dans les applications)') : t('Ordre')} />
        </div>)}
      </div>}
    </Modal>
  </div>;
}

/** Liste ordonnée avec glisser-déposer + boutons : l'ordre est celui envoyé aux applications (player_api / M3U) */
function OrderedList({ ids, rows, onChange, label }) {
  const [dual, setDualRaw] = useState((() => { try { return localStorage.getItem('order_dual') !== '0'; } catch { return true; } })); const setDual = (v) => { setDualRaw(v); try { localStorage.setItem('order_dual', v ? '1' : '0'); } catch {} };
  const [drag, setDrag] = useState(null); const [q, setQ] = useState(''); const [byCat, setByCat] = useState(false); const [open, setOpen] = useState({});
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const move = (from, to) => { if (to < 0 || to >= ids.length || from === to) return; const a = [...ids]; const [x] = a.splice(from, 1); a.splice(to, 0, x); onChange(a); };
  const sortAZ = () => onChange([...ids].sort((a, b) => (byId.get(String(a))?.name || '').localeCompare(byId.get(String(b))?.name || '', 'fr', { numeric: true })));
  const catOf = (id) => byId.get(String(id))?.category_name || t('Sans catégorie');
  // groupes dans l'ordre de première apparition ; « regrouper » rend chaque catégorie contiguë en gardant l'ordre relatif des chaînes
  const groups = (() => { const g = []; const idx = new Map(); for (const id of ids) { const c = catOf(id); if (!idx.has(c)) { idx.set(c, g.length); g.push({ name: c, ids: [] }); } g[idx.get(c)].ids.push(id); } return g; })();
  const flatten = (gs) => gs.flatMap((g) => g.ids);
  const regroup = () => onChange(flatten(groups));
  const moveGroup = (gi, d) => { const gs = [...groups]; const j = gi + d; if (j < 0 || j >= gs.length) return; [gs[gi], gs[j]] = [gs[j], gs[gi]]; onChange(flatten(gs)); };
  const moveGroupTo = (gi, to) => { const gs = [...groups]; const [g] = gs.splice(gi, 1); gs.splice(to, 0, g); onChange(flatten(gs)); };
  const moveInGroup = (gi, i, d) => { const gs = groups.map((g) => ({ ...g, ids: [...g.ids] })); const a = gs[gi].ids; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; onChange(flatten(gs)); };
  const sortGroup = (gi) => { const gs = groups.map((g) => ({ ...g, ids: [...g.ids] })); gs[gi].ids.sort((a, b) => (byId.get(String(a))?.name || '').localeCompare(byId.get(String(b))?.name || '', 'fr', { numeric: true })); onChange(flatten(gs)); };
  const removeId = (id) => onChange(ids.filter((x) => String(x) !== String(id)));
  const Row = ({ id, i, up, down, top, bottom }) => { const r = byId.get(String(id)); return (
    <div className="flex items-center gap-1 px-1 py-1 rounded hover:bg-bg-4">
      <span className="w-7 text-right text-xs text-slate-500 font-mono">{i + 1}</span>
      {r?.logo && <img src={r.logo} alt="" className="w-5 h-5 object-contain rounded" loading="lazy" />}
      <span className="flex-1 truncate text-sm">{r?.name || `#${id}`}{!byCat && r?.category_name && <span className="text-xs text-slate-500"> — {r.category_name}</span>}</span>
      {top && <button className="btn-icon !p-1" title={t('Tout en haut')} onClick={top}><ChevronsUp size={14} /></button>}
      <button className="btn-icon !p-1" onClick={up}><ArrowUp size={14} /></button>
      <button className="btn-icon !p-1" onClick={down}><ArrowDown size={14} /></button>
      {bottom && <button className="btn-icon !p-1" title={t('Tout en bas')} onClick={bottom}><ChevronsDown size={14} /></button>}
      <button className="btn-icon !p-1 text-red-400" onClick={() => removeId(id)}><X size={14} /></button>
    </div>); };
  return <div className={`bg-bg-3 border border-line rounded-lg flex flex-col ${dual ? 'md:col-span-2' : ''}`}>
    <div className="px-3 py-2 border-b border-line flex flex-wrap items-center gap-2 text-xs">
      <span className="text-slate-300 flex-1 min-w-[8rem]">{label} — {ids.length}</span>
      <button className={`px-2 py-1 rounded ${dual ? 'bg-accent text-white' : 'bg-bg-4 text-slate-300'}`} onClick={() => setDual(!dual)}>{t('Deux listes')}</button>
      {!dual && <button className={`px-2 py-1 rounded ${byCat ? 'bg-accent text-white' : 'bg-bg-4 text-slate-300'}`} onClick={() => setByCat(!byCat)}>{t('Par catégorie')}</button>}
      {!dual && byCat && <button className="px-2 py-1 rounded bg-bg-4 text-slate-300" title={t('Rend chaque catégorie contiguë (ordre des chaînes conservé)')} onClick={regroup}>{t('Regrouper')}</button>}
      <button className="btn-icon !p-1" title={t('Trier A→Z')} onClick={sortAZ}><ArrowDownAZ size={14} /></button>
    </div>
    {dual && <div className="p-2"><DualOrder ids={ids} rows={rows} onChange={onChange} /></div>}
    {!dual && !byCat && <input className="w-full bg-transparent px-3 py-1.5 text-xs border-b border-line focus:outline-none" placeholder={t('Filtrer… (le glisser-déposer est désactivé pendant un filtre)')} value={q} onChange={(e) => setQ(e.target.value)} />}
    <div className={`max-h-[60vh] md:max-h-72 overflow-y-auto p-1 text-sm ${dual ? 'hidden' : ''}`}>
      {ids.length === 0 && <div className="text-xs text-slate-500 px-2 py-2">{t('Aucun élément — sélectionnez à gauche.')}</div>}
      {byCat && groups.map((g, gi) => { const isOpen = open[g.name] !== false; return <div key={g.name} className="mb-1 border border-line/60 rounded-md">
        <div className="flex items-center gap-1 px-2 py-1.5 bg-bg-2/60 rounded-t-md">
          <button className="flex-1 text-left text-xs font-semibold text-slate-200 truncate" onClick={() => setOpen({ ...open, [g.name]: !isOpen })}>{isOpen ? '▾' : '▸'} {g.name} <span className="text-slate-500 font-normal">({g.ids.length})</span></button>
          <button className="btn-icon !p-1" title={t('Catégorie tout en haut')} onClick={() => moveGroupTo(gi, 0)}><ChevronsUp size={14} /></button>
          <button className="btn-icon !p-1" title={t('Monter la catégorie')} onClick={() => moveGroup(gi, -1)}><ArrowUp size={14} /></button>
          <button className="btn-icon !p-1" title={t('Descendre la catégorie')} onClick={() => moveGroup(gi, 1)}><ArrowDown size={14} /></button>
          <button className="btn-icon !p-1" title={t('Catégorie tout en bas')} onClick={() => moveGroupTo(gi, groups.length - 1)}><ChevronsDown size={14} /></button>
          <button className="btn-icon !p-1" title={t('Trier A→Z dans la catégorie')} onClick={() => sortGroup(gi)}><ArrowDownAZ size={14} /></button>
        </div>
        {isOpen && <div className="p-1">{g.ids.map((id, i) => <Row key={id} id={id} i={i} up={() => moveInGroup(gi, i, -1)} down={() => moveInGroup(gi, i, 1)} />)}</div>}
      </div>; })}
      {!byCat && ids.map((id, i) => { const r = byId.get(String(id)); if (q && !(r?.name || '').toLowerCase().includes(q.toLowerCase())) return null; return (
        <div key={id} draggable={!q} onDragStart={() => setDrag(i)} onDragOver={(e) => { e.preventDefault(); }} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }} className={drag === i ? 'opacity-50' : ''}>
          <Row id={id} i={i} up={() => move(i, i - 1)} down={() => move(i, i + 1)} top={() => move(i, 0)} bottom={() => move(i, ids.length - 1)} />
        </div>); })}
    </div>
  </div>;
}

export function Packages() {
  const table = useTable('/packages');
  const [edit, setEdit] = useState(null); const [bouquets, setBouquets] = useState([]);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  useEffect(() => { get('/bouquets/available/list').then(setBouquets); }, []);
  const save = async () => { try { const b = { ...edit, duration_days: Number(edit.duration_days), max_connections: Number(edit.max_connections), credits_cost: Number(edit.credits_cost), bouquet_ids: edit.bouquet_ids.map(Number) }; if (edit.id) await put(`/packages/${edit.id}`, b); else await post('/packages', b); setEdit(null); table.reload(); } catch (e) { toast.error(e); } };
  const columns = [
    { key: 'name', label: t('Package'), render: (r) => <span className="font-medium">{r.name}{r.is_trial && <Badge color="yellow">essai</Badge>}</span> },
    { key: 'duration_days', label: t('Durée'), render: (r) => `${r.duration_days} jours` },
    { key: 'max_connections', label: t('Connexions') },
    { key: 'credits_cost', label: t('Coût'), render: (r) => <Badge color="yellow">{r.credits_cost} {t('crédit(s)')}</Badge> },
    { key: 'bouquet_ids', label: t('Bouquets'), render: (r) => r.bouquet_ids.map((id) => bouquets.find((b) => b.id === id)?.name || id).join(', ') || '—' },
    { key: 'enabled', label: t('Actif'), render: (r) => <Badge color={r.enabled ? 'green' : 'gray'}>{r.enabled ? 'oui' : 'non'}</Badge> },
  ];
  return <div>
    <PageHeader title={t('Packages')} sub={t('Offres vendues par les revendeurs : durée, connexions, bouquets, coût en crédits')}><button className="btn-primary" onClick={() => setEdit({ name: '', duration_days: 30, max_connections: 1, credits_cost: 1, bouquet_ids: [], is_trial: false, enabled: true })}><Plus size={16} />{t('Nouveau package')}</button></PageHeader>
    <DataTable table={table} columns={columns} actions={(r) => <><button className="btn-icon" onClick={() => setEdit(r)}><Pencil size={16} /></button><button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', r.name))) { await del(`/packages/${r.id}`); table.reload(); } }}><Trash2 size={16} /></button></>} />
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier le package') : t('Nouveau package')} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="grid sm:grid-cols-3 gap-4">
        <Field label="Nom" className="sm:col-span-3"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label={t('Durée (jours)')}><Input type="number" value={edit.duration_days} onChange={(e) => setEdit({ ...edit, duration_days: e.target.value })} /></Field>
        <Field label={t('Connexions max')}><Input type="number" value={edit.max_connections} onChange={(e) => setEdit({ ...edit, max_connections: e.target.value })} /></Field>
        <Field label={t('Coût (crédits)')}><Input type="number" step="0.5" value={edit.credits_cost} onChange={(e) => setEdit({ ...edit, credits_cost: e.target.value })} /></Field>
        <Field label={t('Bouquets inclus')} className="sm:col-span-3"><MultiSelect options={bouquets.map((b) => ({ value: b.id, label: b.name }))} value={edit.bouquet_ids} onChange={(v) => setEdit({ ...edit, bouquet_ids: v })} /></Field>
        <div className="sm:col-span-3 flex gap-6"><Toggle checked={!!edit.is_trial} onChange={(v) => setEdit({ ...edit, is_trial: v })} label={t('Essai gratuit')} /><Toggle checked={edit.enabled !== false} onChange={(v) => setEdit({ ...edit, enabled: v })} label={t('Actif')} /></div>
      </div>}
    </Modal>
  </div>;
}
