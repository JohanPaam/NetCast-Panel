import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { MessageSquareText, Plus, Pencil, Trash2, Link2, CalendarPlus, Power, Activity, Ban, Sparkles, Mail, MailX, Zap, Phone, MessageCircle, Send, Shield, Gamepad2, Instagram, Ghost, AtSign, Check, X } from 'lucide-react';
import { WrappedModal } from './Audience.jsx';
import { get, post, put, del, fmtDay, fmtDate, daysLeft, fmtDuration } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useTable, DataTable } from '../components/DataTable.jsx';
import { Modal, Field, Input, Select, Toggle, MultiSelect, Badge, StatusBadge, PageHeader, useToast, useConfirm, Tabs, Copyable, Textarea } from '../components/ui.jsx';

/** 3.21.0 — tests de connexion faits par le client depuis son espace (20 derniers) : utile pour répondre à un ticket */
function SpeedTests({ id }) {
  const [rows, setRows] = useState([]); const [open, setOpen] = useState(false);
  useEffect(() => { get(`/lines/${id}/speedtests`).then(setRows).catch(() => setRows([])); }, [id]);
  if (!rows.length) return null;
  const LV = { ok: ['green', t('suffit pour la HD')], limit: ['yellow', t('limite pour la HD')], bad: ['red', t('insuffisante pour la HD')], none: ['gray', t('mesure impossible')] };
  return <div className="rounded-lg border border-line bg-bg-3/60 p-3 text-xs">
    <button className="flex items-center gap-2 w-full text-left" onClick={() => setOpen(!open)}><Activity size={14} /><span className="font-medium">{t('Tests de connexion du client ({0})', rows.length)}</span><Badge color={LV[rows[0].level]?.[0] || 'gray'}>{LV[rows[0].level]?.[1] || rows[0].level}</Badge><span className="text-slate-400 ml-auto">{fmtDate(rows[0].created_at)}</span></button>
    {open && <ul className="mt-2 space-y-1.5">{rows.map((r) => <li key={r.id} className="border-t border-line pt-1.5">
      <div className="flex flex-wrap items-center gap-2"><span className="text-slate-400">{fmtDate(r.created_at)}</span><Badge color={LV[r.level]?.[0] || 'gray'}>{LV[r.level]?.[1] || r.level}</Badge></div>
      <div className="text-slate-300 break-words">{(r.results || []).map((x) => `${x.server} : ${x.error ? t('non mesuré') : `${x.mbps} Mbit/s, ${x.latency_ms} ms`}`).join(' · ')}</div>
    </li>)}</ul>}
  </div>;
}

/** Ajoute N mois calendaires à une date (YYYY-MM-DD) ; base = aujourd'hui si vide ou passée */
export function plusMonths(dateStr, n) {
  const base = dateStr && new Date(dateStr) > new Date() ? new Date(dateStr) : new Date();
  const day = base.getDate(); base.setDate(1); base.setMonth(base.getMonth() + n); base.setDate(Math.min(day, new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate()));
  return base.toISOString().slice(0, 10);
}
const QUICK = [[1, '+1 mois'], [3, '+3 mois'], [6, '+6 mois'], [12, '+1 an']];
export const QuickMonths = ({ onPick, small }) => <div className="flex flex-wrap gap-1">{QUICK.map(([n, l]) => <button key={n} type="button" className={`px-2 ${small ? 'py-0.5 text-[11px]' : 'py-1 text-xs'} rounded bg-bg-3 hover:bg-accent/30 border border-line`} onClick={() => onPick(n)}>{l}</button>)}</div>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
const lineStatus = (l) => (!l.enabled || !l.admin_enabled ? t('Disabled') : l.exp_date && new Date(l.exp_date) < new Date() ? t('Expired') : t('Active'));

