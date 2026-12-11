// Status des services : moniteurs ping / TCP / HTTP vérifiés périodiquement, affichés dans l'espace client
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Activity, RefreshCw, Eye, EyeOff, Play, Pause, Loader2 } from 'lucide-react';
import { get, post, put, del, fmtDate } from '../lib/api.js';
import { Modal, Field, Input, Select, Toggle, Badge, PageHeader, Textarea, Empty, useToast, useConfirm } from '../components/ui.jsx';

const EMPTY = { name: '', type: 'ping', target: '', port: '', interval_secs: 60, timeout_ms: 5000, description: '', public: true, enabled: true, sort_order: 0 };
const TYPES = () => [{ value: 'ping', label: t('Ping (IP / domaine)') }, { value: 'tcp', label: t('Port TCP (IP / domaine + port)') }, { value: 'http', label: t('HTTP(S) (URL)') }];
export const typeLabel = (ty) => (ty === 'tcp' ? 'TCP' : ty === 'http' ? 'HTTP' : 'Ping');
export const fmtUp = (u) => (u == null ? '—' : `${u % 1 ? u.toFixed(2) : u} %`);

/** Mini-histogramme des derniers contrôles (vert = ok, rouge = incident, hauteur = latence) */
export function Sparkline({ points = [], height = 22 }) {
  const max = Math.max(1, ...points.map((p) => p.ms || 0));
  return <div className="flex items-end gap-px" style={{ height }} title={points.length ? `${points.length} derniers contrôles` : ''}>
    {points.map((p, i) => <span key={i} className={`w-1 rounded-sm ${p.ok ? 'bg-emerald-400/80' : 'bg-red-400'}`} style={{ height: `${p.ok ? Math.max(15, ((p.ms || 0) / max) * 100) : 100}%` }} title={`${p.ok ? `${p.ms ?? '?'} ms` : 'incident'} — ${new Date(p.t).toLocaleTimeString()}`} />)}
  </div>;
}

