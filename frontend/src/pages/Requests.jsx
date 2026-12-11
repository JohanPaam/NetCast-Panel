// Demandes des clients (espace client) : ajouts films / séries, signalements de bugs — suivi de statut, notes, actions groupées
import { t } from '../lib/i18n.js';
import { useState } from 'react';
import { Trash2, Upload, StickyNote, Film, Clapperboard, Tv, MonitorSmartphone, MessageSquareText, ExternalLink, Users } from 'lucide-react';
import { get, put, post, del, fmtDate, getAccess } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Modal, Select, Textarea, Badge, PageHeader, useToast, useConfirm, Field } from '../components/ui.jsx';
import { useTable, DataTable } from '../components/DataTable.jsx';

export const KIND_LABEL = { add_movie: [t('Ajout'), t('Film')], add_series: [t('Ajout'), t('Série')], bug_channel: [t('Bug'), t('Chaîne TV')], bug_movie: [t('Bug'), t('Film')], bug_series: [t('Bug'), t('Série')], bug_device: [t('Bug'), t('Appareil')], other: [t('Autre'), ''] };
const KIND_ICON = { add_movie: Film, add_series: Clapperboard, bug_channel: Tv, bug_movie: Film, bug_series: Clapperboard, bug_device: MonitorSmartphone, other: MessageSquareText };
export const STATUS = [['pending', t('En attente'), 'yellow'], ['acknowledged', t('Demande prise en charge'), 'blue'], ['in_progress', t('En cours de traitement'), 'purple'], ['bug_fixed', t('Bug réglé'), 'green'], ['processed', t('Traité'), 'green'], ['added', t('Ajouté'), 'green'], ['unavailable', t('Pas encore dispo'), 'red']];
const STATUS_OPTS = STATUS.map(([value, label]) => ({ value, label }));
const STATUS_CHIPS = [['', t('Tout')], ['pending', t('En attente')], ['acknowledged', t('Prise en charge')], ['in_progress', t('En cours')], ['added', t('Ajouté')], ['bug_fixed', t('Bug réglé')], ['processed', t('Traité')], ['unavailable', t('Pas dispo')]];
const BUG_TYPE = { loop: t('Programme en boucle'), low_quality: t('Qualité basse'), av: t('Bug image / son'), restart: t('Demande redémarrage chaîne') };
// Onglets : filtre `kind` envoyé au serveur (liste séparée par des virgules pour les bugs)
const TABS = [['', t('Global')], ['add_movie', t('Films')], ['add_series', t('Séries')], ['bug_channel,bug_movie,bug_series', t('Bugs')]];
const STATUS_RING = { yellow: 'border-amber-500/50 text-amber-300', blue: 'border-sky-500/50 text-sky-300', purple: 'border-violet-500/50 text-violet-300', green: 'border-emerald-500/50 text-emerald-300', red: 'border-red-500/50 text-red-300' };

