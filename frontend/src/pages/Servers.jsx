import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { Plus, Pencil, Trash2, TerminalSquare, Download, RefreshCw, Cpu, HardDrive, Activity, Globe, ShieldCheck, Lock, Link2, Users, Settings2, Gauge as GaugeIcon, Crown } from 'lucide-react';
import { get, post, put, del, fmtBps, fmtBytes, fmtDuration } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useRealtime } from '../lib/ws.js';
import { Modal, Field, Input, Textarea, Select, Toggle, Badge, StatusBadge, PageHeader, useToast, useConfirm, Tabs } from '../components/ui.jsx';
import { AddServerModal, ServerSetupWizard, LimitBar } from '../components/ServerOnboarding.jsx';

const EMPTY = { forced_output: '', name: '', type: 'edge', host: '', http_port: 80, https_port: 443, ssh_host: '', ssh_port: 22, ssh_user: 'root', ssh_password: '', ssh_key: '', ssh_key_passphrase: '', max_clients: 0, max_bandwidth_mbps: 0, weight: 1, enabled: true, domains: [], private_ip: '', timeshift_only: false, proxied: false, geoip_countries: [], geoip_priority: 'low', geo_lb: false, network_speed_mbps: 1000, https_enabled: false, rtmp_port: 1935, http_ports: '', https_ports: '', network_interface: '', on_demand: false };

