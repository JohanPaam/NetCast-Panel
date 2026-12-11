// Paramètres → Replay : stockage des enregistrements PAR SERVEUR (dossier local ou SFTP distant par clé SSH),
// chaînes dont le replay est actif, durée conservée et place occupée (locale ou distante).
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { HardDrive, Server, Cloud, RefreshCw, Save, KeyRound, AlertTriangle, CheckCircle2, Loader2, Tv } from 'lucide-react';
import { get, put, post, fmtBytes } from '../lib/api.js';
import { Field, Input, Badge, useToast, Copyable, Empty } from '../components/ui.jsx';

const fmtKeep = (h) => (h >= 48 && h % 24 === 0 ? t('{0} jours', h / 24) : h >= 24 && h % 24 === 0 ? t('{0} jour', h / 24) : t('{0} h', h));
const fmtDay = (epoch) => (epoch ? new Date(epoch * 1000).toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const QUALITY = () => ({ off: t('Copie'), light: t('Légère 720p'), strong: t('Forte 540p') });

export default function ReplaySettings() {
  const [d, setD] = useState(null); const [err, setErr] = useState(null);
  const load = () => get('/servers/replay').then((r) => { setD(r); setErr(null); }).catch((e) => setErr(e.message || String(e)));
  const busy = !!d?.servers.some((s) => s.status.step);
  useEffect(() => { load(); }, []);
  useEffect(() => { const i = setInterval(load, busy ? 2500 : 10000); return () => clearInterval(i); }, [busy]);
  if (!d) return <div className="card p-4 mt-4 text-sm text-slate-500">{err || '…'}</div>;
  const q = QUALITY();
  return <div className="mt-4 space-y-4">
    {/* résumé */}
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Tile icon={Tv} label={t('Chaînes avec replay')} value={d.streams.length} />
      <Tile icon={HardDrive} label={t('Taille totale des replays')} value={fmtBytes(d.total)} sub={d.orphan > 0 ? t('dont {0} de chaînes désactivées (en cours de purge)', fmtBytes(d.orphan)) : null} />
      <Tile icon={Server} label={t('Serveurs en stockage local')} value={d.servers.filter((s) => s.config.mode === 'local').length} />
      <Tile icon={Cloud} label={t('Serveurs sur SFTP distant')} value={d.servers.filter((s) => s.config.mode === 'sftp').length} />
    </div>

    {/* stockage par serveur */}
    <div>
      <div className="flex items-center justify-between mb-2"><h3 className="font-medium">{t('Où chaque serveur enregistre ses replays')}</h3><button className="btn-secondary !py-1" onClick={load}><RefreshCw size={14} />{t('Actualiser')}</button></div>
      <p className="text-xs text-slate-500 mb-3">{t('Chaque serveur enregistre les replays des chaînes qu\'il diffuse, soit dans un dossier de son disque, soit sur un SFTP distant. Le réglage est propre à chaque serveur et appliqué par lui en quelques secondes. Changer d\'emplacement ne déplace pas les enregistrements existants.')}</p>
      <div className="grid xl:grid-cols-2 gap-4 items-start">{d.servers.map((s) => <ServerCard key={s.id} s={s} onSaved={load} />)}</div>
    </div>

    {/* chaînes */}
    <div className="card">
      <div className="p-4 pb-2"><h3 className="font-medium">{t('Chaînes dont le replay est actif')}</h3><p className="text-xs text-slate-500">{t('Le replay s\'active par chaîne (Streams → modifier → Catch-up). Tailles mesurées par chaque serveur toutes les 5 minutes.')}</p></div>
      {d.streams.length === 0 ? <Empty text={t('Aucune chaîne n\'a le replay activé')} /> : <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr><th className="th">{t('Chaîne')}</th><th className="th">{t('Conservé')}</th><th className="th">{t('Compression')}</th><th className="th">{t('Enregistré sur')}</th><th className="th">{t('Disponible depuis')}</th><th className="th text-right">{t('Taille')}</th></tr></thead>
        <tbody>
          {d.streams.map((r) => <tr key={r.id}>
            <td className="td font-medium">{r.name}<span className="text-xs text-slate-500 ml-1.5">#{r.id}</span></td>
            <td className="td whitespace-nowrap">{fmtKeep(r.hours)}</td>
            <td className="td whitespace-nowrap">{q[r.quality] || r.quality}{r.quality_default && <span className="text-xs text-slate-500"> ({t('défaut')})</span>}</td>
            <td className="td">{r.on.length ? <div className="flex flex-wrap gap-1">{r.on.map((o) => <Badge key={o.server_id} color={o.mode === 'sftp' ? 'blue' : 'gray'}>{o.name}{o.mode === 'sftp' ? ' · SFTP' : ''}{r.on.length > 1 ? ` · ${fmtBytes(o.bytes)}` : ''}</Badge>)}</div> : <span className="text-xs text-slate-500">{t('aucun enregistrement pour le moment')}</span>}</td>
            <td className="td whitespace-nowrap text-slate-400">{fmtDay(r.first)}</td>
            <td className="td text-right whitespace-nowrap font-medium tabular-nums">{r.files ? fmtBytes(r.bytes) : '—'}</td>
          </tr>)}
          <tr><td className="td font-medium" colSpan={5}>{t('Total')}</td><td className="td text-right font-semibold tabular-nums whitespace-nowrap">{fmtBytes(d.total)}</td></tr>
        </tbody>
      </table></div>}
    </div>
  </div>;
}

function Tile({ icon: Icon, label, value, sub }) {
  return <div className="card p-3 flex items-start gap-3 min-w-0">
    <div className="w-9 h-9 rounded-lg bg-accent/15 text-accent flex items-center justify-center shrink-0"><Icon size={18} /></div>
    <div className="min-w-0"><div className="text-xs text-slate-500">{label}</div><div className="text-lg font-semibold tabular-nums">{value}</div>{sub && <div className="text-[11px] text-slate-500">{sub}</div>}</div>
  </div>;
}

function ServerCard({ s, onSaved }) {
  const toast = useToast();
  const init = () => ({ mode: s.config.mode, dir: s.config.dir || '', host: s.config.sftp.host || '', port: s.config.sftp.port || 22, user: s.config.sftp.user || '', path: s.config.sftp.path || '/', password: '' });
  const [f, setF] = useState(init); const [busy, setBusy] = useState(false); const [showKey, setShowKey] = useState(false);
  const cfgKey = JSON.stringify(s.config);
  useEffect(() => { setF((cur) => ({ ...init(), password: cur.password })); }, [cfgKey]);
  const set = (k, v) => setF((cur) => ({ ...cur, [k]: v }));
  const dirty = f.mode !== s.config.mode || (f.mode === 'local' ? f.dir !== (s.config.dir || '') : f.host !== (s.config.sftp.host || '') || Number(f.port) !== Number(s.config.sftp.port || 22) || f.user !== (s.config.sftp.user || '') || f.path !== (s.config.sftp.path || '/') || !!f.password);
  const save = async () => {
    setBusy(true);
    try { await put(`/servers/${s.id}/replay`, { mode: f.mode, dir: f.dir, sftp: { host: f.host, port: Number(f.port) || 22, user: f.user, path: f.path }, password: f.mode === 'sftp' ? f.password : '' }); set('password', ''); toast.success(f.mode === 'sftp' ? t('{0} : connexion au SFTP en cours…', s.name) : t('{0} : dossier enregistré', s.name)); setTimeout(onSaved, 1500); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const reconnect = async () => { setBusy(true); try { await post(`/servers/${s.id}/replay/reconnect`, { password: f.password }); set('password', ''); toast.info(t('Nouvelle tentative demandée')); setTimeout(onSaved, 1500); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const st = s.status; const live = st.known && st.mode === s.config.mode;
  const ok = live && !st.error && !st.step && (s.config.mode === 'local' || st.mounted);
  return <div className="card p-4 flex flex-col gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <Server size={16} className="text-slate-400" /><span className="font-semibold">{s.name}</span><span className="text-xs text-slate-500">{s.type} · ID {s.id}</span>
      <span className="ml-auto flex items-center gap-1.5">
        {!st.known ? <Badge color="gray">{t('hors ligne ou pas à jour')}</Badge> : st.step ? <Badge color="blue"><Loader2 size={11} className="animate-spin mr-1 inline" />{st.step}</Badge> : ok ? <Badge color="green" dot>{s.config.mode === 'sftp' ? t('SFTP connecté') : t('Dossier prêt')}</Badge> : <Badge color="red">{s.config.mode === 'sftp' ? t('SFTP non connecté') : t('Dossier indisponible')}</Badge>}
      </span>
    </div>

    <div className="grid grid-cols-2 gap-1.5">
      {[['local', HardDrive, t('Dossier local')], ['sftp', Cloud, t('SFTP distant')]].map(([m, Icon, label]) => <button key={m} type="button" onClick={() => set('mode', m)} className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm border ${f.mode === m ? 'border-accent bg-accent/10 text-accent font-medium' : 'border-line text-slate-400 hover:text-slate-200'}`}><Icon size={15} />{label}</button>)}
    </div>

    {f.mode === 'local' && <Field label={t('Dossier des replays sur ce serveur')} hint={t('Chemin absolu. Vide = {0}. Le dossier est créé s\'il n\'existe pas.', s.default_dir)}><Input value={f.dir} placeholder={s.default_dir} onChange={(e) => set('dir', e.target.value.trim())} /></Field>}

    {f.mode === 'sftp' && <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3"><Field label={t('Hôte SFTP')} className="col-span-2"><Input value={f.host} placeholder="sftp.exemple.com" onChange={(e) => set('host', e.target.value.trim())} autoComplete="off" /></Field><Field label={t('Port')}><Input type="number" value={f.port} onChange={(e) => set('port', e.target.value)} /></Field></div>
      <div className="grid grid-cols-2 gap-3"><Field label={t('Utilisateur')}><Input value={f.user} onChange={(e) => set('user', e.target.value.trim())} autoComplete="off" /></Field><Field label={t('Mot de passe (une seule fois)')}><Input type="password" value={f.password} placeholder={live && st.mounted ? t('inutile : clé installée') : ''} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" /></Field></div>
      <Field label={t('Dossier distant des replays')} hint={t('Chemin absolu sur le SFTP, ex. /home/user/replays. Créé s\'il n\'existe pas.')}><Input value={f.path} placeholder="/home/user/replays" onChange={(e) => set('path', e.target.value.trim())} /></Field>
      <div className="text-xs text-slate-500 flex gap-2"><KeyRound size={14} className="shrink-0 mt-0.5 text-accent" /><span>{t('Connexion sécurisée par clé SSH : ce serveur génère sa propre clé, le mot de passe ne sert qu\'une fois à la déposer sur le SFTP et n\'est jamais enregistré. Ensuite, une seule connexion permanente par clé — aucune tentative répétée, donc pas de blocage fail2ban côté distant.')}</span></div>
      {st.pubkey && <div className="text-xs"><button type="button" className="text-accent hover:underline" onClick={() => setShowKey(!showKey)}>{showKey ? t('Masquer la clé publique de ce serveur') : t('Afficher la clé publique de ce serveur (pour l\'ajouter à la main sur le SFTP)')}</button>{showKey && <div className="mt-1.5"><Copyable value={st.pubkey} /></div>}</div>}
    </div>}

    {st.known && st.error && !st.step && <div className="text-xs text-red-400 flex gap-2 rounded-lg bg-red-500/5 border border-red-500/20 px-3 py-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" /><span className="break-words min-w-0">{st.error}</span></div>}

    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400 pt-2 border-t border-line">
      {live && <span className="font-mono break-all">{st.root}</span>}
      {live && st.free != null && <span>{t('{0} libres sur {1}', fmtBytes(st.free), fmtBytes(st.total))}</span>}
      <span>{t('Replays : {0}', s.usage ? fmtBytes(s.usage.total) : '—')}</span>
      <span className="ml-auto flex gap-2">
        {s.config.mode === 'sftp' && f.mode === 'sftp' && !dirty && <button className="btn-secondary !py-1" disabled={busy || !!st.step} onClick={reconnect}><RefreshCw size={14} />{t('Reconnecter')}</button>}
        <button className="btn-primary !py-1" disabled={busy || !dirty || !!st.step || (f.mode === 'sftp' && (!f.host || !f.user))} onClick={save}>{f.mode === 'sftp' ? <><CheckCircle2 size={14} />{t('Connecter')}</> : <><Save size={14} />{t('Enregistrer')}</>}</button>
      </span>
    </div>
  </div>;
}
