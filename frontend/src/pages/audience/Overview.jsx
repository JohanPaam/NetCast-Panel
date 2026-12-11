// Audience → Vue d'ensemble : totaux de la période + comparaison, série temporelle, répartitions, temps forts
import { t } from '../../lib/i18n.js';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Activity, Users, Film, Clapperboard, UserPlus, UserMinus, Inbox, Tv, Trophy, CalendarDays, Globe2 } from 'lucide-react';
import { useStats, Loaded, KpiCard, Section, fmtWatch, fmtNum, fmtDayLabel, WEEKDAYS, Thumb, CsvButton, exportCsv } from './common.jsx';
import { TrendChart, HourBars, Donut, BarList } from './charts.jsx';

export default function Overview() {
  const st = useStats('overview');
  const [metric, setMetric] = useState('seconds');
  return <Loaded {...st}>{(d) => {
    const c = d.totals, ch = d.change;
    const wd = WEEKDAYS();
    const seriesCols = [{ key: 'day', label: t('Jour') }, { key: 'seconds', label: t('Temps regardé (s)') }, { key: 'sessions', label: t('Sessions') }, { key: 'lines', label: t('Lines uniques') }, { key: 'launches', label: t('Lancements VOD') }, { key: 'ips', label: t('IP uniques') }];
    const kindRows = [{ name: t('Direct'), value: d.kinds.live?.seconds || 0 }, { name: t('Films'), value: d.kinds.movie?.seconds || 0 }, { name: t('Séries'), value: d.kinds.series?.seconds || 0 }];
    return <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard icon={Clock} label={t('Temps regardé')} value={fmtWatch(c.seconds)} delta={ch.seconds} sub={t('{0} en moyenne par line active', fmtWatch(d.highlights.avg_per_line))} />
        <KpiCard icon={Activity} label={t('Sessions')} value={fmtNum(c.sessions)} delta={ch.sessions} sub={t('{0} IP distinctes', fmtNum(c.ips))} color="text-sky-400" />
        <KpiCard icon={Users} label={t('Lines actives')} value={fmtNum(c.lines)} delta={ch.lines} sub={t('{0} actives sur {1} au total', fmtNum(d.fleet.active), fmtNum(d.fleet.total))} color="text-emerald-400" />
        <KpiCard icon={Film} label={t('Lancements VOD')} value={fmtNum(c.launches)} delta={ch.launches} sub={t('{0} films · {1} épisodes', fmtNum(d.kinds.movie?.launches || 0), fmtNum(d.kinds.series?.launches || 0))} color="text-pink-400" />
        <KpiCard icon={UserPlus} label={t('Nouvelles lines')} value={fmtNum(c.new_lines)} delta={ch.new_lines} sub={t('dont {0} essais', fmtNum(c.new_trials))} color="text-emerald-400" />
        <KpiCard icon={UserMinus} label={t('Lines expirées')} value={fmtNum(c.expired_lines)} delta={ch.expired_lines} invert sub={t('{0} expirent sous 7 jours', fmtNum(d.fleet.expiring_soon))} color="text-amber-400" />
        <KpiCard icon={Inbox} label={t('Demandes clients')} value={fmtNum(c.requests)} delta={ch.requests} color="text-violet-400" />
        <KpiCard icon={CalendarDays} label={t('Jours avec activité')} value={fmtNum(c.active_days)} delta={ch.active_days} sub={d.highlights.peak_hour != null ? t('Heure de pointe : {0} h', d.highlights.peak_hour) : undefined} color="text-cyan-400" />
      </div>

      <Section title={t('Évolution sur la période')} sub={t('Temps regardé par jour (barres : lines uniques et sessions)')}
        right={<div className="flex gap-2 items-center"><div className="flex rounded-lg border border-line overflow-hidden text-xs">{[['seconds', t('Temps')], ['sessions', t('Sessions')], ['lines', t('Lines')], ['launches', t('VOD')]].map(([k, l]) => <button key={k} type="button" className={`px-2.5 py-1 ${metric === k ? 'bg-accent text-white' : 'hover:bg-bg-3 text-slate-300'}`} onClick={() => setMetric(k)}>{l}</button>)}</div><CsvButton filename={`audience-${d.period.from}-${d.period.to}`} columns={seriesCols} rows={d.series} /></div>}>
        <TrendChart data={d.series} xFormat={fmtDayLabel} series={metric === 'seconds' ? [{ key: 'seconds', name: t('Temps regardé'), unit: 'time' }] : metric === 'sessions' ? [{ key: 'sessions', name: t('Sessions'), color: '#06b6d4' }, { key: 'ips', name: t('IP uniques'), color: '#8b5cf6' }] : metric === 'lines' ? [{ key: 'lines', name: t('Lines uniques'), color: '#10b981' }] : [{ key: 'launches', name: t('Lancements VOD'), color: '#ec4899' }]} />
      </Section>

      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
        <Section title={t('Répartition horaire')} sub={t('Temps cumulé par heure de la journée')}><HourBars hours={d.hours} /></Section>
        <Section title={t('Jours de la semaine')} sub={t('Temps cumulé par jour')}><BarList rows={[1, 2, 3, 4, 5, 6, 0].map((i) => ({ label: wd[i], value: d.weekday[i] }))} unit="time" max={7} /></Section>
        <Section title={t('Direct, films, séries')} sub={t('Part du temps regardé (VOD relayée uniquement)')}><Donut data={kindRows} unit="time" height={150} /></Section>
      </div>

      <Section title={t('Temps forts de la période')} sub={t('Les contenus par mois couvert, les lines au jour près')}>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
          <Highlight icon={Tv} label={t('Chaîne la plus regardée')} to="/audience/channels" item={d.highlights.top_channel} thumb={d.highlights.top_channel?.logo} value={d.highlights.top_channel ? fmtWatch(d.highlights.top_channel.seconds) : null} />
          <Highlight icon={Film} label={t('Film le plus lancé')} to="/audience/vod" item={d.highlights.top_movie} thumb={d.highlights.top_movie?.poster} poster value={d.highlights.top_movie ? t('{0} lancements', d.highlights.top_movie.launches) : null} />
          <Highlight icon={Clapperboard} label={t('Série la plus suivie')} to="/audience/vod" item={d.highlights.top_series} thumb={d.highlights.top_series?.poster} poster value={d.highlights.top_series ? t('{0} épisodes', d.highlights.top_series.launches) : null} />
          <Highlight icon={Trophy} label={t('Line la plus active')} to="/audience/lines" item={d.highlights.top_line ? { name: d.highlights.top_line.username } : null} value={d.highlights.top_line ? fmtWatch(d.highlights.top_line.seconds) : null} />
        </div>
        {d.highlights.peak_day && <div className="text-xs text-slate-500 mt-3 inline-flex items-center gap-1"><Globe2 size={12} />{t('Jour record : {0} avec {1}', new Date(d.highlights.peak_day.day).toLocaleDateString(), fmtWatch(d.highlights.peak_day.seconds))} · {t('Moyenne par jour : {0}', fmtWatch(d.highlights.avg_per_day))}</div>}
      </Section>

      <Section title={t('Période précédente')} sub={t('{0} → {1}', new Date(d.period.prev_from).toLocaleDateString(), new Date(d.period.prev_to).toLocaleDateString())} right={<button type="button" className="btn-secondary !py-1 text-xs" onClick={() => exportCsv(`audience-comparaison-${d.period.from}`, [{ key: 'k', label: t('Indicateur') }, { key: 'cur', label: t('Période') }, { key: 'prev', label: t('Période précédente') }, { key: 'change', label: t('Variation %') }], Object.keys(c).map((k) => ({ k, cur: c[k], prev: d.previous[k], change: ch[k] ?? '' })))}>CSV</button>}>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th className="th">{t('Indicateur')}</th><th className="th text-right">{t('Période')}</th><th className="th text-right">{t('Période précédente')}</th><th className="th text-right">{t('Variation')}</th></tr></thead><tbody>
          {[['seconds', t('Temps regardé'), fmtWatch], ['sessions', t('Sessions'), fmtNum], ['lines', t('Lines actives'), fmtNum], ['launches', t('Lancements VOD'), fmtNum], ['live_sessions', t('Sessions live'), fmtNum], ['movie_sessions', t('Sessions films'), fmtNum], ['series_sessions', t('Sessions séries'), fmtNum], ['ips', t('IP distinctes'), fmtNum], ['new_lines', t('Nouvelles lines'), fmtNum], ['expired_lines', t('Lines expirées'), fmtNum], ['requests', t('Demandes clients'), fmtNum]].map(([k, l, f]) => <tr key={k}><td className="td">{l}</td><td className="td text-right tabular-nums">{f(c[k])}</td><td className="td text-right tabular-nums text-slate-400">{f(d.previous[k])}</td><td className="td text-right">{ch[k] == null ? <span className="text-slate-500">—</span> : <span className={ch[k] > 0 ? 'text-emerald-400' : ch[k] < 0 ? 'text-red-400' : 'text-slate-500'}>{ch[k] > 0 ? '+' : ''}{ch[k]} %</span>}</td></tr>)}
        </tbody></table></div>
      </Section>
      <p className="text-xs text-slate-500">{t('Le temps est mesuré tant que le flux est lu via le panel (live, VOD relayée). Les films et épisodes en')} <b>direct source</b> {t('sont comptés en')} <b>lancements</b> {t('(le lecteur passe par le panel puis est redirigé vers l\'origine), pas en durée.')} {t('Les sessions proviennent du journal d\'activité (rétention limitée).')}</p>
    </div>;
  }}</Loaded>;
}

function Highlight({ icon: Icon, label, item, thumb, poster, value, to }) {
  return <Link to={to} className="bg-bg-3 rounded-lg p-3 flex items-center gap-3 min-w-0 hover:bg-bg-4 transition">
    {thumb ? <Thumb src={thumb} poster={poster} /> : <div className="w-10 h-10 rounded-lg bg-bg-4 text-accent flex items-center justify-center shrink-0"><Icon size={18} /></div>}
    <div className="min-w-0"><div className="text-[11px] text-slate-500 uppercase tracking-wide truncate">{label}</div><div className="font-medium truncate">{item?.name || '—'}</div>{value && <div className="text-xs text-slate-500">{value}</div>}</div>
  </Link>;
}
