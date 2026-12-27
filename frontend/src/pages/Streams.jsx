import DualOrder from '../components/DualOrder.jsx';
import { t } from '../lib/i18n.js';
import { useUrlParam } from '../lib/urlParam.js';
import { streamServers } from '../lib/streamServers.js';
import { useEffect, useState, useRef, memo, useMemo, Fragment } from 'react';
import { createPortal } from 'react-dom';
import { Play, Square, RotateCw, Pencil, Trash2, Plus, Eye, Upload, Search, Copy, Activity, Video, Volume2, Gauge, Film, CheckCircle2, AlertCircle, Clock, Settings2, ScrollText, Radar, ListOrdered, GripVertical, ChevronsUp, ChevronsDown, ArrowUp, ArrowDown, Eraser, ChevronDown, X, Monitor, Server, EyeOff, Users, History, Tv } from 'lucide-react';
import { RecordingForm } from './Recordings.jsx';
import { get, post, put, del, fmtDuration, fmtBytes } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
const del_ = del;
import { useRealtime } from '../lib/ws.js';
import { useTable, DataTable } from '../components/DataTable.jsx';
import { CategoryQuickAdd } from './Categories.jsx';
import { Modal, Field, Input, Textarea, Select, Toggle, MultiSelect, StatusBadge, Badge, PageHeader, useToast, useConfirm, Tabs } from '../components/ui.jsx';

const EMPTY = { name: '', category_ids: [], bouquet_ids: [], sources: '', source_type: 'auto', logo: '', epg_channel_id: '', transcode_profile_id: '', custom_ffmpeg_args: '', on_demand: true, server_ids: [], server_modes: {}, enabled: true, tv_archive_duration: 0, user_agent: '', stream_order: 0, restart_on_edit: false };
const fps = (v) => { if (!v) return null; if (typeof v.fps === 'number') return v.fps; if (!v.fps) return null; const [a, b] = String(v.fps).split('/').map(Number); return b ? Math.round(a / b) : Math.round(a); };

export default function Streams({ radio = false }) {
  const { hasPerm } = useAuth(); // permissions granulaires : les boutons non autorisés sont masqués (le serveur les refuse de toute façon)
  // 3.25 — sous-droits : le serveur n'envoie pas ces informations ; ici on retire seulement les colonnes et filtres devenus vides
  const see = { clients: hasPerm('streams_view_clients'), state: hasPerm('streams_view_state'), sources: hasPerm('streams_view_sources'), servers: hasPerm('streams_view_servers'), tech: hasPerm('streams_view_tech'), bouquets: hasPerm('streams_view_bouquets') };
  const [filters, setFilters] = useState({});
  const table = useTable('/streams', { filters: { ...filters, f_is_radio: radio ? 'true' : 'false' } });
  const [reorder, setReorder] = useState(false);
  useUrlParam('reorder', (v) => setReorder(v === '1'));
  const [edit, setEdit] = useState(null);
  const [preview, setPreview] = useState(null); const [archiveOf, setArchiveOf] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false); const [srvOpen, setSrvOpen] = useState(false); const [clientsOf, setClientsOf] = useState(null); const [restartsOf, setRestartsOf] = useState(null);
  const [logOf, setLogOf] = useState(null);
  const [refs, setRefs] = useState({ categories: [], profiles: [], servers: [], bouquets: [], epgSources: [] });
  const [, tick] = useState(0);
  const toast = useToast();
  const [confirm, confirmDialog] = useConfirm();

  // chaque liste est chargée à part : un refus (droit absent) ne vide plus toutes les autres
  const loadRefs = () => Promise.all([get('/categories?limit=1000&f_type=live').catch(() => ({ rows: [] })), get('/profiles?limit=100').catch(() => ({ rows: [] })), get('/servers/live/status').catch(() => get('/servers?limit=100').then((r) => r.rows || [])).catch(() => []), get('/bouquets/available/list').catch(() => []), get('/epg?limit=100').catch(() => ({ rows: [] }))])
    .then(([c, p, s, b, e]) => setRefs({ categories: c.rows, profiles: p.rows, servers: s, bouquets: b, epgSources: e.rows })).catch(() => {});
  const [runMap, setRunMap] = useState({}); const [runDetails, setRunDetails] = useState({});
  const loadRunMap = () => { get('/streams/running/map').then(setRunMap).catch(() => {}); get('/streams/running/details').then(setRunDetails).catch(() => {}); };
  useEffect(() => { loadRefs(); loadRunMap(); const t = setInterval(() => { tick((x) => x + 1); loadRunMap(); }, 10000); return () => clearInterval(t); }, []);
  // mises à jour temps réel groupées (toutes les 2 s côté serveur)
  useRealtime((m) => {
    if (m.type !== 'streams') return;
    const byId = new Map(m.data.map((d) => [d.id, d]));
    table.setRows((rows) => { let changed = false; const next = rows.map((r) => { const u = byId.get(r.id); if (!u) return r; changed = true; return { ...r, ...u, codec_info: u.codec_info ? safeJson(u.codec_info) : r.codec_info }; }); return changed ? next : rows; });
    if (m.data.some((d) => d.status)) loadRunMap();
  });

  const srvName = (id) => refs.servers.find((x) => x.id === Number(id))?.name || `#${id}`;
  const act = async (id, action) => {
    try {
      const r = await post(`/streams/${id}/${action}`);
      if (!see.servers && (action === 'start' || action === 'restart')) toast.success(action === 'start' ? t('Démarrage demandé') : t('Redémarrage demandé'));
      else if (action === 'start') { const arr = (v) => (Array.isArray(v) ? v : []); const on = [...arr(r.started_on), ...arr(r.running)]; toast.success(on.length ? t('Démarré sur {0}', [...new Set(on)].map(srvName).join(', ')) : t('Aucun serveur cible — vérifiez l\'onglet Serveurs et les Logs')); }
      else if (action === 'restart') { const arr = (v) => (Array.isArray(v) ? v : []); const on = [...arr(r.started), ...arr(r.running)]; toast.success(on.length ? t('Redémarrage sur {0}', [...new Set(on)].map(srvName).join(', ')) : t('Aucun serveur n\'exécutait ce flux — démarrage demandé')); }
      else toast.success(`${action} OK`);
      setTimeout(() => { table.reload(); loadRunMap(); }, 2500);
    } catch (e) { toast.error(e); }
  };
  const remove = async (r) => { if (await confirm(t('Supprimer le stream "{0}" ?', r.name))) { await del(`/streams/${r.id}`); table.reload(); } };
  const bulk = async (ids, action) => {
    if (action === 'delete') { if (!(await confirm(t('Supprimer {0} stream(s) ?', ids.length)))) return; await post('/streams/bulk', { ids, action: 'delete' }); }
    else if (action === 'enable' || action === 'disable') await post('/streams/bulk-edit', { ids, set: { enabled: action === 'enable' } });
    else await post('/streams/bulk-action', { ids, action });
    toast.success(`${action} : ${ids.length} stream(s)`); table.setSelected(new Set()); setTimeout(table.reload, 800);
  };
  const openEdit = async (r) => { try { const full = await get(`/streams/${r.id}/full`); setEdit({ ...EMPTY, ...full, sources: (full.sources || []).join('\n'), transcode_profile_id: full.transcode_profile_id ?? '', epg_source_id: full.epg_source_id ?? '' }); } catch (e) { toast.error(e); } };

  const [hideClients, setHideClients] = useState(() => { try { return localStorage.getItem('streams:hideClients') === '1'; } catch { return false; } });
  const toggleHideClients = () => { const v = !hideClients; setHideClients(v); try { localStorage.setItem('streams:hideClients', v ? '1' : '0'); } catch {} };
  // État effectif : la présence Redis (un serveur, main ou edge, exécute le flux) prime sur la colonne « status » en base, qui est
  // globale et pouvait être écrasée à « arrêté » par un autre serveur arrêtant SA copie
  const eff = (r) => { const on = (runMap[String(r.id)] || []).length > 0; if (on) return r.status === 'starting' ? 'starting' : 'running'; return r.status === 'running' ? 'stopped' : r.status; };
  const columns = [
    { key: 'id', label: '#', width: 56, sortable: true, render: (r) => <span className="text-slate-500 font-mono text-[11px]">{r.id}</span> },
    { key: 'name', label: t('Chaîne'), sortable: true, render: (r) => <div className="flex items-center gap-3 min-w-[260px] py-0.5">
      <div className="w-24 h-14 rounded-lg bg-black/40 border border-line/60 flex items-center justify-center shrink-0 overflow-hidden p-1">{r.logo ? <img src={r.logo} alt="" loading="lazy" className="max-w-full max-h-full object-contain" onError={(e) => (e.target.style.display = 'none')} /> : <Film size={20} className="text-slate-600" />}</div>
      <div className="min-w-0">
        <div className="font-semibold text-[15px] truncate leading-tight flex items-center gap-1.5"><span className="truncate">{r.name}</span>{r.epg_channel_id && <NowPlaying id={r.id} />}</div>
        {see.bouquets && <div className="text-xs text-slate-500 truncate mt-0.5">{r.category_names?.length ? r.category_names.join(' · ') : t('Sans catégorie')}</div>}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-1 text-[10px] text-slate-500 whitespace-nowrap"><span className={`px-1.5 py-px rounded ${r.on_demand ? 'bg-sky-500/15 text-sky-300' : 'bg-violet-500/15 text-violet-300'}`}>{Object.keys(r.server_modes || {}).length ? t('par serveur') : r.on_demand ? 'on-demand' : 'permanent'}</span>{Number(r.tv_archive_hours) > 0 && <span className="px-1.5 py-px rounded bg-amber-500/15 text-amber-300 inline-flex items-center gap-0.5" title={t('Timeshift / catch-up activé : {0} h conservées', r.tv_archive_hours)}><History size={10} />{t('timeshift')} {Number(r.tv_archive_hours) >= 24 ? `${Math.round(Number(r.tv_archive_hours) / 24)} j` : `${r.tv_archive_hours} h`}</span>}{see.servers && <ServersCell r={r} servers={refs.servers} running={runMap[String(r.id)] || []} details={runDetails[String(r.id)]} />}{r.sources?.length > 1 && <span>src {(r.current_source_idx || 0) + 1}/{r.sources.length}</span>}{r.bouquet_ids?.length ? <span>{r.bouquet_ids.length} bouquet(s)</span> : null}</div>
      </div></div> },
    { key: 'status', label: t('État'), render: (r) => <UptimeBadge r={{ ...r, status: eff(r) }} details={see.servers ? runDetails[String(r.id)] : undefined} servers={refs.servers} /> },
    { key: 'info', label: t('Qualité'), render: (r) => <QualityCell r={r} /> },
    { key: 'clients', label: t('Clients'), sortable: true, className: 'text-center', render: (r) => <ClientsPill r={r} onClick={() => setClientsOf(r)} /> },
    { key: 'restarts_24h', label: t('Restarts'), className: 'text-center', render: (r) => <button type="button" onClick={(e) => { e.stopPropagation(); setRestartsOf(r); }} className={`badge font-mono ${r.restarts_24h > 5 ? 'bg-red-500/20 text-red-300 hover:bg-red-500/30' : r.restarts_24h > 0 ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30' : 'bg-bg-4 text-slate-500 hover:bg-bg-3'}`} title={t('{0} sur 24 h · {1} depuis le démarrage du service — cliquer pour l\'historique', r.restarts_24h ?? 0, r.restart_count)}>{r.restarts_24h ?? 0}</button> },
  ];

  return (
    <div>
      <PageHeader title={radio ? t('Radios') : t('Streams Live')} sub={radio ? t('Stations radio (flux audio) — diffusées aux applications dans les chaînes live') : t('Chaînes en direct, transcodage et supervision FFmpeg')}>
        {hasPerm('streams_bulk') && <button className="btn-secondary" title={t('Efface les erreurs mémorisées de tous les streams (last_error, compteur de redémarrages)')} onClick={async () => { if (await confirm(t('Effacer les erreurs de tous les streams ?'))) { await post('/streams/clear-errors', {}); toast.success(t('Erreurs effacées')); table.reload(); } }}><Eraser size={16} />{t('Effacer les erreurs')}</button>}
        {see.clients && <button className="btn-secondary" title={hideClients ? t('Afficher le nombre de clients par stream') : t('Masquer le nombre de clients par stream')} onClick={toggleHideClients}>{hideClients ? <Eye size={16} /> : <EyeOff size={16} />}{hideClients ? t('Clients masqués') : t('Masquer les clients')}</button>}
        {hasPerm('streams_bulk') && <button className="btn-secondary" onClick={() => setReorder(true)}><ListOrdered size={16} />{t('Ordre d\'affichage')}</button>}
        {hasPerm('streams_import') && <button className="btn-secondary" onClick={() => setImportOpen(true)}><Upload size={16} />{t('Import M3U')}</button>}
        {hasPerm('streams_create') && <button className="btn-primary" onClick={() => setEdit({ ...EMPTY, is_radio: radio })}><Plus size={16} />{radio ? t('Nouvelle radio') : t('Nouveau stream')}</button>}
      </PageHeader>
      <DataTable table={table} columns={columns.filter((c) => !(c.key === 'clients' && (hideClients || !see.clients)) && !(c.key === 'info' && !see.tech) && !(c.key === 'restarts_24h' && !see.state))} viewKey={radio ? 'radios' : 'streams'}
        cardRender={(r, { selected, toggle, actions }) => <div className="flex flex-col gap-2 min-w-0 overflow-hidden [&_.whitespace-nowrap]:whitespace-normal">
          <div className="flex items-start gap-3">
            {toggle && <input type="checkbox" className="accent-indigo-500 mt-1" checked={selected} onClick={(e) => e.stopPropagation()} onChange={toggle} />}
            <div className="w-16 h-10 rounded-lg bg-black/40 border border-line/60 flex items-center justify-center shrink-0 overflow-hidden p-1">{r.logo ? <img src={r.logo} alt="" loading="lazy" className="max-w-full max-h-full object-contain" /> : <Tv size={16} className="text-slate-600" />}</div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-[15px] leading-tight flex items-center gap-1.5"><span className="truncate">{r.name}</span><span className="text-slate-600 font-mono text-[10px] shrink-0">#{r.id}</span></div>
              {see.bouquets && <div className="text-xs text-slate-500 truncate mt-0.5">{r.category_names?.length ? r.category_names.join(' · ') : t('Sans catégorie')}</div>}
            </div>
          </div>
          <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5 text-xs min-w-0">
            <div className="min-w-0 max-w-full"><UptimeBadge r={{ ...r, status: eff(r) }} details={see.servers ? runDetails[String(r.id)] : undefined} servers={refs.servers} /></div>
            {see.tech && <div className="min-w-0 max-w-full break-words"><QualityCell r={r} /></div>}
            {r.sources?.length > 1 && <span className={`badge ${Number(r.current_source_idx) > 0 ? 'bg-amber-500/20 text-amber-300' : 'bg-bg-3 text-slate-300'}`} title={t('Source en cours d\'utilisation')}>{t('Source {0}/{1}', (Number(r.current_source_idx) || 0) + 1, r.sources.length)}</span>}
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-line/50">
            <div className="flex items-center gap-2 text-xs">
              {!hideClients && see.clients && <ClientsPill r={r} onClick={() => setClientsOf(r)} />}
              {see.state && <button type="button" onClick={(e) => { e.stopPropagation(); setRestartsOf(r); }} className={`badge font-mono ${r.restarts_24h > 5 ? 'bg-red-500/20 text-red-300' : 'bg-bg-3 text-slate-400'}`} title={t('Redémarrages 24 h')}>↻ {r.restarts_24h ?? 0}</button>}
            </div>
            <div className="flex flex-wrap justify-end gap-0.5 min-w-0" onClick={(e) => e.stopPropagation()}>{actions}</div>
          </div>
        </div>}
        toolbar={<>
          <Select className="!w-40" value={filters.f_status || ''} onChange={(e) => setFilters({ ...filters, f_status: e.target.value })} placeholder={t('Tous les états')} options={[{ value: 'running', label: t('En ligne') }, { value: 'stopped', label: t('Arrêtés') }, { value: 'error', label: t('En erreur') }, { value: 'starting', label: t('Démarrage') }]} />
          {see.bouquets && <Select className="!w-44" value={filters.f_category_id || ''} onChange={(e) => setFilters({ ...filters, f_category_id: e.target.value })} placeholder={t('Toutes catégories')} options={refs.categories.map((c) => ({ value: c.id, label: c.name }))} />}
          {see.bouquets && <Select className="!w-44" value={filters.f_bouquet || ''} onChange={(e) => setFilters({ ...filters, f_bouquet: e.target.value })} placeholder={t('Tous bouquets')} options={[{ value: 'none', label: t('— Dans aucun bouquet —') }, ...refs.bouquets.map((b) => ({ value: b.id, label: b.name }))]} />}
          {see.servers && <Select className="!w-44" value={filters.f_server || ''} onChange={(e) => setFilters({ ...filters, f_server: e.target.value })} placeholder={t('Tous serveurs')} options={[{ value: 'any', label: t('Sans serveur imposé') }, ...refs.servers.map((s) => ({ value: s.id, label: `${s.name} (${s.type})` }))]} />}
          {see.servers && <Select className="!w-36" value={filters.f_mode || ''} onChange={(e) => setFilters({ ...filters, f_mode: e.target.value })} placeholder={t('Direct + relais')} options={[{ value: 'direct', label: t('Source directe') }, { value: 'relay', label: t('Relais') }]} />}
        </>}
        bulk={[{ perm: 'streams_start_stop', label: t('Démarrer'), onClick: (ids) => bulk(ids, 'start') }, { perm: 'streams_start_stop', label: t('Arrêter'), onClick: (ids) => bulk(ids, 'stop') }, { perm: 'streams_restart', label: t('Redémarrer'), onClick: (ids) => bulk(ids, 'restart') }, { perm: 'streams_bulk', label: t('✎ Modifier…'), onClick: () => setBulkOpen(true) }, { perm: 'streams_bulk', label: t('⇄ Serveurs…'), onClick: () => setSrvOpen(true) }, { perm: 'streams_bulk', label: t('Effacer erreurs'), onClick: async (ids) => { await post('/streams/clear-errors', { ids }); toast.success(t('Erreurs effacées')); table.setSelected(new Set()); table.reload(); } }, { perm: 'streams_tools', label: t('Scanner sources'), onClick: async (ids) => { await post('/streams/bulk-scan', { ids }); toast.info(t('Scan de {0} stream(s) lancé en arrière-plan', ids.length)); } }, { perm: 'streams_bulk', label: t('Activer'), onClick: (ids) => bulk(ids, 'enable') }, { perm: 'streams_bulk', label: t('Désactiver'), onClick: (ids) => bulk(ids, 'disable') }, { perm: 'streams_delete', label: t('Supprimer'), danger: true, onClick: (ids) => bulk(ids, 'delete') }].filter((b) => hasPerm(b.perm))}
        actions={(r) => <>
          {hasPerm('streams_tools') && <button className="btn-icon" title={t('Aperçu')} onClick={() => setPreview(r)}><Eye size={16} /></button>}
          {hasPerm('streams_archive') && hasPerm('streams_view_archive') && Number(r.tv_archive_hours) > 0 && <button className="btn-icon text-amber-300" title={t('Enregistrements catch-up')} onClick={() => setArchiveOf(r)}><History size={16} /></button>}
          {hasPerm('streams_start_stop') && (eff(r) === 'running' || eff(r) === 'starting' ? <button className="btn-icon text-red-400" title={t('Arrêter')} onClick={() => act(r.id, 'stop')}><Square size={16} /></button> : <button className="btn-icon text-emerald-400" title={t('Démarrer')} onClick={() => act(r.id, 'start')}><Play size={16} /></button>)}
          {hasPerm('streams_restart') && <button className="btn-icon" title={t('Redémarrer')} onClick={() => act(r.id, 'restart')}><RotateCw size={16} /></button>}
          {hasPerm('streams_edit') && (r.last_error || r.status === 'error' || r.status === 'no_source' || r.restarts_24h > 0) && <button className="btn-icon text-amber-400" title={t('Effacer l\'erreur et les compteurs de ce stream')} onClick={async () => { await post(`/streams/${r.id}/clear-errors`); toast.success(t('Erreur effacée')); table.reload(); }}><Eraser size={16} /></button>}
          {hasPerm('streams_logs') && see.sources && <button className="btn-icon" title={t('Log FFmpeg')} onClick={() => setLogOf(r)}><ScrollText size={16} /></button>}
          {hasPerm('streams_edit', 'streams_sources') && <button className="btn-icon" title={hasPerm('streams_edit') ? t('Modifier') : t('Modifier les sources')} onClick={() => openEdit(r)}><Pencil size={16} /></button>}
          {hasPerm('streams_delete') && <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => remove(r)}><Trash2 size={16} /></button>}
        </>} />
      <LogModal stream={logOf} onClose={() => setLogOf(null)} />
      {confirmDialog}
      <ReorderModal open={reorder} onClose={() => { setReorder(false); table.reload(); }} categories={refs.categories} radio={radio} />
      <StreamForm data={edit} refs={refs} onRefsChanged={loadRefs} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); table.reload(); }} />
      <PreviewModal stream={preview} onClose={() => setPreview(null)} />
      <ArchiveModal stream={archiveOf} onClose={() => setArchiveOf(null)} />
      <ImportM3uModal open={importOpen} refs={refs} onClose={() => setImportOpen(false)} onDone={() => { setImportOpen(false); table.reload(); }} />
      <ClientsModal stream={clientsOf} onClose={() => setClientsOf(null)} />
      <RestartsModal stream={restartsOf} onClose={() => setRestartsOf(null)} />
      <BulkServersModal open={srvOpen} ids={[...table.selected]} refs={refs} onClose={() => setSrvOpen(false)} onDone={() => { setSrvOpen(false); table.setSelected(new Set()); setTimeout(() => { table.reload(); loadRunMap(); }, 2500); }} />
      <BulkEditModal open={bulkOpen} ids={[...table.selected]} refs={refs} onClose={() => setBulkOpen(false)} onDone={() => { setBulkOpen(false); table.setSelected(new Set()); table.reload(); }} />
    </div>
  );
}

