// Restream Detection (3.1) : lines dont l'activité récente ressemble à de la redistribution, avec les actions à portée de clic.
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Ban, PowerOff, Scissors, Repeat, ExternalLink } from 'lucide-react';
import { get, post, put, fmtDate } from '../lib/api.js';
import { Select, Toggle, Badge, PageHeader, Empty, Spinner, useToast, useConfirm } from '../components/ui.jsx';

// vod : même page pour « VOD Theft » (lines qui aspirent le catalogue de films / séries)
export default function Restream({ vod = false }) {
  const [hours, setHours] = useState('24'); const [min, setMin] = useState('20'); const [withRs, setWithRs] = useState(false);
  const [d, setD] = useState(null); const [loading, setLoading] = useState(false); const [open, setOpen] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = async () => { setLoading(true); try { setD(await get(vod ? `/security/vod-theft?hours=${hours}&min=${min}` : `/security/restream?hours=${hours}&min=${min}${withRs ? '&restreamers=1' : ''}`)); } catch (e) { toast.error(e); } finally { setLoading(false); } };
  useEffect(() => { load(); }, [hours, min, withRs]);
  const act = async (fn, okMsg) => { try { await fn(); toast.success(okMsg); load(); } catch (e) { toast.error(e); } };
  const disable = async (r) => { if (await confirm(t('Désactiver la line « {0} » et couper ses connexions ?', r.username))) act(async () => { await put(`/lines/${r.id}`, { enabled: false }); await post(`/lines/${r.id}/kill`); }, t('Line désactivée')); };
  const kill = (r) => act(async () => { await post(`/lines/${r.id}/kill`); }, t('Connexions coupées'));
  const markRs = async (r) => { if (await confirm(t('Déclarer « {0} » comme restreamer autorisé ? Elle ne sera plus limitée ni signalée ici.', r.username), { danger: false })) act(() => put(`/lines/${r.id}`, { is_restreamer: true }), t('Line déclarée restreamer')); };
  const banDc = async (r) => { if (await confirm(t('Bannir les {0} IP d\'hébergeur / VPN de cette line ?\n\n{1}', r.dc_ips.length, r.dc_ips.join('\n')))) act(async () => { for (const ip of r.dc_ips) await post('/security/blocked-ips', { ip, reason: `restream ${r.username}` }).catch(() => {}); }, t('IP bannies')); };
  const tone = (s) => (s >= 60 ? 'red' : s >= 40 ? 'yellow' : 'gray');
  const rows = d?.rows || [];

  return <div>
    <PageHeader title={vod ? t('VOD Theft') : t('Restream Detection')} sub={vod ? t('Lines qui ouvrent un nombre anormal de films et d\'épisodes, comme pour aspirer le catalogue. Rien n\'est bloqué automatiquement ici : vous décidez.') : t('Lines dont l\'activité récente ressemble à de la redistribution. Rien n\'est bloqué automatiquement ici : vous décidez.')}>
      <Select className="!w-40" value={hours} onChange={(e) => setHours(e.target.value)} options={[{ value: '6', label: t('6 dernières heures') }, { value: '24', label: t('24 dernières heures') }, { value: '72', label: t('3 derniers jours') }, { value: '168', label: t('7 derniers jours') }]} />
      <Select className="!w-40" value={min} onChange={(e) => setMin(e.target.value)} options={[{ value: '20', label: t('Note ≥ 20 (tout)') }, { value: '40', label: t('Note ≥ 40') }, { value: '60', label: t('Note ≥ 60 (fort)') }]} />
      {!vod && <Toggle checked={withRs} onChange={setWithRs} label={t('Inclure les restreamers déclarés')} />}
      <button className="btn-icon" onClick={load} aria-label={t('Actualiser')}><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
    </PageHeader>
    <div className="text-xs text-slate-400 bg-bg-3 border border-line rounded-lg px-3 py-2 mb-3">{vod ? t('Note sur 100 : 20 titres différents ou plus par 24 h (+50), 10 ou plus (+30), outil de téléchargement comme curl, wget ou ffmpeg (+25), IP d\'hébergeur / VPN (+25), une majorité de lectures de moins de 3 minutes (+15). La limite de lectures VOD simultanées se règle dans les règles de sécurité.') : t('Note sur 100 : IP d\'hébergeur / VPN (+40), beaucoup d\'IP pour le nombre de connexions autorisées (+25), plusieurs pays (+20), lecture quasi continue (+20), plus de 30 chaînes (+10), 4 lecteurs différents ou plus (+10).')} <Link to="/security" className="text-accent hover:underline">{t('Règles de blocage automatique →')}</Link></div>
    {!d ? <div className="flex justify-center py-16"><Spinner /></div> : <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr><th className="th">{t('Note')}</th><th className="th">{t('Line')}</th><th className="th">{t('Pourquoi')}</th><th className="th">IP</th><th className="th">{t('Pays')}</th><th className="th">{t('Sessions')}</th><th className="th">{t('Regardé')}</th><th className="th">{t('Dernière activité')}</th><th className="th text-right">{t('Actions')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="hover:bg-bg-3/60 align-top">
          <td className="td"><Badge color={tone(r.score)}>{r.score}</Badge></td>
          <td className="td"><Link to={`/lines?q=${encodeURIComponent(r.username)}`} className="font-mono font-medium hover:text-accent inline-flex items-center gap-1">{r.mac_address || r.username}<ExternalLink size={11} /></Link><div className="text-xs text-slate-500">{r.owner_name || '—'} · {r.max_connections} conn.{!(r.enabled && r.admin_enabled) && <> · <span className="text-red-400">{t('désactivée')}</span></>}{r.is_restreamer && <> · restreamer</>}</div></td>
          <td className="td text-xs text-slate-300"><ul className="space-y-0.5">{r.reasons.map((x) => <li key={x}>• {x}</li>)}</ul></td>
          <td className="td"><button type="button" className="font-mono hover:text-accent underline decoration-dotted" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{r.ips}</button>{r.dc > 0 && <Badge color="red">{r.dc} VPN</Badge>}
            {open === r.id && <div className="mt-1 text-xs font-mono text-slate-400 space-y-0.5 max-w-[220px]">{r.ip_list.map((ip) => <div key={ip} className={r.dc_ips.includes(ip) ? 'text-red-400' : ''}>{ip}</div>)}<div className="font-sans text-slate-500 pt-1">{(r.isp_list || []).join(' · ')}</div></div>}</td>
          <td className="td text-xs">{(r.country_list || []).join(' ') || '—'}</td>
          <td className="td font-mono text-xs">{r.sessions}<div className="text-slate-500">{vod ? `${r.titles} ${t('titres')}` : `${r.streams} ${t('chaînes')}`}</div></td>
          <td className="td text-xs">{Math.round(r.watch_s / 3600)} h{vod && <div className="text-slate-500 max-w-[160px] truncate" title={(r.ua_list || []).join('\n')}>{(r.ua_list || [])[0] || ''}</div>}</td>
          <td className="td text-xs text-slate-400">{fmtDate(r.last_at)}</td>
          <td className="td text-right whitespace-nowrap">
            <button className="btn-icon" title={t('Couper les connexions')} aria-label={t('Couper les connexions')} onClick={() => kill(r)}><Scissors size={15} /></button>
            {r.dc > 0 && <button className="btn-icon text-amber-400" title={t('Bannir ses IP d\'hébergeur / VPN')} aria-label={t('Bannir ses IP d\'hébergeur / VPN')} onClick={() => banDc(r)}><Ban size={15} /></button>}
            {!vod && !r.is_restreamer && <button className="btn-icon" title={t('Déclarer restreamer autorisé')} aria-label={t('Déclarer restreamer autorisé')} onClick={() => markRs(r)}><Repeat size={15} /></button>}
            <button className="btn-icon text-red-400" title={t('Désactiver la line')} aria-label={t('Désactiver la line')} onClick={() => disable(r)}><PowerOff size={15} /></button>
          </td></tr>)}</tbody>
      </table>
      {!rows.length && <Empty text={t('Aucune line suspecte sur cette période')} />}
    </div>}
    {confirmDialog}
  </div>;
}