export default function Servers() {
  const { hasRole } = useAuth(); const sa = hasRole('superadmin');
  const [servers, setServers] = useState([]); const [edit, setEdit] = useState(null); const [adding, setAdding] = useState(false); const [wizard, setWizard] = useState(null); const [ssh, setSsh] = useState(null); const [hist, setHist] = useState(null); const [dom, setDom] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = () => get('/servers/live/status').then(setServers).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []);
  useRealtime((m) => { if (m.type === 'tick') setServers((s) => s.map((x) => { const u = m.data.servers.find((y) => y.id === x.id); return u && 'stats' in u ? { ...x, live: u.stats, online: !!u.stats } : x; /* 3.25 — charge masquée : on garde l'état connu */ })); });
  const save = async () => { try { const b = { ...edit }; ['live', 'online', 'reach', 'clients', 'cpu', 'stats', 'status', 'last_seen_at', 'created_at', 'updated_at', 'agent_token', 'ssl_info', 'has_ssh_key'].forEach((k) => delete b[k]); if (b.ssh_password === '••••••') delete b.ssh_password; if (b.ssh_key == null) delete b.ssh_key; if (!b.ssh_key_passphrase) delete b.ssh_key_passphrase; if (edit.id) await put(`/servers/${edit.id}`, b); else await post('/servers', b); setEdit(null); load(); toast.success(t('Serveur enregistré')); } catch (e) { toast.error(e); } };
  const [installLog, setInstallLog] = useState(null); const [perf, setPerf] = useState(null);
  const promote = async (s) => {
    if (!(await confirm(t('Promouvoir « {0} » ({1}) en serveur MAIN ?\n\nL\'edge va copier par SSH la base de données et les données (VOD, archives, logos, site client) de ce main, installer PostgreSQL / Redis, reprendre les secrets, réécrire toutes les références serveur vers lui, puis réaligner les autres edges. Ce main-ci n\'est pas modifié : vous l\'arrêterez quand tout sera vérifié.\n\nDurée : quelques minutes + le temps de copie des VOD. Les flux continuent pendant l\'opération.', s.name, s.host), { danger: false }))) return;
    try { await post(`/servers/${s.id}/promote-main`); setInstallLog({ ...s, _promote: true }); } catch (e) { toast.error(e); }
  };
  const install = async (s) => { if (!(await confirm(t('Installer l\'agent IPTV sur "{0}" via SSH ? Le serveur doit être un Ubuntu 22.04+/24.04 accessible en SSH. Le panel ouvre lui-même PostgreSQL et Redis du main à l\'IP de cet edge.', s.name), { danger: false }))) return; try { await post(`/servers/${s.id}/install`); setInstallLog(s); } catch (e) { toast.error(e); } };
  return <div>
    <PageHeader title={t('Serveurs')} sub={t('Architecture Main / Edge — monitoring, load balancing et installation SSH')}>{sa && <button className="btn-primary" onClick={() => setAdding(true)}><Plus size={16} />{t('Ajouter un serveur')}</button>}</PageHeader>
    <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
      {servers.map((s) => { const st = s.live; const ram = st ? Math.round((st.ram_used / st.ram_total) * 100) : 0; return (
        <div key={s.id} className="card p-4 space-y-3">
          <div className="flex items-center gap-2"><div className="font-semibold">{s.name}</div><span className="font-mono text-xs text-slate-400" title={t('Identifiant du serveur')}>#{s.id}</span><Badge color={s.type === 'main' ? 'purple' : 'blue'}>{s.type}</Badge><span className="ml-auto flex items-center gap-2">{s.status === 'installing' && <button className="text-[11px] text-amber-300 inline-flex items-center gap-1 hover:underline" onClick={() => setInstallLog(s)}><RefreshCw size={11} className="animate-spin" />{t('mise à jour en cours — journal')}</button>}<StatusBadge status={s.online ? 'online' : s.status === 'installing' ? 'installing' : 'offline'} /></span></div>
          <div className="text-xs text-slate-400 font-mono">{s.host}:{s.http_port}{st?.hostname ? ` · ${st.hostname}` : ''}</div>
          {s.type !== 'main' && <div className={`text-xs rounded px-2 py-1 ${!s.reach ? 'bg-bg-3 text-slate-500' : s.reach.ok ? 'bg-emerald-500/10 text-emerald-300' : 'bg-red-500/10 text-red-300'}`} title={s.reach?.tried || ''}>
            {!s.reach ? t('Accès lecteurs : vérification en cours…') : s.reach.ok ? <>{t('Accès lecteurs OK →')} <span className="font-mono">{s.reach.base}</span></> : <>{t('INJOIGNABLE pour les lecteurs (exclu du load balancing) —')} {s.reach.tried}</>}
            <button className="ml-2 underline text-slate-400 hover:text-slate-200" onClick={async () => { try { const r = await post(`/servers/${s.id}/reach`); r.ok ? toast.success(`Joignable : ${r.base}`) : toast.error(`Injoignable : ${r.tried.join(' | ')}`); load(); } catch (e) { toast.error(e); } }}>{t('revérifier')}</button>
            {s.reach && !s.reach.ok && <button className="ml-2 underline text-amber-300 hover:text-amber-200" title={t('Rouvre PostgreSQL et Redis du main à cet edge puis redémarre son service')} onClick={async () => { toast.success(t('Réparation en cours…')); try { const r = await post(`/servers/${s.id}/repair-edge`); r.ok ? toast.success(t('Edge réparé : service démarré')) : toast.error(t('Échec : {0}', (r.output || '').split('\n').slice(-3).join(' | '))); load(); } catch (e) { toast.error(e); } }}>{t('réparer l\'accès main → edge')}</button>}
          </div>}
          {(s.domains?.length > 0 || s.ssl_status) && <div className="text-xs flex flex-wrap gap-1 items-center"><Globe size={12} className="text-slate-500" />{(s.domains || []).map((d) => <Badge key={d} color="blue">{d}</Badge>)}{s.ssl_status && <Badge color={/^OK/.test(s.ssl_status) ? 'green' : /cours/.test(s.ssl_status) ? 'yellow' : 'red'}>SSL {/^OK/.test(s.ssl_status) ? 'OK' : /cours/.test(s.ssl_status) ? 'en cours' : t('échec')}</Badge>}</div>}
          {st ? <>
            <div className="grid grid-cols-2 gap-2 text-xs"><Gauge label="CPU" pct={st.cpu} icon={Cpu} sub={`${st.cores} cores · load ${Number(st.load).toFixed(2)}`} /><Gauge label="RAM" pct={ram} icon={HardDrive} sub={`${fmtBytes(st.ram_used)} / ${fmtBytes(st.ram_total)}`} /></div>
            <div className="grid grid-cols-3 gap-2 text-center text-xs"><div className="bg-bg-3 rounded p-2"><div className="text-slate-400">{t('Clients')}</div><div className="text-base font-semibold">{st.clients}{s.max_clients > 0 && <span className="text-slate-500 text-xs">/{s.max_clients}</span>}</div></div><div className="bg-bg-3 rounded p-2"><div className="text-slate-400">{t('Sortant')}</div><div className="text-base font-semibold">{fmtBps(st.net_out_bps)}</div></div><div className="bg-bg-3 rounded p-2"><div className="text-slate-400">{t('Entrant')}</div><div className="text-base font-semibold">{fmtBps(st.net_in_bps)}</div></div></div>
            {(s.max_clients > 0 || s.max_bandwidth_mbps > 0) && <div className="grid grid-cols-2 gap-2">{s.max_clients > 0 && <LimitBar icon={Users} label="clients" value={st.clients} max={s.max_clients} />}{s.max_bandwidth_mbps > 0 && <LimitBar icon={GaugeIcon} label={t('débit')} value={st.net_out_bps / 1e6} max={s.max_bandwidth_mbps} unit={t(' Mbps')} />}</div>}
            {st.hls_total > 0 && <div className="text-xs text-slate-400 flex items-center gap-2"><HardDrive size={12} className="text-slate-500" />{t('Segments HLS en RAM :')} <span className={`font-mono ${st.hls_free < st.hls_total * 0.15 ? 'text-red-300' : ''}`}>{fmtBytes(st.hls_total - st.hls_free)} / {fmtBytes(st.hls_total)}</span>{st.streams_running > 0 && <span className="text-slate-500">(≈ {fmtBytes((st.hls_total - st.hls_free) / st.streams_running)} / flux)</span>}{sa && <button className="text-accent hover:underline" onClick={() => setEdit({ ...EMPTY, ...s })}>modifier</button>}</div>}
            <div className="text-xs text-slate-500">{st.streams_running} streams · uptime {fmtDuration(st.uptime)} · FFmpeg {st.ffmpeg_version || '?'} · panel {st.version ? `v${st.version}` : <span className="text-amber-400">ancien (&lt; 1.9.5)</span>}{st.disk ? <> · disque libre <span className={st.disk.free < st.disk.total * 0.1 ? 'text-red-300 font-semibold' : ''}>{fmtBytes(st.disk.free)}</span>{st.disk.free < st.disk.total * 0.1 ? ' ⚠ presque plein' : ''}</> : ''}</div>
          </> : <div className="text-sm text-slate-500 py-4 text-center">{s.status === 'installing' ? t('Installation en cours…') : t('Aucune donnée — agent hors ligne')}</div>}
          <div className="flex gap-1 pt-1 border-t border-line">
            <button className="btn-icon" title={t('Historique')} onClick={() => setHist(s)}><Activity size={16} /></button>
            {sa && <button className="btn-icon text-slate-300" title={t('Nettoyer le disque (anciens fichiers HLS cachés sous le tmpfs, caches, journaux)')} onClick={async () => { try { const r = await post(`/servers/${s.id}/disk-clean`); r.ok ? toast.success(r.output.split('\n').slice(-2).join(' · ')) : toast.error(r.output || t('Échec')); load(); } catch (e) { toast.error(e); } }}><HardDrive size={16} /></button>}
            <button className="btn-icon text-amber-300" title={t('Diagnostic de performance (boucle Node, PostgreSQL, Redis, routes lentes)')} onClick={() => setPerf(s)}><GaugeIcon size={16} /></button>
            {sa && s.type === 'edge' && <button className="btn-icon text-sky-400" title={t('Tester la liaison main → edge (commandes Redis)')} onClick={async () => { try { const r = await post(`/servers/${s.id}/ping`); if (r.ok) toast.success(t('Liaison OK en {0} ms — edge v{1}, {2} flux en cours{3}', r.ms, r.version, r.streams, r.version !== r.main_version ? ` (main v${r.main_version} : mettez l'edge à jour)` : '')); else toast.error(r.hint); } catch (e) { toast.error(e); } }}><Link2 size={16} /></button>}
            {sa && <><button className="btn-icon" title={t('Console SSH')} onClick={() => setSsh(s)}><TerminalSquare size={16} /></button>
              {s.type === 'edge' && <button className="btn-icon text-emerald-400" title={t('Installer / mettre à jour l\'agent')} onClick={() => install(s)}><Download size={16} /></button>}
              {s.type === 'edge' && sa && <button className="btn-icon text-amber-300" title={t('Promouvoir cet edge en serveur main (migration complète par SSH)')} onClick={() => promote(s)}><Crown size={16} /></button>}
              <button className="btn-icon" title={t('Redémarrer le service')} onClick={async () => { if (await confirm(t('Redémarrer le service sur "{0}" ?', s.name))) { try { await post(`/servers/${s.id}/restart-service`); toast.success(t('Redémarrage demandé')); } catch (e) { toast.error(e); } } }}><RefreshCw size={16} /></button>
              <button className="btn-icon ml-auto" onClick={() => setEdit(s)}><Pencil size={16} /></button>
              {s.type !== 'main' && <button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', s.name))) { await del(`/servers/${s.id}`); load(); } }}><Trash2 size={16} /></button>}</>}
          </div>
        </div>); })}
    </div>
    {confirmDialog}
    <ServerEditor edit={edit} setEdit={setEdit} save={save} onReload={load} />
    <SshConsole server={ssh} onClose={() => setSsh(null)} />
    <AddServerModal open={adding} servers={servers} onClose={() => setAdding(false)} onCreated={(row, { install }) => { setAdding(false); load(); if (install) setInstallLog(row); else setWizard(row); }} />
    <InstallLog server={installLog} onClose={() => { setInstallLog(null); load(); }} onConfigure={(srv) => { setInstallLog(null); load(); setWizard(srv); }} />
    <ServerSetupWizard server={wizard} onClose={() => { setWizard(null); load(); }} onDone={() => { setWizard(null); load(); toast.success(t('Configuration terminée')); }} />
    <PerfModal server={perf} onClose={() => setPerf(null)} />
    <DomainsSsl server={dom} onClose={() => { setDom(null); load(); }} />
    <History server={hist} onClose={() => setHist(null)} />
  </div>;
}


/** Éditeur de serveur (mode édition) à onglets : Général / Réseau & ports / Domaines & SSL / Limites / Avancé / SSH / Performance */
const COUNTRIES = [['FR', t('France')], ['BE', t('Belgique')], ['CH', t('Suisse')], ['DE', t('Allemagne')], ['ES', t('Espagne')], ['IT', t('Italie')], ['PT', t('Portugal')], ['NL', t('Pays-Bas')], ['GB', t('Royaume-Uni')], ['IE', t('Irlande')], ['LU', t('Luxembourg')], ['MA', t('Maroc')], ['DZ', t('Algérie')], ['TN', t('Tunisie')], ['TR', t('Turquie')], ['PL', t('Pologne')], ['RO', t('Roumanie')], ['US', t('États-Unis')], ['CA', t('Canada')], ['BR', t('Brésil')], ['AE', t('Émirats')], ['SA', t('Arabie saoudite')], ['SE', t('Suède')], ['NO', t('Norvège')], ['DK', t('Danemark')], ['FI', t('Finlande')], ['AT', t('Autriche')], ['GR', t('Grèce')], ['CZ', t('Tchéquie')], ['HU', t('Hongrie')]];
function ServerEditor({ edit, setEdit, save, onReload }) {
  const [tab, setTab] = useState('details'); const toast = useToast();
  const [domInput, setDomInput] = useState(''); const [out, setOut] = useState(''); const [busy, setBusy] = useState(false); const [ssl, setSsl] = useState(null); const [email, setEmail] = useState('');
  useEffect(() => { setTab('details'); setOut(''); setSsl(null); if (edit?.id) { setSsl(edit.ssl_info || null); get('/settings').then((x) => setEmail(x.ssl_email || '')).catch(() => {}); } }, [edit?.id]);
  useEffect(() => { if (tab === 'domains' && edit?.id && !ssl?.expires && !busy) loadSsl(); }, [tab]);
  if (!edit) return null;
  const set = (k) => (e) => setEdit({ ...edit, [k]: e?.target ? (e.target.type === 'number' ? Number(e.target.value) : e.target.value) : e });
  const num = (k, label, hint) => <Field label={label} hint={hint}><Input type="number" value={edit[k] ?? ''} onChange={set(k)} /></Field>;
  const domains = edit.domains || [];
  const addDomain = () => { const list = domInput.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)); if (!list.length) return toast.error(t('Domaine invalide')); setEdit({ ...edit, domains: [...new Set([...domains, ...list])] }); setDomInput(''); };
  const moveDom = (i, d) => { const a = [...domains]; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; setEdit({ ...edit, domains: a }); };
  const runHelper = async (what) => {
    if (!edit.id) return toast.error(t('Enregistrez d\'abord le serveur'));
    if (!domains.length) return toast.error(t('Ajoutez au moins un domaine'));
    setBusy(true); setOut('');
    try {
      const r = what === 'ssl' ? await post(`/servers/${edit.id}/ssl`, { domains, email }) : await post(`/servers/${edit.id}/domains`, { domains });
      setOut((r.output || `${r.stdout || ''}${r.stderr || ''}`).trim() || (r.ok ? 'OK' : t('échec')));
      r.ok ? toast.success(what === 'ssl' ? t('Certificat SSL généré') : t('Domaines appliqués')) : toast.error(t('Échec — voir la sortie'));
      if (what === 'ssl') loadSsl();
      onReload?.();
    } catch (e) { toast.error(e); setOut(e.message); } finally { setBusy(false); }
  };
  const loadSsl = async () => { if (!edit.id) return; setBusy(true); try { setSsl(await get(`/servers/${edit.id}/ssl-info`)); } catch (e) { setSsl({ ok: false, error: e.message }); } finally { setBusy(false); } };
  const expDays = ssl?.expires ? Math.round((new Date(ssl.expires).getTime() - Date.now()) / 86400e3) : null;
  const TABS = [{ value: 'details', label: t('Général') }, { value: 'network', label: t('Réseau & ports') }, { value: 'domains', label: t('Domaines & SSL') }, { value: 'limits', label: t('Limites') }, { value: 'advanced', label: t('Avancé') }, { value: 'ssh', label: 'SSH' }, ...(edit.id ? [{ value: 'perf', label: t('Performance') }] : [])];
  const applyPorts = async () => { setBusy(true); try { const r = await post(`/servers/${edit.id}/ports`, { http_ports: edit.http_ports, https_ports: edit.https_ports }); setOut((r.output || `${r.stdout || ''}${r.stderr || ''}${r.error || ''}`).trim()); r.ok ? toast.success(t('Ports appliqués (Nginx)')) : toast.error(t('Échec — voir la sortie')); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const applyTmpfs = async () => { setBusy(true); try { const r = await post(`/servers/${edit.id}/hls-tmpfs`, { mb: Number(edit.hls_tmpfs_mb) }); setOut((r.output || r.error || '').trim()); r.ok ? toast.success(r.output) : toast.error(r.output || t('Échec')); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const Out = ({ when }) => (out && tab === when ? <pre className="sm:col-span-2 bg-bg-3 rounded-lg p-3 text-xs whitespace-pre-wrap max-h-48 overflow-auto">{out}</pre> : null);
  return <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Serveur « {0} »', edit.name) : t('Nouveau serveur')} size={tab === 'perf' ? 'xl' : 'lg'} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
    <Tabs value={tab} onChange={setTab} tabs={TABS} />
    {tab === 'details' && <div className="grid sm:grid-cols-2 gap-4">
      <Field label={t('Nom du serveur')}><Input value={edit.name} onChange={set('name')} /></Field>
      <Field label={t('Type')}><Select value={edit.type} onChange={set('type')} options={['main', 'edge']} /></Field>
      <Field label={t('IP / hôte public')} hint={t('Adresse utilisée dans les URLs de flux envoyées aux lecteurs')}><Input value={edit.host} onChange={set('host')} /></Field>
      <Field label={t('IP privée (optionnel)')} hint={t('Réseau interne entre serveurs (relais main → edge, base de données) si disponible')}><Input value={edit.private_ip || ''} onChange={set('private_ip')} placeholder="10.0.0.2" /></Field>
      <div className="sm:col-span-2 grid sm:grid-cols-2 gap-3 pt-1">
        <Toggle checked={edit.enabled !== false} onChange={(v) => setEdit({ ...edit, enabled: v })} label={t('Activé')} />
        <Toggle checked={!!edit.timeshift_only} onChange={(v) => setEdit({ ...edit, timeshift_only: v })} label={t('Timeshift uniquement (enregistre le catch-up, ne diffuse pas de live)')} />
        <Toggle checked={!!edit.on_demand} onChange={(v) => setEdit({ ...edit, on_demand: v })} label={t('On-demand sur ce serveur : les flux (même permanents) n\'y démarrent qu\'à la demande et s\'arrêtent sans spectateur')} />
        <Toggle checked={!!edit.proxied} onChange={(v) => setEdit({ ...edit, proxied: v })} label={t('Proxifié (derrière un reverse proxy / Cloudflare : vraies IP via X-Forwarded-For)')} />
      </div>
    </div>}
    {tab === 'network' && <div className="grid sm:grid-cols-2 gap-4">
      {num('http_port', t('Port HTTP principal'), t('Port des flux / API Xtream (80 recommandé pour la compatibilité des lecteurs)'))}
      {num('https_port', t('Port HTTPS'), t('443 recommandé'))}
      <Field label={t('Ports HTTP additionnels')} hint={t('Séparés par des virgules (ex. 8080, 25461) — écoutés en plus par Nginx')}><Input value={edit.http_ports || ''} onChange={set('http_ports')} placeholder="8080, 25461" /></Field>
      <Field label={t('Ports HTTPS additionnels')} hint={t('Séparés par des virgules')}><Input value={edit.https_ports || ''} onChange={set('https_ports')} placeholder="8443" /></Field>
      {edit.id && <div className="sm:col-span-2 flex flex-wrap items-center gap-2 -mt-1"><button className="btn-secondary !py-1" disabled={busy} onClick={applyPorts}><Globe size={14} />{t('Appliquer les ports (Nginx + pare-feu)')}</button><span className="text-xs text-slate-500">{t('Les ports HTTPS additionnels nécessitent un certificat SSL déjà généré.')}</span></div>}
      <Out when="network" />
      {num('rtmp_port', t('Port RTMP'), t('Réception des flux RTMP push (OBS, encodeurs)'))}
      <Field label={t('Interface réseau')} hint={t('Interface mesurée par l\'agent pour le débit (vide = automatique)')}><Input value={edit.network_interface || ''} onChange={set('network_interface')} placeholder="eth0" /></Field>
      {num('network_speed_mbps', t('Vitesse du lien (Mbps)'), t('Capacité physique de la carte réseau : sert aux jauges et alertes'))}
    </div>}
    {tab === 'domains' && <div className="space-y-4 text-sm">
      <p className="text-xs text-slate-400">{t('Les domaines sont gérés depuis la page')} <a className="text-accent hover:underline" href={`${window.__BASE__ || '/'}domains`.replace('//', '/')}>{t('Domaines')}</a> {t('(propriétaire, approbation, SSL par domaine, HTTPS forcé, domaine admin). Ci-dessous, ceux rattachés à ce serveur — le premier approuvé est utilisé dans les URLs.')}</p>
      <div className="bg-bg-3 border border-line rounded-lg divide-y divide-line">
        {!domains.length && <div className="p-3 text-xs text-slate-500">{t('Aucun domaine — les lecteurs utilisent l\'IP.')}</div>}
        {domains.map((d, i) => <div key={d} className="flex items-center gap-2 px-3 py-2"><span className={`w-5 h-5 rounded text-[11px] font-semibold flex items-center justify-center ${i === 0 ? 'bg-accent text-white' : 'bg-bg-4 text-slate-300'}`}>{i + 1}</span><span className="font-mono text-xs flex-1">{d}</span>{i === 0 && <Badge color="blue">principal</Badge>}</div>)}
      </div>
      {edit.id && <div className="flex flex-wrap items-center gap-2"><button className="btn-secondary" disabled={busy} onClick={() => runHelper('domains')}><Globe size={15} />{t('Ré-appliquer sur Nginx')}</button></div>}
      {edit.id && <div className="grid sm:grid-cols-2 gap-4 border-t border-line pt-4">
        <div className="card p-3 space-y-1.5 text-xs">
          <div className="flex items-center gap-2 mb-1"><Lock size={14} className="text-slate-400" /><span className="font-medium text-sm">{t('Certificat actuel')}</span><button className="btn-icon ml-auto" title={t('Actualiser')} disabled={busy} onClick={loadSsl}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /></button></div>
          {!ssl && <div className="text-slate-500">{t('Cliquez sur ↻ pour interroger le serveur.')}</div>}
          {ssl && !ssl.ok && <div className="text-amber-400">{ssl.error || t('Aucun certificat trouvé pour ce domaine')}</div>}
          {ssl?.ok && <>
            <Row k={t('Expiration')} v={<span className={expDays != null && expDays < 15 ? 'text-red-400' : expDays != null && expDays < 30 ? 'text-amber-400' : 'text-emerald-400'}>{new Date(ssl.expires).toLocaleString('fr-FR')}{expDays != null ? ` (${expDays} j)` : ''}</span>} />
            <Row k={t('Numéro de série')} v={<span className="font-mono break-all">{ssl.serial}</span>} />
            <Row k={t('Sujet')} v={ssl.subject} /><Row k={t('Émetteur')} v={ssl.issuer} /><Row k={t('Domaines (SAN)')} v={ssl.sans} />
          </>}
        </div>
        <div className="space-y-3">
          <Toggle checked={!!edit.https_enabled} onChange={(v) => setEdit({ ...edit, https_enabled: v })} label={t('Activer HTTPS (URLs https:// pour ce serveur)')} />
          <p className="text-xs text-slate-500">{t('Le HTTP reste toujours actif pour les lecteurs qui ne gèrent pas le TLS. Activez seulement une fois le certificat valide.')}</p>
          <Field label={t('Email Let\'s Encrypt')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@mondomaine.com" /></Field>
          <button className="btn-primary" disabled={busy} onClick={() => runHelper('ssl')}><ShieldCheck size={15} />{busy ? t('En cours…') : t('Forcer la mise à jour SSL')}</button>
          <p className="text-xs text-slate-500">{t('Génère ou renouvelle le certificat pour tous les domaines ci-dessus (port 80 requis). Le renouvellement automatique tourne chaque semaine.')}</p>
        </div>
      </div>}
      <Out when="domains" />
    </div>}
    {tab === 'limits' && <div className="grid sm:grid-cols-2 gap-4">
      <p className="sm:col-span-2 text-xs text-slate-400">{t('Au-delà d\'une limite, le load balancer n\'envoie plus de nouveaux lecteurs sur ce serveur (0 = illimité). Si tous les serveurs sont saturés, le moins chargé est tout de même utilisé (avertissement dans Logs).')}</p>
      {num('max_clients', t('Nombre maximum de clients'), t('0 = illimité'))}
      {num('max_bandwidth_mbps', t('Bande passante maximale (Mbps)'), t('0 = illimité — débit sortant mesuré par l\'agent'))}
      {num('weight', t('Poids (load balancing)'), t('Plus le poids est élevé, plus le serveur reçoit de lecteurs en mode « ordre »'))}
    </div>}
    {tab === 'advanced' && <div className="grid sm:grid-cols-2 gap-4">
      <Field label={t('Format de sortie imposé')} hint={t('Format des chaînes en direct pour les lecteurs envoyés sur ce serveur, même s\'ils en demandent un autre. Le .ts donne moins de retard, mais coûte plus de CPU sur le serveur et désactive la qualité adaptative. Une line limitée à un seul format garde le sien ; les restreamers restent en .ts. Sans effet sur les films, les séries et le lecteur web.')} className="sm:col-span-2">
        <Select value={edit.forced_output || ''} onChange={set('forced_output')} options={[{ value: '', label: t('Automatique (format demandé par le lecteur)') }, { value: 'ts', label: '.ts' }, { value: 'm3u8', label: '.m3u8' }]} />
      </Field>
      {edit.id && <Field label={t('Segments HLS en RAM (tmpfs, Mo)')} hint={t('Compter ~30 Mo par flux en cours (segments 6 s, 5 Mbps). Par défaut la moitié de la RAM (un tmpfs ne consomme que ce qui y est écrit). Appliqué à chaud sans couper les flux.')} className="sm:col-span-2"><div className="flex gap-2"><Input type="number" value={edit.hls_tmpfs_mb ?? ''} onChange={set('hls_tmpfs_mb')} placeholder="ex. 3000" /><button type="button" className="btn-secondary whitespace-nowrap" disabled={busy || !edit.hls_tmpfs_mb} onClick={applyTmpfs}>{t('Appliquer')}</button></div></Field>}
      <Out when="advanced" />
      <div className="sm:col-span-2 border-t border-line pt-3 text-sm font-medium">{t('GeoIP')}</div>
      <Field label={t('Pays GeoIP')} hint={t('Pays des lecteurs à privilégier sur ce serveur (nécessite GeoLite2-Country)')} className="sm:col-span-2">
        <div className="flex flex-wrap gap-1.5 mb-2">{(edit.geoip_countries || []).map((c) => <span key={c} className="badge bg-sky-500/15 text-sky-300 gap-1">{c}<button onClick={() => setEdit({ ...edit, geoip_countries: edit.geoip_countries.filter((x) => x !== c) })}>×</button></span>)}{!(edit.geoip_countries || []).length && <span className="text-xs text-slate-500">{t('Tous les pays')}</span>}</div>
        <Select value="" onChange={(e) => { const c = e.target.value; if (c && !(edit.geoip_countries || []).includes(c)) setEdit({ ...edit, geoip_countries: [...(edit.geoip_countries || []), c] }); }} placeholder={t('+ Ajouter un pays')} options={COUNTRIES.map(([value, label]) => ({ value, label: `${label} (${value})` }))} />
      </Field>
      <Field label={t('Priorité GeoIP')} hint={t('Basse : ce serveur est préféré pour ces pays mais reste disponible pour les autres. Haute : réservé exclusivement à ces pays.')}><Select value={edit.geoip_priority || 'low'} onChange={set('geoip_priority')} options={[{ value: 'low', label: t('Basse (préférence)') }, { value: 'high', label: t('Haute (exclusif)') }]} /></Field>
      <div className="flex items-end pb-2"><Toggle checked={!!edit.geo_lb} onChange={(v) => setEdit({ ...edit, geo_lb: v })} label={t('Load balancing GeoIP activé sur ce serveur')} /></div>
    </div>}
    {tab === 'ssh' && <div className="grid sm:grid-cols-3 gap-4">
      <div className="sm:col-span-3 text-xs text-slate-400">{t('Accès SSH utilisé pour l\'installation de l\'agent, les commandes à distance (domaines, SSL, redémarrage) et la console. Clé privée prioritaire si renseignée, sinon mot de passe.')}</div>
      <Field label={t('Hôte SSH')} hint={t('Vide = hôte public')}><Input value={edit.ssh_host || ''} onChange={set('ssh_host')} /></Field>
      {num('ssh_port', t('Port SSH'))}
      <Field label={t('Utilisateur')}><Input value={edit.ssh_user} onChange={set('ssh_user')} /></Field>
      <Field label={t('Mot de passe SSH')} hint={t('Chiffré en base (AES-256-GCM)')}><Input type="password" value={edit.ssh_password || ''} onChange={set('ssh_password')} autoComplete="new-password" /></Field>
      <Field label={edit.has_ssh_key && !edit.ssh_key && edit.ssh_key !== '' ? t('Clé privée SSH — une clé est enregistrée (collez-en une autre pour la remplacer)') : t('Clé privée SSH (OpenSSH / PEM, collée)')} className="sm:col-span-2">
        <Textarea rows={3} value={edit.ssh_key || ''} onChange={set('ssh_key')} placeholder={edit.has_ssh_key && edit.ssh_key !== '' ? t('•••••• clé enregistrée (chiffrée) ••••••') : '-----BEGIN OPENSSH PRIVATE KEY-----'} />
        {edit.has_ssh_key && edit.ssh_key !== '' && <button type="button" className="text-xs text-red-400 hover:underline mt-1" onClick={() => setEdit({ ...edit, ssh_key: '', ssh_key_passphrase: '' })}>{t('Supprimer la clé enregistrée (à l\'enregistrement)')}</button>}
        {edit.ssh_key === '' && edit.has_ssh_key && <span className="text-xs text-amber-400 block mt-1">{t('La clé sera supprimée à l\'enregistrement.')}</span>}
      </Field>
      <Field label={t('Passphrase de la clé')} hint={t('Optionnel, chiffrée')}><Input type="password" value={edit.ssh_key_passphrase || ''} onChange={set('ssh_key_passphrase')} autoComplete="new-password" /></Field>
    </div>}
    {tab === 'perf' && <HistoryPanel server={edit} />}
  </Modal>;
}
const Row = ({ k, v }) => <div className="flex gap-2"><span className="text-slate-500 w-32 shrink-0">{k}</span><span className="text-slate-200 min-w-0">{v || '—'}</span></div>;

/** Journal d'installation edge en direct */
/** Profil CPU V8 : quelles fonctions / fichiers consomment le CPU d'un processus (worker API ou principal) */
function CpuProfiler({ server }) {
  const [target, setTarget] = useState('worker'); const [seconds, setSeconds] = useState(15); const [busy, setBusy] = useState(false); const [p, setP] = useState(null);
  const run = async () => { setBusy(true); setP(null); try { setP(await post('/servers/profile', { server_id: server.id, target, seconds })); } catch (e) { setP({ error: String(e.message || e) }); } finally { setBusy(false); } };
  const Bar = ({ pct }) => <div className="flex items-center gap-2"><div className="h-1.5 rounded bg-accent/70" style={{ width: `${Math.min(100, pct)}%`, minWidth: pct > 0 ? 2 : 0 }} /><span className="tabular-nums w-12 text-right">{pct} %</span></div>;
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2"><div className="label !mb-0">{t('Profil CPU (où part le processeur ?)')}</div>
      <Select className="!w-44" value={target} onChange={(e) => setTarget(e.target.value)} options={[{ value: 'worker', label: t('Worker API (requêtes, relais TS)') }, { value: 'primary', label: t('Processus principal (FFmpeg, entretien)') }]} />
      <Select className="!w-24" value={String(seconds)} onChange={(e) => setSeconds(Number(e.target.value))} options={['5', '10', '15', '30'].map((v) => ({ value: v, label: `${v} s` }))} />
      <button className="btn-secondary btn-sm" disabled={busy} onClick={run}><Cpu size={14} className={busy ? 'animate-pulse' : ''} />{busy ? t('Mesure {0} s…', seconds) : t('Profiler')}</button>
    </div>
    <p className="text-xs text-slate-500">{t('Échantillonne la pile d\'appels du processus pendant N secondes (coût négligeable). « (garbage collector) » = allocations mémoire, « (program) » = natif / noyau (écritures réseau, lectures fichiers), « (idle) » = temps d\'attente.')}</p>
    {p?.error && <div className="text-red-400 text-sm">{p.error}</div>}
    {p && !p.error && <div className="space-y-3 text-xs">
      <div className="text-slate-400">{t('Processus {0} (pid {1}) · {2} échantillons · CPU pendant la mesure : {3} % ({4} % utilisateur, {5} % système)', p.role, p.pid, p.samples, p.cpu_pct, p.user_pct, p.system_pct)}</div>
      <div className="grid md:grid-cols-2 gap-3">
        <div><div className="text-slate-500 mb-1">{t('Fichiers — temps inclusif (pile)')}</div>{p.top_files_inclusive.map((f) => <div key={f.name} className="grid grid-cols-[1fr_140px] gap-2 items-center py-0.5 border-t border-line/40"><span className="font-mono truncate" title={f.name}>{f.name}</span><Bar pct={f.pct} /></div>)}</div>
        <div><div className="text-slate-500 mb-1">{t('Fichiers — temps propre')}</div>{p.top_files_self.map((f) => <div key={f.name} className="grid grid-cols-[1fr_140px] gap-2 items-center py-0.5 border-t border-line/40"><span className="font-mono truncate" title={f.name}>{f.name}</span><Bar pct={f.pct} /></div>)}</div>
      </div>
      <div><div className="text-slate-500 mb-1">{t('Fonctions — temps propre')}</div>{p.top_functions.map((f) => <div key={f.name} className="grid grid-cols-[1fr_140px] gap-2 items-center py-0.5 border-t border-line/40"><span className="font-mono truncate" title={f.name}>{f.name}</span><Bar pct={f.pct} /></div>)}</div>
    </div>}
  </div>;
}
/** Diagnostic de performance : où part le temps (boucle Node bloquée, PostgreSQL, Redis, routes lentes, processus) */
function PerfModal({ server, onClose }) {
  const [d, setD] = useState(null); const [loading, setLoading] = useState(false);
  const load = async () => { if (!server) return; setLoading(true); try { setD(await get(`/servers/perf?server_id=${server.id}`)); } catch (e) { setD({ error: String(e.message || e) }); } finally { setLoading(false); } };
  useEffect(() => { setD(null); load(); }, [server?.id]);
  const K = ({ label, v, warn, hint }) => <div className={`bg-bg-3 rounded p-2 ${warn ? 'ring-1 ring-red-500/60' : ''}`} title={hint || ''}><div className="text-[11px] text-slate-500">{label}</div><div className={`text-sm font-semibold ${warn ? 'text-red-300' : ''}`}>{v}</div></div>;
  const verdicts = [];
  if (d && !d.error) {
    if (d.loop.max_window_ms > 500 || d.loop.mean_ms > 200) verdicts.push(`La boucle Node est bloquée (max ${d.loop.max_window_ms} ms) : tout le panel et l'API des apps attendent pendant ces blocages.`);
    if (d.cpu.process_pct > 80) verdicts.push(`Le processus Node consomme ${d.cpu.process_pct} % d'un cœur : saturé.`);
    if (d.pool.waiting > 0) verdicts.push(`${d.pool.waiting} requête(s) attendent une connexion PostgreSQL (pool ${d.pool.total}/${d.pool.max}).`);
    if (d.pg.latency_ms > 50) verdicts.push(`PostgreSQL répond en ${Math.round(d.pg.latency_ms)} ms à un SELECT 1 (attendu < 5 ms) : base saturée ou disque lent.`);
    if (d.pg.waiting > 0 || d.pg.idle_tx > 2) verdicts.push(`PostgreSQL : ${d.pg.waiting} requête(s) bloquée(s) par un verrou, ${d.pg.idle_tx} transaction(s) ouvertes inactives.`);
    if (d.redis.latency_ms > 20) verdicts.push(`Redis répond en ${Math.round(d.redis.latency_ms)} ms (attendu < 2 ms en local).`);
    if (d.cpu.load1 > d.cpu.cores * 1.5) verdicts.push(`Charge système ${d.cpu.load1.toFixed(1)} pour ${d.cpu.cores} cœurs : la machine est saturée (FFmpeg ?).`);
    if (d.hls && d.procs.ffmpeg > 0) { const per = (d.hls.total - d.hls.free) / d.procs.ffmpeg; const cap = Math.floor(d.hls.total / Math.max(per, 8 * 1048576)); if (cap < d.procs.ffmpeg * 1.3) verdicts.push(`tmpfs HLS : ~${fmtBytes(per)} par flux, capacité ≈ ${cap} flux pour ${d.procs.ffmpeg} en cours — agrandissez-le (Serveurs → modifier → Segments HLS en RAM).`); }
    if (d.hls && d.hls.free < d.hls.total * 0.1) verdicts.push(`Espace HLS presque plein (${fmtBytes(d.hls.free)} libres) : les flux vont échouer — réduisez la durée des segments ou agrandissez le tmpfs.`);
    if (d.procs.fallocate > 3) verdicts.push(`${d.procs.fallocate} processus fallocate encore actifs : anciens FFmpeg (< 1.9.20) — redémarrez les flux concernés.`);
    if (d.memory.free < d.memory.total * 0.05) verdicts.push(`Mémoire système presque épuisée (${fmtBytes(d.memory.free)} libres).`);
    for (const p of d.geoip?.problems || []) verdicts.push(`Bases pays / ASN de ce serveur : ${p}. Sécurité → Paramètres → « Mettre à jour les bases ».`);
    if (!verdicts.length) verdicts.push('Rien d\'anormal côté processus : si le panel est lent, le problème est réseau (latence vers le serveur, DNS, Cloudflare) ou nginx.');
  }
  return <Modal open={!!server} onClose={onClose} title={`Diagnostic — ${server?.name || ''}`} size="lg" footer={<><button className="btn-secondary" disabled={loading} onClick={load}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} />{t('Actualiser')}</button><button className="btn-primary" onClick={onClose}>{t('Fermer')}</button></>}>
    {!d ? <div className="text-sm text-slate-500 py-8 text-center">{t('Mesure en cours…')}</div> : d.error ? <div className="text-red-400 text-sm">{d.error}</div> : <div className="space-y-4 text-sm">
      {d.role && <div className="text-xs text-slate-500">{t('Processus mesuré :')} <b className="text-slate-300">{d.role}</b>{d.role !== 'principal' && d.role !== 'single' ? t(' — en mode cluster, chaque appel du diagnostic tombe sur un worker différent ; les FFmpeg sont dans le processus principal.') : ''}</div>}
      <div className="rounded-lg border border-line bg-bg-2/60 p-3 space-y-1">{verdicts.map((v, i) => <div key={i} className={verdicts.length === 1 && v.startsWith('Rien') ? 'text-emerald-300' : 'text-amber-300'}>• {v}</div>)}</div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <K label={t('Boucle Node (moy / max 10 s)')} v={`${d.loop.mean_ms} / ${d.loop.max_ms} ms`} warn={d.loop.max_ms > 500} hint={t('Temps pendant lequel Node ne peut traiter aucune requête')} />
        <K label={t('Max sur 5 min')} v={`${d.loop.max_window_ms} ms`} warn={d.loop.max_window_ms > 500} />
        <K label={t('CPU du processus')} v={`${d.cpu.process_pct} %`} warn={d.cpu.process_pct > 80} hint={t('100 % = un cœur entier (Node est mono-thread)')} />
        <K label={t('Charge système')} v={`${d.cpu.load1.toFixed(2)} / ${d.cpu.cores} cœurs`} warn={d.cpu.load1 > d.cpu.cores * 1.5} />
        {d.geoip && <K label={t('Base ASN')} v={d.geoip.asn ? `${d.geoip.asn_date || '?'}${d.geoip.asn2 ? ' + complément' : ''}` : 'absente'} warn={d.geoip.problems?.length > 0} hint={t('Sert aux règles ASN / ISP, VPN et hébergeurs de ce serveur')} />}
        <K label={t('PostgreSQL (SELECT 1)')} v={`${d.pg.latency_ms < 0 ? 'ERREUR' : Math.round(d.pg.latency_ms * 10) / 10 + ' ms'}`} warn={d.pg.latency_ms > 50 || d.pg.latency_ms < 0} />
        <K label={t('Connexions PG')} v={t('{0} ({1} actives, {2} idle-tx, {3} bloquées) / {4}', d.pg.total ?? '?', d.pg.active ?? '?', d.pg.idle_tx ?? '?', d.pg.waiting ?? '?', d.pg.max_connections ?? '?')} warn={d.pg.waiting > 0} />
        <K label={t('Pool Node → PG')} v={`${d.pool.total}/${d.pool.max} · ${d.pool.idle} libres · ${d.pool.waiting} en attente`} warn={d.pool.waiting > 0} />
        <K label={t('Redis (PING)')} v={`${d.redis.latency_ms < 0 ? 'ERREUR' : Math.round(d.redis.latency_ms * 10) / 10 + ' ms'}`} warn={d.redis.latency_ms > 20 || d.redis.latency_ms < 0} />
        <K label={t('Mémoire Node (RSS / heap)')} v={`${fmtBytes(d.memory.rss)} / ${fmtBytes(d.memory.heap_used)}`} />
        <K label={t('Mémoire système libre')} v={fmtBytes(d.memory.free)} warn={d.memory.free < d.memory.total * 0.05} />
        <K label={t('Processus')} v={`${d.procs.ffmpeg} ffmpeg · ${d.procs.ffprobe} ffprobe · ${d.procs.fallocate} fallocate`} warn={d.procs.fallocate > 3} />
        <K label={t('Espace HLS libre')} v={d.hls ? `${fmtBytes(d.hls.free)} / ${fmtBytes(d.hls.total)}` : '?'} warn={d.hls && d.hls.free < d.hls.total * 0.1} hint={d.hls && d.procs.ffmpeg ? t('≈ {0} par flux → capacité ≈ {1} flux', fmtBytes((d.hls.total - d.hls.free) / d.procs.ffmpeg), Math.floor(d.hls.total / Math.max((d.hls.total - d.hls.free) / d.procs.ffmpeg, 8 * 1048576))) : ''} />
      </div>
      <div><div className="label">{t('Routes les plus coûteuses (5 dernières minutes)')}</div>
        <table className="w-full text-xs"><thead><tr className="text-slate-500 text-left"><th className="py-1">{t('Route')}</th><th>{t('Appels')}</th><th>{t('Moyenne')}</th><th>Max</th><th>&gt; 1 s</th></tr></thead><tbody>
          {d.routes.map((r) => <tr key={r.route} className="border-t border-line/50"><td className="py-1 font-mono">{r.route}</td><td>{r.n}</td><td className={r.avg > 500 ? 'text-amber-300' : ''}>{r.avg} ms</td><td className={r.max > 2000 ? 'text-red-300' : ''}>{r.max} ms</td><td>{r.slow}</td></tr>)}
          {!d.routes.length && <tr><td colSpan={5} className="py-2 text-slate-500">{t('Aucune requête depuis 5 min')}</td></tr>}
        </tbody></table></div>
      <CpuProfiler server={server} />
      {d.slow_queries?.length > 0 && <div><div className="label">{t('Requêtes PostgreSQL les plus coûteuses (pg_stat_statements)')}</div>
        <table className="w-full text-xs"><thead><tr className="text-slate-500 text-left"><th className="py-1">{t('Requête')}</th><th>{t('Appels')}</th><th>{t('Moyenne')}</th><th>{t('Total')}</th></tr></thead><tbody>
          {d.slow_queries.map((q, i) => <tr key={i} className="border-t border-line/50"><td className="py-1 font-mono truncate max-w-[420px]" title={q.query}>{q.query}</td><td>{q.calls}</td><td className={q.mean_ms > 100 ? 'text-amber-300' : ''}>{q.mean_ms} ms</td><td>{Math.round(q.total_ms / 1000)} s</td></tr>)}
        </tbody></table></div>}
    </div>}
  </Modal>;
}

function InstallLog({ server, onClose, onConfigure }) {
  const [lines, setLines] = useState([]); const [status, setStatus] = useState(''); const [done, setDone] = useState(null);
  useEffect(() => { if (!server) return; setLines([]); setDone(null); const tick = () => get(`/servers/${server.id}/install-log`).then((r) => { setLines(r.lines || []); setStatus(r.status || ''); setDone(r.done || null); }).catch(() => {}); tick(); const t = setInterval(tick, 2000); return () => clearInterval(t); }, [server]);
  if (!server) return null;
  const promo = !!server._promote; const toast = useToast();
  const retire = async () => { if (!(await window.confirm(t('Arrêter et désactiver CE panel (ancien main) maintenant ? Assurez-vous d\'être connecté au nouveau main avant.')))) return; try { const r = await post('/servers/retire-main'); toast.success(r.output || t('Arrêt dans 5 s')); } catch (e) { toast.error(e); } };
  return <Modal open={!!server} onClose={onClose} title={promo ? t('Promotion de « {0} » en main', server.name) : t('Installation de l\'edge « {0} »', server.name)} size="lg" footer={<><button className="btn-secondary" onClick={() => setLines([])}>{t('Vider')}</button><span className="flex-1 text-xs text-slate-500">{t('La mise à jour continue côté serveur même fenêtre fermée : rouvrez le journal depuis la carte du serveur.')}</span>{done === 'ok' && onConfigure ? <><button className="btn-secondary" onClick={onClose}>{t('Fermer')}</button><button className="btn-primary" onClick={() => onConfigure(server)}><Settings2 size={15} />{t('Configurer le serveur')}</button></> : <button className="btn-primary" onClick={onClose}>{t('Mettre en arrière-plan')}</button>}</>}>
    <div className="flex items-center gap-2 mb-2 text-xs"><StatusBadge status={status === 'installing' ? 'installing' : status === 'error' ? 'error' : status || 'pending'} />{status === 'installing' && <RefreshCw size={13} className="animate-spin text-slate-400" />}<span className="text-slate-500">{lines.length} {t('ligne(s) · rafraîchi toutes les 2 s')}</span></div>
    {done === 'ok' && promo && <div className="mb-2 rounded-lg bg-amber-500/10 text-amber-200 text-xs px-3 py-2 space-y-2"><div className="flex items-center gap-2"><Crown size={14} />{t('Nouveau main en ligne sur http://{0} (mêmes identifiants). À faire : DNS des domaines → {0}, vérifier les edges dans le nouveau panel, puis arrêter ce panel-ci.', server.host)}</div><button className="btn-secondary !py-1 text-xs text-red-300" onClick={retire}>{t('Arrêter l\'ancien main (ce panel)')}</button></div>}
    {done === 'ok' && !promo && <div className="mb-2 rounded-lg bg-emerald-500/10 text-emerald-300 text-xs px-3 py-2 flex items-center gap-2"><ShieldCheck size={14} />{t('Installation terminée. Configurez maintenant les domaines, le certificat SSL et les limites de ce serveur — ou plus tard depuis « modifier ».')}</div>}
    {done === 'error' && <div className="mb-2 rounded-lg bg-red-500/10 text-red-300 text-xs px-3 py-2">{t('L\'installation a échoué : corrigez la cause indiquée en fin de journal puis relancez-la depuis la carte du serveur (icône')} <Download size={12} className="inline" />).</div>}
    <pre className="bg-black/40 rounded-lg p-3 text-xs font-mono h-[55vh] overflow-auto whitespace-pre-wrap">{lines.length ? lines.join('\n') : t('En attente de la première ligne…')}</pre>
    <p className="text-xs text-slate-500 mt-2">{t('Si l\'edge ne joint pas PostgreSQL/Redis : sur le main,')} <code>install.sh --update</code> {t('(génère le mot de passe Redis et ouvre les services), puis relancez. Le pare-feu du main doit accepter 5432/6379 depuis l\'IP de l\'edge (fait automatiquement avec ufw).')}</p>
  </Modal>;
}

/** Domaines (plusieurs par serveur) + certificat Let's Encrypt via certbot, sur le main ou un edge (SSH) */
function DomainsSsl({ server, onClose }) {
  const toast = useToast();
  const [domains, setDomains] = useState([]); const [input, setInput] = useState(''); const [email, setEmail] = useState(''); const [out, setOut] = useState(''); const [busy, setBusy] = useState(false); const [status, setStatus] = useState('');
  useEffect(() => { if (!server) return; setDomains(server.domains || []); setInput(''); setOut(''); setStatus(''); get('/settings').then((s) => setEmail(s.ssl_email || '')).catch(() => {}); get(`/servers/${server.id}/system-status`).then((r) => setStatus(r.stdout || r.stderr || '')).catch(() => {}); }, [server]);
  if (!server) return null;
  const add = () => { const list = input.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)); if (!list.length) return toast.error(t('Domaine invalide')); setDomains([...new Set([...domains, ...list])]); setInput(''); };
  const run = async (what) => {
    if (!domains.length) return toast.error(t('Ajoutez au moins un domaine'));
    setBusy(true); setOut('');
    try {
      const r = what === 'ssl' ? await post(`/servers/${server.id}/ssl`, { domains, email }) : await post(`/servers/${server.id}/domains`, { domains });
      setOut((r.output || `${r.stdout || ''}${r.stderr || ''}`).trim() || (r.ok ? 'OK' : t('échec')));
      r.ok ? toast.success(what === 'ssl' ? t('Certificat SSL généré') : t('Domaines appliqués')) : toast.error(what === 'ssl' ? t('Échec certbot — voir la sortie') : t('Échec'));
      get(`/servers/${server.id}/system-status`).then((x) => setStatus(x.stdout || x.stderr || '')).catch(() => {});
    } catch (e) { toast.error(e); setOut(e.message); } finally { setBusy(false); }
  };
  return <Modal open={!!server} onClose={onClose} title={`Domaines & SSL — ${server.name}`} size="lg" footer={<button className="btn-secondary" onClick={onClose}>{t('Fermer')}</button>}>
    <div className="space-y-4 text-sm">
      <p className="text-xs text-slate-400">{t('Chaque nom de domaine doit pointer (DNS A/AAAA,')} <b>sans</b> {t('proxy Cloudflare) vers')} <code>{server.host}</code> {t('et le port 80 doit être ouvert pour la validation Let\'s Encrypt. Le HTTP reste actif pour les applications IPTV ; le HTTPS est ajouté sur le port 443.')}</p>
      <Field label={t('Noms de domaine de ce serveur')}>
        <div className="flex gap-2"><Input placeholder="tv.mondomaine.com, cdn1.mondomaine.com" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><button className="btn-secondary" onClick={add}>{t('Ajouter')}</button></div>
        <div className="flex flex-wrap gap-2 mt-2">{domains.map((d) => <span key={d} className="badge bg-sky-500/15 text-sky-300 gap-1">{d}<button className="hover:text-white" onClick={() => setDomains(domains.filter((x) => x !== d))}>×</button></span>)}{!domains.length && <span className="text-xs text-slate-500">{t('Aucun domaine')}</span>}</div>
      </Field>
      <Field label={t('Email Let\'s Encrypt (avis d\'expiration)')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@mondomaine.com" /></Field>
      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={busy} onClick={() => run('domains')}><Globe size={15} />{t('Appliquer les domaines (Nginx)')}</button>
        <button className="btn-primary" disabled={busy} onClick={() => run('ssl')}><ShieldCheck size={15} />{busy ? t('En cours…') : t('Générer / renouveler le certificat SSL')}</button>
      </div>
      {out && <pre className="bg-bg-3 rounded-lg p-3 text-xs whitespace-pre-wrap max-h-60 overflow-auto">{out}</pre>}
      {status && <div><div className="label">{t('État actuel sur le serveur')}</div><pre className="bg-bg-3 rounded-lg p-3 text-xs whitespace-pre-wrap">{status}</pre></div>}
      <p className="text-xs text-slate-500">{t('Le renouvellement est automatique (tâche hebdomadaire')} <code>certbot renew</code>{t('). Le certificat couvre tous les domaines listés (SAN) ; ajoutez un domaine puis relancez la génération pour l\'étendre.')}</p>
    </div>
  </Modal>;
}

function Gauge({ label, pct, icon: Icon, sub }) {
  const p = Math.min(100, Math.max(0, Number(pct) || 0));
  return <div className="bg-bg-3 rounded p-2"><div className="flex items-center justify-between text-slate-400"><span className="flex items-center gap-1"><Icon size={12} />{label}</span><span className="font-semibold text-slate-200">{p}%</span></div><div className="h-1.5 bg-bg-4 rounded mt-1"><div className={`h-full rounded ${p > 85 ? 'bg-red-500' : p > 60 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${p}%` }} /></div><div className="text-[10px] text-slate-500 mt-1">{sub}</div></div>;
}

