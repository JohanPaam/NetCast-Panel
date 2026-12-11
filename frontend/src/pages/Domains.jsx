// Domaines : admin = tous les domaines (propriétaire, approbation, SSL, HTTPS forcé, domaine admin) ; revendeur = ses domaines (demande + SSL)
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, ShieldCheck, RefreshCw, Trash2, Check, X, Lock, Globe, Crown, AlertTriangle, Wrench, Server } from 'lucide-react';
import { get, post, put, del, fmtDate } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Modal, Field, Input, Select, Toggle, Badge, PageHeader, useToast, useConfirm, Empty } from '../components/ui.jsx';

const SSL = { none: ['gray', t('sans SSL')], pending: ['yellow', t('SSL en cours')], ok: ['green', t('SSL OK')], error: ['red', t('SSL échec')] };
const SVC_LABEL = () => ({ client: ['green', t('Espace client')], api: ['blue', t('API & flux')], panel: ['yellow', t('Panel admin')] });
const STATUS = { pending: ['yellow', t('En attente')], approved: ['green', t('Approuvé')], rejected: ['red', t('Refusé')] };
const daysTo = (d) => d ? Math.round((new Date(d).getTime() - Date.now()) / 86400e3) : null;

export default function Domains() {
  const { hasRole, user } = useAuth(); const admin = hasRole('admin');
  const [data, setData] = useState({ rows: [] }); const [servers, setServers] = useState([]); const [owners, setOwners] = useState([]); const [add, setAdd] = useState(null); const [edit, setEdit] = useState(null); const [busy, setBusy] = useState(null); const [out, setOut] = useState('');
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = () => get('/domains').then(setData).catch((e) => toast.error(e));
  useEffect(() => { load(); get('/domains/servers').then(setServers).catch(() => {}); if (admin) get('/users?limit=500').then((r) => setOwners(r.rows || r)).catch(() => {}); }, []);
  const act = async (fn, okMsg) => { try { const r = await fn(); if (r?.apply?.output || r?.output) setOut(r.apply?.output || r.output); if (okMsg) toast.success(okMsg); load(); } catch (e) { toast.error(e); } finally { setBusy(null); } };
  const main = servers.find((s) => s.type === 'main');
  return <div>
    <PageHeader title={t('Domaines')} sub={admin ? t('Noms de domaine : vers quel serveur pointe le DNS, certificat SSL, HTTPS forcé, redirection. Ce que chaque domaine sert se règle dans Services.') : t('Vos noms de domaine (white-label) : faites pointer le DNS vers le serveur, demandez le SSL, un admin approuve')}>
      {admin && <button className="btn-secondary" disabled={busy === 'renew'} onClick={() => { setBusy('renew'); act(() => post('/domains/renew-all'), t('Vérification des certificats lancée')); }}><RefreshCw size={16} className={busy === 'renew' ? 'animate-spin' : ''} />{t('Vérifier / renouveler SSL')}</button>}
      {(admin || data.reseller_enabled) && <button className="btn-primary" onClick={() => setAdd({ name: '', server_id: main?.id || servers[0]?.id || '', ssl_enabled: true, force_https: false, owner_id: '', note: '' })}><Plus size={16} />{admin ? t('Ajouter un domaine') : t('Demander un domaine')}</button>}
    </PageHeader>
    {admin && data.pending > 0 && <div className="card p-3 mb-4 text-sm flex items-center gap-2 border-amber-500/40"><AlertTriangle size={16} className="text-amber-300" />{data.pending} {t('demande(s) de domaine en attente d\'approbation.')}</div>}
    <div className="card overflow-x-auto">
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Domaine')}</th><th className="th">{t('Sert')}</th><th className="th">{t('Serveur')}</th>{admin && <th className="th">{t('Propriétaire')}</th>}<th className="th">{t('Statut')}</th><th className="th">SSL</th><th className="th">HTTPS</th><th className="th">{t('Expiration')}</th><th className="th"></th></tr></thead>
        <tbody>{data.rows.map((d) => { const exp = daysTo(d.ssl_info?.expires); return <tr key={d.id} className={d.status === 'pending' ? 'bg-amber-500/5' : ''}>
          <td className="td"><div className="font-mono font-medium flex items-center gap-2">{d.name}</div>{d.redirect_to && <div className="text-[10px] text-sky-400">↪ 301 → {d.redirect_to}</div>}{d.note && <div className="text-xs text-slate-500">{d.note}</div>}</td>
          <td className="td">{(() => { const sv = data.services || {}; const n = d.name.toLowerCase(); const list = Object.keys(SVC_LABEL()).filter((k) => (sv[k]?.domains || []).includes(n)); if (!list.length) return <span className="text-xs text-slate-500">{t('rien')} <a href="/services" className="text-accent hover:underline">{t('→ Services')}</a></span>; return <div className="flex flex-wrap gap-1">{list.map((k) => { const [c, l] = SVC_LABEL()[k]; const prim = sv[k].primary === n && (sv[k].domains || []).length > 1; const hostIds = k === 'api' ? (sv[k].servers || []) : k === 'panel' ? [servers.find((x) => x.type === 'main')?.id] : [sv[k].server]; const relay = hostIds.filter(Boolean).length > 0 && !hostIds.map(Number).includes(Number(d.server_id)); return <Badge key={k} color={c} title={relay ? t('Relayé vers le serveur hébergeur') : ''}>{l}{prim ? ' ★' : ''}{relay ? ' ↗' : ''}</Badge>; })}</div>; })()}</td>
          <td className="td"><div>{d.server_name} <Badge color={d.server_type === 'main' ? 'purple' : 'blue'}>{d.server_type}</Badge></div><div className="text-xs text-slate-500 font-mono">→ {d.server_host}</div></td>
          {admin && <td className="td">{d.owner_name ? <span>{d.owner_name} <span className="text-xs text-slate-500">({d.owner_role})</span></span> : <span className="text-slate-500">panel (admin)</span>}</td>}
          <td className="td"><Badge color={STATUS[d.status]?.[0]}>{STATUS[d.status]?.[1]}</Badge>{d.approved_by_name && d.status === 'approved' && <div className="text-[10px] text-slate-500">par {d.approved_by_name}</div>}</td>
          <td className="td">{d.ssl_enabled ? <Badge color={SSL[d.ssl_status]?.[0]}>{SSL[d.ssl_status]?.[1]}</Badge> : <span className="text-xs text-slate-500">{t('non demandé')}</span>}{d.ssl_error && <div className="text-[10px] text-red-400 max-w-[220px] truncate" title={d.ssl_error}>{d.ssl_error}</div>}</td>
          <td className="td">{d.force_https ? <Badge color="green"><Lock size={11} /> {t('forcé')}</Badge> : <span className="text-xs text-slate-500">http + https</span>}</td>
          <td className="td text-xs">{d.ssl_info?.expires ? <span className={exp < 15 ? 'text-red-400' : exp < 30 ? 'text-amber-400' : 'text-slate-300'}>{fmtDate(d.ssl_info.expires)}<div className="text-[10px] text-slate-500">{exp} j · renouvellement auto</div></span> : '—'}</td>
          <td className="td"><div className="flex justify-end gap-0.5">
            {admin && d.status === 'pending' && <><button className="btn-icon text-emerald-400" title={t('Approuver (appliqué immédiatement, SSL si demandé)')} onClick={() => { setBusy(d.id); act(() => post(`/domains/${d.id}/approve`), t('{0} approuvé', d.name)); }}><Check size={16} /></button><button className="btn-icon text-red-400" title={t('Refuser')} onClick={async () => { const reason = window.prompt(t('Motif du refus (optionnel)')) ?? null; if (reason === null) return; act(() => post(`/domains/${d.id}/reject`, { reason }), t('Refusé')); }}><X size={16} /></button></>}
            {d.status === 'approved' && <button className="btn-icon" title={t('Relire le certificat')} onClick={() => { setBusy(d.id); act(() => get(`/domains/${d.id}/ssl-info`)); }}><RefreshCw size={15} className={busy === d.id ? 'animate-spin' : ''} /></button>}
            {admin && d.status === 'approved' && <button className="btn-icon text-amber-300" title={t('Appliquer la configuration nginx de ce serveur (domaines, proxy, HTTPS forcé) sans demander de certificat')} onClick={() => { setBusy(d.id); act(() => post(`/domains/apply/${d.server_id}`), t('Configuration appliquée sur {0}', d.server_name)); }}><Wrench size={15} /></button>}
            {admin && d.status === 'approved' && <button className="btn-icon text-sky-400" title={t('Générer / renouveler le certificat SSL maintenant')} onClick={() => { setBusy(d.id); act(() => post(`/domains/${d.id}/ssl`), t('Certificat demandé')); }}><ShieldCheck size={15} /></button>}
            <button className="btn-icon" title={t('Modifier')} onClick={() => setEdit({ ...d })}><Globe size={15} /></button>
            <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={async () => { if (await confirm(t('Supprimer {0} ?', d.name))) act(() => del(`/domains/${d.id}`), t('Supprimé')); }}><Trash2 size={15} /></button>
          </div></td>
        </tr>; })}</tbody></table>
      {!data.rows.length && <Empty text={admin ? t('Aucun domaine — ajoutez-en un, ou attendez les demandes des revendeurs.') : t('Aucun domaine. Demandez-en un : après approbation par un admin, vos lines pourront l\'utiliser.')} />}
    </div>
    {out && <pre className="card p-3 mt-3 text-xs whitespace-pre-wrap max-h-48 overflow-auto text-slate-400">{out}</pre>}
    <p className="text-xs text-slate-500 mt-3">{t('Avant d\'ajouter un domaine : créez un enregistrement DNS')} <b>A</b> {t('vers l\'IP du serveur choisi (sans proxy Cloudflare pour les flux). Le certificat Let\'s Encrypt est généré automatiquement à l\'approbation si « SSL » est coché (port 80 ouvert requis) et')} <b>{t('renouvelé automatiquement')}</b> {t('avant expiration. « HTTPS forcé » redirige http:// vers https:// pour ce domaine uniquement (à éviter pour les domaines de flux : certains lecteurs ne gèrent pas le TLS).')}</p>
    {confirmDialog}
    <DomainForm data={add || edit} isNew={!!add} admin={admin} servers={servers} owners={owners} allNames={data.rows.map((x) => x.name)} onClose={() => { setAdd(null); setEdit(null); }} onSaved={(r) => { setAdd(null); setEdit(null); load(); if (r?.status === 'pending') toast.info(t('Demande envoyée — en attente d\'approbation par un admin')); else toast.success(t('Enregistré')); }} />
  </div>;
}


