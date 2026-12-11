// Services : qui sert quoi — pour chaque service, le(s) serveur(s) qui l'hébergent et les domaines qui le desservent.
// Un domaine non coché ne sert pas le service ; un serveur non coché ne sert pas le service.
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Users, Radio, ShieldCheck, Save, RefreshCw, ArrowRight, AlertTriangle } from 'lucide-react';
import { get, put } from '../lib/api.js';
import { Badge, PageHeader, useToast, Select } from '../components/ui.jsx';

const SERVICES = () => [
  { key: 'client', icon: Users, title: t('Espace client'), desc: t('L\'espace où vos clients suivent leur abonnement. Hébergé sur un seul serveur (son API reste sur le main, c\'est transparent).'), hosting: 'one' },
  { key: 'api', icon: Radio, title: t('API & flux Xtream'), desc: t('Connexion des lecteurs (player_api, get.php, M3U/EPG, MAG) et diffusion des flux. Peut être servi par plusieurs serveurs en même temps.'), hosting: 'many' },
  { key: 'panel', icon: ShieldCheck, title: t('Panel admin'), desc: t('Cette interface. Toujours hébergée sur le main ; un domaine pointant vers un edge est relayé.'), hosting: 'main' },
];

export default function Services() {
  const [st, setSt] = useState(null); const toast = useToast();
  const load = () => get('/services').then(setSt).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []);
  if (!st) return <div className="text-slate-500 p-6">…</div>;
  return <div>
    <PageHeader title={t('Services')} sub={t('Pour chaque service : où il est hébergé et quels domaines le desservent. Ce qui n\'est pas coché n\'est pas servi.')}>
      <button className="btn-secondary" onClick={load}><RefreshCw size={15} />{t('Actualiser')}</button>
    </PageHeader>
    <div className="grid xl:grid-cols-2 gap-4">
      {SERVICES().map((svc) => <ServiceCard key={svc.key} svc={svc} st={st} onSaved={setSt} />)}
    </div>
    <p className="text-xs text-slate-500 mt-4">{t('Les domaines eux-mêmes (DNS, certificat SSL, HTTPS forcé, redirection) se gèrent dans la page Domaines. Si un domaine pointe vers un serveur qui n\'héberge pas le service, ce serveur relaie la requête vers le bon serveur, de façon transparente.')}</p>
  </div>;
}