function SshConsole({ server, onClose }) {
  const [cmd, setCmd] = useState('uptime'); const [out, setOut] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { setOut(''); }, [server]);
  if (!server) return null;
  const run = async (c = cmd) => { setBusy(true); try { const r = c === '__test__' ? await post(`/servers/${server.id}/ssh-test`) : await post(`/servers/${server.id}/ssh-exec`, { command: c }); setOut((o) => `${o}$ ${c}\n${r.stdout || ''}${r.stderr || ''}${r.error ? 'ERREUR: ' + r.error : ''}\n`); } catch (e) { setOut((o) => t('{0}$ {1}\nERREUR: {2}\n', o, c, e.message)); } finally { setBusy(false); } };
  return <Modal open={!!server} onClose={onClose} title={`SSH — ${server.name}`} size="lg">
    <div className="flex gap-2 mb-2"><button className="btn-secondary" onClick={() => run('__test__')}>{t('Test de connexion')}</button><button className="btn-secondary" onClick={() => run('systemctl status iptv-panel --no-pager | head -20')}>{t('Statut service')}</button><button className="btn-secondary" onClick={() => run('journalctl -u iptv-panel -n 50 --no-pager')}>{t('Logs service')}</button></div>
    <pre className="bg-black rounded-lg p-3 text-xs font-mono h-72 overflow-auto text-emerald-300 whitespace-pre-wrap">{out || t('Prêt.')}</pre>
    <form className="flex gap-2 mt-2" onSubmit={(e) => { e.preventDefault(); run(); }}><Input value={cmd} onChange={(e) => setCmd(e.target.value)} className="font-mono" /><button className="btn-primary" disabled={busy}>{t('Exécuter')}</button></form>
  </Modal>;
}

