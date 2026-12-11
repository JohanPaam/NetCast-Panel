import { t } from '../lib/i18n.js';
import { useUrlParam } from '../lib/urlParam.js';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Download, Wand2, Link2 } from 'lucide-react';
import { get, post, put, del, fmtDate } from '../lib/api.js';
import { useTable, DataTable } from '../components/DataTable.jsx';
import { Modal, Field, Input, Toggle, Badge, PageHeader, useToast, useConfirm, StatCard, Empty, Tabs } from '../components/ui.jsx';
import EpgGrid from './EpgGrid.jsx';
import { LayoutGrid } from 'lucide-react';

export default function Epg() {
  const table = useTable('/epg');
  const [edit, setEdit] = useState(null); const [stats, setStats] = useState(null); const [mapOpen, setMapOpen] = useState(false);
  const [tab, setTab] = useState('grid'); const [cats, setCats] = useState([]);
  useUrlParam('tab', setTab, 'grid');
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const loadStats = () => get('/epg/stats').then(setStats).catch(() => {});
  useEffect(() => { loadStats(); get('/categories?limit=1000&f_type=live').then((r) => setCats(r.rows || [])).catch(() => {}); }, []);
  const save = async () => { try { const b = { name: edit.name, url: edit.url, enabled: edit.enabled !== false, refresh_hours: Number(edit.refresh_hours) || 12 }; if (edit.id) await put(`/epg/${edit.id}`, b); else await post('/epg', b); setEdit(null); table.reload(); } catch (e) { toast.error(e); } };
  const imp = async (r) => { await post(`/epg/${r.id}/import`); toast.info(t('Import de "{0}" lancé en arrière-plan', r.name)); setTimeout(() => { table.reload(); loadStats(); }, 5000); };
  const automap = async (overwrite) => { try { const r = await post('/epg/automap', { overwrite }); toast.success(`${r.mapped}/${r.total} chaînes mappées`); loadStats(); } catch (e) { toast.error(e); } };
  const columns = [
    { key: 'name', label: t('Source'), render: (r) => <div><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500 truncate max-w-md">{r.url}</div></div> },
    { key: 'enabled', label: t('Actif'), render: (r) => <Badge color={r.enabled ? 'green' : 'gray'}>{r.enabled ? 'oui' : 'non'}</Badge> },
    { key: 'refresh_hours', label: t('Rafraîchissement'), render: (r) => `${r.refresh_hours} h` },
    { key: 'last_fetch_at', label: t('Dernier import'), render: (r) => <div className="text-xs"><div>{fmtDate(r.last_fetch_at)}</div><div className={r.last_status?.startsWith('error') ? 'text-red-400' : 'text-slate-500'}>{r.last_status || '—'}</div></div> },
    { key: 'channels_count', label: t('Chaînes'), render: (r) => <span className="font-mono">{r.channels_count}</span> },
    { key: 'programmes_count', label: t('Programmes'), render: (r) => <span className="font-mono">{r.programmes_count}</span> },
  ];
  return <div>
    <PageHeader title={t('EPG (XMLTV)')} sub={t('Sources multiples, import planifié et mapping automatique avec les chaînes')}>
      <button className="btn-secondary" onClick={() => setMapOpen(true)}><Link2 size={16} />{t('Mapping manuel')}</button>
      <button className="btn-secondary" onClick={() => automap(false)}><Wand2 size={16} />{t('Auto-mapping')}</button>
      <button className="btn-primary" onClick={() => setEdit({ name: '', url: '', enabled: true, refresh_hours: 12 })}><Plus size={16} />{t('Source XMLTV')}</button>
    </PageHeader>
    <Tabs value={tab} onChange={setTab} tabs={[{ value: 'grid', label: t('Grille des programmes') }, { value: 'sources', label: t('Sources XMLTV') }]} />
    {tab === 'grid' && <div className="mt-3"><EpgGrid categories={cats} /></div>}
    {tab === 'sources' && <>
    {stats && <div className="grid grid-cols-3 gap-3 mb-4 mt-3"><StatCard label={t('Chaînes mappées')} value={stats.mapped} color="text-emerald-400" /><StatCard label={t('Non mappées')} value={stats.unmapped} color="text-amber-400" /><StatCard label={t('Programmes en base')} value={stats.programmes} /></div>}
    <DataTable table={table} columns={columns} actions={(r) => <>
      <button className="btn-icon text-emerald-400" title={t('Importer maintenant')} onClick={() => imp(r)}><Download size={16} /></button>
      <button className="btn-icon" onClick={() => setEdit(r)}><Pencil size={16} /></button>
      <button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer la source "{0}" et ses programmes ?', r.name))) { await del(`/epg/${r.id}`); table.reload(); } }}><Trash2 size={16} /></button>
    </>} />
    </>}
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier la source') : t('Nouvelle source XMLTV')} size="sm" footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="space-y-4">
        <Field label="Nom"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label={t('URL (.xml ou .xml.gz, http(s):// ou file://)')}><Input value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} /></Field>
        <Field label={t('Rafraîchissement (heures)')}><Input type="number" value={edit.refresh_hours} onChange={(e) => setEdit({ ...edit, refresh_hours: e.target.value })} /></Field>
        <Toggle checked={edit.enabled !== false} onChange={(v) => setEdit({ ...edit, enabled: v })} label={t('Activée')} />
      </div>}
    </Modal>
    <ManualMap open={mapOpen} onClose={() => { setMapOpen(false); loadStats(); }} />
  </div>;
}

