// Ajout simplifié d'un serveur edge (IP + SSH), assistant de configuration après installation, jauge de limites.
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Check, ChevronRight, Globe, KeyRound, Lock, Plug, ShieldCheck, Users, Gauge } from 'lucide-react';
import { get, post, put } from '../lib/api.js';
import { Modal, Field, Input, Textarea, Badge, useToast } from './ui.jsx';

/** Barre de progression sobre : valeur courante / limite (limite 0 = non affichée par l'appelant). */
export function LimitBar({ icon: Icon, label, value, max, unit = '' }) {
  const p = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return <div className="text-xs">
    <div className="flex items-center justify-between text-slate-400"><span className="flex items-center gap-1">{Icon && <Icon size={12} />}{label}</span><span className={`font-mono ${p >= 100 ? 'text-red-300 font-semibold' : p >= 85 ? 'text-amber-300' : 'text-slate-200'}`}>{Math.round(value)} / {max}{unit}</span></div>
    <div className="h-1.5 bg-bg-4 rounded mt-1"><div className={`h-full rounded ${p >= 100 ? 'bg-red-500' : p >= 85 ? 'bg-amber-500' : 'bg-sky-500'}`} style={{ width: `${p}%` }} /></div>
  </div>;
}

const DEFAULT_ADD = { name: '', host: '', ssh_port: 22, auth: 'password', ssh_password: '', ssh_key: '', ssh_key_passphrase: '' };

/**
 * Modale « Ajouter un serveur » : nom (optionnel), IP/hôte, port SSH, mot de passe root OU clé privée.
 * Tout le reste prend les valeurs par défaut (type edge, HTTP 80, HTTPS 443, utilisateur root, limites illimitées).
 * onCreated(server, { install }) : le serveur est créé (et l'installation lancée si install).
 */