export function History({ server, onClose }) {
  if (!server) return null;
  return <Modal open={!!server} onClose={onClose} title={`Graphiques — ${server.name}`} size="xl"><HistoryPanel server={server} /></Modal>;
}
function HistoryPanel({ server }) {
  const RANGES = [['1h', 1], ['6h', 6], ['24h', 24], ['3j', 72], ['7j', 168], ['30j', 720]];
  const [hours, setHours] = useState(24); const [raw, setRaw] = useState([]); const [zoom, setZoom] = useState(null); const [loading, setLoading] = useState(false); const [live, setLive] = useState(true);
  const load = () => { if (!server) return; setLoading(true); get(`/servers/${server.id}/history?hours=${hours}`).then((r) => { setRaw(r); setZoom(null); }).finally(() => setLoading(false)); };
  useEffect(load, [server, hours]);
  useEffect(() => { if (!server || !live || hours > 6) return; const t = setInterval(() => get(`/servers/${server.id}/history?hours=${hours}`).then(setRaw), 60000); return () => clearInterval(t); }, [server, hours, live]);
  if (!server) return null;
  const data = raw.map((h) => ({ ts: new Date(h.created_at).getTime(), cpu: Math.round(Number(h.cpu) * 10) / 10, cpu_max: h.cpu_max != null ? Math.round(Number(h.cpu_max) * 10) / 10 : null, ram: h.ram_total ? Math.round((Number(h.ram_used) / Number(h.ram_total)) * 1000) / 10 : 0, ram_gb: Math.round(Number(h.ram_used) / 1e8) / 10, in: Math.round(Number(h.net_in_bps) / 1e5) / 10, out: Math.round(Number(h.net_out_bps) / 1e5) / 10, in_max: h.net_in_max != null ? Math.round(Number(h.net_in_max) / 1e5) / 10 : null, out_max: h.net_out_max != null ? Math.round(Number(h.net_out_max) / 1e5) / 10 : null, clients: Number(h.clients), clients_max: h.clients_max != null ? Number(h.clients_max) : null, streams: Number(h.streams_running) }));
  const view = zoom ? data.slice(zoom[0], zoom[1] + 1) : data;
  const span = view.length ? view[view.length - 1].ts - view[0].ts : 0;
  const fmtT = (t) => { const d = new Date(t); return span > 36 * 3600e3 ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); };
  const fmtFull = (t) => new Date(t).toLocaleString('fr-FR');
  const zoomIn = () => { if (view.length < 8) return; const a = zoom ? zoom[0] : 0, b = zoom ? zoom[1] : data.length - 1; const q = Math.floor((b - a) / 4); setZoom([a + q, b - q]); };
  const zoomOut = () => { if (!zoom) return; const a = zoom[0], b = zoom[1]; const q = Math.floor((b - a) / 2) || 1; setZoom(a - q <= 0 && b + q >= data.length - 1 ? null : [Math.max(0, a - q), Math.min(data.length - 1, b + q)]); };
  const pan = (dir) => { if (!zoom) return; const w = zoom[1] - zoom[0]; const step = Math.max(1, Math.floor(w / 3)) * dir; let a = zoom[0] + step, b = zoom[1] + step; if (a < 0) { a = 0; b = w; } if (b > data.length - 1) { b = data.length - 1; a = b - w; } setZoom([a, b]); };
  const onWheel = (e) => { e.preventDefault(); if (e.deltaY < 0) zoomIn(); else zoomOut(); };
  const agg = view.length && view[0].cpu_max != null;
  const stat = (k) => view.length ? { avg: Math.round((view.reduce((a, x) => a + (x[k] || 0), 0) / view.length) * 10) / 10, max: Math.round(Math.max(...view.map((x) => x[k] || 0)) * 10) / 10 } : { avg: 0, max: 0 };
  const tooltip = { contentStyle: { background: 'rgb(var(--c-bg2))', border: t('1px solid rgb(var(--c-line))'), borderRadius: 8, fontSize: 12 }, labelFormatter: fmtFull };
  const Chart = ({ title, unit, series, domain }) => { const st = stat(series[0].key); return <div className="card p-3">
    <div className="flex items-baseline justify-between mb-1"><div className="text-sm font-medium">{title}</div><div className="text-xs text-slate-400">moy. <b className="text-slate-200">{st.avg}{unit}</b> · max <b className="text-slate-200">{st.max}{unit}</b></div></div>
    <div className="h-44" onWheel={onWheel}><ResponsiveContainer><AreaChart data={view} syncId="srv" margin={{ left: -10, right: 8, top: 4 }}>
      <CartesianGrid stroke="rgb(var(--c-line))" strokeDasharray="3 3" /><XAxis dataKey="ts" type="number" domain={['dataMin', 'dataMax']} tickFormatter={fmtT} stroke="#64748b" fontSize={10} minTickGap={60} /><YAxis stroke="#64748b" fontSize={10} domain={domain || [0, "auto"]} width={44} />
      <Tooltip {...tooltip} formatter={(v, n) => [`${v}${unit}`, n]} />
      {series.map((se) => <Area key={se.key} type="monotone" dataKey={se.key} name={se.name} stroke={se.color} fill={se.color + (se.dashed ? '00' : '2a')} strokeWidth={se.dashed ? 1 : 1.6} strokeDasharray={se.dashed ? '4 3' : undefined} isAnimationActive={false} dot={false} connectNulls />)}
    </AreaChart></ResponsiveContainer></div></div>; };
  return <div>
    <div className="flex flex-wrap items-center gap-2 mb-3 text-xs">
      <div className="flex rounded-lg border border-line overflow-hidden">{RANGES.map(([l, h]) => <button key={h} className={`px-3 py-1.5 ${hours === h ? 'bg-accent text-white' : 'hover:bg-bg-3 text-slate-300'}`} onClick={() => setHours(h)}>{l}</button>)}</div>
      <div className="flex rounded-lg border border-line overflow-hidden"><button className="px-3 py-1.5 hover:bg-bg-3" title={t('Reculer')} onClick={() => pan(-1)} disabled={!zoom}>◀</button><button className="px-3 py-1.5 hover:bg-bg-3" title={t('Zoom + (molette)')} onClick={zoomIn}>＋</button><button className="px-3 py-1.5 hover:bg-bg-3" title={t('Zoom −')} onClick={zoomOut} disabled={!zoom}>－</button><button className="px-3 py-1.5 hover:bg-bg-3" title={t('Avancer')} onClick={() => pan(1)} disabled={!zoom}>▶</button><button className="px-3 py-1.5 hover:bg-bg-3" onClick={() => setZoom(null)} disabled={!zoom}>{t('Tout')}</button></div>
      <label className="inline-flex items-center gap-1 text-slate-400"><input type="checkbox" className="accent-indigo-500" checked={live} onChange={(e) => setLive(e.target.checked)} />{t('rafraîchir (≤ 6h)')}</label>
      <button className="btn-icon" onClick={load}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /></button>
      <span className="text-slate-500 ml-auto">{view.length ? `${fmtFull(view[0].ts)} → ${fmtFull(view[view.length - 1].ts)} · ${view.length} points${agg ? t(' (moyennes, max en pointillé)') : ' (1/min)'}` : t('aucune donnée')}</span>
    </div>
    <div className="grid md:grid-cols-2 gap-3">
      <Chart title="CPU" unit="%" domain={[0, 100]} series={[{ key: 'cpu', name: t('CPU %'), color: '#f59e0b' }, ...(agg ? [{ key: 'cpu_max', name: 'max', color: '#f59e0b', dashed: true }] : [])]} />
      <Chart title={`RAM (${server.live?.ram_total ? fmtBytes(server.live.ram_total) : 'total'})`} unit="%" domain={[0, 100]} series={[{ key: 'ram', name: t('RAM %'), color: '#22d3ee' }]} />
      <Chart title={t('Réseau entrant')} unit={t(' Mbps')} series={[{ key: 'in', name: t('Entrant'), color: '#10b981' }, ...(agg ? [{ key: 'in_max', name: 'max', color: '#10b981', dashed: true }] : [])]} />
      <Chart title={t('Réseau sortant')} unit={t(' Mbps')} series={[{ key: 'out', name: t('Sortant'), color: '#ec4899' }, ...(agg ? [{ key: 'out_max', name: 'max', color: '#ec4899', dashed: true }] : [])]} />
      <Chart title={t('Clients connectés')} unit="" series={[{ key: 'clients', name: t('Clients'), color: '#6366f1' }, ...(agg ? [{ key: 'clients_max', name: 'max', color: '#6366f1', dashed: true }] : [])]} />
      <Chart title={t('Streams en cours')} unit="" series={[{ key: 'streams', name: t('Streams'), color: '#a78bfa' }]} />
    </div>
  </div>;
}
