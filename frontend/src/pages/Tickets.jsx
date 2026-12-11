// Tickets de support entre revendeurs et administrateurs
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, MessageSquare, CheckCircle2, RotateCcw, Trash2 } from 'lucide-react';
import { get, post, del, fmtDate } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Modal, Field, Input, Select, Textarea, Badge, PageHeader, useToast, useConfirm, Empty } from '../components/ui.jsx';

const STATUS = { open: ['yellow', t('En attente')], answered: ['green', t('Répondu')], closed: ['gray', t('Fermé')] };
const PRIO = { low: ['gray', 'basse'], normal: ['blue', 'normale'], high: ['red', 'haute'] };

export default function Tickets() {
  const { user, hasRole } = useAuth(); const admin = hasRole('admin');
  const [rows, setRows] = useState([]); const [filter, setFilter] = useState(''); const [open, setOpen] = useState(null); const [create, setCreate] = useState(null); const [reply, setReply] = useState('');
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = () => get(`/tickets${filter ? `?status=${filter}` : ''}`).then(setRows).catch((e) => toast.error(e));
  useEffect(() => { load(); }, [filter]);
  const openTicket = async (t) => { setOpen(await get(`/tickets/${t.id}`)); setReply(''); };
  const send = async () => { if (!reply.trim()) return; try { await post(`/tickets/${open.id}/reply`, { message: reply }); setReply(''); await openTicket(open); load(); } catch (e) { toast.error(e); } };
  const submit = async () => { try { await post('/tickets', create); setCreate(null); load(); toast.success(t('Ticket créé')); } catch (e) { toast.error(e); } };
  const act = async (path) => { try { await post(`/tickets/${open.id}/${path}`); await openTicket(open); load(); } catch (e) { toast.error(e); } };
  return <div>
    <PageHeader title={t('Tickets')} sub={admin ? t('Demandes des revendeurs et sous-revendeurs') : t('Contactez l\'administration')}>
      <Select className="!w-44" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Tous')} options={[{ value: 'open', label: t('En attente') }, { value: 'answered', label: t('Répondus') }, { value: 'closed', label: t('Fermés') }]} />
      <button className="btn-primary" onClick={() => setCreate({ subject: '', message: '', priority: 'normal' })}><Plus size={16} />{t('Nouveau ticket')}</button>
    </PageHeader>
    <div className="card overflow-hidden">
      <table className="w-full text-sm"><thead><tr><th className="th">#</th><th className="th">{t('Sujet')}</th>{admin && <th className="th">{t('De')}</th>}<th className="th">{t('Priorité')}</th><th className="th">{t('Statut')}</th><th className="th">{t('Messages')}</th><th className="th">{t('Mis à jour')}</th></tr></thead>
        <tbody>{rows.map((t) => <tr key={t.id} className="hover:bg-bg-3/60 cursor-pointer" onClick={() => openTicket(t)}>
          <td className="td font-mono text-slate-400">{t.id}</td><td className="td font-medium">{t.subject}</td>{admin && <td className="td">{t.username} <span className="text-xs text-slate-500">({t.role})</span></td>}
          <td className="td"><Badge color={PRIO[t.priority]?.[0]}>{PRIO[t.priority]?.[1]}</Badge></td><td className="td"><Badge color={STATUS[t.status]?.[0]}>{STATUS[t.status]?.[1]}</Badge></td>
          <td className="td">{t.messages}</td><td className="td text-xs text-slate-400">{fmtDate(t.updated_at)}</td></tr>)}</tbody></table>
      {!rows.length && <Empty text={t('Aucun ticket')} />}
    </div>
    {confirmDialog}
    <Modal open={!!create} onClose={() => setCreate(null)} title={t('Nouveau ticket')} footer={<><button className="btn-secondary" onClick={() => setCreate(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={submit}>{t('Envoyer')}</button></>}>
      {create && <div className="space-y-3">
        <Field label={t('Sujet')}><Input value={create.subject} onChange={(e) => setCreate({ ...create, subject: e.target.value })} /></Field>
        <Field label={t('Priorité')}><Select value={create.priority} onChange={(e) => setCreate({ ...create, priority: e.target.value })} options={[{ value: 'low', label: t('Basse') }, { value: 'normal', label: t('Normale') }, { value: 'high', label: t('Haute') }]} /></Field>
        <Field label={t('Message')}><Textarea rows={6} className="!font-sans !text-sm" value={create.message} onChange={(e) => setCreate({ ...create, message: e.target.value })} /></Field>
      </div>}
    </Modal>
    <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `#${open.id} — ${open.subject}` : ''} size="lg"
      footer={open && <>
        {admin && <button className="btn-danger mr-auto" onClick={async () => { if (await confirm(t('Supprimer ce ticket ?'))) { await del(`/tickets/${open.id}`); setOpen(null); load(); } }}><Trash2 size={15} />{t('Supprimer')}</button>}
        {open.status !== 'closed' ? <button className="btn-secondary" onClick={() => act('close')}><CheckCircle2 size={15} />{t('Fermer')}</button> : <button className="btn-secondary" onClick={() => act('reopen')}><RotateCcw size={15} />{t('Rouvrir')}</button>}
      </>}>
      {open && <div className="space-y-3">
        <div className="flex gap-2 text-xs text-slate-400 items-center"><Badge color={STATUS[open.status]?.[0]}>{STATUS[open.status]?.[1]}</Badge><Badge color={PRIO[open.priority]?.[0]}>{PRIO[open.priority]?.[1]}</Badge><span>ouvert par <b className="text-slate-200">{open.username}</b> le {fmtDate(open.created_at)}</span></div>
        <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
          {open.messages.map((m) => { const mine = m.user_id === user.id; const isAdmin = ['admin', 'superadmin'].includes(m.role); return <div key={m.id} className={`rounded-lg p-3 text-sm ${mine ? 'bg-accent/15 border border-accent/30 ml-8' : isAdmin ? 'bg-emerald-500/10 border border-emerald-500/20 mr-8' : 'bg-bg-3 border border-line mr-8'}`}>
            <div className="text-xs text-slate-400 mb-1 flex items-center gap-2"><MessageSquare size={12} /><b className="text-slate-200">{m.username || '?'}</b>{isAdmin && <Badge color="green">admin</Badge>}<span className="ml-auto">{fmtDate(m.created_at)}</span></div>
            <div className="whitespace-pre-wrap">{m.message}</div></div>; })}
        </div>
        {open.status !== 'closed' && <div className="flex gap-2 items-end"><Textarea rows={3} className="!font-sans !text-sm flex-1" placeholder={t('Votre réponse…')} value={reply} onChange={(e) => setReply(e.target.value)} /><button className="btn-primary" onClick={send}>{t('Répondre')}</button></div>}
      </div>}
    </Modal>
  </div>;
}
