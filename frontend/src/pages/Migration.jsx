// Import d'une base XUI.one / XC_VM / Xtream Codes : connexion MySQL directe ou dump SQL
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { DatabaseZap, Plug, Upload, RefreshCw, Mail, Eye } from 'lucide-react';
import { api, get, post, fmtDate } from '../lib/api.js';
import { Field, Input, Toggle, Badge, StatusBadge, PageHeader, Tabs, useToast, Empty } from '../components/ui.jsx';

const OPTS = [['streams', t('Streams live')], ['vod', t('Films & séries')], ['bouquets', t('Bouquets')], ['users', t('Comptes revendeurs')], ['lines', t('Lines (M3U + MAC + Enigma2)')], ['packages', t('Packages')], ['epg', t('Sources EPG')], ['catchup', t('Reprendre le catch-up (tv_archive) — enregistre sur disque !')]];

export default function Migration() {
  const [tab, setTab] = useState('mysql');
  const [db, setDb] = useState({ host: '', port: 3306, user: 'root', password: '', database: 'xtream_iptvpro' });
  const [opts, setOpts] = useState({ streams: true, vod: true, bouquets: true, users: true, lines: true, packages: true, epg: true, catchup: false, direct_source_vod: false, keep_ids: true });
  const [counts, setCounts] = useState(null); const [file, setFile] = useState(null); const [jobs, setJobs] = useState([]); const [busy, setBusy] = useState(false);
  const toast = useToast();
  const loadJobs = () => get('/migration/jobs').then(setJobs).catch(() => {});
  useEffect(() => { loadJobs(); const t = setInterval(loadJobs, 5000); return () => clearInterval(t); }, []);
  const test = async () => { setBusy(true); try { const r = await post('/migration/test-mysql', db); setCounts(r.counts); toast.success(t('Connexion OK')); } catch (e) { setCounts(null); toast.error(e); } finally { setBusy(false); } };
  const runMysql = async () => { setBusy(true); try { const j = await post('/migration/xui/mysql', { ...db, options: opts }); toast.success(t('Import #{0} lancé', j.id)); loadJobs(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const [mailFile, setMailFile] = useState(null); const [mailOverwrite, setMailOverwrite] = useState(false); const [mailRes, setMailRes] = useState(null);
  const runEmails = async (dryRun) => {
    if (!mailFile) return toast.error(t('Choisissez un fichier .sql'));
    setBusy(true);
    try {
      const fd = new FormData(); fd.append('overwrite', mailOverwrite ? 'true' : 'false'); fd.append('dry_run', dryRun ? 'true' : 'false'); fd.append('file', mailFile);
      const r = await api('/migration/emails', { method: 'POST', body: fd }); setMailRes(r);
      if (dryRun) toast.success(t('Aperçu : {0} e-mail(s) trouvé(s), {1} line(s) correspondante(s)', r.found, r.matched)); else toast.success(t('{0} line(s) mise(s) à jour', r.updated));
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const runSql = async () => { if (!file) return toast.error(t('Choisissez un fichier .sql')); setBusy(true); try { const fd = new FormData(); fd.append('options', JSON.stringify(opts)); fd.append('file', file); const j = await api('/migration/xui/sql', { method: 'POST', body: fd }); toast.success(t('Import #{0} lancé', j.id)); loadJobs(); } catch (e) { toast.error(e); } finally { setBusy(false); } };

  return <div>
    <PageHeader title={t('Import depuis XUI / XC_VM / Xtream')} sub={t('Migrez votre base Xtream Codes v2 / XUI.one / XC_VM : catégories, streams, films, séries, bouquets, revendeurs, lines, MAC, EPG')} />
    <div className="grid lg:grid-cols-5 gap-4">
      <div className="card p-4 lg:col-span-3 space-y-4">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'mysql', label: t('Connexion MySQL directe') }, { value: 'sql', label: t('Fichier dump .sql') }]} />
        {tab === 'mysql' && <>
          <p className="text-xs text-slate-500">{t('Depuis le serveur XUI :')} <code>mysql -e "CREATE USER 'migr'@'%' IDENTIFIED BY 'xxx'; GRANT SELECT ON xtream_iptvpro.* TO 'migr'@'%';"</code> {t('et ouvrez le port 3306 à l\'IP de ce panel (ou utilisez un tunnel SSH).')}</p>
          <div className="grid sm:grid-cols-3 gap-3">
            <Field label={t('Hôte MySQL')} className="sm:col-span-2"><Input value={db.host} onChange={(e) => setDb({ ...db, host: e.target.value })} placeholder="1.2.3.4" /></Field>
            <Field label={t('Port')}><Input type="number" value={db.port} onChange={(e) => setDb({ ...db, port: Number(e.target.value) })} /></Field>
            <Field label={t('Utilisateur')}><Input value={db.user} onChange={(e) => setDb({ ...db, user: e.target.value })} /></Field>
            <Field label={t('Mot de passe')}><Input type="password" value={db.password} onChange={(e) => setDb({ ...db, password: e.target.value })} /></Field>
            <Field label={t('Base')}><Input value={db.database} onChange={(e) => setDb({ ...db, database: e.target.value })} /></Field>
          </div>
          <div className="flex gap-2"><button className="btn-secondary" disabled={busy} onClick={test}><Plug size={15} />{t('Tester la connexion')}</button><button className="btn-primary" disabled={busy || !counts} onClick={runMysql}><DatabaseZap size={15} />{t('Lancer l\'import')}</button></div>
          {counts && <div className="space-y-2 text-xs">
            <div className="flex flex-wrap gap-2 items-center"><Badge color="purple">{t('Dialecte :')} {counts.dialect}</Badge>{Object.entries(counts).filter(([t, n]) => t !== 'dialect' && t !== 'streams_by_type' && n != null && n > 0).map(([t, n]) => <Badge key={t} color="blue">{t} : {n}</Badge>)}</div>
            {counts.streams_by_type && <div className="flex flex-wrap gap-2 items-center"><span className="text-slate-400">{t('Table')} <code>streams</code> par type :</span>{Object.entries(counts.streams_by_type).map(([t, n]) => <Badge key={t} color="green">{t} : {n}</Badge>)}</div>}
            <div className="text-slate-500">{t('Tables absentes (normal selon le dialecte) :')} {Object.entries(counts).filter(([, n]) => n == null).map(([t]) => t).join(', ') || 'aucune'}</div>
          </div>}
        </>}
        {tab === 'sql' && <>
          <p className="text-xs text-slate-500">{t('Sur le serveur :')} <code>mysqldump -u root -p xtream_iptvpro &gt; xui.sql</code> {t('(XUI.one) ou')} <code>mysqldump -u root -p xc_vm &gt; xcvm.sql</code> {t('(XC_VM) — le dump complet est accepté, seules les tables utiles sont lues (catégories, streams par type, séries, épisodes, bouquets, lines, MAG, Enigma2, comptes, packages, EPG) puis envoyez le fichier ici (jusqu\'à 200 Mo).')}</p>
          <input type="file" accept=".sql,.gz,.txt" className="text-sm" onChange={(e) => setFile(e.target.files[0] || null)} />
          <div><button className="btn-primary" disabled={busy || !file} onClick={runSql}><Upload size={15} />{t('Importer le dump')}</button></div>
        </>}
        <div className="border-t border-line pt-3">
          <div className="label mb-2">{t('Éléments à importer')}</div>
          <div className="flex flex-wrap gap-4">{OPTS.map(([k, l]) => <Toggle key={k} checked={!!opts[k]} onChange={(v) => setOpts({ ...opts, [k]: v })} label={l} />)}</div>
          <div className="mt-3"><Toggle checked={!!opts.direct_source_vod} onChange={(v) => setOpts({ ...opts, direct_source_vod: v })} label={t('Mettre tous les films / épisodes importés en direct source')} /></div>
          <div className="mt-3"><Toggle checked={!!opts.keep_ids} onChange={(v) => setOpts({ ...opts, keep_ids: v })} label={t('Conserver les IDs d\'origine (catégories, streams, films, séries, épisodes, bouquets, lines)')} /></div>
          <p className="text-xs text-slate-500 mt-1">{t('Recommandé : les applications, favoris et EPG des clients gardent leurs repères. Un ID déjà utilisé sur ce panel est réattribué ; les IDs des lines ne sont conservés que si la table est vide.')}</p>
          <p className="text-xs text-slate-500 mt-3">{t('Les mots de passe des comptes revendeurs ne sont pas migrables (hachage différent) : un mot de passe temporaire est généré et inscrit dans les notes de chaque compte. Les lines conservent leur username / mot de passe. Relancer l\'import met à jour les éléments existants (même nom) sans les dupliquer.')}</p>
        </div>
      </div>
      <div className="card p-4 lg:col-span-3 space-y-3">
        <h3 className="font-medium flex items-center gap-2"><Mail size={16} />{t('Importer les e-mails des lines depuis un dump')}</h3>
        <p className="text-xs text-slate-500">{t('Retrouve les adresses e-mail des clients dans un dump SQL XUI / XC_VM (table des lines, colonnes email / contact / notes, ou toute table contenant un username et un e-mail) et les enregistre sur les lines existantes de ce panel (même username). Seules les lines sans e-mail sont renseignées, sauf si vous cochez « écraser ».')}</p>
        <div className="flex flex-wrap items-center gap-4">
          <input type="file" accept=".sql,.gz,.txt" className="text-sm" onChange={(e) => { setMailFile(e.target.files[0] || null); setMailRes(null); }} />
          <Toggle checked={mailOverwrite} onChange={setMailOverwrite} label={t('Écraser les e-mails existants')} />
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" disabled={busy || !mailFile} onClick={() => runEmails(true)}><Eye size={15} />{t('Aperçu')}</button>
          <button className="btn-primary" disabled={busy || !mailFile} onClick={() => runEmails(false)}><Mail size={15} />{t('Importer')}</button>
        </div>
        {mailRes && <div className="text-xs space-y-2">
          <div className="flex flex-wrap gap-2 items-center">
            {mailRes.dry_run && <Badge color="purple">{t('Aperçu (rien n\'a été écrit)')}</Badge>}
            <Badge color="blue">{t('E-mails trouvés : {0}', mailRes.found)}</Badge>
            <Badge color="green">{t('Lines correspondantes : {0}', mailRes.matched)}</Badge>
            <Badge color={mailRes.dry_run ? 'gray' : 'green'}>{t('Mises à jour : {0}', mailRes.updated)}</Badge>
            {Object.entries(mailRes.by_table || {}).map(([tb, n]) => <Badge key={tb} color="gray">{tb} : {n}</Badge>)}
          </div>
          {mailRes.sample?.length > 0 && <div className="font-mono text-slate-400 break-all">{mailRes.sample.map((x) => `${x.username} → ${x.email}`).join(' · ')}{mailRes.found > mailRes.sample.length ? ' …' : ''}</div>}
          {mailRes.unmatched?.length > 0 && <details><summary className="cursor-pointer text-amber-500">{t('{0} username(s) du dump sans line sur ce panel', mailRes.unmatched.length)}{mailRes.found - mailRes.matched > mailRes.unmatched.length ? ` (${t('50 premiers')})` : ''}</summary><div className="mt-1 font-mono text-slate-400 break-all">{mailRes.unmatched.join(', ')}</div></details>}
        </div>}
      </div>
      <div className="card lg:col-span-2">
        <div className="px-4 py-3 border-b border-line flex items-center justify-between"><h3 className="font-medium">{t('Imports')}</h3><button className="btn-icon" onClick={loadJobs}><RefreshCw size={15} /></button></div>
        <div className="divide-y divide-line/60 max-h-[70vh] overflow-y-auto">
          {jobs.map((j) => <div key={j.id} className="px-4 py-3 text-sm">
            <div className="flex items-center gap-2"><span className="font-medium">#{j.id} {j.source}</span><StatusBadge status={j.status === 'running' ? 'starting' : j.status === 'done' ? 'done' : 'error'} /><span className="text-xs text-slate-500 ml-auto">{fmtDate(j.created_at)}</span></div>
            <div className="text-xs text-slate-400 mt-1 font-mono break-all">{Object.entries(j.stats || {}).filter(([k]) => k !== 'read' && k !== 'map_sizes').map(([k, v]) => `${k}: ${v}`).join(' · ') || '…'}</div>
            {j.stats?.read && <div className="text-[11px] text-slate-500 mt-1">lu : {Object.entries(j.stats.read).map(([t, n]) => `${t} ${n}`).join(', ')}</div>}
            {j.errors?.length > 0 && <details className="mt-1 text-xs"><summary className="cursor-pointer text-red-400">{j.errors.length} {t('erreur(s)')}</summary><div className="mt-1 max-h-40 overflow-y-auto font-mono text-slate-400">{j.errors.map((e, i) => <div key={i}>{e}</div>)}</div></details>}
          </div>)}
          {!jobs.length && <Empty text={t('Aucun import')} />}
        </div>
      </div>
    </div>
  </div>;
}
