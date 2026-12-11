// Assistant de première installation (plein écran, superadmin) : mot de passe → source des données → paramètres → e-mail → fin
import { t } from '../lib/i18n.js';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound, Database, Settings2, Mail, CheckCircle2, ArrowLeft, ArrowRight, Upload, Plug, RotateCcw, Sparkles, DatabaseZap, Check, AlertTriangle } from 'lucide-react';
import { get, post, getAccess } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Field, Input, Select, Toggle, Badge, Spinner } from '../components/ui.jsx';
import { THEMES, applyTheme } from '../lib/theme.js';

const STEPS = [
  { key: 'password', label: t('Bienvenue'), icon: KeyRound },
  { key: 'source', label: t('Données'), icon: Database },
  { key: 'settings', label: t('Paramètres'), icon: Settings2 },
  { key: 'smtp', label: t('E-mail'), icon: Mail },
  { key: 'finish', label: t('Terminé'), icon: CheckCircle2 },
];
const LANGS = [['fr', t('Français')], ['en', t('English')], ['es', t('Español')], ['it', t('Italiano')], ['de', t('Deutsch')], ['ar', 'العربية'], ['nl', t('Nederlands')]];
const IMPORT_OPTS = [['streams', t('Streams live')], ['vod', t('Films & séries')], ['bouquets', t('Bouquets')], ['users', t('Comptes revendeurs')], ['lines', t('Lines (M3U + MAC + Enigma2)')], ['packages', t('Packages')], ['epg', t('Sources EPG')]];
const TZ = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return [t('Europe/Paris'), 'UTC']; } })();

const Err = ({ children }) => (children ? <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{children}</div> : null);
const Ok = ({ children }) => (children ? <div className="text-sm text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2 flex items-center gap-2"><Check size={15} />{children}</div> : null);
const upload = async (file) => { const fd = new FormData(); fd.append('file', file); const res = await fetch('/api/setup/source/inspect', { method: 'POST', headers: { Authorization: 'Bearer ' + getAccess() }, body: fd }); const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || t('Erreur {0}', res.status)); return d; };

export default function Setup() {
  const nav = useNavigate();
  const { refreshMe, user } = useAuth();
  const [status, setStatus] = useState(null);
  const [step, setStep] = useState(0);
  const [done, setDone] = useState({}); // étapes validées → récapitulatif
  const [err, setErr] = useState('');

  useEffect(() => {
    get('/setup/status').then((s) => {
      setStatus(s);
      if (s.restore_ticket) { setStep(1); return; } // restauration en cours : droit à l'étape qui affiche sa progression
      if (s.setup_done && !s.must_change_password) { nav('/', { replace: true }); return; }
      if (!s.must_change_password) { setDone((d) => ({ ...d, password: t('Mot de passe déjà défini') })); setStep(1); }
    }).catch((e) => setErr(e.message));
  }, []);

  const finish = async () => { setErr(''); try { await post('/setup/finish', {}); await refreshMe(); nav('/', { replace: true }); } catch (e) { setErr(e.message); } };
  const next = () => { setErr(''); setStep((s) => Math.min(s + 1, STEPS.length - 1)); };
  const prev = () => { setErr(''); setStep((s) => Math.max(s - 1, 0)); };

  if (!status) return <div className="min-h-screen flex items-center justify-center"><Spinner />{err && <span className="ml-3 text-sm text-red-400">{err}</span>}</div>;
  const Cur = [StepPassword, StepSource, StepSettings, StepSmtp, StepFinish][step];

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,rgba(99,102,241,.15),transparent_60%)] px-4 py-6 sm:py-10">
      <div className="max-w-3xl mx-auto">
        <div className="text-center mb-6">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-accent flex items-center justify-center text-white text-xl font-bold shadow-lg shadow-accent/30">▶</div>
          <h1 className="mt-3 text-xl font-semibold">{t('Première installation')}</h1>
          <p className="text-sm text-slate-400">{t('Quelques étapes pour mettre votre panel en route')}</p>
        </div>
        {/* Barre de progression */}
        <div className="mb-6">
          <div className="flex items-center justify-between gap-1">
            {STEPS.map((s, i) => { const Icon = s.icon; const state = i < step ? 'done' : i === step ? 'cur' : 'todo'; return (
              <div key={s.key} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs ${state === 'done' ? 'bg-emerald-500 text-white' : state === 'cur' ? 'bg-accent text-white shadow-lg shadow-accent/30' : 'bg-bg-4 text-slate-500'}`}>{state === 'done' ? <Check size={15} /> : <Icon size={15} />}</div>
                <div className={`text-[11px] truncate ${state === 'cur' ? 'text-slate-200 font-medium' : 'text-slate-500'}`}>{s.label}</div>
              </div>); })}
          </div>
          <div className="h-1.5 rounded-full bg-bg-4 mt-3 overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${(step / (STEPS.length - 1)) * 100}%` }} /></div>
        </div>
        <div className="card p-5 sm:p-8 space-y-5">
          <Err>{err}</Err>
          <Cur status={status} setStatus={setStatus} user={user} next={next} prev={prev} finish={finish} setErr={setErr} done={done} setDone={setDone} nav={nav} refreshMe={refreshMe} />
        </div>
        <p className="text-center text-xs text-slate-500 mt-4">{t('Étape')} {step + 1} / {STEPS.length}</p>
      </div>
    </div>
  );
}