function DomainForm({ data, isNew, admin, servers, owners, allNames, onClose, onSaved }) {
  const [f, setF] = useState(data); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => setF(data), [data]);
  if (!f) return null;
  const save = async () => {
    setBusy(true);
    try {
      const body = { name: f.name, server_id: f.server_id, ssl_enabled: !!f.ssl_enabled, force_https: !!f.force_https && !!f.ssl_enabled, note: f.note || '', ...(admin ? { owner_id: f.owner_id || null, redirect_to: f.redirect_to || '' } : {}) };
      const r = isNew ? await post('/domains', body) : await put(`/domains/${f.id}`, body);
      onSaved(r);
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const srv = servers.find((s) => s.id === Number(f.server_id));
  return <Modal open={!!data} onClose={onClose} title={isNew ? (admin ? t('Nouveau domaine') : t('Demander un domaine')) : `Domaine ${f.name}`} footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={save}>{isNew && !admin ? t('Envoyer la demande') : t('Enregistrer')}</button></>}>
    <div className="space-y-4">
      {isNew && <Field label={t('Nom de domaine')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.trim().toLowerCase() })} placeholder="tv.mondomaine.com" className="font-mono" /></Field>}
      <Field label={t('Serveur')} hint={srv ? t('Faites pointer le DNS (enregistrement A) vers {0}', srv.host) : ''}><Select value={f.server_id} onChange={(e) => setF({ ...f, server_id: Number(e.target.value) })} options={servers.map((s) => ({ value: s.id, label: `${s.name} (${s.type}) — ${s.host}` }))} /></Field>
      {admin && <Field label={t('Propriétaire')} hint={t('Vide = domaine du panel')}><Select value={f.owner_id || ''} onChange={(e) => setF({ ...f, owner_id: e.target.value })} placeholder={t('Panel (admin)')} options={owners.map((u) => ({ value: u.id, label: `${u.username} (${u.role})` }))} /></Field>}
      <div className="grid sm:grid-cols-2 gap-3">
        <Toggle checked={!!f.ssl_enabled} onChange={(v) => setF({ ...f, ssl_enabled: v, force_https: v ? f.force_https : false })} label={t('Certificat SSL (Let\'s Encrypt, automatique)')} />
        <Toggle checked={!!f.force_https} onChange={(v) => setF({ ...f, force_https: v })} label={t('Forcer HTTPS (redirection 301)')} />
        
      </div>
      {admin && !isNew && <Field label={t('Rediriger ce domaine vers (301)')} hint={t('Toute visite sur ce domaine est renvoyée vers le domaine indiqué, même chemin (ex. clients.exemple.fr → panel.exemple.com). Vide = pas de redirection. Le certificat SSL de ce domaine reste nécessaire pour rediriger les visites en https.')}><Input value={f.redirect_to || ''} onChange={(e) => setF({ ...f, redirect_to: e.target.value })} placeholder={t('gestion.exemple.com')} list="domains-list" /><datalist id="domains-list">{(allNames || []).filter((n) => n !== f.name).map((n) => <option key={n} value={n} />)}</datalist></Field>}
      <Field label={t('Note')}><Input value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder={t('usage, client, remarque…')} /></Field>
      {!admin && isNew && <p className="text-xs text-slate-500">{t('Votre demande sera examinée par un administrateur. Une fois approuvée, le domaine est activé (et le certificat généré si demandé) ; vous recevez une notification.')}</p>}
    </div>
  </Modal>;
}