function ManualMap({ open, onClose }) {
  const [streams, setStreams] = useState([]); const [q, setQ] = useState(''); const [sel, setSel] = useState(null); const [chans, setChans] = useState([]); const [cq, setCq] = useState('');
  const toast = useToast();
  useEffect(() => { if (open) get('/streams?limit=1000').then((r) => setStreams(r.rows)); }, [open]);
  useEffect(() => { if (!open) return; const t = setTimeout(() => get(`/epg/channels?q=${encodeURIComponent(cq || sel?.name || '')}`).then(setChans), 300); return () => clearTimeout(t); }, [cq, sel, open]);
  const assign = async (c) => { await put(`/streams/${sel.id}`, { epg_channel_id: c.channel_id, epg_source_id: c.source_id }); toast.success(`${sel.name} → ${c.display_name}`); setStreams((s) => s.map((x) => (x.id === sel.id ? { ...x, epg_channel_id: c.channel_id } : x))); };
  const filtered = streams.filter((s) => !q || s.name.toLowerCase().includes(q.toLowerCase()));
  return <Modal open={open} onClose={onClose} title={t('Mapping manuel EPG')} size="xl">
    <div className="grid md:grid-cols-2 gap-4">
      <div><Input placeholder={t('Filtrer les chaînes…')} value={q} onChange={(e) => setQ(e.target.value)} className="mb-2" />
        <div className="max-h-96 overflow-y-auto divide-y divide-line/60 border border-line rounded-lg">{filtered.map((s) => <button key={s.id} onClick={() => { setSel(s); setCq(''); }} className={`w-full text-left px-3 py-2 text-sm flex justify-between gap-2 hover:bg-bg-3 ${sel?.id === s.id ? 'bg-accent-soft' : ''}`}><span className="truncate">{s.name}</span><span className={`text-xs shrink-0 ${s.epg_channel_id ? 'text-emerald-400' : 'text-amber-400'}`}>{s.epg_channel_id || t('non mappé')}</span></button>)}</div></div>
      <div><Input placeholder={sel ? t('Chaîne EPG pour « {0} »…', sel.name) : t('Sélectionnez une chaîne à gauche')} value={cq} onChange={(e) => setCq(e.target.value)} className="mb-2" disabled={!sel} />
        <div className="max-h-96 overflow-y-auto divide-y divide-line/60 border border-line rounded-lg">{sel && chans.map((c) => <button key={c.id} onClick={() => assign(c)} className="w-full text-left px-3 py-2 text-sm flex items-center gap-2 hover:bg-bg-3">{c.icon && <img src={c.icon} className="w-6 h-6 object-contain" alt="" />}<span className="truncate">{c.display_name}</span><span className="text-xs text-slate-500 ml-auto shrink-0">{c.channel_id} · {c.source_name}</span></button>)}{sel && !chans.length && <Empty text={t('Aucune chaîne EPG trouvée')} />}</div></div>
    </div>
  </Modal>;
}
