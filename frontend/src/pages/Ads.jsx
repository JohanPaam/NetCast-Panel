// Pubs : spots .ts insérés dans les chaînes live sans réencodage (bibliothèque, diffusion immédiate, planifications, journal)
import { t } from '../lib/i18n.js';
import { useEffect, useState, useRef } from 'react';
import { Plus, Megaphone, Trash2, Pencil, Loader2, CalendarClock, Square, Play, Pause, AlertCircle } from 'lucide-react';
import { get, post, put, del, api, fmtDate, fmtBytes } from '../lib/api.js';
import { Modal, Field, Input, Select, Toggle, Badge, PageHeader, Tabs, Empty, MultiSelect, useToast, useConfirm } from '../components/ui.jsx';

const DAYS = [[1, t('Lun')], [2, t('Mar')], [3, t('Mer')], [4, t('Jeu')], [5, t('Ven')], [6, t('Sam')], [0, t('Dim')]];
const fmtSecs = (s) => { s = Math.round(Number(s) || 0); return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`; };
const toLocalInput = (d) => { if (!d) return ''; const x = new Date(d); const p = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`; };

/** Cibles : toutes les chaînes / catégories / chaînes au choix */
function TargetsPicker({ value, onChange, refs }) {
  const mode = value?.mode || 'all'; const ids = value?.ids || [];
  const set = (patch) => onChange({ mode, ids, ...patch });
  const streamOpts = refs.streams.map((s) => ({ value: s.id, label: `${s.name}${s.category_name ? ` — ${s.category_name}` : ''}` }));
  const catOpts = refs.categories.map((c) => ({ value: c.id, label: c.name }));
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      {[['all', t('Toutes les chaînes')], ['categories', t('Catégories')], ['streams', t('Chaînes au choix')]].map(([m, l]) => <button key={m} type="button" className={`btn-secondary !py-1 ${mode === m ? '!bg-accent !border-accent !text-white' : ''}`} onClick={() => set({ mode: m, ids: [] })}>{l}</button>)}
    </div>
    {mode === 'categories' && <MultiSelect options={catOpts} value={ids} onChange={(v) => set({ ids: v })} placeholder={t('Rechercher une catégorie…')} />}
    {mode === 'streams' && <MultiSelect options={streamOpts} value={ids} onChange={(v) => set({ ids: v })} placeholder={t('Rechercher une chaîne…')} />}
    {mode === 'all' && <p className="text-xs text-slate-500">{t('La pub sera insérée sur toutes les chaînes live activées (radios exclues).')}</p>}
  </div>;
}
const targetsLabel = (tg, refs) => {
  if (!tg || tg.mode === 'all') return t('Toutes les chaînes');
  const names = (tg.ids || []).map((id) => (tg.mode === 'categories' ? refs.categories.find((c) => c.id === Number(id))?.name : refs.streams.find((s) => s.id === Number(id))?.name) || `#${id}`);
  return `${tg.mode === 'categories' ? t('Catégories') : t('Chaînes')} : ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` +${names.length - 4}` : ''}`;
};

