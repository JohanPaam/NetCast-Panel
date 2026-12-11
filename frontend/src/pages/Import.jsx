import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { FolderSearch, Upload, Play, RefreshCw, Globe } from 'lucide-react';
import { get, post, fmtDate } from '../lib/api.js';
import { Field, Input, Textarea, Select, Toggle, Badge, StatusBadge, PageHeader, useToast, Tabs } from '../components/ui.jsx';
import SeriesPicker from '../components/SeriesPicker.jsx';

export default function Import() {
  const [src, setSrc] = useState('url');
  const [f, setF] = useState({ target: 'series', path: '', url: '', urls: '', content: '', category: '', tmdb: true, on_demand: true, direct_source: true, category_from_group: true });
  const [scan, setScan] = useState(null); const [jobs, setJobs] = useState([]); const [busy, setBusy] = useState(false);
  const [force, setForce] = useState(false); const [fe, setFe] = useState({ series_id: '', series_name: '', tmdb_id: '', series_label: '', season: 1, start_number: 1, numbering: 'detect' });
  const toast = useToast();
  const loadJobs = () => get('/import/jobs').then(setJobs).catch(() => {});
  useEffect(() => { loadJobs(); const t = setInterval(loadJobs, 5000); return () => clearInterval(t); }, []);
  const doScan = async () => { try { setScan(src === 'url' ? await post('/import/scan-url', { urls: f.urls }) : await post('/import/scan', { path: f.path })); } catch (e) { toast.error(e); } };
  const onFile = async (e) => { const file = e.target.files[0]; if (file) setF({ ...f, content: await file.text() }); };
  const run = async () => {
    setBusy(true);
    try { const r = await post('/import/run', { source: src, ...f, force_episodes: f.target === 'series' && force ? fe : null }); toast.success(t('Import #{0} lancé : {1} éléments', r.job.id, r.count)); loadJobs(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <div>
      <PageHeader title={t('Import massif')} sub={t('Ajoutez des centaines de films, épisodes ou chaînes en une fois, avec matching TMDB automatique')} />
      <div className="grid lg:grid-cols-5 gap-4">
        <div className="card p-4 lg:col-span-3 space-y-4">
          <Tabs value={src} onChange={setSrc} tabs={[{ value: 'url', label: t('Scanner des pages web') }, { value: 'folder', label: t('Scanner un dossier') }, { value: 'm3u', label: t('Playlist M3U') }, { value: 'csv', label: t('Fichier CSV') }]} />
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label={t('Type de contenu')}><Select value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} options={[{ value: 'movie', label: t('Films') }, { value: 'series', label: t('Séries (épisodes SxxEyy)') }, { value: 'live', label: t('Chaînes live') }]} /></Field>
            <Field label={t('Catégorie forcée')} hint={f.target === 'series' ? t('Vide = catégorie de la série existante, sinon groupe (si activé) ou « Séries »') : t('Vide = groupe (group-title / dossier parent) si activé, sinon « Films »')}><Input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field>
          </div>
          {src === 'url' && <>
            <Field label={t('URLs des pages / dossiers web (une par ligne)')} hint={t('Listings Apache/Nginx ou pages HTML contenant des liens vers des fichiers vidéo. Les sous-dossiers sont suivis (3 niveaux). Les fichiers « Série S01E02 » sont reconnus comme épisodes ; sans nom de série dans le fichier (S01.E01.mkv), la série est le dossier au-dessus du dossier de saison. Une série déjà présente est réutilisée.')}><div className="flex gap-2"><Textarea rows={4} value={f.urls} onChange={(e) => setF({ ...f, urls: e.target.value })} placeholder={'https://serveur1.example.com/series/Ma%20Serie/\nhttps://serveur2.example.com/series/'} className="!font-mono" /><button className="btn-secondary self-start" onClick={doScan}><Globe size={15} />{t('Scanner')}</button></div></Field>
            {scan && <div className="bg-bg-3 rounded-lg p-3 text-sm">
              <div className="flex gap-4 mb-2"><Badge color="blue">{scan.count} fichiers</Badge><Badge color="purple">{scan.episodes} {t('épisodes détectés')}</Badge><Badge>{scan.count - scan.episodes} films</Badge></div>
              <div className="max-h-48 overflow-y-auto text-xs font-mono space-y-0.5">{scan.items.slice(0, 200).map((i) => <div key={i.url} className="truncate"><span className={i.isEpisode ? 'text-violet-400' : 'text-slate-400'}>{i.isEpisode ? `${i.series || '?'} S${i.season}E${i.episode}` : 'FILM'}</span> {i.url}</div>)}</div>
            </div>}
          </>}
          {src === 'folder' && <>
            <Field label={t('Dossier sur le serveur')} hint={t('Récursif (6 niveaux). Les fichiers nommés « Série S01E02 » sont reconnus comme épisodes.')}><div className="flex gap-2"><Input value={f.path} onChange={(e) => setF({ ...f, path: e.target.value })} placeholder="/media/films" /><button className="btn-secondary" onClick={doScan}><FolderSearch size={15} />{t('Scanner')}</button></div></Field>
            {scan && <div className="bg-bg-3 rounded-lg p-3 text-sm">
              <div className="flex gap-4 mb-2"><Badge color="blue">{scan.count} fichiers</Badge><Badge color="purple">{scan.episodes} {t('épisodes détectés')}</Badge><Badge>{scan.count - scan.episodes} films</Badge></div>
              <div className="max-h-48 overflow-y-auto text-xs font-mono space-y-0.5">{scan.items.slice(0, 200).map((i) => <div key={i.path} className="truncate"><span className={i.isEpisode ? 'text-violet-400' : 'text-slate-400'}>{i.isEpisode ? `${i.series || '?'} S${i.season}E${i.episode}` : 'FILM'}</span> {i.path}</div>)}</div>
            </div>}
          </>}
          {src === 'm3u' && <>
            <Field label="URL"><Input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="http://…/vod.m3u" /></Field>
            <Field label="ou fichier / contenu"><input type="file" accept=".m3u,.m3u8,.txt" onChange={onFile} className="text-sm mb-2" /><Textarea rows={6} value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} /></Field>
          </>}
          {src === 'csv' && <Field label="CSV" hint={t('Colonnes : name,url,category,logo,tvg_id,season,episode,series (séparateur , ; ou tab)')}><input type="file" accept=".csv,.txt" onChange={onFile} className="text-sm mb-2" /><Textarea rows={6} value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} placeholder={t('name;url;category\nAvatar (2009);/media/films/avatar.mkv;Science-Fiction')} /></Field>}
          {f.target === 'series' && <div className="rounded-lg border border-line p-3 space-y-3">
            <Toggle checked={force} onChange={setForce} label={t('Forcer : traiter TOUS les fichiers comme des épisodes d\'une série choisie (quand le format SxxEyy n\'est pas reconnu)')} />
            {force && <div className="grid sm:grid-cols-4 gap-3">
              <Field className="sm:col-span-2" label={t('Série')} hint={t('Existante, TMDB ou nouveau nom')}><SeriesPicker value={fe} onChange={(v) => setFe({ ...fe, ...v })} /></Field>
              <Field label={t('Saison')}><Input type="number" min="0" value={fe.season} onChange={(e) => setFe({ ...fe, season: Number(e.target.value) })} /></Field>
              <Field label={t('Numérotation')}><Select value={fe.numbering} onChange={(e) => setFe({ ...fe, numbering: e.target.value })} options={[{ value: 'detect', label: t('Numéro lu dans le nom, sinon compteur') }, { value: 'sequential', label: t('Compteur dans l\'ordre des fichiers') }]} /></Field>
              <Field label={t('Premier numéro (compteur)')}><Input type="number" min="1" value={fe.start_number} onChange={(e) => setFe({ ...fe, start_number: Number(e.target.value) })} /></Field>
              <p className="sm:col-span-3 text-xs text-slate-500 self-end">{t('Le numéro est repéré dans le nom (E05, 1x05, « Ep 5 », « 05 - titre », « - 09 ») ; les fichiers sans numéro reçoivent le compteur, dans l\'ordre du scan. Le titre de l\'épisode est déduit du nom (TMDB si la série est reconnue).')}</p>
            </div>}
          </div>}
          <div className="flex flex-wrap gap-6"><Toggle checked={f.tmdb} onChange={(v) => setF({ ...f, tmdb: v })} label={t('Auto-matching TMDB (affiches, synopsis, casting, note)')} />{f.target === 'live' && <Toggle checked={f.on_demand} onChange={(v) => setF({ ...f, on_demand: v })} label={t('On-demand')} />}{f.target !== 'live' && <Toggle checked={!!f.direct_source} onChange={(v) => setF({ ...f, direct_source: v })} label={t('Direct source (le client lit l\'URL directement)')} />}{f.target !== 'live' && <Toggle checked={f.category_from_group !== false} onChange={(v) => setF({ ...f, category_from_group: v })} label={f.target === 'series' ? t('Créer les catégories depuis les groupes (dossier au-dessus de la série / group-title — jamais un dossier de saison)') : t('Créer les catégories depuis les groupes (dossier parent / group-title)')} />}</div>
          <button className="btn-primary" disabled={busy} onClick={run}><Play size={15} />{t('Lancer l\'import')}</button>
        </div>
        <div className="card lg:col-span-2">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between"><h3 className="font-medium">{t('Jobs d\'import')}</h3><button className="btn-icon" onClick={loadJobs}><RefreshCw size={15} /></button></div>
          <div className="divide-y divide-line/60 max-h-[70vh] overflow-y-auto">
            {jobs.map((j) => <div key={j.id} className="px-4 py-3 text-sm">
              <div className="flex items-center gap-2"><span className="font-medium">#{j.id} {j.type} → {j.target}</span><StatusBadge status={j.status} /><span className="text-xs text-slate-500 ml-auto">{fmtDate(j.created_at)}</span></div>
              <div className="h-1.5 bg-bg-4 rounded mt-2"><div className="h-full bg-accent rounded transition-all" style={{ width: `${j.total ? Math.round((j.processed / j.total) * 100) : 0}%` }} /></div>
              <div className="text-xs text-slate-400 mt-1">{j.processed}/{j.total} {t('traités ·')} {j.matched} {t('matchés TMDB ·')} {j.errors?.length || 0} erreurs{j.created_by_name ? t(' · par {0}', j.created_by_name) : ''}</div>
              {j.errors?.length > 0 && <details className="mt-1 text-xs"><summary className="cursor-pointer text-red-400">{t('Voir les erreurs')}</summary><div className="mt-1 max-h-32 overflow-y-auto font-mono text-slate-400">{j.errors.map((e, i) => <div key={i}>{e}</div>)}</div></details>}
            </div>)}
            {!jobs.length && <div className="text-center text-slate-500 text-sm py-8">{t('Aucun import')}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
