// Audience → Chaînes : top chaînes, catégories, heatmap 7 j × 24 h, répartition horaire, redémarrages
import { t } from '../../lib/i18n.js';
import { useState } from 'react';
import { Tv, Users, Clock, EyeOff } from 'lucide-react';
import { Badge } from '../../components/ui.jsx';
import { useStats, Loaded, KpiCard, Section, SortTable, fmtWatch, fmtNum, Bar, Thumb, fmtDelay } from './common.jsx';
import { Heatmap, HourBars, Donut } from './charts.jsx';

export default function Channels() {
  const [top, setTop] = useState(50);
  const st = useStats('channels', `&top=${top}`);
  const [metric, setMetric] = useState('seconds');
  return <Loaded {...st}>{(d) => {
    const maxSec = d.channels[0]?.seconds || 1;
    const columns = [
      { key: 'name', label: t('Chaîne'), render: (r) => <div className="flex items-center gap-3 min-w-0"><Thumb src={r.logo} /><div className="min-w-0"><div className="font-medium truncate">{r.name || `#${r.id}`}</div>{r.category && <div className="text-[11px] text-slate-500 truncate">{r.category}</div>}</div></div>, csv: (r) => r.name || `#${r.id}` },
      { key: 'seconds', label: t('Temps regardé'), render: (r) => <div className="w-48"><span className="font-mono text-xs">{fmtWatch(r.seconds)}</span><Bar v={r.seconds} max={maxSec} /></div> },
      { key: 'share', label: t('Part'), align: 'right', render: (r) => `${r.share} %` },
      { key: 'viewers', label: t('Spectateurs'), align: 'right' },
      { key: 'sessions', label: t('Sessions'), align: 'right', render: (r) => fmtNum(r.sessions) },
      { key: 'avg_session', label: t('Session moy.'), align: 'right', render: (r) => (r.avg_session ? fmtDelay(r.avg_session) : '—') },
      { key: 'last_at', label: t('Dernier visionnage'), render: (r) => (r.last_at ? new Date(r.last_at).toLocaleDateString() : '—'), csv: (r) => r.last_at || '' },
      { key: 'status', label: t('État'), sortable: false, render: (r) => (r.enabled === false ? <Badge color="gray">{t('Désactivée')}</Badge> : r.status === 'running' ? <Badge color="green" dot>{t('En ligne')}</Badge> : r.status ? <Badge color="yellow">{r.status}</Badge> : null), csv: (r) => r.status || '' },
    ];
    return <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard icon={Clock} label={t('Temps live')} value={fmtWatch(d.total_seconds)} />
        <KpiCard icon={Tv} label={t('Chaînes regardées')} value={fmtNum(d.channels_watched)} sub={d.unwatched_channels != null ? t('{0} chaînes actives jamais regardées', fmtNum(d.unwatched_channels)) : undefined} color="text-sky-400" />
        <KpiCard icon={Users} label={t('Spectateurs')} value={fmtNum(d.viewers)} sub={t('lines distinctes')} color="text-emerald-400" />
        <KpiCard icon={EyeOff} label={t('Top 3')} value={`${Math.round(d.channels.slice(0, 3).reduce((s, c) => s + c.share, 0))} %`} sub={t('du temps live sur 3 chaînes')} color="text-amber-400" />
      </div>
      <SortTable title={t('Top chaînes')} sub={t('Temps cumulé sur les mois couverts par la période ; sessions sur la période exacte')} columns={columns} rows={d.channels} csvName={`chaines-${d.period.from}-${d.period.to}`} defaultSort={{ key: 'seconds', dir: 'desc' }}
        right={<select className="input !w-auto !py-1 text-xs" value={top} onChange={(e) => setTop(Number(e.target.value))}>{[20, 50, 100].map((n) => <option key={n} value={n}>Top {n}</option>)}</select>} />
      <div className="grid lg:grid-cols-2 gap-4">
        <Section title={t('Par catégorie')} sub={t('Temps regardé par catégorie de chaîne')}><Donut data={d.categories.map((c) => ({ name: c.name, value: c.seconds }))} unit="time" height={180} /></Section>
        <Section title={t('Répartition horaire')} sub={t('Temps cumulé par heure (tous jours)')}><HourBars hours={d.hours} height={120} /></Section>
      </div>
      <Section title={t('Heures d\'écoute')} sub={t('Jour de la semaine × heure, à partir des sessions live de la période')}
        right={<div className="flex rounded-lg border border-line overflow-hidden text-xs">{[['seconds', t('Temps')], ['sessions', t('Sessions')]].map(([k, l]) => <button key={k} type="button" className={`px-2.5 py-1 ${metric === k ? 'bg-accent text-white' : 'hover:bg-bg-3 text-slate-300'}`} onClick={() => setMetric(k)}>{l}</button>)}</div>}>
        <Heatmap cells={d.heatmap} metric={metric} />
      </Section>
      {d.categories.length > 0 && <SortTable title={t('Catégories')} columns={[{ key: 'name', label: t('Catégorie') }, { key: 'seconds', label: t('Temps regardé'), render: (r) => fmtWatch(r.seconds) }, { key: 'share', label: t('Part'), align: 'right', render: (r) => `${r.share} %` }, { key: 'channels', label: t('Chaînes'), align: 'right' }, { key: 'viewers', label: t('Spectateurs'), align: 'right' }]} rows={d.categories} rowKey="name" csvName={`categories-live-${d.period.from}`} />}
      {d.restarts?.length > 0 && <SortTable title={t('Chaînes les plus redémarrées')} sub={t('Redémarrages FFmpeg sur la période (fiabilité des sources)')} columns={[{ key: 'name', label: t('Chaîne'), render: (r) => r.name || `#${r.id}` }, { key: 'restarts', label: t('Redémarrages'), align: 'right' }]} rows={d.restarts} csvName={`redemarrages-${d.period.from}`} />}
    </div>;
  }}</Loaded>;
}
