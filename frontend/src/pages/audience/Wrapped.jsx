// Audience → Bilan : ancienne page Audience (tops annuels, Bilan général, envoi du Bilan par e-mail, réinitialisation) + WrappedModal
import { t } from '../../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Sparkles, Copy, ExternalLink, RefreshCw, Tv, Film, Clapperboard, Users, Mail, Eraser, Globe2 } from 'lucide-react';
import { get, post } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { Modal, Select, useToast, Tabs, Empty, Input, useConfirm } from '../../components/ui.jsx';
import { useAudience, fmtWatch } from './common.jsx';

const MONTHS = [t('Janvier'), t('Février'), t('Mars'), t('Avril'), 'Mai', t('Juin'), t('Juillet'), t('Août'), t('Septembre'), t('Octobre'), t('Novembre'), t('Décembre')];
const years = () => { const y = new Date().getFullYear(); return [y, y - 1, y - 2].map((v) => ({ value: v, label: String(v) })); };

export default function Wrapped() {
  const { hasRole } = useAuth(); const admin = hasRole('admin');
  const { owner, refresh } = useAudience();
  const [year, setYear] = useState(new Date().getFullYear()); const [month, setMonth] = useState('');
  const [d, setD] = useState(null); const [tab, setTab] = useState('channels'); const [loading, setLoading] = useState(false); const [wrapped, setWrapped] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [job, setJob] = useState(null); const [mail, setMail] = useState(null); const [glob, setGlob] = useState(null);
  const pollJob = () => get('/stats/wrapped/send-job').then(setJob).catch(() => {});
  useEffect(() => { pollJob(); const timer = setInterval(() => { if (job?.running) pollJob(); }, 3000); return () => clearInterval(timer); }, [job?.running]);
  useEffect(() => { get(`/stats/global?year=${year}`).then(setGlob).catch(() => {}); }, [year, refresh]);
  const sendAll = async () => { try { const j = await post('/stats/wrapped/send-all', { year, owner_id: owner || undefined }); setJob(j); setMail(null); toast.success(t('Envoi lancé : {0} destinataire(s)', j.total)); } catch (e) { toast.error(e); } };
  const reset = async (scope) => {
    const what = scope === 'all' ? t('TOUTES les statistiques{0} ({1} uniquement)', owner ? ' de ce revendeur' : '', year) : 'les statistiques';
    if (!(await confirm(t('Réinitialiser {0} ? Cette action est irréversible.', what)))) return;
    try { const r = await post('/stats/wrapped/reset', { year, owner_id: owner || undefined }); toast.success(t('{0} enregistrement(s) supprimé(s)', r.deleted)); load(); } catch (e) { toast.error(e); }
  };
  const load = () => { setLoading(true); get(`/stats/audience?year=${year}${month ? `&month=${month}` : ''}${owner ? `&owner_id=${owner}` : ''}&top=50`).then(setD).catch((e) => toast.error(e)).finally(() => setLoading(false)); };
  useEffect(load, [year, month, owner, refresh]);
  const maxH = d ? Math.max(...d.hours, 1) : 1;
  const Bar = ({ v, max }) => <div className="h-1.5 rounded-full bg-bg-4 overflow-hidden mt-1"><div className="h-full bg-accent rounded-full" style={{ width: `${Math.max(2, Math.round((v / (max || 1)) * 100))}%` }} /></div>;
  return <div>
    <div className="flex flex-wrap items-center gap-2 mb-4">
      <Select className="!w-28" value={year} onChange={(e) => setYear(Number(e.target.value))} options={years()} />
      <Select className="!w-40" value={month} onChange={(e) => setMonth(e.target.value)} placeholder={t('Toute l\'année')} options={MONTHS.map((m, i) => ({ value: i + 1, label: m }))} />
      <button className="btn-icon" onClick={load}><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
      <span className="flex-1" />
      <button className="btn-secondary" onClick={() => setMail({})} title={t('Envoyer le Bilan par e-mail à toutes les lines qui ont une adresse')}><Mail size={16} />{t('Envoyer le Bilan à tous')}</button>
      {admin && <button className="btn-secondary text-red-400" onClick={() => reset('all')} title={t('Remettre à zéro les statistiques de l\'année sélectionnée')}><Eraser size={16} />{t('Réinitialiser')}</button>}
    </div>
    {job && (job.running || Date.now() - (job.finished_at || 0) < 600000) && <div className="card p-3 mb-4 text-sm flex flex-wrap items-center gap-3"><Mail size={16} className={job.running ? 'animate-pulse text-accent' : 'text-emerald-400'} /><span>{job.running ? t('Envoi du Bilan en cours') : t('Envoi terminé')} : <b>{job.sent}</b> {t('envoyé(s),')} <b className={job.failed ? 'text-red-400' : ''}>{job.failed}</b> {t('échec(s) sur')} {job.total}</span><div className="flex-1 h-1.5 rounded-full bg-bg-4 overflow-hidden min-w-[120px]"><div className="h-full bg-accent" style={{ width: `${job.total ? Math.round(((job.sent + job.failed) / job.total) * 100) : 100}%` }} /></div>{job.errors?.length > 0 && <details className="text-xs text-slate-400 w-full"><summary className="cursor-pointer">{t('Erreurs')}</summary><ul className="mt-1 space-y-0.5">{job.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></details>}</div>}
    {glob && glob.total_seconds > 0 && <div className="card p-4 mb-4"><div className="flex items-center gap-2 mb-3"><Globe2 size={16} className="text-amber-300" /><span className="font-medium">{t('Bilan général')} {year}</span><span className="text-xs text-slate-500">{t('— ce qui apparaît sur la page Bilan de chaque abonné (restreamers exclus)')}</span></div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
        <div className="bg-bg-3 rounded-lg p-3"><div className="text-xs text-slate-500 uppercase">{t('Heures cumulées')}</div><div className="text-lg font-semibold">{fmtWatch(glob.total_seconds)}</div><div className="text-xs text-slate-500">{glob.active_lines} {t('abonnés')}</div></div>
        <div className="bg-bg-3 rounded-lg p-3"><div className="text-xs text-slate-500 uppercase">{t('Chaîne la plus regardée')}</div><div className="text-lg font-semibold truncate">{glob.top_channels[0]?.name || '—'}</div><div className="text-xs text-slate-500">{glob.top_channels[0] ? fmtWatch(glob.top_channels[0].seconds) : ''}</div></div>
        <div className="bg-bg-3 rounded-lg p-3"><div className="text-xs text-slate-500 uppercase">{t('Film le plus regardé')}</div><div className="text-lg font-semibold truncate">{glob.top_movie?.name || '—'}</div><div className="text-xs text-slate-500">{glob.top_movie ? `${glob.top_movie.launches} lancements` : ''}</div></div>
        <div className="bg-bg-3 rounded-lg p-3"><div className="text-xs text-slate-500 uppercase">{t('Série la plus suivie')}</div><div className="text-lg font-semibold truncate">{glob.top_series?.name || '—'}</div><div className="text-xs text-slate-500">{glob.top_series ? t('{0} épisodes', glob.top_series.launches) : ''}</div></div>
      </div></div>}
    {confirmDialog}
    <Modal open={!!mail} onClose={() => setMail(null)} title={t('Envoyer le Bilan {0} par e-mail', year)} size="sm" footer={<><button className="btn-secondary" onClick={() => setMail(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={sendAll}><Mail size={15} />{t('Envoyer')}</button></>}>
      <p className="text-sm text-slate-300">{t('Le Bilan')} {year} {t('sera envoyé à')} <b>toutes les lines actives{owner ? ' de ce revendeur' : admin ? '' : ' de votre compte'}</b> {t('qui ont une adresse e-mail (les lines restreamer sont exclues). Chaque e-mail contient les chiffres clés et un lien personnel vers la page complète.')}</p>
      <p className="text-xs text-slate-500 mt-3">{t('Le serveur SMTP doit être configuré (Paramètres → E-mail). L\'envoi se fait en arrière-plan, ~2 e-mails par seconde ; vous pouvez suivre la progression ici.')}</p>
    </Modal>
    {d && <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
      {[[t('Temps regardé'), fmtWatch(d.total_seconds), Tv], [t('Lancements VOD'), d.total_launches, Film], [t('Abonnés actifs'), d.active_lines, Users], [t('Heure de pointe'), d.total_seconds ? `${d.hours.indexOf(Math.max(...d.hours))} h` : '—', Clapperboard]].map(([l, v, I]) => <div key={l} className="card p-4 flex items-center gap-3"><div className="w-10 h-10 rounded-xl bg-accent/15 text-accent flex items-center justify-center"><I size={18} /></div><div><div className="text-xs text-slate-500 uppercase tracking-wide">{l}</div><div className="text-xl font-semibold">{v}</div></div></div>)}
    </div>}
    {d && <div className="card p-4 mb-4"><div className="text-xs uppercase tracking-wide text-slate-500 mb-2">{t('Répartition horaire')}</div><div className="flex items-end gap-1 h-20">{d.hours.map((v, h) => <div key={h} className="flex-1 bg-accent/70 rounded-t" style={{ height: `${Math.max(3, Math.round((v / maxH) * 100))}%` }} title={`${h} h — ${fmtWatch(v)}`} />)}</div><div className="flex justify-between text-[10px] text-slate-500 mt-1"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div></div>}
    <Tabs value={tab} onChange={setTab} tabs={[{ value: 'channels', label: t('Chaînes') }, { value: 'movies', label: t('Films') }, { value: 'series', label: t('Séries') }, { value: 'lines', label: t('Lines') }, { value: 'months', label: t('Par mois') }]} />
    <div className="card overflow-x-auto">
      {tab === 'channels' && <table className="w-full text-sm"><thead><tr><th className="th w-10">#</th><th className="th">{t('Chaîne')}</th><th className="th">{t('Temps regardé')}</th><th className="th">{t('Abonnés')}</th></tr></thead><tbody>{d?.top_channels.map((c, i) => <tr key={c.id}><td className="td text-slate-500">{i + 1}</td><td className="td"><div className="flex items-center gap-3">{c.logo ? <img src={c.logo} alt="" className="w-12 h-8 object-contain bg-black/40 rounded" onError={(e) => (e.target.style.display = 'none')} /> : <span className="w-12" />}<span className="font-medium">{c.name || `#${c.id}`}</span></div></td><td className="td w-64"><div className="font-mono">{fmtWatch(c.seconds)}</div><Bar v={c.seconds} max={d.top_channels[0]?.seconds} /></td><td className="td">{c.viewers}</td></tr>)}</tbody></table>}
      {tab === 'movies' && <table className="w-full text-sm"><thead><tr><th className="th w-10">#</th><th className="th">{t('Film')}</th><th className="th">{t('Lancements')}</th><th className="th">{t('Abonnés')}</th></tr></thead><tbody>{d?.top_movies.map((m, i) => <tr key={m.id}><td className="td text-slate-500">{i + 1}</td><td className="td"><div className="flex items-center gap-3">{m.poster ? <img src={m.poster} alt="" className="w-8 h-12 object-cover rounded" onError={(e) => (e.target.style.display = 'none')} /> : <span className="w-8" />}<span className="font-medium">{m.name || `#${m.id}`}</span></div></td><td className="td w-64"><div className="font-mono">{m.launches}×</div><Bar v={m.launches} max={d.top_movies[0]?.launches} /></td><td className="td">{m.viewers}</td></tr>)}</tbody></table>}
      {tab === 'series' && <table className="w-full text-sm"><thead><tr><th className="th w-10">#</th><th className="th">{t('Série')}</th><th className="th">{t('Épisodes lancés')}</th><th className="th">{t('Abonnés')}</th></tr></thead><tbody>{d?.top_series.map((s, i) => <tr key={s.id}><td className="td text-slate-500">{i + 1}</td><td className="td"><div className="flex items-center gap-3">{s.poster ? <img src={s.poster} alt="" className="w-8 h-12 object-cover rounded" onError={(e) => (e.target.style.display = 'none')} /> : <span className="w-8" />}<span className="font-medium">{s.name || `#${s.id}`}</span></div></td><td className="td w-64"><div className="font-mono">{s.launches}</div><Bar v={s.launches} max={d.top_series[0]?.launches} /></td><td className="td">{s.viewers}</td></tr>)}</tbody></table>}
      {tab === 'lines' && <table className="w-full text-sm"><thead><tr><th className="th w-10">#</th><th className="th">{t('Line')}</th><th className="th">{t('Revendeur')}</th><th className="th">{t('Temps regardé')}</th><th className="th">{t('Lancements VOD')}</th><th className="th"></th></tr></thead><tbody>{d?.top_lines.map((l, i) => <tr key={l.id}><td className="td text-slate-500">{i + 1}</td><td className="td font-mono">{l.username}</td><td className="td text-slate-400">{l.owner || '—'}</td><td className="td w-64"><div className="font-mono">{fmtWatch(l.seconds)}</div><Bar v={l.seconds} max={d.top_lines[0]?.seconds} /></td><td className="td">{l.launches}</td><td className="td text-right"><div className="flex justify-end gap-1"><button className="btn-secondary !py-1" onClick={() => setWrapped({ id: l.id, username: l.username })}><Sparkles size={14} />{t('Bilan')}</button>{admin && <button className="btn-icon text-red-400" title={t('Réinitialiser les statistiques de cette line')} onClick={async () => { if (await confirm(t('Réinitialiser toutes les statistiques de {0} ?', l.username))) { try { const r = await post('/stats/wrapped/reset', { line_id: l.id }); toast.success(t('{0} enregistrement(s) supprimé(s)', r.deleted)); load(); } catch (e) { toast.error(e); } } }}><Eraser size={14} /></button>}</div></td></tr>)}</tbody></table>}
      {tab === 'months' && <table className="w-full text-sm"><thead><tr><th className="th">{t('Mois')}</th><th className="th">{t('Temps regardé')}</th><th className="th">{t('Lancements VOD')}</th><th className="th">{t('Abonnés actifs')}</th></tr></thead><tbody>{d?.months.map((m) => <tr key={m.month}><td className="td">{MONTHS[new Date(m.month).getMonth()]} {new Date(m.month).getFullYear()}</td><td className="td w-64"><div className="font-mono">{fmtWatch(m.seconds)}</div><Bar v={m.seconds} max={Math.max(...d.months.map((x) => x.seconds))} /></td><td className="td">{m.launches}</td><td className="td">{m.lines}</td></tr>)}</tbody></table>}
      {d && !(d.top_channels.length || d.top_movies.length || d.top_series.length) && <Empty text={t('Aucune donnée sur cette période — les statistiques se remplissent au fil des visionnages.')} />}
    </div>
    <p className="text-xs text-slate-500 mt-3">{t('Le temps est mesuré tant que le flux est lu via le panel (live, VOD relayée). Les films et épisodes en')} <b>direct source</b> {t('sont comptés en')} <b>lancements</b> {t('(le lecteur passe par le panel puis est redirigé vers l\'origine), pas en durée.')}</p>
    <WrappedModal line={wrapped} year={year} onClose={() => setWrapped(null)} />
  </div>;
}

/** Bilan d'une line : aperçu intégré + lien public partageable (jeton à durée limitée) */
export function WrappedModal({ line, year: y0, onClose }) {
  const [year, setYear] = useState(y0 || new Date().getFullYear()); const [link, setLink] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => { setLink(null); if (line) setYear(y0 || new Date().getFullYear()); }, [line]);
  useEffect(() => { if (!line) return; setBusy(true); post(`/lines/${line.id}/wrapped-link`, { year }).then(setLink).catch((e) => toast.error(e)).finally(() => setBusy(false)); }, [line, year]);
  const [to, setTo] = useState(''); const [sending, setSending] = useState(false);
  const sendMail = async () => { setSending(true); try { const r = await post(`/lines/${line.id}/wrapped-email`, { year, to: to || undefined }); toast.success(t('Bilan envoyé à {0}', r.to)); } catch (e) { toast.error(e); } finally { setSending(false); } };
  if (!line) return null;
  const url = link ? `${link.url}?year=${year}` : null;
  return <Modal open={!!line} onClose={onClose} title={<span className="inline-flex items-center gap-2"><Sparkles size={18} className="text-amber-300" />{t('Bilan')} {year} — {line.username}</span>} size="lg"
    footer={<><Select className="!w-28 mr-auto" value={year} onChange={(e) => setYear(Number(e.target.value))} options={years()} />{url && <><button className="btn-secondary" onClick={() => { navigator.clipboard?.writeText(url); toast.success(t('Lien copié')); }}><Copy size={15} />{t('Copier le lien')}</button><a className="btn-secondary" href={url} target="_blank" rel="noreferrer"><ExternalLink size={15} />{t('Ouvrir')}</a></>}<button className="btn-primary" onClick={onClose}>{t('Fermer')}</button></>}>
    <div className="flex flex-col items-center gap-3">
      <div className="rounded-[28px] overflow-hidden border border-line bg-black shadow-2xl" style={{ width: 340, height: 560 }}>{url ? <iframe title={t('Bilan')} src={url} className="w-full h-full" /> : <div className="w-full h-full flex items-center justify-center text-slate-500 text-sm">{busy ? t('Génération…') : t('Aucun lien')}</div>}</div>
      <div className="flex gap-2 items-center w-full max-w-md"><Input type="email" className="flex-1" placeholder={line.email ? t('Envoyer à {0}', line.email) : t('E-mail du client (aucun sur la line)')} value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-secondary" disabled={sending || (!to && !line.email)} onClick={sendMail}><Mail size={15} />{sending ? t('Envoi…') : t('Envoyer par e-mail')}</button></div>
      {link && <div className="text-xs text-slate-500 text-center max-w-md">{t('Lien public valable')} {link.expires_in_days} {t('jours, sans identifiants — à envoyer au client (WhatsApp, mail…). Il affiche le temps regardé, la chaîne préférée, les films et séries les plus lancés, les habitudes. Flèches / clic pour naviguer.')}<div className="mt-1 font-mono text-[11px] break-all text-slate-400">{url}</div></div>}
    </div>
  </Modal>;
}