// kind : 'line' = M3U / Xtream et Enigma2, 'mac' = appareils MAC (MAG / Stalker), absent = tout dans la même page
export default function Lines({ kind: kindProp = null }) {
  // lien direct depuis une autre page (?q=… ou ?status=…) : on cherche dans tous les types, sinon une line MAC serait introuvable
  const [kind] = useState(() => { try { const sp = new URLSearchParams(window.location.search); return sp.get('q') || sp.get('status') ? null : kindProp; } catch { return kindProp; } });
  const mac = kind === 'mac';
  const e2 = kind === 'enigma2';
  const { hasRole } = useAuth();
  const admin = hasRole('admin');
  const [filters, setFilters] = useState(() => { try { const sp = new URLSearchParams(window.location.search); const o = {}; for (const k of ['status', 'owner_id', 'package_id', 'bouquet_id']) if (sp.get(k)) o[k] = sp.get(k); return o; } catch { return {}; } });
  const table = useTable('/lines', { filters: kind ? { ...filters, type: kind } : filters, initialQ: (() => { try { return new URLSearchParams(window.location.search).get('q') || ''; } catch { return ''; } })() });
  const [edit, setEdit] = useState(null);
  const [detail, setDetail] = useState(null); const [magEv, setMagEv] = useState(null);
  const sendMagEv = async () => { try { await post(`/lines/${magEv.line.id}/mag-event`, { event: magEv.event, msg: magEv.msg }); toast.success(t('Événement enregistré : le boîtier le recevra à son prochain passage (environ 2 minutes)')); setMagEv(null); } catch (e) { toast.error(e); } };
  const [extend, setExtend] = useState(null);
  const [wrapped, setWrapped] = useState(null);
  const [bulkModal, setBulkModal] = useState(null); // { ids, action }
  const [refs, setRefs] = useState({ bouquets: [], packages: [], users: [], servers: [] });
  const toast = useToast();
  const [confirm, confirmDialog] = useConfirm();

  useEffect(() => { Promise.all([get('/bouquets/available/list'), get('/packages/available/list'), admin ? get('/users') : Promise.resolve([]), admin ? get('/servers?limit=100').then((r) => r.rows) : Promise.resolve([])]).then(([b, p, u, sv]) => setRefs({ bouquets: b, packages: p, users: u, servers: sv })).catch(() => {}); }, [admin]);

  const remove = async (r) => { if (await confirm(t('Supprimer la line "{0}" ?', r.username))) { await del(`/lines/${r.id}`); table.reload(); } };
  const kill = async (r) => { const x = await post(`/lines/${r.id}/kill`); toast.success(t('{0} connexion(s) coupée(s)', x.killed)); };
  const toggle = async (r) => { try { await put(`/lines/${r.id}`, { enabled: !r.enabled }); table.reload(); } catch (e) { toast.error(e); } };
  const expiryMail = async (r) => { if (!(await confirm(t('Envoyer maintenant le rappel d\'expiration à {0} ?', r.email), { danger: false }))) return; try { const x = await post(`/lines/${r.id}/expiry-mail`); toast.success(t('Rappel d\'expiration envoyé à {0} ({1} jour(s) restant(s))', x.to, x.days)); } catch (e) { toast.error(e); } };
  const bulk = async (ids, action, data, opts = {}) => { try { if (opts.all && !(await confirm(opts.exclude_restreamers ? t('Appliquer à TOUTES les lines, sauf les restreamers ?') : t('Appliquer à TOUTES les lines, restreamers compris ?')))) return; if (action === 'delete' && !(await confirm(t('Supprimer {0} line(s) ?', ids.length)))) return; if (action === 'ban' && !(await confirm(t('Bannir {0} line(s) ? (désactivation admin + coupure des connexions)', ids.length)))) return; const r = await post('/lines/bulk', { ids, action, data, ...opts }); toast.success(t('{0} line(s) : {1}', r?.count ?? ids.length, action)); table.setSelected(new Set()); table.reload(); } catch (e) { toast.error(e); } };

  const columns = [
    // page « Appareils MAC » : le numéro est celui de l'appareil (repris de XUI à l'import), l'identifiant affiché est l'adresse MAC
    mac || e2 ? { key: 'device_id', label: '#', width: 60, sortable: true, render: (r) => <span title={t('Line n° {0}', r.id)}>{r.device_id ?? r.id}</span> } : { key: 'id', label: '#', width: 60, sortable: true },
    { key: mac ? 'mac_address' : 'username', label: mac ? t('Adresse MAC') : t('Line'), sortable: true, render: (r) => <div><div className="font-mono font-medium flex items-center gap-2">{r.online && <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" title={t('En ligne')} />}{mac ? r.mac_address || r.username : r.username}{r.email ? <Mail size={13} className="text-emerald-400 shrink-0" title={r.email} /> : <MailX size={13} className="text-red-400 shrink-0" title={t('Aucun e-mail associé')} />}{r.low_latency_mode && <Zap size={13} className="text-amber-400 shrink-0" title={t('Mode faible latence activé (préchargement réduit)')} />}</div><div className="text-xs text-slate-500">{r.line_type.toUpperCase()}{r.mac_address && !mac ? ` · ${r.mac_address}` : ''}{r.is_trial ? ' · Essai' : ''}{r.is_restreamer ? ' · Restreamer' : ''}{r.low_latency_mode ? ` · ${t('Faible latence')}` : ''}</div></div> },
    { key: 'status', label: t('Statut'), render: (r) => <StatusBadge status={lineStatus(r)} /> },
    { key: 'exp_date', label: t('Expiration'), sortable: true, render: (r) => { const d = daysLeft(r.exp_date); return <div><div>{fmtDay(r.exp_date)}</div>{d !== null && <div className={`text-xs ${d < 0 ? 'text-red-400' : d < 7 ? 'text-amber-400' : 'text-slate-500'}`}>{d < 0 ? t('expirée depuis {0}j', -d) : t('{0} jour(s)', d)}</div>}</div>; } },
    { key: 'max_connections', label: t('Conn.'), render: (r) => { const n = Number(r.active_connections) || 0; return <span className="font-mono inline-flex items-center gap-1.5" title={t('{0} connexion(s) active(s) sur {1} autorisée(s)', n, r.max_connections)}><span className={n === 0 ? 'text-slate-500' : n >= Number(r.max_connections) && !r.is_restreamer ? 'text-amber-300 font-semibold' : 'text-emerald-300 font-semibold'}>{n}</span><span className="text-slate-600">/</span>{r.max_connections}{r.is_restreamer && <Badge color="purple">restream</Badge>}</span>; } },
    { key: 'owner_name', label: t('Propriétaire'), render: (r) => r.owner_name || '—' },
    { key: 'notes', label: t('Notes'), render: (r) => { const n = [r.reseller_notes, admin ? r.notes : null].filter(Boolean).join(' · '); return n ? <div className="text-xs text-slate-400 max-w-[220px] truncate" title={n}>{n}</div> : <span className="text-slate-600">—</span>; } },
    { key: 'last_active_at', label: t('Dernière activité'), sortable: true, render: (r) => <div className="text-xs"><div>{fmtDate(r.last_active_at)}</div><div className="text-slate-500 font-mono">{r.last_ip || ''}</div></div> },
  ];

  return (
    <div>
      <PageHeader title={mac ? t('MAG Devices') : e2 ? t('Enigma2 Devices') : t('Lines')} sub={mac ? t('Abonnements par adresse MAC : boîtiers MAG et applications Stalker') : e2 ? t('Abonnements des récepteurs Enigma2') : kind ? t('Abonnements M3U / Xtream') : t('Abonnements M3U / Xtream, MAC (Stalker) et Enigma2')}>
        <button className="btn-primary" onClick={() => setEdit(mac ? { line_type: 'mac' } : e2 ? { line_type: 'enigma2' } : {})}><Plus size={16} />{mac ? t('Nouvel appareil MAC') : e2 ? t('Nouvel appareil Enigma2') : t('Nouvelle line')}</button>
      </PageHeader>
      <DataTable table={table} columns={columns} onRowClick={(r) => setDetail(r)} searchPlaceholder={t('Identifiant, MAC, notes, e-mail, IP, propriétaire…')}
        toolbar={<>
          <Select className="!w-56" value={filters.status || ''} onChange={(e) => setFilters({ ...filters, status: e.target.value })} placeholder={t('Tous statuts')} options={[{ value: 'active', label: t('Actives') }, { value: 'expiring_7d', label: t('Expirent sous 7 jours') }, { value: 'expired', label: t('Expirées') }, { value: 'expired_7d', label: t('Expirées il y a moins de 7 jours') }, { value: 'expired_30d', label: t('Expirées il y a moins d\'un mois') }, { value: 'disabled', label: t('Désactivées') }, { value: 'trial', label: t('Essais') }, { value: 'online', label: t('En ligne') }, { value: 'expiring', label: t('Expirent sous 7 jours') }, ...(kind ? [] : [{ value: 'mac', label: t('MAG / MAC') }]), ...(mac ? [] : [{ value: 'enigma2', label: t('Enigma2') }]), { value: 'restreamer', label: t('Restreamers') }]} />
          <Select className="!w-44" value={filters.package_id || ''} onChange={(e) => setFilters({ ...filters, package_id: e.target.value })} placeholder={t('Tous packages')} options={refs.packages.map((p) => ({ value: p.id, label: p.name }))} />
          <Select className="!w-44" value={filters.bouquet_id || ''} onChange={(e) => setFilters({ ...filters, bouquet_id: e.target.value })} placeholder={t('Tous bouquets')} options={refs.bouquets.map((b) => ({ value: b.id, label: b.name }))} />
          {admin && <Select className="!w-44" value={filters.owner_id || ''} onChange={(e) => setFilters({ ...filters, owner_id: e.target.value })} placeholder={t('Tous propriétaires')} options={refs.users.map((u) => ({ value: u.id, label: u.username }))} />}
        </>}
        bulk={[
          ...(admin ? [{ label: '+1 mois', onClick: (ids) => bulk(ids, 'extend', { months: 1 }) }, { label: '+3 mois', onClick: (ids) => bulk(ids, 'extend', { months: 3 }) }, { label: '+6 mois', onClick: (ids) => bulk(ids, 'extend', { months: 6 }) }, { label: '+1 an', onClick: (ids) => bulk(ids, 'extend', { months: 12 }) }] : []),
          { label: t('Activer'), onClick: (ids) => bulk(ids, 'enable') }, { label: t('Désactiver'), onClick: (ids) => bulk(ids, 'disable') }, { label: t('Couper connexions'), onClick: (ids) => bulk(ids, 'kill') },
          ...(admin ? [{ label: t('Modifier…'), onClick: (ids) => setBulkModal({ ids }) }, { label: t('Bannir'), danger: true, onClick: (ids) => bulk(ids, 'ban') }, { label: t('Débannir'), onClick: (ids) => bulk(ids, 'unban') }] : []),
          { label: t('Supprimer'), danger: true, onClick: (ids) => bulk(ids, 'delete') }]}
        actions={(r) => <>
          <button className="btn-icon" title={t('Liens / sorties')} onClick={() => setDetail(r)}><Link2 size={16} /></button>
          {r.line_type === 'mac' && <button className="btn-icon text-sky-400" title={t('Envoyer un événement au boîtier')} aria-label={t('Envoyer un événement au boîtier')} onClick={() => setMagEv({ line: r, event: 'send_msg', msg: '' })}><MessageSquareText size={16} /></button>}
          <button className="btn-icon text-amber-300" title={t('Bilan (temps regardé, chaînes, films, séries) + lien à partager')} onClick={() => setWrapped(r)}><Sparkles size={16} /></button>
          <button className="btn-icon text-sky-400" title={!r.exp_date ? t('Cette line n\'a pas de date d\'expiration') : !r.email ? t('Cette line n\'a pas d\'adresse e-mail') : t('Envoyer le rappel d\'expiration')} disabled={!r.exp_date || !r.email} onClick={() => expiryMail(r)}><Mail size={16} /></button>
          <button className="btn-icon text-emerald-400" title={t('Prolonger')} onClick={() => setExtend(r)}><CalendarPlus size={16} /></button>
          <button className="btn-icon" title={r.enabled ? t('Désactiver') : t('Activer')} onClick={() => toggle(r)}><Power size={16} className={r.enabled ? 'text-emerald-400' : 'text-slate-500'} /></button>
          <button className="btn-icon text-amber-400" title={t('Couper les connexions')} onClick={() => kill(r)}><Ban size={16} /></button>
          <button className="btn-icon" title={t('Modifier')} onClick={() => setEdit(r)}><Pencil size={16} /></button>
          <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => remove(r)}><Trash2 size={16} /></button>
        </>} />
      {confirmDialog}
      <LineForm data={edit} refs={refs} admin={admin} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); table.reload(); }} />
      <WrappedModal line={wrapped} onClose={() => setWrapped(null)} />
      <LineDetail line={detail} onClose={() => setDetail(null)} />
      <Modal open={!!magEv} onClose={() => setMagEv(null)} size="sm" title={t('Événement pour {0}', magEv?.line?.mac_address || magEv?.line?.username || '')} footer={<><button className="btn-secondary" onClick={() => setMagEv(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={sendMagEv}>{t('Envoyer')}</button></>}>
        {magEv && <div className="space-y-3">
          <Field label={t('Événement')}><Select value={magEv.event} onChange={(e) => setMagEv({ ...magEv, event: e.target.value })} options={[{ value: 'send_msg', label: t('Afficher un message à l\'écran') }, { value: 'reboot', label: t('Redémarrer le boîtier') }, { value: 'reload_portal', label: t('Recharger le portail') }, { value: 'update_channels', label: t('Mettre à jour la liste des chaînes') }]} /></Field>
          {magEv.event === 'send_msg' && <Field label={t('Message')}><Textarea rows={3} maxLength={500} value={magEv.msg} onChange={(e) => setMagEv({ ...magEv, msg: e.target.value })} /></Field>}
          <p className="text-xs text-slate-500">{t('Le boîtier vient chercher ses événements environ toutes les 2 minutes, s\'il est allumé. Suivi dans Logs → MAG Events.')}</p>
        </div>}
      </Modal>
      <ExtendModal line={extend} refs={refs} admin={admin} onClose={() => setExtend(null)} onDone={() => { setExtend(null); table.reload(); }} />
      <BulkEditModal state={bulkModal} refs={refs} onClose={() => setBulkModal(null)} onRun={async (action, data, opts) => { await bulk(bulkModal.ids, action, data, opts); setBulkModal(null); }} />
    </div>
  );
}