/** Serveurs du flux : cibles (diffusent aux clients) avec point vert si en cours, origine du flux (source ou relais), maîtres de relais en interne.
 *  Au plus 2 serveurs dans la ligne, puis « +N » qui ouvre la liste complète (la ligne ne s'élargit plus avec le nombre de serveurs). */
function ServersCell({ r, servers, running, details }) {
  const [open, setOpen] = useState(null); // { x, y, w } position du détail (portal, position fixe : jamais rogné par le tableau)
  const btnRef = useRef();
  useEffect(() => { if (!open) return; const close = () => setOpen(null); const onScroll = (e) => { if (!e.target.closest?.('[data-servers-pop]')) close(); }; const onDoc = (e) => { if (!e.target.closest?.('[data-servers-pop]') && e.target !== btnRef.current) close(); }; window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', close); document.addEventListener('mousedown', onDoc); return () => { window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', close); document.removeEventListener('mousedown', onDoc); }; }, [open]);
  const main = servers.find((x) => x.type === 'main');
  const name = (id) => servers.find((x) => x.id === Number(id))?.name || `#${id}`;
  const Dot = ({ id }) => <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${running.includes(id) ? 'bg-emerald-400' : 'bg-slate-600'}`} title={running.includes(id) ? 'en cours' : t('arrêté')} />;
  // chaîne « source → relais → serveur qui diffuse » : ex. main → edge-1
  // serveurs supprimés ou non sélectionnés : jamais affichés (sauf s'ils diffusent réellement le flux)
  const { list, extra: relayIds } = streamServers(r, servers.map((x) => x.id), running, main?.id);
  const items = list.map(({ id, m, mode }) => (
    <span key={id} className={`inline-flex items-center gap-1 rounded px-1.5 py-px ${mode === 'on_demand' ? 'bg-sky-500/10' : mode === 'active' ? 'bg-violet-500/10' : 'bg-bg-4/60'}`} title={(m ? t('{0} diffuse aux clients, flux récupéré depuis {1} (relais interne)', name(id), name(m)) : t('{0} diffuse aux clients, flux pris directement à la source', name(id))) + (mode ? ` — ${mode === 'active' ? t('actif (permanent) sur ce serveur') : t('on-demand sur ce serveur')}` : '')}>
      {m ? <><Dot id={m} /><span>{name(m)}</span><span className="text-slate-500">→</span></> : null}<Dot id={id} /><span className="text-slate-300">{name(id)}</span>{mode && <span className={`text-[9px] uppercase ${mode === 'active' ? 'text-violet-300' : 'text-sky-300'}`}>{mode === 'active' ? 'A' : 'OD'}</span>}
    </span>));
  const relayOnly = relayIds.map((id) => <span key={`m${id}`} className="text-slate-600" title={t('{0} fait tourner le flux uniquement pour alimenter un relais (pas de clients)', name(id))}>{name(id)} (relais)</span>);
  const all = [...items, ...relayOnly];
  if (all.length <= 2) return <>{all}</>;
  const toggle = (e) => { e.stopPropagation(); if (open) return setOpen(null); const b = e.currentTarget.getBoundingClientRect(); const w = Math.min(360, window.innerWidth - 16); setOpen({ w, x: Math.max(8, Math.min(b.left, window.innerWidth - w - 8)), y: Math.min(b.bottom + 6, Math.max(8, window.innerHeight - 328)) }); };
  const viewers = (id) => { const n = (details || []).find((d) => d.server_id === id)?.clients; return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${(n || 0) > 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-bg-4 text-slate-500'}`}><Users size={11} />{n ?? '—'}</span>; };
  const state = (id, mode) => <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs"><Dot id={id} />{running.includes(id) ? t('en cours') : t('arrêté')}{mode && <span className={`text-[9px] uppercase ${mode === 'active' ? 'text-violet-300' : 'text-sky-300'}`}>{mode === 'active' ? 'A' : 'OD'}</span>}</span>;
  return <>{all.slice(0, 2)}
    <button ref={btnRef} type="button" className="badge bg-bg-4 text-slate-300 font-mono hover:bg-bg-3" title={t('Diffusé par {0} serveurs : cliquez pour le détail', all.length)} onClick={toggle}>+{all.length - 2}</button>
    {open && createPortal(<div data-servers-pop style={{ position: 'fixed', left: open.x, top: open.y, width: open.w, maxHeight: 320 }} className="z-[100] overflow-y-auto rounded-xl border border-line bg-bg-2 shadow-2xl p-3 text-sm whitespace-normal" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between mb-2"><div className="text-[11px] uppercase tracking-wide text-slate-500">{t('Serveurs')} ({all.length})</div><button className="btn-icon !p-0.5" onClick={() => setOpen(null)}><X size={14} /></button></div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 gap-y-1 items-center">
        <div className="text-[11px] text-slate-500">{t('Serveur')}</div><div className="text-[11px] text-slate-500">{t('État')}</div><div className="text-[11px] text-slate-500 text-right">{t('Spectateurs')}</div>
        {list.map(({ id, m, mode }) => <Fragment key={id}>
          <div className="min-w-0 py-1 border-t border-line/50"><div className="font-medium truncate">{name(id)}</div>{m ? <div className="text-[11px] text-slate-500 truncate" title={t('Relais interne : {0} récupère le flux depuis {1}', name(id), name(m))}>{name(m)} → {name(id)}</div> : <div className="text-[11px] text-slate-500">{t('source directe')}</div>}</div>
          <div className="py-1 border-t border-line/50">{state(id, mode)}</div>
          <div className="py-1 border-t border-line/50 text-right">{viewers(id)}</div>
        </Fragment>)}
        {relayIds.map((id) => <Fragment key={`m${id}`}>
          <div className="min-w-0 py-1 border-t border-line/50"><div className="font-medium truncate" title={t('{0} fait tourner le flux uniquement pour alimenter un relais (pas de clients)', name(id))}>{name(id)} (relais)</div></div>
          <div className="py-1 border-t border-line/50">{state(id)}</div>
          <div className="py-1 border-t border-line/50 text-right">{viewers(id)}</div>
        </Fragment>)}
      </div>
    </div>, document.body)}
  </>;
}

