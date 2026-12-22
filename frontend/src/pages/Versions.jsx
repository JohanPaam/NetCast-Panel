// Système → Versions : version installée, dernière release publiée, mise à jour du main depuis le panel (superadmin)
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { RefreshCw, Download, CheckCircle2, AlertCircle, Loader2, KeyRound, XCircle, SkipForward } from 'lucide-react';
import { get, post, put, fmtDate } from '../lib/api.js';
import { Field, Input, Badge, PageHeader, Toggle, useToast, useConfirm } from '../components/ui.jsx';

const fmtSize = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} Go` : `${(b / 1024 ** 2).toFixed(1)} Mo`);
const fmtDur = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`);

const STEPS = () => [['backup', t('Sauvegarde de la base')], ['launch', t('Lancement')], ['download', t('Téléchargement de l\'archive')], ['verify', t('Vérification de l\'archive')], ['install', t('Installation (le service redémarre)')], ['done', t('Terminé')]];

export default function Versions() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [s, setS] = useState(null); const [busy, setBusy] = useState(''); const [tok, setTok] = useState(''); const [lost, setLost] = useState(false); const [bk, setBk] = useState(null); // bk : sauvegarder la base avant (null = valeur retenue par le panel)
  const load = () => get('/updates/status').then((x) => { setS(x); setLost(false); }).catch(() => setLost(true));
  const u = s?.update; const running = u?.status === 'running';
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // pendant la mise à jour le service redémarre : on continue d'interroger l'état, les erreurs réseau sont attendues
  const inBackup = running && u?.step === 'backup'; const withBackup = bk ?? (s?.backup_default !== false);
  useEffect(() => { const i = setInterval(load, inBackup ? 1500 : running || lost ? 3000 : 30000); return () => clearInterval(i); }, [running, lost, inBackup]); // eslint-disable-line react-hooks/exhaustive-deps
  const check = async () => { setBusy('check'); try { const x = await post('/updates/check'); setS(x); if (x.check?.error) toast.error(x.check.error); else toast.success(x.newer ? t('La version {0} est disponible', x.newer) : t('Le panel est à jour')); } catch (e) { toast.error(e); } finally { setBusy(''); } };
  const saveToken = async (value) => { setBusy('token'); try { await put('/updates/token', { token: value }); setTok(''); toast.success(value ? t('Jeton enregistré') : t('Jeton supprimé')); await load(); } catch (e) { toast.error(e); } finally { setBusy(''); } };
  const run = async () => {
    const msg = withBackup ? t('Mettre le panel à jour vers la version {0} ? Une sauvegarde de la base est faite d\'abord. Le service redémarre quelques secondes ; les flux et les lecteurs en cours continuent.', s.newer) : t('Mettre le panel à jour vers la version {0} SANS sauvegarder la base avant ? Le service redémarre quelques secondes ; les flux et les lecteurs en cours continuent.', s.newer);
    if (!(await confirm(msg, { title: t('Mettre à jour'), danger: !withBackup }))) return;
    setBusy('run'); try { await post('/updates/run', { backup: withBackup }); await load(); } catch (e) { toast.error(e); } finally { setBusy(''); }
  };
  const ctl = async (what) => {
    if (what === 'cancel' && !(await confirm(t('Annuler la mise à jour ? La sauvegarde en cours est arrêtée et le panel reste dans la version actuelle.'), { title: t('Annuler la mise à jour') }))) return;
    if (what === 'skip-backup' && !(await confirm(t('Passer la sauvegarde ? La mise à jour continue sans copie de la base.'), { title: t('Passer la sauvegarde') }))) return;
    setBusy(what); try { await post(`/updates/${what}`); await load(); } catch (e) { toast.error(e); } finally { setBusy(''); }
  };
  if (!s) return <div><PageHeader title={t('Versions')} />{lost && <p className="text-sm text-slate-400">{t('Le panel ne répond pas pour l\'instant, nouvel essai…')}</p>}</div>;
  const c = s.check || {}; const stepIdx = u ? STEPS().findIndex(([k]) => k === u.step) : -1;
  return <div>
    <PageHeader title={t('Versions')} sub={t('Version installée, dernière version publiée et mise à jour du serveur main.')}>
      <button className="btn-ghost" onClick={check} disabled={!!busy || running}><RefreshCw size={15} className={busy === 'check' ? 'animate-spin' : ''} /> {t('Vérifier maintenant')}</button>
      {s.newer && !running && <button className="btn-primary" onClick={run} disabled={!!busy}><Download size={15} /> {t('Mettre à jour')}</button>}
    </PageHeader>
    {s.newer && !running && <div className="card p-3 mb-4"><Toggle checked={withBackup} onChange={setBk} label={t('Sauvegarder la base avant la mise à jour')} />{!withBackup && <p className="text-xs text-amber-300 mt-1">{t('Sans sauvegarde, un retour en arrière après une mise à jour ratée n\'est possible qu\'avec une sauvegarde plus ancienne.')}</p>}</div>}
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
        {u.status === 'running' ? <Loader2 size={18} className="animate-spin text-sky-400" /> : u.status === 'done' ? <CheckCircle2 size={18} className="text-emerald-400" /> : u.status === 'cancelled' ? <XCircle size={18} className="text-amber-400" /> : <AlertCircle size={18} className="text-red-400" />}
        <div className="font-medium">{u.status === 'running' ? t('Mise à jour vers la version {0} en cours…', u.version) : u.status === 'done' ? t('Mise à jour vers la version {0} terminée', u.version) : u.status === 'cancelled' ? t('Mise à jour vers la version {0} annulée', u.version) : t('La mise à jour vers la version {0} a échoué', u.version)}</div>
        <span className="text-xs text-slate-500">{fmtDate(u.started_at)}</span>
      </div>
      <ol className="flex flex-wrap gap-2 mb-3">{STEPS().map(([k, label], i) => <li key={k}><Badge color={k === 'backup' && u.backup_skipped ? 'gray' : u.status === 'done' || i < stepIdx ? 'green' : i === stepIdx ? (u.status === 'failed' ? 'red' : u.status === 'cancelled' ? 'yellow' : 'blue') : 'gray'}>{i + 1}. {label}{k === 'backup' && u.backup_skipped ? ` (${t('non faite')})` : ''}</Badge></li>)}</ol>
      {inBackup && <div className="mb-3 rounded-lg border border-line p-3">
        <div className="text-sm mb-2">{u.progress ? t('Sauvegarde en cours : {0} écrits, depuis {1}', fmtSize(u.progress.bytes), fmtDur(u.progress.seconds)) : t('Sauvegarde en cours…')}</div>
        <p className="text-xs text-slate-400 mb-2">{t('La sauvegarde est volontairement lente pour ne pas gêner les flux. Vous pouvez la passer, ou annuler la mise à jour : rien n\'est encore installé.')}</p>
        <div className="flex flex-wrap gap-2">
          <button className="btn-ghost" disabled={!!busy} onClick={() => ctl('skip-backup')}><SkipForward size={15} /> {t('Passer la sauvegarde')}</button>
          <button className="btn-ghost text-red-300" disabled={!!busy} onClick={() => ctl('cancel')}><XCircle size={15} /> {t('Annuler la mise à jour')}</button>
        </div>
      </div>}
      {u.error && <p className="text-sm text-red-400 mb-2">{u.error}</p>}
      {u.backup && <p className="text-xs text-slate-400 mb-2">{t('Sauvegarde de la base faite avant la mise à jour : {0} (page Sauvegardes)', u.backup)}</p>}
      {u.backup_skipped && u.status !== 'cancelled' && <p className="text-xs text-amber-300 mb-2">{t('Mise à jour lancée sans sauvegarde de la base.')}</p>}
      {(u.status === 'cancelled' || u.status === 'failed') && ['backup', 'launch', 'download', 'verify'].includes(u.step) && <p className="text-xs text-slate-400 mb-2">{t('Rien n\'a été installé : l\'ancienne version est toujours en place.')}</p>}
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
