// Graphiques des pages Audience : recharts (comme le Dashboard) + heatmap / barres horaires en HTML léger
import { t } from '../../lib/i18n.js';
import { Fragment, useMemo } from 'react';
import { AreaChart, Area, BarChart, Bar as RBar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, PieChart, Pie, Cell } from 'recharts';
import { fmtWatch, fmtShort, fmtNum, PALETTE, WEEKDAYS } from './common.jsx';

const AXIS = { stroke: 'rgb(var(--t-muted, 100 116 139))', fontSize: 11 };
const GRID = 'rgb(var(--c-line))';
const TOOLTIP = { background: 'rgb(var(--c-bg2))', border: '1px solid rgb(var(--c-line))', borderRadius: 8, fontSize: 12, color: 'rgb(var(--t-base, 226 232 240))' };
const TOOLTIP_ITEM = { color: 'inherit' };

/** Agrège une série journalière par semaine quand elle est longue (> 92 points) pour rester lisible */
function compact(series, keys) {
  if (!series || series.length <= 92) return series || [];
  const out = new Map();
  for (const r of series) { const d = new Date(r.day); const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7)); const k = monday.toISOString().slice(0, 10); const e = out.get(k) || { day: k, _n: 0 }; for (const key of keys) e[key] = (e[key] || 0) + (Number(r[key]) || 0); e._n++; out.set(k, e); }
  return [...out.values()];
}

/** Courbe(s) temporelles : series = [{ key, name, color, unit: 'time'|'num', axis: 'l'|'r' }] */
export function TrendChart({ data, series, xKey = 'day', xFormat, height = 220 }) {
  const rows = useMemo(() => compact(data, series.map((s) => s.key)), [data, series]);
  const fmtVal = (v, unit) => (unit === 'time' ? fmtWatch(v) : fmtNum(v));
  const weekly = rows.length !== (data || []).length;
  return <div style={{ height }} className="min-w-0">
    <ResponsiveContainer>
      <AreaChart data={rows} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
        <defs>{series.map((s, i) => <linearGradient key={s.key} id={`ag-${s.key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={s.color || PALETTE[i]} stopOpacity={.4} /><stop offset="100%" stopColor={s.color || PALETTE[i]} stopOpacity={0} /></linearGradient>)}</defs>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey={xKey} {...AXIS} minTickGap={32} tickFormatter={xFormat} />
        <YAxis yAxisId="l" {...AXIS} width={70} tickFormatter={(v) => (series.find((s) => (s.axis || 'l') === 'l')?.unit === 'time' ? fmtShort(v) : fmtNum(v))} />
        {series.some((s) => s.axis === 'r') && <YAxis yAxisId="r" orientation="right" {...AXIS} width={40} tickFormatter={(v) => fmtNum(v)} />}
        <Tooltip contentStyle={TOOLTIP} itemStyle={TOOLTIP_ITEM} labelFormatter={(l) => (weekly ? t('Semaine du {0}', xFormat ? xFormat(l) : l) : xFormat ? xFormat(l) : l)} formatter={(v, n, p) => [fmtVal(v, series.find((s) => s.key === p.dataKey)?.unit), n]} />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s, i) => <Area key={s.key} yAxisId={s.axis || 'l'} type="monotone" dataKey={s.key} name={s.name} stroke={s.color || PALETTE[i]} fill={`url(#ag-${s.key})`} strokeWidth={2} dot={false} isAnimationActive={false} />)}
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}

/** Barres verticales (ex. par mois) : series = [{ key, name, color, stack? }] */
export function Bars({ data, series, xKey, xFormat, height = 200, unit = 'num' }) {
  return <div style={{ height }} className="min-w-0">
    <ResponsiveContainer>
      <BarChart data={data} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey={xKey} {...AXIS} tickFormatter={xFormat} minTickGap={16} />
        <YAxis {...AXIS} width={unit === 'time' ? 70 : 50} tickFormatter={(v) => (unit === 'time' ? fmtShort(v) : fmtNum(v))} allowDecimals={false} />
        <Tooltip contentStyle={TOOLTIP} itemStyle={TOOLTIP_ITEM} cursor={{ fill: 'rgb(var(--c-bg3))' }} labelFormatter={xFormat} formatter={(v, n) => [unit === 'time' ? fmtWatch(v) : fmtNum(v), n]} />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s, i) => <RBar key={s.key} dataKey={s.key} name={s.name} stackId={s.stack} fill={s.color || PALETTE[i]} radius={[3, 3, 0, 0]} isAnimationActive={false} maxBarSize={36} />)}
      </BarChart>
    </ResponsiveContainer>
  </div>;
}

/** Camembert / anneau avec légende : data = [{ name, value }] */
export function Donut({ data, height = 200, unit = 'num', max = 8 }) {
  const rows = useMemo(() => { const arr = [...(data || [])].filter((d) => d.value > 0).sort((a, b) => b.value - a.value); if (arr.length <= max) return arr; const rest = arr.slice(max - 1).reduce((s, d) => s + d.value, 0); return [...arr.slice(0, max - 1), { name: t('Autres'), value: rest }]; }, [data, max]);
  const total = rows.reduce((s, d) => s + d.value, 0) || 1;
  if (!rows.length) return <div className="text-sm text-slate-500 py-8 text-center">{t('Aucune donnée sur cette période')}</div>;
  return <div className="flex flex-col sm:flex-row items-center gap-3 min-w-0">
    <div style={{ height, width: height }} className="shrink-0">
      <ResponsiveContainer>
        <PieChart><Pie data={rows} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="90%" paddingAngle={2} stroke="rgb(var(--c-bg2))" isAnimationActive={false}>{rows.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie>
          <Tooltip contentStyle={TOOLTIP} itemStyle={TOOLTIP_ITEM} formatter={(v, n) => [`${unit === 'time' ? fmtWatch(v) : fmtNum(v)} (${Math.round((v / total) * 100)} %)`, n]} /></PieChart>
      </ResponsiveContainer>
    </div>
    <ul className="text-xs space-y-1 min-w-0 flex-1 w-full">{rows.map((r, i) => <li key={r.name} className="flex items-center gap-2 min-w-0"><span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: PALETTE[i % PALETTE.length] }} /><span className="truncate flex-1">{r.name}</span><span className="tabular-nums text-slate-400">{unit === 'time' ? fmtShort(r.value) : fmtNum(r.value)}</span><span className="tabular-nums w-10 text-right text-slate-500">{Math.round((r.value / total) * 100)} %</span></li>)}</ul>
  </div>;
}