const MODE_ZONES = [
  { key: 'active', label: () => t('Actif (permanent)'), short: () => t('Actif'), hint: () => t('Le flux tourne en continu sur ces serveurs et leur est diffusé même sans spectateur.'), cls: 'border-violet-500/50 bg-violet-500/5', chip: 'bg-violet-500/15 border-violet-500/40', dot: 'bg-violet-400' },
  { key: 'on_demand', label: () => t('On-demand'), short: () => t('On-demand'), hint: () => t('Démarré sur ces serveurs au premier spectateur, arrêté après inactivité.'), cls: 'border-sky-500/50 bg-sky-500/5', chip: 'bg-sky-500/15 border-sky-500/40', dot: 'bg-sky-400' },
  { key: 'off', label: () => t('Non diffusé'), short: () => t('Non diffusé'), hint: () => t('Ces serveurs ne diffusent pas ce flux aux clients (ils peuvent encore servir de relais interne).'), cls: 'border-line bg-bg-3', chip: 'bg-bg-4 border-line', dot: 'bg-slate-600' },
];
/** Onglet Serveurs : glisser chaque serveur dans une zone Actif / On-demand / Non diffusé (clic = passe à la zone suivante). Stocké dans f.server_modes. */
export function ServerModesEditor({ f, setF, servers }) {
  const [over, setOver] = useState(null);
  const [drag, setDrag] = useState(null);
  // modes courants ; configuration héritée (server_ids seuls) convertie à l'ouverture selon le mode global on_demand
  const modes = useMemo(() => {
    const m = { ...(f.server_modes || {}) };
    if (!Object.keys(m).length && !f._modesTouched) {
      const ids = (f.server_ids || []).map(Number);
      const main = servers.find((x) => x.type === 'main');
      for (const id of (ids.length ? ids : (main ? [main.id] : []))) m[String(id)] = f.on_demand ? 'on_demand' : 'active';
    }
    return m;
  }, [f.server_modes, f.server_ids, f.on_demand, f._modesTouched, servers]);
  const setMode = (id, mode) => {
    const next = { ...modes }; if (mode === 'off') delete next[String(id)]; else next[String(id)] = mode;
    setF({ ...f, _modesTouched: true, server_modes: next, server_ids: Object.keys(next).map(Number) });
  };
  const modeOf = (id) => modes[String(id)] || 'off';
  const next = { active: 'on_demand', on_demand: 'off', off: 'active' };
  const onDrop = (zone) => (e) => { e.preventDefault(); const id = Number(e.dataTransfer.getData('text/plain') || drag); setOver(null); setDrag(null); if (id) setMode(id, zone); };
  const Chip = ({ x, zone }) => { const running = (f.running_servers || []).includes(x.id); const relay = f.relay_map?.[String(x.id)] || ''; return (
    <div draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(x.id)); e.dataTransfer.effectAllowed = 'move'; setDrag(x.id); }} onDragEnd={() => { setDrag(null); setOver(null); }}
      className={`inline-flex flex-col gap-1 rounded-lg border px-2.5 py-1.5 text-sm cursor-grab active:cursor-grabbing select-none ${zone.chip} ${drag === x.id ? 'opacity-40' : ''}`} title={t('Glissez vers une autre zone, ou cliquez pour changer de mode')}>
      <div className="flex items-center gap-2" onClick={() => setMode(x.id, next[modeOf(x.id)])}>
        <GripVertical size={12} className="opacity-50" /><span className={`w-1.5 h-1.5 rounded-full ${running ? 'bg-emerald-400' : zone.dot}`} title={running ? t('en cours') : ''} /><span className="font-medium">{x.name}</span><Badge color={x.type === 'main' ? 'purple' : 'blue'}>{x.type}</Badge>{!(x.online || x.live) && <Badge color="gray">{t('Offline')}</Badge>}{x.live && <span className="text-[10px] opacity-70">{x.live.clients} cl. · CPU {x.live.cpu}%</span>}
      </div>
      <div className="flex rounded-md overflow-hidden border border-line text-[11px]" onClick={(e) => e.stopPropagation()} title={t('Mode de ce serveur (tactile : touchez le mode voulu)')}>
        {MODE_ZONES.map((z) => <button key={z.key} type="button" onClick={() => setMode(x.id, z.key)} className={`flex-1 px-2 py-1 ${zone.key === z.key ? 'bg-accent text-white' : 'bg-bg-3 text-slate-400 hover:text-slate-200'}`}>{z.short()}</button>)}
      </div>
      {zone.key !== 'off' && <div className="flex items-center gap-1.5 text-xs opacity-90" onClick={(e) => e.stopPropagation()}><span className="opacity-70">{t('source :')}</span>
        <Select className="!w-56 !py-0.5 !text-xs" value={relay} onChange={(e) => { const rm = { ...(f.relay_map || {}) }; if (e.target.value) rm[String(x.id)] = Number(e.target.value); else delete rm[String(x.id)]; setF({ ...f, relay_map: rm }); }} options={[{ value: '', label: t('directement à la source') }, ...servers.filter((y) => y.id !== x.id).map((y) => ({ value: y.id, label: t('depuis {0} (relais interne)', y.name) }))]} /></div>}
    </div>); };
  return <div className="space-y-3">
    <p className="text-xs text-slate-500">{t('Glissez chaque serveur dans la zone voulue (ou touchez le mode sur sa puce, pratique sur mobile) : Actif = le flux tourne en permanence sur ce serveur, On-demand = démarré au premier spectateur, Non diffusé = ce serveur ne sert pas ce flux. Les lecteurs sont répartis entre les serveurs Actif et On-demand (load balancing). Pour chaque serveur diffuseur, choisissez d\'où il récupère le flux (source ou relais interne depuis un autre serveur).')}</p>
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
      {MODE_ZONES.map((z) => { const list = servers.filter((x) => modeOf(x.id) === z.key); return (
        <div key={z.key} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== z.key) setOver(z.key); }} onDragLeave={() => setOver(null)} onDrop={onDrop(z.key)}
          className={`rounded-xl border-2 border-dashed p-3 min-h-[140px] transition-colors ${z.cls} ${over === z.key ? 'ring-2 ring-indigo-400/70' : ''}`}>
          <div className="flex items-center justify-between mb-1"><div className="text-xs uppercase tracking-wide font-semibold">{z.label()}</div><span className="text-[10px] text-slate-500">{list.length}</span></div>
          <div className="text-[11px] text-slate-500 mb-2">{z.hint()}</div>
          <div className="flex flex-wrap gap-2">{list.length === 0 && <div className="text-xs text-slate-600 italic">{t('Déposez un serveur ici')}</div>}{list.map((x) => <Chip key={x.id} x={x} zone={z} />)}</div>
        </div>); })}
    </div>
    {!servers.some((x) => modeOf(x.id) !== 'off') && <p className="text-xs text-amber-300">{t('Aucun serveur sélectionné : à l\'enregistrement, le flux reviendra au réglage global (serveur main, mode On-demand / Permanent de l\'onglet Détails).')}</p>}
  </div>;
}
/** Résolution · débit · codecs · fps sur deux lignes discrètes */
const QualityCell = memo(function QualityCell({ r }) {
  const v = r.codec_info?.video, a = r.codec_info?.audio, f = fps(v);
  if (!v && !a && !r.bitrate_kbps) return <span className="text-xs text-slate-600">—</span>;
  return <div className="text-xs leading-snug whitespace-nowrap">
    <div className="text-slate-200">{v?.width ? `${v.width}×${v.height}` : ''}{r.codec_info?.quality && <span className="ml-1.5 px-1 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">{r.codec_info.quality}</span>}{r.bitrate_kbps ? <span className="ml-1.5 text-slate-400">{r.bitrate_kbps.toLocaleString('fr-FR')} kbps</span> : null}</div>
    <div className="text-slate-500 mt-0.5">{v?.codec || '—'}{a?.codec ? ` · ${a.codec}` : ''}{f ? <span title={v?.interlaced ? t('Entrelacé ({0}) : {1} images/s', v.field_order, v.fps_raw) : ''}> · {f} fps{v?.interlaced ? ' (i)' : ''}</span> : ''}</div>
  </div>;
});
const safeJson = (v) => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return {}; } };

const UptimeBadge = memo(function UptimeBadge({ r, details, servers }) {
  const [open, setOpen] = useState(null); // { x, y } position du détail (portal, position fixe : jamais rogné par le tableau)
  const btnRef = useRef();
  useEffect(() => { if (!open) return; const close = () => setOpen(null); window.addEventListener('scroll', close, true); window.addEventListener('resize', close); const onDoc = (e) => { if (!e.target.closest?.('[data-uptime-pop]') && e.target !== btnRef.current) close(); }; document.addEventListener('mousedown', onDoc); return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); document.removeEventListener('mousedown', onDoc); }; }, [open]);
  if (!r.enabled) return <StatusBadge status="disabled" />;
  if (r.status === 'running') {
    // plusieurs serveurs : l'uptime affiché est le plus long ; « +N » ouvre le détail (serveur, uptime, spectateurs)
    if (servers?.length) details = (details || []).filter((d) => servers.some((x) => x.id === d.server_id)); // un serveur supprimé n'apparaît jamais
    const det = (details || []).filter((d) => d.started_at);
    const oldest = det.length ? Math.min(...det.map((d) => d.started_at)) : (r.started_at ? new Date(r.started_at).getTime() : 0);
    if (!oldest) return <StatusBadge status="running" />;
    const up = (Date.now() - oldest) / 1000;
    const extra = (details || []).length - 1;
    const name = (id) => servers?.find((x) => x.id === Number(id))?.name || `#${id}`;
    const toggle = (e) => { e.stopPropagation(); if (open) return setOpen(null); const b = e.currentTarget.getBoundingClientRect(); setOpen({ x: Math.min(b.left, window.innerWidth - 400), y: b.bottom + 6 }); };
    return <span className="inline-flex items-center gap-1">
      <span className="badge bg-emerald-600/90 text-white font-mono gap-1.5 whitespace-nowrap"><CheckCircle2 size={13} />{fmtUptime(up)}</span>
      {extra > 0 && <button ref={btnRef} type="button" className="badge bg-emerald-900/70 text-emerald-200 font-mono hover:bg-emerald-800" title={t('Diffusé par {0} serveurs : cliquez pour le détail', extra + 1)} onClick={toggle}>+{extra}</button>}
      {open && createPortal(<div data-uptime-pop style={{ position: 'fixed', left: open.x, top: open.y, width: 380 }} className="z-[100] rounded-xl border border-line bg-bg-2 shadow-2xl p-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-2"><div className="text-[11px] uppercase tracking-wide text-slate-500">{t('Serveurs qui diffusent ce flux')}</div><button className="btn-icon !p-0.5" onClick={() => setOpen(null)}><X size={14} /></button></div>
        <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1 items-center">
          <div className="text-[11px] text-slate-500">{t('Serveur')}</div><div className="text-[11px] text-slate-500 text-right">{t('Uptime')}</div><div className="text-[11px] text-slate-500 text-right">{t('Spectateurs')}</div>
          {[...(details || [])].sort((a, b) => (a.started_at || 0) - (b.started_at || 0)).map((d) => <Fragment key={d.server_id}>
            <div className="min-w-0 py-1 border-t border-line/50"><div className="font-medium truncate">{name(d.server_id)}</div>{d.relay_from ? <div className="text-[11px] text-slate-500 truncate" title={t('Relais interne : {0} récupère le flux depuis {1}', name(d.server_id), name(d.relay_from))}>{name(d.relay_from)} → {name(d.server_id)}</div> : <div className="text-[11px] text-slate-500">{t('source directe')}</div>}</div>
            <div className="py-1 border-t border-line/50 font-mono text-right whitespace-nowrap">{d.started_at ? fmtUptime((Date.now() - d.started_at) / 1000) : '—'}</div>
            <div className="py-1 border-t border-line/50 text-right"><span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${(d.clients || 0) > 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-bg-4 text-slate-500'}`}><Users size={11} />{d.clients ?? '—'}</span></div>
          </Fragment>)}
        </div>
      </div>, document.body)}
    </span>;
  }
  if (r.status === 'starting') return <span className="badge bg-amber-500/90 text-white font-mono gap-1.5"><Clock size={13} className="animate-pulse" />{t('démarrage')}</span>;
  if (r.status === 'error' || r.status === 'no_source') return <span className="badge bg-red-600/90 text-white gap-1.5 max-w-[220px]" title={r.last_error || ''}><AlertCircle size={13} /><span className="truncate">{r.last_error || 'erreur'}</span></span>;
  if (r.admin_stopped) return <span className="badge bg-slate-600 text-white gap-1 whitespace-nowrap" title={t('Arrêté manuellement : ne sera pas relancé par les lecteurs ni au démarrage. Cliquez sur ▶ pour le relancer.')}>{t('■ arrêté (admin)')}</span>;
  return <StatusBadge status="stopped" />;
});
function fmtUptime(s) { s = Math.max(0, Math.floor(s)); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60; const p = (n) => String(n).padStart(2, '0'); return d ? `${p(d)}d ${p(h)}h ${p(m)}m` : `${p(h)}h ${p(m)}m ${p(sec)}s`; }

