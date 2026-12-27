import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Coins, History, Eye } from 'lucide-react';
import { get, post, put, del, fmtDate } from '../lib/api.js';
import { useAuth, ROLE_LEVEL } from '../lib/auth.jsx';
import { roleCounts, byRole } from '../lib/userRoles.js';
import { Modal, Field, Input, Select, Badge, StatusBadge, PageHeader, useToast, useConfirm, Empty, Textarea, MultiSelect, Toggle } from '../components/ui.jsx';

// staff : page « Admins & Resellers » du menu Sécurité. 3.24.0 — elle ne gardait que les admins et superadmins : un revendeur
// créé là n'y apparaissait pas. Elle montre maintenant tous les comptes que le serveur renvoie, avec un filtre par rôle.
export default function Users({ staff = false }) {
  const { user, hasRole, refreshMe } = useAuth();
  const [bouquets, setBouquets] = useState([]); const [servers, setServers] = useState([]);
  useEffect(() => { if (hasRole('admin')) { get('/bouquets/available/list').then(setBouquets).catch(() => {}); get('/servers?limit=100').then((r) => setServers(r.rows)).catch(() => {}); } }, []);
  const [groups, setGroups] = useState([]); useEffect(() => { if (hasRole('admin')) get('/users/groups').then(setGroups).catch(() => {}); }, []);
  const [all, setRows] = useState([]); const [role, setRole] = useState(''); const rows = byRole(all, role); const counts = roleCounts(all); const [q, setQ] = useState(''); const [edit, setEdit] = useState(null); const [credit, setCredit] = useState(null); const [hist, setHist] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  // 3.25 — aperçu en lecture seule : la fenêtre est ouverte tout de suite (sinon le navigateur la bloque), puis reçoit le jeton
  const viewAs = async (r) => { const w = window.open('about:blank', '_blank'); try { const v = await post(`/users/${r.id}/view-as`); if (w) { w.opener = null; w.location.href = `/#view=${v.access}`; } } catch (e) { if (w) w.close(); toast.error(e); } };
  const load = () => get(`/users${q ? `?q=${encodeURIComponent(q)}` : ''}`).then(setRows).catch((e) => toast.error(e));
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [q]);
  const roles = user.role === 'superadmin' ? ['superadmin', 'admin', 'reseller', 'subreseller'] : user.role === 'admin' ? ['reseller', 'subreseller'] : ['subreseller'];
  const save = async () => {
    try {
      const b = { ...edit, allowed_ips: typeof edit.allowed_ips === 'string' ? edit.allowed_ips.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : edit.allowed_ips };
      if (edit.id) { if (!b.password) delete b.password; await put(`/users/${edit.id}`, b); } else await post('/users', b);
      // compte créé : visible tout de suite en tête de liste (le plus récent d'abord), quels que soient le filtre et la recherche en cours
      const created = !edit.id; setEdit(null); if (created) setRole(''); if (created && q) setQ(''); else load(); refreshMe(); toast.success(t('Enregistré'));
    } catch (e) { toast.error(e); }
  };
  const addCredits = async () => { try { await post(`/users/${credit.id}/credits`, { amount: Number(credit.amount), reason: credit.reason }); setCredit(null); load(); refreshMe(); toast.success(t('Crédits mis à jour')); } catch (e) { toast.error(e); } };
  return <div>
    <PageHeader title={staff ? t('Admins & Resellers') : t('Utilisateurs')} sub={staff ? t('Superadmins, admins, revendeurs et sous-revendeurs : groupe, droits, double authentification') : t('Admins, revendeurs et sous-revendeurs — hiérarchie et crédits')}><button className="btn-primary" onClick={() => setEdit({ username: '', password: '', role: roles[roles.length - 1], credits: 0, email: '', notes: '', allowed_ips: '' })}><Plus size={16} />{t('Nouvel utilisateur')}</button></PageHeader>
    <div className="card overflow-hidden">
      <div className="p-3 border-b border-line flex flex-wrap items-center gap-2"><Input placeholder={t('Rechercher…')} value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" />
        <span className="flex flex-wrap gap-1 text-xs" role="group" aria-label={t('Filtrer par rôle')}>{[{ role: '', n: all.length }, ...counts].map((c) => <button key={c.role} className={`${role === c.role ? 'btn-primary' : 'btn-secondary'} !py-1 !px-2`} aria-pressed={role === c.role} onClick={() => setRole(c.role)}>{{ '': t('Tous'), superadmin: t('Superadmins'), admin: t('Admins'), reseller: t('Revendeurs'), subreseller: t('Sous-revendeurs') }[c.role]} <span className="opacity-70">{c.n}</span></button>)}</span></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[800px]"><thead><tr><th className="th">{t('Utilisateur')}</th><th className="th">{t('Rôle')}</th><th className="th">{t('Parent')}</th><th className="th">{t('Crédits')}</th><th className="th">{t('Lines')}</th><th className="th">{t('Statut')}</th><th className="th">{t('Dernière connexion')}</th><th className="th text-right">{t('Actions')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="hover:bg-bg-3/60">
          <td className="td"><div className="font-medium">{r.username}{r.totp_enabled && <Badge color="green">2FA</Badge>}{r.totp_required && !r.totp_enabled && <Badge color="yellow">2FA requise</Badge>}</div><div className="text-xs text-slate-500">{r.email || ''}</div></td>
          <td className="td"><Badge color={r.role === 'superadmin' ? 'red' : r.role === 'admin' ? 'purple' : r.role === 'reseller' ? 'blue' : 'gray'}>{r.role}</Badge>{r.group_id && groups.find((g) => g.id === r.group_id) && <div className="text-xs text-slate-500 mt-0.5">{groups.find((g) => g.id === r.group_id).name}</div>}</td>
          <td className="td text-slate-400">{r.parent_name || '—'}</td>
          <td className="td"><span className="font-mono text-amber-400">{r.credits}</span></td>
          <td className="td">{r.lines_count}{r.children_count > 0 && <span className="text-xs text-slate-500"> · {r.children_count} sous-comptes</span>}{r.can_trial && <div className="text-xs text-slate-500">essais : {r.trials_today}{r.trials_per_day ? `/${r.trials_per_day}` : ''} aujourd'hui</div>}{r.allowed_bouquet_ids?.length > 0 && <div className="text-xs text-slate-500">{r.allowed_bouquet_ids.length} {t('bouquet(s) autorisé(s)')}</div>}</td>
          <td className="td"><StatusBadge status={r.status} /></td>
          <td className="td text-xs text-slate-400">{fmtDate(r.last_login_at)}<div className="font-mono">{r.last_login_ip || ''}</div></td>
          <td className="td text-right whitespace-nowrap">
            <button className="btn-icon text-amber-400" title={t('Crédits')} onClick={() => setCredit({ ...r, amount: 10, reason: '' })}><Coins size={16} /></button>
            <button className="btn-icon" title={t('Historique crédits')} onClick={() => setHist(r)}><History size={16} /></button>
            {hasRole('superadmin') && r.role !== 'superadmin' && r.status === 'active' && <button className="btn-icon" title={t('Voir le panel comme ce compte (lecture seule)')} aria-label={t('Voir le panel comme ce compte (lecture seule)')} onClick={() => viewAs(r)}><Eye size={16} /></button>}
            {ROLE_LEVEL[user.role] > ROLE_LEVEL[r.role] && <><button className="btn-icon" onClick={() => setEdit({ ...r, password: '', allowed_ips: (r.allowed_ips || []).join('\n') })}><Pencil size={16} /></button>
              <button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ? Ses lines seront réattribuées au parent.', r.username))) { await del(`/users/${r.id}`); load(); } }}><Trash2 size={16} /></button></>}
          </td></tr>)}</tbody></table>{!rows.length && <Empty text={t('Aucun utilisateur')} />}</div>
    </div>
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier {0}', edit.username) : t('Nouvel utilisateur')} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('Username')}><Input value={edit.username} onChange={(e) => setEdit({ ...edit, username: e.target.value })} disabled={!!edit.id} /></Field>
        <Field label={edit.id ? t('Nouveau mot de passe (vide = inchangé)') : t('Mot de passe')}><Input type="password" value={edit.password || ''} onChange={(e) => setEdit({ ...edit, password: e.target.value })} /></Field>
        <Field label={t('Rôle')}><Select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })} options={roles} /></Field>
        <Field label={t('Email')}><Input value={edit.email || ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
        {!edit.id && <Field label={t('Crédits initiaux')} hint={hasRole('admin') ? '' : t('Débités de votre solde')}><Input type="number" value={edit.credits} onChange={(e) => setEdit({ ...edit, credits: e.target.value })} /></Field>}
        {edit.id && <Field label={t('Statut')}><Select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })} options={['active', 'disabled', 'banned']} /></Field>}
        {hasRole('admin') && edit.id && <Field label={t('Parent (ID)')}><Input type="number" value={edit.parent_id || ''} onChange={(e) => setEdit({ ...edit, parent_id: e.target.value ? Number(e.target.value) : null })} /></Field>}
        <Field label={t('IPs autorisées (CIDR, une par ligne)')} className="sm:col-span-2"><Textarea rows={2} value={edit.allowed_ips || ''} onChange={(e) => setEdit({ ...edit, allowed_ips: e.target.value })} /></Field>
        <Field label={t('Notes')} className="sm:col-span-2"><Input value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
        {hasRole('admin') && edit.role !== 'admin' && <>
          <div className="sm:col-span-2 border-t border-line pt-3 text-sm font-medium">{t('Restrictions revendeur')}</div>
          <Field label={t('Bouquets attribuables')} hint={t('Vide = tous les bouquets. Les sous-revendeurs héritent de cette liste.')} className="sm:col-span-2"><MultiSelect options={bouquets.map((b) => ({ value: b.id, label: b.name }))} value={edit.allowed_bouquet_ids || []} onChange={(v) => setEdit({ ...edit, allowed_bouquet_ids: v })} /></Field>
          <div className="sm:col-span-2"><Toggle checked={!!edit.can_trial} onChange={(v) => setEdit({ ...edit, can_trial: v })} label={t('Peut créer des lines d\'essai (gratuites)')} /></div>
          {edit.can_trial && <>
            <Field label={t('Essais max par 24 h')} hint={t('0 = illimité')}><Input type="number" min={0} value={edit.trials_per_day ?? 0} onChange={(e) => setEdit({ ...edit, trials_per_day: e.target.value })} /></Field>
            <Field label={t('Durée d\'un essai (heures)')}><Input type="number" min={1} value={edit.trial_duration_hours ?? 24} onChange={(e) => setEdit({ ...edit, trial_duration_hours: e.target.value })} /></Field>
            <Field label={t('Connexions d\'un essai')}><Input type="number" min={1} value={edit.trial_max_connections ?? 1} onChange={(e) => setEdit({ ...edit, trial_max_connections: e.target.value })} /></Field>
          </>}
          <Field label={t('Serveur forcé par défaut')} hint={t('Appliqué aux nouvelles lines de ce revendeur')}><Select value={edit.forced_server_id || ''} onChange={(e) => setEdit({ ...edit, forced_server_id: e.target.value })} placeholder="— Automatique —" options={servers.map((x) => ({ value: x.id, label: `${x.name} (${x.type})` }))} /></Field>
          {edit.id && edit.forced_server_id && <div className="flex items-end pb-2"><Toggle checked={!!edit.apply_forced_server_to_lines} onChange={(v) => setEdit({ ...edit, apply_forced_server_to_lines: v })} label={t('Appliquer aussi à toutes ses lines existantes')} /></div>}
        </>}
        {edit.id && <label className="text-sm flex items-center gap-2 sm:col-span-2"><input type="checkbox" className="accent-indigo-500" checked={!!edit.totp_required} onChange={(e) => setEdit({ ...edit, totp_required: e.target.checked })} />{t('Exiger la 2FA (TOTP) : l\'utilisateur devra la configurer à sa prochaine connexion')}</label>}
        {edit.id && edit.totp_enabled && <label className="text-sm flex items-center gap-2 sm:col-span-2"><input type="checkbox" className="accent-indigo-500" checked={!!edit.totp_reset} onChange={(e) => setEdit({ ...edit, totp_reset: e.target.checked })} />{t('Réinitialiser le 2FA de cet utilisateur')}</label>}
        {hasRole('admin') && edit.role !== 'superadmin' && ROLE_LEVEL[user.role] > ROLE_LEVEL[edit.role] && groups.length > 0 && <Field label={t('Groupe')} hint={t('Ses droits remplacent ceux du rôle (Sécurité & accès → Groups & Permissions).')} className="sm:col-span-2"><Select value={edit.group_id || ''} onChange={(e) => setEdit({ ...edit, group_id: e.target.value ? Number(e.target.value) : null })} placeholder={t('Aucun groupe (droits du rôle)')} options={groups.map((g) => ({ value: g.id, label: g.name }))} /></Field>}
        {hasRole('admin') && edit.role !== 'superadmin' && ROLE_LEVEL[user.role] > ROLE_LEVEL[edit.role] && <PermissionsSection edit={edit} setEdit={setEdit} base={groups.find((g) => g.id === edit.group_id)?.permissions || null} />}
      </div>}
    </Modal>
    <Modal open={!!credit} onClose={() => setCredit(null)} title={t('Crédits — {0}', credit?.username)} size="sm" footer={<><button className="btn-secondary" onClick={() => setCredit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={addCredits}>{t('Appliquer')}</button></>}>
      {credit && <div className="space-y-4"><p className="text-sm text-slate-400">{t('Solde actuel :')} <span className="text-amber-400 font-mono">{credit.credits}</span>{!hasRole('admin') && <> {t('· votre solde :')} <span className="text-amber-400 font-mono">{user.credits}</span></>}</p>
        <Field label={t('Montant (négatif = retrait)')}><Input type="number" step="0.5" value={credit.amount} onChange={(e) => setCredit({ ...credit, amount: e.target.value })} /></Field>
        <Field label={t('Motif')}><Input value={credit.reason} onChange={(e) => setCredit({ ...credit, reason: e.target.value })} /></Field></div>}
    </Modal>
    <CreditHistory user={hist} onClose={() => setHist(null)} />
  </div>;
}

