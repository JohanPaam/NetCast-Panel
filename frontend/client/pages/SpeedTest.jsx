// « Tester ma connexion » (3.21.0) : latence et débit vers chaque serveur de diffusion qui peut servir le client, puis un verdict en clair.
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, LogOut, Gauge, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import { useClient } from '../App.jsx';
import { post } from '../lib/api.js';
import { Brand, ThemeToggle, Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';

const S = STR.speed;
const fr = (n) => String(n).replace('.', ','); // 5,7 Mbit/s
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/** Mesure vers un serveur : latence (médiane de 3 requêtes légères) puis débit de téléchargement (10 s et 25 Mo au plus, bornés par le serveur) */
async function measure(url, maxMs, onProgress) {
  const lat = [];
  for (let i = 0; i < 3; i++) { const t = performance.now(); const r = await fetch(`${url}/ping?i=${i}`, { cache: 'no-store' }); if (!r.ok) throw new Error('ping'); await r.text(); lat.push(performance.now() - t); }
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), maxMs + 1000);
  let bytes = 0, t0 = 0;
  try {
    const res = await fetch(`${url}/data`, { cache: 'no-store', signal: ctl.signal });
    if (!res.ok) throw new Error(res.status === 503 ? 'busy' : 'data');
    const reader = res.body.getReader(); t0 = performance.now();
    for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; onProgress(bytes * 8 / ((performance.now() - t0) / 1000) / 1e6); }
  } catch (e) { if (e.message === 'busy' || !bytes) throw e; /* coupé au bout du temps : on garde ce qui a été mesuré */ } finally { clearTimeout(timer); }
  const secs = (performance.now() - t0) / 1000;
  return { latency_ms: Math.round(median(lat)), mbps: Math.round(bytes * 8 / secs / 1e5) / 10 };
}

const ICON = { ok: [CheckCircle2, 'text-emerald-400'], limit: [AlertTriangle, 'text-amber-400'], bad: [XCircle, 'text-red-400'], none: [XCircle, 'text-ink-muted'] };

export default function SpeedTest() {
  const { config, logout } = useClient(); const toast = useToast();
  const [rows, setRows] = useState([]); const [verdict, setVerdict] = useState(null); const [busy, setBusy] = useState(false); const running = useRef(false);
  const patch = (i, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...v } : x)));
  const run = async () => {
    if (running.current) return; running.current = true; setBusy(true); setVerdict(null); setRows([]);
    try {
      const s = await post('/speedtest/start');
      setRows(s.servers.map((x) => ({ n: x.n, state: 'wait' })));
      const results = [];
      for (let i = 0; i < s.servers.length; i++) { // l'un après l'autre : deux mesures en même temps se gêneraient
        patch(i, { state: 'run' });
        try { const m = await measure(s.servers[i].url, s.max_ms, (mbps) => patch(i, { live: mbps })); results.push(m); patch(i, { state: 'done', ...m }); }
        catch (e) { const error = e.message === 'busy' ? 'busy' : 'failed'; results.push({ error }); patch(i, { state: 'error', error }); }
      }
      setVerdict(await post('/speedtest/result', { token: s.token, results }));
    } catch (e) { toast.error(e); } finally { running.current = false; setBusy(false); }
  };
  const [Icon, color] = ICON[verdict?.level] || ICON.none;
  return <div className="min-h-screen">
    <header className="sticky top-0 z-20 bg-bg/80 backdrop-blur border-b border-line" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="max-w-5xl mx-auto px-4 h-14 flex items-center gap-2">
        <Link to="/" className="btn-icon" aria-label={STR.back}><ArrowLeft size={18} /></Link>
        <Brand config={config} />
        <div className="ml-auto flex items-center gap-1"><ThemeToggle /><button type="button" className="btn-secondary !py-1.5 !px-3" onClick={logout} aria-label={STR.logout}><LogOut size={16} /><span className="hidden sm:inline">{STR.logout}</span></button></div>
      </div>
    </header>
    <main className="max-w-2xl mx-auto px-4 py-6 pb-16">
      <h1 className="text-2xl sm:text-3xl font-bold text-ink-strong mb-1">{S.title}</h1>
      <p className="text-sm text-ink-soft mb-5">{S.sub}</p>
      {!config?.speedtest ? <div className="card p-5 text-sm text-ink-soft">{S.disabled}</div> : <>
        <button type="button" className="btn-primary w-full sm:w-auto" disabled={busy} onClick={run}>{busy ? <Spinner /> : <Gauge size={18} />}{busy ? S.running : verdict ? S.again : S.start}</button>
        <p className="text-xs text-ink-muted mt-2">{S.limits}</p>
        {verdict && <div className="card p-5 mt-5" role="status">
          <div className="flex items-start gap-3"><Icon size={28} className={`shrink-0 ${color}`} /><div className="min-w-0">
            <div className="font-semibold text-ink-strong text-lg leading-snug">{S.levels[verdict.level]}</div>
            {verdict.mbps != null && <div className="text-sm text-ink-soft mt-0.5">{S.best(fr(verdict.mbps), verdict.latency_ms)}</div>}
            {S.advice[verdict.advice] && <p className="text-sm text-ink mt-2">{S.advice[verdict.advice]}</p>}
          </div></div>
        </div>}
        {rows.length > 0 && <ul className="mt-5 space-y-2">{rows.map((r) => <li key={r.n} className="card px-4 py-3 flex items-center gap-3 text-sm">
          <span className="font-medium text-ink-strong">{S.server(r.n)}</span>
          <span className="ml-auto text-right text-ink-soft">
            {r.state === 'wait' && S.waiting}
            {r.state === 'run' && <span className="inline-flex items-center gap-2"><Spinner />{r.live ? `${fr(r.live.toFixed(1))} Mbit/s` : S.measuring}</span>}
            {r.state === 'done' && <span><b className="text-ink-strong">{fr(r.mbps)} Mbit/s</b> · {r.latency_ms} ms</span>}
            {r.state === 'error' && <span className="text-amber-400">{r.error === 'busy' ? S.busy : S.failed}</span>}
          </span>
        </li>)}</ul>}
      </>}
    </main>
  </div>;
}