/** Gestion des sources : tableau URL | Infos du flux (failover dans l'ordre), glisser-déposer, test unitaire, résultat du dernier scan */
function SourceManager({ value, onChange, info, userAgent, currentIdx, running, onScan, scanning, streamId }) {
  // Édition libre : les lignes sont conservées telles quelles pendant la saisie (une ligne vidée reste affichée, pas de perte de focus) ;
  // les URL sont nettoyées (trim, lignes vides retirées) à l'enregistrement par le serveur (normSources).
  const list = String(value || '') === '' ? [] : String(value || '').split('\n');
  const nonEmpty = list.filter((x) => x.trim());
  const set = (arr) => onChange(arr.join('\n'));
  const [drag, setDrag] = useState(null); const [tests, setTests] = useState({}); const [bulk, setBulk] = useState(false); const [draft, setDraft] = useState(null);
  const [armed, setArmed] = useState(null); // ligne dont la poignée est enfoncée : seule celle-ci est draggable (sinon un clic dans le champ URL déclenchait un glisser au lieu de placer le curseur / sélectionner du texte)
  const infoOf = (url) => info.find((i) => i.url === url);
  const move = (from, to) => { if (to < 0 || to >= list.length || from === to) return; const a = [...list]; const [x] = a.splice(from, 1); a.splice(to, 0, x); set(a); };
  const test = async (url) => { setTests((t) => ({ ...t, [url]: { loading: true } })); try { const r = await post('/streams/probe', { url, user_agent: userAgent }); setTests((t) => ({ ...t, [url]: r })); } catch (e) { setTests((t) => ({ ...t, [url]: { ok: false, error: e.message } })); } };
  const kind = (url) => /^https?:\/\/.*\.m3u8/i.test(url) ? 'HLS' : /^rtmp/i.test(url) ? 'RTMP' : /^rtsp/i.test(url) ? 'RTSP' : /^(udp|rtp):/i.test(url) ? 'UDP' : /channelid\/|\.ts(\?|$)/i.test(url) ? 'TS' : /^\//.test(url) ? t('Fichier') : /^https?:/i.test(url) ? 'HTTP' : '?';
  const commitDraft = () => { if (draft === null) return; const urls = draft.split(/\s+/).map((x) => x.trim()).filter(Boolean); if (urls.length) set([...list.filter((x) => x.trim()), ...urls.filter((u) => !list.includes(u))]); setDraft(null); };
  const replaceUrl = (i, v) => { const a = [...list]; a[i] = v; set(a); };
  // Infos par source : Résolution · Vidéo · Audio · FPS · État, chacune dans sa colonne
  const Cell = ({ icon: I, v, ok, title }) => <td className="px-1 py-2 text-center" title={title}><div className={`flex flex-col items-center gap-0.5 text-[11px] ${ok === false ? 'text-red-400' : ok ? 'text-emerald-300' : 'text-slate-500'}`}><I size={13} /><span className="font-mono whitespace-nowrap">{v}</span></div></td>;
  const InfoCells = ({ url }) => { const si = infoOf(url); const ts = tests[url]; const st = ts?.loading ? null : (ts || si);
    if (ts?.loading) return <td colSpan={5} className="px-2 py-2 text-center text-xs text-slate-400"><span className="inline-flex items-center gap-1"><Search size={11} className="animate-spin" />analyse…</span></td>;
    if (!st) return <td colSpan={5} className="px-2 py-2 text-center text-xs text-slate-600">{t('non analysée')}</td>;
    if (!st.ok) return <td colSpan={5} className="px-2 py-2 text-center"><Badge color="red">{(st.error || t('échec')).slice(0, 60)}</Badge></td>;
    const v = st.video || {}, a = st.audio || {}; const f = v.fps ? Math.round(v.fps) : null;
    return <>
      {st.platform && <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-px rounded bg-fuchsia-500/15 text-fuchsia-300" title={st.platform.title ? `${st.platform.title}${st.platform.live ? ' · direct' : ''}` : ''}>{st.platform.name}{st.platform.live === false ? ` · ${t('VOD')}` : ''}</span>}
      <Cell icon={Monitor} v={v.width ? `${v.width} x ${v.height}` : '—'} ok={!!v.width} title={st.quality || ''} />
      <Cell icon={Video} v={v.codec || '—'} ok={!!v.codec} title={v.profile || ''} />
      <Cell icon={Volume2} v={a.codec ? `${a.codec}${a.channels ? ` ${a.channels}ch` : ''}` : '—'} ok={!!a.codec} title={a.lang || ''} />
      <Cell icon={Gauge} v={f ? `${f} FPS${v.interlaced ? ' (i)' : ''}` : '—'} ok={!!f} title={v.interlaced ? t('Entrelacé ({0})', v.field_order) : ''} />
      <Cell icon={st.ok ? CheckCircle2 : AlertCircle} v={st.bitrate ? `${st.bitrate} kbps` : 'OK'} ok={st.ok} title={`${st.probe_ms || '?'} ms${si?.scanned_at && !ts ? ` · scan ${new Date(si.scanned_at).toLocaleString('fr-FR')}` : ''}`} />
    </>; };
  const cur = running && list[Number(currentIdx)] ? Number(currentIdx) : null;
  return <div className="space-y-2">
    {cur !== null && list.length > 1 && <div className="text-xs rounded-lg px-3 py-2 bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 flex items-center gap-2 min-w-0"><span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" /><span className="shrink-0 font-medium">{t('Source en cours : n° {0}', cur + 1)}</span><span className="font-mono text-[11px] text-emerald-200/80 truncate min-w-0">{list[cur]}</span></div>}
    <div className="flex items-center justify-between"><div className="label !mb-0" title={t('URL de flux (m3u8, ts, rtmp, rtsp, udp, fichier) ou lien de page YouTube / Twitch / Dailymotion / Kick collé tel quel : le direct est récupéré automatiquement (yt-dlp).')}>{t('Sources — failover dans l\'ordre (')}{nonEmpty.length}) <span className="text-[10px] text-slate-500 font-normal normal-case">{t('· liens YouTube / Twitch / Dailymotion acceptés')}</span></div><button type="button" className="text-xs text-accent hover:underline" onClick={() => setBulk(!bulk)}>{bulk ? t('Vue tableau') : t('Édition en bloc')}</button></div>
    {bulk ? <Textarea rows={6} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t('une URL par ligne')} /> : <div className="bg-bg-3 border border-line rounded-lg overflow-x-auto">
      <table className="w-full text-sm min-w-[760px]"><thead><tr className="text-[11px] uppercase tracking-wide text-slate-500 bg-bg-2/60"><th className="px-2 py-1.5 text-left w-8">#</th><th className="px-2 py-1.5 text-left">URL</th><th className="px-1 py-1.5 text-center" colSpan={5}>{t('Infos du flux')}</th><th className="px-2 py-1.5 w-32"></th></tr></thead>
        <tbody className="divide-y divide-line">
          {list.length === 0 && draft === null && <tr><td colSpan={8} className="text-xs text-slate-500 p-3">{t('Aucune source. Cliquez sur « Ajouter une ligne ».')}</td></tr>}
          {list.map((url, i) => { const active = running && Number(currentIdx) === i; return (
            <tr key={i} draggable={armed === i} onDragStart={(e) => { if (armed !== i) { e.preventDefault(); return; } e.dataTransfer.effectAllowed = 'move'; setDrag(i); }} onDragEnd={() => { setDrag(null); setArmed(null); }} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); setArmed(null); }} className={`align-top ${drag === i ? 'opacity-50' : ''} ${active ? 'bg-emerald-500/5' : ''}`}>
              <td className="px-2 py-2"><div className="flex items-center gap-1"><GripVertical size={13} className="text-slate-600 cursor-grab active:cursor-grabbing" title={t('Glisser pour réordonner')} onMouseDown={() => setArmed(i)} onMouseUp={() => setArmed(null)} /><span className={`w-5 h-5 rounded text-[11px] font-semibold flex items-center justify-center ${i === 0 ? 'bg-accent text-white' : 'bg-bg-4 text-slate-300'}`} title={i === 0 ? t('Source principale') : `Secours ${i}`}>{i + 1}</span></div></td>
              <td className="px-2 py-2 min-w-0"><Input value={url} onChange={(e) => replaceUrl(i, e.target.value)} onPaste={(e) => { const txt = (e.clipboardData?.getData('text') || '').trim(); if (/\s/.test(txt)) { e.preventDefault(); const urls = txt.split(/\s+/).filter(Boolean); const a = [...list]; a.splice(i, 1, ...urls); set(a); } }} placeholder={t('URL de la source')} className={`!py-1 font-mono text-xs ${url.trim() ? '' : '!border-amber-500/60'}`} /><div className="flex items-center gap-1.5 mt-1 text-[10px]"><Badge>{kind(url.trim())}</Badge>{active && <Badge color="green" dot>en cours</Badge>}{!url.trim() && <span className="text-amber-400">{t('ligne vide — ignorée à l\'enregistrement')}</span>}</div></td>
              <InfoCells url={url} />
              <td className="px-1 py-2"><div className="flex items-center justify-end gap-0.5">
                <button type="button" className="btn-icon !p-1" title={t('Tester')} disabled={!url.trim()} onClick={() => test(url.trim())}><Search size={14} /></button>
                <button type="button" className="btn-icon !p-1" title={t('Dupliquer')} onClick={() => { const a = [...list]; a.splice(i + 1, 0, url); set(a); }}><Copy size={14} /></button>
                <button type="button" className="btn-icon !p-1" title={t('Monter')} disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp size={14} /></button>
                <button type="button" className="btn-icon !p-1" title={t('Descendre')} disabled={i === list.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} /></button>
                <button type="button" className="btn-icon !p-1 text-red-400" title={t('Retirer')} onClick={() => set(list.filter((_, k) => k !== i))}><Trash2 size={14} /></button>
              </div></td>
            </tr>); })}
          {draft !== null && <tr className="bg-accent/5"><td className="px-2 py-2 text-xs text-slate-500 text-center">{list.length + 1}</td><td className="px-2 py-2" colSpan={6}><Input autoFocus placeholder={t('http(s)://…m3u8 · http://…ts · rtmp:// · rtsp:// · udp:// · /chemin/fichier (plusieurs URLs séparées par des espaces)')} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitDraft(); } if (e.key === 'Escape') setDraft(null); }} className="!py-1 font-mono text-xs" /></td><td className="px-1 py-2"><div className="flex justify-end gap-0.5"><button type="button" className="btn-icon !p-1 text-emerald-400" title={t('Valider')} onClick={commitDraft}><CheckCircle2 size={14} /></button><button type="button" className="btn-icon !p-1" title={t('Annuler')} onClick={() => setDraft(null)}><X size={14} /></button></div></td></tr>}
        </tbody></table>
      <div className="flex flex-wrap items-center gap-2 p-2 border-t border-line bg-bg-2/40">
        <button type="button" className="btn-secondary !py-1" onClick={() => setDraft('')}><Plus size={14} />{t('Ajouter une ligne')}</button>
        <button type="button" className="btn-secondary !py-1" disabled={scanning || !nonEmpty.length} onClick={onScan}><Radar size={14} className={scanning ? 'animate-spin' : ''} />{scanning ? t('Scan en cours…') : t('Scanner les sources')}</button>
        <span className="text-xs text-slate-500 ml-auto">{t('Source 1 = principale · bascule automatique sur la suivante, retour sur la principale dès qu\'elle répond.')}</span>
      </div>
    </div>}
  </div>;
}

/** Combobox EPG : recherche dans /epg/channels (nom ou ID), saisie libre possible */
function EpgChannelPicker({ value, sourceId, onChange }) {
  const [q, setQ] = useState(value || ''); const [open, setOpen] = useState(false); const [rows, setRows] = useState([]); const [loading, setLoading] = useState(false); const box = useRef(null);
  useEffect(() => { setQ(value || ''); }, [value]);
  useEffect(() => {
    if (!open) return; setLoading(true);
    const t = setTimeout(() => get(`/epg/channels?q=${encodeURIComponent(q)}&limit=40${sourceId ? `&source_id=${sourceId}` : ''}`).then(setRows).catch(() => setRows([])).finally(() => setLoading(false)), 200);
    return () => clearTimeout(t);
  }, [q, open, sourceId]);
  useEffect(() => { const h = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  return <div className="relative" ref={box}>
    <div className="relative"><Input value={q} onChange={(e) => { setQ(e.target.value); onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder={t('Rechercher une chaîne EPG… (ex. TF1, France2.fr)')} className="pr-14 font-mono text-xs" />
      <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">{q && <button type="button" className="btn-icon !p-1" title={t('Effacer')} onClick={() => { setQ(''); onChange(''); }}><X size={13} /></button>}<button type="button" className="btn-icon !p-1" onClick={() => setOpen(!open)}><ChevronDown size={14} /></button></div></div>
    {open && <div className="absolute z-30 mt-1 w-full max-h-64 overflow-y-auto bg-bg-2 border border-line rounded-lg shadow-xl text-sm">
      {loading && !rows.length && <div className="p-2 text-xs text-slate-500">{t('Recherche…')}</div>}
      {!loading && !rows.length && <div className="p-2 text-xs text-slate-500">{t('Aucune chaîne EPG trouvée — l\'ID saisi sera utilisé tel quel.')}</div>}
      {rows.map((c) => <button type="button" key={`${c.source_id}-${c.channel_id}`} className={`w-full text-left px-2 py-1.5 hover:bg-bg-3 flex items-center gap-2 ${c.channel_id === value ? 'bg-accent/10' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(c.channel_id); setQ(c.channel_id); setOpen(false); }}>
        {c.icon ? <img src={c.icon} alt="" className="w-6 h-6 object-contain shrink-0" loading="lazy" /> : <div className="w-6 h-6 shrink-0" />}
        <span className="truncate">{c.display_name}</span><span className="ml-auto font-mono text-[11px] text-slate-500 truncate max-w-[45%]">{c.channel_id}</span><span className="text-[10px] text-slate-600 shrink-0">{c.source_name}</span>
      </button>)}
    </div>}
  </div>;
}

/** Nombre de clients d'un stream : pastille lisible, intensité selon l'affluence, cliquable (liste des clients) */
function ClientsPill({ r, onClick }) {
  const n = Number(r.clients) || 0;
  const tone = n === 0 ? 'bg-bg-4 text-slate-500 border-line/60' : n < 10 ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : n < 100 ? 'bg-sky-500/15 text-sky-300 border-sky-500/30' : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  return <button type="button" title={t('Voir les clients connectés')} onClick={(e) => { e.stopPropagation(); onClick(); }}
    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-semibold tabular-nums text-sm leading-none transition hover:brightness-110 ${tone}`}>
    <Users size={13} className="opacity-80" />{n}
  </button>;
}

/** Ordre d'affichage des chaînes dans le panel (stream_order) — indépendant de l'ordre des bouquets */
function ReorderModal({ open, onClose, categories, radio }) {
  const [cat, setCat] = useState(''); const [rows, setRows] = useState([]); const [drag, setDrag] = useState(null); const [q, setQ] = useState(''); const toast = useToast();
  useEffect(() => { if (!open) return; get(`/streams?limit=50000&sort=stream_order&dir=asc&f_is_radio=${radio ? 'true' : 'false'}${cat ? `&f_category_id=${cat}` : ''}`).then((r) => setRows(r.rows)); }, [open, cat, radio]);
  const move = (from, to) => { if (to < 0 || to >= rows.length || from === to) return; const a = [...rows]; const [x] = a.splice(from, 1); a.splice(to, 0, x); setRows(a); };
  const save = async () => { try { await post('/streams/reorder', { ids: rows.map((r) => r.id), start: 0 }); toast.success(t('Ordre enregistré')); onClose(); } catch (e) { toast.error(e); } };
  const sortAZ = () => setRows([...rows].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true })));
  const [dual, setDualRaw] = useState((() => { try { return localStorage.getItem('order_dual') !== '0'; } catch { return true; } })); const setDual = (v) => { setDualRaw(v); try { localStorage.setItem('order_dual', v ? '1' : '0'); } catch {} };
  const setOrder = (ids) => { const m = new Map(rows.map((r) => [String(r.id), r])); setRows(ids.map((id) => m.get(String(id))).filter(Boolean)); };
  return <Modal open={open} onClose={onClose} title={t('Ordre d\'affichage dans le panel')} size="lg" footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer l\'ordre')}</button></>}>
    <div className="flex flex-wrap gap-2 mb-3 items-center">
      <Select className="!w-56" value={cat} onChange={(e) => setCat(e.target.value)} placeholder={t('Toutes catégories')} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
      <button className={dual ? 'btn-primary' : 'btn-secondary'} onClick={() => setDual(!dual)}>{t('Deux listes')}</button>
      {!dual && <Input className="!w-56" placeholder={t('Filtrer (désactive le glisser-déposer)')} value={q} onChange={(e) => setQ(e.target.value)} />}
      {!dual && <button className="btn-secondary" onClick={sortAZ}>{t('Trier A→Z')}</button>}
      <span className="text-xs text-slate-500 ml-auto">{t('Cet ordre est celui de la liste « Streams » (tri par ordre). Les applications suivent l\'ordre des bouquets.')}</span>
    </div>
    {dual && <DualOrder ids={rows.map((r) => r.id)} rows={rows} onChange={setOrder} />}
    <div className={`max-h-[55vh] overflow-y-auto bg-bg-3 rounded-lg p-1 text-sm ${dual ? 'hidden' : ''}`}>
      {rows.map((r, i) => (q && !r.name.toLowerCase().includes(q.toLowerCase())) ? null : <div key={r.id} draggable={!q} onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }} className={`flex items-center gap-2 px-2 py-1 rounded hover:bg-bg-4 ${drag === i ? 'opacity-50' : ''}`}>
        <GripVertical size={14} className="text-slate-600 cursor-grab" /><span className="w-8 text-right text-xs text-slate-500 font-mono">{i + 1}</span>{r.logo && <img src={r.logo} alt="" className="w-6 h-6 object-contain" loading="lazy" />}<span className="flex-1 truncate">{r.name}</span><span className="text-xs text-slate-500">{r.category_name}</span>
        <button className="btn-icon !p-0.5" onClick={() => move(i, 0)}><ChevronsUp size={13} /></button><button className="btn-icon !p-0.5" onClick={() => move(i, i - 1)}><ArrowUp size={13} /></button><button className="btn-icon !p-0.5" onClick={() => move(i, i + 1)}><ArrowDown size={13} /></button><button className="btn-icon !p-0.5" onClick={() => move(i, rows.length - 1)}><ChevronsDown size={13} /></button>
      </div>)}
    </div>
  </Modal>;
}

