// Audience → En direct : connexions actives par chaîne / serveur / pays / appareil, bande passante (rafraîchi toutes les 10 s)
import { t } from '../../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Radio, Users, Gauge, Server, Globe2, Clock } from 'lucide-react';
import { get, fmtBps, fmtDuration } from '../../lib/api.js';
import { Badge } from '../../components/ui.jsx';
import { useAudience, Loaded, KpiCard, Section, SortTable, fmtNum, deviceLabel, Thumb, Bar } from './common.jsx';
import { BarList, Donut } from './charts.jsx';

export default function Live() {
  const { owner, refresh, admin } = useAudience();
  const scope = owner ? `?owner_id=${owner}` : '';
  const [data, setData] = useState(null); const [error, setError] = useState(null); const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    let alive = true;
    const load = () => { setLoading(true); get(`/stats/live${scope}`).then((d) => { if (alive) { setData(d); setError(null); } }).catch((e) => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); }); };
    load();
    const timer = auto ? setInterval(load, 10000) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [scope, refresh, auto]);
  return <Loaded loading={loading} error={error} data={data}>{(d) => {
    const maxConn = d.by_stream[0]?.connections || 1;
    const connCols = [
      { key: 'username', label: t('Line'), className: 'font-mono' },
      { key: 'name', label: t('Contenu'), render: (r) => <span className="inline-flex items-center gap-2">{r.type === 'live' ? <Badge color="green" dot>{t('Live')}</Badge> : <Badge color="purple">{r.type === 'movie' ? t('Film') : r.type === 'series' ? t('Série') : r.type}</Badge>}<span className="truncate">{r.name}</span></span> },
      { key: 'country', label: t('Pays'), render: (r) => r.country || '—' },
      { key: 'isp', label: t('FAI'), className: 'text-slate-400 max-w-[180px] truncate', render: (r) => r.isp || '—' },
      { key: 'device', label: t('Appareil'), render: (r) => deviceLabel(r.device) },
      { key: 'server', label: t('Serveur'), render: (r) => r.server || '—' },
      ...(admin ? [{ key: 'ip', label: 'IP', className: 'font-mono text-xs' }] : []),
      { key: 'started', label: t('Durée'), align: 'right', render: (r) => (r.started ? fmtDuration((d.at - r.started) / 1000) : '—'), csv: (r) => (r.started ? Math.round((d.at - r.started) / 1000) : '') },
    ];
    return <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2 text-xs text-slate-500">
        <span className="inline-flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${auto ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />{t('Instantané à {0}', new Date(d.at).toLocaleTimeString())}{auto ? ` · ${t('actualisation toutes les 10 s')}` : ''}</span>
        <label className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />{t('Actualisation automatique')}</label>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard icon={Radio} label={t('Connexions actives')} value={fmtNum(d.total)} sub={d.datacenter ? t('{0} depuis un datacenter / VPN', d.datacenter) : undefined} color="text-emerald-400" />
        <KpiCard icon={Users} label={t('Lines connectées')} value={fmtNum(d.lines)} sub={t('{0} en live · {1} en VOD', fmtNum(d.by_type.find((x) => x.key === 'live')?.connections || 0), fmtNum(d.by_type.filter((x) => x.key !== 'live').reduce((s, x) => s + x.connections, 0)))} color="text-sky-400" />
        <KpiCard icon={Gauge} label={t('Bande passante')} value={d.bandwidth.measured_out_bps != null ? fmtBps(d.bandwidth.measured_out_bps) : fmtBps(d.bandwidth.estimated_bps)} sub={d.bandwidth.measured_out_bps != null ? t('mesurée (sortant, tous serveurs) · ~{0} estimée', fmtBps(d.bandwidth.estimated_bps)) : t('estimée d\'après le débit des chaînes')} color="text-pink-400" />
        <KpiCard icon={Clock} label={t('Durée moyenne')} value={fmtDuration(d.avg_duration)} sub={t('des connexions en cours')} color="text-amber-400" />
      </div>
      <div className="grid lg:grid-cols-3 gap-4">
        <Section title={t('Par chaîne')} sub={t('Connexions en cours')} className="lg:col-span-2">
          {d.by_stream.length ? <ul className="space-y-2">{d.by_stream.slice(0, 15).map((s) => <li key={s.key} className="flex items-center gap-3 text-sm min-w-0"><Thumb src={s.logo} /><div className="flex-1 min-w-0"><div className="flex items-center gap-2"><span className="truncate font-medium">{s.label}</span>{s.category && <span className="text-[11px] text-slate-500 truncate">{s.category}</span>}<span className="ml-auto tabular-nums text-xs">{s.connections} <span className="text-slate-500">· {s.lines} {t('lines')}{s.kbps ? ` · ${fmtBps(s.kbps * 1000)}` : ''}</span></span></div><Bar v={s.connections} max={maxConn} /></div></li>)}</ul> : <div className="text-sm text-slate-500 py-8 text-center">{t('Aucune connexion active')}</div>}
        </Section>
        <Section title={t('Par pays')} sub={t('GeoIP des connexions')}><Donut data={d.by_country.map((c) => ({ name: c.key, value: c.connections }))} height={150} /></Section>
      </div>
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
        <Section title={<span className="inline-flex items-center gap-2"><Server size={15} />{t('Par serveur')}</span>}>
          <BarList rows={d.by_server.map((s) => ({ label: s.label, value: s.connections, sub: s.kbps ? `~${fmtBps(s.kbps * 1000)}` : undefined }))} empty={t('Aucune connexion active')} />
          {d.bandwidth.servers?.length > 0 && <ul className="mt-3 text-xs text-slate-400 space-y-1">{d.bandwidth.servers.map((s) => <li key={s.id} className="flex justify-between gap-2"><span>{s.name} <span className="text-slate-500 uppercase">{s.type}</span></span><span className="tabular-nums">↑ {fmtBps(s.net_out_bps)} · {s.clients} {t('clients')} · CPU {Math.round(s.cpu)} %</span></li>)}</ul>}
        </Section>
        <Section title={t('Par appareil')}><BarList rows={d.by_device.map((x) => ({ label: deviceLabel(x.key), value: x.connections }))} empty={t('Aucune connexion active')} /></Section>
        <Section title={<span className="inline-flex items-center gap-2"><Globe2 size={15} />{t('Par fournisseur d\'accès')}</span>}><BarList rows={d.by_isp.map((x) => ({ label: x.label, value: x.connections }))} empty={t('Aucune connexion active')} /></Section>
      </div>
      <SortTable title={t('Connexions')} sub={t('{0} plus récentes', 200)} columns={connCols} rows={d.connections} csvName={`connexions-${new Date(d.at).toISOString().slice(0, 16).replace(/[:T]/g, '-')}`} defaultSort={{ key: 'started', dir: 'desc' }} rank={false} emptyText={t('Aucune connexion active')} />
    </div>;
  }}</Loaded>;
}
