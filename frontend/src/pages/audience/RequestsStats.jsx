// Audience → Demandes : demandes clients par statut / type / mois, délai de traitement, titres les plus demandés
import { t } from '../../lib/i18n.js';
import { Link } from 'react-router-dom';
import { Inbox, Hourglass, CheckCircle2, Timer } from 'lucide-react';
import { Badge } from '../../components/ui.jsx';
import { STATUS, KIND_LABEL } from '../Requests.jsx';
import { useStats, Loaded, KpiCard, Section, SortTable, fmtNum, fmtDelay, fmtMonthLabel, fmtDayLabel, Thumb } from './common.jsx';
import { Bars, Donut, TrendChart } from './charts.jsx';

const statusLabel = (s) => STATUS.find(([v]) => v === s)?.[1] || s;
const statusColor = (s) => STATUS.find(([v]) => v === s)?.[2] || 'gray';
const kindLabel = (k) => (KIND_LABEL[k] ? KIND_LABEL[k].filter(Boolean).join(' · ') : k);

export default function RequestsStats() {
  const st = useStats('requests');
  return <Loaded {...st}>{(d) => {
    const c = d.totals;
    return <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard icon={Inbox} label={t('Demandes')} value={fmtNum(c.total)} sub={t('{0} lines à l\'origine', fmtNum(c.lines))} color="text-violet-400" />
        <KpiCard icon={Hourglass} label={t('En attente')} value={fmtNum(c.pending)} sub={c.pending_age != null ? t('depuis {0} en moyenne', fmtDelay(c.pending_age)) : undefined} color="text-amber-400" />
        <KpiCard icon={CheckCircle2} label={t('Résolues')} value={fmtNum(c.done)} sub={t('{0} indisponibles', fmtNum(c.unavailable))} color="text-emerald-400" />
        <KpiCard icon={Timer} label={t('Délai de traitement')} value={fmtDelay(c.avg_delay)} sub={c.median_delay != null ? t('moyen · médiane {0}', fmtDelay(c.median_delay)) : t('entre création et changement de statut')} color="text-sky-400" />
      </div>
      <div className="grid lg:grid-cols-3 gap-4">
        <Section title={t('Par mois')} sub={t('Ajouts, bugs et demandes résolues')} className="lg:col-span-2">
          {d.by_month.length ? <Bars data={d.by_month} xKey="month" xFormat={fmtMonthLabel} series={[{ key: 'adds', name: t('Ajouts'), color: '#8b5cf6', stack: 'a' }, { key: 'bugs', name: t('Bugs'), color: '#f59e0b', stack: 'a' }, { key: 'done', name: t('Résolues'), color: '#10b981' }]} /> : <div className="text-sm text-slate-500 py-8 text-center">{t('Aucune demande sur cette période')}</div>}
        </Section>
        <Section title={t('Par statut')}><Donut data={d.by_status.map((s) => ({ name: statusLabel(s.status), value: s.n }))} height={150} /></Section>
      </div>
      {d.by_day.length > 1 && <Section title={t('Par jour')}><TrendChart data={d.by_day} xFormat={fmtDayLabel} height={160} series={[{ key: 'n', name: t('Demandes'), color: '#8b5cf6' }]} /></Section>}
      <div className="grid lg:grid-cols-2 gap-4">
        <SortTable title={t('Par type')} columns={[{ key: 'kind', label: t('Type'), render: (r) => kindLabel(r.kind) }, { key: 'n', label: t('Demandes'), align: 'right' }, { key: 'pending', label: t('En attente'), align: 'right' }, { key: 'avg_delay', label: t('Délai moyen'), align: 'right', render: (r) => fmtDelay(r.avg_delay) }]} rows={d.by_kind} rowKey="kind" csvName={`demandes-types-${d.period.from}`} rank={false} />
        <SortTable title={t('Plateformes')} sub={t('Appareil déclaré par le client')} columns={[{ key: 'platform', label: t('Plateforme') }, { key: 'n', label: t('Demandes'), align: 'right' }]} rows={d.platforms} rowKey="platform" csvName={`demandes-plateformes-${d.period.from}`} rank={false} />
      </div>
      <SortTable title={t('Titres les plus demandés')} sub={t('Regroupés par titre (ajouts de films / séries, chaînes signalées)')} columns={[
        { key: 'title', label: t('Titre'), render: (r) => <div className="flex items-center gap-3 min-w-0"><Thumb src={r.poster} poster /><div className="min-w-0"><div className="font-medium truncate">{r.title}</div><div className="text-[11px] text-slate-500">{[kindLabel(r.kind), r.year].filter(Boolean).join(' · ')}</div></div></div> },
        { key: 'n', label: t('Demandes'), align: 'right' }, { key: 'lines', label: t('Lines'), align: 'right' },
        { key: 'status', label: t('Dernier statut'), render: (r) => <Badge color={statusColor(r.status)}>{statusLabel(r.status)}</Badge>, csv: (r) => r.status },
        { key: 'go', label: '', sortable: false, align: 'right', render: (r) => <Link to="/requests" className="text-xs text-accent hover:underline">{t('Voir')}</Link>, csv: () => '' },
      ]} rows={d.top_titles} csvName={`demandes-titres-${d.period.from}`} />
      <div className="grid lg:grid-cols-2 gap-4">
        <SortTable title={t('Lines les plus demandeuses')} columns={[{ key: 'username', label: t('Line'), className: 'font-mono' }, { key: 'n', label: t('Demandes'), align: 'right' }, { key: 'pending', label: t('En attente'), align: 'right' }]} rows={d.top_lines} csvName={`demandes-lines-${d.period.from}`} />
        <SortTable title={t('Chaînes signalées')} sub={t('Bugs de chaîne par chaîne')} columns={[{ key: 'name', label: t('Chaîne') }, { key: 'n', label: t('Signalements'), align: 'right' }]} rows={d.bug_channels} csvName={`chaines-signalees-${d.period.from}`} emptyText={t('Aucun signalement')} />
      </div>
    </div>;
  }}</Loaded>;
}
