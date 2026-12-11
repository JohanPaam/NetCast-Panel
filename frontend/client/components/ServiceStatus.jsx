// Status des services (espace client) : liste des moniteurs publics, latence, dispo 24 h / 7 j, historique — rafraîchi toutes les 15 s
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { get } from '../lib/api.js';
import { Badge, Spinner } from './ui.jsx';
import { STR } from '../strings.js';
import { useClient } from '../App.jsx';
const DEMO = { services: [{ id: 1, name: 'Serveur principal', ok: true, latency_ms: 12, avg_latency_24h: 14, uptime_24h: 100, uptime_7d: 99.98, checked_at: new Date().toISOString(), points: Array.from({ length: 30 }, (_, i) => ({ t: new Date(Date.now() - (30 - i) * 60000).toISOString(), ok: true, ms: 10 + (i % 5) * 3 })) }, { id: 2, name: 'Serveur VOD', ok: true, latency_ms: 31, avg_latency_24h: 29, uptime_24h: 99.5, uptime_7d: 99.7, checked_at: new Date().toISOString(), points: Array.from({ length: 30 }, (_, i) => ({ t: new Date(Date.now() - (30 - i) * 60000).toISOString(), ok: i !== 12, ms: 25 + (i % 7) * 2 })) }] };

const S = STR.status;
const fmtUp = (u) => (u == null ? '—' : `${u % 1 ? u.toFixed(2) : u} %`);
function Bars({ points = [] }) {
  const max = Math.max(1, ...points.map((p) => p.ms || 0));
  return <div className="flex items-end gap-px h-6" aria-hidden="true">{points.map((p, i) => <span key={i} className={`w-1 rounded-sm ${p.ok ? 'bg-emerald-500/80' : 'bg-red-500'}`} style={{ height: `${p.ok ? Math.max(15, ((p.ms || 0) / max) * 100) : 100}%` }} title={`${p.ok ? `${p.ms ?? '?'} ms` : S.incident} — ${new Date(p.t).toLocaleTimeString()}`} />)}</div>;
}
export default function ServiceStatus({ compact = false }) {
  const { preview } = useClient();
  const [data, setData] = useState(null); const [err, setErr] = useState('');
  const load = () => (preview ? Promise.resolve(DEMO) : get('/status')).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message || S.unavailable));
  useEffect(() => { load(); const i = setInterval(load, 15000); return () => clearInterval(i); }, []);
  if (err && !data) return <div className="card p-6 text-center text-sm text-ink-muted">{err}</div>;
  if (!data) return <div className="flex justify-center py-10"><Spinner /></div>;
  const list = data.services || []; const down = list.filter((s) => s.ok === false).length;
  return <div className="space-y-3">
    <div className={`rounded-xl px-4 py-3 flex items-center gap-3 border ${down ? 'bg-red-500/10 border-red-500/30' : 'bg-emerald-500/10 border-emerald-500/30'}`}>
      <span className={`w-3 h-3 rounded-full ${down ? 'bg-red-500' : 'bg-emerald-500'} ${down ? '' : 'animate-pulse'}`} />
      <div className="font-semibold text-ink-strong">{down ? S.someDown(down) : S.allOk}</div>
      <button type="button" className="ml-auto btn-icon" onClick={load} title={S.refresh} aria-label={S.refresh}><RefreshCw size={15} /></button>
    </div>
    {!list.length && <div className="card p-6 text-center text-sm text-ink-muted">{S.none}</div>}
    <div className={`grid gap-3 ${compact ? '' : 'md:grid-cols-2'}`}>
      {list.map((s) => <div key={s.id} className="card p-4 flex flex-col gap-2">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1"><div className="font-semibold text-ink-strong truncate">{s.name}</div>{s.description && <div className="text-xs text-ink-soft">{s.description}</div>}</div>
          {s.ok === true ? <Badge color="green" dot>{S.operational}</Badge> : s.ok === false ? <Badge color="red" dot>{S.incident}</Badge> : <Badge color="yellow">{S.pending}</Badge>}
        </div>
        <Bars points={s.points} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft tabular-nums">
          <span>{S.latency} : <b className="text-ink">{s.latency_ms != null ? `${s.latency_ms} ms` : '—'}</b>{s.avg_latency_24h != null && <span className="text-ink-muted"> ({S.avg} {s.avg_latency_24h} ms)</span>}</span>
          <span>{S.uptime24} : <b className="text-ink">{fmtUp(s.uptime_24h)}</b></span>
          <span>{S.uptime7} : <b className="text-ink">{fmtUp(s.uptime_7d)}</b></span>
          {s.checked_at && <span className="text-ink-muted">{S.checked} {new Date(s.checked_at).toLocaleTimeString()}</span>}
        </div>
      </div>)}
    </div>
  </div>;
}
