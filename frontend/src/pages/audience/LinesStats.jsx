// Audience → Lines : lines les plus actives, revendeurs (admin), lines inactives, créations / expirations par mois, appareils, pays
import { t } from '../../lib/i18n.js';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Users, UserX, Smartphone, Globe2, Sparkles, AlertTriangle } from 'lucide-react';
import { Badge } from '../../components/ui.jsx';
import { useStats, Loaded, KpiCard, Section, SortTable, fmtWatch, fmtNum, Bar, deviceLabel, fmtMonthLabel } from './common.jsx';
import { Bars, Donut } from './charts.jsx';
import { WrappedModal } from './Wrapped.jsx';

export default function LinesStats() {
  const [top, setTop] = useState(50);
  const st = useStats('lines', `&top=${top}`);
  const [wrapped, setWrapped] = useState(null);
  return <Loaded {...st}>{(d) => {
    const maxSec = d.top_lines[0]?.seconds || 1;
    const lineCols = [
      { key: 'username', label: t('Line'), render: (r) => <div className="min-w-0"><Link to={`/lines?q=${encodeURIComponent(r.username)}`} className="font-mono hover:underline">{r.username}</Link>{r.is_trial && <Badge color="blue">{t('Essai')}</Badge>}{r.exp_date && new Date(r.exp_date) < Date.now() && <Badge color="red">{t('Expirée')}</Badge>}</div> },
      { key: 'owner', label: t('Revendeur'), className: 'text-slate-400', render: (r) => r.owner || '—' },
      { key: 'seconds', label: t('Temps regardé'), render: (r) => <div className="w-44"><span className="font-mono text-xs">{fmtWatch(r.seconds)}</span><Bar v={r.seconds} max={maxSec} /></div> },
      { key: 'active_days', label: t('Jours actifs'), align: 'right' },
      { key: 'sessions', label: t('Sessions'), align: 'right', render: (r) => fmtNum(r.sessions) },
      { key: 'launches', label: t('VOD'), align: 'right' },
      { key: 'ips', label: t('IP'), align: 'right', render: (r) => <span className={r.ips >= 3 ? 'text-amber-400' : ''}>{r.ips}</span> },
      { key: 'devices', label: t('Appareils'), align: 'right' },
      { key: 'country', label: t('Pays'), render: (r) => r.country || '—' },
      { key: 'last_active_at', label: t('Dernière activité'), render: (r) => (r.last_active_at ? new Date(r.last_active_at).toLocaleDateString() : '—'), csv: (r) => r.last_active_at || '' },
      { key: 'exp_date', label: t('Expire'), render: (r) => (r.exp_date ? new Date(r.exp_date).toLocaleDateString() : t('Illimité')), csv: (r) => r.exp_date || '' },
      { key: 'actions', label: '', sortable: false, align: 'right', render: (r) => <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => setWrapped({ id: r.id, username: r.username })}><Sparkles size={13} />{t('Bilan')}</button>, csv: () => '' },
    ];
    return <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard icon={Users} label={t('Lines actives')} value={fmtNum(d.fleet.active)} sub={t('{0} au total · {1} essais · {2} restreamers', fmtNum(d.fleet.total), fmtNum(d.fleet.trials), fmtNum(d.fleet.restreamers))} color="text-emerald-400" />
        <KpiCard icon={UserX} label={t('Inactives > 30 j')} value={fmtNum(d.inactive_count)} sub={t('actives mais sans aucun visionnage')} color="text-amber-400" />
        <KpiCard icon={AlertTriangle} label={t('Expirent bientôt')} value={fmtNum(d.fleet.expiring_7d)} sub={t('sous 7 j · {0} sous 30 j · {1} déjà expirées', fmtNum(d.fleet.expiring_30d), fmtNum(d.fleet.expired))} color="text-red-400" />
        <KpiCard icon={Smartphone} label={t('Appareil principal')} value={d.devices[0] ? deviceLabel(d.devices[0].family) : '—'} sub={d.devices[0] ? t('{0} % des sessions', d.devices[0].share) : undefined} color="text-sky-400" />
      </div>
      <SortTable title={t('Lines les plus actives')} sub={t('Temps au jour près ; sessions, IP et appareils d\'après le journal d\'activité')} columns={lineCols} rows={d.top_lines} csvName={`lines-${d.period.from}-${d.period.to}`} defaultSort={{ key: 'seconds', dir: 'desc' }}
        right={<select className="input !w-auto !py-1 text-xs" value={top} onChange={(e) => setTop(Number(e.target.value))}>{[20, 50, 100].map((n) => <option key={n} value={n}>Top {n}</option>)}</select>} />
      <div className="grid lg:grid-cols-2 gap-4">
        <Section title={t('Créations et expirations par mois')} sub={t('12 derniers mois, toutes périodes confondues')}>
          <Bars data={d.months} xKey="month" xFormat={fmtMonthLabel} series={[{ key: 'created', name: t('Créées'), color: '#10b981' }, { key: 'trials', name: t('dont essais'), color: '#06b6d4' }, { key: 'expired', name: t('Expirées'), color: '#f59e0b' }]} />
        </Section>
        <Section title={t('Appareils')} sub={t('Famille de lecteur d\'après le user-agent des sessions')}>
          {d.devices.length ? <Donut data={d.devices.map((x) => ({ name: deviceLabel(x.family), value: x.sessions }))} height={170} /> : <div className="text-sm text-slate-500 py-6 text-center">{t('Aucune session sur la période')}</div>}
          {d.devices.length > 0 && <details className="text-xs text-slate-500 mt-2"><summary className="cursor-pointer">{t('Exemples de user-agents')}</summary><ul className="mt-1 space-y-0.5 font-mono">{d.devices.map((x) => <li key={x.family}><b className="font-sans">{deviceLabel(x.family)}</b> : {x.samples.join(' | ') || '—'}</li>)}</ul></details>}
        </Section>
      </div>
      <div className="grid lg:grid-cols-2 gap-4">
        <SortTable title={t('Pays')} sub={t('Sessions par pays (GeoIP)')} columns={[{ key: 'country', label: t('Pays'), render: (r) => <span className="inline-flex items-center gap-2"><Globe2 size={13} className="text-slate-500" />{r.country}</span> }, { key: 'sessions', label: t('Sessions'), align: 'right', render: (r) => fmtNum(r.sessions) }, { key: 'lines', label: t('Lines'), align: 'right' }]} rows={d.countries} rowKey="country" csvName={`pays-${d.period.from}`} max={15} />
        <SortTable title={t('Lines multi-IP')} sub={t('3 adresses IP ou plus sur la période (partage possible) — restreamers exclus')} columns={[{ key: 'username', label: t('Line'), className: 'font-mono' }, { key: 'ips', label: t('IP distinctes'), align: 'right' }, { key: 'countries', label: t('Pays'), align: 'right' }]} rows={d.multi_ip} csvName={`multi-ip-${d.period.from}`} emptyText={t('Aucune line suspecte')} />
      </div>
      {d.resellers.length > 0 && <SortTable title={t('Par revendeur')} sub={t('Parc, nouvelles / expirées sur la période, temps regardé')} columns={[
        { key: 'username', label: t('Revendeur'), render: (r) => <span>{r.username} <span className="text-xs text-slate-500">{r.role}</span></span> },
        { key: 'lines', label: t('Lines'), align: 'right' }, { key: 'active', label: t('Actives'), align: 'right' }, { key: 'watching', label: t('Ont regardé'), align: 'right' },
        { key: 'new_lines', label: t('Nouvelles'), align: 'right' }, { key: 'expired', label: t('Expirées'), align: 'right' },
        { key: 'seconds', label: t('Temps regardé'), render: (r) => <div className="w-40"><span className="font-mono text-xs">{fmtWatch(r.seconds)}</span><Bar v={r.seconds} max={d.resellers[0]?.seconds} /></div> },
      ]} rows={d.resellers} csvName={`revendeurs-${d.period.from}-${d.period.to}`} />}
      <SortTable title={t('Lines inactives depuis plus de 30 jours')} sub={t('Actives (non expirées, activées) mais sans aucune session ni visionnage depuis 30 jours — candidates à une relance')} columns={[
        { key: 'username', label: t('Line'), render: (r) => <Link to={`/lines?q=${encodeURIComponent(r.username)}`} className="font-mono hover:underline">{r.username}</Link> },
        { key: 'owner', label: t('Revendeur'), className: 'text-slate-400', render: (r) => r.owner || '—' },
        { key: 'last_active_at', label: t('Dernière activité'), render: (r) => (r.last_active_at ? new Date(r.last_active_at).toLocaleDateString() : t('Jamais')), csv: (r) => r.last_active_at || '' },
        { key: 'created_at', label: t('Créée le'), render: (r) => new Date(r.created_at).toLocaleDateString(), csv: (r) => r.created_at },
        { key: 'exp_date', label: t('Expire'), render: (r) => (r.exp_date ? new Date(r.exp_date).toLocaleDateString() : t('Illimité')), csv: (r) => r.exp_date || '' },
      ]} rows={d.inactive} csvName="lines-inactives" defaultSort={{ key: 'last_active_at', dir: 'asc' }} emptyText={t('Aucune line inactive')} />
      <WrappedModal line={wrapped} onClose={() => setWrapped(null)} />
    </div>;
  }}</Loaded>;
}