export default function Requests() {
  const [kind, setKind] = useState(''); const [status, setStatus] = useState(''); const [sort, setSort] = useState('recent'); const [bulkStatus, setBulkStatus] = useState('');
  const { hasRole } = useAuth(); const [imp, setImp] = useState(false);
  const [note, setNote] = useState(null); const [noteText, setNoteText] = useState(''); const [noteBusy, setNoteBusy] = useState(false);
  const [requesters, setRequesters] = useState(null); // modal groupe
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const table = useTable('/requests', { limit: 25, filters: { kind, status, sort } });
  const patchRow = (r) => table.setRows((rows) => rows.map((x) => (x.id === r.id ? { ...x, ...r } : x)));

  // Mise à jour statut : pour les demandes groupées, met à jour tout le groupe
  const setRowStatus = async (r, st) => {
    try {
      if (r.request_count > 1 && r.tmdb_id) {
        const upd = await put(`/requests/group/${r.tmdb_id}/${r.kind}`, { status: st });
        table.reload();
        toast.success(t('{0} demande(s) mise(s) à jour', upd?.updated ?? r.request_count));
      } else {
        const upd = await put(`/requests/${r.id}`, { status: st });
        patchRow(upd && upd.id ? upd : { ...r, status: st });
        toast.success(t('Statut mis à jour'));
      }
    } catch (e) { toast.error(e); }
  };
  const openNote = (r) => { setNote(r); setNoteText(r.admin_note || ''); };
  const saveNote = async () => { setNoteBusy(true); try { const upd = await put(`/requests/${note.id}`, { admin_note: noteText }); patchRow(upd && upd.id ? upd : { ...note, admin_note: noteText }); setNote(null); toast.success(t('Note enregistrée')); } catch (e) { toast.error(e); } finally { setNoteBusy(false); } };
  const remove = async (r) => {
    const grouped = r.request_count > 1 && r.tmdb_id;
    if (!(await confirm(grouped ? t('Supprimer les {0} demandes regroupées pour « {1} » ?', r.request_count, r.title) : t('Supprimer la demande #{0} ?', r.id)))) return;
    try { await del(`/requests/${r.id}${grouped ? '?group=1' : ''}`); table.reload(); } catch (e) { toast.error(e); }
  };
  const bulkApply = async (ids) => { if (!bulkStatus) return toast.error(t('Choisissez un statut à appliquer')); try { const r = await post('/requests/bulk', { ids, status: bulkStatus }); toast.success(t('{0} demande(s) mise(s) à jour', r.updated ?? ids.length)); table.setSelected(new Set()); table.reload(); } catch (e) { toast.error(e); } };
  const bulkDelete = async (ids) => { if (!(await confirm(t('Supprimer {0} demande(s) ?', ids.length)))) return; try { await post('/requests/bulk-delete', { ids }); table.setSelected(new Set()); table.reload(); } catch (e) { toast.error(e); } };
  const openRequesters = async (r) => {
    setRequesters({ loading: true, title: r.title, kind: r.kind, tmdb_id: r.tmdb_id, rows: [] });
    try {
      const data = await get(`/requests/group/${r.tmdb_id}/${r.kind}`);
      setRequesters((prev) => ({ ...prev, loading: false, rows: Array.isArray(data) ? data : (data.requesters || []) }));
    } catch (e) { toast.error(e); setRequesters(null); }
  };

  const columns = [
    { key: 'id', label: 'ID', width: 60, render: (r) => <span className="font-mono text-slate-400">{r.id}</span> },
    { key: 'updated_at', label: t('Dern. màj'), render: (r) => <span className="text-xs text-slate-400 whitespace-nowrap" title={t('Créée le {0}', fmtDate(r.created_at))}>{fmtDate(r.updated_at || r.created_at)}</span> },
    {
      key: 'username', label: t('Utilisateur'),
      render: (r) => r.request_count > 1
        ? <button className="flex items-center gap-1.5 text-sm font-medium text-accent hover:text-accent/80" onClick={() => openRequesters(r)}>
            <Users size={14} />
            <span>{t('{0} demandeurs', r.request_count)}</span>
          </button>
        : <div className="min-w-0"><div className="font-medium">{r.username}</div>{r.email && <a className="text-xs text-slate-400 hover:text-accent break-all" href={`mailto:${r.email}`}>{r.email}</a>}{r.owner_name && <div className="text-[11px] text-slate-500">{t('Revendeur : {0}', r.owner_name)}</div>}</div>,
    },
    { key: 'kind', label: t('Type / catégorie'), render: (r) => { const [a, b] = KIND_LABEL[r.kind] || [r.kind, '']; const Icon = KIND_ICON[r.kind] || MessageSquareText; return <div className="flex items-center gap-2"><Icon size={15} className="text-slate-400 shrink-0" /><div><div>{a}</div><div className="text-xs text-slate-500">{b}</div></div></div>; } },
    {
      key: 'title', label: t('Titre / chaîne'),
      render: (r) => <div className="flex items-center gap-3 min-w-[180px]">
        {r.poster ? <img src={r.poster} alt="" loading="lazy" className="w-10 h-14 rounded object-cover bg-bg-3 shrink-0" /> : null}
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium break-words">{r.title || r.channel_name || '—'}</span>
            {r.request_count > 1 && <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-bold bg-accent/20 text-accent">×{r.request_count}</span>}
          </div>
          {r.tmdb_id && <a className="text-[11px] text-slate-500 hover:text-accent inline-flex items-center gap-0.5" href={`https://www.themoviedb.org/${r.kind.includes('series') ? 'tv' : 'movie'}/${r.tmdb_id}`} target="_blank" rel="noreferrer">TMDB #{r.tmdb_id}<ExternalLink size={10} /></a>}
        </div>
      </div>,
    },
    { key: 'details', label: t('Détails'), render: (r) => <Details r={r} /> },
    { key: 'status', label: t('Statut'), render: (r) => { const st = STATUS.find(([v]) => v === r.status); return <Select className={`!w-auto !py-1 text-xs ${STATUS_RING[st?.[2]] || ''}`} value={r.status} onChange={(e) => setRowStatus(r, e.target.value)} options={STATUS_OPTS} aria-label={t('Statut')} />; } },
    { key: 'admin_note', label: t('Note'), render: (r) => <button className={`btn-icon ${r.admin_note ? 'text-accent' : ''}`} title={r.admin_note || t('Ajouter une note pour le client')} onClick={() => openNote(r)}><StickyNote size={16} /></button> },
  ];

  return <div>
    <PageHeader title={t('Demandes')} sub={t('Demandes d\'ajout et signalements envoyés depuis l\'espace client')}>
      {hasRole('admin') && <button className="btn-secondary" onClick={() => setImp(true)}><Upload size={15} />{t('Importer (ancien site)')}</button>}
      <a className="btn-secondary" href="/client/" target="_blank" rel="noreferrer"><ExternalLink size={15} />{t('Ouvrir l\'espace client')}</a>
    </PageHeader>
    <ImportModal open={imp} onClose={() => setImp(false)} onDone={() => { setImp(false); table.reload(); }} />
    <div className="flex flex-wrap gap-2 mb-3">{TABS.map(([v, l]) => <button key={v} className={`px-3.5 py-1.5 rounded-lg text-sm font-medium ${kind === v ? 'bg-accent text-white' : 'bg-bg-3 text-slate-300 hover:bg-bg-4'}`} onClick={() => setKind(v)}>{l}</button>)}</div>
    <div className="flex flex-wrap gap-1.5 mb-4">{STATUS_CHIPS.map(([v, l]) => <button key={v} className={`px-2.5 py-1 rounded-md text-xs font-medium ${status === v ? 'bg-accent text-white' : 'bg-bg-3 text-slate-400 hover:bg-bg-4 hover:text-slate-200'}`} onClick={() => setStatus(v)}>{l}</button>)}</div>
    <DataTable table={table} columns={columns} emptyText={t('Aucune demande')} searchPlaceholder={t('Titre, chaîne, utilisateur, e-mail…')}
      toolbar={<>
        <Select className="!w-auto" value={sort} onChange={(e) => setSort(e.target.value)} options={[{ value: 'recent', label: t('Date (Récent)') }, { value: 'oldest', label: t('Date (Ancien)') }]} aria-label={t('Tri')} />
        {table.selected.size > 0 && <Select className="!w-auto" value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} placeholder={t('— Action groupée —')} options={STATUS_OPTS} aria-label={t('Statut à appliquer')} />}
      </>}
      bulk={[{ label: t('Appliquer'), onClick: bulkApply }, { label: t('Supprimer'), danger: true, onClick: bulkDelete }]}
      actions={(r) => <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => remove(r)}><Trash2 size={15} /></button>} />
    <Modal open={!!note} onClose={() => setNote(null)} title={note ? t('Note pour la demande #{0}', note.id) : ''} size="sm" footer={<><button className="btn-secondary" onClick={() => setNote(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={noteBusy} onClick={saveNote}>{t('Enregistrer')}</button></>}>
      {note && <div className="space-y-3 text-sm">
        <div className="text-slate-400">{note.request_count > 1 ? t('{0} demandeurs', note.request_count) : note.username} — <span className="text-slate-200">{note.title || note.channel_name}</span></div>
        {note.request_count > 1 && <p className="text-xs text-slate-500">{t('La note sera visible par les {0} demandeurs de ce titre.', note.request_count)}</p>}
        <Field label={t('Note visible par le client (variable {note} des e-mails)')}><Textarea rows={5} className="!font-sans !text-sm" value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder={t('Ex. Ajouté en VF, disponible dans la catégorie Nouveautés.')} /></Field>
      </div>}
    </Modal>
    <Modal open={!!requesters} onClose={() => setRequesters(null)} title={requesters ? t('Demandeurs — {0}', requesters.title) : ''} size="md">
      {requesters && (requesters.loading
        ? <div className="py-8 text-center text-slate-400 text-sm">{t('Chargement…')}</div>
        : <div className="space-y-2">
            {requesters.rows.length === 0 && <p className="text-slate-400 text-sm">{t('Aucun demandeur trouvé.')}</p>}
            {requesters.rows.map((req) => {
              const st = STATUS.find(([v]) => v === req.status);
              return <div key={req.id} className="flex items-center gap-3 py-2 border-b border-bg-3 last:border-0">
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm">{req.username}</div>
                  <div className="text-xs text-slate-400 break-all">{req.email}</div>
                </div>
                <div className="shrink-0"><Badge color={st?.[2] || 'gray'}>{st?.[1] || req.status}</Badge></div>
                <div className="text-xs text-slate-500 shrink-0 whitespace-nowrap">{fmtDate(req.created_at)}</div>
              </div>;
            })}
          </div>
      )}
    </Modal>
    {confirmDialog}
  </div>;
}

function Details({ r }) {
  const items = [];
  if (r.kind === 'bug_channel' && r.channel_name && r.title) items.push([t('Chaîne'), r.channel_name]);
  if (r.stream_id) items.push(['ID', `#${r.stream_id}`]);
  if (r.year) items.push([t('Année'), r.year]);
  if (r.season) items.push([t('Saison'), r.season]);
  if (r.episode) items.push([t('Épisode'), r.episode]);
  if (r.platform) items.push([t('Plateforme'), r.platform]);
  if (r.bug_type) items.push([t('Type de bug'), BUG_TYPE[r.bug_type] || r.bug_type]);
  const desc = r.description || '';
  return <div className="text-xs space-y-0.5 min-w-[140px] max-w-[260px]">
    {items.map(([k, v]) => <div key={k}><span className="text-accent font-medium">{k} :</span> <span className="text-slate-200">{v}</span></div>)}
    {desc && <div className="text-slate-400 truncate" title={desc}>{desc.length > 80 ? desc.slice(0, 80) + '…' : desc}</div>}
    {!items.length && !desc && <span className="text-slate-500">—</span>}
  </div>;
}

/** Badge de statut réutilisable (Dashboard, etc.) */
export function RequestStatusBadge({ status }) { const st = STATUS.find(([v]) => v === status); return <Badge color={st?.[2] || 'gray'}>{st?.[1] || status}</Badge>; }


/** Import de l'ancien espace client (dump MySQL : tables users + requests) : e-mails des lines + demandes */
function ImportModal({ open, onClose, onDone }) {
  const [file, setFile] = useState(null); const [overwrite, setOverwrite] = useState(false); const [busy, setBusy] = useState(false); const [report, setReport] = useState(null);
  const toast = useToast();
  const run = async (dry) => {
    if (!file) return toast.error(t('Choisissez le fichier .sql / .sql.gz'));
    setBusy(true); setReport(null);
    try {
      const fd = new FormData(); fd.append('file', file); fd.append('dry_run', dry ? '1' : '0'); fd.append('overwrite_emails', overwrite ? '1' : '0');
      const res = await fetch('/api/requests/import', { method: 'POST', headers: { Authorization: 'Bearer ' + getAccess() }, body: fd });
      const j = await res.json(); if (!res.ok) throw new Error(j.error || res.statusText);
      setReport(j); if (!dry) { toast.success(t('{0} demande(s) et {1} e-mail(s) importés', j.requests_imported, j.emails_updated)); onDone(); }
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return <Modal open={open} onClose={onClose} title={t('Importer les demandes et e-mails de l\'ancien site')} size="md"
    footer={<><button className="btn-secondary" onClick={onClose}>{t('Fermer')}</button><button className="btn-secondary" disabled={busy} onClick={() => run(true)}>{t('Simuler')}</button><button className="btn-primary" disabled={busy} onClick={() => run(false)}>{t('Importer')}</button></>}>
    <div className="space-y-3 text-sm">
      <p className="text-slate-400 text-xs">{t('Dump MySQL (phpMyAdmin → Exporter) contenant les tables « users » (username, email, exp_date) et « requests » (user_id, type, category, title, details, tmdb_id, poster_url, status, created_at). Les utilisateurs sont rapprochés des lines par nom d\'utilisateur ; les adresses en @import.com sont ignorées ; les demandes déjà importées ne sont pas dupliquées.')}</p>
      <input type="file" accept=".sql,.gz" className="text-sm" onChange={(e) => setFile(e.target.files?.[0] || null)} />
      <label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" className="accent-indigo-500" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />{t('Remplacer l\'e-mail des lines qui en ont déjà un')}</label>
      {report && <div className="card p-3 text-xs space-y-1 bg-bg-3/50">
        <div className="font-medium">{report.dry_run ? t('Simulation') : t('Import effectué')} — {t('{0} utilisateurs, {1} demandes dans le dump', report.users, report.requests)}</div>
        <div>{t('E-mails : {0} mis à jour, {1} conservés, {2} ignorés (@import.com / invalides)', report.emails_updated, report.emails_kept, report.emails_skipped_import)}</div>
        <div>{t('Demandes : {0} importées, {1} doublons, {2} sans line correspondante, {3} invalides', report.requests_imported, report.requests_duplicates, report.requests_unmatched, report.requests_invalid)}</div>
        {report.errors?.length > 0 && <div className="text-red-400">{t('Lignes en erreur :')} {report.errors.join(' · ')}</div>}
        {report.users_unmatched?.length > 0 && <div className="text-amber-400">{t('Utilisateurs sans line : {0}', report.users_unmatched.slice(0, 30).join(', '))}{report.users_unmatched.length > 30 ? '…' : ''}</div>}
      </div>}
    </div>
  </Modal>;
}