function Nav({ onPrev, onNext, nextLabel = t('Suivant'), nextDisabled, busy, extra }) {
  return <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-line">
    {onPrev && <button type="button" className="btn-secondary" onClick={onPrev} disabled={busy}><ArrowLeft size={15} />{t('Précédent')}</button>}
    <div className="flex-1" />
    {extra}
    {onNext && <button type="button" className="btn-primary" onClick={onNext} disabled={busy || nextDisabled}>{busy ? <Spinner /> : <ArrowRight size={15} />}{nextLabel}</button>}
  </div>;
}

// ---------------------------------------------------------------- 1. Mot de passe
function StepPassword({ user, next, setErr, setDone }) {
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e?.preventDefault(); setErr('');
    if (pw.length < 8) return setErr(t('Le mot de passe doit contenir au moins 8 caractères'));
    if (pw !== pw2) return setErr(t('Les deux mots de passe ne correspondent pas'));
    setBusy(true);
    try { await post('/setup/password', { new_password: pw, confirm: pw2 }); setDone((d) => ({ ...d, password: t('Nouveau mot de passe enregistré') })); next(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return <form onSubmit={submit} className="space-y-5">
    <div>
      <h2 className="text-lg font-semibold flex items-center gap-2"><Sparkles size={18} className="text-accent" />{t('Bienvenue sur votre panel')}</h2>
      <p className="text-sm text-slate-400 mt-1">{t('Vous êtes connecté avec le mot de passe temporaire généré à l\'installation. Choisissez maintenant un mot de passe personnel pour le compte')} <b>{user?.username}</b>.</p>
    </div>
    <div className="grid sm:grid-cols-2 gap-3">
      <Field label={t('Nouveau mot de passe')} hint={t('8 caractères minimum')}><Input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required /></Field>
      <Field label={t('Confirmation')}><Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" required /></Field>
    </div>
    <Nav onNext={submit} busy={busy} nextDisabled={!pw || !pw2} />
  </form>;
}

// ---------------------------------------------------------------- 2. Source des données
function StepSource({ next, prev, setErr, setDone, nav, refreshMe }) {
  const [mode, setMode] = useState(null); // 'restore' | 'import' | 'scratch'
  const [busy, setBusy] = useState(false);
  const [insp, setInsp] = useState(null); // résultat de l'upload (inspect)
  const [test, setTest] = useState(null); // résultat du test
  const [restore, setRestore] = useState(null); // statut de restauration
  const [importMode, setImportMode] = useState('dump'); // 'dump' | 'mysql'
  const [db, setDb] = useState({ host: '', port: 3306, user: 'root', password: '', database: 'xtream_iptvpro' });
  const [opts, setOpts] = useState({ streams: true, vod: true, bouquets: true, users: true, lines: true, packages: true, epg: true });
  const [job, setJob] = useState(null);
  const fileRef = useRef();

  const onFile = async (f) => {
    if (!f) return; setErr(''); setBusy(true); setTest(null); setInsp(null);
    try {
      const r = await upload(f); setInsp(r);
      if (r.kind === 'panel' && mode === 'import') setMode('restore');
      if (r.kind === 'mysql' && mode === 'restore') setMode('import');
      if (r.kind === 'unknown') setErr(r.error || t('Fichier non reconnu : ni sauvegarde NetCast, ni dump MySQL (XUI / XC_VM / Xtream)'));
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const runTest = async () => {
    setErr(''); setBusy(true); setTest(null);
    try {
      const body = mode === 'import' && importMode === 'mysql' ? { mysql: db } : { name: insp.name, kind: insp.kind };
      const r = await post('/setup/source/test', body); setTest(r);
      if (!r.ok) setErr((r.errors || [r.error]).filter(Boolean).join(' — ') || t('Le test a échoué'));
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  // 3.14.1 — suivi par ticket, sans session : la restauration remplace les comptes, l'ancienne session tombe en cours de route. Avant, la page
  // repartait à la connexion sans rien afficher, et un second essai répondait « déjà en cours ».
  const follow = (ticket) => {
    try { sessionStorage.setItem('restore_ticket', ticket); } catch {}
    setErr(''); setMode('restore'); setBusy(true); setRestore((r) => r || { state: 'running', log: [] });
    const poll = async () => {
      try {
        const st = await (await fetch(`/api/setup/restore-progress?ticket=${encodeURIComponent(ticket)}`)).json();
        if (!st.state) throw new Error('ticket'); // ticket refusé : on réessaie (Redis ou service en cours de redémarrage)
        setRestore(st);
        if (st.state === 'running' || (st.state === 'done' && !st.setup_done)) return setTimeout(poll, 2000); // le backend termine l'assistant juste après
        setBusy(false);
        if (st.state === 'done') { setDone((d) => ({ ...d, source: t('Sauvegarde {0} restaurée', st.file) })); setTimeout(() => window.location.assign('/'), 6000); }
        else { try { sessionStorage.removeItem('restore_ticket'); } catch {} setErr(st.error || t('La restauration a échoué')); }
      } catch { setTimeout(poll, 3000); }
    };
    poll();
  };
  // restauration déjà lancée (page rechargée, second onglet) : on s'y raccroche au lieu de reproposer l'envoi d'un fichier
  useEffect(() => {
    get('/setup/status').then((s) => { if (s.restore_ticket) follow(s.restore_ticket); }).catch(() => { let tk = null; try { tk = sessionStorage.getItem('restore_ticket'); } catch {} if (tk) follow(tk); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const runRestore = async () => {
    setErr(''); setBusy(true);
    try { follow((await post('/setup/source/restore', { name: insp.name })).ticket); }
    catch (e) { if (e.data?.running && e.data?.ticket) return follow(e.data.ticket); setErr(e.message || e.error); setBusy(false); }
  };
  const runImport = async () => {
    setErr(''); setBusy(true);
    try {
      const body = importMode === 'mysql' ? { mysql: db, options: opts } : { name: insp.name, options: opts };
      const r = await post('/setup/source/import', body);
      setJob({ id: r.job_id, status: 'running', stats: {} });
      const poll = async () => {
        try {
          const j = await get(`/setup/source/import/${r.job_id}`); setJob(j);
          if (j.status === 'running' || j.status === 'pending') return setTimeout(poll, 2000);
          setBusy(false);
          if (j.status === 'done') setDone((d) => ({ ...d, source: t('Import {0} #{1} terminé', j.stats?.dialect || 'XUI', j.id) }));
          else setErr((j.errors || [])[0] || t('L\'import a échoué'));
        } catch { setTimeout(poll, 3000); }
      };
      poll();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  const Card = ({ id, icon: Icon, title, desc }) => <button type="button" onClick={() => { setMode(id); setErr(''); setTest(null); }} className={`text-left rounded-xl border p-4 transition-colors ${mode === id ? 'border-accent bg-accent/10' : 'border-line hover:border-slate-500'}`}>
    <Icon size={20} className={mode === id ? 'text-accent' : 'text-slate-400'} />
    <div className="font-medium mt-2 text-sm">{title}</div>
    <div className="text-xs text-slate-400 mt-1">{desc}</div>
  </button>;
  const counts = (c) => c && <div className="flex flex-wrap gap-1.5">{Object.entries(c).filter(([k, v]) => v != null && typeof v !== 'object' && k !== 'dialect').map(([k, v]) => <Badge key={k} color="blue">{k} : {v}</Badge>)}</div>;
  const Uploader = () => <div className="rounded-xl border border-dashed border-line p-4 text-center">
    <input ref={fileRef} type="file" accept=".sql,.gz,.sql.gz" className="hidden" onChange={(e) => onFile(e.target.files[0])} />
    <button type="button" className="btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}><Upload size={15} />{insp ? t('Choisir un autre fichier') : t('Choisir le fichier (.sql ou .sql.gz)')}</button>
    {insp && <div className="mt-3 text-left text-sm space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs break-all">{insp.name}</span>
        {insp.kind === 'panel' && <Badge color="green">{t('Sauvegarde NetCast')}{insp.version ? ` · v${insp.version}` : ''}</Badge>}
        {insp.kind === 'mysql' && <Badge color="purple">{t('Dump MySQL (XUI / XC_VM / Xtream)')}</Badge>}
        {insp.kind === 'unknown' && <Badge color="red">{t('Non reconnu')}</Badge>}
        {insp.gz && <Badge>gzip</Badge>}
      </div>
      {insp.kind === 'panel' && counts(insp.counts)}
    </div>}
    {busy && !insp && <div className="mt-2"><Spinner /></div>}
  </div>;

  return <div className="space-y-5">
    <div>
      <h2 className="text-lg font-semibold">{t('D\'où viennent vos données ?')}</h2>
      <p className="text-sm text-slate-400 mt-1">{t('Restaurez une sauvegarde de ce panel, importez un panel concurrent, ou partez d\'une base vide.')}</p>
    </div>
    <div className="grid sm:grid-cols-3 gap-3">
      <Card id="restore" icon={RotateCcw} title={t('Restaurer une sauvegarde NetCast')} desc={t('Fichier .sql.gz créé par Système → Sauvegardes. Remplace tout : comptes, lines, streams, paramètres.')} />
      <Card id="import" icon={DatabaseZap} title={t('Importer depuis XUI / XC_VM / Xtream')} desc={t('Dump SQL (mysqldump) ou connexion MySQL directe : catégories, streams, VOD, bouquets, revendeurs, lines.')} />
      <Card id="scratch" icon={Sparkles} title={t('Partir de zéro')} desc={t('Base vide : vous ajouterez vos serveurs, streams et lines ensuite.')} />
    </div>

    {mode === 'restore' && <div className="space-y-3">
      {Uploader()}
      {insp?.kind === 'panel' && !restore && <>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" disabled={busy} onClick={runTest}><Plug size={15} />{t('Tester d\'abord (facultatif)')}</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={runRestore}><RotateCcw size={15} />{t('Restaurer')}</button>
        </div>
        {test && test.ok && <Ok>{t('Test réussi (')}{test.mode === 'tempdb' ? 'base temporaire' : t('transaction annulée')}, {((test.duration_ms || 0) / 1000).toFixed(1)} {t('s) — la restauration peut être lancée.')}</Ok>}
        {test && !test.ok && test.errors?.length > 0 && <details className="text-xs"><summary className="cursor-pointer text-red-400">{test.error_count || test.errors.length} {t('erreur(s)')}</summary><div className="mt-1 max-h-40 overflow-y-auto font-mono text-slate-400">{test.errors.map((e, i) => <div key={i}>{e}</div>)}</div></details>}
        <p className="text-xs text-slate-500 flex items-start gap-1"><AlertTriangle size={13} className="mt-0.5 shrink-0" />{t('La restauration remplace la base actuelle, y compris ce compte : après la restauration, connectez-vous avec les identifiants du panel sauvegardé. L\'assistant se termine automatiquement.')}</p>
      </>}
      {restore && <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm">{restore.state === 'running' ? <Spinner /> : restore.state === 'done' ? <Check size={16} className="text-emerald-400" /> : <AlertTriangle size={16} className="text-red-400" />}
          {restore.state === 'running' ? t('Restauration en cours… ({0})', restore.step || 'démarrage') : restore.state === 'done' ? t('Restauration terminée') : t('Restauration échouée')}</div>
        <div className="max-h-40 overflow-y-auto font-mono text-xs text-slate-400 bg-bg-4/50 rounded-lg p-2">{(restore.log || []).map((l, i) => <div key={i}>{l}</div>)}</div>
        {restore.state === 'running' && <p className="text-xs text-slate-500">{t('Vous pouvez laisser cette page ouverte ou la recharger : la restauration continue sur le serveur et la progression se réaffiche.')}</p>}
        {restore.state === 'done' && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm space-y-2"><p>{t('Les comptes sont maintenant ceux de la sauvegarde : connectez-vous avec vos identifiants de l\'ancien panel.')}</p><button type="button" className="btn-primary" onClick={() => window.location.assign('/')}>{t('Ouvrir le panel')}</button></div>}
      </div>}
    </div>}

    {mode === 'import' && <div className="space-y-3">
      <div className="flex gap-2 text-sm">
        <button type="button" className={`btn-sm ${importMode === 'dump' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setImportMode('dump'); setTest(null); }}>{t('Dump SQL (fichier)')}</button>
        <button type="button" className={`btn-sm ${importMode === 'mysql' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setImportMode('mysql'); setTest(null); }}>{t('Connexion MySQL directe')}</button>
      </div>
      {importMode === 'dump' && <>
        <p className="text-xs text-slate-500">{t('Sur l\'ancien serveur :')} <code>mysqldump -u root -p xtream_iptvpro | gzip &gt; xui.sql.gz</code> {t('(XUI.one / Xtream) ou')} <code>mysqldump -u root -p xc_vm | gzip &gt; xcvm.sql.gz</code> (XC_VM).</p>
        {Uploader()}
      </>}
      {importMode === 'mysql' && <div className="grid sm:grid-cols-3 gap-3">
        <Field label={t('Hôte MySQL')} className="sm:col-span-2"><Input value={db.host} onChange={(e) => setDb({ ...db, host: e.target.value })} placeholder="1.2.3.4" /></Field>
        <Field label={t('Port')}><Input type="number" value={db.port} onChange={(e) => setDb({ ...db, port: Number(e.target.value) })} /></Field>
        <Field label={t('Utilisateur')}><Input value={db.user} onChange={(e) => setDb({ ...db, user: e.target.value })} /></Field>
        <Field label={t('Mot de passe')}><Input type="password" value={db.password} onChange={(e) => setDb({ ...db, password: e.target.value })} /></Field>
        <Field label={t('Base')}><Input value={db.database} onChange={(e) => setDb({ ...db, database: e.target.value })} /></Field>
      </div>}
      {(importMode === 'mysql' || insp?.kind === 'mysql') && !job && <>
        <div className="flex flex-wrap gap-4">{IMPORT_OPTS.map(([k, l]) => <Toggle key={k} checked={!!opts[k]} onChange={(v) => setOpts({ ...opts, [k]: v })} label={l} />)}</div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" disabled={busy || (importMode === 'mysql' ? !db.host : !insp)} onClick={runTest}><Plug size={15} />{importMode === 'mysql' ? t('Tester la connexion') : t('Tester le dump')}</button>
          <button type="button" className="btn-primary" disabled={busy || (importMode === 'mysql' ? !db.host : !insp)} onClick={runImport}><DatabaseZap size={15} />{t('Importer')}</button>
        </div>
        {test?.ok && <div className="space-y-2"><Ok>{test.mode === 'direct' ? t('Connexion réussie') : t('Dump analysé')} {t('— dialecte :')} {test.counts?.dialect || '?'}</Ok>{counts(test.counts)}{test.counts?.streams_by_type && <div className="flex flex-wrap gap-1.5">{Object.entries(test.counts.streams_by_type).map(([t, n]) => <Badge key={t} color="green">{t} : {n}</Badge>)}</div>}</div>}
        <p className="text-xs text-slate-500">{t('Les mots de passe des comptes revendeurs ne sont pas migrables : un mot de passe temporaire est inscrit dans les notes de chaque compte. Les lines conservent leurs identifiants.')}</p>
      </>}
      {job && <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm">{job.status === 'running' || job.status === 'pending' ? <Spinner /> : job.status === 'done' ? <Check size={16} className="text-emerald-400" /> : <AlertTriangle size={16} className="text-red-400" />}
          {t('Import #')}{job.id} : {job.status === 'done' ? t('terminé') : job.status === 'error' ? t('échoué') : t('en cours…')}</div>
        <div className="text-xs text-slate-400 font-mono break-all">{Object.entries(job.stats || {}).filter(([k]) => !['read', 'map_sizes', 'streams_by_type'].includes(k)).map(([k, v]) => `${k}: ${v}`).join(' · ') || '…'}</div>
        {job.errors?.length > 0 && <details className="text-xs"><summary className="cursor-pointer text-red-400">{job.errors.length} {t('erreur(s)')}</summary><div className="mt-1 max-h-40 overflow-y-auto font-mono text-slate-400">{job.errors.map((e, i) => <div key={i}>{e}</div>)}</div></details>}
      </div>}
    </div>}

    <Nav onPrev={prev} onNext={mode === 'restore' ? null : () => { if (mode === 'scratch') setDone((d) => ({ ...d, source: t('Base vide (départ de zéro)') })); next(); }} busy={busy && mode !== 'restore'} nextDisabled={!mode || (mode === 'import' && (!job || job.status === 'running'))} nextLabel={mode === 'import' && !job ? t('Passer (sans importer)') : t('Suivant')} />
  </div>;
}

// ---------------------------------------------------------------- 3. Paramètres principaux
function StepSettings({ status, setStatus, next, prev, setErr, setDone }) {
  const [f, setF] = useState({ panel_name: status.panel_name || 'NetCast', timezone: status.timezone || t('Europe/Paris'), panel_language: status.panel_language || 'fr', tmdb_api_key: status.tmdb_api_key || '', panel_theme: status.panel_theme || 'clair' });
  const [busy, setBusy] = useState(false); const [tmdb, setTmdb] = useState(null);
  const testTmdb = async () => { setErr(''); setTmdb(null); setBusy(true); try { await post('/setup/settings/test-tmdb', { tmdb_api_key: f.tmdb_api_key }); setTmdb(true); } catch (e) { setTmdb(false); setErr(e.message); } finally { setBusy(false); } };
  const save = async () => {
    setErr(''); if (!f.panel_name.trim()) return setErr(t('Le nom du panel est requis'));
    setBusy(true);
    try { await post('/setup/settings', f); setStatus({ ...status, ...f }); applyTheme(f.panel_theme); document.title = f.panel_name; setDone((d) => ({ ...d, settings: `${f.panel_name} · ${f.timezone} · ${LANGS.find(([k]) => k === f.panel_language)?.[1] || f.panel_language}${f.tmdb_api_key ? ' · TMDB' : ''}` })); next(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold">{t('Paramètres principaux')}</h2><p className="text-sm text-slate-400 mt-1">{t('Modifiables plus tard dans Paramètres.')}</p></div>
    <div className="grid sm:grid-cols-2 gap-3">
      <Field label={t('Nom du panel')}><Input value={f.panel_name} onChange={(e) => setF({ ...f, panel_name: e.target.value })} /></Field>
      <Field label={t('Fuseau horaire')}><Select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} options={TZ.includes(f.timezone) ? TZ : [f.timezone, ...TZ]} /></Field>
      <Field label={t('Langue du panel')}><Select value={f.panel_language} onChange={(e) => setF({ ...f, panel_language: e.target.value })} options={LANGS.map(([value, label]) => ({ value, label }))} /></Field>
      <Field label={t('Thème par défaut')}><Select value={f.panel_theme} onChange={(e) => { setF({ ...f, panel_theme: e.target.value }); applyTheme(e.target.value); }} options={THEMES.map(([value, label]) => ({ value, label }))} /></Field>
      <Field label={t('Clé API TMDB')} className="sm:col-span-2" hint={t('Facultatif : enrichit films et séries (affiches, résumés). Clé gratuite sur themoviedb.org → Paramètres → API.')}>
        <div className="flex gap-2"><Input value={f.tmdb_api_key} onChange={(e) => { setF({ ...f, tmdb_api_key: e.target.value }); setTmdb(null); }} placeholder={t('clé v3')} className="font-mono" /><button type="button" className="btn-secondary shrink-0" disabled={busy || !f.tmdb_api_key} onClick={testTmdb}><Plug size={15} />{t('Tester')}</button></div>
        {tmdb === true && <div className="mt-2"><Ok>{t('Clé TMDB valide')}</Ok></div>}
      </Field>
    </div>
    <Nav onPrev={prev} onNext={save} busy={busy} />
  </div>;
}

// ---------------------------------------------------------------- 4. E-mail (SMTP)
function StepSmtp({ status, next, prev, setErr, setDone, user }) {
  const [f, setF] = useState({ host: status.smtp?.host || '', port: status.smtp?.port || 587, user: status.smtp?.user || '', password: '', from: status.smtp?.from || '', secure: !!status.smtp?.secure });
  const [to, setTo] = useState(user?.email || ''); const [busy, setBusy] = useState(false); const [ok, setOk] = useState(false);
  const test = async () => { setErr(''); setOk(false); if (!to) return setErr(t('Indiquez une adresse de destination pour le test')); setBusy(true); try { await post('/setup/settings/test-smtp', { smtp: f, to }); setOk(true); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const save = async () => { setErr(''); setBusy(true); try { await post('/setup/settings', { smtp: f }); setDone((d) => ({ ...d, smtp: f.host ? `SMTP ${f.host}:${f.port}` : t('Non configuré') })); next(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const skip = () => { setDone((d) => ({ ...d, smtp: t('Ignoré (à configurer plus tard)') })); next(); };
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold">{t('Envoi d\'e-mails (SMTP)')}</h2><p className="text-sm text-slate-400 mt-1">{t('Utilisé pour les rappels d\'expiration et les bilans envoyés à vos clients. Étape facultative.')}</p></div>
    <div className="grid sm:grid-cols-3 gap-3">
      <Field label={t('Hôte SMTP')} className="sm:col-span-2"><Input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} placeholder="smtp.exemple.com" /></Field>
      <Field label={t('Port')}><Input type="number" value={f.port} onChange={(e) => setF({ ...f, port: Number(e.target.value) })} /></Field>
      <Field label={t('Utilisateur')}><Input value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} /></Field>
      <Field label={t('Mot de passe')}><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder={status.smtp_password_set ? t('(inchangé)') : ''} /></Field>
      <Field label={t('Expéditeur')}><Input value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} placeholder="panel@exemple.com" /></Field>
      <div className="sm:col-span-3"><Toggle checked={f.secure} onChange={(v) => setF({ ...f, secure: v })} label={t('TLS implicite (port 465) — sinon STARTTLS')} /></div>
      <Field label={t('Envoyer un e-mail de test à')} className="sm:col-span-2"><div className="flex gap-2"><Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="vous@exemple.com" /><button type="button" className="btn-secondary shrink-0" disabled={busy || !f.host || !f.from} onClick={test}><Mail size={15} />{t('Tester')}</button></div></Field>
    </div>
    {ok && <Ok>{t('E-mail de test envoyé')}</Ok>}
    <Nav onPrev={prev} onNext={save} busy={busy} nextDisabled={!f.host} extra={<button type="button" className="btn-secondary" onClick={skip} disabled={busy}>{t('Passer')}</button>} />
  </div>;
}

// ---------------------------------------------------------------- 5. Fin
function StepFinish({ done, prev, finish }) {
  const [busy, setBusy] = useState(false);
  const rows = [[t('Mot de passe'), done.password], [t('Données'), done.source || t('Base vide')], [t('Paramètres'), done.settings], [t('E-mail'), done.smtp]];
  return <div className="space-y-5">
    <div className="text-center">
      <CheckCircle2 size={40} className="mx-auto text-emerald-400" />
      <h2 className="text-lg font-semibold mt-2">{t('Tout est prêt')}</h2>
      <p className="text-sm text-slate-400 mt-1">{t('Récapitulatif de la configuration :')}</p>
    </div>
    <div className="divide-y divide-line/60 rounded-xl border border-line text-sm">
      {rows.map(([k, v]) => <div key={k} className="flex items-center gap-3 px-4 py-2.5"><span className="text-slate-400 w-28 shrink-0">{k}</span><span className="flex items-center gap-2 min-w-0"><Check size={14} className="text-emerald-400 shrink-0" /><span className="truncate">{v || '—'}</span></span></div>)}
    </div>
    <p className="text-xs text-slate-500 text-center">{t('Prochaines étapes conseillées : ajouter vos serveurs (Serveurs), vos chaînes (Streams) puis vos lines. Pensez au HTTPS (certbot).')}</p>
    <Nav onPrev={prev} onNext={async () => { setBusy(true); await finish(); setBusy(false); }} busy={busy} nextLabel={t('Ouvrir le panel')} />
  </div>;
}
