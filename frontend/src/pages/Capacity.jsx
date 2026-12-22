// Infrastructure → Capacité (3.19.0) : charge de chaque serveur face à ses limites, marge restante, pics sur 24 h / 7 j / 30 j
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { get, fmtBps, fmtDate } from '../lib/api.js';
import { Badge, PageHeader, Empty, Spinner } from '../components/ui.jsx';
import { History } from './Servers.jsx';

const STATE = () => ({ ok: ['green', t('à l\'aise')], near: ['yellow', t('proche de la limite')], full: ['red', t('saturé')], none: ['gray', t('pas de limite')], offline: ['red', t('hors ligne')], disabled: ['gray', t('désactivé')] });
const PERIODS = () => [['24h', t('Pic 24 h')], ['7d', t('Pic 7 jours')], ['30d', t('Pic 30 jours')]];
const when = (d) => new Date(d).toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); // date courte : le tableau tient en largeur
const mbps = (bps) => `${Math.round((Number(bps) || 0) / 1e6)} Mbps`;

function Peak({ p }) {
  if (!p) return <span className="text-slate-500">—</span>;
  const line = (label, x) => x && <div className="whitespace-nowrap"><span className="font-medium">{label}</span> <span className="text-slate-500" title={fmtDate(x.at)}>{when(x.at)}</span></div>;
  return <div className="text-xs leading-snug whitespace-nowrap">{line(`${p.clients?.v ?? 0} ${t('clients')}`, p.clients)}{line(mbps(p.net?.v), p.net)}{line(`CPU ${Math.round(p.cpu?.v ?? 0)} %`, p.cpu)}</div>;
}
const Limits = ({ s }) => (!s.max_clients && !s.max_bandwidth_mbps ? <span className="text-slate-500">{t('pas de limite')}</span>
  : <div className="text-xs leading-snug whitespace-nowrap"><div>{s.max_clients ? `${s.max_clients} ${t('clients')}` : t('clients : pas de limite')}</div><div>{s.max_bandwidth_mbps ? `${s.max_bandwidth_mbps} Mbps` : t('débit : pas de limite')}</div></div>);
const Margin = ({ s }) => (s.margin_clients == null && s.margin_mbps == null ? <span className="text-slate-500">—</span>
  : <div className="text-xs leading-snug whitespace-nowrap">{s.margin_clients != null && <div>{s.margin_clients} {t('clients')}</div>}{s.margin_mbps != null && <div>{Math.round(s.margin_mbps)} Mbps</div>}</div>);
const Now = ({ s }) => (s.now ? <div className="text-xs leading-snug whitespace-nowrap"><div><span className="font-medium">{s.now.clients}</span> {t('clients')} · {fmtBps(s.now.net_out_bps)}</div><div>CPU {Math.round(s.now.cpu)} % · {s.now.streams_running} {t('flux')}</div></div> : <span className="text-slate-500">—</span>);