function ServiceCard({ svc, st, onSaved }) {
  const toast = useToast();
  const cur = st.config[svc.key] || {};
  const [f, setF] = useState({ domains: cur.domains || [], primary: cur.primary || '', server: cur.server || null, servers: cur.servers || [] });
  const [busy, setBusy] = useState(false);
  useEffect(() => { const c = st.config[svc.key] || {}; setF({ domains: c.domains || [], primary: c.primary || '', server: c.server || null, servers: c.servers || [] }); }, [st]);
  const main = st.servers.find((s) => s.type === 'main');
  const dirty = JSON.stringify(f) !== JSON.stringify({ domains: cur.domains || [], primary: cur.primary || '', server: cur.server || null, servers: cur.servers || [] });
  const save = async () => {
    setBusy(true);
    try {
      const body = { domains: f.domains, primary: f.primary };
      if (svc.hosting === 'one') body.server = f.server; if (svc.hosting === 'many') body.servers = f.servers;
      onSaved(await put(`/services/${svc.key}`, body)); toast.success(t('{0} : enregistré', svc.title));
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const toggleDomain = (name) => { const on = f.domains.includes(name); const domains = on ? f.domains.filter((x) => x !== name) : [...f.domains, name]; setF({ ...f, domains, primary: domains.includes(f.primary) ? f.primary : domains[0] || '' }); };
  const toggleServer = (id) => setF({ ...f, servers: f.servers.includes(id) ? f.servers.filter((x) => x !== id) : [...f.servers, id] });
  const hostIds = svc.hosting === 'one' ? [f.server].filter(Boolean) : svc.hosting === 'many' ? f.servers : [main?.id].filter(Boolean);
  const serverName = (id) => st.servers.find((s) => Number(s.id) === Number(id))?.name || '?';
  const Icon = svc.icon;
  return <div className="card p-4 flex flex-col gap-4">
    <div className="flex items-start gap-3">
      <div className="w-9 h-9 rounded-lg bg-slate-800 flex items-center justify-center shrink-0"><Icon size={18} className="text-sky-400" /></div>
      <div className="min-w-0"><h3 className="font-semibold">{svc.title}</h3><p className="text-xs text-slate-500">{svc.desc}</p></div>
    </div>

    {/* 1. Où ? */}
    <section>
      <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1.5">{t('1. Hébergé sur')}</div>
      {svc.hosting === 'one' && <Select value={String(f.server || '')} onChange={(e) => setF({ ...f, server: Number(e.target.value) || null })} options={[{ value: '', label: t('— choisir un serveur —') }, ...st.servers.map((s) => ({ value: String(s.id), label: `${s.name} (${s.type}) — ${s.host}` }))]} />}
      {svc.hosting === 'many' && <div className="grid sm:grid-cols-2 gap-1.5">{st.servers.map((s) => <label key={s.id} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm cursor-pointer border ${f.servers.includes(s.id) ? 'border-sky-500/50 bg-sky-500/5' : 'border-slate-800 bg-slate-900/40'}`}><input type="checkbox" className="accent-sky-500" checked={f.servers.includes(s.id)} onChange={() => toggleServer(s.id)} /><span className="font-medium">{s.name}</span><span className="text-xs text-slate-500">{s.type} · {s.host}</span></label>)}</div>}
      {svc.hosting === 'main' && <div className="text-sm rounded-lg px-3 py-2 bg-slate-900/40 border border-slate-800">{main ? `${main.name} (main) — ${main.host}` : 'main'}</div>}
      {svc.hosting === 'one' && !f.server && <div className="text-xs text-amber-400 mt-1 flex items-center gap-1"><AlertTriangle size={12} />{t('Aucun serveur : ce service n\'est servi nulle part.')}</div>}
      {svc.hosting === 'many' && !f.servers.length && <div className="text-xs text-amber-400 mt-1 flex items-center gap-1"><AlertTriangle size={12} />{t('Aucun serveur coché : l\'API et les flux ne répondent sur aucun serveur.')}</div>}
    </section>

    {/* 2. Quels domaines ? */}
    <section>
      <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1.5">{t('2. Desservi par les domaines')}</div>
      {st.domains.length === 0 && <div className="text-xs text-slate-500">{t('Aucun domaine approuvé — ajoutez-en dans Domaines.')}</div>}
      <div className="grid sm:grid-cols-2 gap-1.5">
        {st.domains.map((d) => { const n = d.name.toLowerCase(); const on = f.domains.includes(n); const usedBy = ['panel', 'client'].includes(svc.key) && !on ? ['panel', 'client'].find((o) => o !== svc.key && (st.config[o]?.domains || []).includes(n)) : null; const relay = on && hostIds.length > 0 && !hostIds.map(Number).includes(Number(d.server_id)); return <label key={d.id} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm cursor-pointer border ${on ? 'border-sky-500/50 bg-sky-500/5' : 'border-slate-800 bg-slate-900/40'}`}>
          <input type="checkbox" className="accent-sky-500" checked={on} onChange={() => toggleDomain(n)} />
          <span className={`font-mono truncate ${usedBy ? 'text-slate-500' : ''}`}>{d.name}</span>{usedBy && <span className="text-[10px] text-amber-400 shrink-0" title={t('Un domaine ne peut porter qu\'un seul de : Panel admin, Espace client (leur page d\'accueil est différente). Le cocher ici le retire de l\'autre.')}>{t('déjà {0}', { panel: t('Panel admin'), client: t('Espace client') }[usedBy])}</span>}
          <span className="ml-auto text-[11px] text-slate-500 flex items-center gap-1 shrink-0">{d.server_name}{relay && <span className="text-amber-400 flex items-center gap-0.5" title={t('Ce domaine pointe vers {0}, qui relaie vers le serveur hébergeur', d.server_name)}><ArrowRight size={11} />{t('relais')}</span>}</span>
        </label>; })}
      </div>
      {f.domains.length === 0 && <div className="text-xs text-amber-400 mt-1 flex items-center gap-1"><AlertTriangle size={12} />{svc.key === 'panel' ? t('Aucun domaine : le panel répond sur tous les noms d\'hôte et l\'IP (comme avant). Avec des domaines, il reste toujours accessible par l\'IP du main en secours.') : t('Aucun domaine coché : ce service n\'est accessible nulle part.')}</div>}
      {f.domains.length > 1 && <div className="mt-2 flex items-center gap-2 text-sm"><span className="text-slate-400 shrink-0">{svc.key === 'api' ? t('Adresse donnée aux lecteurs :') : t('Domaine principal (liens, e-mails) :')}</span><Select value={f.primary} onChange={(e) => setF({ ...f, primary: e.target.value })} options={f.domains.map((n) => ({ value: n, label: n }))} /></div>}
    </section>

    <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/60">
      <div className="text-xs text-slate-500 flex flex-wrap gap-1">{hostIds.map((id) => <Badge key={id} color="blue">{serverName(id)}</Badge>)}{hostIds.length > 0 && f.domains.length > 0 && <span className="self-center">→</span>}{f.domains.map((n) => <Badge key={n} color={n === f.primary && f.domains.length > 1 ? 'green' : 'gray'}>{n}</Badge>)}</div>
      <button className="btn-primary shrink-0" disabled={!dirty || busy} onClick={save}><Save size={15} />{t('Enregistrer')}</button>
    </div>
  </div>;
}
