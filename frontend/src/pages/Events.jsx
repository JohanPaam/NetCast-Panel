// Infrastructure → Événements (3.20.0) : programmer un match — chaînes démarrées avant le début, lines et serveurs activés pendant, retour à l'état d'avant après
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Play, Square, Clock, Trash2, Pencil, ChevronDown } from 'lucide-react';
import { get, post, put, del, fmtDate } from '../lib/api.js';
import { Field, Input, Badge, PageHeader, Modal, MultiSelect, Empty, Spinner, useToast, useConfirm } from '../components/ui.jsx';

const STATES = () => ({ planned: ['gray', t('programmé')], prestart: ['yellow', t('pré-démarrage')], running: ['green', t('en cours')], ending: ['blue', t('fin en cours')], done: ['gray', t('terminé')], cancelled: ['gray', t('annulé')] });
const pad = (n) => String(n).padStart(2, '0');
const toLocal = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`; }; // valeur d'un champ datetime-local
const blank = () => { const s = new Date(Date.now() + 3600e3); s.setMinutes(0, 0, 0); return { name: '', starts_at: toLocal(s), ends_at: toLocal(new Date(s.getTime() + 2 * 3600e3)), prestart_minutes: 10, revert_minutes: 15, stream_ids: [], stream_server_ids: [], line_ids: [], server_ids: [] }; };

export default function Events() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [rows, setRows] = useState(null); const [opt, setOpt] = useState({ streams: [], servers: [], lines: [] }); const [edit, setEdit] = useState(null); const [open, setOpen] = useState(null); const [busy, setBusy] = useState(false);
  const load = () => get('/events').then(setRows).catch((e) => toast.error(e));
  useEffect(() => { load(); const i = setInterval(load, 10000); return () => clearInterval(i); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const openForm = async (ev) => { setEdit(ev ? { ...ev, starts_at: toLocal(ev.starts_at), ends_at: toLocal(ev.ends_at) } : blank()); get('/events/options').then(setOpt).catch(() => {}); };
  const set = (k) => (v) => setEdit((e) => ({ ...e, [k]: v?.target ? v.target.value : v }));
  const save = async () => {
    setBusy(true);
    try { const body = { ...edit, starts_at: new Date(edit.starts_at).toISOString(), ends_at: new Date(edit.ends_at).toISOString(), prestart_minutes: Number(edit.prestart_minutes), revert_minutes: Number(edit.revert_minutes) };
      if (edit.id) await put(`/events/${edit.id}`, body); else await post('/events', body); setEdit(null); toast.success(t('Événement enregistré')); await load(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const act = async (ev, what, question) => { if (question && !(await confirm(question, { title: ev.name, danger: what !== 'extend' }))) return; try { await (what === 'delete' ? del(`/events/${ev.id}`) : post(`/events/${ev.id}/${what}`)); await load(); } catch (e) { toast.error(e); } };
  const count = (ev) => [[ev.stream_ids, t('chaîne(s)')], [ev.line_ids, t('line(s)')], [ev.server_ids, t('serveur(s)')]].filter(([a]) => a?.length).map(([a, l]) => `${a.length} ${l}`).join(' · ') || '—';
  const o = (list, label) => list.map((x) => ({ value: x.id, label: label(x) }));
  if (!rows) return <div><PageHeader title={t('Événements')} /><Spinner /></div>;
  return <div>
    <PageHeader title={t('Événements')} sub={t('Programmez un match à l\'avance : les chaînes démarrent avant le début, des lines et des serveurs sont activés pendant l\'événement, puis tout revient à l\'état d\'avant.')}>
      <button className="btn-primary" onClick={() => openForm(null)}><Plus size={15} /> {t('Nouvel événement')}</button>
    </PageHeader>
    {!rows.length && <Empty text={t('Aucun événement programmé')} />}
    <div className="space-y-3">{rows.map((ev) => { const [c, l] = STATES()[ev.state] || STATES().planned; const live = ['prestart', 'running'].includes(ev.state);
      return <div key={ev.id} className="card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="font-medium min-w-0 break-words">{ev.name}</div><Badge color={c} dot={ev.state === 'running'}>{l}</Badge>
          <div className="text-xs text-slate-400 w-full sm:w-auto sm:ml-auto">{fmtDate(ev.starts_at)} → {fmtDate(ev.ends_at)}</div>
        </div>
        <div className="text-xs text-slate-400 mt-1">{count(ev)} · {t('chaînes démarrées {0} min avant, retour à l\'état d\'avant {1} min après la fin', ev.prestart_minutes, ev.revert_minutes)}</div>
        <div className="flex flex-wrap gap-2 mt-3">
          {['planned', 'prestart'].includes(ev.state) && <button className="btn-secondary" onClick={() => act(ev, 'start-now', t('Démarrer cet événement maintenant ?'))}><Play size={14} /> {t('Démarrer maintenant')}</button>}
          {live && <button className="btn-secondary" onClick={() => act(ev, 'end-now', t('Terminer cet événement maintenant ? Les lines et serveurs qu\'il a activés n\'acceptent plus de nouvelles connexions ; les lecteurs en cours ne sont pas coupés.'))}><Square size={14} /> {t('Terminer maintenant')}</button>}
          {['planned', 'prestart', 'running'].includes(ev.state) && <button className="btn-secondary" onClick={() => act(ev, 'extend')}><Clock size={14} /> {t('Prolonger de 30 min')}</button>}
          {ev.state === 'planned' && <button className="btn-ghost" onClick={() => openForm(ev)}><Pencil size={14} /> {t('Modifier')}</button>}
          {['planned', 'done', 'cancelled'].includes(ev.state) && <button className="btn-ghost text-red-300" onClick={() => act(ev, 'delete', t('Supprimer cet événement ?'))}><Trash2 size={14} /> {t('Supprimer')}</button>}
          {ev.journal?.length > 0 && <button className="btn-ghost" onClick={() => setOpen(open === ev.id ? null : ev.id)}><ChevronDown size={14} className={open === ev.id ? 'rotate-180' : ''} /> {t('Journal ({0})', ev.journal.length)}</button>}
        </div>
        {open === ev.id && <ul className="mt-3 text-xs space-y-1 border-t border-line pt-3">{ev.journal.map((j, i) => <li key={i} className="flex gap-2"><span className="text-slate-500 shrink-0">{fmtDate(j.at)}</span><span className="break-words min-w-0">{j.text}</span></li>)}</ul>}
      </div>; })}</div>

    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier l\'événement') : t('Nouvel événement')} size="lg"
      footer={<><button className="btn-ghost" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('Nom')} className="sm:col-span-2"><Input value={edit.name} onChange={set('name')} placeholder={t('Finale, 21 h')} maxLength={120} /></Field>
        <Field label={t('Début')}><Input type="datetime-local" value={edit.starts_at} onChange={set('starts_at')} /></Field>
        <Field label={t('Fin')}><Input type="datetime-local" value={edit.ends_at} onChange={set('ends_at')} /></Field>
        <Field label={t('Démarrer les chaînes avant le début (minutes)')}><Input type="number" min="0" max="240" value={edit.prestart_minutes} onChange={set('prestart_minutes')} /></Field>
        <Field label={t('Retour à l\'état d\'avant après la fin (minutes)')} hint={t('Marge pour les prolongations.')}><Input type="number" min="0" max="240" value={edit.revert_minutes} onChange={set('revert_minutes')} /></Field>
        <Field label={t('Chaînes à démarrer et à garder allumées')} hint={t('Même à la demande, elles restent allumées pendant l\'événement.')} className="sm:col-span-2"><MultiSelect options={o(opt.streams, (x) => x.name)} value={edit.stream_ids} onChange={set('stream_ids')} /></Field>
        <Field label={t('Serveurs sur lesquels démarrer ces chaînes')} hint={t('Vide = les serveurs habituels de chaque chaîne.')} className="sm:col-span-2"><MultiSelect options={o(opt.servers, (x) => x.name)} value={edit.stream_server_ids} onChange={set('stream_server_ids')} /></Field>
        <Field label={t('Lines à activer pendant l\'événement')} hint={t('Seules les lines désactivées sont proposées. À la fin, elles n\'acceptent plus de nouvelles connexions, puis sont désactivées quand leurs lecteurs sont partis (2 h au plus).')} className="sm:col-span-2"><MultiSelect options={o(opt.lines, (x) => x.username)} value={edit.line_ids} onChange={set('line_ids')} /></Field>
        <Field label={t('Serveurs à ajouter à la répartition de charge')} hint={t('Serveurs désactivés en temps normal. À la fin, ils ne reçoivent plus de nouveaux lecteurs ; ceux déjà présents continuent.')} className="sm:col-span-2"><MultiSelect options={o(opt.servers.filter((x) => !x.enabled || edit.server_ids.includes(x.id)), (x) => x.name)} value={edit.server_ids} onChange={set('server_ids')} /></Field>
      </div>}
    </Modal>
    {confirmDialog}
  </div>;
}