/** Liste à barres horizontales : rows = [{ label, value, sub? }] */
export function BarList({ rows, unit = 'num', max = 10, total, empty }) {
  const list = (rows || []).slice(0, max); const top = Math.max(...list.map((r) => r.value), 1); const sum = total || list.reduce((s, r) => s + r.value, 0) || 1;
  if (!list.length) return <div className="text-sm text-slate-500 py-6 text-center">{empty || t('Aucune donnée sur cette période')}</div>;
  return <ul className="space-y-2">{list.map((r, i) => <li key={r.key ?? r.label ?? i} className="text-sm min-w-0">
    <div className="flex items-center gap-2 min-w-0"><span className="truncate flex-1">{r.label}</span><span className="tabular-nums font-mono text-xs">{unit === 'time' ? fmtWatch(r.value) : fmtNum(r.value)}</span><span className="text-xs text-slate-500 w-10 text-right tabular-nums">{Math.round((r.value / sum) * 100)} %</span></div>
    <div className="h-1.5 rounded-full bg-bg-4 overflow-hidden mt-1"><div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.round((r.value / top) * 100))}%`, background: r.color || PALETTE[0] }} /></div>
    {r.sub && <div className="text-[11px] text-slate-500 truncate">{r.sub}</div>}
  </li>)}</ul>;
}

/** 24 barres horaires */
export function HourBars({ hours, height = 80 }) {
  const max = Math.max(...(hours || [0]), 1); const peak = (hours || []).indexOf(max);
  return <div>
    <div className="flex items-end gap-0.5" style={{ height }}>{(hours || []).map((v, h) => <div key={h} className={`flex-1 rounded-t ${h === peak && v ? 'bg-accent' : 'bg-accent/50'}`} style={{ height: `${Math.max(3, Math.round((v / max) * 100))}%` }} title={`${h} h — ${fmtWatch(v)}`} />)}</div>
    <div className="flex justify-between text-[10px] text-slate-500 mt-1"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div>
  </div>;
}

/** Heatmap 7 jours × 24 h : cells[dow][hour] = { seconds, sessions } (dow 0 = dimanche) */
export function Heatmap({ cells, metric = 'seconds' }) {
  const days = WEEKDAYS(); const order = [1, 2, 3, 4, 5, 6, 0];
  const max = Math.max(1, ...(cells || []).flat().map((c) => Number(c?.[metric]) || 0));
  if (!cells) return null;
  return <div className="overflow-x-auto">
    <div className="min-w-[520px]">
      <div className="grid gap-px" style={{ gridTemplateColumns: '2.5rem repeat(24, minmax(0, 1fr))' }}>
        <div />{Array.from({ length: 24 }, (_, h) => <div key={h} className="text-[9px] text-slate-500 text-center">{h % 3 === 0 ? `${h}h` : ''}</div>)}
        {order.map((d) => <Fragment key={d}>
          <div className="text-[11px] text-slate-400 pr-1 flex items-center">{days[d]}</div>
          {Array.from({ length: 24 }, (_, h) => { const c = cells[d]?.[h] || {}; const v = Number(c[metric]) || 0; const a = v ? 0.15 + 0.85 * (v / max) : 0; return <div key={`${d}-${h}`} className="h-5 rounded-[3px] bg-bg-4" title={`${days[d]} ${h} h — ${fmtWatch(c.seconds || 0)}, ${fmtNum(c.sessions || 0)} ${t('sessions')}`}><div className="w-full h-full rounded-[3px]" style={{ background: `rgb(var(--c-accent) / ${a.toFixed(2)})` }} /></div>; })}
        </Fragment>)}
      </div>
    </div>
  </div>;
}
