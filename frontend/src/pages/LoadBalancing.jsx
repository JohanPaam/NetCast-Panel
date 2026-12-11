// Load Balancing (3.5) : mode de répartition, poids et limites de chaque serveur dans un seul tableau (prévu pour des centaines de serveurs).
import { t } from '../lib/i18n.js';
import { useEffect, useMemo, useState } from 'react';
import { Save, RefreshCw } from 'lucide-react';
import { get, put, fmtBps } from '../lib/api.js';
import { Input, Select, Badge, PageHeader, Empty, Spinner, useToast } from '../components/ui.jsx';

const MODES = [
  ['clients', 'Moins de clients', 'Le serveur qui a le moins de lecteurs, rapporté à son poids.'],
  ['bandwidth', 'Bande passante : le plus gros serveur d\'abord', 'Le serveur qui a la plus grande limite de bande passante reçoit les lecteurs jusqu\'à 90 % de sa limite, puis le suivant. À limite égale : le poids le plus fort, puis le plus petit ID. Un serveur sans limite passe après les serveurs limités.'],
  ['order', 'Ordre (poids puis ID)', 'Toujours le premier serveur (poids le plus fort, puis plus petit ID) tant qu\'il n\'est pas saturé.'],
  ['round_robin', 'Round-robin', 'Chaque serveur à tour de rôle, sans regarder la charge.'],
  ['capacity', 'Capacité proportionnelle', 'Le serveur qui a le plus faible pourcentage de sa limite de clients. Ignore le poids.'],
];
const PAGE = 100;

export default function LoadBalancing() {
  const [d, setD] = useState(null); const [mode, setMode] = useState('clients'); const [edits, setEdits] = useState({}); const [q, setQ] = useState(''); const [page, setPage] = useState(0); const [busy, setBusy] = useState(false);
  const toast = useToast();
  const load = () => get('/servers/lb').then((r) => { setD(r); setMode(r.mode); setEdits({}); }).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []);
  const val = (s, k) => (edits[s.id]?.[k] ?? s[k] ?? 0);
  const set = (s, k, v) => setEdits((e) => ({ ...e, [s.id]: { ...e[s.id], [k]: v } }));
  const dirty = Object.keys(edits).length > 0 || (d && mode !== d.mode);
  const save = async () => { setBusy(true); try { await put('/servers/lb', { mode, servers: Object.entries(edits).map(([id, e]) => ({ id: Number(id), ...e })) }); toast.success(t('Répartition enregistrée')); await load(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const list = useMemo(() => (d?.servers || []).filter((s) => !q || `${s.name} ${s.host} ${s.id}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.id - b.id), [d, q]); // ordre stable : le tableau ne se réordonne pas quand on change un poids
  const shown = list.slice(page * PAGE, (page + 1) * PAGE);
  const num = (s, k, w = '!w-24') => <Input type="number" min={0} className={`${w} !py-1 text-right font-mono`} value={val(s, k)} onChange={(e) => set(s, k, e.target.value === '' ? 0 : Number(e.target.value))} aria-label={`${k} ${s.name}`} />;
  if (!d) return <div className="flex justify-center py-16"><Spinner /></div>;
  const pct = (s) => { const lim = Number(val(s, 'max_bandwidth_mbps')) * 1e6; return lim ? Math.round((s.net_out / lim) * 100) : null; };

  return <div>
    <PageHeader title={t('Load Balancing')} sub={t('Vers quel serveur un lecteur est envoyé quand plusieurs peuvent diffuser la chaîne.')}>
      <button className="btn-icon" onClick={load} aria-label={t('Actualiser')}><RefreshCw size={16} /></button>
      <button className="btn-primary" disabled={!dirty || busy} onClick={save}><Save size={16} />{t('Enregistrer')}</button>
    </PageHeader>
    <div className="card p-4 mb-4 grid lg:grid-cols-3 gap-4 items-start">
      <div><div className="label">{t('Mode de répartition')}</div><Select value={mode} onChange={(e) => setMode(e.target.value)} options={MODES.map(([v, l]) => ({ value: v, label: t(l) }))} /></div>
      <p className="lg:col-span-2 text-sm text-slate-400 lg:pt-5">{t(MODES.find((m) => m[0] === mode)?.[2] || '')} {t('Dans tous les modes : un serveur qui diffuse déjà la chaîne passe avant un serveur qui devrait la démarrer, et un serveur hors ligne ou à 100 % de sa limite est écarté.')}</p>
    </div>
    <div className="card overflow-hidden">
      <div className="p-3 border-b border-line flex flex-wrap items-center gap-3"><Input className="!w-72" placeholder={t('Rechercher un serveur (nom, adresse, ID)…')} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} /><span className="text-xs text-slate-500">{t('{0} serveur(s)', list.length)} · {t('0 = pas de limite')}</span></div>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr><th className="th">ID</th><th className="th">{t('Serveur')}</th><th className="th">{t('État')}</th><th className="th text-right">{t('Lecteurs')}</th><th className="th text-right">{t('Débit sortant')}</th><th className="th">{t('Poids')}</th><th className="th">{t('Limite de bande passante (Mbps)')}</th><th className="th">{t('Limite de lecteurs')}</th></tr></thead>
        <tbody>{shown.map((s) => { const p = pct(s); return <tr key={s.id} className={`hover:bg-bg-3/60 ${edits[s.id] ? 'bg-accent/5' : ''}`}>
          <td className="td font-mono text-xs text-slate-400">#{s.id}</td>
          <td className="td"><span className="font-medium">{s.name}</span> <Badge color={s.type === 'main' ? 'purple' : 'blue'}>{s.type}</Badge><div className="text-xs text-slate-500 font-mono">{s.host}</div></td>
          <td className="td">{!s.online ? <Badge color="red">{t('hors ligne')}</Badge> : s.unreachable ? <Badge color="yellow">{t('injoignable')}</Badge> : <Badge color="green">{t('en ligne')}</Badge>}</td>
          <td className="td text-right font-mono">{s.clients}</td>
          <td className="td text-right font-mono whitespace-nowrap">{fmtBps(s.net_out)}{p != null && <span className={`ml-2 text-xs ${p >= 90 ? 'text-red-400 font-semibold' : p >= 70 ? 'text-amber-400' : 'text-slate-500'}`}>{p} %</span>}</td>
          <td className="td">{num(s, 'weight', '!w-20')}</td>
          <td className="td">{num(s, 'max_bandwidth_mbps', '!w-28')}</td>
          <td className="td">{num(s, 'max_clients')}</td>
        </tr>; })}</tbody></table></div>
      {!list.length && <Empty text={t('Aucun serveur')} />}
      {list.length > PAGE && <div className="p-3 border-t border-line flex items-center justify-end gap-2 text-sm"><button className="btn-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>{t('Précédent')}</button><span className="text-slate-500">{t('Page {0} / {1}', page + 1, Math.ceil(list.length / PAGE))}</span><button className="btn-secondary" disabled={(page + 1) * PAGE >= list.length} onClick={() => setPage(page + 1)}>{t('Suivant')}</button></div>}
    </div>
  </div>;
}