function StreamForm({ data, refs, onRefsChanged, onClose, onSaved }) {
  const [abrInfo, setAbrInfo] = useState(null); const [abrBusy, setAbrBusy] = useState(false);
  const abrCheck = async () => { setAbrBusy(true); setAbrInfo(null); try { setAbrInfo(await post('/streams/abr-check', { url: String(f?.sources || '').split('\n')[0]?.trim(), user_agent: f?.user_agent, http_headers: f?.http_headers })); } catch (e) { setAbrInfo({ error: e.message, renditions: [] }); } finally { setAbrBusy(false); } };
  const { hasPerm } = useAuth();
  const sourcesOnly = !!data?.id && !hasPerm('streams_edit') && hasPerm('streams_sources'); // droit « sources » sans droit « modifier » : seules les sources sont envoyées
  const [f, setF] = useState(data);
  const [catAdd, setCatAdd] = useState(false);
  const [tab, setTab] = useState('general');
  const [probe, setProbe] = useState(null);
  const [vis, setVis] = useState(null); const [visUser, setVisUser] = useState('');
  const checkVis = async () => { try { setVis({ loading: true }); setVis(await get(`/streams/${f.id}/visibility?username=${encodeURIComponent(visUser.trim())}`)); } catch (e) { setVis({ error: e.message }); } };
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const toast = useToast();
  useEffect(() => { setF(data); setProbe(null); setTab(sourcesOnly ? 'sources' : 'general'); }, [data]);
  const doScan = async () => {
    setScanning(true);
    try { const r = await post(f.id ? `/streams/${f.id}/scan` : '/streams/scan-urls', { sources: String(f.sources || '').split('\n').map((x) => x.trim()).filter(Boolean), user_agent: f.user_agent, http_headers: f.http_headers }); setF((x) => ({ ...x, sources_info: r, scanned_at: new Date().toISOString(), _scanned: true })); toast.success(`${r.filter((x) => x.ok).length}/${r.length} source(s) analysée(s)`); }
    catch (e) { toast.error(e); } finally { setScanning(false); }
  };
  if (!f) return null;
  const s = (k) => (e) => setF({ ...f, [k]: e?.target ? (e.target.type === 'number' ? Number(e.target.value) : e.target.value) : e });
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, category_ids: (f.category_ids || []).map(Number), bouquet_ids: (f.bouquet_ids || []).map(Number), transcode_profile_id: f.transcode_profile_id || null, epg_source_id: f.epg_source_id || null, server_ids: (f.server_ids || []).map(Number), server_modes: f.server_modes || {} };
      ['category_name', 'category_names', 'profile_name', 'restarts_24h', 'running', 'ready', 'pid', 'sourceIdx', 'restarts', 'startedAt', 'stats', 'category_id', 'status', 'clients', 'bitrate_kbps', 'codec_info', 'last_error', 'started_at', 'server_id', 'current_source_idx', 'restart_count', 'created_at', 'updated_at', 'scanned_at', 'running_servers', 'adopted', 'relay_from', '_archUnit', '_modesTouched', '_scanned'].forEach((k) => delete body[k]);
      // scan fait dans ce formulaire : son résultat (pistes de chaque source) est enregistré AVEC le flux — sinon, sources modifiées puis
      // scannées, le résultat était perdu et le redémarrage se faisait sans lui (il fallait enregistrer, rouvrir, rescanner)
      if (!f._scanned) delete body.sources_info;
      if (f.id) await put(`/streams/${f.id}`, sourcesOnly ? { sources: body.sources, source_type: body.source_type, restart_on_edit: body.restart_on_edit, ...(f._scanned ? { sources_info: body.sources_info } : {}) } : body); else await post('/streams', body);
      toast.success(t('Stream enregistré')); onSaved();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const doProbe = async () => {
    const url = String(f.sources || '').split('\n')[0]?.trim();
    if (!url) return toast.error(t('Ajoutez une source'));
    setProbe({ loading: true });
    try { setProbe(await post('/streams/probe', { url, user_agent: f.user_agent })); } catch (e) { setProbe({ ok: false, error: e.message }); }
  };
  const online = refs.servers.filter((x) => x.online || x.live), offline = refs.servers.filter((x) => !(x.online || x.live));
  const archUnit = f._archUnit || (Number(f.tv_archive_hours) >= 24 && Number(f.tv_archive_hours) % 24 === 0 ? 'd' : 'h');
  return (
    <Modal open={!!data} onClose={onClose} title={f.id ? t('Modifier « {0} »', f.name) : t('Nouveau stream')} size="lg"
      footer={<>{f.id && <Toggle checked={f.restart_on_edit !== false} onChange={(v) => setF({ ...f, restart_on_edit: v })} label={t('Redémarrer après modification')} />}<span className="flex-1" /><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={save}>{t('Enregistrer')}</button></>}>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'general', label: t('Détails') }, { value: 'sources', label: t('Sources') }, { value: 'transcode', label: t('Transcodage') }, { value: 'epg', label: t('EPG & catch-up') }, { value: 'servers', label: t('Serveurs') }, { value: 'advanced', label: t('Avancé') }].filter((x) => !sourcesOnly || x.value === 'sources')} />
      {sourcesOnly && <p className="text-xs text-amber-400 mb-2">{t('Votre compte peut modifier les sources de ce flux, mais pas ses autres paramètres.')}</p>}
      {!!f?.id && !['streams_view_sources', 'streams_view_servers', 'streams_view_tech', 'streams_view_archive', 'streams_view_bouquets'].every((k) => hasPerm(k)) && <p className="text-xs text-amber-400 mb-2">{t('Certaines informations de ce flux vous sont masquées : leurs champs apparaissent vides et ne seront pas modifiés à l\'enregistrement.')}</p>}
      {tab === 'general' && f.id && <div className="mb-3 rounded-lg border border-line bg-bg-3/60 p-3 text-xs">
        <div className="flex flex-wrap items-center gap-2"><span className="text-slate-300 font-medium">{t('Une line ne voit pas cette chaîne ?')}</span><Input className="!w-48 !py-1" placeholder={t('username de la line')} value={visUser} onChange={(e) => setVisUser(e.target.value)} /><button type="button" className="btn-secondary !py-1" onClick={checkVis}>{t('Vérifier')}</button></div>
        {vis?.loading && <div className="mt-2 text-slate-500">{t('Vérification…')}</div>}
        {vis?.error && <div className="mt-2 text-red-400">{vis.error}</div>}
        {vis?.checks && <div className="mt-2 space-y-1">{vis.checks.map((c, i) => <div key={i} className={c.ok ? 'text-emerald-300' : 'text-red-300'}>{c.ok ? '✔' : '✖'} {c.label}{c.detail ? <span className="text-slate-400"> — {c.detail}</span> : null}</div>)}<div className="text-slate-500 mt-1">{vis.hint}</div></div>}
      </div>}
      {tab === 'general' && <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Nom" className="sm:col-span-2"><Input value={f.name} onChange={s('name')} /></Field>
        <Field label={t('Catégories')} hint={t('La première est la catégorie principale (API Xtream)')}><div className="flex gap-2 items-start"><div className="flex-1"><MultiSelect options={refs.categories.map((c) => ({ value: c.id, label: c.name }))} value={f.category_ids || []} onChange={(v) => setF({ ...f, category_ids: v })} placeholder={t('Rechercher une catégorie…')} /></div><button type="button" className="btn-secondary px-2" title={t('Nouvelle catégorie')} onClick={() => setCatAdd(true)}><Plus size={16} /></button></div></Field>
        <Field label={t('Bouquets')} hint={t('Détermine quelles lines voient ce stream')}><MultiSelect options={refs.bouquets.map((b) => ({ value: b.id, label: `${b.name} (${b.streams} ch)` }))} value={f.bouquet_ids || []} onChange={(v) => setF({ ...f, bouquet_ids: v })} placeholder={t('Rechercher un bouquet…')} /></Field>
        <Field label={t('Logo (URL)')}><Input value={f.logo || ''} onChange={s('logo')} placeholder="https://…/logo.png" /></Field>
        <Field label={t('Ordre')}><Input type="number" value={f.stream_order} onChange={s('stream_order')} /></Field>
        <div className="sm:col-span-2 flex flex-wrap gap-6 pt-1">
          <Toggle checked={!!f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label={t('Activé')} />
          <Toggle checked={!!f.is_radio} onChange={(v) => setF({ ...f, is_radio: v })} label={t('Radio (section Radios)')} />
          <Toggle checked={f.log_quality_changes !== false} onChange={(v) => setF({ ...f, log_quality_changes: v })} label={t('Journaliser les changements de qualité')} />
          <Field label={t('Cadence d\'images (FPS)')} hint={t('Auto : mesurée (cadence moyenne observée). Forcée : affichée telle quelle dans le panel et l\'étiquette qualité ; imposée en sortie (-r, cadence constante) seulement si le flux est réencodé. En copie, la cadence réelle est toujours celle de la source.')} className="w-full sm:w-72"><Select value={f.forced_fps || ''} onChange={(e) => setF({ ...f, forced_fps: e.target.value ? Number(e.target.value) : null })} options={[{ value: '', label: t('Auto (mesurée)') }, { value: 24, label: '24 FPS' }, { value: 25, label: '25 FPS' }, { value: 30, label: '30 FPS' }, { value: 50, label: '50 FPS' }, { value: 60, label: '60 FPS' }]} /></Field>
          <Field label={t('Désentrelacement (flux 50i / TNT / satellite)')} hint={t('Auto : le panel analyse la source (idet) ; vrai entrelacé → 50p réencodé, contenu 25p encapsulé → copie sans réencodage. Rien n\'est forcé en copie.')} className="w-full sm:w-96"><Select value={f.deinterlace_mode || 'off'} onChange={(e) => setF({ ...f, deinterlace_mode: e.target.value, deinterlace: e.target.value !== 'off' })} options={[{ value: 'off', label: t('Aucun — copie telle quelle (le lecteur désentrelace)') }, { value: 'auto', label: t('Auto — analyse : 50i réel → 50p, 25p encapsulé → copie') }, { value: 'field', label: t('50p forcé (send_field, réencodage)') }, { value: 'frame', label: t('25p forcé (send_frame, réencodage)') }]} /></Field>
        </div>
      </div>}
      <CategoryQuickAdd open={catAdd} type="live" onClose={() => setCatAdd(false)} onCreated={(c) => { setCatAdd(false); onRefsChanged?.(); setF((x) => ({ ...x, category_ids: [...(x.category_ids || []), c.id] })); }} />
      {tab === 'sources' && <div className="space-y-4">
        <SourceManager value={f.sources || ''} onChange={(v) => setF({ ...f, sources: v })} info={f.sources_info || []} userAgent={f.user_agent} currentIdx={f.current_source_idx} running={f.running} onScan={doScan} scanning={scanning} streamId={f.id} />
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label={t('Type de source')}><Select value={f.source_type} onChange={s('source_type')} options={['auto', 'hls', 'mpegts', 'rtmp', 'rtsp', 'udp', 'file']} /></Field>
          <Field label={t('User-Agent')}><Input value={f.user_agent || ''} onChange={s('user_agent')} placeholder={t('par défaut : paramètre global')} /></Field>
        </div>
        {f.scanned_at && <div className="text-xs text-slate-500">{t('Dernier scan :')} {new Date(f.scanned_at).toLocaleString('fr-FR')}</div>}
        {probe && <div className="bg-bg-3 rounded-lg p-3 text-sm">
          {probe.loading ? t('Analyse en cours…') : probe.ok ? <div className="grid grid-cols-2 gap-2">
            <div><span className="text-slate-400">{t('Vidéo :')}</span> {probe.video ? `${probe.video.codec} ${probe.video.width}x${probe.video.height} ${probe.video.fps} FPS${probe.video.interlaced ? t(' entrelacé') : ''}` : 'aucune'}</div>
            <div><span className="text-slate-400">{t('Audio :')}</span> {probe.audio ? `${probe.audio.codec} ${probe.audio.channels}ch ${probe.audio.lang || ''}` : 'aucun'}</div>
            <div><span className="text-slate-400">{t('Débit :')}</span> {probe.bitrate ? `${probe.bitrate} kbps` : '?'}</div><div><span className="text-slate-400">{t('Qualité :')}</span> {probe.quality || '?'} · {probe.format} · {probe.probe_ms} ms</div>
          </div> : <span className="text-red-400">{t('Échec :')} {probe.error}</span>}
        </div>}
        {(f.sources_info || []).length > 0 && <div className="space-y-3">
          <div className="text-xs uppercase tracking-wide text-slate-400">{t('Résultat du scan & mappage des pistes')}</div>
          {(f.sources_info || []).map((si) => <SourceCard key={si.index} si={si} map={f.source_maps?.[String(si.index)]} onMap={(m) => setF({ ...f, source_maps: { ...(f.source_maps || {}), [String(si.index)]: m } })} />)}
          <p className="text-xs text-slate-500">{t('Sans mappage explicite : 1ère piste vidéo + 1ère piste audio. Le mappage est appliqué au prochain (re)démarrage du flux.')}</p>
        </div>}
        <div className="card p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-3"><Toggle checked={!!f.abr} onChange={(v) => setF({ ...f, abr: v })} label={t('Qualité adaptative — le lecteur change de qualité selon la connexion (HLS)')} />
            <button type="button" className="btn-secondary !py-1 text-xs" disabled={abrBusy} onClick={abrCheck}>{abrBusy ? t('Lecture de la source…') : t('Vérifier la source')}</button></div>
          {abrInfo && <div className={`text-xs ${abrInfo.error || abrInfo.renditions.length < 2 ? 'text-amber-400' : 'text-emerald-400'}`}>{abrInfo.error || (abrInfo.renditions.length < 2 ? t('Cette source ne propose qu\'une seule qualité : la qualité adaptative ne changera rien pour elle.') : t('{0} qualités proposées par la source : {1}', abrInfo.renditions.length, abrInfo.renditions.map((r) => r.label).join(' · ')))}</div>}
          <p className="text-xs text-slate-500">{t('Pour une source HLS (.m3u8) qui propose déjà plusieurs qualités : chacune est recopiée sans réencodage, et les lecteurs HLS (TiviMate, VLC…) passent de l\'une à l\'autre tout seuls. La sortie .ts, le catch-up et le lecteur web gardent la qualité la plus haute. Débit entrant et espace disque : la somme des qualités. Sans effet sur un flux réencodé ou relayé depuis un autre serveur. Redémarrez le flux après avoir changé ce réglage.')}</p>
        </div>
      </div>}
      {tab === 'transcode' && <div className="space-y-4">
        <Field label={t('Profil de transcodage')}><Select value={f.transcode_profile_id} onChange={s('transcode_profile_id')} placeholder={t('— Copy (aucun transcodage) —')} options={refs.profiles.map((p) => ({ value: p.id, label: `${p.name} — ${p.ffmpeg_args}` }))} /></Field>
        <Field label={t('Arguments FFmpeg personnalisés (remplace le profil)')} hint={t('Placés entre -i <source> et la sortie HLS. Ex : -c:v libx264 -preset veryfast -b:v 3000k -c:a aac')}><Textarea rows={3} value={f.custom_ffmpeg_args || ''} onChange={s('custom_ffmpeg_args')} /></Field>
        <Toggle checked={f.read_native !== false} onChange={(v) => setF({ ...f, read_native: v })} label={t('Lecture en temps réel (-re) pour les fichiers locaux, en boucle')} />
      </div>}
      {tab === 'epg' && <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('Source EPG')} hint={t('Limite la recherche de chaîne ci-dessous à cette source')}><Select value={f.epg_source_id || ''} onChange={s('epg_source_id')} placeholder={t('— Toutes les sources —')} options={refs.epgSources.map((e) => ({ value: e.id, label: e.name }))} /></Field>
        <Field label={t('Chaîne EPG (ID XMLTV)')} hint={t('Tapez pour rechercher dans les chaînes des sources EPG importées, ou saisissez l\'ID à la main')}><EpgChannelPicker value={f.epg_channel_id || ''} sourceId={f.epg_source_id} onChange={(v) => setF({ ...f, epg_channel_id: v })} /></Field>
        <Field label={t('Langue EPG')} hint={t('Langue préférée des programmes quand le XMLTV en propose plusieurs (vide = toutes)')}><Select value={f.epg_lang || ''} onChange={s('epg_lang')} placeholder={t('— Toutes —')} options={[['fr', t('Français')], ['en', t('English')], ['de', t('Deutsch')], ['es', t('Español')], ['it', t('Italiano')], ['pt', t('Português')], ['nl', t('Nederlands')], ['ar', 'العربية'], ['tr', t('Türkçe')], ['pl', t('Polski')]].map(([value, label]) => ({ value, label }))} /></Field>
        <div className="hidden sm:block" />
        <div className="sm:col-span-2 card p-3 space-y-3">
          <Toggle checked={Number(f.tv_archive_hours) > 0} onChange={(v) => setF({ ...f, tv_archive_hours: v ? (Number(f.tv_archive_hours) || 24) : 0 })} label={t('Catch-up / timeshift (replay) — enregistre le flux sur disque')} />
          {Number(f.tv_archive_hours) > 0 && <div className="grid sm:grid-cols-4 gap-3">
            <Field label={t('Durée conservée')}><div className="flex gap-2"><Input type="number" min={1} value={archUnit === 'd' ? Math.round(Number(f.tv_archive_hours) / 24) : Number(f.tv_archive_hours)} onChange={(e) => setF({ ...f, _archUnit: archUnit, tv_archive_hours: Math.max(1, Number(e.target.value) || 1) * (archUnit === 'd' ? 24 : 1) })} /><Select className="!w-28" value={archUnit} onChange={(e) => setF({ ...f, _archUnit: e.target.value })} options={[{ value: 'h', label: 'heures' }, { value: 'd', label: 'jours' }]} /></div></Field>
            <Field label={t('Compression')} hint={t('Vide = réglage global')}><Select value={f.tv_archive_quality || ''} onChange={(e) => setF({ ...f, tv_archive_quality: e.target.value || null })} placeholder={t('— Réglage global —')} options={[{ value: 'off', label: t('Copie (qualité source)') }, { value: 'light', label: t('Légère — 720p ≈ 1,5 Mbps') }, { value: 'strong', label: t('Forte — 540p ≈ 800 kbps') }]} /></Field>
            <Field label={t('Serveur d\'enregistrement')} hint={t('Vide = chaque serveur qui diffuse ce flux enregistre sa propre copie')}><Select value={f.tv_archive_server_id || ''} onChange={(e) => setF({ ...f, tv_archive_server_id: e.target.value ? Number(e.target.value) : null })} placeholder={t('— Tous les serveurs diffuseurs —')} options={refs.servers.map((x) => ({ value: x.id, label: `${x.name} (${x.type})` }))} /></Field>
            <div className="text-xs text-slate-500 self-end pb-2">≈ {Math.round(Number(f.tv_archive_hours) / 24 * 10) / 10} {t('jour(s) · segments d\'1 min dans le dossier d\'archives. Espace estimé : ~')}{Math.round(Number(f.tv_archive_hours) * 1.8)} {t('Go pour un flux à 4 Mbps.')}</div>
          </div>}
        </div>
        <Field label={t('Notes')} className="sm:col-span-2"><Input value={f.notes || ''} onChange={s('notes')} placeholder={t('Notes internes (fournisseur, contrat…)')} /></Field>
      </div>}
      {tab === 'servers' && <div className="space-y-4">
        <ServerModesEditor f={f} setF={setF} servers={refs.servers} />
        {f.running_servers?.length > 0 && <p className="text-xs text-slate-500">{t('En cours d\'exécution sur :')} {f.running_servers.map((id) => { const n = refs.servers.find((x) => x.id === id)?.name || `#${id}`; return (f.server_ids || []).map(Number).includes(id) || !(f.server_ids || []).length ? n : `${n} (relais seulement)`; }).join(', ')}.</p>}
      </div>}
      {tab === 'advanced' && <div className="space-y-4">
        <Field label={t('En-têtes HTTP (JSON)')} hint='{"Referer":"https://…"}'><Textarea rows={3} value={typeof f.http_headers === 'string' ? f.http_headers : JSON.stringify(f.http_headers || {}, null, 0)} onChange={(e) => { try { setF({ ...f, http_headers: JSON.parse(e.target.value || '{}') }); } catch { setF({ ...f, http_headers: e.target.value }); } }} /></Field>
      </div>}
    </Modal>
  );
}

