import { t } from '../lib/i18n.js';
import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell } from 'recharts';
import WorldMap, { countryName } from '../components/WorldMap.jsx';
import { Users, Radio, Tv, Film, Server, Cpu, AlertTriangle, Clock, Coins, Activity, Globe2, HardDriveDownload, Gauge } from 'lucide-react';
import { get, post, fmtBps, fmtBytes, fmtDuration, fmtDate } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useRealtime } from '../lib/ws.js';
import { StatCard, Badge, StatusBadge, Spinner, useToast } from '../components/ui.jsx';

export default function Dashboard() {
  const { hasRole, hasPerm, user } = useAuth();
  const [d, setD] = useState(null);
  const [logs, setLogs] = useState([]);
  const toast = useToast();
  const load = useCallback(async () => { try { const r = await get('/dashboard'); setD({ ...r, connections: r.connections || [], servers: r.servers || [], lines: r.lines || {}, streams: r.streams || {}, vod: r.vod || {} }); setLogs((r.logs || []).filter(Boolean)); } catch (e) { toast.error(e); } }, []);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  useRealtime((m) => {
    if (m.type === 'log' && m.data) setLogs((l) => [m.data, ...l].slice(0, 30));
    if (m.type === 'tick' && d && Array.isArray(m.data?.servers)) setD((x) => (x && Array.isArray(x.servers) ? { ...x, servers: m.data.servers.map((s) => ({ ...(x.servers.find((y) => y.id === s.id) || {}), ...s, online: !!s.stats })) } : x));
  });
  if (!d) return <div className="flex justify-center py-20"><Spinner /></div>;
  const admin = hasRole('admin');
  const totalOut = d.servers?.reduce((a, s) => a + (s.stats?.net_out_bps || 0), 0) || 0;
  const totalIn = d.servers?.reduce((a, s) => a + (s.stats?.net_in_bps || 0), 0) || 0;
  const h24 = d.history24 || []; const sparkOf = (k) => h24.slice(-48).map((h) => Number(h[k]) || 0);
  const trend = (k) => { const v = sparkOf(k); if (v.length < 12) return null; const a = v.slice(0, Math.floor(v.length / 2)), b = v.slice(Math.floor(v.length / 2)); const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length; if (!ma) return null; const p = Math.round(((mb - ma) / ma) * 100); return `${p > 0 ? '+' : ''}${p}%`; };
  const traffic = d.traffic || {}; const days = (traffic.days || []).map((x) => ({ d: new Date(x.d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' }), out: Number(x.bytes_out) || 0, in: Number(x.bytes_in) || 0, peak: Number(x.peak_clients) || 0 }));
  const countries = Object.entries(d.countries || {}).sort((a, b) => b[1] - a[1]); const totalGeo = countries.reduce((a, [, n]) => a + n, 0);
  const CONT = { EU: ['FR','BE','CH','DE','ES','IT','GB','PT','NL','LU','AT','IE','SE','NO','DK','FI','GR','CZ','HU','PL','RO','UA','RU','TR','BG','HR','RS','SK','SI','LT','LV','EE','IS','MC','AD','MT','CY','BA','MK','ME','AL','MD','BY'], AF: ['MA','DZ','TN','SN','CI','CM','CD','CG','MG','MU','RE','YT','EG','ZA','NG','GH','KE','ML','BF','GA','TG','BJ','GN','NE','TD','KM','DJ','ET','TZ','UG','RW','AO','MZ','ZM','ZW','LY','SD','SO','MR','GM','GW','SL','LR','BI','ER','NA','BW','LS','SZ','CV','ST','GQ','CF','SS'], AS: ['CN','JP','IN','KR','SG','MY','TH','VN','ID','PH','AE','SA','QA','IL','LB','JO','IQ','IR','PK','BD','LK','KZ','UZ','HK','TW','KW','BH','OM','YE','SY','AF','MM','KH','LA','NP','MN','AZ','AM','GE','TM','KG','TJ','BN','MV','TL','MO','PS'], NA: ['US','CA','MX','HT','GP','MQ','GT','HN','SV','NI','CR','PA','CU','DO','JM','PR','BS','BB','TT','BZ','GL','BM','KY','VG','VI','AG','LC','VC','GD','KN','DM','AW','CW','SX','MS','AI','PM'], SA: ['BR','AR','CL','CO','PE','VE','EC','BO','PY','UY','GF','SR','GY','FK'], OC: ['AU','NZ','PF','NC','FJ','PG','WS','TO','VU','SB','WF','GU','MP','AS','FM','PW','MH','KI','NR','TV'] };
  const contName = { EU: t('Europe'), AF: t('Afrique'), AS: t('Asie'), NA: t('Amérique du Nord'), SA: t('Amérique du Sud'), OC: t('Océanie'), XX: t('Autres') };
  const byCont = {}; for (const [k, n] of countries) { const c = Object.keys(CONT).find((x) => CONT[x].includes(k)) || 'XX'; byCont[c] = (byCont[c] || 0) + n; }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <StatCard to={admin ? '/connections' : undefined} icon={Radio} tone="emerald" label={t('Connexions actives')} value={d.connections_total ?? d.connections.length} delta={admin ? trend('clients') : null} spark={admin ? sparkOf('clients') : null} />
        <StatCard to="/lines?status=active" icon={Users} tone="sky" label={t('Lines actives')} value={d.lines.active} sub={t('{0} au total · {1} expirées', d.lines.total, d.lines.expired)} />
        <StatCard to="/lines?status=expiring_7d" icon={Clock} tone="amber" label={t('Expirent sous 7j')} value={d.lines.expiring_soon} />
        {admin ? <>
          <StatCard to="/streams" icon={Tv} tone={d.streams.errors ? 'red' : 'indigo'} label={t('Streams en ligne')} value={`${d.streams.running}/${d.streams.enabled}`} sub={d.streams.errors ? `${d.streams.errors} en erreur` : 'aucune erreur'} />
          <StatCard to="/movies" icon={Film} tone="violet" label="VOD" value={d.vod.movies + d.vod.series} sub={t('{0} films · {1} séries · {2} épisodes', d.vod.movies, d.vod.series, d.vod.episodes)} />
          <StatCard to="/servers" icon={Activity} tone="pink" label={t('Bande passante')} value={`↑ ${fmtBps(totalOut)}`} sub={`↓ ${fmtBps(totalIn)}`} delta={trend('net_out')} spark={sparkOf('net_out')} />
        </> : <>
          <StatCard icon={Coins} tone="amber" label={t('Mes crédits')} value={d.me?.credits ?? user.credits} />
          <StatCard to="/lines" icon={Users} tone="sky" label={t('Essais')} value={d.lines.trial} />
        </>}
      </div>

      {admin && <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <StatCard icon={HardDriveDownload} tone="pink" label={t('Trafic sortant aujourd\'hui')} value={fmtBytes(Number(traffic.today_out) || 0)} sub={t('depuis minuit, tous serveurs')} />
        <StatCard icon={HardDriveDownload} tone="violet" label={t('Trafic sortant 30 jours')} value={fmtBytes(Number(traffic.month_out) || 0)} sub={t('↓ {0} entrant', fmtBytes(Number(traffic.month_in) || 0))} />
        <StatCard icon={Gauge} tone="indigo" label={t('Total depuis le')} value={traffic.since ? new Date(traffic.since).toLocaleDateString('fr-FR') : '—'} sub={t('{0} envoyés au total', fmtBytes(Number(traffic.all_out) || 0))} />
        <StatCard icon={Globe2} tone="sky" label={t('Pays représentés')} value={countries.length} sub={countries[0] ? t('n°1 : {0} ({1})', countryName(countries[0][0]), countries[0][1]) : t('aucune connexion géolocalisée')} />
      </div>}

      {admin && (
        <div className="grid lg:grid-cols-3 gap-4">
          <div className="card p-4 lg:col-span-2 min-w-0">
            <div className="flex items-center justify-between mb-3"><h3 className="font-medium">{t('Activité (24 h)')}</h3><span className="text-xs text-slate-500">{t('clients · débit sortant · débit entrant, tous serveurs')}</span></div>
            <div className="h-64">
              <ResponsiveContainer>
                <AreaChart data={h24.map((h) => ({ t: new Date(h.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }), clients: h.clients, out: Math.round((h.net_out || 0) / 1e6), in: Math.round((h.net_in || 0) / 1e6) }))}>
                  <defs>
                    <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#8b5cf6" stopOpacity={.55} /><stop offset="100%" stopColor="#8b5cf6" stopOpacity={0} /></linearGradient>
                    <linearGradient id="g2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#38bdf8" stopOpacity={.5} /><stop offset="100%" stopColor="#38bdf8" stopOpacity={0} /></linearGradient>
                    <linearGradient id="g3" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#f472b6" stopOpacity={.4} /><stop offset="100%" stopColor="#f472b6" stopOpacity={0} /></linearGradient>
                    <linearGradient id="s1" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor="#a78bfa" /><stop offset="100%" stopColor="#6366f1" /></linearGradient>
                    <linearGradient id="s2" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor="#22d3ee" /><stop offset="100%" stopColor="#3b82f6" /></linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgb(var(--c-line))" strokeDasharray="3 3" />
                  <XAxis dataKey="t" stroke="#64748b" fontSize={11} minTickGap={50} /><YAxis yAxisId="l" stroke="#64748b" fontSize={11} /><YAxis yAxisId="r" orientation="right" stroke="#64748b" fontSize={11} unit=" Mb" />
                  <Tooltip contentStyle={{ background: 'rgb(var(--c-bg2))', border: '1px solid rgb(var(--c-line))', borderRadius: 10, fontSize: 12 }} />
                  <Area yAxisId="l" type="monotone" dataKey="clients" name="Clients" stroke="url(#s1)" fill="url(#g1)" strokeWidth={2.2} dot={false} />
                  <Area yAxisId="r" type="monotone" dataKey="out" name="Sortant (Mbps)" stroke="url(#s2)" fill="url(#g2)" strokeWidth={2.2} dot={false} />
                  <Area yAxisId="r" type="monotone" dataKey="in" name="Entrant (Mbps)" stroke="#f472b6" fill="url(#g3)" strokeWidth={1.6} dot={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="card p-4">
            <Link to="/servers" className="font-medium mb-3 flex items-center gap-2 hover:text-accent"><Server size={16} />{t('Serveurs')}<span className="ml-auto text-xs text-slate-500">{t('Gérer →')}</span></Link>
            <div className="space-y-3">
              {d.servers.map((s) => (
                <Link key={s.id} to={`/servers?id=${s.id}`} className="block bg-bg-3 rounded-lg p-3 hover:ring-1 hover:ring-accent/60 transition">
                  <div className="flex items-center justify-between"><div className="font-medium text-sm">{s.name} <span className="text-xs text-slate-500 uppercase">{s.type}</span></div><StatusBadge status={s.online || s.stats ? 'online' : 'offline'} /></div>
                  {s.stats && <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-400">
                    <Meter label="CPU" pct={s.stats.cpu} /><Meter label="RAM" pct={Math.round((s.stats.ram_used / s.stats.ram_total) * 100)} />
                    <span>↑ {fmtBps(s.stats.net_out_bps)}</span><span>↓ {fmtBps(s.stats.net_in_bps)}</span>
                    <span>{s.stats.clients} clients</span><span>{s.stats.streams_running} streams</span>
                    <span className="col-span-2">{t('Uptime')} {fmtDuration(s.stats.uptime)} · FFmpeg {s.stats.ffmpeg_version || '?'}</span>
                  </div>}
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}

      {admin && (
        <div className="grid lg:grid-cols-3 gap-4">
          <div className="card p-4 lg:col-span-2 min-w-0">
            <div className="flex items-center justify-between mb-2"><h3 className="font-medium flex items-center gap-2"><Globe2 size={16} className="text-sky-400" />{t('Spectateurs dans le monde')}</h3><span className="text-xs text-slate-500">{t('{0} connexion(s) géolocalisée(s)', totalGeo)}</span></div>
            <WorldMap counts={d.countries || {}} />
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-1 mt-2 text-xs">
              {Object.entries(byCont).sort((a, b) => b[1] - a[1]).map(([c, n]) => <div key={c} className="flex items-center justify-between gap-2"><span className="flex items-center gap-1.5 text-slate-300"><span className="w-2 h-2 rounded-full bg-accent" />{contName[c]}</span><span className="text-slate-400 font-mono">{totalGeo ? Math.round((n / totalGeo) * 100) : 0}%</span></div>)}
            </div>
          </div>
          <div className="card p-4 min-w-0">
            <div className="flex items-center justify-between mb-2"><h3 className="font-medium">{t('Trafic sortant (7 jours)')}</h3><span className="text-xs text-slate-500">{t('par jour')}</span></div>
            <div className="h-44">
              <ResponsiveContainer>
                <BarChart data={days} barCategoryGap="25%">
                  <defs><linearGradient id="gb" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#a78bfa" /><stop offset="100%" stopColor="#4c6eff" stopOpacity=".6" /></linearGradient></defs>
                  <CartesianGrid stroke="rgb(var(--c-line))" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="d" stroke="#64748b" fontSize={11} /><YAxis stroke="#64748b" fontSize={11} tickFormatter={(v) => fmtBytes(v).replace(/\.\d+/, '')} width={52} />
                  <Tooltip cursor={{ fill: 'rgb(var(--c-bg3))' }} contentStyle={{ background: 'rgb(var(--c-bg2))', border: '1px solid rgb(var(--c-line))', borderRadius: 10, fontSize: 12 }} formatter={(v, n) => [fmtBytes(v), n === 'out' ? t('Sortant') : t('Entrant')]} />
                  <Bar dataKey="out" fill="url(#gb)" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-3 space-y-1 text-xs max-h-40 overflow-y-auto">
              {countries.slice(0, 8).map(([k, n]) => <div key={k} className="flex items-center gap-2"><span className="w-7 font-mono text-slate-500">{k}</span><span className="flex-1 truncate text-slate-300">{countryName(k)}</span><div className="w-24 h-1.5 bg-bg-4 rounded overflow-hidden"><div className="h-full bg-gradient-to-r from-sky-400 to-violet-500" style={{ width: `${Math.round((n / (countries[0]?.[1] || 1)) * 100)}%` }} /></div><span className="w-8 text-right font-mono text-slate-400">{n}</span></div>)}
              {!countries.length && <div className="text-slate-500">{t('Aucune connexion active')}</div>}
            </div>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        {hasPerm('conn_view') && <div className="card">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between"><h3 className="font-medium">{t('Connexions en cours')}</h3><Link to={admin ? '/connections' : '/lines'} className="text-xs text-accent hover:underline">{t('Tout voir')}</Link></div>
          <div className="overflow-x-auto max-h-[36rem] overflow-y-auto">
            <table className="w-full text-sm">
              <thead><tr><th className="th">{t('Line')}</th><th className="th">{t('Contenu')}</th><th className="th">IP</th><th className="th">{t('Depuis')}</th></tr></thead>
              <tbody>{[...d.connections].sort((a, b) => Number(b.started) - Number(a.started)).slice(0, 100).map((c) => (
                <tr key={c.connId} className="hover:bg-bg-3/60"><td className="td font-mono text-xs">{c.username}</td><td className="td truncate max-w-[200px]">{c.stream_name || c.type}<span className="text-slate-500 text-xs ml-1">.{c.container}</span></td><td className="td font-mono text-xs">{c.ip}{c.country && <span className="ml-1 text-slate-500">{c.country}</span>}</td><td className="td text-xs text-slate-400">{fmtDuration((Date.now() - c.started) / 1000)}</td></tr>
              ))}</tbody>
            </table>
            {!d.connections.length && <div className="text-center text-slate-500 text-sm py-8">{t('Aucune connexion active')}</div>}
          </div>
        </div>}
        {admin && (
          <div className="card">
            <div className="px-4 py-3 border-b border-line flex items-center justify-between"><h3 className="font-medium">{t('Derniers logs')}</h3><Link to="/logs" className="text-xs text-accent hover:underline">{t('Tout voir')}</Link></div>
            <div className="max-h-80 overflow-y-auto divide-y divide-line/60">
              {logs.map((l) => (
                <div key={l.id} className="px-4 py-2 text-xs flex gap-2">
                  <span className="text-slate-500 shrink-0 font-mono">{new Date(l.created_at).toLocaleTimeString('fr-FR')}</span>
                  <Badge color={l.level === 'error' ? 'red' : l.level === 'warn' ? 'yellow' : 'gray'}>{l.source}</Badge>
                  <span className="text-slate-300 break-all">{typeof l.message === 'string' ? l.message : JSON.stringify(l.message)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {admin && d.topStreams?.length > 0 && (
        <div className="card">
          <div className="px-4 py-3 border-b border-line"><h3 className="font-medium">{t('Streams les plus regardés')}</h3></div>
          <div className="divide-y divide-line/60">{d.topStreams.map((s) => <div key={s.id} className="px-4 py-2 text-sm flex items-center gap-3"><StatusBadge status={s.status} /><span className="flex-1 truncate">{s.name}</span><span className="text-slate-400 text-xs">{s.bitrate_kbps ? `${s.bitrate_kbps} kbps` : ''}</span><Badge color="blue">{s.clients} clients</Badge></div>)}</div>
        </div>
      )}
    </div>
  );
}

function Meter({ label, pct }) {
  const p = Math.min(100, Math.max(0, Number(pct) || 0));
  return <div><div className="flex justify-between"><span>{label}</span><span>{p}%</span></div><div className="h-1.5 bg-bg-4 rounded mt-0.5"><div className={`h-full rounded ${p > 85 ? 'bg-red-500' : p > 60 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${p}%` }} /></div></div>;
}