export default function Ads() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [tab, setTab] = useState('library');
  const [ads, setAds] = useState([]); const [active, setActive] = useState({});
  const [schedules, setSchedules] = useState([]); const [runs, setRuns] = useState([]);
  const [refs, setRefs] = useState({ streams: [], categories: [] });
  const [upload, setUpload] = useState(null); const [busy, setBusy] = useState(false); const fileRef = useRef();
  const [send, setSend] = useState(null); const [rename, setRename] = useState(null); const [sched, setSched] = useState(null);
  const [now, setNow] = useState(Date.now());

  const loadAds = () => get('/ads').then((r) => { setAds(r.ads); setActive(r.active || {}); }).catch((e) => toast.error(e));
  const loadSched = () => get('/ads/schedules').then(setSchedules).catch(() => {});
  const loadRuns = () => get('/ads/runs').then(setRuns).catch(() => {});
  useEffect(() => { loadAds(); loadSched(); loadRuns(); Promise.all([get('/streams?limit=50000&sort=stream_order&dir=asc&f_is_radio=false'), get('/categories?limit=5000&f_type=live')]).then(([s, c]) => setRefs({ streams: s.rows || [], categories: c.rows || c || [] })).catch(() => {}); }, []);
  useEffect(() => { const i = setInterval(() => { setNow(Date.now()); get('/ads/active').then(setActive).catch(() => {}); if (ads.some((a) => a.status === 'preparing')) loadAds(); }, 5000); return () => clearInterval(i); }, [ads]);

  const doUpload = async () => {
    const file = fileRef.current?.files?.[0]; if (!file) return toast.error(t('Choisissez un fichier'));
    setBusy(true);
    try { const fd = new FormData(); fd.append('name', upload.name || ''); fd.append('file', file); await api('/ads/upload', { method: 'POST', body: fd }); setUpload(null); toast.success(t('Pub envoyée, préparation en cours…')); loadAds(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const doSend = async () => {
    setBusy(true);
    try { const r = await post(`/ads/${send.ad.id}/send`, { targets: send.targets, restreamers: send.restreamers }); toast.success(t('Pub « {0} » envoyée sur {1} chaîne(s)', send.ad.name, r.stream_count)); setSend(null); loadRuns(); get('/ads/active').then(setActive).catch(() => {}); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const stopAll = async () => { if (!(await confirm(t('Arrêter les pubs en cours sur toutes les chaînes ?')))) return; try { await post('/ads/stop', {}); setActive({}); toast.success(t('Pubs arrêtées')); } catch (e) { toast.error(e); } };
  const remove = async (a) => { if (!(await confirm(t('Supprimer la pub « {0} » ?', a.name)))) return; try { await del(`/ads/${a.id}`); loadAds(); loadSched(); } catch (e) { toast.error(e); } };
  const saveRename = async () => { try { await put(`/ads/${rename.id}`, { name: rename.name }); setRename(null); loadAds(); } catch (e) { toast.error(e); } };
  const saveSched = async () => {
    setBusy(true);
    try {
      const body = { ...sched, start_at: sched.start_at ? new Date(sched.start_at).toISOString() : null, end_at: sched.end_at ? new Date(sched.end_at).toISOString() : null };
      if (sched.id) await put(`/ads/schedules/${sched.id}`, body); else await post('/ads/schedules', body);
      setSched(null); loadSched(); toast.success(t('Planification enregistrée'));
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const toggleSched = async (s) => { try { await put(`/ads/schedules/${s.id}`, { enabled: !s.enabled }); loadSched(); } catch (e) { toast.error(e); } };
  const removeSched = async (s) => { if (!(await confirm(t('Supprimer cette planification ?')))) return; try { await del(`/ads/schedules/${s.id}`); loadSched(); } catch (e) { toast.error(e); } };

  const activeList = Object.entries(active).map(([sid, st]) => ({ sid: Number(sid), ...st, left: Math.max(0, Math.round((st.started_at + st.dur * 1000 - now) / 1000)) })).filter((x) => x.left > 0);
  const byAd = {}; for (const x of activeList) { byAd[x.ad_id] = byAd[x.ad_id] || { name: x.name, n: 0, left: 0 }; byAd[x.ad_id].n++; byAd[x.ad_id].left = Math.max(byAd[x.ad_id].left, x.left); }
  const streamName = (id) => refs.streams.find((s) => s.id === id)?.name || `#${id}`;

  return <div>
    <PageHeader title={t('Pubs')} sub={t('Spots vidéo insérés dans les chaînes live, sans réencodage ni coupure du flux')}>
      {activeList.length > 0 && <button className="btn-danger" onClick={stopAll}><Square size={15} />{t('Arrêter les pubs en cours')}</button>}
      <button className="btn-secondary" onClick={() => setSched({ ad_id: ads.find((a) => a.status === 'ready')?.id || '', name: '', kind: 'daily', at_time: '20:00', days: [0, 1, 2, 3, 4, 5, 6], interval_minutes: 60, start_at: '', end_at: '', targets: { mode: 'all', ids: [] }, restreamers: true, enabled: true })}><CalendarClock size={16} />{t('Planifier')}</button>
      <button className="btn-primary" onClick={() => setUpload({ name: '' })}><Plus size={16} />{t('Ajouter une pub')}</button>
    </PageHeader>

    {activeList.length > 0 && <div className="card p-3 mb-4 border-amber-500/40 bg-amber-500/5">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-300"><Megaphone size={16} className="animate-pulse" />{t('Pub en cours')}</div>
      <div className="mt-1 text-sm text-slate-300 space-y-1">{Object.entries(byAd).map(([id, x]) => <div key={id}>« {x.name} » {t('sur')} <b>{x.n}</b> {t('chaîne(s)')} — {t('encore {0}', fmtSecs(x.left))}{x.n <= 6 && <span className="text-xs text-slate-500"> ({activeList.filter((a) => a.ad_id === Number(id)).map((a) => streamName(a.sid)).join(', ')})</span>}</div>)}</div>
      <p className="text-xs text-slate-500 mt-1">{t('Les lecteurs .ts basculent en moins d\'une seconde ; les lecteurs HLS (.m3u8) voient la pub après les segments déjà mis en mémoire (environ 2 à 3 segments).')}</p>
    </div>}

    <Tabs value={tab} onChange={setTab} tabs={[{ value: 'library', label: t('Bibliothèque') + (ads.length ? ` (${ads.length})` : '') }, { value: 'schedules', label: t('Planifications') + (schedules.length ? ` (${schedules.length})` : '') }, { value: 'runs', label: t('Journal') }]} />

    {tab === 'library' && <div className="card overflow-hidden">
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Nom')}</th><th className="th">{t('Durée')}</th><th className="th">{t('Vidéo / audio')}</th><th className="th">{t('Taille')}</th><th className="th">{t('Statut')}</th><th className="th">{t('Ajoutée')}</th><th className="th"></th></tr></thead>
        <tbody>{ads.map((a) => <tr key={a.id} className="hover:bg-bg-3/60">
          <td className="td font-medium">{a.name}<div className="text-xs text-slate-500 font-normal">{a.original_name}</div></td>
          <td className="td">{a.duration ? fmtSecs(a.duration) : '—'}{a.segments?.length ? <div className="text-xs text-slate-500">{a.segments.length} {t('segments')}</div> : null}</td>
          <td className="td text-xs">{a.video_codec ? <>{a.video_codec.toUpperCase()} {a.width}×{a.height}{a.audio_codec ? ` / ${a.audio_codec.toUpperCase()}` : ''}</> : '—'}</td>
          <td className="td">{fmtBytes(a.size)}</td>
          <td className="td">{a.status === 'ready' ? <Badge color="green">{t('Prête')}</Badge> : a.status === 'preparing' ? <Badge color="yellow"><Loader2 size={12} className="animate-spin mr-1" />{t('Préparation…')}</Badge> : <span title={a.error}><Badge color="red"><AlertCircle size={12} className="mr-1" />{t('Erreur')}</Badge><div className="text-xs text-red-400 max-w-xs truncate">{a.error}</div></span>}</td>
          <td className="td text-xs text-slate-400">{fmtDate(a.created_at)}{a.created_by_name && <div>{a.created_by_name}</div>}</td>
          <td className="td text-right whitespace-nowrap">
            <button className="btn-primary !py-1 mr-1" disabled={a.status !== 'ready'} onClick={() => setSend({ ad: a, targets: { mode: 'all', ids: [] }, restreamers: true })}><Play size={14} />{t('Diffuser')}</button>
            <button className="btn-icon" title={t('Renommer')} onClick={() => setRename({ id: a.id, name: a.name })}><Pencil size={15} /></button>
            <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => remove(a)}><Trash2 size={15} /></button>
          </td></tr>)}</tbody></table>
      {!ads.length && <Empty text={t('Aucune pub. Ajoutez un fichier .ts (H.264 ou HEVC + AAC, idéalement le même codec que vos chaînes).')} />}
    </div>}

    {tab === 'schedules' && <div className="card overflow-hidden">
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Nom')}</th><th className="th">{t('Pub')}</th><th className="th">{t('Quand')}</th><th className="th">{t('Cibles')}</th><th className="th">{t('Prochaine')}</th><th className="th">{t('Dernière')}</th><th className="th"></th></tr></thead>
        <tbody>{schedules.map((s) => <tr key={s.id} className={`hover:bg-bg-3/60 ${s.enabled ? '' : 'opacity-50'}`}>
          <td className="td font-medium">{s.name || `#${s.id}`}</td>
          <td className="td">{s.ad_name} <span className="text-xs text-slate-500">({fmtSecs(s.duration)})</span>{s.ad_status !== 'ready' && <Badge color="red">{t('pub non prête')}</Badge>}</td>
          <td className="td text-xs">{s.kind === 'once' ? `${t('Une fois')} — ${fmtDate(s.start_at)}` : s.kind === 'interval' ? `${t('Toutes les {0} min', s.interval_minutes)}${s.start_at ? ` ${t('du')} ${fmtDate(s.start_at)}` : ''}${s.end_at ? ` ${t('au')} ${fmtDate(s.end_at)}` : ''}` : `${t('Chaque jour à')} ${s.at_time} (${(s.days || []).length === 7 ? t('tous les jours') : DAYS.filter(([d]) => (s.days || []).includes(d)).map(([, l]) => l).join(' ')})`}</td>
          <td className="td text-xs">{targetsLabel(s.targets, refs)}{!s.restreamers && <div className="text-slate-500">{t('sans restreamers')}</div>}</td>
          <td className="td text-xs">{s.enabled ? fmtDate(s.next_run_at) : <Badge color="gray">{t('Pause')}</Badge>}</td>
          <td className="td text-xs text-slate-400">{fmtDate(s.last_run_at)}</td>
          <td className="td text-right whitespace-nowrap">
            <button className="btn-icon" title={s.enabled ? t('Mettre en pause') : t('Activer')} onClick={() => toggleSched(s)}>{s.enabled ? <Pause size={15} /> : <Play size={15} />}</button>
            <button className="btn-icon" title={t('Modifier')} onClick={() => setSched({ ...s, start_at: toLocalInput(s.start_at), end_at: toLocalInput(s.end_at), targets: s.targets || { mode: 'all', ids: [] } })}><Pencil size={15} /></button>
            <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => removeSched(s)}><Trash2 size={15} /></button>
          </td></tr>)}</tbody></table>
      {!schedules.length && <Empty text={t('Aucune planification')} />}
    </div>}

    {tab === 'runs' && <div className="card overflow-hidden">
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Date')}</th><th className="th">{t('Pub')}</th><th className="th">{t('Chaînes')}</th><th className="th">{t('Cibles')}</th><th className="th">{t('Par')}</th></tr></thead>
        <tbody>{runs.map((r) => <tr key={r.id} className="hover:bg-bg-3/60">
          <td className="td text-xs">{fmtDate(r.created_at)}</td><td className="td font-medium">{r.ad_name || `#${r.ad_id}`}</td>
          <td className="td">{r.stream_count}{r.stream_count <= 5 && r.stream_ids?.length ? <span className="text-xs text-slate-500"> ({r.stream_ids.map(streamName).join(', ')})</span> : null}</td>
          <td className="td text-xs">{targetsLabel(r.targets, refs)}</td>
          <td className="td text-xs text-slate-400">{r.schedule_id ? `${t('Planification')} #${r.schedule_id}` : r.username || '—'}</td></tr>)}</tbody></table>
      {!runs.length && <Empty text={t('Aucune diffusion')} />}
    </div>}

    {confirmDialog}
    <Modal open={!!upload} onClose={() => setUpload(null)} title={t('Ajouter une pub')} footer={<><button className="btn-secondary" onClick={() => setUpload(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={doUpload}>{busy && <Loader2 size={15} className="animate-spin" />}{t('Envoyer')}</button></>}>
      {upload && <div className="space-y-3">
        <Field label={t('Nom')}><Input value={upload.name} onChange={(e) => setUpload({ ...upload, name: e.target.value })} placeholder={t('Spot 30 s')} /></Field>
        <Field label={t('Fichier vidéo')} hint={t('.ts recommandé (ou .mp4/.mkv). Pas de réencodage : la vidéo doit déjà être en H.264 ou HEVC + AAC, idéalement même codec et résolution que vos chaînes. Elle est découpée en segments HLS à la préparation.')}><input ref={fileRef} type="file" accept=".ts,.mp4,.mkv,.mov,.m2ts,.mpg,.mpeg,video/*" className="input" /></Field>
      </div>}
    </Modal>
    <Modal open={!!rename} onClose={() => setRename(null)} title={t('Renommer')} footer={<><button className="btn-secondary" onClick={() => setRename(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={saveRename}>{t('Enregistrer')}</button></>}>
      {rename && <Field label={t('Nom')}><Input value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} /></Field>}
    </Modal>
    <Modal open={!!send} onClose={() => setSend(null)} title={send ? t('Diffuser « {0} »', send.ad.name) : ''} size="lg" footer={<><button className="btn-secondary" onClick={() => setSend(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={doSend}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Megaphone size={15} />}{t('Diffuser maintenant')}</button></>}>
      {send && <div className="space-y-3">
        <p className="text-sm text-slate-400">{t('Durée {0}. Le direct n\'est pas interrompu côté serveur : les spectateurs voient la pub à la place du direct puis reviennent sur l\'antenne en cours.', fmtSecs(send.ad.duration))}</p>
        <Field label={t('Chaînes cibles')}><TargetsPicker value={send.targets} onChange={(v) => setSend({ ...send, targets: v })} refs={refs} /></Field>
        <Toggle checked={send.restreamers} onChange={(v) => setSend({ ...send, restreamers: v })} label={t('Inclure les lines restreamer (flux .ts relayés)')} />
      </div>}
    </Modal>
    <Modal open={!!sched} onClose={() => setSched(null)} title={sched?.id ? t('Modifier la planification') : t('Planifier une pub')} size="lg" footer={<><button className="btn-secondary" onClick={() => setSched(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={saveSched}>{t('Enregistrer')}</button></>}>
      {sched && <div className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label={t('Nom')}><Input value={sched.name || ''} onChange={(e) => setSched({ ...sched, name: e.target.value })} placeholder={t('Pub du soir')} /></Field>
          <Field label={t('Pub')}><Select value={sched.ad_id} onChange={(e) => setSched({ ...sched, ad_id: Number(e.target.value) })} placeholder={t('Choisir…')} options={ads.filter((a) => a.status === 'ready').map((a) => ({ value: a.id, label: `${a.name} (${fmtSecs(a.duration)})` }))} /></Field>
        </div>
        <Field label={t('Fréquence')}><Select value={sched.kind} onChange={(e) => setSched({ ...sched, kind: e.target.value })} options={[{ value: 'daily', label: t('Chaque jour à une heure fixe') }, { value: 'interval', label: t('Toutes les X minutes') }, { value: 'once', label: t('Une seule fois') }]} /></Field>
        {sched.kind === 'daily' && <div className="grid sm:grid-cols-2 gap-3">
          <Field label={t('Heure (fuseau du panel)')}><Input type="time" value={sched.at_time || ''} onChange={(e) => setSched({ ...sched, at_time: e.target.value })} /></Field>
          <Field label={t('Jours')}><div className="flex flex-wrap gap-1">{DAYS.map(([d, l]) => <button key={d} type="button" className={`btn-secondary !py-1 !px-2 ${(sched.days || []).includes(d) ? '!bg-accent !border-accent !text-white' : ''}`} onClick={() => setSched({ ...sched, days: (sched.days || []).includes(d) ? sched.days.filter((x) => x !== d) : [...(sched.days || []), d] })}>{l}</button>)}</div></Field>
        </div>}
        {sched.kind === 'interval' && <div className="grid sm:grid-cols-3 gap-3">
          <Field label={t('Toutes les (minutes)')}><Input type="number" min="1" value={sched.interval_minutes || ''} onChange={(e) => setSched({ ...sched, interval_minutes: Number(e.target.value) })} /></Field>
          <Field label={t('Début (optionnel)')}><Input type="datetime-local" value={sched.start_at || ''} onChange={(e) => setSched({ ...sched, start_at: e.target.value })} /></Field>
          <Field label={t('Fin (optionnel)')}><Input type="datetime-local" value={sched.end_at || ''} onChange={(e) => setSched({ ...sched, end_at: e.target.value })} /></Field>
        </div>}
        {sched.kind === 'once' && <Field label={t('Date et heure')}><Input type="datetime-local" value={sched.start_at || ''} onChange={(e) => setSched({ ...sched, start_at: e.target.value })} /></Field>}
        <Field label={t('Chaînes cibles')}><TargetsPicker value={sched.targets} onChange={(v) => setSched({ ...sched, targets: v })} refs={refs} /></Field>
        <div className="flex flex-wrap gap-4">
          <Toggle checked={!!sched.restreamers} onChange={(v) => setSched({ ...sched, restreamers: v })} label={t('Inclure les lines restreamer')} />
          <Toggle checked={!!sched.enabled} onChange={(v) => setSched({ ...sched, enabled: v })} label={t('Activée')} />
        </div>
      </div>}
    </Modal>
  </div>;
}