/** Édition de masse */
/** Répartition serveurs rapide : ajouter / retirer un serveur à N flux, ou déplacer N flux d'un serveur vers un autre */
/** Clients connectés sur un flux (tous serveurs) : line, IP, pays/ISP, format, serveur, durée, couper */
/** Historique des redémarrages d'un flux : heure, source en cause, source suivante, durée de vie, raison FFmpeg */
function RestartsModal({ stream, onClose }) {
  const [d, setD] = useState(null); const toast = useToast();
  useEffect(() => { setD(null); if (stream) get(`/streams/${stream.id}/restarts`).then(setD).catch((e) => toast.error(e)); }, [stream?.id]);
  const fmt = (t) => new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const up = (s) => s == null ? '—' : s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  const srcLabel = (i, url) => i == null ? '—' : <span title={url || ''}>source {i + 1}{url ? <span className="text-slate-500 font-mono text-[10px]"> · {url.replace(/^https?:\/\//, '').slice(0, 40)}{url.length > 48 ? '…' : ''}</span> : null}</span>;
  return <Modal open={!!stream} onClose={onClose} title={t('Redémarrages — {0}', stream?.name || '')} size="lg" footer={<button className="btn-primary" onClick={onClose}>{t('Fermer')}</button>}>
    {!d ? <div className="text-sm text-slate-500 py-6 text-center">{t('Chargement…')}</div> : !d.rows.length ? <div className="text-sm text-slate-500 py-6 text-center">{t('Aucun redémarrage enregistré pour ce flux.')}</div> :
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-slate-500 text-left text-xs"><th className="py-1 pr-2">{t('Quand')}</th><th className="pr-2">{t('Source en cause')}</th><th className="pr-2">{t('Bascule vers')}</th><th className="pr-2">{t('Tenue')}</th><th>{t('Raison (FFmpeg)')}</th></tr></thead><tbody>
        {d.rows.map((r) => <tr key={r.id} className="border-t border-line/50 align-top"><td className="py-1 pr-2 whitespace-nowrap font-mono text-xs">{fmt(r.created_at)}</td><td className="pr-2 whitespace-nowrap">{srcLabel(r.source_idx, r.source)}</td><td className="pr-2 whitespace-nowrap text-xs">{r.next_source_idx == null ? '—' : r.next_source_idx === r.source_idx ? t('même source') : `source ${r.next_source_idx + 1}`}</td><td className="pr-2 whitespace-nowrap text-xs">{up(r.uptime_s)}</td><td className="text-xs text-slate-400 break-all">{r.reason}</td></tr>)}
      </tbody></table></div>}
    <p className="text-xs text-slate-500 mt-3">{t('« Tenue » = temps pendant lequel la source a fonctionné avant l\'incident. Les 100 derniers incidents sont conservés ; « Effacer erreurs » remet le compteur 24 h à zéro sans supprimer l\'historique.')}</p>
  </Modal>;
}

function ClientsModal({ stream, onClose }) {
  const [d, setD] = useState(null); const [page, setPage] = useState(1); const [q, setQ] = useState(''); const toast = useToast();
  const PER = 50;
  const load = () => { if (!stream) return; get(`/streams/${stream.id}/clients`).then(setD).catch((e) => toast.error(e)); };
  useEffect(() => { setD(null); setPage(1); setQ(''); load(); if (!stream) return; const t = setInterval(load, 5000); return () => clearInterval(t); }, [stream?.id]);
  const all = d?.connections || [];
  const filtered = q ? all.filter((c) => [c.username, c.ip, c.isp, c.ua, c.country].some((v) => String(v || '').toLowerCase().includes(q.toLowerCase()))) : all;
  const pages = Math.max(1, Math.ceil(filtered.length / PER)); const cur = Math.min(page, pages);
  const rows = filtered.slice((cur - 1) * PER, cur * PER);
  const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; };
  return <Modal open={!!stream} onClose={onClose} title={`Clients — ${stream?.name || ''}${d ? ` (${all.length})` : ''}`} size="lg" footer={<><span className="text-xs text-slate-500 flex-1">{t('Rafraîchi toutes les 5 s')}</span>
      {pages > 1 && <span className="flex items-center gap-1 text-xs"><button className="btn-secondary btn-sm" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>‹</button><span className="px-2 tabular-nums">{t('Page {0} / {1}', cur, pages)}</span><button className="btn-secondary btn-sm" disabled={cur >= pages} onClick={() => setPage(cur + 1)}>›</button></span>}
      <button className="btn-primary" onClick={onClose}>{t('Fermer')}</button></>}>
    {!d ? <div className="text-sm text-slate-500 py-6 text-center">{t('Chargement…')}</div> : !all.length ? <div className="text-sm text-slate-500 py-6 text-center">{t('Aucun client connecté sur ce flux.')}</div> : <>
      {all.length > PER && <div className="flex items-center gap-2 mb-2"><Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t('Filtrer (line, IP, ISP, agent…)')} className="max-w-xs" /><span className="text-xs text-slate-500">{t('{0} connexion(s) · {1} par page', filtered.length, PER)}</span></div>}
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-slate-500 text-left text-xs"><th className="py-1 pr-2">{t('Line')}</th><th className="pr-2">{t('IP · pays')}</th><th className="pr-2">ISP</th><th className="pr-2">{t('Format')}</th><th className="pr-2">{t('Serveur')}</th><th className="pr-2">{t('Agent')}</th><th className="pr-2">{t('Durée')}</th><th></th></tr></thead><tbody>
        {rows.map((c) => <tr key={c.connId} className="border-t border-line/50"><td className="py-1 pr-2 font-mono">{c.username}</td><td className="pr-2 font-mono text-xs">{c.country && /^[A-Z]{2}$/i.test(c.country) ? String.fromCodePoint(...[...c.country.toUpperCase()].map((ch) => 0x1F1E6 + ch.charCodeAt(0) - 65)) + ' ' : ''}{c.ip}</td><td className="pr-2 text-xs text-slate-400">{c.isp || '—'}</td><td className="pr-2"><Badge>{c.container}</Badge></td><td className="pr-2 text-xs">#{c.server_id}</td><td className="pr-2 text-xs text-slate-400 truncate max-w-[180px]" title={c.ua}>{c.ua}</td><td className="pr-2 text-xs">{dur(Date.now() - c.started)}</td>
          <td className="text-right"><button className="btn-icon !p-1 text-red-400" title={t('Couper cette connexion')} onClick={async () => { try { await post(`/lines/connections/${c.connId}/kill`); toast.success(t('Connexion coupée')); load(); } catch (e) { toast.error(e); } }}><X size={14} /></button></td></tr>)}
      </tbody></table></div></>}
  </Modal>;
}

function BulkServersModal({ open, ids, refs, onClose, onDone }) {
  const [mode, setMode] = useState('add'); const [servers, setServers] = useState([]); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const [newMode, setNewMode] = useState(''); const toast = useToast();
  useEffect(() => { if (open) { setMode('add'); setServers([]); setFrom(''); setTo(''); setNewMode(''); } }, [open]);
  const opts = (refs.servers || []).map((x) => ({ value: x.id, label: `${x.name} (${x.type})` }));
  const run = async () => {
    setBusy(true);
    try {
      const body = { ids, mode, servers, from: from ? Number(from) : undefined, to: to ? Number(to) : undefined, new_mode: newMode || undefined };
      if ((mode === 'add' || mode === 'remove') && !servers.length) throw new Error('Choisissez au moins un serveur');
      if (mode === 'move' && (!from || !to || from === to)) throw new Error('Choisissez un serveur de départ et un serveur d\'arrivée différents');
      const r = await post('/streams/bulk-servers', body);
      toast.success(t('{0} flux : répartition appliquée (démarrage / arrêt sur les serveurs concernés en cours)', r.count)); onDone();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return <Modal open={open} onClose={onClose} title={t('Serveurs — {0} flux sélectionné(s)', ids.length)} footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={run}><Server size={15} />{t('Appliquer')}</button></>}>
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[['add', t('Ajouter un serveur')], ['remove', t('Retirer un serveur')], ['move', t('Déplacer')], ['set', t('Remplacer la liste')]].map(([v, l]) => <button key={v} type="button" onClick={() => setMode(v)} className={`rounded-lg border px-3 py-2 text-sm ${mode === v ? 'border-accent bg-accent/15 text-white' : 'border-line bg-bg-3 text-slate-300 hover:border-slate-500'}`}>{l}</button>)}
      </div>
      {mode === 'move' ? <div className="grid sm:grid-cols-2 gap-3">
        <Field label={t('Depuis le serveur')}><Select value={from} onChange={(e) => setFrom(e.target.value)} placeholder="—" options={opts} /></Field>
        <Field label={t('Vers le serveur')}><Select value={to} onChange={(e) => setTo(e.target.value)} placeholder="—" options={opts} /></Field>
        <p className="sm:col-span-2 text-xs text-slate-500">{t('Les flux qui tournent sur le serveur de départ sont arrêtés là-bas et démarrés sur le serveur d\'arrivée. Un flux « sans serveur coché » est considéré comme sur le main.')}</p>
      </div> : <Field label={mode === 'add' ? t('Serveur(s) à ajouter') : mode === 'remove' ? t('Serveur(s) à retirer') : t('Nouvelle liste (vide = n\'importe quel serveur)')}><MultiSelect options={opts} value={servers} onChange={setServers} /></Field>}
      {mode !== 'remove' && <Field label={t('Mode sur le(s) serveur(s) concerné(s)')} hint={t('Actif = le flux tourne en permanence sur ce serveur ; On-demand = démarré au premier spectateur. Inchangé = mode déjà défini sur le flux, sinon son réglage global.')}><Select value={newMode} onChange={(e) => setNewMode(e.target.value)} options={[{ value: '', label: t('— inchangé / réglage global —') }, { value: 'active', label: t('Actif (permanent)') }, { value: 'on_demand', label: t('On-demand') }]} /></Field>}
      <p className="text-xs text-slate-500">{t('La répartition est appliquée immédiatement : les flux permanents ou déjà en cours sont démarrés sur les nouveaux serveurs et arrêtés sur ceux retirés. Résultat visible dans la colonne serveurs (● main → ● edge) après quelques secondes.')}</p>
    </div>
  </Modal>;
}

function BulkEditModal({ open, ids, refs, onClose, onDone }) {
  const [f, setF] = useState({}); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => { if (open) setF({ catMode: 'add', category_ids: [], bqMode: 'add', bouquet_ids: [], server_modes: {}, restart: false }); }, [open]);
  const run = async () => {
    setBusy(true);
    try {
      const set = {};
      if (f.category_ids.length) set[f.catMode === 'set' ? 'category_ids' : f.catMode === 'remove' ? 'remove_category_ids' : 'add_category_ids'] = f.category_ids;
      const patch = Object.fromEntries(Object.entries(f.server_modes || {}).filter(([, v]) => v && v !== '__')); if (Object.keys(patch).length) set.server_modes_patch = patch;
      if (f.profile !== undefined) set.transcode_profile_id = f.profile || null;
      if (f.on_demand !== undefined) set.on_demand = f.on_demand === 'true';
      if (f.enabled !== undefined) set.enabled = f.enabled === 'true';
      if (f.user_agent !== undefined) set.user_agent = f.user_agent;
      if (f.epg_source_id !== undefined) set.epg_source_id = f.epg_source_id || null;
      // catch-up : désactiver = 0 heure ; activer = durée choisie (jours ou heures) ; le serveur d'enregistrement se règle à part
      if (f.catchup === 'off') set.tv_archive_hours = 0;
      if (f.catchup === 'on') { const n = Math.max(1, Math.round(Number(f.catchupN) || 1)); set.tv_archive_hours = n * (f.catchupUnit === 'h' ? 1 : 24); }
      if (f.archServer !== undefined) set.tv_archive_server_id = f.archServer || null;
      const bouquets = f.bouquet_ids.length ? { [f.bqMode]: f.bouquet_ids } : undefined;
      const r = await post('/streams/bulk-edit', { ids, set, bouquets, restart: f.restart });
      toast.success(t('{0} stream(s) modifié(s)', r.count)); onDone();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const modeSel = (k, opts) => <Select className="!w-36" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} options={opts} />;
  return <Modal open={open} onClose={onClose} title={t('Modifier {0} stream(s)', ids.length)} size="lg" footer={<><Toggle checked={!!f.restart} onChange={(v) => setF({ ...f, restart: v })} label={t('Redémarrer les flux en cours')} /><span className="flex-1" /><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={run}><Settings2 size={15} />{t('Appliquer')}</button></>}>
    <p className="text-xs text-slate-500 mb-4">{t('Seuls les champs renseignés sont modifiés ; les autres restent inchangés.')}</p>
    <div className="grid sm:grid-cols-2 gap-4">
      <Field label={<span className="flex items-center gap-2">{t('Catégories')} {modeSel('catMode', [{ value: 'add', label: t('Ajouter') }, { value: 'remove', label: t('Retirer') }, { value: 'set', label: t('Remplacer') }])}</span>}><MultiSelect options={refs.categories.map((c) => ({ value: c.id, label: c.name }))} value={f.category_ids || []} onChange={(v) => setF({ ...f, category_ids: v })} /></Field>
      <Field label={<span className="flex items-center gap-2">{t('Bouquets')} {modeSel('bqMode', [{ value: 'add', label: t('Ajouter') }, { value: 'remove', label: t('Retirer') }, { value: 'set', label: t('Remplacer') }])}</span>}><MultiSelect options={refs.bouquets.map((b) => ({ value: b.id, label: b.name }))} value={f.bouquet_ids || []} onChange={(v) => setF({ ...f, bouquet_ids: v })} /></Field>
      <Field label={t('Serveurs (mode par serveur)')} hint={t('Pour chaque serveur : inchangé, Actif (permanent), On-demand ou Retirer (ne diffuse plus ce flux). Appliqué à chaque stream sélectionné sans toucher aux autres serveurs.')}>
        <div className="space-y-1.5">{refs.servers.map((x) => <div key={x.id} className="flex items-center gap-2 text-sm"><span className="flex-1 truncate">{x.name} <Badge color={x.type === 'main' ? 'purple' : 'blue'}>{x.type}</Badge></span>
          <Select className="!w-40" value={f.server_modes?.[String(x.id)] || '__'} onChange={(e) => setF({ ...f, server_modes: { ...(f.server_modes || {}), [String(x.id)]: e.target.value } })} options={[{ value: '__', label: t('— inchangé —') }, { value: 'active', label: t('Actif (permanent)') }, { value: 'on_demand', label: t('On-demand') }, { value: 'off', label: t('Retirer') }]} /></div>)}</div>
      </Field>
      <div className="space-y-3">
        <Field label={t('Profil de transcodage')}><Select value={f.profile ?? '__'} onChange={(e) => setF({ ...f, profile: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: '', label: t('Copy (aucun)') }, ...refs.profiles.map((p) => ({ value: p.id, label: p.name }))]} /></Field>
        <Field label={t('Mode')}><Select value={f.on_demand ?? '__'} onChange={(e) => setF({ ...f, on_demand: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: 'true', label: t('On-demand') }, { value: 'false', label: t('Permanent') }]} /></Field>
        <Field label={t('Activé')}><Select value={f.enabled ?? '__'} onChange={(e) => setF({ ...f, enabled: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: 'true', label: t('Oui') }, { value: 'false', label: t('Non') }]} /></Field>
        <Field label={t('Source EPG')}><Select value={f.epg_source_id ?? '__'} onChange={(e) => setF({ ...f, epg_source_id: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: '', label: t('Toutes') }, ...refs.epgSources.map((x) => ({ value: x.id, label: x.name }))]} /></Field>
        <Field label={t('User-Agent')} hint={t('Vide = inchangé')}><Input value={f.user_agent ?? ''} onChange={(e) => setF({ ...f, user_agent: e.target.value || undefined })} /></Field>
      </div>
      <div className="sm:col-span-2 border-t border-line pt-3 grid sm:grid-cols-3 gap-3">
        <Field label={t('Catch-up / replay')}><Select value={f.catchup ?? '__'} onChange={(e) => setF({ ...f, catchup: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: 'on', label: t('Activer') }, { value: 'off', label: t('Désactiver') }]} /></Field>
        <Field label={t('Durée conservée')} hint={f.catchup === 'on' ? '' : t('Choisissez « Activer » pour régler la durée')}><div className="flex gap-2"><Input type="number" min={1} disabled={f.catchup !== 'on'} value={f.catchupN ?? 1} onChange={(e) => setF({ ...f, catchupN: e.target.value })} aria-label={t('Durée conservée')} /><Select className="!w-28" disabled={f.catchup !== 'on'} value={f.catchupUnit || 'd'} onChange={(e) => setF({ ...f, catchupUnit: e.target.value })} aria-label={t('Unité')} options={[{ value: 'd', label: t('jour(s)') }, { value: 'h', label: t('heure(s)') }]} /></div></Field>
        <Field label={t('Serveur d\'enregistrement')}><Select value={f.archServer ?? '__'} onChange={(e) => setF({ ...f, archServer: e.target.value === '__' ? undefined : e.target.value })} options={[{ value: '__', label: t('— inchangé —') }, { value: '', label: t('Tous les serveurs diffuseurs') }, ...refs.servers.map((x) => ({ value: String(x.id), label: `${x.name} (${x.type})` }))]} /></Field>
        {f.catchup === 'off' && <p className="sm:col-span-3 text-xs text-amber-400">{t('Désactiver arrête l\'enregistrement de ces chaînes. Les fichiers déjà enregistrés sont supprimés par le nettoyage automatique.')}</p>}
      </div>
    </div>
  </Modal>;
}

export function HlsPlayer({ src, className = '' }) {
  const ref = useRef();
  useEffect(() => {
    if (!src || !ref.current) return;
    const v = ref.current; let hls, dead = false;
    import('hls.js').then(({ default: Hls }) => { // chargé à la demande (600 Ko) uniquement pour l'aperçu
      if (dead) return;
      if (Hls.isSupported()) { hls = new Hls({ lowLatencyMode: true }); hls.loadSource(src); hls.attachMedia(v); hls.on(Hls.Events.MANIFEST_PARSED, () => v.play().catch(() => {})); }
      else { v.src = src; v.play().catch(() => {}); }
    });
    return () => { dead = true; hls?.destroy(); };
  }, [src]);
  return <video ref={ref} controls muted className={`w-full bg-black rounded-lg ${className}`} />;
}

function PreviewModal({ stream, onClose }) {
  const [url, setUrl] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { setUrl(null); setErr(''); if (stream) get(`/streams/${stream.id}/preview`).then((r) => setUrl(r.url)).catch((e) => setErr(e.message)); }, [stream]);
  return <Modal open={!!stream} onClose={onClose} title={t('Aperçu — {0}', stream?.name || '')} size="md">
    {err ? <div className="text-red-400 text-sm">{err}</div> : url ? <HlsPlayer src={url} className="aspect-video" /> : <div className="text-sm text-slate-400 flex items-center gap-2"><Activity size={16} className="animate-pulse" />{t('Démarrage du flux…')}</div>}
  </Modal>;
}

