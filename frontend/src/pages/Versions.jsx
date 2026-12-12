// Système → Versions : version installée, dernière release publiée, mise à jour du main depuis le panel (superadmin)
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { RefreshCw, Download, CheckCircle2, AlertCircle, Loader2, KeyRound } from 'lucide-react';
import { get, post, put, fmtDate } from '../lib/api.js';
import { Field, Input, Badge, PageHeader, useToast, useConfirm } from '../components/ui.jsx';

const STEPS = () => [['backup', t('Sauvegarde de la base')], ['launch', t('Lancement')], ['download', t('Téléchargement de l\'archive')], ['verify', t('Vérification de l\'archive')], ['install', t('Installation (le service redémarre)')], ['done', t('Terminé')]];

export default function Versions() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [s, setS] = useState(null); const [busy, setBusy] = useState(''); const [tok, setTok] = useState(''); const [lost, setLost] = useState(false);
  const load = () => get('/updates/status').then((x) => { setS(x); setLost(false); }).catch(() => setLost(true));
  const u = s?.update; const running = u?.status === 'running';
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // pendant la mise à jour le service redémarre : on continue d'interroger l'état, les erreurs réseau sont attendues
  useEffect(() => { const i = setInterval(load, running || lost ? 3000 : 30000); return () => clearInterval(i); }, [running, lost]); // eslint-disable-line react-hooks/exhaustive-deps
  const check = async () => { setBusy('check'); try { const x = await post('/updates/check'); setS(x); if (x.check?.error) toast.error(x.check.error); else toast.success(x.newer ? t('La version {0} est disponible', x.newer) : t('Le panel est à jour')); } catch (e) { toast.error(e); } finally { setBusy(''); } };
  const saveToken = async (value) => { setBusy('token'); try { await put('/updates/token', { token: value }); setTok(''); toast.success(value ? t('Jeton enregistré') : t('Jeton supprimé')); await load(); } catch (e) { toast.error(e); } finally { setBusy(''); } };
  const run = async () => {
    if (!(await confirm(t('Mettre le panel à jour vers la version {0} ? Une sauvegarde de la base est faite d\'abord. Le service redémarre quelques secondes ; les flux en cours continuent.', s.newer), { title: t('Mettre à jour'), danger: false }))) return;
    setBusy('run'); try { await post('/updates/run'); await load(); } catch (e) { toast.error(e); } finally { setBusy(''); }
  };
  if (!s) return <div><PageHeader title={t('Versions')} />{lost && <p className="text-sm text-slate-400">{t('Le panel ne répond pas pour l\'instant, nouvel essai…')}</p>}</div>;
  const c = s.check || {}; const stepIdx = u ? STEPS().findIndex(([k]) => k === u.step) : -1;
  return <div>
    <PageHeader title={t('Versions')} sub={t('Version installée, dernière version publiée et mise à jour du serveur main.')}>
      <button className="btn-ghost" onClick={check} disabled={!!busy || running}><RefreshCw size={15} className={busy === 'check' ? 'animate-spin' : ''} /> {t('Vérifier maintenant')}</button>
      {s.newer && !running && <button className="btn-primary" onClick={run} disabled={!!busy}><Download size={15} /> {t('Mettre à jour')}</button>}
    </PageHeader>
    {lost && <div className="card p-3 mb-4 text-sm text-amber-300 flex items-center gap-2"><Loader2 size={15} className="animate-spin" />{t('Le panel ne répond pas pour l\'instant (redémarrage en cours ?), nouvel essai…')}</div>}

    <div className="card p-4 mb-4 grid gap-4 sm:grid-cols-3">
      <div><div className="label">{t('Version installée')}</div><div className="text-xl font-semibold font-mono">{s.current}</div></div>
      <div><div className="label">{t('Dernière version publiée')}</div><div className="text-xl font-semibold font-mono flex items-center gap-2">{c.latest || '—'}{c.latest && (s.newer ? <Badge color="yellow">{t('mise à jour disponible')}</Badge> : <Badge color="green">{t('à jour')}</Badge>)}</div>{c.published_at && <div className="text-xs text-slate-500 mt-0.5">{t('publiée le {0}', fmtDate(c.published_at))}</div>}</div>
      <div><div className="label">{t('Dernière vérification')}</div><div className="text-sm">{c.checked_at ? fmtDate(c.checked_at) : t('jamais')}</div>{c.error && <div className="text-xs text-red-400 mt-1 flex items-start gap-1"><AlertCircle size={13} className="shrink-0 mt-0.5" /><span>{c.error}</span></div>}</div>
    </div>

    {s.private && <div className="card p-4 mb-4">
      <Field label={<span className="inline-flex items-center gap-1.5"><KeyRound size={14} />{t('Jeton GitHub')} <Badge color={s.token_set ? 'green' : 'gray'}>{s.token_set ? t('défini') : t('non défini')}</Badge></span>} hint={t('Le dépôt des versions est privé. Jeton à granularité fine, limité à ce dépôt, permission « Contents : Read-only ». Il est enregistré chiffré et n\'est plus jamais affiché.')}>
        <div className="flex flex-wrap gap-2"><Input type="password" autoComplete="off" className="flex-1 min-w-[14rem]" value={tok} onChange={(e) => setTok(e.target.value)} placeholder={s.token_set ? t('Saisir un nouveau jeton pour le remplacer') : 'github_pat_…'} />
          <button className="btn-primary" disabled={!tok.trim() || !!busy} onClick={() => saveToken(tok.trim())}>{t('Enregistrer')}</button>
          {s.token_set && <button className="btn-ghost" disabled={!!busy} onClick={() => saveToken('')}>{t('Supprimer')}</button>}</div>
      </Field>
    </div>}

    {u && <div className="card p-4 mb-4">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {u.status === 'running' ? <Loader2 size={18} className="animate-spin text-sky-400" /> : u.status === 'done' ? <CheckCircle2 size={18} className="text-emerald-400" /> : <AlertCircle size={18} className="text-red-400" />}
        <div className="font-medium">{u.status === 'running' ? t('Mise à jour vers la version {0} en cours…', u.version) : u.status === 'done' ? t('Mise à jour vers la version {0} terminée', u.version) : t('La mise à jour vers la version {0} a échoué', u.version)}</div>
        <span className="text-xs text-slate-500">{fmtDate(u.started_at)}</span>
      </div>
      <ol className="flex flex-wrap gap-2 mb-3">{STEPS().map(([k, label], i) => <li key={k}><Badge color={u.status === 'done' || i < stepIdx ? 'green' : i === stepIdx ? (u.status === 'failed' ? 'red' : 'blue') : 'gray'}>{i + 1}. {label}</Badge></li>)}</ol>
      {u.error && <p className="text-sm text-red-400 mb-2">{u.error}</p>}
      {u.backup && <p className="text-xs text-slate-400 mb-2">{t('Sauvegarde de la base faite avant la mise à jour : {0} (page Sauvegardes)', u.backup)}</p>}
      {u.status === 'failed' && ['backup', 'launch', 'download', 'verify'].includes(u.step) && <p className="text-xs text-slate-400 mb-2">{t('Rien n\'a été installé : l\'ancienne version est toujours en place.')}</p>}
      {u.status === 'done' && <p className="text-sm text-slate-300 mb-2">{t('Les edges se mettent à jour depuis la page Serveurs, comme d\'habitude. Si l\'ancienne interface s\'affiche encore : Ctrl+F5.')}</p>}
      {u.log && <pre className="text-[11px] leading-snug bg-bg border border-line rounded-lg p-3 max-h-80 overflow-auto whitespace-pre-wrap break-words">{u.log}</pre>}
    </div>}

    {c.notes && <div className="card p-4">
      <div className="label mb-2">{t('Notes de la version {0}', c.latest)}</div>
      <div className="text-sm text-slate-300 whitespace-pre-wrap break-words">{c.notes}</div>
    </div>}
    {confirmDialog}
  </div>;
}
