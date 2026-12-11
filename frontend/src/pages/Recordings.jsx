import { t, locale } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Trash2, Play, Circle, X } from 'lucide-react';
import { get, post, del, fmtBytes, getAccess } from '../lib/api.js';
import SearchSelect from '../components/SearchSelect.jsx';
import { Modal, Field, Input, MultiSelect, Badge, PageHeader, useToast, useConfirm, Empty } from '../components/ui.jsx';

const toLocal = (d) => { const x = new Date(d); return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
const STATUS = { waiting: ['amber', 'En attente'], recording: ['red', 'Enregistrement'], complete: ['green', 'Terminé'], failed: ['gray', 'Échec'] };

/**
 * Formulaire d'enregistrement, partagé par la page Recordings (« Créer »), le Guide TV (« Enregistrer ») et l'archive d'une chaîne (« Enregistrer en VOD »).
 * data = { stream_id?, stream_name?, start, end, title?, plot? } ; un créneau déjà terminé est récupéré dans l'archive catch-up.
 */
export function RecordingForm({ data, onClose, onSaved }) {
  const [f, setF] = useState(null); const [streams, setStreams] = useState([]); const [cats, setCats] = useState([]); const [bouquets, setBouquets] = useState([]); const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!data) { setF(null); return; }
    setF({ stream_id: data.stream_id || '', title: data.title || '', plot: data.plot || '', start: toLocal(data.start || Date.now()), end: toLocal(data.end || Date.now() + 3600e3), category_ids: [], bouquet_ids: [] });
    get('/categories?limit=1000&f_type=movie').then((r) => setCats(r.rows)).catch(() => {});
    get('/bouquets/available/list').then(setBouquets).catch(() => {});
    if (!data.stream_id) get('/streams?limit=50000&sort=name&dir=asc').then((r) => setStreams(r.rows.map((s) => ({ value: s.id, label: s.name })))).catch(() => {});
  }, [data]);
  if (!f || !data) return null;
  const start = new Date(f.start), end = new Date(f.end); const past = end <= Date.now(); const valid = f.stream_id && f.title.trim() && end > start;
  const save = async () => {
    setBusy(true);
    try { await post('/recordings', { stream_id: Number(f.stream_id), title: f.title.trim(), plot: f.plot, start_at: start.toISOString(), end_at: end.toISOString(), category_ids: f.category_ids.map(Number), bouquet_ids: f.bouquet_ids.map(Number) }); toast.success(past ? t('Récupération dans l\'archive lancée') : t('Enregistrement programmé')); onSaved?.(); onClose(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return <Modal open={!!data} onClose={onClose} title={past ? t('Enregistrer en VOD (programme déjà diffusé)') : t('Programmer un enregistrement')}
    footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy || !valid} onClick={save}><Circle size={14} />{t('Enregistrer')}</button></>}>
    <div className="grid sm:grid-cols-2 gap-3">
      <Field label={t('Chaîne')} className="sm:col-span-2">{data.stream_id ? <Input value={data.stream_name || `#${data.stream_id}`} disabled /> : <SearchSelect value={f.stream_id} onChange={(v) => setF({ ...f, stream_id: v })} options={streams} placeholder={t('Rechercher une chaîne…')} />}</Field>
      <Field label={t('Début')}><Input type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
      <Field label={t('Fin')} hint={end > start ? fmtDur(end - start) : t('la fin doit être après le début')}><Input type="datetime-local" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      <Field label={t('Titre du film créé')} className="sm:col-span-2"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <Field label={t('Catégories')}><MultiSelect options={cats.map((c) => ({ value: c.id, label: c.name }))} value={f.category_ids} onChange={(v) => setF({ ...f, category_ids: v })} placeholder={t('Rechercher une catégorie…')} /></Field>
      <Field label={t('Bouquets')}><MultiSelect options={bouquets.map((b) => ({ value: b.id, label: b.name }))} value={f.bouquet_ids} onChange={(v) => setF({ ...f, bouquet_ids: v })} placeholder={t('Rechercher un bouquet…')} /></Field>
      <p className="sm:col-span-2 text-xs text-slate-500">{past ? t('Ce créneau est terminé : il est récupéré dans l\'archive catch-up de la chaîne (catch-up activé et horaire encore conservé), à la minute près.') : start <= Date.now() ? t('Le programme est en cours : l\'enregistrement démarre tout de suite et s\'arrête à l\'heure de fin.') : t('La chaîne est démarrée automatiquement à l\'heure de début, puis le fichier devient un film de la bibliothèque.')}</p>
    </div>
  </Modal>;
}