function ImportM3uModal({ open, refs, onClose, onDone }) {
  const [f, setF] = useState({ content: '', url: '', category: '', on_demand: true, transcode_profile_id: '' });
  const [busy, setBusy] = useState(false); const toast = useToast();
  const run = async () => {
    setBusy(true);
    try { const r = await post('/streams/import-m3u', { ...f, transcode_profile_id: f.transcode_profile_id || null, category: f.category || undefined }); toast.success(t('{0} chaînes en cours d\'import', r.count)); onDone(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const onFile = async (e) => { const file = e.target.files[0]; if (file) setF({ ...f, content: await file.text() }); };
  return <Modal open={open} onClose={onClose} title={t('Importer une playlist M3U')} footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={run}>{t('Importer')}</button></>}>
    <div className="space-y-4">
      <Field label={t('URL de la playlist')}><Input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="http://…/playlist.m3u" /></Field>
      <Field label={t('ou fichier / contenu collé')}><input type="file" accept=".m3u,.m3u8,.txt" onChange={onFile} className="text-sm mb-2" /><Textarea rows={6} value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} placeholder="#EXTM3U…" /></Field>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('Catégorie forcée')} hint={t('Vide = group-title de la playlist')}><Input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field>
        <Field label={t('Profil de transcodage')}><Select value={f.transcode_profile_id} onChange={(e) => setF({ ...f, transcode_profile_id: e.target.value })} placeholder={t('Copy')} options={refs.profiles.map((p) => ({ value: p.id, label: p.name }))} /></Field>
      </div>
      <Toggle checked={f.on_demand} onChange={(v) => setF({ ...f, on_demand: v })} label={t('On-demand')} />
    </div>
  </Modal>;
}

