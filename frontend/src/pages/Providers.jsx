// Stream Providers : playlists M3U de partenaires / restreamers — liste des chaînes, tri par groupe, scan (ffprobe), import en streams
import { t } from '../lib/i18n.js';
import { useEffect, useMemo, useState } from 'react';
import { Plus, RefreshCw, Trash2, Pencil, Radar, Download, Search, Monitor, Video, Volume2, Gauge, CheckCircle2, AlertCircle, Link2, ChevronLeft, ChevronRight } from 'lucide-react';
import { get, post, put, del, fmtDate } from '../lib/api.js';
import { Modal, Field, Input, Textarea, Select, Toggle, MultiSelect, Badge, PageHeader, useToast, useConfirm, Empty } from '../components/ui.jsx';

const EMPTY = { name: '', url: '', user_agent: '', enabled: true, notes: '' };

export default function Providers() {
  const [providers, setProviders] = useState([]); const [cur, setCur] = useState(null); const [edit, setEdit] = useState(null);
  const [groups, setGroups] = useState([]); const [group, setGroup] = useState(''); const [status, setStatus] = useState(''); const [q, setQ] = useState(''); const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0, limit: 100 }); const [sel, setSel] = useState(new Set()); const [busy, setBusy] = useState(false); const [importOpen, setImportOpen] = useState(false);
  const [refs, setRefs] = useState({ categories: [], servers: [] });
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();

  const loadProviders = async () => { try { const r = await get('/providers'); setProviders(r); if (cur) setCur(r.find((p) => p.id === cur.id) || null); else if (r.length) setCur(r[0]); } catch (e) { toast.error(e); } };
  const loadChannels = async () => { if (!cur) return; try { const qs = new URLSearchParams({ q, group, status, page, limit: 100 }); setData(await get(`/providers/${cur.id}/channels?${qs}`)); } catch (e) { toast.error(e); } };
  const loadGroups = async () => { if (!cur) return; try { setGroups(await get(`/providers/${cur.id}/groups`)); } catch {} };
  useEffect(() => { loadProviders(); Promise.all([get('/categories?limit=5000&f_type=live'), get('/servers?limit=100')]).then(([c, s]) => setRefs({ categories: c.rows || c, servers: s.rows || s })).catch(() => {}); }, []);
  useEffect(() => { setPage(1); setSel(new Set()); setGroup(''); setStatus(''); loadGroups(); }, [cur?.id]);
  useEffect(() => { loadChannels(); }, [cur?.id, q, group, status, page]);
  // rafraîchit tant qu'un scan tourne
  useEffect(() => { if (!cur?.scan) return; const t = setInterval(() => { loadProviders(); loadChannels(); }, 3000); return () => clearInterval(t); }, [cur?.scan?.startedAt, cur?.id]);

  const save = async () => {
    try {
      if (edit.id) await put(`/providers/${edit.id}`, edit); else await post('/providers', edit);
      toast.success(edit.id ? t('Provider modifié') : t('Provider ajouté — téléchargement de la playlist en cours')); setEdit(null); setTimeout(loadProviders, 1500);
    } catch (e) { toast.error(e); }
  };
  const refresh = async (p) => { setBusy(true); try { const r = await post(`/providers/${p.id}/refresh`); toast.success(t('{0} chaînes ({1} nouvelles, {2} disparues)', r.total, r.added, r.removed)); await loadProviders(); await loadGroups(); await loadChannels(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const remove = async (p) => { if (!(await confirm(t('Supprimer le provider « {0} » et sa liste de chaînes ? Les streams déjà importés sont conservés.', p.name)))) return; await del(`/providers/${p.id}`); if (cur?.id === p.id) setCur(null); loadProviders(); };
  const scan = async (what) => { try { const r = await post(`/providers/${cur.id}/scan`, what); toast.info(t('Scan lancé : {0} chaîne(s), 4 en parallèle', r.total)); loadProviders(); } catch (e) { toast.error(e); } };
  const toggle = (id) => { const n = new Set(sel); n.has(id) ? n.delete(id) : n.add(id); setSel(n); };
  const allChecked = data.rows.length > 0 && data.rows.every((r) => sel.has(r.id));
  const pages = Math.max(1, Math.ceil(data.total / (data.limit || 100)));

  const Cell = ({ icon: Icon, v, ok, title }) => <td className="px-2 py-1 whitespace-nowrap" title={title}><span className={`inline-flex items-center gap-1 text-[11px] ${ok ? 'text-slate-200' : 'text-slate-600'}`}><Icon size={11} className={ok ? 'text-slate-400' : 'text-slate-700'} />{v}</span></td>;
  const Info = ({ c }) => {
    const st = c.probe;
    if (!st) return <td colSpan={5} className="px-2 py-1 text-center text-[11px] text-slate-600">{c.status === 'unknown' ? t('non scannée') : c.status}</td>;
    if (!st.ok) return <td colSpan={5} className="px-2 py-1 text-center"><Badge color="red">{(st.error || t('échec')).slice(0, 60)}</Badge></td>;
    const v = st.video || {}, a = st.audio || {}; const f = v.fps ? Math.round(v.fps) : null;
    return <>
      <Cell icon={Monitor} v={v.width ? `${v.width} x ${v.height}` : '—'} ok={!!v.width} title={st.quality || ''} />
      <Cell icon={Video} v={v.codec || '—'} ok={!!v.codec} title={v.profile || ''} />
      <Cell icon={Volume2} v={a.codec ? `${a.codec}${a.channels ? ` ${a.channels}ch` : ''}` : '—'} ok={!!a.codec} />
      <Cell icon={Gauge} v={f ? `${f} FPS${v.interlaced ? ' (i)' : ''}` : '—'} ok={!!f} title={v.interlaced ? t('Entrelacé') : ''} />
      <Cell icon={CheckCircle2} v={st.bitrate ? `${st.bitrate} kbps` : 'OK'} ok title={`${st.probe_ms || '?'} ms · ${c.probed_at ? fmtDate(c.probed_at) : ''}`} />
    </>;
  };

  return <div>
    {confirmDialog}
    <PageHeader title={t('Stream Providers')} sub={t('Playlists M3U de partenaires / restreamers : chaînes, groupes, scan et import en streams')}><button className="btn-primary" onClick={() => setEdit({ ...EMPTY })}><Plus size={16} />{t('Ajouter un provider')}</button></PageHeader>
    <div className="grid lg:grid-cols-[300px_1fr] gap-4">
      <div className="space-y-2">
        {!providers.length && <div className="card p-4"><Empty text={t('Aucun provider — ajoutez une URL M3U (ou get.php Xtream) d\'un partenaire.')} /></div>}
        {providers.map((p) => <div key={p.id} onClick={() => setCur(p)} className={`card p-3 cursor-pointer border ${cur?.id === p.id ? 'border-accent' : 'border-line hover:border-slate-500'}`}>
          <div className="flex items-center gap-2"><div className="font-semibold truncate">{p.name}</div>{!p.enabled && <Badge>{t('désactivé')}</Badge>}<span className="ml-auto flex gap-0.5">
            <button className="btn-icon !p-1" title={t('Actualiser la playlist')} disabled={busy} onClick={(e) => { e.stopPropagation(); refresh(p); }}><RefreshCw size={13} className={busy && cur?.id === p.id ? 'animate-spin' : ''} /></button>
            <button className="btn-icon !p-1" title={t('Modifier')} onClick={(e) => { e.stopPropagation(); setEdit({ ...EMPTY, ...p }); }}><Pencil size={13} /></button>
            <button className="btn-icon !p-1 text-red-400" title={t('Supprimer')} onClick={(e) => { e.stopPropagation(); remove(p); }}><Trash2 size={13} /></button></span></div>
          <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5">{p.url}</div>
          <div className="text-xs text-slate-400 mt-1 flex flex-wrap gap-x-3"><span>{p.channels} {t('chaînes')}</span><span className="text-emerald-400">{p.channels_ok} OK</span><span className="text-red-400">{p.channels_down} KO</span><span className="text-sky-300">{p.imported} {t('importées')}</span></div>
          {p.scan && <div className="text-[11px] text-amber-300 mt-1">{t('Scan :')} {p.scan.done}/{p.scan.total} ({p.scan.ok} OK, {p.scan.down} KO)</div>}
          {p.last_error ? <div className="text-[11px] text-red-400 mt-1 truncate" title={p.last_error}>{p.last_error}</div> : p.last_fetch_at && <div className="text-[11px] text-slate-600 mt-1">{t('actualisé')} {fmtDate(p.last_fetch_at)}</div>}
        </div>)}
      </div>
      <div className="card p-0 overflow-hidden min-h-[60vh]">
        {!cur ? <div className="p-8"><Empty text={t('Sélectionnez un provider.')} /></div> : <>
          <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
            <div className="relative"><Search size={14} className="absolute left-2.5 top-2.5 text-slate-500" /><Input className="!pl-8 !w-56" placeholder={t('Chaîne, tvg-id, URL…')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
            <Select className="!w-56" value={group} onChange={(e) => { setGroup(e.target.value); setPage(1); }} placeholder={t('Tous les groupes')} options={groups.map((g) => ({ value: g.name, label: `${g.name || t('(sans groupe)')} (${g.n})` }))} />
            <Select className="!w-40" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder={t('Tous statuts')} options={[{ value: 'ok', label: 'OK' }, { value: 'down', label: t('En échec') }, { value: 'unknown', label: t('Non scannées') }, { value: 'imported', label: t('Importées') }]} />
            <span className="text-xs text-slate-500">{data.total} {t('chaîne(s)')}</span>
            <span className="flex-1" />
            <button className="btn-secondary !py-1" onClick={() => scan(sel.size ? { ids: [...sel] } : group !== '' ? { group } : {})}><Radar size={14} />{sel.size ? t('Scanner {0} sélection', sel.size) : group !== '' ? t('Scanner ce groupe') : t('Scanner tout')}</button>
            <button className="btn-primary !py-1" disabled={!sel.size} onClick={() => setImportOpen(true)}><Download size={14} />{t('Importer')} {sel.size || ''} en streams</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg-2 text-slate-400 text-xs"><tr>
                <th className="px-2 py-2 w-8"><input type="checkbox" className="accent-indigo-500" checked={allChecked} onChange={() => { const n = new Set(sel); allChecked ? data.rows.forEach((r) => n.delete(r.id)) : data.rows.forEach((r) => n.add(r.id)); setSel(n); }} /></th>
                <th className="px-2 py-2 text-left">{t('Chaîne')}</th><th className="px-2 py-2 text-left">{t('Groupe')}</th><th className="px-2 py-2 text-left" colSpan={5}>{t('Analyse')}</th><th className="px-2 py-2 text-left">{t('Stream')}</th>
              </tr></thead>
              <tbody>
                {data.rows.map((c) => <tr key={c.id} className={`border-t border-line/50 ${sel.has(c.id) ? 'bg-accent/5' : ''}`}>
                  <td className="px-2 py-1"><input type="checkbox" className="accent-indigo-500" checked={sel.has(c.id)} onChange={() => toggle(c.id)} /></td>
                  <td className="px-2 py-1"><div className="flex items-center gap-2 min-w-[220px]">{c.logo ? <img src={c.logo} alt="" loading="lazy" className="w-8 h-6 object-contain bg-black/40 rounded" onError={(e) => (e.target.style.display = 'none')} /> : null}<div className="min-w-0"><div className="truncate max-w-[320px]" title={c.name}>{c.name}</div><div className="text-[10px] text-slate-600 font-mono truncate max-w-[320px]" title={c.url}>{c.tvg_id ? `${c.tvg_id} · ` : ''}{c.url}</div></div></div></td>
                  <td className="px-2 py-1 text-xs text-slate-400 whitespace-nowrap">{c.group_name || '—'}</td>
                  <Info c={c} />
                  <td className="px-2 py-1 text-xs whitespace-nowrap">{c.stream_id ? <span className="inline-flex items-center gap-1 text-sky-300"><Link2 size={11} />#{c.stream_id}</span> : <span className="text-slate-600">—</span>}</td>
                </tr>)}
                {!data.rows.length && <tr><td colSpan={9} className="p-8 text-center text-slate-500 text-sm">{t('Aucune chaîne')}{cur.last_error ? ` — ${cur.last_error}` : t(' (actualisez la playlist)')}</td></tr>}
              </tbody>
            </table>
          </div>
          {pages > 1 && <div className="flex items-center justify-end gap-2 p-2 border-t border-line text-xs text-slate-400"><button className="btn-icon" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /></button>page {page} / {pages}<button className="btn-icon" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={14} /></button></div>}
        </>}
      </div>
    </div>

    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier le provider') : t('Nouveau provider')} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="space-y-3">
        <Field label="Nom"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={t('Partenaire X')} /></Field>
        <Field label={t('URL de la playlist M3U')} hint="http://hote/get.php?username=…&password=…&type=m3u_plus&output=ts fonctionne aussi"><Input value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="http://…/playlist.m3u" /></Field>
        <Field label={t('User-Agent (optionnel)')} hint={t('Utilisé pour télécharger la playlist, scanner et lire les chaînes importées')}><Input value={edit.user_agent || ''} onChange={(e) => setEdit({ ...edit, user_agent: e.target.value })} placeholder={t('VLC/3.0.20 LibVLC/3.0.20')} /></Field>
        <Field label={t('Notes')}><Textarea rows={2} value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
        <Toggle checked={!!edit.enabled} onChange={(v) => setEdit({ ...edit, enabled: v })} label={t('Actif')} />
      </div>}
    </Modal>

    <ImportModal open={importOpen} provider={cur} ids={[...sel]} refs={refs} onClose={() => setImportOpen(false)} onDone={() => { setImportOpen(false); setSel(new Set()); loadProviders(); loadChannels(); }} />
  </div>;
}

function ImportModal({ open, provider, ids, refs, onClose, onDone }) {
  const [f, setF] = useState({ category_ids: [], server_ids: [], on_demand: true, category_from_group: true }); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => { if (open) setF({ category_ids: [], server_ids: [], on_demand: true, category_from_group: true }); }, [open]);
  const run = async () => { setBusy(true); try { const r = await post(`/providers/${provider.id}/import`, { ids, ...f }); toast.success(t('{0} stream(s) créé(s){1}', r.created, r.skipped ? `, ${r.skipped} déjà importé(s)` : '')); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <Modal open={open} onClose={onClose} title={t('Importer {0} chaîne(s) en streams', ids.length)} footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={run}><Download size={15} />{t('Importer')}</button></>}>
    <div className="space-y-3">
      <Toggle checked={!!f.category_from_group} onChange={(v) => setF({ ...f, category_from_group: v })} label={t('Créer / utiliser une catégorie par groupe de la playlist')} />
      <Field label={t('Catégories supplémentaires')}><MultiSelect options={(refs.categories || []).map((c) => ({ value: c.id, label: c.name }))} value={f.category_ids} onChange={(v) => setF({ ...f, category_ids: v })} /></Field>
      <Field label={t('Serveurs')} hint={t('Vide = n\'importe quel serveur (load balancing)')}><MultiSelect options={(refs.servers || []).map((s) => ({ value: s.id, label: `${s.name} (${s.type})` }))} value={f.server_ids} onChange={(v) => setF({ ...f, server_ids: v })} /></Field>
      <Field label={t('Mode')}><Select value={f.on_demand ? 'true' : 'false'} onChange={(e) => setF({ ...f, on_demand: e.target.value === 'true' })} options={[{ value: 'true', label: t('On-demand (démarre à la première lecture)') }, { value: 'false', label: t('Permanent') }]} /></Field>
      <p className="text-xs text-slate-500">{t('Chaque chaîne devient un stream en copie pure : source = URL du provider, logo et tvg-id (EPG) repris, User-Agent du provider. Les chaînes déjà importées sont ignorées.')}</p>
    </div>
  </Modal>;
}