export function AddServerModal({ open, onClose, servers = [], onCreated }) {
  const toast = useToast();
  const [f, setF] = useState(DEFAULT_ADD); const [test, setTest] = useState(null); const [busy, setBusy] = useState('');
  useEffect(() => { if (open) { setF(DEFAULT_ADD); setTest(null); setBusy(''); } }, [open]);
  if (!open) return null;
  const defaultName = `edge-${servers.filter((s) => s.type === 'edge').length + 1}`;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'number' ? Number(e.target.value) : e.target.value });
  const creds = () => f.auth === 'key' ? { ssh_key: f.ssh_key.trim(), ssh_key_passphrase: f.ssh_key_passphrase } : { ssh_password: f.ssh_password };
  const valid = () => {
    if (!f.host.trim()) return t('Adresse IP / hôte requise');
    if (f.auth === 'key' ? !f.ssh_key.trim() : !f.ssh_password) return f.auth === 'key' ? t('Collez la clé privée SSH') : t('Mot de passe root requis');
    if (f.auth === 'key' && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(f.ssh_key)) return t('La clé doit commencer par -----BEGIN … PRIVATE KEY-----');
    return null;
  };
  const runTest = async () => {
    const err = valid(); if (err) return toast.error(err);
    setBusy('test'); setTest(null);
    try { const r = await post('/servers/ssh-test', { host: f.host.trim(), ssh_port: f.ssh_port || 22, ssh_user: 'root', ...creds() }); setTest(r); r.ok ? toast.success(t('Connexion SSH réussie')) : toast.error(r.error || t('Connexion impossible')); }
    catch (e) { setTest({ ok: false, error: e.message }); toast.error(e); } finally { setBusy(''); }
  };
  const create = async (install) => {
    const err = valid(); if (err) return toast.error(err);
    setBusy(install ? 'install' : 'add');
    try {
      const row = await post('/servers', { name: f.name.trim() || defaultName, type: 'edge', host: f.host.trim(), ssh_host: '', ssh_port: f.ssh_port || 22, ssh_user: 'root', http_port: 80, https_port: 443, enabled: true, ...creds() });
      if (install) await post(`/servers/${row.id}/install`);
      toast.success(install ? t('Serveur « {0} » ajouté — installation lancée', row.name) : t('Serveur « {0} » ajouté', row.name));
      onCreated?.(row, { install });
    } catch (e) { toast.error(e); } finally { setBusy(''); }
  };
  return <Modal open={open} onClose={onClose} title={t('Ajouter un serveur (edge)')} size="md" footer={<>
    <button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button>
    <button className="btn-secondary" disabled={!!busy} onClick={runTest}><Plug size={15} />{busy === 'test' ? t('Test…') : t('Tester la connexion')}</button>
    <button className="btn-secondary" disabled={!!busy} onClick={() => create(false)}>{t('Ajouter seulement')}</button>
    <button className="btn-primary" disabled={!!busy} onClick={() => create(true)}>{busy === 'install' ? t('Création…') : t('Ajouter et installer')}</button>
  </>}>
    <div className="space-y-4 text-sm">
      <p className="text-xs text-slate-400">{t('Un serveur Ubuntu 22.04+/24.04 vierge, accessible en SSH en root, suffit : le panel y installe l\'agent, Nginx et FFmpeg. Les autres réglages (ports, domaines, limites) se font après l\'installation, ou dans « modifier ».')}</p>
      <div className="grid sm:grid-cols-3 gap-3">
        <Field label="Nom" hint={t('Optionnel')} className="sm:col-span-1"><Input value={f.name} onChange={set('name')} placeholder={defaultName} /></Field>
        <Field label={t('Adresse IP / hôte')} hint={t('IP publique vue par les lecteurs (et utilisée pour le SSH)')} className="sm:col-span-1"><Input value={f.host} onChange={set('host')} placeholder="203.0.113.10" autoFocus /></Field>
        <Field label={t('Port SSH')}><Input type="number" value={f.ssh_port} onChange={set('ssh_port')} /></Field>
      </div>
      <div>
        <div className="label">{t('Authentification (utilisateur root)')}</div>
        <div className="flex rounded-lg border border-line overflow-hidden w-fit text-xs">
          {[['password', t('Mot de passe'), Lock], ['key', t('Clé privée SSH'), KeyRound]].map(([v, l, I]) => <button key={v} type="button" className={`px-3 py-1.5 inline-flex items-center gap-1 ${f.auth === v ? 'bg-accent text-white' : 'hover:bg-bg-3 text-slate-300'}`} onClick={() => setF({ ...f, auth: v })}><I size={13} />{l}</button>)}
        </div>
      </div>
      {f.auth === 'password'
        ? <Field label={t('Mot de passe root')} hint={t('Chiffré en base (AES-256-GCM)')}><Input type="password" value={f.ssh_password} onChange={set('ssh_password')} autoComplete="new-password" /></Field>
        : <div className="grid sm:grid-cols-3 gap-3">
          <Field label={t('Clé privée (collée)')} hint={t('OpenSSH ou PEM ; la clé publique correspondante doit être dans /root/.ssh/authorized_keys')} className="sm:col-span-2"><Textarea rows={6} value={f.ssh_key} onChange={set('ssh_key')} placeholder={'-----BEGIN OPENSSH PRIVATE KEY-----\n…\n-----END OPENSSH PRIVATE KEY-----'} /></Field>
          <Field label={t('Passphrase')} hint={t('Optionnel')}><Input type="password" value={f.ssh_key_passphrase} onChange={set('ssh_key_passphrase')} autoComplete="new-password" /></Field>
        </div>}
      {test && <div className={`rounded-lg p-3 text-xs ${test.ok ? 'bg-emerald-500/10 text-emerald-300' : 'bg-red-500/10 text-red-300'}`}>
        <div className="font-medium mb-1">{test.ok ? t('Connexion SSH OK') : t('Connexion impossible')}</div>
        <pre className="whitespace-pre-wrap font-mono max-h-40 overflow-auto">{test.ok ? `${test.stdout || ''}${test.stderr || ''}`.trim() : test.error}</pre>
      </div>}
    </div>
  </Modal>;
}

const STEPS = [['domains', t('Domaine(s)')], ['ssl', t('Certificat SSL')], ['limits', t('Limites')], ['done', t('Récapitulatif')]];

/**
 * Assistant après installation : 1. domaines (optionnel) → 2. SSL Let's Encrypt (si domaine) → 3. limites → 4. récapitulatif.
 * Chaque étape a « Suivant » (applique) et « Passer ». onClose() ferme ; onDone() après « Terminer ».
 */