/** Carte d'une source scannée : pistes + sélection du mappage */
function SourceCard({ si, map, onMap }) {
  const m = map || {};
  const vids = (si.streams || []).filter((t) => t.type === 'video'), auds = (si.streams || []).filter((t) => t.type === 'audio'), subs = (si.streams || []).filter((t) => t.type === 'subtitle');
  const desc = (tr) => tr.type === 'video' ? `#${tr.index} ${tr.codec}${tr.profile ? ` (${tr.profile})` : ''} ${tr.width}x${tr.height} ${tr.fps} FPS${tr.interlaced ? t(' entrelacé') : ''}${tr.hdr ? ' HDR' : ''}${tr.bitrate ? ` · ${tr.bitrate} kbps` : ''}` : `#${tr.index} ${tr.codec}${tr.channels ? ` ${tr.channels}ch` : ''}${tr.lang ? ` [${tr.lang}]` : ''}${tr.title ? ` ${tr.title}` : ''}${tr.bitrate ? ` · ${tr.bitrate} kbps` : ''}`;
  return <div className={`rounded-lg border p-3 text-sm ${si.ok ? 'border-line bg-bg-3' : 'border-red-500/40 bg-red-500/5'}`}>
    <div className="flex flex-wrap items-center gap-2 mb-2"><Badge color="blue">{t('Source')} {si.index + 1}</Badge><span className="font-mono text-xs text-slate-400 truncate flex-1" title={si.url}>{si.url}</span>{si.ok ? <><Badge color="green">{si.quality || 'OK'}</Badge>{si.bitrate ? <Badge>{si.bitrate} kbps</Badge> : null}<span className="text-xs text-slate-500">{si.format} · {si.probe_ms} ms</span></> : <Badge color="red">{si.error || t('échec')}</Badge>}</div>
    {si.ok && <div className="grid md:grid-cols-3 gap-3">
      <div><div className="label">{t('Vidéo')}</div>{vids.map((t) => <label key={t.index} className="flex items-start gap-2 text-xs py-0.5 cursor-pointer"><input type="radio" name={`v${si.index}`} className="accent-indigo-500 mt-0.5" checked={m.video === t.index || (m.video == null && t === vids[0])} onChange={() => onMap({ ...m, video: t.index })} /><span>{desc(t)}</span></label>)}{!vids.length && <span className="text-xs text-slate-500">aucune</span>}</div>
      <div><div className="label">{t('Audio (plusieurs possibles)')}</div>{auds.map((t) => <label key={t.index} className="flex items-start gap-2 text-xs py-0.5 cursor-pointer"><input type="checkbox" className="accent-indigo-500 mt-0.5" checked={m.audio ? m.audio.includes(t.index) : t === (auds.find((a) => a.default) || auds[0])} onChange={(e) => { const cur = m.audio || [(auds.find((a) => a.default) || auds[0])?.index].filter((x) => x != null); onMap({ ...m, video: m.video ?? vids[0]?.index, audio: e.target.checked ? [...new Set([...cur, t.index])] : cur.filter((x) => x !== t.index) }); }} /><span>{desc(t)}</span></label>)}{!auds.length && <span className="text-xs text-slate-500">aucun</span>}</div>
      <div><div className="label">{t('Sous-titres')}</div>{subs.map((t) => <label key={t.index} className="flex items-start gap-2 text-xs py-0.5 cursor-pointer"><input type="checkbox" className="accent-indigo-500 mt-0.5" checked={(m.subtitle || []).includes(t.index)} onChange={(e) => onMap({ ...m, video: m.video ?? vids[0]?.index, subtitle: e.target.checked ? [...(m.subtitle || []), t.index] : (m.subtitle || []).filter((x) => x !== t.index) })} /><span>{desc(t)}</span></label>)}{!subs.length && <span className="text-xs text-slate-500">aucun</span>}</div>
    </div>}
    {map && <button className="text-xs text-slate-400 hover:text-white mt-2" onClick={() => onMap(undefined)}>{t('réinitialiser le mappage (auto)')}</button>}
  </div>;
}

function LogModal({ stream, onClose }) {
  const [log, setLog] = useState('');
  const [test, setTest] = useState(null); const [testing, setTesting] = useState(false);
  const load = () => get(`/streams/${stream.id}/log`).then((r) => setLog((r.server_id ? `# serveur ${r.server_id}\n` : '') + (r.error ? `# ${r.error}\n` : '') + (r.log || t('(vide — le flux ne tourne sur aucun serveur)'))));
  const runTest = async () => { setTesting(true); try { setTest(await get(`/streams/${stream.id}/play-test`)); } catch (e) { toast.error(e); } finally { setTesting(false); } };
  useEffect(() => { if (stream) { setLog(t('Chargement…')); setTest(null); load(); } }, [stream]);
  return <Modal open={!!stream} onClose={onClose} title={`Log FFmpeg — ${stream?.name || ''}`} size="lg" footer={<><button className="btn-secondary" disabled={testing} onClick={runTest}><Radar size={14} className={testing ? 'animate-spin' : ''} />{testing ? t('Test en cours…') : t('Tester la lecture (comme une app)')}</button><button className="btn-secondary" onClick={load}>{t('Rafraîchir')}</button></>}>
    {test && <div className="mb-3 rounded-lg border border-line bg-bg-2/60 p-3 text-xs">
      {test.error ? <div className="text-red-400">{test.error}</div> : <>
        <div className="text-slate-400 mb-2">{t('Line utilisée :')} <b className="text-slate-200">{test.line}</b> {t('· URL donnée aux apps :')} <span className="font-mono">{test.app_url}</span></div>
        <table className="w-full"><thead><tr className="text-slate-500 text-left"><th className="py-1 pr-2">{t('Serveur')}</th><th className="pr-2">{t('Format')}</th><th className="pr-2">HTTP</th><th className="pr-2">{t('Octets / 5 s')}</th><th>{t('Verdict')}</th></tr></thead><tbody>
          {test.results.map((r, i) => <tr key={i} className="border-t border-line/50 align-top"><td className="py-1 pr-2">{r.server} {r.running ? <span className="text-emerald-400">{t('● exécute')}</span> : <span className="text-slate-500">○</span>}</td><td className="pr-2 font-mono">{r.ext}</td><td className="pr-2 font-mono">{r.status || '—'}</td><td className="pr-2 font-mono">{r.bytes.toLocaleString()} ({r.ms} ms)</td><td className={r.verdict === 'OK' ? 'text-emerald-400' : 'text-amber-300'}>{r.verdict}<div className="font-mono text-[10px] text-slate-500 break-all">{r.url}</div></td></tr>)}
        </tbody></table>
      </>}
    </div>}
    <pre className="bg-black rounded-lg p-3 text-[11px] font-mono h-[60vh] overflow-auto text-emerald-200 whitespace-pre-wrap">{log}</pre>
  </Modal>;
}


/** Programme EPG en cours (survol) : icône TV à côté du nom, popover avec en cours + suivant, chargé à la demande */
const npCache = new Map();
function NowPlaying({ id }) {
  const [open, setOpen] = useState(null); const [d, setD] = useState(() => npCache.get(id)?.d ?? undefined);
  const load = () => { const c = npCache.get(id); if (c && Date.now() - c.at < 60000) { setD(c.d); return; } get(`/streams/now-playing?ids=${id}`).then((r) => { const v = r[id] || null; npCache.set(id, { d: v, at: Date.now() }); setD(v); }).catch(() => setD(null)); };
  const pct = d ? Math.min(100, Math.max(0, Math.round((Date.now() - new Date(d.start_at)) / (new Date(d.stop_at) - new Date(d.start_at)) * 100))) : 0;
  const hm = (x) => new Date(x).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return <span className="relative inline-flex shrink-0" onMouseEnter={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOpen({ x: Math.min(r.left, window.innerWidth - 300), y: r.bottom + 6 }); load(); }} onMouseLeave={() => setOpen(null)}>
    <Tv size={13} className="text-slate-500 hover:text-accent cursor-help" />
    {open && <div className="fixed z-50 w-72 card p-3 text-xs shadow-xl font-normal whitespace-normal" style={{ left: open.x, top: open.y }}>
      {d === undefined ? <span className="text-slate-500">{t('chargement…')}</span> : !d ? <span className="text-slate-500">{t('Aucun programme EPG en ce moment')}</span> : <>
        <div className="text-[10px] uppercase tracking-wide text-slate-500">{t('En ce moment')} · {hm(d.start_at)} – {hm(d.stop_at)}</div>
        <div className="font-semibold text-sm mt-0.5">{d.title}</div>
        {d.category && <div className="text-slate-500">{d.category}</div>}
        <div className="h-1 rounded bg-bg-4 mt-1.5 overflow-hidden"><div className="h-full bg-accent" style={{ width: `${pct}%` }} /></div>
        {d.description && <p className="text-slate-400 mt-1.5 line-clamp-3">{d.description}</p>}
        {d.next_title && <div className="mt-2 pt-2 border-t border-line/60"><span className="text-[10px] uppercase tracking-wide text-slate-500">{t('Ensuite')} · {hm(d.next_start)}</span><div className="text-slate-300">{d.next_title}</div></div>}
      </>}
    </div>}
  </span>;
}

/** Enregistrements catch-up d'une chaîne : programmes couverts, plages continues, serveurs, suppression */
function ArchiveModal({ stream, onClose }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [tab, setTab] = useState('programmes'); const [busy, setBusy] = useState(false); const [rec, setRec] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = () => { if (!stream) return; setD(null); setErr(''); get(`/streams/${stream.id}/archive`).then(setD).catch((e) => setErr(e.message)); };
  useEffect(() => { load(); }, [stream?.id]);
  const dt = (x) => new Date(x).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const dur = (sec) => { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`; };
  const del = async (from, to, sid, label) => {
    if (!(await confirm(t('Supprimer l\'enregistrement « {0} » ?', label)))) return;
    setBusy(true); try { const r = await del_(`/streams/${stream.id}/archive?from=${from}&to=${to}&server_id=${sid || ''}`); toast.success(t('{0} segment(s) supprimé(s)', r.deleted)); load(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const srvName = (sid) => d?.servers.find((x) => x.id === sid)?.name || `#${sid}`;
  const Q = { off: t('copie'), light: t('légère 720p'), strong: t('forte 540p') };
  return <>
    <Modal open={!!stream} onClose={onClose} title={t('Enregistrements — {0}', stream?.name || '')} size="lg">
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!d && !err && <div className="text-sm text-slate-500 flex items-center gap-2"><Activity size={16} className="animate-pulse" />{t('Lecture des archives…')}</div>}
      {d && <div className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-2 text-xs">
          <Badge color="amber">{t('{0} h conservées', d.stream.hours)}</Badge><Badge>{t('compression : {0}', Q[d.stream.quality] || d.stream.quality)}</Badge><Badge>{t('total {0}', fmtBytes(d.total_size))}</Badge>
          {(d.servers || []).map((s) => <Badge key={s.id} color={s.error ? 'red' : s.archiver?.running ? 'green' : 'gray'} title={s.error || ''}>{s.name} · {s.error ? t('injoignable') : `${s.segments} seg · ${fmtBytes(s.size)}`}{s.archiver?.running ? ` · ${t('enregistre')}` : s.archiver?.suspended ? ` · ${t('suspendu (disque)')}` : ''}</Badge>)}
          <button className="btn-icon ml-auto" title={t('Actualiser')} onClick={load}><RotateCw size={14} /></button>
        </div>
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'programmes', label: t('Programmes ({0})', d.programmes.length) }, { value: 'ranges', label: t('Plages continues ({0})', d.ranges.length) }]} />
        {tab === 'programmes' && (!d.programmes.length ? <p className="text-slate-500">{d.ranges.length ? t('Aucun programme EPG connu sur la période enregistrée (associez un EPG à la chaîne pour voir les émissions).') : t('Aucun enregistrement pour le moment. L\'archiveur démarre dès que la chaîne diffuse ; les segments apparaissent au bout d\'une minute.')}</p>
          : <div className="overflow-x-auto max-h-[55vh]"><table className="w-full text-sm"><thead><tr><th className="th">{t('Programme')}</th><th className="th">{t('Horaire')}</th><th className="th">{t('Enregistré')}</th><th className="th">{t('Taille')}</th><th className="th"></th></tr></thead>
            <tbody>{d.programmes.slice().reverse().map((p, i) => <tr key={i} className="hover:bg-bg-3/60"><td className="td"><div className="font-medium">{p.title || '—'}</div>{p.category && <div className="text-xs text-slate-500">{p.category}</div>}</td>
              <td className="td text-xs whitespace-nowrap">{dt(p.start)} → {new Date(p.stop).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}<div className="text-slate-500">{dur(p.duration_s)}</div></td>
              <td className="td"><div className="flex items-center gap-2"><div className="w-20 h-1.5 rounded bg-bg-4 overflow-hidden"><div className={`h-full ${p.covered_pct >= 95 ? 'bg-emerald-400' : 'bg-amber-400'}`} style={{ width: `${p.covered_pct}%` }} /></div><span className="text-xs">{p.covered_pct} %</span></div></td>
              <td className="td text-xs">{fmtBytes(p.size)}</td>
              <td className="td text-right whitespace-nowrap"><button className="btn-icon text-emerald-400" title={t('Enregistrer en VOD (devient un film)')} onClick={() => setRec({ stream_id: stream.id, stream_name: stream.name, start: p.start, end: p.stop, title: p.title || stream.name, plot: p.description || '' })}><Film size={14} /></button><button className="btn-icon text-red-400" disabled={busy} title={t('Supprimer cet enregistrement')} onClick={() => del(Math.floor(new Date(p.start) / 1000), Math.floor(new Date(p.stop) / 1000) - 1, p.server_id, p.title || dt(p.start))}><Trash2 size={14} /></button></td></tr>)}</tbody></table></div>)}
        {tab === 'ranges' && (!d.ranges.length ? <p className="text-slate-500">{t('Aucun segment.')}</p>
          : <div className="overflow-x-auto max-h-[55vh]"><table className="w-full text-sm"><thead><tr><th className="th">{t('Début')}</th><th className="th">{t('Fin')}</th><th className="th">{t('Durée')}</th><th className="th">{t('Segments')}</th><th className="th">{t('Taille')}</th><th className="th">{t('Serveur')}</th><th className="th"></th></tr></thead>
            <tbody>{d.ranges.slice().reverse().map((r, i) => <tr key={i} className="hover:bg-bg-3/60"><td className="td text-xs">{dt(r.start)}</td><td className="td text-xs">{dt(r.end)}</td><td className="td text-xs">{dur(r.duration_s)}</td><td className="td text-xs">{r.segments}</td><td className="td text-xs">{fmtBytes(r.size)}</td><td className="td text-xs">{srvName(r.server_id)}</td>
              <td className="td text-right whitespace-nowrap"><button className="btn-icon text-emerald-400" title={t('Enregistrer cette plage en VOD (12 h maximum)')} onClick={() => setRec({ stream_id: stream.id, stream_name: stream.name, start: r.start, end: r.end, title: stream.name })}><Film size={14} /></button><button className="btn-icon text-red-400" disabled={busy} title={t('Supprimer cette plage')} onClick={() => del(r.start_t, r.end_t, r.server_id, `${dt(r.start)} → ${dt(r.end)}`)}><Trash2 size={14} /></button></td></tr>)}</tbody></table></div>)}
        <p className="text-xs text-slate-500">{t('Les apps compatibles catch-up (TiviMate, Smarters, XCIPTV…) proposent ces émissions dans le guide de la chaîne ; la rétention supprime automatiquement les segments plus vieux que {0} h.', d.stream.hours)}</p>
      </div>}
    </Modal>
    <RecordingForm data={rec} onClose={() => setRec(null)} />
    {confirmDialog}
  </>;
}