/** Édition de masse (admin) : bouquets, propriétaire, connexions, expiration, serveur forcé */
function BulkEditModal({ state, refs, onClose, onRun }) {
  const [action, setAction] = useState('add_bouquets'); const [data, setData] = useState({}); const [all, setAll] = useState(false); const [noRest, setNoRest] = useState(false);
  useEffect(() => { setAction('add_bouquets'); setData({}); setAll(false); setNoRest(false); }, [state]);
  if (!state) return null;
  const bq = refs.bouquets.map((b) => ({ value: b.id, label: b.name }));
  return <Modal open={!!state} onClose={onClose} title={all ? t('Modifier toutes les lines') : t('Modifier {0} line(s)', state.ids.length)} size="sm" footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" onClick={() => onRun(action, data, { all, exclude_restreamers: noRest })}>{t('Appliquer')}</button></>}>
    <div className="space-y-3">
      <Field label={t('Action')}><Select value={action} onChange={(e) => { setAction(e.target.value); setData({}); }} options={[{ value: 'add_bouquets', label: t('Ajouter des bouquets') }, { value: 'bouquets', label: t('Remplacer les bouquets') }, { value: 'owner', label: t('Changer le propriétaire') }, { value: 'max_connections', label: t('Connexions max') }, { value: 'set_exp', label: t('Fixer la date d\'expiration') }, { value: 'extend', label: t('Prolonger de N jours') }, { value: 'forced_server', label: t('Serveur de connexion forcé') }]} /></Field>
      {(action === 'add_bouquets' || action === 'bouquets') && <MultiSelect options={bq} value={data.bouquet_ids || []} onChange={(v) => setData({ bouquet_ids: v })} />}
      {action === 'owner' && <Select value={data.owner_id || ''} onChange={(e) => setData({ owner_id: e.target.value })} placeholder={t('Choisir…')} options={refs.users.map((u) => ({ value: u.id, label: `${u.username} (${u.role})` }))} />}
      {action === 'max_connections' && <Input type="number" min={1} value={data.max_connections || 1} onChange={(e) => setData({ max_connections: Number(e.target.value) })} />}
      {action === 'set_exp' && <><Input type="date" value={data.exp_date || ''} onChange={(e) => setData({ exp_date: e.target.value })} /><QuickMonths small onPick={(n) => setData({ exp_date: plusMonths(null, n) })} /></>}
      {action === 'extend' && <Input type="number" min={1} value={data.days || 30} onChange={(e) => setData({ days: Number(e.target.value) })} />}
      {action === 'forced_server' && <><Select value={data.server_id || ''} onChange={(e) => setData({ server_id: e.target.value })} placeholder="— Automatique —" options={refs.servers.map((x) => ({ value: x.id, label: `${x.name} (${x.type})` }))} /><p className="text-xs text-slate-500">{t('Le serveur choisi est prioritaire : s\'il est hors ligne ou ne diffuse pas la chaîne, la line repasse en répartition automatique.')}</p></>}
      <div className="pt-2 border-t border-line flex flex-col gap-2">
        <Toggle checked={all} onChange={setAll} label={t('Appliquer à toutes les lines (pas seulement la sélection)')} />
        <Toggle checked={noRest} onChange={setNoRest} label={t('Exclure les lines restreamers')} />
      </div>
    </div>
  </Modal>;
}