export default function Recordings() {
  const [rows, setRows] = useState(null); const [form, setForm] = useState(null); const [play, setPlay] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = () => get('/recordings').then(setRows).catch((e) => toast.error(e));
  useEffect(() => { load(); const iv = setInterval(load, 10000); return () => clearInterval(iv); }, []);
  const fmt = (d) => new Date(d).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const remove = async (r, movie) => {
    const msg = r.status === 'complete' ? (movie ? t('Supprimer « {0} », son fichier et le film de la bibliothèque ?', r.title) : t('Retirer « {0} » de cette liste ? Le film reste dans la bibliothèque.', r.title)) : r.status === 'recording' ? t('Arrêter et supprimer l\'enregistrement « {0} » ?', r.title) : t('Supprimer « {0} » ?', r.title);
    if (!(await confirm(msg))) return;
    try { await del(`/recordings/${r.id}${movie ? '?movie=1' : ''}`); load(); } catch (e) { toast.error(e); }
  };
  return <div>
    <PageHeader title={t('Recordings')} sub={t('Un enregistrement transforme un programme en direct en film de la bibliothèque. Depuis le Guide TV (Enregistrer), l\'archive d\'une chaîne (Enregistrer en VOD) ou à la main ici.')}><button className="btn-primary" onClick={() => setForm({})}><Plus size={16} />{t('Créer un enregistrement')}</button></PageHeader>
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm"><thead><tr><th className="th">{t('Date')}</th><th className="th">{t('Durée')}</th><th className="th">{t('Titre')}</th><th className="th">{t('Serveur')}</th><th className="th">{t('Statut')}</th><th className="th">{t('Lecteur')}</th><th className="th text-right">{t('Actions')}</th></tr></thead>
        <tbody>{(rows || []).map((r) => { const [color, label] = STATUS[r.status] || ['gray', r.status]; return <tr key={r.id} className="hover:bg-bg-3/60">
          <td className="td whitespace-nowrap text-xs">{fmt(r.start_at)}</td>
          <td className="td whitespace-nowrap text-xs">{fmtDur(new Date(r.end_at) - new Date(r.start_at))}</td>
          <td className="td"><div className="flex items-center gap-2">{r.stream_logo && <img src={r.stream_logo} alt="" className="w-7 h-7 object-contain shrink-0" loading="lazy" />}<div className="min-w-0"><div className="font-medium truncate">{r.title}</div><div className="text-xs text-slate-500 truncate">{r.stream_name || t('chaîne supprimée')}{r.size > 0 ? ` · ${fmtBytes(Number(r.size))}` : ''}{r.movie_id && r.has_movie ? ` · ${t('film')} #${r.movie_id}` : ''}</div>{r.error && <div className="text-xs text-red-400 whitespace-normal">{r.error}</div>}</div></div></td>
          <td className="td text-xs">{r.server_name || '—'}</td>
          <td className="td"><Badge color={color}>{r.status === 'recording' && <Circle size={8} className="mr-1 fill-current animate-pulse" />}{t(label)}</Badge></td>
          <td className="td">{r.status === 'complete' ? <button className="btn-icon text-emerald-400" title={t('Lire')} onClick={() => setPlay(r)}><Play size={16} /></button> : <span className="text-slate-600">—</span>}</td>
          <td className="td text-right whitespace-nowrap">
            {r.status === 'complete' && r.has_movie && <button className="btn-icon" title={t('Retirer de la liste (le film est conservé)')} onClick={() => remove(r, false)}><X size={16} /></button>}
            <button className="btn-icon text-red-400" title={r.status === 'complete' ? t('Supprimer l\'enregistrement, le fichier et le film') : t('Supprimer')} onClick={() => remove(r, true)}><Trash2 size={16} /></button>
          </td></tr>; })}</tbody></table>
      {rows && !rows.length && <Empty text={t('Aucun enregistrement. Cliquez sur « Créer un enregistrement », ou sur un programme du Guide TV.')} />}
    </div>
    <RecordingForm data={form} onClose={() => setForm(null)} onSaved={load} />
    <Modal open={!!play} onClose={() => setPlay(null)} title={play?.title || ''} size="xl">
      {play && <video controls autoPlay className="w-full max-h-[70vh] bg-black rounded-lg" src={`/api/recordings/${play.id}/play?token=${encodeURIComponent(getAccess() || '')}`} />}
    </Modal>
    {confirmDialog}
  </div>;
}