export default function Monitors() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [rows, setRows] = useState(null); const [edit, setEdit] = useState(null); const [busy, setBusy] = useState(false); const [testing, setTesting] = useState(null); const [testRes, setTestRes] = useState(null);
  const load = () => get('/monitors').then(setRows).catch((e) => toast.error(e));
  useEffect(() => { load(); const i = setInterval(load, 10000); return () => clearInterval(i); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    try { const body = { ...edit, port: edit.port === '' ? null : Number(edit.port) }; if (edit.id) await put(`/monitors/${edit.id}`, body); else await post('/monitors', body); setEdit(null); setTestRes(null); load(); toast.success(t('Moniteur enregistré')); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const test = async () => { setTesting('form'); setTestRes(null); try { setTestRes(await post('/monitors/test', { type: edit.type, target: edit.target, port: edit.port === '' ? null : Number(edit.port), timeout_ms: Number(edit.timeout_ms) || 5000 })); } catch (e) { setTestRes({ ok: false, error: e.message }); } finally { setTesting(null); } };
  const checkNow = async (m) => { setTesting(m.id); try { const r = await post(`/monitors/${m.id}/check`); toast[r.ok ? 'success' : 'error'](r.ok ? t('{0} : OK, {1} ms', m.name, r.latency_ms) : t('{0} : {1}', m.name, r.error)); load(); } catch (e) { toast.error(e); } finally { setTesting(null); } };
  const patch = async (m, p) => { try { await put(`/monitors/${m.id}`, p); load(); } catch (e) { toast.error(e); } };
  const remove = async (m) => { if (!(await confirm(t('Supprimer le moniteur « {0} » ?', m.name)))) return; try { await del(`/monitors/${m.id}`); load(); } catch (e) { toast.error(e); } };
  const down = (rows || []).filter((m) => m.enabled && m.ok === false).length;
  return <div>
    <PageHeader title={t('Status des services')} sub={t('Vérifications périodiques (ping, port TCP, HTTP) avec latence ; les moniteurs « publics » s\'affichent dans l\'onglet « Status des services » de l\'espace client.')}>
      {rows && <Badge color={down ? 'red' : 'green'} dot>{down ? t('{0} incident(s)', down) : t('Tout est opérationnel')}</Badge>}
      <button className="btn-secondary" onClick={load}><RefreshCw size={15} />{t('Actualiser')}</button>
      <button className="btn-primary" onClick={() => { setEdit({ ...EMPTY }); setTestRes(null); }}><Plus size={16} />{t('Ajouter un service')}</button>
    </PageHeader>
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
      <table className="w-full text-sm min-w-[900px]"><thead><tr><th className="th">{t('Service')}</th><th className="th">{t('Cible')}</th><th className="th">{t('État')}</th><th className="th">{t('Latence')}</th><th className="th">{t('Historique')}</th><th className="th">{t('Dispo 24 h / 7 j')}</th><th className="th">{t('Intervalle')}</th><th className="th">{t('Client')}</th><th className="th"></th></tr></thead>
        <tbody>{(rows || []).map((m) => <tr key={m.id} className={`hover:bg-bg-3/60 ${m.enabled ? '' : 'opacity-50'}`}>
          <td className="td"><div className="font-medium">{m.name}</div>{m.description && <div className="text-xs text-slate-500 truncate max-w-xs">{m.description}</div>}</td>
          <td className="td text-xs font-mono"><Badge color="gray">{typeLabel(m.type)}</Badge> {m.target}{m.port ? `:${m.port}` : ''}</td>
          <td className="td">{!m.enabled ? <Badge color="gray">{t('En pause')}</Badge> : m.ok === true ? <Badge color="green" dot>{t('Opérationnel')}</Badge> : m.ok === false ? <span title={m.error || ''}><Badge color="red" dot>{t('Incident')}</Badge><div className="text-xs text-red-400 max-w-[12rem] truncate">{m.error}</div></span> : <Badge color="yellow">{t('En attente')}</Badge>}{m.since && m.ok != null && <div className="text-[11px] text-slate-500">{t('depuis')} {fmtDate(m.since)}</div>}</td>
          <td className="td tabular-nums">{m.latency_ms != null ? `${m.latency_ms} ms` : '—'}{m.avg_latency_24h != null && <div className="text-[11px] text-slate-500">{t('moy. 24 h')} {m.avg_latency_24h} ms</div>}</td>
          <td className="td"><Sparkline points={m.points} /></td>
          <td className="td tabular-nums text-xs">{fmtUp(m.uptime_24h)} / {fmtUp(m.uptime_7d)}</td>
          <td className="td text-xs">{m.interval_secs} s</td>
          <td className="td"><button className="btn-icon" title={m.public ? t('Visible dans l\'espace client') : t('Masqué dans l\'espace client')} onClick={() => patch(m, { public: !m.public })}>{m.public ? <Eye size={15} className="text-emerald-400" /> : <EyeOff size={15} />}</button></td>
          <td className="td text-right whitespace-nowrap">
            <button className="btn-icon" title={t('Vérifier maintenant')} disabled={testing === m.id} onClick={() => checkNow(m)}>{testing === m.id ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />}</button>
            <button className="btn-icon" title={m.enabled ? t('Mettre en pause') : t('Reprendre')} onClick={() => patch(m, { enabled: !m.enabled })}>{m.enabled ? <Pause size={15} /> : <Play size={15} />}</button>
            <button className="btn-icon" title={t('Modifier')} onClick={() => { setEdit({ ...EMPTY, ...m, port: m.port ?? '', description: m.description || '' }); setTestRes(null); }}><Pencil size={15} /></button>
            <button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => remove(m)}><Trash2 size={15} /></button>
          </td></tr>)}</tbody></table>
      </div>
      {rows && !rows.length && <Empty text={t('Aucun service surveillé. Ajoutez une IP, un domaine ou une URL : main, edges, DNS, site…')} />}
    </div>
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier le service') : t('Ajouter un service')} size="lg" footer={<><button className="btn-secondary mr-auto" disabled={testing === 'form' || !edit?.target} onClick={test}>{testing === 'form' ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />}{t('Tester')}</button><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy} onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label={t('Nom affiché')}><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={t('Serveur principal')} /></Field>
          <Field label={t('Type de vérification')}><Select value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })} options={TYPES()} /></Field>
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field className="sm:col-span-2" label={edit.type === 'http' ? t('URL') : t('IP ou domaine')} hint={edit.type === 'http' ? t('Réponse 2xx/3xx = opérationnel') : edit.type === 'tcp' ? t('Connexion au port = opérationnel') : t('Réponse ICMP = opérationnel (binaire ping requis ; repli TCP 443/80 sinon)')}><Input value={edit.target} onChange={(e) => setEdit({ ...edit, target: e.target.value })} placeholder={edit.type === 'http' ? 'https://tv.mondomaine.fr/health' : 'tv.mondomaine.fr'} /></Field>
          {edit.type === 'tcp' && <Field label={t('Port')}><Input type="number" value={edit.port} onChange={(e) => setEdit({ ...edit, port: e.target.value })} placeholder="80" /></Field>}
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label={t('Vérifier toutes les (secondes)')}><Input type="number" min="5" value={edit.interval_secs} onChange={(e) => setEdit({ ...edit, interval_secs: Number(e.target.value) })} /></Field>
          <Field label={t('Délai max (ms)')}><Input type="number" min="500" value={edit.timeout_ms} onChange={(e) => setEdit({ ...edit, timeout_ms: Number(e.target.value) })} /></Field>
          <Field label={t('Ordre')}><Input type="number" value={edit.sort_order} onChange={(e) => setEdit({ ...edit, sort_order: Number(e.target.value) })} /></Field>
        </div>
        <Field label={t('Description (affichée aux clients, optionnelle)')}><Textarea rows={2} className="!font-sans !text-sm" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-4">
          <Toggle checked={!!edit.public} onChange={(v) => setEdit({ ...edit, public: v })} label={t('Visible dans l\'espace client')} />
          <Toggle checked={!!edit.enabled} onChange={(v) => setEdit({ ...edit, enabled: v })} label={t('Vérification active')} />
        </div>
        {testRes && <div className={`rounded-lg p-3 text-sm ${testRes.ok ? 'bg-emerald-500/10 text-emerald-300' : 'bg-red-500/10 text-red-300'}`}>{testRes.ok ? t('OK — {0} ms', testRes.latency_ms) : `${t('Échec')} — ${testRes.error}`}</div>}
      </div>}
    </Modal>
  </div>;
}
