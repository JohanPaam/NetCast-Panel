// Audience → VOD : top films / séries, nouveautés les plus vues, catégories, taux de complétion
import { t } from '../../lib/i18n.js';
import { useState } from 'react';
import { Film, Clapperboard, Sparkles, Gauge, Library } from 'lucide-react';
import { Badge } from '../../components/ui.jsx';
import { useStats, Loaded, KpiCard, Section, SortTable, fmtWatch, fmtNum, Bar, Thumb } from './common.jsx';
import { Donut } from './charts.jsx';

export default function Vod() {
  const [top, setTop] = useState(50);
  const st = useStats('vod', `&top=${top}`);
  return <Loaded {...st}>{(d) => {
    const maxM = d.top_movies[0]?.launches || 1, maxS = d.top_series[0]?.launches || 1;
    const movieCols = [
      { key: 'name', label: t('Film'), render: (r) => <div className="flex items-center gap-3 min-w-0"><Thumb src={r.poster} poster /><div className="min-w-0"><div className="font-medium truncate">{r.name || `#${r.id}`}</div><div className="text-[11px] text-slate-500 truncate">{[r.year, r.category].filter(Boolean).join(' · ')}</div></div></div>, csv: (r) => r.name || `#${r.id}` },
      { key: 'launches', label: t('Lancements'), render: (r) => <div className="w-40"><span className="font-mono text-xs">{fmtNum(r.launches)}×</span><Bar v={r.launches} max={maxM} color="bg-pink-500" /></div> },
      { key: 'viewers', label: t('Spectateurs'), align: 'right' },
      { key: 'seconds', label: t('Temps relayé'), align: 'right', render: (r) => (r.seconds ? fmtWatch(r.seconds) : '—') },
      { key: 'completion', label: t('Complétion'), align: 'right', render: (r) => (r.completion != null ? `${Math.round(r.completion * 100)} %` : '—'), csv: (r) => (r.completion != null ? Math.round(r.completion * 100) : '') },
      { key: 'added_at', label: t('Ajouté le'), render: (r) => (r.added_at ? <span className="inline-flex items-center gap-1">{new Date(r.added_at).toLocaleDateString()}{Date.now() - new Date(r.added_at) < 30 * 86400e3 && <Badge color="green">{t('Nouveau')}</Badge>}</span> : '—'), csv: (r) => r.added_at || '' },
      { key: 'last_at', label: t('Dernier visionnage'), render: (r) => (r.last_at ? new Date(r.last_at).toLocaleDateString() : '—'), csv: (r) => r.last_at || '' },
    ];
    const seriesCols = [
      { key: 'name', label: t('Série'), render: (r) => <div className="flex items-center gap-3 min-w-0"><Thumb src={r.poster} poster /><div className="min-w-0"><div className="font-medium truncate">{r.name || `#${r.id}`}</div><div className="text-[11px] text-slate-500 truncate">{[r.category, r.episodes ? t('{0} épisodes', r.episodes) : null].filter(Boolean).join(' · ')}</div></div></div>, csv: (r) => r.name || `#${r.id}` },
      { key: 'launches', label: t('Épisodes lancés'), render: (r) => <div className="w-40"><span className="font-mono text-xs">{fmtNum(r.launches)}</span><Bar v={r.launches} max={maxS} color="bg-violet-500" /></div> },
      { key: 'viewers', label: t('Spectateurs'), align: 'right' },
      { key: 'seconds', label: t('Temps relayé'), align: 'right', render: (r) => (r.seconds ? fmtWatch(r.seconds) : '—') },
      { key: 'added_at', label: t('Ajoutée le'), render: (r) => (r.added_at ? new Date(r.added_at).toLocaleDateString() : '—'), csv: (r) => r.added_at || '' },
      { key: 'last_at', label: t('Dernier visionnage'), render: (r) => (r.last_at ? new Date(r.last_at).toLocaleDateString() : '—'), csv: (r) => r.last_at || '' },
    ];
    return <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard icon={Film} label={t('Films lancés')} value={fmtNum(d.movie.launches)} sub={t('{0} films différents · {1} spectateurs', fmtNum(d.movie.items), fmtNum(d.movie.viewers))} color="text-pink-400" />
        <KpiCard icon={Clapperboard} label={t('Épisodes lancés')} value={fmtNum(d.series.launches)} sub={t('{0} séries différentes · {1} spectateurs', fmtNum(d.series.items), fmtNum(d.series.viewers))} color="text-violet-400" />
        <KpiCard icon={Gauge} label={t('Complétion moyenne')} value={d.completion ? `${Math.round(d.completion.rate * 100)} %` : '—'} sub={d.completion ? t('sur {0} films relayés avec durée connue', fmtNum(d.completion.samples)) : t('VOD relayée avec durée connue uniquement')} color="text-emerald-400" />
        <KpiCard icon={Library} label={t('Catalogue')} value={`${fmtNum(d.catalog.movies)} / ${fmtNum(d.catalog.series)}`} sub={t('films / séries · +{0} / +{1} sur 30 j', fmtNum(d.catalog.movies_30d), fmtNum(d.catalog.series_30d))} color="text-sky-400" />
      </div>
      {d.new_content.length > 0 && <Section title={<span className="inline-flex items-center gap-2"><Sparkles size={16} className="text-amber-300" />{t('Nouveautés les plus vues')}</span>} sub={t('Contenus ajoutés il y a moins de 30 jours')}>
        <div className="flex gap-3 overflow-x-auto pb-1">{d.new_content.map((n) => <div key={`${n.kind}-${n.id}`} className="w-28 shrink-0 text-xs">
          <div className="w-28 h-40 rounded-lg bg-bg-3 overflow-hidden flex items-center justify-center">{n.poster ? <img src={n.poster} alt="" loading="lazy" className="w-full h-full object-cover" onError={(e) => (e.target.style.display = 'none')} /> : (n.kind === 'movie' ? <Film size={24} className="text-slate-500" /> : <Clapperboard size={24} className="text-slate-500" />)}</div>
          <div className="font-medium truncate mt-1" title={n.name}>{n.name}</div><div className="text-slate-500">{n.kind === 'movie' ? t('{0} lancements', n.launches) : t('{0} épisodes', n.launches)} · {t('{0} spect.', n.viewers)}</div>
        </div>)}</div>
      </Section>}
      <div className="flex justify-end"><select className="input !w-auto !py-1 text-xs" value={top} onChange={(e) => setTop(Number(e.target.value))}>{[20, 50, 100].map((n) => <option key={n} value={n}>Top {n}</option>)}</select></div>
      <SortTable title={t('Top films')} columns={movieCols} rows={d.top_movies} csvName={`films-${d.period.from}-${d.period.to}`} defaultSort={{ key: 'launches', dir: 'desc' }} />
      <SortTable title={t('Top séries')} columns={seriesCols} rows={d.top_series} csvName={`series-${d.period.from}-${d.period.to}`} defaultSort={{ key: 'launches', dir: 'desc' }} />
      <div className="grid lg:grid-cols-2 gap-4">
        <Section title={t('Catégories de films')} sub={t('Lancements par catégorie')}><Donut data={d.categories_movies.map((c) => ({ name: c.name, value: c.launches }))} height={170} /></Section>
        <Section title={t('Catégories de séries')} sub={t('Épisodes lancés par catégorie')}><Donut data={d.categories_series.map((c) => ({ name: c.name, value: c.launches }))} height={170} /></Section>
      </div>
      <p className="text-xs text-slate-500">{t('Les contenus sont cumulés par mois : une période à cheval sur deux mois inclut les mois entiers concernés. Le taux de complétion n\'est calculable que pour les films relayés par le panel (durée connue) ; les lectures en direct source ne comptent qu\'en lancements.')}</p>
    </div>;
  }}</Loaded>;
}