export default function Capacity() {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [hist, setHist] = useState(null);
  const load = () => get('/servers/capacity').then((x) => { setD(x); setErr(''); }).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); const i = setInterval(load, 15000); return () => clearInterval(i); }, []);
  const badge = (s) => { const [c, l] = STATE()[s.state] || STATE().none; return <Badge color={c}>{l}</Badge>; };
  if (!d) return <div><PageHeader title={t('Capacité')} />{err ? <p className="text-sm text-red-400">{err}</p> : <Spinner />}</div>;
  const T = d.total;
  return <div>
    <PageHeader title={t('Capacité')} sub={t('Charge de chaque serveur face à ses limites, marge restante et pics d\'utilisation. Cliquez sur un serveur pour voir son historique.')}>
      <button className="btn-ghost" onClick={load}><RefreshCw size={15} /> {t('Actualiser')}</button>
    </PageHeader>
    {!d.servers.length && <Empty />}
    {/* ordinateur : tableau */}
    <div className="card overflow-x-auto hidden xl:block">
      <table className="w-full text-sm">
        <thead><tr><th className="th">{t('Serveur')}</th><th className="th">{t('État')}</th><th className="th">{t('Maintenant')}</th><th className="th">{t('Limites')}</th><th className="th">{t('Marge restante')}</th>{PERIODS().map(([k, l]) => <th key={k} className="th">{l}</th>)}</tr></thead>
        <tbody>{d.servers.map((s) => <tr key={s.id} className="border-t border-line align-top cursor-pointer hover:bg-white/5" onClick={() => setHist(s)}>
          <td className="td font-medium"><div className="max-w-[9rem] truncate" title={s.name}>{s.name}</div><div className="text-xs text-slate-500">{s.type}</div></td><td className="td whitespace-nowrap">{badge(s)}{s.ratio != null && <div className="text-xs text-slate-500 mt-1">{Math.round(s.ratio * 100)} %</div>}</td>
          <td className="td"><Now s={s} /></td><td className="td"><Limits s={s} /></td><td className="td"><Margin s={s} /></td>
          {PERIODS().map(([k]) => <td key={k} className="td"><Peak p={s.peaks?.[k]} /></td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {/* téléphone : une carte par serveur */}
    <div className="xl:hidden grid gap-3 md:grid-cols-2">{d.servers.map((s) => <button key={s.id} type="button" className="card p-3 w-full text-left" onClick={() => setHist(s)}>
      <div className="flex items-center justify-between gap-2 mb-2"><div className="font-medium truncate">{s.name}</div>{badge(s)}</div>
      <div className="grid grid-cols-2 gap-3">
        <div><div className="label">{t('Maintenant')}</div><Now s={s} /></div><div><div className="label">{t('Marge restante')}</div><Margin s={s} /></div>
        <div><div className="label">{t('Limites')}</div><Limits s={s} /></div><div><div className="label">{t('Pic 24 h')}</div><Peak p={s.peaks?.['24h']} /></div>
        <div><div className="label">{t('Pic 7 jours')}</div><Peak p={s.peaks?.['7d']} /></div><div><div className="label">{t('Pic 30 jours')}</div><Peak p={s.peaks?.['30d']} /></div>
      </div>
    </button>)}</div>

    <div className="card p-4 mt-4 grid gap-4 grid-cols-2 lg:grid-cols-4">
      <div><div className="label">{t('Total du parc')}</div><div className="text-lg font-semibold">{T.clients} {t('clients')}</div><div className="text-xs text-slate-400">{fmtBps(T.net_out_bps)} · {T.streams_running} {t('flux')}</div></div>
      <div><div className="label">{t('Marge totale en clients')}</div><div className="text-lg font-semibold">{T.margin_clients != null ? T.margin_clients : '—'}</div></div>
      <div><div className="label">{t('Marge totale en débit')}</div><div className="text-lg font-semibold">{T.margin_mbps != null ? `${Math.round(T.margin_mbps)} Mbps` : '—'}</div></div>
      <div><div className="label">{t('Serveurs')}</div><div className="text-sm">{t('{0} en ligne sur {1}', T.online, T.servers)}</div>{T.unlimited > 0 && <div className="text-xs text-slate-400">{t('{0} sans limite : non compté(s) dans la marge', T.unlimited)}</div>}</div>
    </div>
    <p className="text-xs text-slate-500 mt-3">{t('Seuil « proche de la limite » : {0} % (réglage des alertes). Pics calculés sur les mesures enregistrées chaque minute', d.near_pct)}{d.history_since ? ` — ${t('historique disponible depuis le {0}', fmtDate(d.history_since))}` : ''}{d.retention_days < 30 ? ` — ${t('conservation réglée sur {0} jours : le pic 30 jours est partiel', d.retention_days)}` : ''}. {t('Les marges ne comptent que les serveurs en ligne, activés et dotés d\'une limite.')}</p>
    <History server={hist} onClose={() => setHist(null)} />
  </div>;
}