export function ServerSetupWizard({ server, onClose, onDone }) {
  const toast = useToast();
  const [step, setStep] = useState(0); const [busy, setBusy] = useState(false); const [out, setOut] = useState('');
  const [domInput, setDomInput] = useState(''); const [domains, setDomains] = useState([]); const [email, setEmail] = useState('');
  const [limits, setLimits] = useState({ max_clients: 0, max_bandwidth_mbps: 0 });
  const [result, setResult] = useState({ domains: null, ssl: null, limits: null }); // null = passé, true/false = appliqué OK / échec
  useEffect(() => { if (!server) return; setStep(0); setOut(''); setDomains(server.domains || []); setDomInput(''); setLimits({ max_clients: server.max_clients || 0, max_bandwidth_mbps: server.max_bandwidth_mbps || 0 }); setResult({ domains: null, ssl: null, limits: null }); get('/settings').then((x) => setEmail(x.ssl_email || '')).catch(() => {}); }, [server?.id]);
  if (!server) return null;
  const id = STEPS[step][0];
  const addDom = () => { const list = domInput.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)); if (!list.length) return toast.error(t('Domaine invalide')); setDomains([...new Set([...domains, ...list])]); setDomInput(''); };
  const goNext = () => { setOut(''); let n = step + 1; if (STEPS[n]?.[0] === 'ssl' && !domains.length) n++; setStep(Math.min(n, STEPS.length - 1)); }; // pas de SSL sans domaine
  const skip = () => { setResult((r) => ({ ...r, [id]: null })); goNext(); };
  const next = async () => {
    if (id === 'done') { onDone?.(); return; }
    if (id === 'domains' && !domains.length) return skip();
    setBusy(true); setOut('');
    try {
      let ok = true;
      if (id === 'domains') { const r = await post(`/servers/${server.id}/domains`, { domains }); ok = !!r.ok; setOut((r.output || `${r.stdout || ''}${r.stderr || ''}`).trim()); }
      else if (id === 'ssl') { if (!email.trim()) { toast.error(t('Email Let\'s Encrypt requis')); setBusy(false); return; } const r = await post(`/servers/${server.id}/ssl`, { domains, email: email.trim() }); ok = !!r.ok; setOut((r.output || '').trim()); }
      else if (id === 'limits') { await put(`/servers/${server.id}`, { max_clients: Number(limits.max_clients) || 0, max_bandwidth_mbps: Number(limits.max_bandwidth_mbps) || 0 }); }
      setResult((r) => ({ ...r, [id]: ok }));
      if (ok) { toast.success({ domains: t('Domaines appliqués'), ssl: t('Certificat SSL généré'), limits: t('Limites enregistrées') }[id]); goNext(); }
      else toast.error(t('Échec — voir la sortie ci-dessous (vous pouvez passer et réessayer plus tard depuis « modifier »)'));
    } catch (e) { setResult((r) => ({ ...r, [id]: false })); setOut(e.message); toast.error(e); } finally { setBusy(false); }
  };
  const num = (k, label, hint) => <Field label={label} hint={hint}><Input type="number" min={0} value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: Number(e.target.value) })} /></Field>;
  const Res = ({ v, done, skipped }) => v === true ? <Badge color="green">{done}</Badge> : v === false ? <Badge color="red">{t('échec')}</Badge> : <Badge color="gray">{skipped}</Badge>;
  return <Modal open={!!server} onClose={onClose} title={`Configurer « ${server.name} »`} size="md" footer={<>
    <button className="btn-secondary" onClick={onClose}>{t('Plus tard')}</button>
    {step > 0 && id !== 'done' && <button className="btn-secondary" disabled={busy} onClick={() => { setOut(''); setStep(step - 1 - (STEPS[step - 1][0] === 'ssl' && !domains.length ? 1 : 0)); }}>{t('Précédent')}</button>}
    {id !== 'done' && <button className="btn-secondary" disabled={busy} onClick={skip}>{t('Passer')}</button>}
    <button className="btn-primary" disabled={busy} onClick={next}>{busy ? t('En cours…') : id === 'done' ? <><Check size={15} />{t('Terminer')}</> : <>{t('Suivant')}<ChevronRight size={15} /></>}</button>
  </>}>
    <div className="flex items-center gap-1 mb-4 text-xs overflow-x-auto">{STEPS.map(([k, l], i) => <div key={k} className="flex items-center gap-1 whitespace-nowrap"><span className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold ${i === step ? 'bg-accent text-white' : i < step ? 'bg-emerald-500/20 text-emerald-300' : 'bg-bg-4 text-slate-400'}`}>{i < step ? <Check size={12} /> : i + 1}</span><span className={i === step ? 'text-slate-100' : 'text-slate-500'}>{l}</span>{i < STEPS.length - 1 && <ChevronRight size={12} className="text-slate-600 mx-1" />}</div>)}</div>
    <div className="space-y-3 text-sm">
      {id === 'domains' && <>
        <p className="text-xs text-slate-400 flex gap-2"><Globe size={14} className="shrink-0 mt-0.5 text-slate-500" />{t('Optionnel. Chaque domaine doit pointer (DNS A/AAAA, sans proxy Cloudflare) vers')} <code>{server.host}</code>. Sans domaine, les lecteurs utilisent l'IP.</p>
        <Field label={t('Noms de domaine')}>
          <div className="flex gap-2"><Input placeholder="tv.mondomaine.com, cdn1.mondomaine.com" value={domInput} onChange={(e) => setDomInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addDom())} /><button type="button" className="btn-secondary" onClick={addDom}>{t('Ajouter')}</button></div>
          <div className="flex flex-wrap gap-2 mt-2">{domains.map((d) => <span key={d} className="badge bg-sky-500/15 text-sky-300 gap-1">{d}<button className="hover:text-white" onClick={() => setDomains(domains.filter((x) => x !== d))}>×</button></span>)}{!domains.length && <span className="text-xs text-slate-500">{t('Aucun domaine — « Suivant » passera cette étape.')}</span>}</div>
        </Field>
      </>}
      {id === 'ssl' && <>
        <p className="text-xs text-slate-400 flex gap-2"><ShieldCheck size={14} className="shrink-0 mt-0.5 text-slate-500" />{t('Certificat Let\'s Encrypt pour')} {domains.join(', ')} {t('(port 80 ouvert requis). Le renouvellement est ensuite automatique.')}</p>
        <Field label={t('Email Let\'s Encrypt (avis d\'expiration)')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@mondomaine.com" /></Field>
      </>}
      {id === 'limits' && <>
        <p className="text-xs text-slate-400">{t('Au-delà de ces limites, le load balancer n\'envoie plus de nouveaux lecteurs sur ce serveur (0 = illimité). Modifiable ensuite dans « modifier → Limites ».')}</p>
        <div className="grid sm:grid-cols-2 gap-3">{num('max_clients', t('Nombre maximum de clients'), t('0 = illimité'))}{num('max_bandwidth_mbps', t('Bande passante maximale (Mbps)'), t('0 = illimité — débit sortant mesuré par l\'agent'))}</div>
      </>}
      {id === 'done' && <div className="space-y-2">
        <div className="text-xs text-slate-400">{t('Le serveur est installé. Il apparaît « en ligne » sur sa carte dès que l\'agent envoie ses statistiques (≈ 30 s).')}</div>
        <div className="bg-bg-3 border border-line rounded-lg divide-y divide-line text-xs">
          <div className="flex items-center gap-2 px-3 py-2"><Globe size={13} className="text-slate-500" /><span className="w-28 text-slate-400">{t('Domaines')}</span><span className="flex-1 font-mono">{domains.length ? domains.join(', ') : '— (IP)'}</span><Res v={result.domains} done={t('appliqués')} skipped={t('passé')} /></div>
          <div className="flex items-center gap-2 px-3 py-2"><ShieldCheck size={13} className="text-slate-500" /><span className="w-28 text-slate-400">SSL</span><span className="flex-1">{domains.length ? t('Let\'s Encrypt') : 'sans domaine'}</span><Res v={result.ssl} done="certificat OK" skipped={t('passé')} /></div>
          <div className="flex items-center gap-2 px-3 py-2"><Users size={13} className="text-slate-500" /><span className="w-28 text-slate-400">{t('Clients max')}</span><span className="flex-1">{limits.max_clients || t('illimité')}</span><Res v={result.limits} done={t('enregistré')} skipped={t('passé')} /></div>
          <div className="flex items-center gap-2 px-3 py-2"><Gauge size={13} className="text-slate-500" /><span className="w-28 text-slate-400">{t('Débit max')}</span><span className="flex-1">{limits.max_bandwidth_mbps ? `${limits.max_bandwidth_mbps} Mbps` : t('illimité')}</span><Res v={result.limits} done={t('enregistré')} skipped={t('passé')} /></div>
        </div>
      </div>}
      {out && <pre className="bg-bg-3 rounded-lg p-3 text-xs whitespace-pre-wrap max-h-48 overflow-auto">{out}</pre>}
    </div>
  </Modal>;
}