/** Permissions granulaires : catalogue servi par le serveur (lib/permissions.js). Une clé non surchargée suit le défaut du rôle
 *  (admin = tout, revendeur = rien) ; on peut retirer un droit à un admin ou en accorder un à un revendeur. */
// group : édition d'un groupe (base = rien, seules les cases cochées sont accordées) ; base : droits du groupe de l'utilisateur, qui remplacent le défaut du rôle
export function PermissionsSection({ edit, setEdit, group = false, base = null }) {
  const [catalog, setCatalog] = useState(null); const [openSub, setOpenSub] = useState({});
  useEffect(() => { get('/users/permissions').then(setCatalog).catch(() => setCatalog([])); }, []);
  const roleDefault = !group && ROLE_LEVEL[edit.role] >= ROLE_LEVEL.admin;
  // 3.25 — sous-droits (informations affichées) : réservés aux revendeurs ; accordés par défaut, sauf les informations sensibles
  const subDef = {}; for (const g of catalog || []) for (const i of g.items) { if (g.info) subDef[i.key] = !i.sensitive; for (const s of i.sub || []) subDef[s.key] = !s.sensitive; }
  const def = (k) => (base && typeof base[k] === 'boolean' ? base[k] : roleDefault || !!subDef[k]);
  const perms = edit.permissions || {};
  const effective = (k) => (typeof perms[k] === 'boolean' ? perms[k] : def(k));
  const toggle = (k, v) => setEdit((prev) => { const next = { ...(prev.permissions || {}) }; if (v === def(k)) delete next[k]; else next[k] = v; return { ...prev, permissions: next }; });
  const setGroup = (items, v) => setEdit((prev) => { const next = { ...(prev.permissions || {}) }; for (const { key } of items) { if (v === def(key)) delete next[key]; else next[key] = v; } return { ...prev, permissions: next }; });
  const overrides = Object.keys(perms).length;
  if (!catalog) return null;
  const mark = (key) => !group && typeof perms[key] === 'boolean' && <span className="ml-1 text-[10px] text-amber-400" title={t('Exception propre à ce compte')}>●</span>;
  const box = (key, label, sensitive, disabled) => <label key={key} className={`flex items-start gap-2 text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
    <input type="checkbox" className="accent-indigo-500 mt-0.5" disabled={disabled} checked={!disabled && effective(key)} onChange={(e) => toggle(key, e.target.checked)} />
    <span className={typeof perms[key] === 'boolean' ? 'text-slate-100' : 'text-slate-300'}>{t(label)}{sensitive && <span className="ml-1.5 px-1 rounded bg-amber-500/15 text-amber-300 text-[10px] whitespace-nowrap">{t('sensible')}</span>}{mark(key)}</span>
  </label>;
  const links = (items) => <div className="flex gap-1 shrink-0"><button type="button" className="text-[11px] text-accent hover:underline" onClick={() => setGroup(items, true)}>{t('Tout')}</button><span className="text-slate-600 text-[11px]">·</span><button type="button" className="text-[11px] text-accent hover:underline" onClick={() => setGroup(items, false)}>{t('Rien')}</button></div>;
  return <div className="sm:col-span-2 border border-line rounded-lg p-4 space-y-4">
    <div className="flex items-center justify-between gap-2 flex-wrap">
      <div>
        <div className="text-sm font-semibold">{t('Permissions')}</div>
        <p className="text-xs text-slate-500">{group ? t('Cochez les droits accordés aux membres du groupe. Tout ce qui n\'est pas coché leur est refusé, même pour un admin.') : base ? t('Les droits de son groupe s\'appliquent. Cochez ou décochez ici pour faire une exception sur ce compte.') : roleDefault ? t('Un admin a tous les droits par défaut : décochez ceux que vous voulez lui retirer.') : t('Un revendeur n\'a aucun de ces droits par défaut : cochez ceux que vous voulez lui accorder (le menu correspondant apparaît dans son panel).')}</p>
        {!roleDefault && <p className="text-xs text-slate-500 mt-1">{t('Sous chaque droit « Voir… », choisissez les informations affichées aux revendeurs. Les informations sensibles (liens sources, chemins de fichiers, serveurs) restent masquées tant que vous ne les cochez pas.')}</p>}
      </div>
      {overrides > 0 && !group && <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => setEdit((prev) => ({ ...prev, permissions: {} }))}>{base ? t('Revenir aux droits du groupe ({0})', overrides) : t('Rétablir les défauts du rôle ({0})', overrides)}</button>}
    </div>
    {catalog.filter((g) => !(g.info && roleDefault)).map(({ group: name, items }) => { const on = items.filter(({ key }) => effective(key)).length; return <div key={name} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-slate-400 uppercase tracking-wide">{t(name)} <span className="normal-case tracking-normal text-slate-500">({on}/{items.length})</span></div>
        {links(items)}
      </div>
      <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1.5">
        {items.map(({ key, label, sensitive, sub }) => {
          if (!sub?.length || roleDefault) return box(key, label, sensitive, false);
          const parentOn = effective(key), open = !!openSub[key], n = sub.filter((s) => effective(s.key)).length;
          return <div key={key} className="sm:col-span-2 rounded-lg border border-line/70 px-3 py-2 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              {box(key, label, sensitive, false)}
              <button type="button" className="text-[11px] text-accent hover:underline inline-flex items-center gap-1" aria-expanded={open} onClick={() => setOpenSub((o) => ({ ...o, [key]: !open }))}>{open ? '▾' : '▸'} {t('Informations affichées')} ({parentOn ? n : 0}/{sub.length})</button>
            </div>
            {open && <div className="pl-6 space-y-2">
              <div className="flex items-center justify-between gap-2"><span className="text-[11px] text-slate-500">{parentOn ? t('Décochez une information pour la masquer à ce compte.') : t('Cochez d\'abord le droit principal.')}</span>{parentOn && links(sub)}</div>
              <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1.5">{sub.map((s) => box(s.key, s.label, s.sensitive, !parentOn))}</div>
            </div>}
          </div>;
        })}
      </div>
    </div>; })}
  </div>;
}
export function CreditHistory({ user, onClose }) {
  const [rows, setRows] = useState([]);
  useEffect(() => { if (user) get(`/users/${user.id}/credits`).then(setRows); }, [user]);
  if (!user) return null;
  return <Modal open={!!user} onClose={onClose} title={t('Historique crédits — {0}', user.username)}>
    <table className="w-full text-sm"><thead><tr><th className="th">{t('Date')}</th><th className="th">{t('Montant')}</th><th className="th">{t('Solde')}</th><th className="th">{t('Motif')}</th><th className="th">{t('Par')}</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id}><td className="td text-xs">{fmtDate(r.created_at)}</td><td className={`td font-mono ${r.amount > 0 ? 'text-emerald-400' : 'text-red-400'}`}>{r.amount > 0 ? '+' : ''}{r.amount}</td><td className="td font-mono">{r.balance}</td><td className="td">{r.reason}</td><td className="td text-slate-400">{r.actor_name || '—'}</td></tr>)}</tbody></table>
    {!rows.length && <Empty text={t('Aucune opération')} />}
  </Modal>;
}
