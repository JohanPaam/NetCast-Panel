// Process Monitor (3.1) : processus d'un serveur (FFmpeg par flux, panel, nginx, PostgreSQL, Redis) avec CPU, mémoire, durée.
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { RefreshCw, XCircle, RotateCw } from 'lucide-react';
import { get, post, fmtBytes, fmtDuration } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Select, Toggle, Badge, PageHeader, Empty, Spinner, StatCard, useToast, useConfirm } from '../components/ui.jsx';
import { Cpu, MemoryStick, Clapperboard, Activity } from 'lucide-react';

const KINDS = { live: ['Flux live', 'green'], archive: ['Replay', 'blue'], web: ['Variante web', 'purple'], probe: ['Analyse', 'gray'], other: ['FFmpeg', 'gray'], panel: ['Panel', 'yellow'], node: ['Node', 'gray'], system: ['Système', 'gray'] };

export default function Processes() {
  const { hasRole } = useAuth(); const sa = hasRole('superadmin');
  const [servers, setServers] = useState([]); const [sid, setSid] = useState(''); const [d, setD] = useState(null); const [auto, setAuto] = useState(true); const [loading, setLoading] = useState(false); const [kind, setKind] = useState('');
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  useEffect(() => { get('/servers?limit=100').then((r) => { const rows = r.rows || r; setServers(rows); setSid((s) => s || String(rows.find((x) => x.type === 'main')?.id || rows[0]?.id || '')); }).catch((e) => toast.error(e)); }, []);
  const load = async () => { if (!sid) return; setLoading(true); try { setD(await get(`/servers/procs?server_id=${sid}`)); } catch (e) { setD({ error: e.message || String(e) }); } finally { setLoading(false); } };
  useEffect(() => { setD(null); load(); if (!auto) return; const i = setInterval(load, 5000); return () => clearInterval(i); }, [sid, auto]);
  const kill = async (p) => { if (!(await confirm(t('Arrêter le processus {0} (PID {1}) ?\n\nUn flux permanent est relancé automatiquement par le panel.', p.name, p.pid)))) return; try { await post('/servers/procs/kill', { server_id: Number(sid), pid: p.pid }); toast.success(t('Processus arrêté')); load(); } catch (e) { toast.error(e); } };
  const restart = async (p) => { try { await post(`/streams/${p.stream_id}/restart`); toast.success(t('Flux relancé')); setTimeout(load, 1500); } catch (e) { toast.error(e); } };
  const procs = (d?.procs || []).filter((p) => !kind || p.kind === kind);
  const sum = (k) => (d?.procs || []).reduce((a, p) => a + (p[k] || 0), 0);
  const ff = (d?.procs || []).filter((p) => p.name === 'ffmpeg');

  return <div>
    <PageHeader title={t('Process Monitor')} sub={t('Processus du serveur : FFmpeg de chaque flux, panel, nginx, base de données. CPU en % d\'un cœur (100 % = un cœur entier).')}>
      <Select className="!w-52" value={sid} onChange={(e) => setSid(e.target.value)} options={servers.map((s) => ({ value: String(s.id), label: `${s.name} (#${s.id})` }))} />
      <Select className="!w-40" value={kind} onChange={(e) => setKind(e.target.value)} placeholder={t('Tous les types')} options={Object.entries(KINDS).map(([k, [l]]) => ({ value: k, label: t(l) }))} />
      <Toggle checked={auto} onChange={setAuto} label={t('Actualiser toutes les 5 s')} />
      <button className="btn-icon" onClick={load} aria-label={t('Actualiser')}><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
    </PageHeader>
    {!d ? <div className="flex justify-center py-16"><Spinner /></div> : d.error ? <div className="card p-6 text-sm text-red-400">{d.error}</div> : <>
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
        <StatCard icon={Cpu} tone="indigo" label={t('CPU des processus suivis')} value={`${Math.round(sum('cpu'))} %`} sub={t('{0} cœurs · charge {1}', d.cores, (d.load?.[0] ?? 0).toFixed(2))} />
        <StatCard icon={MemoryStick} tone="violet" label={t('Mémoire des processus suivis')} value={fmtBytes(sum('rss'))} sub={t('{0} libres sur {1}', fmtBytes(d.mem?.free), fmtBytes(d.mem?.total))} />
        <StatCard icon={Clapperboard} tone="emerald" label="FFmpeg" value={ff.length} sub={t('{0} % CPU au total', Math.round(ff.reduce((a, p) => a + p.cpu, 0)))} />
        <StatCard icon={Activity} tone="sky" label={t('Processus')} value={d.procs.length} sub={t('sur le serveur #{0}', d.server_id)} />
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th className="th">PID</th><th className="th">{t('Processus')}</th><th className="th">{t('Type')}</th><th className="th">{t('Flux')}</th><th className="th text-right">CPU</th><th className="th text-right">{t('Mémoire')}</th><th className="th">{t('Depuis')}</th><th className="th">{t('Commande')}</th><th className="th text-right">{t('Actions')}</th></tr></thead>
          <tbody>{procs.map((p) => <tr key={p.pid} className="hover:bg-bg-3/60">
            <td className="td font-mono text-xs text-slate-400">{p.pid}</td>
            <td className="td font-mono">{p.name}</td>
            <td className="td"><Badge color={KINDS[p.kind]?.[1] || 'gray'}>{t(KINDS[p.kind]?.[0] || p.kind)}</Badge></td>
            <td className="td">{p.stream_id ? <span>{p.stream_name || '—'} <span className="text-xs text-slate-500 font-mono">#{p.stream_id}</span></span> : <span className="text-slate-600">—</span>}</td>
            <td className={`td text-right font-mono ${p.cpu >= 90 ? 'text-red-400 font-semibold' : p.cpu >= 50 ? 'text-amber-400' : ''}`}>{p.cpu.toFixed(1)} %</td>
            <td className="td text-right font-mono">{fmtBytes(p.rss)}</td>
            <td className="td text-xs text-slate-400 whitespace-nowrap">{p.uptime_s < 60 ? `${p.uptime_s} s` : fmtDuration(p.uptime_s)}</td>
            <td className="td"><div className="text-xs font-mono text-slate-500 truncate max-w-[340px]" title={p.cmd}>{p.cmd}</div></td>
            <td className="td text-right whitespace-nowrap">
              {p.stream_id && p.kind === 'live' && <button className="btn-icon" title={t('Relancer le flux')} aria-label={t('Relancer le flux')} onClick={() => restart(p)}><RotateCw size={15} /></button>}
              {sa && (p.name === 'ffmpeg' || p.name === 'ffprobe') && <button className="btn-icon text-red-400" title={t('Arrêter ce processus')} aria-label={t('Arrêter ce processus')} onClick={() => kill(p)}><XCircle size={15} /></button>}
            </td></tr>)}</tbody>
        </table>
        {!procs.length && <Empty text={t('Aucun processus')} />}
      </div></>}
    {confirmDialog}
  </div>;
}