/** Moyens de contact d'une line : menu déroulant des méthodes + liste des méthodes renseignées (clic = voir / modifier / retirer) */
export const CONTACT_METHODS = [
  { key: 'phone', label: 'Téléphone', icon: Phone, placeholder: '+33 6 12 34 56 78' },
  { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, placeholder: '+33 6 12 34 56 78' },
  { key: 'telegram', label: 'Telegram', icon: Send, placeholder: '@pseudo ou +33…' },
  { key: 'signal', label: 'Signal', icon: Shield, placeholder: '+33 6 12 34 56 78 ou pseudo' },
  { key: 'discord', label: 'Discord', icon: Gamepad2, placeholder: 'pseudo#0000 ou pseudo' },
  { key: 'instagram', label: 'Instagram', icon: Instagram, placeholder: '@compte' },
  { key: 'snapchat', label: 'Snapchat', icon: Ghost, placeholder: 'pseudo' },
  { key: 'other', label: 'Autre', icon: AtSign, placeholder: 'précisez (réseau, identifiant…)' },
];
export function ContactMethods({ value, legacy, onChange }) {
  const contacts = value && typeof value === 'object' ? value : {};
  const [open, setOpen] = useState(null); const [draft, setDraft] = useState('');
  const filled = CONTACT_METHODS.filter((m) => contacts[m.key]);
  const start = (key) => { setOpen(key); setDraft(contacts[key] || ''); };
  const commit = () => { const v = draft.trim(); const next = { ...contacts }; if (v) next[open] = v; else delete next[open]; onChange(next); setOpen(null); };
  const remove = (key) => { const next = { ...contacts }; delete next[key]; onChange(next); if (open === key) setOpen(null); };
  const cur = CONTACT_METHODS.find((m) => m.key === open);
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-1.5">
      {filled.map((m) => <button key={m.key} type="button" title={`${t(m.label)} : ${contacts[m.key]}`} onClick={() => start(m.key)} className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs ${open === m.key ? 'border-accent bg-accent/10 text-accent' : 'border-line bg-bg-3 text-slate-200 hover:border-accent/60'}`}><m.icon size={13} /><span className="font-medium">{t(m.label)}</span><span className="text-slate-400 max-w-[12rem] truncate">{contacts[m.key]}</span></button>)}
      {filled.length === 0 && !open && <span className="text-xs text-slate-500">{t('Aucun moyen de contact renseigné.')}{legacy ? ` ${t('Ancien champ contact :')} ${legacy}` : ''}</span>}
    </div>
    <Select className="!w-auto" value="" onChange={(e) => { if (e.target.value) start(e.target.value); }} placeholder={t('+ Ajouter une méthode…')} options={CONTACT_METHODS.map((m) => ({ value: m.key, label: contacts[m.key] ? `${t(m.label)} ✓` : t(m.label) }))} aria-label={t('Ajouter un moyen de contact')} />
    {cur && <div className="rounded-lg border border-line bg-bg-3 p-3 space-y-2">
      <div className="flex items-center gap-2 text-sm font-medium"><cur.icon size={15} className="text-accent" />{t(cur.label)}{contacts[cur.key] && <span className="text-xs text-slate-500 font-normal">· {t('renseigné')}</span>}</div>
      <div className="flex gap-2">
        <Input autoFocus value={draft} placeholder={cur.placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') setOpen(null); }} />
        <button type="button" className="btn-primary !px-3" title={t('Valider')} onClick={commit}><Check size={16} /></button>
        {contacts[cur.key] && <button type="button" className="btn-secondary !px-3 text-red-400" title={t('Retirer cette méthode')} onClick={() => remove(cur.key)}><Trash2 size={16} /></button>}
        <button type="button" className="btn-secondary !px-3" title={t('Fermer')} onClick={() => setOpen(null)}><X size={16} /></button>
      </div>
    </div>}
  </div>;
}

function LineForm({ data, refs, admin, onClose, onSaved }) {
  const { user } = useAuth();
  const [f, setF] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  const [mp, setMp] = useState(null);
  useEffect(() => { get('/lines/mail-status').then(setMp).catch(() => setMp(null)); }, []);
  const [after, setAfter] = useState(null); // modal après création : { line, mail, doMail }
  const [afterBusy, setAfterBusy] = useState(false);
  const finishAfter = async () => {
    if (!after) return; setAfterBusy(true);
    try {
      if (after.doMail) { try { const r = await post(`/lines/${after.line.id}/welcome-mail`, { to: String(after.mailTo || '').trim() || undefined }); toast.success(t('E-mail de création envoyé à {0}', r.to)); } catch (e) { toast.error(e); } }
    } finally { setAfterBusy(false); setAfter(null); onSaved(); }
  };
  useEffect(() => { setF(data ? { line_type: 'm3u', max_connections: 1, duration_days: 30, bouquet_ids: [], allowed_outputs: ['ts', 'm3u8'], ...data, exp_date: data.exp_date ? data.exp_date.slice(0, 10) : '' } : null); }, [data]);
  if (!f) return null;
  const isNew = !f.id;
  const emailOk = EMAIL_RE.test(String(f.email || '').trim());
  const emailRequired = isNew && !(admin && f.is_restreamer); // un restreamer n'est pas un client final : e-mail facultatif
  const s = (k) => (e) => setF({ ...f, [k]: e?.target ? (e.target.type === 'number' ? Number(e.target.value) : e.target.value) : e });
  const save = async () => {
    if (emailRequired && !emailOk) { toast.error(t('L\'adresse e-mail du client est obligatoire')); return; }
    if (!emailRequired && f.email && !emailOk) { toast.error(t('Adresse e-mail invalide')); return; }
    setBusy(true);
    try {
      const body = { ...f, package_id: f.package_id || null, forced_server_id: f.forced_server_id ? Number(f.forced_server_id) : null, owner_id: f.owner_id || undefined, exp_date: f.exp_date ? new Date(f.exp_date + 'T23:59:59').toISOString() : null, forced_country: f.forced_country || null,
        allowed_ips: typeof f.allowed_ips === 'string' ? f.allowed_ips.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : f.allowed_ips,
        allowed_user_agents: typeof f.allowed_user_agents === 'string' ? f.allowed_user_agents.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : f.allowed_user_agents };
      if (isNew && body.package_id) { delete body.exp_date; }
      if (isNew && body.exp_date) { delete body.duration_days; }
      if (isNew && !body.username) delete body.username; if (isNew && !body.password) delete body.password;
      ['owner_name', 'package_name', 'online', 'active_connections', 'last_active_at', 'last_ip', 'created_at', 'updated_at', 'id'].forEach((k) => delete body[k]);
      let created = null;
      if (isNew) created = await post('/lines', body); else await put(`/lines/${f.id}`, body);
      toast.success(t('Line enregistrée'));
      if (isNew && created?.id) {
        const askMail = !!(mp?.mail_available && created.email);
        if (askMail) {
          setAfter({ line: created, mail: askMail, doMail: mp.welcome_mail_default !== false });
          return; // la suite (e-mail de bienvenue) se joue dans le modal « Compte créé »
        }
      }
      onSaved();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const bq = refs.bouquets.map((b) => ({ value: b.id, label: t('{0} ({1} ch · {2} films · {3} séries)', b.name, b.streams, b.movies, b.series) }));
  return (<>
    <Modal open={!!data} onClose={onClose} title={isNew ? t('Nouvelle line') : t('Line {0}', f.username)} size="lg"
      footer={<>{emailRequired && !emailOk && <span className="text-xs text-amber-400 mr-auto">{t('Renseignez l\'e-mail du client pour enregistrer')}</span>}<button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy || (emailRequired && !emailOk)} title={emailRequired && !emailOk ? t('L\'adresse e-mail du client est obligatoire') : ''} onClick={save}>{t('Enregistrer')}</button></>}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('Type')}><Select value={f.line_type} onChange={s('line_type')} options={[{ value: 'm3u', label: t('M3U / Xtream (apps)') }, { value: 'mac', label: t('MAC (MAG / Stalker)') }, { value: 'enigma2', label: t('Enigma2') }]} /></Field>
        {f.line_type === 'mac' ? <Field label={t('Adresse MAC')} hint={t('Vide = générée (00:1A:79:…)')}><Input value={f.mac_address || ''} onChange={s('mac_address')} placeholder="00:1A:79:XX:XX:XX" /></Field> : <div />}
        <Field label={t('Username')} hint={isNew ? t('Vide = généré') : ''}><Input value={f.username || ''} onChange={s('username')} disabled={!isNew && !admin} /></Field>
        <Field label={t('Password')} hint={isNew ? t('Vide = généré') : ''}><Input value={f.password || ''} onChange={s('password')} /></Field>
        {isNew && !admin && user?.can_trial && <div className="sm:col-span-2"><Toggle checked={!!f.trial} onChange={(v) => setF({ ...f, trial: v, package_id: v ? '' : f.package_id })} label={t('Line d\'essai gratuite ({0} h, {1} connexion(s){2})', user.trial_duration_hours, user.trial_max_connections, user.trials_per_day ? `, max ${user.trials_per_day}/jour` : '')} /></div>}
        {(isNew || !admin) && !f.trial && <Field label={t('Package')} hint={admin ? t('Optionnel pour un admin') : t('Débité en crédits')} className="sm:col-span-2">
          <Select value={f.package_id || ''} onChange={s('package_id')} placeholder={admin ? '— Configuration manuelle —' : t('Choisir un package…')} options={refs.packages.map((p) => ({ value: p.id, label: `${p.name} — ${p.duration_days}j · ${p.max_connections} conn · ${p.is_trial ? t('Essai') : p.credits_cost + ' crédit(s)'}` }))} />
        </Field>}
        {/* expiration + connexions : à la création sans package (le package les fixe) ; à l'édition toujours visibles (admin modifiable, revendeur lecture seule) */}
        {(isNew ? !f.package_id : true) && <>
          {isNew ? <Field label={admin ? t('Durée (jours) ou date d\'expiration') : t('Durée (jours)')} hint={admin ? t('0 = illimité. Une date saisie à droite prime sur la durée.') : t('0 = illimité')}>
            <div className="flex flex-wrap gap-2 items-center">
              <Input type="number" className="!w-28" value={f.duration_days} onChange={(e) => setF({ ...f, duration_days: Number(e.target.value), exp_date: '' })} disabled={!!f.exp_date} />
              {admin && <><span className="text-xs text-slate-500">{t('ou')}</span><Input type="date" className="!w-44" value={f.exp_date || ''} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setF({ ...f, exp_date: e.target.value })} />{f.exp_date && <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => setF({ ...f, exp_date: '' })}>{t('Effacer la date')}</button>}</>}
            </div>
            <div className="mt-1"><QuickMonths small onPick={(n) => setF({ ...f, exp_date: '', duration_days: Math.round((new Date(plusMonths(null, n)) - Date.now()) / 86400e3) })} /></div>
          </Field> : <Field label={t('Date d\'expiration')} hint={admin ? t('Choisissez une date dans le calendrier ou saisissez-la (vide = illimité) ; les boutons ajoutent des mois à la date actuelle.') : t('Modifiable par un admin ; utilisez « Renouveler » pour prolonger.')}>
            <div className="flex flex-wrap gap-2 items-center">
              <Input type="date" className="!w-44" value={f.exp_date || ''} onChange={s('exp_date')} disabled={!admin} />
              {admin && f.exp_date && <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => setF({ ...f, exp_date: '' })}>{t('Illimitée')}</button>}
              {admin && <span className="text-xs text-slate-500">{f.exp_date ? fmtDay(f.exp_date) : t('illimitée')}</span>}
            </div>
            {admin && <div className="mt-1"><QuickMonths small onPick={(n) => setF({ ...f, exp_date: plusMonths(f.exp_date, n) })} /></div>}
          </Field>}
          <Field label={t('Connexions max')}><Input type="number" min={1} value={f.max_connections} onChange={s('max_connections')} disabled={!admin} /></Field>
        </>}
        {(admin || !f.package_id) && <Field label={t('Bouquets')} hint={!admin && bq.length ? t('{0} bouquet(s) attribuable(s) par votre compte', bq.length) : ''} className="sm:col-span-2"><MultiSelect options={bq} value={f.bouquet_ids || []} onChange={(v) => setF({ ...f, bouquet_ids: v })} /></Field>}
        {admin && <Field label={t('Propriétaire (revendeur)')}><Select value={f.owner_id || ''} onChange={s('owner_id')} placeholder="Moi" options={refs.users.map((u) => ({ value: u.id, label: `${u.username} (${u.role})` }))} /></Field>}
        <Field label={t('Pays forcé (ISO-2)')} hint={t('Vide = tous')}><Input value={f.forced_country || ''} onChange={s('forced_country')} placeholder="FR" maxLength={2} /></Field>
        {admin && <Field label={t('Serveur de connexion forcé')} hint={t('Vide = load balancing automatique')}><Select value={f.forced_server_id || ''} onChange={s('forced_server_id')} placeholder="— Automatique —" options={refs.servers.map((x) => ({ value: x.id, label: `${x.name} (${x.type})` }))} /></Field>}
        <Field label={t('Formats autorisés')}><div className="flex gap-4 pt-1">{['ts', 'm3u8'].map((o) => <label key={o} className="text-sm flex items-center gap-1"><input type="checkbox" className="accent-indigo-500" checked={(f.allowed_outputs || []).includes(o)} onChange={(e) => setF({ ...f, allowed_outputs: e.target.checked ? [...(f.allowed_outputs || []), o] : (f.allowed_outputs || []).filter((x) => x !== o) })} />{o}</label>)}</div></Field>
        {admin && <>
          <Field label={t('IPs autorisées (CIDR, une par ligne)')}><Textarea rows={2} value={Array.isArray(f.allowed_ips) ? f.allowed_ips.join('\n') : f.allowed_ips || ''} onChange={s('allowed_ips')} /></Field>
          <Field label={t('User-Agents autorisés (un par ligne)')} hint={t('Par défaut : le user-agent du lecteur doit contenir ce texte. Commencez la ligne par = pour exiger exactement ce texte (ex. =MonApp/2.1).')}><Textarea rows={2} value={Array.isArray(f.allowed_user_agents) ? f.allowed_user_agents.join('\n') : f.allowed_user_agents || ''} onChange={s('allowed_user_agents')} /></Field>
          <Field label={t('Notes admin')} className="sm:col-span-2"><Input value={f.notes || ''} onChange={s('notes')} /></Field>
        </>}
        <Field label={t('Notes revendeur')}><Input value={f.reseller_notes || ''} onChange={s('reseller_notes')} /></Field>
        <Field label={<>{t('E-mail du client')} {emailRequired && <span className="text-red-400">*</span>}</>} hint={isNew && !emailRequired ? t('Facultatif pour une line restreamer') : isNew ? t('Obligatoire : reçoit les rappels d\'expiration et le Bilan annuel') : !emailOk ? <span className="text-amber-400">{t('Aucun e-mail : cette line ne recevra pas de rappel d\'expiration')}</span> : t('Reçoit les rappels d\'expiration et le Bilan annuel')}><Input type="email" required value={f.email || ''} onChange={s('email')} placeholder="client@exemple.com" /></Field>
        <Field label={t('Moyens de contact')} hint={t('Choisissez une méthode pour l\'ajouter ; cliquez sur une méthode renseignée pour voir ou modifier ses informations.')}><ContactMethods value={f.contacts} legacy={f.contact} onChange={(v) => setF({ ...f, contacts: v })} /></Field>
        <div className="sm:col-span-2 flex flex-wrap gap-6 pt-1">
          <Toggle checked={f.enabled !== false} onChange={(v) => setF({ ...f, enabled: v })} label={t('Activée')} />
          {admin && <Toggle checked={f.admin_enabled !== false} onChange={(v) => setF({ ...f, admin_enabled: v })} label={t('Activée (admin)')} />}
          {admin && <Toggle checked={!!f.is_restreamer} onChange={(v) => setF({ ...f, is_restreamer: v })} label={t('Restreamer (bypass limites IP/ISP)')} />}
          <Toggle checked={!!f.low_latency_mode} onChange={(v) => setF({ ...f, low_latency_mode: v })} label={t('Faible latence (préchargement réduit, réglé dans Paramètres)')} />
          {admin && <Toggle checked={!!f.blocked_isps_bypass} onChange={(v) => setF({ ...f, blocked_isps_bypass: v })} label={t('Bypass ISP bloqués')} />}
          {admin && <Toggle checked={!!f.allow_datacenter} onChange={(v) => setF({ ...f, allow_datacenter: v })} label={t('Autoriser les datacenters (les VPN restent bloqués)')} />}
          {admin && <Toggle checked={!!f.allow_vpn} onChange={(v) => setF({ ...f, allow_vpn: v })} label={t('Autoriser les VPN')} />}
          {admin && <Toggle checked={!!f.is_isplock} onChange={(v) => setF({ ...f, is_isplock: v })} label={t('Verrou ISP (1er FAI vu)')} />}
          {admin && <Toggle checked={!!f.token_mode} onChange={(v) => setF({ ...f, token_mode: v })} label={t('Mode jetons (restreamer / site web) : liens à usage unique via /play/token.php')} />}
          {admin && <Toggle checked={!!f.bypass_ua} onChange={(v) => setF({ ...f, bypass_ua: v })} label={t('Bypass User-Agents bloqués')} />}
          {admin && isNew && <Toggle checked={!!f.is_trial} onChange={(v) => setF({ ...f, is_trial: v })} label={t('Essai')} />}
        </div>
      </div>
    </Modal>
    <Modal open={!!after} onClose={() => { if (!afterBusy) { setAfter(null); onSaved(); } }} title={t('Line « {0} » créée', after?.line?.username || '')} size="sm"
      footer={<><button className="btn-secondary" disabled={afterBusy} onClick={() => { setAfter(null); onSaved(); }}>{t('Ignorer')}</button><button className="btn-primary" disabled={afterBusy || !after?.doMail} onClick={finishAfter}>{afterBusy ? t('En cours…') : t('Valider')}</button></>}>
      <div className="space-y-3 text-sm">
        <p className="text-slate-400 text-xs">{t('Que souhaitez-vous faire pour ce nouveau compte ?')}</p>
        {after?.mail && <label className="flex items-start gap-2 cursor-pointer"><input type="checkbox" className="mt-0.5" checked={!!after.doMail} onChange={(e) => setAfter({ ...after, doMail: e.target.checked })} /><span><span className="font-medium">{t('Envoyer l\'e-mail de création à {0}', after.line.email)}</span><span className="block text-xs text-slate-500">{t('Identifiants, lien M3U, espace client (gabarit « E-mail de création de compte »)')}</span></span></label>}
        {after?.mail && after.doMail && <Input type="email" className="text-xs" value={after.mailTo || ''} onChange={(e) => setAfter({ ...after, mailTo: e.target.value })} placeholder={t('Autre destinataire (sinon {0})', after.line.email)} aria-label={t('Autre destinataire')} />}
      </div>
    </Modal>
  </>);
}

/** Destinataire au choix d'un e-mail envoyé à la main : vide = e-mail du compte */
function MailTo({ value, onChange, line, small }) { return <Input type="email" className={`!w-56 ${small ? '!py-1 text-xs' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} placeholder={line?.email ? t('Autre destinataire (sinon {0})', line.email) : t('Destinataire')} aria-label={t('Autre destinataire')} />; }

/** Bouton « Envoyer le rappel d'expiration » (tous rôles ayant accès à la line) + date du dernier rappel */
export function ExpiryMailButton({ line, lastAt, onSent, small }) {
  const [busy, setBusy] = useState(false); const [to, setTo] = useState(''); const toast = useToast();
  const disabled = busy || !line?.exp_date || !(line?.email || to.trim());
  const why = !line?.exp_date ? t('Cette line n\'a pas de date d\'expiration') : !(line?.email || to.trim()) ? t('Cette line n\'a pas d\'adresse e-mail') : '';
  const send = async () => { setBusy(true); try { const r = await post(`/lines/${line.id}/expiry-mail`, { to: to.trim() || undefined }); toast.success(t('Rappel d\'expiration envoyé à {0} ({1} jour(s) restant(s))', r.to, r.days)); onSent?.(r); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className={`btn-secondary ${small ? '!py-1 text-xs' : ''}`} disabled={disabled} title={why} onClick={send}><Mail size={15} />{busy ? t('Envoi…') : t('Envoyer le rappel d\'expiration')}</button><MailTo value={to} onChange={setTo} line={line} small={small} />
    <span className="text-xs text-slate-500">{lastAt ? t('Dernier rappel : {0}', fmtDate(lastAt)) : t('Aucun rappel envoyé')}</span>
  </div>;
}

/** Bouton « (Re)envoyer l'e-mail de création de compte » : identifiants + liens, gabarit du propriétaire (revendeur → parent → panel) */
export function WelcomeMailButton({ line, lastAt, onSent, small }) {
  const [busy, setBusy] = useState(false); const [to, setTo] = useState(''); const toast = useToast();
  const send = async () => { setBusy(true); try { const r = await post(`/lines/${line.id}/welcome-mail`, { to: to.trim() || undefined }); toast.success(t('E-mail de création envoyé à {0}', r.to)); onSent?.(r); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className={`btn-secondary ${small ? '!py-1 text-xs' : ''}`} disabled={busy || !(line?.email || to.trim())} title={!(line?.email || to.trim()) ? t('Cette line n\'a pas d\'adresse e-mail') : t('Identifiants, lien M3U, espace client')} onClick={send}><Mail size={15} />{busy ? t('Envoi…') : t('Envoyer l\'e-mail de création')}</button><MailTo value={to} onChange={setTo} line={line} small={small} />
    <span className="text-xs text-slate-500">{lastAt ? t('Dernier envoi : {0}', fmtDate(lastAt)) : t('Jamais envoyé')}</span>
  </div>;
}
function LineDetail({ line, onClose }) {
  const { hasPerm } = useAuth(); const net = hasPerm('conn_network'); // 3.25 — sous-droits des connexions
  const [tab, setTab] = useState('links'); const [out, setOut] = useState(null); const [info, setInfo] = useState(null); const [activity, setActivity] = useState([]); const [diag, setDiag] = useState(null); const [diagBusy, setDiagBusy] = useState(false);
  useEffect(() => { if (!line) return; setTab('links'); setDiag(null); get(`/lines/${line.id}/outputs`).then(setOut); get(`/lines/${line.id}`).then(setInfo); if (hasPerm('lines_activity')) get(`/lines/${line.id}/activity`).then(setActivity).catch(() => setActivity([])); else setActivity([]); }, [line]);
  const runDiag = async () => { setDiagBusy(true); try { setDiag(await post(`/lines/${line.id}/diagnose`, {})); } catch (e) { setDiag({ error: e.message, steps: [] }); } finally { setDiagBusy(false); } };
  if (!line) return null;
  return (
    <Modal open={!!line} onClose={onClose} title={t('Line {0}', line.username)} size="lg">
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'links', label: t('Liens & sorties') }, { value: 'conn', label: t('Connexions ({0})', info?.connections?.length ?? 0) }, { value: 'activity', label: t('Activité') }, { value: 'diag', label: t('Diagnostic') }].filter((x) => (x.value !== 'conn' || hasPerm('conn_view')) && (x.value !== 'activity' || hasPerm('lines_activity')))} />
      {tab === 'links' && out && <div className="space-y-4 text-sm">
        <div className="rounded-lg border border-line bg-bg-3/60 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-400"><div>{t('Expiration :')} <b className="text-slate-200">{fmtDay(line.exp_date) || t('illimitée')}</b>{line.email ? <> · {line.email}</> : <span className="text-amber-400"> · {t('sans e-mail')}</span>}</div></div>
          <div className="flex flex-col gap-1.5"><ExpiryMailButton line={info || line} lastAt={info?.last_expiry_mail_at} small onSent={(r) => setInfo((i) => ({ ...(i || {}), last_expiry_mail_at: r.sent_at }))} /><WelcomeMailButton line={info || line} lastAt={info?.last_welcome_mail_at} small onSent={(r) => setInfo((i) => ({ ...(i || {}), last_welcome_mail_at: r.sent_at }))} /></div>
        </div>
        <SpeedTests id={line.id} />
        <div><div className="label">{t('Playlist M3U (MPEG-TS)')}</div><Copyable value={out.m3u} /></div>
        <div><div className="label">{t('Playlist M3U (HLS)')}</div><Copyable value={out.m3u_hls} /></div>
        <div className="grid sm:grid-cols-3 gap-3"><div><div className="label">{t('Xtream — URL')}</div><Copyable value={out.xtream.url} /></div><div><div className="label">{t('Username')}</div><Copyable value={out.xtream.username} /></div><div><div className="label">{t('Password')}</div><Copyable value={out.xtream.password} /></div></div>
        <div><div className="label">{t('EPG XMLTV')}</div><Copyable value={out.epg} /></div>
        {out.portal && <div className="grid sm:grid-cols-2 gap-3"><div><div className="label">{t('Portail MAG / Stalker')}</div><Copyable value={out.portal.url} /></div><div><div className="label">MAC</div><Copyable value={out.portal.mac} /></div></div>}
        <div><div className="label">{t('Enigma2 (script d\'installation)')}</div><Copyable value={`wget -qO- "${out.enigma2}" | sh`} /></div>
        {line.token_mode && <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 text-xs space-y-2"><div className="font-medium text-amber-300">{t('Mode jetons actif : les liens ci-dessus sont refusés. Le site du restreamer demande un jeton par spectateur et par zapping :')}</div>
          <Copyable value={`${out.xtream.url}/play/token.php?username=${out.xtream.username}&password=${out.xtream.password}&stream=ID&type=live&output=ts&viewer=ID_SPECTATEUR&ip=IP_SPECTATEUR`} />
          <div className="text-slate-400">{t('Si c\'est votre serveur qui demande le jeton et le lecteur du spectateur (autre IP) qui lit l\'URL, passez son adresse dans')} <code>&ip=</code> {t(': le jeton est lié d\'avance à cette IP et refusé partout ailleurs. Sans')} <code>ip</code>{t(', il se lie à la première origine qui l\'ouvre.')}</div>
          <div className="text-slate-400">{t('Réponse JSON')} <code>{'{ url, token, expires_in }'}</code>. L'URL <code>/play/&lt;token&gt;/ID.ts</code> {t('(ou')} <code>.m3u8</code>{t(') se lie à la première IP + lecteur qui l\'ouvre, n\'est jouable qu\'une fois (TS) ou tant que la lecture dure (HLS), et est révoquée dès qu\'un nouveau jeton est demandé pour le même')} <code>viewer</code> {t('(changement de chaîne). Films / séries :')} <code>type=movie|series</code> → <code>/play/&lt;token&gt;/movie/ID</code>.</div></div>}
      </div>}
      {tab === 'conn' && <div className="space-y-2">
        {!info?.connections?.length && <p className="text-sm text-slate-500">{t('Aucune connexion active.')}</p>}
        {info?.connections?.map((c) => <div key={c.connId} className="bg-bg-3 rounded-lg p-3 text-sm flex flex-wrap gap-x-4 gap-y-1 items-center">
          <span className="font-mono">{c.ip}</span>{c.country && <Badge>{c.country}</Badge>}{c.isp && <span className="text-xs text-slate-400">{c.isp}</span>}<span className="text-slate-400">{c.type} #{c.id} .{c.container}</span><span className="text-xs text-slate-500 truncate max-w-xs" title={c.ua}>{c.ua}</span><span className="text-xs text-slate-500 ml-auto">{fmtDuration((Date.now() - Number(c.started)) / 1000)}</span>
          <button className="text-xs text-red-400 hover:underline" onClick={async () => { await post(`/lines/connections/${c.connId}/kill`); setInfo(await get(`/lines/${line.id}`)); }}>couper</button>
        </div>)}
      </div>}
      {tab === 'activity' && <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr><th className="th">{t('Début')}</th><th className="th">{t('Contenu')}</th><th className="th">IP</th>{net && <><th className="th">ISP</th><th className="th">{t('Agent')}</th></>}<th className="th">{t('Durée')}</th></tr></thead>
        <tbody>{activity.map((a) => <tr key={a.id}><td className="td">{fmtDate(a.started_at)}</td><td className="td">{a.stream_name || `${a.stream_type} #${a.stream_id}`}</td><td className="td font-mono">{a.ip} {a.country}</td>{net && <><td className="td">{a.isp || '—'}</td><td className="td truncate max-w-[160px]" title={a.user_agent}>{a.user_agent}</td></>}<td className="td">{a.ended_at ? fmtDuration((new Date(a.ended_at) - new Date(a.started_at)) / 1000) : <Badge color="green" dot>en cours</Badge>}</td></tr>)}</tbody></table>
        {!activity.length && <p className="text-sm text-slate-500 p-4">{t('Aucune activité.')}</p>}</div>}
      {tab === 'diag' && <div className="space-y-3 text-sm">
        <p className="text-xs text-slate-400">{t('Teste depuis le serveur, avec les identifiants de cette line et l\'URL publique : player_api, playlist HLS, un segment, puis le flux MPEG-TS (temps de premier octet et débit). Utile quand une application charge lentement ou pas du tout.')}</p>
        <button className="btn-primary" disabled={diagBusy} onClick={runDiag}>{diagBusy ? t('Test en cours…') : t('Lancer le diagnostic')}</button>
        {diag?.error && <p className="text-red-400">{diag.error}</p>}
        {diag?.steps?.length > 0 && <table className="w-full text-xs"><thead><tr><th className="th">{t('Étape')}</th><th className="th">{t('Statut')}</th><th className="th">1er octet</th><th className="th">{t('Débit')}</th><th className="th">{t('Détail')}</th></tr></thead>
          <tbody>{diag.steps.map((st) => <tr key={st.name}><td className="td font-medium">{st.name}</td><td className="td">{st.ok ? <Badge color="green">{st.status}</Badge> : <Badge color="red">{st.status || 'erreur'}</Badge>}</td><td className="td">{st.ttfb_ms != null ? `${st.ttfb_ms} ms` : '—'}</td><td className="td">{st.kbps ? `${st.kbps} kb/s` : '—'}</td><td className="td text-slate-400 break-all max-w-xs">{st.error || (st.headers?.['content-type'] || '')}{st.headers?.['content-encoding'] ? ` · ${st.headers['content-encoding']}` : ''}{st.headers?.['cf-ray'] ? ' · Cloudflare' : ''}</td></tr>)}</tbody></table>}
        {diag?.hints?.length > 0 && <div className="bg-amber-500/10 border border-amber-500/40 rounded-lg p-3 space-y-1 text-amber-200 text-xs">{diag.hints.map((h, i) => <p key={i}>• {h}</p>)}</div>}
        {diag && !diag.error && !diag.hints?.length && <p className="text-emerald-400 text-xs">{t('Aucun problème détecté côté serveur. Si une application reste lente : privilégiez HLS sur mobile et MPEG-TS sur PC/VLC, et vérifiez que le domaine des flux n\'est pas proxifié par Cloudflare.')}</p>}
      </div>}
    </Modal>
  );
}

function ExtendModal({ line, refs, admin, onClose, onDone }) {
  const [pkg, setPkg] = useState(''); const [days, setDays] = useState(30); const [busy, setBusy] = useState(false); const toast = useToast();
  if (!line) return null;
  const run = async () => { setBusy(true); try { await post(`/lines/${line.id}/extend`, pkg ? { package_id: pkg } : { days }); toast.success(t('Line prolongée')); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <Modal open={!!line} onClose={onClose} title={`Prolonger ${line.username}`} size="sm" footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={run}>{t('Prolonger')}</button></>}>
    <div className="space-y-4">
      <p className="text-sm text-slate-400">{t('Expiration actuelle :')} {fmtDay(line.exp_date)}</p>
      <Field label={t('Package')}><Select value={pkg} onChange={(e) => setPkg(e.target.value)} placeholder={admin ? t('— Durée manuelle —') : t('Choisir…')} options={refs.packages.filter((p) => !p.is_trial).map((p) => ({ value: p.id, label: t('{0} — {1}j · {2} crédit(s)', p.name, p.duration_days, p.credits_cost) }))} /></Field>
      {admin && !pkg && <><Field label={t('Ajout rapide')}><QuickMonths onPick={async (n) => { setBusy(true); try { await post(`/lines/${line.id}/extend`, { months: n }); toast.success(t('Line prolongée de {0} mois', n)); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); } }} /></Field>
      <Field label={t('ou jours à ajouter')}><Input type="number" value={days} onChange={(e) => setDays(Number(e.target.value))} /></Field></>}
    </div>
  </Modal>;
}
