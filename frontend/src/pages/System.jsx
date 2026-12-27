// Connexions, Sécurité, Logs, Paramètres, Profil
import { useUrlParam } from '../lib/urlParam.js';
import { t } from '../lib/i18n.js';
import { pushState, enablePush, disablePush, isIOS, isStandalone } from '../lib/push.js';
import { useEffect, useState, useRef } from 'react';
import { Plus, Trash2, Ban, RefreshCw, ShieldCheck, Save, KeyRound, Pencil, Send, ExternalLink, Eye, ArrowUp, ArrowDown } from 'lucide-react';
import { get, post, put, del, api, fmtDate, fmtDuration, fmtBytes, getAccess } from '../lib/api.js';
import { THEMES, applyTheme, themeLayout, setMenuLayout } from '../lib/theme.js';
import { FFMPEG_DEFAULTS, buildFfmpegArgs } from '../lib/ffmpegArgs.js';
import { useAuth } from '../lib/auth.jsx';
import { uaRuleMatches } from '../lib/uaMatch.js';
import FileBrowser from '../components/FileBrowser.jsx';
import { useRealtime } from '../lib/ws.js';
import { Modal, Field, Input, Select, Toggle, Badge, PageHeader, useToast, useConfirm, Tabs, Empty, Textarea, Copyable, Spinner } from '../components/ui.jsx';
import { CreditHistory } from './Users.jsx';
import ReplaySettings from './Replay.jsx';

// ---------------- Connexions ----------------
export function Connections() {
  const [conns, setConns] = useState([]); const [tab, setTab] = useState('live'); const [activity, setActivity] = useState({ rows: [], total: 0, more: false, next: null }); const [cursors, setCursors] = useState([]); const quick = useRef(false);
  // 3.24.0 — 24 h par défaut ; page suivante par curseur (cursors = les curseurs des pages déjà ouvertes)
  const HF0 = { line: '', stream: '', ip: '', isp: '', ua: '', type: '', from: '', to: '', range: '24h' };
  const [hf, setHf] = useState(HF0);
  const [lf, setLf] = useState({ q: '', type: '', server: '', container: '', country: '', line_kind: '', sort: 'newest' });
  const [now, setNow] = useState(Date.now()); const [lastLoad, setLastLoad] = useState(0); const histSeq = useRef(0); const [histBusy, setHistBusy] = useState(false);
  const toast = useToast();
  const load = () => get('/dashboard').then((d) => { setConns(d.connections); setLastLoad(Date.now()); }).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 15000); const tick = setInterval(() => setNow(Date.now()), 1000); return () => { clearInterval(t); clearInterval(tick); }; }, []);
  const loadHistory = () => { const qs = Object.entries({ ...hf, range: hf.from || hf.to ? '' : hf.range, cursor: cursors[cursors.length - 1] || '', limit: 100 }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${encodeURIComponent(k === 'from' || k === 'to' ? new Date(v).toISOString() : v)}`).join('&'); const n = ++histSeq.current; setHistBusy(true); get(`/security/activity?${qs}`).then((r) => { if (n === histSeq.current) setActivity(r); }).catch((e) => { if (n === histSeq.current) toast.error(e); }).finally(() => { if (n === histSeq.current) setHistBusy(false); }); };
  // 700 ms après la dernière touche (une recherche par mot, pas par lettre), et seulement quand l'onglet Historique est ouvert
  useEffect(() => { if (tab !== 'history') return; const t = setTimeout(loadHistory, quick.current ? 0 : 700); quick.current = false; return () => clearTimeout(t); }, [JSON.stringify(hf), cursors.length, tab]);
  const hfSet = (k) => (e) => { setCursors([]); setHf({ ...hf, [k]: e.target.value }); };
  const lfSet = (k) => (e) => setLf({ ...lf, [k]: e.target.value });
  const norm = (v) => String(v || '').toLowerCase();
  const shown = conns.filter((c) => (!lf.type || c.type === lf.type) && (!lf.server || String(c.server_id) === lf.server) && (!lf.container || c.container === lf.container) && (!lf.country || c.country === lf.country) && (!lf.line_kind || (lf.line_kind === 'restreamer') === !!c.is_restreamer)
    && (!lf.q || [c.username, c.stream_name, c.ip, c.isp, c.ua].some((v) => norm(v).includes(norm(lf.q)))))
    .sort((a, b) => lf.sort === 'line' ? norm(a.username).localeCompare(norm(b.username)) : lf.sort === 'content' ? norm(a.stream_name).localeCompare(norm(b.stream_name)) : lf.sort === 'server' ? Number(a.server_id) - Number(b.server_id) : lf.sort === 'ip' ? norm(a.ip).localeCompare(norm(b.ip)) : lf.sort === 'oldest' ? Number(a.started) - Number(b.started) : Number(b.started) - Number(a.started));
  const uniq = (k) => [...new Set(conns.map((c) => c[k]).filter(Boolean))].sort();
  const seen = cursors.length * 100 + activity.rows.length;
  const flag = (cc) => cc && /^[A-Z]{2}$/i.test(cc) ? String.fromCodePoint(...[...cc.toUpperCase()].map((ch) => 0x1F1E6 + ch.charCodeAt(0) - 65)) : '';
  const hms = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60; return h ? `${h} h ${String(m).padStart(2, '0')} min ${String(sec).padStart(2, '0')} s` : m ? `${m} min ${String(sec).padStart(2, '0')} s` : `${sec} s`; };
  const typeLabel = { live: [t('Live'), 'bg-emerald-500/15 text-emerald-300'], movie: [t('Film'), 'bg-sky-500/15 text-sky-300'], series: [t('Série'), 'bg-violet-500/15 text-violet-300'], timeshift: [t('Catch-up'), 'bg-amber-500/15 text-amber-300'] };
  const agent = (ua) => { const u = String(ua || ''); const m = u.match(/(IPTV ?Smarters|TiviMate|XCIPTV|GSE|VLC|Kodi|OTT ?Navigator|Smart ?STB|SET ?IPTV|Perfect Player|ExoPlayer|Lavf|Dalvik|okhttp|stagefright|AppleCoreMedia|Mozilla)/i); return m ? m[1] : (u.slice(0, 18) || '—'); };
  const kill = async (c) => { try { await post(`/lines/connections/${c.connId}/kill`); toast.success(t('Connexion coupée')); load(); } catch (e) { toast.error(e); } };
  const bandwidth = shown.length; // affichage simple : nombre de sessions
  return <div>
    <PageHeader title={t('Connexions')} sub={t('Sessions de lecture en cours et historique d\'activité')}>
      <span className="text-xs text-slate-500 flex items-center gap-2"><RefreshCw size={12} className="animate-spin" style={{ animationDuration: '6s' }} />{t('mise à jour il y a')} {Math.max(0, Math.round((now - lastLoad) / 1000))} {t('s · toutes les 15 s')}</span>
    </PageHeader>
    <Tabs value={tab} onChange={setTab} tabs={[{ value: 'live', label: t('En cours ({0})', conns.length) }, { value: 'history', label: t('Historique') }]} />
    {tab === 'live' && <div className="card overflow-hidden">
      <div className="p-3 border-b border-line grid sm:grid-cols-3 lg:grid-cols-8 gap-2 text-xs">
        <Input placeholder={t('Rechercher : line, chaîne, IP, ISP, appareil…')} value={lf.q} onChange={lfSet('q')} className="lg:col-span-2" />
        <Select value={lf.type} onChange={lfSet('type')} placeholder={t('Tous types')} options={[{ value: 'live', label: t('Live') }, { value: 'movie', label: t('Film') }, { value: 'series', label: t('Série') }, { value: 'timeshift', label: t('Catch-up') }]} />
        <Select value={lf.server} onChange={lfSet('server')} placeholder={t('Tous serveurs')} options={uniq('server_id').map((v) => ({ value: String(v), label: t('Serveur #{0}', v) }))} />
        <Select value={lf.container} onChange={lfSet('container')} placeholder={t('Tous formats')} options={uniq('container').map((v) => ({ value: v, label: v }))} />
        <Select value={lf.line_kind} onChange={lfSet('line_kind')} placeholder={t('Tous types de line')} options={[{ value: 'normal', label: t('Lines normales') }, { value: 'restreamer', label: t('Restreamers') }]} />
        <Select value={lf.country} onChange={lfSet('country')} placeholder={t('Tous pays')} options={uniq('country').map((v) => ({ value: v, label: `${flag(v)} ${v}` }))} />
        <Select value={lf.sort} onChange={lfSet('sort')} options={[{ value: 'newest', label: t('Plus récentes') }, { value: 'oldest', label: t('Plus anciennes') }, { value: 'line', label: t('Par line') }, { value: 'content', label: t('Par contenu') }, { value: 'server', label: t('Par serveur') }, { value: 'ip', label: t('Par IP') }]} />
        <div className="lg:col-span-8 flex items-center gap-3 text-slate-500"><span>{shown.length === conns.length ? t('{0} connexion(s)', conns.length) : t('{0} affichée(s) sur {1}', shown.length, conns.length)}</span>{(lf.q || lf.type || lf.server || lf.container || lf.country || lf.line_kind) && <button className="text-accent hover:underline" onClick={() => setLf({ ...lf, q: '', type: '', server: '', container: '', country: '', line_kind: '' })}>{t('Réinitialiser les filtres')}</button>}</div>
      </div>
      {!shown.length ? <Empty text={t('Aucune connexion en cours')} /> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-sm">
        <thead><tr><th className="th">{t('Line')}</th><th className="th">{t('Contenu')}</th><th className="th">{t('Appareil')}</th><th className="th">{t('Origine')}</th><th className="th">{t('Serveur')}</th><th className="th text-right">{t('Durée')}</th><th className="th"></th></tr></thead>
        <tbody>{shown.map((c) => { const [tl, tc] = typeLabel[c.type] || [c.type, 'bg-bg-4 text-slate-400']; return <tr key={c.connId} className="hover:bg-bg-3/60 transition-colors">
          <td className="td"><div className="font-medium">{c.username}</div><div className="text-[11px] text-slate-500">line #{c.line_id}</div></td>
          <td className="td"><div className="flex items-center gap-2"><span className={`badge ${tc}`}>{tl}</span><span className="truncate max-w-[260px]" title={c.stream_name}>{c.stream_name || `#${c.id}`}</span></div><div className="text-[11px] text-slate-500 mt-0.5">format {c.container}</div></td>
          <td className="td"><div className="text-sm">{agent(c.ua)}</div><div className="text-[11px] text-slate-500 truncate max-w-[200px]" title={c.ua}>{c.ua}</div></td>
          <td className="td"><div className="font-mono text-xs" title={c.country || 'pays inconnu'}>{flag(c.country)} {c.ip}</div><div className="text-[11px] text-slate-500 truncate max-w-[180px]">{c.isp || '—'}{c.datacenter === '1' ? <span className="ml-1 text-red-400">{t('· hébergeur / VPN')}</span> : null}</div></td>
          <td className="td text-xs">#{c.server_id}</td>
          <td className="td text-right font-mono text-xs whitespace-nowrap">{hms(now - c.started)}</td>
          <td className="td text-right"><button className="btn-icon text-red-400" title={t('Couper cette connexion')} onClick={() => kill(c)}><Ban size={15} /></button></td>
        </tr>; })}</tbody></table></div>}
    </div>}
    {tab === 'history' && <div className="card overflow-x-auto">
      <div className="p-3 border-b border-line grid sm:grid-cols-4 lg:grid-cols-8 gap-2 text-xs">
        <Input placeholder={t('Line (username)')} value={hf.line} onChange={hfSet('line')} /><Input placeholder={t('Chaîne / film')} value={hf.stream} onChange={hfSet('stream')} /><Input placeholder={t('IP (préfixe)')} value={hf.ip} onChange={hfSet('ip')} /><Input placeholder="ISP" value={hf.isp} onChange={hfSet('isp')} /><Input placeholder={t('User-agent (contient)')} value={hf.ua} onChange={hfSet('ua')} aria-label={t('User-agent')} />
        <Select value={hf.type} onChange={hfSet('type')} placeholder={t('Tous types')} options={[{ value: 'live', label: t('Live') }, { value: 'movie', label: t('Film') }, { value: 'series', label: t('Série') }, { value: 'timeshift', label: t('Catch-up') }]} />
        <Input type="datetime-local" value={hf.from} onChange={hfSet('from')} title={t('Du')} /><Input type="datetime-local" value={hf.to} onChange={hfSet('to')} title="Au" />
        <div className="sm:col-span-4 lg:col-span-8 flex flex-wrap items-center gap-2 text-slate-400">
          <span className="flex gap-1" role="group" aria-label={t('Période')}>{[['1h', t('1 h')], ['24h', t('24 h')], ['7d', t('7 j')], ['30d', t('30 j')]].map(([v, l]) => { const on = !hf.from && !hf.to && hf.range === v; return <button key={v} className={`${on ? 'btn-primary' : 'btn-secondary'} !py-0.5 !px-2`} aria-pressed={on} onClick={() => { quick.current = true; setCursors([]); setHf({ ...hf, range: v, from: '', to: '' }); }}>{l}</button>; })}</span>
          <span>{histBusy ? t('recherche…') : `${activity.more ? t('plus de') + ' ' : ''}${seen} ${t('résultat(s)')}`}</span>
          <button className="btn-secondary !py-0.5 !px-2" aria-label={t('Page précédente')} disabled={!cursors.length} onClick={() => { quick.current = true; setCursors(cursors.slice(0, -1)); }}>‹</button><span>{t('Page')} {cursors.length + 1}</span><button className="btn-secondary !py-0.5 !px-2" aria-label={t('Page suivante')} disabled={!activity.next || histBusy} onClick={() => { quick.current = true; setCursors([...cursors, activity.next]); }}>›</button>
          <button className="text-accent hover:underline ml-auto" onClick={() => { setCursors([]); setHf(HF0); }}>{t('Réinitialiser')}</button></div>
      </div>
      <table className="w-full min-w-[800px] text-sm"><thead><tr><th className="th">{t('Début')}</th><th className="th">{t('Line')}</th><th className="th">{t('Contenu')}</th><th className="th">{t('Origine')}</th><th className="th">{t('Appareil')}</th><th className="th text-right">{t('Durée')}</th></tr></thead>
        <tbody>{activity.rows.map((a) => <tr key={a.id} className="hover:bg-bg-3/60"><td className="td text-xs whitespace-nowrap">{fmtDate(a.started_at)}</td><td className="td font-medium">{a.username}</td><td className="td">{a.stream_name || `${a.stream_type} #${a.stream_id}`}</td><td className="td font-mono text-xs">{flag(a.country)} {a.ip}<div className="text-[11px] text-slate-500 font-sans">{a.asn > 0 ? `AS${a.asn} · ` : ''}{a.isp || ''}{a.asn === 0 && <Badge color="yellow">{t('ASN inconnu')}</Badge>}</div></td><td className="td text-xs" title={a.user_agent || ''}>{agent(a.user_agent)}</td><td className="td text-right font-mono text-xs whitespace-nowrap">{a.ended_at ? hms(new Date(a.ended_at) - new Date(a.started_at)) : <Badge color="green" dot>en cours</Badge>}</td></tr>)}</tbody></table>
      {!activity.rows.length && !histBusy && <Empty text={hf.from || hf.to || hf.range === '30d' ? t('Aucune connexion sur cette période') : t('Aucune connexion sur cette période — élargissez avec 7 j ou 30 j')} />}
    </div>}
  </div>;
}

// ---------------- Sécurité ----------------
/** Base ASN « ip2asn » (3.23.0) : troisième source — source automatique ou fichier manuel, contrôle avant remplacement, retour arrière, ordre des sources */
const ASN_SRC_LABEL = { dbip: 'DB-IP Lite (intégrée)', routeviews: 'RouteViews + DB-IP (intégrée)', ip2asn: 'ip2asn (iptoasn.com)' };
function Ip2asnCard() {
  const [st, setSt] = useState(null); const [busy, setBusy] = useState(''); const [browse, setBrowse] = useState(false); const toast = useToast(); const fileRef = useRef(null);
  const load = () => get('/security/ip2asn').then(setSt).catch(() => {});
  useEffect(() => { load(); }, []);
  const run = async (key, fn) => { setBusy(key); try { const r = await fn(); if (r.ok === false) toast.error(t('Refusé : {0}. L\'ancienne base reste en service.', r.reason)); else toast.success(r.same ? t('Même base que celle en service : rien à changer') : t('Base contrôlée et mise en service')); } catch (e) { toast.error(e); } finally { setBusy(''); load(); } };
  const upload = (file) => { if (!file) return; const fd = new FormData(); fd.append('file', file); run('upload', () => api('/security/ip2asn/upload', { method: 'POST', body: fd })); };
  const setMode = async (mode) => { try { await post('/security/ip2asn/settings', { mode }); load(); } catch (e) { toast.error(e); } };
  const move = async (i, d) => { const o = [...st.order]; const j = i + d; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; try { await post('/security/ip2asn/settings', { order: o }); load(); } catch (e) { toast.error(e); } };
  if (!st) return null;
  const c = st.current; const n = (x) => Number(x || 0).toLocaleString('fr-FR');
  return <div className="card p-4 text-xs text-slate-400 space-y-3">
    <div className="flex flex-wrap items-center gap-2"><p className="font-medium text-slate-200">{t('Base ASN ip2asn (troisième source)')}</p>
      {c ? <Badge color="green">{t('en service')}</Badge> : <Badge color="yellow">{t('aucune base')}</Badge>}</div>
    <p>{t('Base tenue à jour d\'après les annonces réelles des opérateurs, donc plus fraîche que les bases embarquées. Le main la contrôle puis la distribue : tous les serveurs utilisent exactement la même. Données : iptoasn.com, domaine public (licence PDDL v1.0).')}</p>
    {c && <div className="rounded-lg border border-line bg-bg-3/60 p-3 space-y-1 text-slate-300">
      <div>{t('En service depuis le {0}', fmtDate(c.date))} · {t('{0} plages IPv4, {1} plages IPv6', n(c.v4), n(c.v6))}{c.invalid ? ` · ${t('{0} lignes invalides ignorées', n(c.invalid))}` : ''}</div>
      <div className="text-slate-400">{t('Origine :')} {c.source} · {fmtBytes(c.size)} · {t('empreinte')} <span className="font-mono">{String(c.sha256).slice(0, 12)}</span></div>
    </div>}
    {st.last && st.last.ok === false && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-red-300" role="alert">{t('Dernier fichier refusé le {0} ({1}) : {2}.', fmtDate(st.last.at), st.last.source, st.last.reason)} {c ? t('L\'ancienne base est restée en service.') : ''}</div>}
    <div className="flex flex-wrap items-end gap-2">
      <Field label={t('Source')} className="!mb-0"><Select className="!w-72" value={st.mode} onChange={(e) => setMode(e.target.value)} options={[{ value: 'auto', label: t('Automatique — téléchargée chaque semaine') }, { value: 'manual', label: t('Fichier manuel — jamais remplacé tout seul') }]} /></Field>
      <button className="btn-secondary !py-2" disabled={!!busy} onClick={() => run('dl', () => post('/security/ip2asn/download'))}>{busy === 'dl' ? <Spinner /> : <RefreshCw size={13} />}{t('Télécharger maintenant')}</button>
      <input ref={fileRef} type="file" accept=".tsv,.gz" className="hidden" aria-label={t('Fichier ip2asn à envoyer')} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
      <button className="btn-secondary !py-2" disabled={!!busy} onClick={() => fileRef.current?.click()}>{busy === 'upload' ? <Spinner /> : null}{t('Envoyer un fichier')}</button>
      <button className="btn-secondary !py-2" disabled={!!busy} onClick={() => setBrowse(true)}>{busy === 'use' ? <Spinner /> : null}{t('Choisir un fichier du serveur')}</button>
      {st.previous && <button className="btn-secondary !py-2" disabled={!!busy} title={t('Version du {0} ({1})', fmtDate(st.previous.date), st.previous.source)} onClick={() => run('back', () => post('/security/ip2asn/rollback'))}>{busy === 'back' ? <Spinner /> : null}{t('Revenir à la version précédente')}</button>}
    </div>
    {st.mode === 'manual' ? <p>{t('Fichier manuel : le téléchargement hebdomadaire est arrêté, votre fichier n\'est jamais écrasé. « Télécharger maintenant » reste possible si vous le demandez.')}</p>
      : <p>{t('Automatique : un fichier envoyé ou déposé est pris en compte, puis remplacé au téléchargement suivant{0}.', st.last_download ? t(' (dernier : {0})', fmtDate(st.last_download)) : '')}</p>}
    <p>{t('Dépôt par SFTP, sur le main : dossier')} <span className="font-mono text-slate-300 break-all">{st.dir}</span>. {t('Un fichier nommé')} <span className="font-mono text-slate-300">ip2asn-v4.tsv.gz</span>, <span className="font-mono text-slate-300">ip2asn-v6.tsv.gz</span> {t('ou')} <span className="font-mono text-slate-300">ip2asn-combined.tsv.gz</span> {t('(ou les mêmes en .tsv) est contrôlé puis mis en service tout seul, une minute après la fin du dépôt. Maximum {0} Mo par fichier.', st.limits.file_mb)}</p>
    <div className="border-t border-line pt-3">
      <p className="font-medium text-slate-200 mb-1">{t('Ordre des sources ASN')}</p>
      <p className="mb-2">{t('La première source qui connaît l\'adresse répond. « Tester une IP » indique laquelle. Changer l\'ordre peut changer l\'ASN de certaines adresses, donc refuser des lines en « verrou ISP ».')}</p>
      <ol className="space-y-1">{st.order.map((k, i) => <li key={k} className="flex items-center gap-2 text-slate-300"><span className="w-4 text-slate-500">{i + 1}.</span><span className="flex-1 min-w-0 truncate">{ASN_SRC_LABEL[k] || k}{k === 'ip2asn' && !c ? <span className="text-slate-500"> — {t('pas encore de base')}</span> : null}</span>
        <button className="btn-icon !p-1" disabled={i === 0} aria-label={t('Monter {0}', ASN_SRC_LABEL[k] || k)} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
        <button className="btn-icon !p-1" disabled={i === st.order.length - 1} aria-label={t('Descendre {0}', ASN_SRC_LABEL[k] || k)} onClick={() => move(i, 1)}><ArrowDown size={14} /></button></li>)}</ol>
    </div>
    <FileBrowser open={browse} mode="file" multiple browseUrl="/security/ip2asn/files" title={t('Fichier ip2asn du dossier geoip')} hint={t('Seuls les fichiers .tsv et .tsv.gz du dossier geoip du main sont proposés. Pour une base en deux fichiers (IPv4 et IPv6), cochez les deux.')} onClose={() => setBrowse(false)}
      onSelect={(p) => { setBrowse(false); run('use', () => post('/security/ip2asn/use', { names: p.files.map((f) => f.name) })); }} />
  </div>;
}

/** « Simuler sur l'historique » (3.23.0) : connexions des 7 derniers jours qui seraient refusées avec les bases et les règles actuelles. Aucun effet sur les lecteurs. */
function SimulateCard() {
  const [res, setRes] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  const run = async () => { setBusy(true); try { setRes(await post('/security/simulate')); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const csv = () => {
    const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return `"${x.replace(/"/g, '""')}"`; }; // pas de formule exécutée à l'ouverture dans un tableur
    const rows = [['line', 'ip', 'pays', 'as', 'operateur', 'motif', 'regle', 'connexions', 'derniere'], ...res.rows.map((r) => [r.line, r.ip, r.country, r.asn ? `AS${r.asn}` : '', r.isp, r.reason, r.rule, r.n, r.last])];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' })); a.download = `simulation-acces-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const n = (x) => Number(x || 0).toLocaleString('fr-FR');
  return <div className="card p-4 text-xs text-slate-400 space-y-3">
    <div className="flex flex-wrap items-center gap-2"><p className="font-medium text-slate-200">{t('Simuler sur l\'historique')}</p>
      <button className="btn-primary !py-1.5 ml-auto" disabled={busy} onClick={run}>{busy ? <Spinner /> : null}{t('Lancer la simulation')}</button>
      {res?.rows?.length > 0 && <button className="btn-secondary !py-1.5" onClick={csv}>{t('Exporter (CSV)')}</button>}</div>
    <p>{t('Reprend les connexions acceptées des 7 derniers jours et liste celles qui seraient refusées aujourd\'hui, avec les bases et les règles actuelles. À lancer après un changement de base, d\'ordre des sources ou de règle, avant d\'attendre les tickets. Aucun lecteur n\'est coupé, rien n\'est modifié.')}</p>
    {res && <div className="space-y-2" role="status">
      <div className={`rounded-lg border p-3 ${res.refused ? 'border-amber-500/40 bg-amber-500/10 text-amber-300' : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'}`}>
        {res.refused ? t('{0} connexions sur {1} seraient refusées, pour {2} lines sur {3}.', n(res.refused), n(res.connections), n(res.refused_lines), n(res.lines)) : t('Aucune des {0} connexions des 7 derniers jours ne serait refusée ({1} lines).', n(res.connections), n(res.lines))}
        {res.truncated ? ' ' + t('Historique très volumineux : seules les combinaisons les plus fréquentes ont été examinées.') : ''}</div>
      {res.rows.length > 0 && <div className="overflow-x-auto rounded-lg border border-line max-h-[60vh] overflow-y-auto"><table className="w-full text-xs min-w-[720px]"><thead><tr><th className="th">{t('Line')}</th><th className="th">{t('IP')}</th><th className="th">{t('AS / opérateur')}</th><th className="th">{t('Motif')}</th><th className="th">{t('Règle')}</th><th className="th text-right">{t('Connexions')}</th></tr></thead>
        <tbody>{res.rows.map((r, i) => <tr key={i}><td className="td font-medium text-slate-200">{r.line}</td><td className="td font-mono">{r.ip}</td><td className="td">{r.asn ? `AS${r.asn}` : t('ASN inconnu')}<div className="text-slate-500 truncate max-w-[220px]">{r.isp || ''}</div></td><td className="td">{r.reason}</td><td className="td font-mono">{r.rule || '—'}</td><td className="td text-right font-mono">{n(r.n)}</td></tr>)}</tbody></table></div>}
      {res.more > 0 && <p>{t('{0} lignes de plus ne sont pas affichées (les plus fréquentes d\'abord).', n(res.more))}</p>}
    </div>}
  </div>;
}

/** Essai en direct des user-agents bloqués (3.22.0) : on tape un user-agent, on voit quelles règles le bloqueraient */
function UaTry({ rules, single = false }) {
  const [ua, setUa] = useState('');
  const hits = ua.trim() ? rules.filter((r) => uaRuleMatches(r, ua)) : [];
  return <div className={single ? 'mt-1' : 'card p-3 mb-3'}>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Input className="!w-full sm:!w-80" placeholder={t('Essai : tapez un user-agent (ex. VLC/3.0.20)')} value={ua} onChange={(e) => setUa(e.target.value)} aria-label={t('User-agent à essayer')} />
      {ua.trim() && (hits.length
        ? <span className="text-red-300" role="status">{single ? t('Cette règle le bloquerait.') : <>{t('Bloqué par :')} {hits.map((r) => <Badge key={r.id ?? r.pattern} color="red">{r.pattern} · {r.mode === 'exact' ? t('exactement') : t('contient')}</Badge>)}</>}</span>
        : <span className="text-emerald-300" role="status">{single ? t('Cette règle ne le bloquerait pas.') : t('Aucune règle ne le bloque.')}</span>)}
    </div>
  </div>;
}

/** Bases pays / ASN de chaque serveur, mise à jour, et outil « Tester une IP » (3.22.0) */
function GeoIpCard() {
  const [st, setSt] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  const [f, setF] = useState({ ip: '', line: '', server_id: '' }); const [res, setRes] = useState(null); const [testing, setTesting] = useState(false);
  const load = () => get('/security/geoip').then(setSt).catch(() => {});
  useEffect(() => { load(); }, []);
  const flag = (cc) => cc && /^[A-Z]{2}$/i.test(cc) ? String.fromCodePoint(...[...cc.toUpperCase()].map((ch) => 0x1F1E6 + ch.charCodeAt(0) - 65)) : '';
  const test = async () => { if (!f.ip.trim()) return; setTesting(true); setRes(null); try { setRes(await post('/security/ip-test', { ip: f.ip.trim(), line: f.line.trim(), server_id: f.server_id ? Number(f.server_id) : undefined })); } catch (e) { setRes({ error: e.message || String(e) }); } finally { setTesting(false); } };
  const bad = (st?.servers || []).some((s) => s.problems.length);
  const VERDICT = { blocked: ['red', t('Bloqué')], allowlisted: ['green', t('Autorisé par la liste d\'autorisation')], asn_unknown: ['yellow', t('Accepté — ASN inconnu')], allowed: ['green', t('Accepté')] };
  const base = (name, date) => (name ? <>{name}{date ? <span className="text-slate-500"> · {date}</span> : null}</> : <span className="text-red-300">{t('absente')}</span>);
  return <div className="card p-4 text-xs text-slate-400 space-y-3">
    <div className="flex flex-wrap items-center gap-2"><p className="font-medium text-slate-200">{t('Bases pays / ASN (pays, ISP, VPN, hébergeurs)')}</p>{st && <Badge color={bad ? 'red' : 'green'}>{bad ? t('à vérifier') : t('à jour')}</Badge>}
      <button className="btn-secondary !py-1 ml-auto" disabled={busy} onClick={async () => { setBusy(true); try { const r = await post('/security/geoip/update'); r.ok ? toast.success(r.output.split('\n').pop()) : toast.error(r.output || t('Échec')); load(); } catch (e) { toast.error(e); } finally { setBusy(false); } }}><RefreshCw size={13} className={busy ? 'animate-spin' : ''} />{t('Mettre à jour les bases')}</button></div>
    <p>{t('Chaque serveur a ses propres bases et les met à jour tous les mois. Le contrôle se fait sur le serveur qui sert le flux : une base absente ou ancienne sur un edge laisse passer ce que le main bloquerait. Une IP sans ASN dans la base principale est cherchée dans la base de complément.')}</p>
    {st?.servers?.length > 0 && <div className="overflow-x-auto rounded-lg border border-line"><table className="w-full text-xs min-w-[680px]"><thead><tr><th className="th">{t('Serveur')}</th><th className="th">{t('Base ASN')}</th><th className="th">{t('Complément')}</th><th className="th">ip2asn</th><th className="th">{t('Base pays')}</th><th className="th">{t('État')}</th></tr></thead>
      <tbody>{st.servers.map((s) => <tr key={s.id}><td className="td font-medium text-slate-200">{s.name} <span className="text-slate-500">{s.type}</span></td>
        <td className="td">{s.status ? base(s.status.asn, s.status.asn_date) : '—'}</td><td className="td">{s.status ? base(s.status.asn2, s.status.asn2_date) : '—'}</td><td className="td">{s.status?.ip2asn ? <>{String(s.status.ip2asn.date).slice(0, 10)}<span className="text-slate-500 font-mono"> · {String(s.status.ip2asn.sha256).slice(0, 8)}</span></> : <span className="text-slate-500">—</span>}</td><td className="td">{s.status ? base(s.status.country, s.status.date) : '—'}</td>
        <td className="td">{s.problems.length ? <span className="text-amber-300">{s.problems.join(' ; ')}</span> : <span className="text-emerald-300">{t('correct')}</span>}</td></tr>)}</tbody></table></div>}
    <div className="border-t border-line pt-3 space-y-2">
      <p className="font-medium text-slate-200">{t('Tester une IP')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('Adresse IP')} className="!mb-0"><Input className="!w-48" value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') test(); }} /></Field>
        <Field label={t('Line (facultatif)')} className="!mb-0"><Input className="!w-44" placeholder={t('identifiant')} value={f.line} onChange={(e) => setF({ ...f, line: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') test(); }} /></Field>
        <Field label={t('Testé sur')} className="!mb-0"><Select className="!w-44" value={f.server_id} onChange={(e) => setF({ ...f, server_id: e.target.value })} options={[{ value: '', label: t('ce serveur (main)') }, ...(st?.servers || []).filter((s) => s.type !== 'main').map((s) => ({ value: String(s.id), label: s.name }))]} /></Field>
        <button className="btn-primary !py-2" disabled={testing || !f.ip.trim()} onClick={test}>{testing ? <Spinner /> : null}{t('Tester')}</button>
      </div>
      {res?.error && <p className="text-red-300" role="alert">{res.error}</p>}
      {res && !res.error && <div className="rounded-lg border border-line bg-bg-3/60 p-3 space-y-1.5 text-slate-300" role="status">
        <div className="flex flex-wrap items-center gap-2"><Badge color={VERDICT[res.verdict]?.[0] || 'gray'}>{VERDICT[res.verdict]?.[1] || res.verdict}</Badge>
          {res.verdict === 'blocked' && <span>{res.rule ? t('par la règle « {0} » ({1})', res.rule, res.scope === 'all' ? t('toutes les lines') : res.scope === 'normal' ? t('lines normales') : t('user-agent')) : res.reason}</span>}
          {res.verdict === 'asn_unknown' && <span>{t('aucune base de ce serveur ne connaît l\'ASN de cette IP : aucune règle ASN ne peut s\'appliquer.')}</span>}</div>
        <div><span className="font-mono">{res.ip}</span> → {flag(res.country)} {res.country || t('pays inconnu')} · {res.asn ? <b>AS{res.asn}</b> : <b className="text-amber-300">{t('ASN inconnu')}</b>} · {res.isp || t('opérateur inconnu')}{res.vpn ? <Badge color="red">VPN</Badge> : res.datacenter ? <Badge color="red">{t('hébergeur')}</Badge> : null}</div>
        <div className="text-slate-400">{t('Base utilisée :')} {res.asn_source || '—'}{res.asn_source ? ` (${(res.asn_source === res.bases?.asn2 ? res.bases?.asn2_date : res.asn_source === res.bases?.asn ? res.bases?.asn_date : String(res.bases?.ip2asn?.date || '').slice(0, 10)) || '?'})` : ''} · {t('serveur')} #{res.server_id}, {t('version')} {res.version}</div>
        {res.line && <div className="text-slate-400">{t('Line testée :')} <b>{res.line}</b></div>}
        {res.line_missing && <div className="text-amber-300">{t('Line introuvable : seul le blocage « Toutes les lines » a été testé.')}</div>}
        {res.normal_rule && <div className="text-amber-300">{t('Une line normale serait bloquée par la règle « {0} » (portée « Lines normales »).', res.normal_rule)}</div>}
        {res.problems?.length > 0 && <div className="text-amber-300">{res.problems.join(' ; ')}</div>}
      </div>}
    </div>
  </div>;
}

const tzNow = (tz) => { try { return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date()); } catch { return '?'; } };
const SEC_SETTINGS = [
  { group: t('Sécurité IP'), items: [
    ['sec_match_subnet', 'bool', t('Même sous-réseau = même IP'), t('Deux adresses du même bloc /24 (ex. 90.12.34.10 et 90.12.34.57) sont considérées comme un seul appareil : utile pour les box dont l\'IP change légèrement (CGNAT).')],
    ['sec_logout_on_ip_change', 'bool', t('Déconnexion du panel si l\'IP change'), t('La session d\'un admin / revendeur est invalidée dès que son adresse IP change (protection contre le vol de session).')],
    ['sec_restrict_same_ip', 'bool', t('Toutes les connexions depuis la même IP'), t('Une line ne peut lire que depuis une seule adresse IP à la fois (plusieurs appareils du même foyer restent possibles). Une autre IP est refusée tant qu\'une lecture est active. Ne s\'applique pas aux restreamers.')],
    ['sec_disallow_2nd_ip', 'bool', t('Interdire une 2e IP'), t('Refuse une seconde adresse IP simultanée pour les lines ayant au plus N connexions (seuil ci-dessous). La vidéo « connexions max » est servie si configurée.')],
    ['sec_disallow_if_conns_lte', 'number', t('Interdire si connexions ≤'), t('Seuil de connexions de la line pour la règle « 2e IP » (1 = seulement les lines à 1 connexion).')],
  ] },
  { group: t('Prévention du restream'), items: [
    ['block_datacenter_asn', 'bool', t('Bloquer les serveurs d\'hébergement (datacenters)'), t('Refuse les lectures depuis une IP dont le réseau (ASN) est dans la liste des datacenters : signe typique d\'un restream. Les lines « restreamer » ne sont pas concernées ; une line peut être autorisée dans sa fiche (« Autoriser les datacenters »). Liste : onglet « VPN / Datacenters ».')],
    ['internal_ip_lock', 'bool', t('Accès internes réservés aux serveurs du panel'), t('Les liens internes entre serveurs (/internal/… : relais d\'un flux du main vers un edge, aperçus, archives) ne répondent qu\'aux adresses IP de vos serveurs. À laisser activé : sans ce verrou, un lien interne qui fuit donne un flux sans line ni connexion visible.')],
    ['internal_allowed_ips', 'text', t('Adresses autorisées pour les accès internes'), t('Adresses IP ou réseaux (CIDR) supplémentaires, séparés par des virgules. À remplir seulement si un de vos serveurs sort sur Internet avec une autre adresse que celle de sa fiche (les refus sont écrits dans Logs → System Logs).')],
    ['block_vpn_asn', 'bool', t('Bloquer les VPN connus'), t('Refuse les lectures depuis une IP dont le réseau est dans la liste des VPN. Réglage séparé des datacenters : une line avec « Autoriser les datacenters » reste bloquée derrière un VPN, sauf si « Autoriser les VPN » est coché dans sa fiche.')],
    ['block_vpn', 'bool', t('Bloquer les proxies / VPN'), t('Refuse les IP identifiées comme VPN ou proxy (liste étendue d\'ASN). Nécessite GeoLite2-ASN.')],
    ['sec_max_downloads', 'number', t('Téléchargements VOD simultanés max'), t('Nombre de films / épisodes qu\'une line peut lire ou télécharger en même temps, indépendamment de ses connexions live. 0 = illimité.')],
  ] },
  { group: t('Anti-flood / anti-spam'), items: [
    ['sec_flood_limit', 'number', t('Limite de flood (requêtes)'), t('Requêtes « lecteur » (player_api, playlists, get.php…) acceptées par IP dans la fenêtre ci-dessous ; au-delà, réponse 429. Les segments et flux vidéo ne sont pas comptés.')],
    ['sec_flood_seconds', 'number', t('Fenêtre de flood (secondes)'), t('Durée de la fenêtre glissante de la limite de flood.')],
    ['sec_auth_flood_limit', 'number', t('Limite d\'échecs d\'authentification'), t('Échecs d\'identification lecteurs tolérés par IP dans la fenêtre ci-dessous avant de ralentir les réponses.')],
    ['sec_auth_flood_seconds', 'number', t('Fenêtre d\'authentification (secondes)'), t('Durée de la fenêtre de comptage des échecs.')],
    ['sec_auth_flood_sleep', 'number', t('Ralentissement (secondes)'), t('Délai ajouté à chaque réponse d\'échec une fois la limite dépassée (ralentit les scanners sans bannir).')],
    ['sec_flood_ip_exclusions', 'list', t('IP exclues du flood'), t('IP ou CIDR jamais limitées ni bannies (vos serveurs, un restreamer de confiance…). Une par ligne.')],
    ['sec_mac_bruteforce', 'number', t('Détection brute-force MAC'), t('Adresses MAC inconnues présentées par une même IP (portail MAG) avant bannissement temporaire.')],
    ['sec_user_bruteforce', 'number', t('Détection brute-force identifiants'), t('Identifiants de line invalides depuis une même IP avant bannissement temporaire.')],
    ['sec_bruteforce_seconds', 'number', t('Fenêtre brute-force (secondes)'), t('Durée pendant laquelle les échecs sont comptés.')],
    ['sec_max_login_attempts', 'number', t('Tentatives de connexion au panel'), t('Échecs de connexion au panel (admin / revendeur) depuis une IP avant bannissement temporaire.')],
    ['auto_ban_minutes', 'number', t('Durée du bannissement automatique (min)'), t('Durée des bans temporaires déclenchés par les règles ci-dessus (visibles dans « Bans automatiques »).')],
    ['admin_ip_whitelist_enabled', 'bool', t('Whitelist IP du panel'), t('Quand activé, seules les IP de l\'onglet « Whitelist admin » peuvent ouvrir le panel (les flux ne sont pas concernés).')],
  ] },
];
function SecuritySettings() {
  const [s, setS] = useState(null); const toast = useToast();
  useEffect(() => { get('/settings').then(setS).catch((e) => toast.error(e)); }, []);
  const save = async () => { try { await put('/settings', s); toast.success(t('Sécurité enregistrée')); } catch (e) { toast.error(e); } };
  if (!s) return null;
  return <div className="space-y-4">
    <div className="flex flex-wrap justify-end gap-2"><button className="btn-secondary" title={t('Invalide tous les liens internes /internal/… déjà émis (à faire si un lien interne a pu fuiter). Les relais entre serveurs se coupent quelques secondes puis repartent.')} onClick={async () => { try { await post('/security/rotate-internal-tokens', {}); toast.success(t('Jetons internes régénérés')); } catch (e) { toast.error(e); } }}><KeyRound size={16} />{t('Régénérer les jetons internes')}</button><button className="btn-primary" onClick={save}><Save size={16} />{t('Enregistrer')}</button></div>
    <GeoIpCard />
    <Ip2asnCard />
    <SimulateCard />
    {SEC_SETTINGS.map((g) => <div key={g.group} className="card p-4"><h3 className="font-medium mb-3">{g.group}</h3>
      <div className="grid md:grid-cols-2 gap-x-8 gap-y-4">{g.items.map(([k, t, l, d]) => <div key={k} className="flex items-start justify-between gap-4 border-b border-line/50 pb-3">
        <div className="min-w-0"><div className="text-sm text-slate-200">{l}</div><div className="text-xs text-slate-500 mt-0.5">{d}</div></div>
        <div className="shrink-0 w-28">{t === 'bool' ? <div className="pt-1 flex justify-end"><Toggle checked={!!s[k]} onChange={(v) => setS({ ...s, [k]: v })} /></div> : t === 'list' ? <Textarea rows={2} className="!w-40" value={Array.isArray(s[k]) ? s[k].join('\n') : ''} onChange={(e) => setS({ ...s, [k]: e.target.value.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) })} /> : <Input type="number" value={s[k] ?? ''} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} />}</div>
      </div>)}</div></div>)}
  </div>;
}
const SEC_TABS = [
  { value: 'settings', label: t('Paramètres de sécurité') },
  { value: 'blocked-ips', label: t('IPs bannies'), fields: [['ip', t('IP / CIDR')], ['reason', t('Motif')], ['expires_at', t('Expire le (vide = permanent)'), 'datetime-local']] },
  { value: 'whitelist', label: t('Whitelist admin'), fields: [['ip', t('IP / CIDR')], ['label', t('Libellé')]] },
  { value: 'blocked-isps', label: t('ISP / VPN bloqués'), fields: [['pattern', t('Nom ISP ou ASxxxx')], ['reason', t('Motif')], ['scope', t('Portée'), 'scope']] },
  { value: 'datacenter-asn', label: t('VPN / Datacenters') },
  { value: 'allowlist', label: t('Autorisés'), fields: [['value', t('IP, réseau (CIDR) ou ASxxxx')], ['label', t('Libellé')]] },
  { value: 'blocked-uas', label: t('User-Agents bloqués'), fields: [['pattern', t('Texte du user-agent')], ['mode', t('Mode'), 'uamode']] },
  { value: 'temp-bans', label: t('Bans automatiques') },
  { value: 'audit', label: t('Audit') },
];
export function Security() {
  const { hasRole } = useAuth();
  const [tab, setTab] = useState('settings'); const [rows, setRows] = useState([]); const [add, setAdd] = useState(null); const [temps, setTemps] = useState([]);
  useUrlParam('tab', setTab, 'settings');
  const toast = useToast();
  const cfg = SEC_TABS.find((t) => t.value === tab);
  // onglet IP : les bans automatiques en cours (temporaires, gardés dans Redis) sont affichés avec les IP bannies à la main
  const load = () => { if (tab === 'settings' || tab === 'datacenter-asn') return; if (tab === 'blocked-ips') get('/security/temp-bans').then(setTemps).catch(() => {}); get(`/security/${tab}${cfg.fields ? '?limit=500' : ''}`).then((r) => setRows(tab === 'datacenter-asn' ? r : (r.rows || r))).catch((e) => toast.error(e)); };
  useEffect(() => { setRows([]); load(); }, [tab]);
  const save = async () => { try { await post(`/security/${tab}`, Object.fromEntries(Object.entries(add).map(([k, v]) => [k, v === '' ? null : v]))); setAdd(null); load(); } catch (e) { toast.error(e); } };
  return <div>
    <PageHeader title={t('Sécurité')} sub={t('Règles anti-restream, anti-flood, bannissements, whitelist du panel et journal d\'audit')}>{cfg?.fields && tab !== 'settings' && <button className="btn-primary" onClick={() => setAdd(Object.fromEntries(cfg.fields.map(([k, , ty]) => [k, ty === 'scope' ? 'normal' : ty === 'uamode' ? 'contains' : ''])))}><Plus size={16} />{t('Ajouter')}</button>}</PageHeader>
    {tab === 'allowlist' && <div className="text-xs text-slate-400 bg-bg-3 border border-line rounded-lg px-3 py-2 mb-3">{t('Les IP, réseaux et ASN de cette liste ne sont jamais bloqués par les règles « ISP / VPN bloqués » et « serveurs d\'hébergement » (client en VPN d\'entreprise, box 4G, restreamer autorisé…). Les autres règles (pays forcé, IP autorisées de la line, User-Agent) s\'appliquent toujours.')}</div>}
    {tab === 'whitelist' && <div className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2 mb-3">{t('La whitelist ne s\'applique que si « admin_ip_whitelist_enabled » est activé dans les Paramètres. Ajoutez votre IP avant d\'activer, sinon vous serez bloqué.')}</div>}
    <Tabs value={tab} onChange={setTab} tabs={SEC_TABS} />
    {tab === 'settings' && <SecuritySettings />}
    {tab === 'blocked-uas' && <><div className="text-xs text-slate-400 bg-bg-3 border border-line rounded-lg px-3 py-2 mb-3">{t('« Contient » : le user-agent du lecteur contient ce texte (Lavf bloque Lavf/60.3.100). « Exactement » : il lui est strictement égal (VLC ne bloque pas VLC/3.0.20). Majuscules et minuscules ne comptent pas. Une line avec « contournement du blocage user-agent » n\'est pas concernée.')}</div><UaTry rules={rows} /></>}
    {tab === 'blocked-ips' && temps.length > 0 && <div className="card overflow-x-auto mb-4"><div className="px-4 py-2 text-sm font-medium border-b border-line">{t('Bans automatiques en cours ({0})', temps.length)} <span className="text-xs text-slate-500 font-normal">{t('— levés tout seuls à la fin du délai')}</span></div>
      <table className="w-full text-sm"><thead><tr><th className="th">IP</th><th className="th">{t('Motif')}</th><th className="th">{t('Expire dans')}</th><th className="th"></th></tr></thead><tbody>{temps.map((r) => <tr key={r.ip}><td className="td font-mono">{r.ip} <Badge color="yellow">auto</Badge></td><td className="td">{r.reason}</td><td className="td">{fmtDuration(r.ttl)}</td><td className="td text-right"><button className="btn-icon text-emerald-400" title={t('Débannir')} onClick={async () => { await del(`/security/temp-bans/${r.ip}`); load(); }}><ShieldCheck size={15} /></button></td></tr>)}</tbody></table></div>}
    {tab !== 'settings' && <div className="card overflow-x-auto">
      {cfg.fields && <table className="w-full text-sm"><thead><tr>{cfg.fields.map(([k, l]) => <th key={k} className="th">{l}</th>)}<th className="th">{t('Créé')}</th><th className="th"></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>{cfg.fields.map(([k]) => <td key={k} className="td font-mono text-xs">{k === 'mode' ? <Select className="!w-36 !py-1" aria-label={t('Mode de la règle')} value={r.mode || 'contains'} onChange={async (e) => { try { await put(`/security/${tab}/${r.id}`, { mode: e.target.value }); load(); } catch (err) { toast.error(err); } }} options={[{ value: 'contains', label: t('Contient') }, { value: 'exact', label: t('Exactement') }]} /> : k === 'scope' ? (r.scope === 'all' ? <Badge color="red">{t('Toutes les lines')}</Badge> : <Badge color="gray">{t('Lines normales')}</Badge>) : k.includes('_at') ? fmtDate(r[k]) : r[k] ?? '—'}{k === 'ip' && r.auto && <Badge color="yellow">auto</Badge>}</td>)}<td className="td text-xs">{fmtDate(r.created_at)}</td><td className="td text-right"><button className="btn-icon text-red-400" onClick={async () => { await del(`/security/${tab}/${r.id}`); load(); }}><Trash2 size={15} /></button></td></tr>)}</tbody></table>}
      {tab === 'datacenter-asn' && <DatacenterAsn />}
      {tab === 'temp-bans' && <table className="w-full text-sm"><thead><tr><th className="th">IP</th><th className="th">{t('Motif')}</th><th className="th">{t('Expire dans')}</th><th className="th"></th></tr></thead><tbody>{rows.map((r) => <tr key={r.ip}><td className="td font-mono">{r.ip}</td><td className="td">{r.reason}</td><td className="td">{fmtDuration(r.ttl)}</td><td className="td text-right"><button className="btn-icon text-emerald-400" title={t('Débannir')} onClick={async () => { await del(`/security/temp-bans/${r.ip}`); load(); }}><ShieldCheck size={15} /></button></td></tr>)}</tbody></table>}
      {tab === 'audit' && <table className="w-full text-sm"><thead><tr><th className="th">{t('Date')}</th><th className="th">{t('Utilisateur')}</th><th className="th">{t('Action')}</th><th className="th">{t('Cible')}</th><th className="th">{t('Détails')}</th><th className="th">IP</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td className="td text-xs">{fmtDate(r.created_at)}</td><td className="td">{r.username || '—'}</td><td className="td"><Badge color="blue">{r.action}</Badge></td><td className="td text-xs">{r.target_type} {r.target_id ? `#${r.target_id}` : ''}</td><td className="td text-xs text-slate-400 font-mono truncate max-w-xs">{JSON.stringify(r.details)}</td><td className="td font-mono text-xs">{r.ip}</td></tr>)}</tbody></table>}
      {tab !== 'datacenter-asn' && !rows.length && <Empty />}
    </div>}
    <Modal open={!!add} onClose={() => setAdd(null)} title={t('Ajouter')} size="sm" footer={<><button className="btn-secondary" onClick={() => setAdd(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Ajouter')}</button></>}>
      {add && cfg.fields?.map(([k, l, type]) => type === 'uamode'
        ? <div key={k} className="mb-3"><Field label={l} className="mb-2"><Select value={add[k]} onChange={(e) => setAdd({ ...add, [k]: e.target.value })} options={[{ value: 'contains', label: t('Contient — le user-agent contient ce texte') }, { value: 'exact', label: t('Exactement — le user-agent est égal à ce texte') }]} /></Field><UaTry single rules={[add]} /></div>
        : type === 'scope'
        ? <div key={k} className="mb-3"><Toggle checked={add[k] === 'all'} onChange={(v) => setAdd({ ...add, [k]: v ? 'all' : 'normal' })} label={t('Bloquer au global (toutes les lines, restreamers et « contournement ISP » compris)')} /><p className="text-xs text-slate-500 mt-1">{t('Décoché : seules les lines normales sont bloquées ; les lines restreamer et celles avec « Contournement ISP bloqués » passent. La liste « Autorisés » prime dans les deux cas.')}</p></div>
        : <Field key={k} label={l} className="mb-3"><Input type={type || 'text'} value={add[k]} onChange={(e) => setAdd({ ...add, [k]: e.target.value })} /></Field>)}
    </Modal>
  </div>;
}

// ---------------- Paramètres ----------------
const SETTINGS = [
  { group: t('Général'), tab: 'general', items: [['panel_name', t('Nom du panel'), 'text'], ['panel_language', t('Langue par défaut du panel'), 'select', [['fr', 'Français'], ['en', 'English'], ['es', 'Español'], ['it', 'Italiano'], ['de', 'Deutsch'], ['nl', 'Nederlands'], ['ar', 'العربية']], t('Langue proposée aux nouveaux utilisateurs ; chacun peut ensuite choisir la sienne dans le menu')], ['timezone', t('Fuseau horaire du panel (heures EPG envoyées aux apps, server_info.timezone)'), 'select', [[t('Europe/Paris'), t('Europe/Paris (France, Belgique)')], [t('Europe/Brussels'), t('Europe/Brussels')], [t('Europe/Zurich'), t('Europe/Zurich')], [t('Europe/Luxembourg'), t('Europe/Luxembourg')], [t('Europe/London'), t('Europe/London')], [t('Europe/Madrid'), t('Europe/Madrid')], [t('Europe/Rome'), t('Europe/Rome')], [t('Europe/Berlin'), t('Europe/Berlin')], [t('Europe/Lisbon'), t('Europe/Lisbon')], [t('Europe/Amsterdam'), t('Europe/Amsterdam')], [t('Europe/Istanbul'), t('Europe/Istanbul')], [t('Africa/Casablanca'), t('Africa/Casablanca (Maroc)')], [t('Africa/Algiers'), t('Africa/Algiers (Algérie)')], [t('Africa/Tunis'), t('Africa/Tunis (Tunisie)')], [t('Africa/Dakar'), t('Africa/Dakar (Sénégal)')], [t('Africa/Abidjan'), t('Africa/Abidjan (Côte d\'Ivoire)')], [t('Indian/Reunion'), t('Indian/Reunion (La Réunion)')], [t('America/Martinique'), t('America/Martinique (Antilles)')], [t('America/Montreal'), t('America/Montreal (Québec)')], [t('America/New_York'), t('America/New_York')], [t('America/Los_Angeles'), t('America/Los_Angeles')], [t('Asia/Dubai'), t('Asia/Dubai')], [t('Asia/Beirut'), t('Asia/Beirut')], ['UTC', 'UTC']], t('Les heures de programme (EPG) envoyées aux apps sont exprimées dans ce fuseau : si l\'EPG est décalé de 1 ou 2 h dans les apps, c\'est ici que ça se règle.')], ['welcome_message', t('Message d\'accueil (player_api)'), 'text'], ['default_user_agent', t('User-Agent envoyé aux sources (défaut : VLC ; un UA navigateur type Mozilla/5.0 fonctionne aussi)'), 'text']] },
  { group: t('Actualisation en direct'), tab: 'general', items: [['live_refresh_seconds', t('Fréquence d\'actualisation des données en direct (secondes)'), 'number', null, t('Connexions actives, flux allumés, débits et état des serveurs (bandeau du haut, Dashboard, Serveurs). 5 par défaut, de 2 à 60. Appliqué en quelques secondes, sans redémarrage.')]] },
  { group: 'TMDB', tab: 'vod', items: [['tmdb_api_key', t('Clé API TMDB (v3)'), 'password'], ['tmdb_language', t('Langue (fr-FR, en-US…)'), 'text']] },
  { group: t('Streaming'), tab: 'streaming', items: [['hls_pacing', t('Lissage du débit sortant HLS (limite chaque téléchargement de segment à N × le débit du flux)'), 'bool', null, t('Évite les dents de scie sur la bande passante quand beaucoup de spectateurs regardent la même chaîne : les segments sont envoyés à vitesse contrôlée au lieu de pleine vitesse. Sans effet sur les flux MPEG-TS (déjà continus).')], ['hls_pacing_factor', t('Facteur de lissage (× débit du flux)'), 'number', null, t('2 par défaut : un segment de 6 s est reçu en ~3 s, le lecteur garde son avance. 1,5 = plus lisse mais moins de marge ; 3 = plus de marge, moins lisse.')], ['api_response_cache', t('Cache des réponses API (listes chaînes / VOD / séries, 60 s)'), 'bool', null, t('Réponses sérialisées et compressées une fois, servies telles quelles aux apps : divise par 10 le CPU des rechargements de listes. Invalidé automatiquement à chaque modification du catalogue ou des bouquets.')], ['max_connection_hours', t('Anti-AFK : durée maximale d\'une connexion (heures)'), 'select', [['0', t('Désactivé')], ['6', '6 h'], ['12', '12 h'], ['24', '24 h'], ['48', '48 h']], t('Coupe les connexions ouvertes depuis plus longtemps (télévision laissée allumée, lecteur oublié). Les lines restreamer ne sont jamais concernées. Le lecteur peut se reconnecter aussitôt ; les lecteurs HLS voient simplement leur session repartir de zéro.')], ['stall_timeout_seconds', t('Tolérance : secondes sans nouveau segment avant bascule de source'), 'number', null, t('Une source qui ne produit plus rien pendant ce délai est abandonnée pour la suivante (défaut 45 s ; avant 2.3.13 : 18-20 s, trop court pour les sources HLS qui « sautent » des segments).')], ['source_read_timeout_seconds', t('Tolérance : délai de lecture réseau des sources (s)'), 'number', null, t('Temps d\'attente d\'une réponse de la source avant que FFmpeg ne considère la connexion perdue (défaut 20 s).')], ['restreamer_force_ts', t('Restreamers : imposer la sortie MPEG-TS (.ts)'), 'bool', null, t('Même si le restreamer utilise des liens .m3u8, le panel lui sert du TS continu (liens .ts dans get.php, lecture /live/…/id.m3u8 servie en TS, mode jeton inclus).')], ['ts_pacing', t('Lisser le débit des lecteurs TS'), 'bool', null, t('Les segments complets sont envoyés progressivement (≈ débit du flux × 1,3) au lieu d\'une rafale toutes les 6 s vers tous les lecteurs en même temps — supprime les pics de bande passante sortante. Sans effet sur les lecteurs HLS.')], ['ts_chunk_kb', t('Taille des morceaux envoyés aux lecteurs TS lissés (Ko)'), 'number', null, t('256 par défaut (32 à 1024). Plus grand = moins de CPU par spectateur (moins d\'itérations), lissage un peu moins fin. Nouvelles connexions seulement.')], ['drain_max_minutes', t('Redémarrage : durée maximale de fin de service de l\'ancienne version (minutes)'), 'number', null, t('120 par défaut. À un redémarrage ou une mise à jour, les lecteurs en cours restent servis par l\'ancienne version ; passé ce délai, ceux qui restent sont coupés.')], ['client_prebuffer_seconds', t('Préchargement lecteurs (s) — lines normales'), 'number', null, t('Secondes de flux envoyées d\'un coup à la connexion (.ts) : plus = démarrage plus tolérant aux coupures, moins = plus proche du direct. Recommandé : 3.')], ['restreamer_prebuffer_seconds', t('Préchargement lecteurs (s) — restreamers'), 'number', null, t('Idem pour les lines restreamer. Recommandé : 2 (plus faible que les lecteurs normaux pour réduire la latence côté restreamer).')], ['low_latency_prebuffer_seconds', t('Préchargement « faible latence » (s)'), 'number', null, t('Secondes de préchargement utilisées quand un client active le mode faible latence depuis l\'espace client. Recommandé : 1.')], ['stream_igndts', t('Ignorer les DTS des sources TS (+igndts)'), 'bool', null, t('Désactivé = flux entrelacés fluides (recommandé). À activer seulement pour une source DVB dont les horodatages sont incohérents.')], ['player_default_format', t('Format par défaut des lecteurs (apps Xtream)'), 'select', [['hls', t('HLS (m3u8) — comme avant la 1.9.2')], ['ts', t('MPEG-TS continu (.ts) (recommandé)')]]], ['ffmpeg_path', t('Chemin FFmpeg'), 'text'], ['ffprobe_path', t('Chemin ffprobe'), 'text'], ['hls_segment_duration', t('Durée des segments HLS (s)'), 'number', null, t('6 = recommandé (36 s de fenêtre, lecture stable) ; 2 = latence minimale mais plus sensible aux coupures. Redémarrer les flux pour appliquer.')], ['hls_list_size', t('Segments dans la playlist'), 'number'], ['on_demand_idle_timeout', t('Arrêt on-demand après inactivité (s)'), 'number'], ['stream_restart_delay', t('Délai avant redémarrage (s)'), 'number', null, t('Après épuisement des sources de secours. Avec plusieurs sources, la bascule vers la suivante est immédiate (0,2 s).')], ['source_failback_minutes', t('Retour sur la source 1 : test toutes les (min)'), 'number', null, t('Quand un flux tourne sur une source de secours, la source principale est re-testée à cet intervalle et reprise dès qu\'elle répond, sans couper les lecteurs. 0 = jamais.')], ['stream_max_restarts', t('Redémarrages max (0 = infini)'), 'number']] },
  { group: t('Lecture (applications)'), tab: 'streaming', items: [['ts_initial_burst_kb', t('Tampon initial MPEG-TS envoyé au lecteur (Ko)'), 'number', null, t('Plus grand = démarrage plus rapide sur VLC / Smarters PC (2048–4096 conseillé)')], ['hls_legacy_compat', t('Playlists HLS compatibles anciens lecteurs (version 3, sans INDEPENDENT-SEGMENTS)'), 'bool'], ['play_token_ttl_seconds', t('Jetons restreamer : délai pour démarrer la lecture (s)'), 'number', null, t('Lines en « mode jetons » : /play/token.php?username&password&stream=ID&type=live&output=ts&viewer=<id> → URL à usage unique')]] },
  { group: t('Discord : alertes'), tab: 'integrations', items: [['alerts_enabled', t('Envoyer les alertes dans un salon Discord'), 'bool', null, t('Une alerte par problème, un rappel tant qu\'il dure, un message « résolu » quand il disparaît. Contrôle chaque minute, sur le serveur main.')], ['alerts_webhook', t('Lien du webhook des alertes'), 'text', null, t('Un webhook distinct de celui du status des services : Discord → Modifier le salon → Intégrations → Webhooks → Nouveau webhook → Copier l\'URL.')], ['alerts_remind_hours', t('Rappel tant que le problème dure (heures, 0 = jamais)'), 'number'], ['alerts_min_minutes', t('Durée minimale d\'un problème avant d\'alerter (minutes)'), 'number', null, t('Ignore les à-coups. S\'applique aux limites et aux disques ; les autres types ont leur propre délai ci-dessous.')],
    ['alerts_on_limit', t('Serveur proche de sa limite'), 'bool'], ['alerts_limit_pct', t('Seuil clients ou débit (% de la limite du serveur)'), 'number', null, t('Sert aussi de seuil « proche de la limite » sur la page Capacité. Sans effet sur un serveur sans limite.')], ['alerts_cpu_pct', t('Seuil CPU (%, 0 = ne pas surveiller le CPU)'), 'number'], ['alerts_cpu_minutes', t('CPU au-dessus du seuil pendant (minutes)'), 'number'],
    ['alerts_on_offline', t('Serveur hors ligne, puis de retour'), 'bool'], ['alerts_offline_minutes', t('Hors ligne depuis (minutes)'), 'number'],
    ['alerts_on_stream', t('Flux tombé (chaîne permanente en erreur, sans source ou en redémarrages répétés)'), 'bool', null, t('Les chaînes à la demande et les chaînes arrêtées à la main ne sont pas concernées. Plus de 5 flux en même temps : un seul message.')], ['alerts_stream_minutes', t('Flux en panne depuis (minutes)'), 'number'],
    ['alerts_on_disk', t('Disque système ou disque d\'archive presque plein'), 'bool'], ['alerts_disk_gb', t('Seuil : moins de (Go libres)'), 'number'], ['alerts_disk_pct', t('Seuil : moins de (% libres)'), 'number'],
    ['alerts_on_ssl', t('Certificat SSL bientôt expiré, ou renouvellement échoué'), 'bool'], ['alerts_ssl_days', t('Expire dans moins de (jours)'), 'number'],
    ['alerts_on_backup', t('Sauvegarde échouée, ou plus de sauvegarde réussie'), 'bool'], ['alerts_backup_days', t('Aucune sauvegarde réussie depuis (jours)'), 'number'],
    ['alerts_on_update', t('Mise à jour du panel échouée'), 'bool']] },
  { group: t('Discord : status des services'), tab: 'integrations', items: [['discord_status_enabled', t('Publier le status des services dans un salon Discord'), 'bool'], ['discord_status_webhook', t('Lien du webhook Discord'), 'text', null, t('Discord → Modifier le salon → Intégrations → Webhooks → Nouveau webhook → Copier l\'URL. Le panel publie UN message puis le met à jour (pas de nouveau message à chaque passage).')], ['discord_status_interval', t('Actualisation (secondes)'), 'number', null, t('10 au minimum. Discord limite les modifications : en cas de refus, le panel attend puis reprend seul.')], ['discord_status_all', t('Inclure aussi les services non publics'), 'bool']] },
  { group: t('Edges : accès au main'), tab: 'network', items: [['edge_main_host', t('IP directe du main vue par les edges (PostgreSQL, Redis, paquet de mise à jour)'), 'text', null, t('Vide = détection automatique : hôte du serveur main (page Serveurs) s\'il est une IP, sinon IP publique de la machine. Ne mettez JAMAIS un domaine derrière Cloudflare : PostgreSQL et Redis n\'y passent pas. Utilisé à l\'installation d\'un edge et par « Réparer l\'accès » (qui réécrit DATABASE_URL / REDIS_URL / MAIN_URL sur l\'edge).')]] },
  { group: t('Panel & accès'), tab: 'general', items: [['panel_access_code', t('Code d\'accès du panel (URL http://serveur/<code>/)'), 'text', null, t('Comme sur les panels Xtream classiques : sans le code, le panel répond 404. Vide = accès normal. Notez-le avant d\'enregistrer !')], ['panel_theme', t('Thème par défaut'), 'select', [['clair', t('Clair (défaut)')], ['sable', t('Sable (chaud)')], ['menthe', t('Menthe')], ['indigo', t('Sombre indigo')], ['ocean', t('Océan')], ['emerald', t('Émeraude')], ['purple', t('Violet')], ['sunset', t('Sunset')], ['crimson', t('Crimson')], ['graphite', t('Graphite')]]]] },
  { group: t('Rétention des logs (jours)'), tab: 'logs', items: [['log_out_of_bouquet', t('Journaliser les lectures « hors bouquet »'), 'bool', null, t('Désactivez pour ne plus voir les lignes « stream #x hors bouquet » dans les logs de lecture')], ['log_retention_days', t('Logs système / streams / lecture'), 'number'], ['activity_retention_days', t('Activité des lines (connexions)'), 'number'], ['audit_retention_days', t('Journal d\'audit (actions du panel)'), 'number'], ['restart_log_retention_days', t('Redémarrages de streams'), 'number'], ['server_stats_retention_days', t('Statistiques serveurs (graphiques)'), 'number']] },
  { group: t('Désentrelacement 50i → 50p'), tab: 'streaming', items: [['deinterlace_profile_id', t('Profil FFmpeg utilisé quand « Désentrelacer » est coché sans profil sur le stream'), 'profile', null, t('Les flux TNT/satellite 25i sont réencodés en 50 images pleines par seconde (bwdif). Utilisez le profil NVENC/QSV si vous avez un GPU.')], ['watch_urls_minutes', t('Fréquence de scan des pages surveillées (Boîte VOD, min)'), 'number'], ['vod_folders_minutes', t('Fréquence de scan des dossiers surveillés (Boîte VOD, min)'), 'number']] },
  { group: t('API (XUI.ONE / Xtream Codes legacy)'), tab: 'network', items: [['api_enabled', t('API d\'administration activée (/api.php, clé par utilisateur dans Profil)'), 'bool'], ['api_access_code', t('Code d\'accès XUI (URL http://serveur/<code>/?api_key=…)'), 'text', null, t('Optionnel — vide = /api.php uniquement')], ['line_auth_cache_seconds', t('Cache d\'authentification des lines (s)'), 'number', null, t('Redis. Invalidé automatiquement à chaque modification de line')], ['expiring_soon_days', t('Seuil « expire bientôt » (jours)'), 'number']] },
  { group: t('Enregistrement des replays'), tab: 'replay', items: [['recordings_dir', t('Dossier des enregistrements (Contenu → Recordings)'), 'text', null, t('Vide = dossier « recordings » des données du panel. Les films créés par un enregistrement y sont stockés, sur le serveur principal.')], ['archive_segment_seconds', t('Taille des segments d\'archive (s)'), 'number'], ['archive_quality', t('Compression des archives catch-up (par défaut)'), 'select', [['off', t('Copie (qualité source, aucun CPU)')], ['light', t('Légère — 720p H.264 ≈ 1,5 Mbps (réencodage CPU)')], ['strong', t('Forte — 540p H.264 ≈ 800 kbps (réencodage CPU)')]], t('Réencoder les enregistrements divise l\'espace disque par 3 à 8 selon la source, au prix d\'un encodage x264 par chaîne archivée sur le serveur qui enregistre. Modifiable par chaîne. Appliqué à chaud, sans redémarrer le flux.')], ['archive_cpu', t('Charge CPU de la compression'), 'select', [['normal', t('Normale (cadence d\'origine)')], ['low', t('Réduite — 25 images/s max (≈ −33 % de CPU sur une source 50 i/s)')], ['min', t('Minimale — 25 images/s max + encodage ultrafast (≈ −57 % de CPU, fichiers ≈ +50 %)')]], t('Ne concerne que les compressions « Légère » et « Forte » (la copie ne consomme pas de CPU). Le réencodage tourne toujours en priorité basse pour ne pas gêner les flux en direct. Appliqué à chaud.')], ['archive_min_free_gb', t('Espace libre minimal (Go)'), 'number', null, t('En dessous, l\'enregistrement est suspendu sur le serveur concerné et les segments les plus anciens sont supprimés.')]] },
  { group: t('Watch folder'), tab: 'vod', items: [['watch_folder_enabled', t('Watch folder : importer automatiquement les nouveaux fichiers vidéo'), 'bool'], ['watch_folder_path', t('Dossier surveillé (chemin absolu sur le main)'), 'text'], ['watch_folder_minutes', t('Fréquence de scan (min)'), 'number']] },
  { group: t('Réseau / Cloudflare / SSL'), tab: 'network', items: [['cloudflare_enabled', t('Relai Cloudflare activé (proxy orange) : afficher les vraies IP clients (CF-Connecting-IP)'), 'bool'], ['ssl_email', t('Email Let\'s Encrypt (certificats SSL des serveurs)'), 'email', null, t('Utilisé par « Générer le certificat SSL » sur la page Serveurs')], ['cloudflare_api_token', t('Jeton API Cloudflare (certificats SSL par défi DNS)'), 'password', null, t('Jeton « Modifier la zone DNS » (Cloudflare → Mon profil → Jetons API → modèle « Modifier la zone DNS »). Renseigné, les certificats sont obtenus par défi DNS-01 via l\'API Cloudflare : plus besoin que Let\'s Encrypt joigne le serveur sur le port 80, et ça fonctionne derrière le proxy Cloudflare (nuage orange). Vide = défi HTTP classique.')]] },
  { group: t('Serveur SMTP (envoi d\'e-mails : Bilan, tests)'), tab: 'mail', items: [['smtp_host', t('Hôte SMTP (ex. smtp.gmail.com, smtp.office365.com, mail.ovh.net)'), 'text'], ['smtp_port', t('Port (587 = STARTTLS, 465 = SSL)'), 'number'], ['smtp_secure', t('Connexion SSL directe (port 465)'), 'bool'], ['smtp_user', t('Utilisateur SMTP'), 'text'], ['smtp_password', t('Mot de passe SMTP (Gmail : mot de passe d\'application)'), 'password'], ['smtp_from', t('Adresse expéditeur'), 'text'], ['smtp_from_name', t('Nom expéditeur (vide = nom du panel)'), 'text'], ['mail_cc', t('Copie (Cc) de tous les e-mails envoyés'), 'text', null, t('Une ou plusieurs adresses séparées par des virgules. Visibles par le destinataire.')], ['mail_bcc', t('Copie cachée (Cci) de tous les e-mails envoyés'), 'text', null, t('Une ou plusieurs adresses séparées par des virgules. Invisibles pour le destinataire : pratique pour vérifier qu\'un e-mail est bien parti. S\'applique aussi aux e-mails envoyés par le SMTP d\'un revendeur.')]] },
  { group: t('Alertes serveurs edge'), tab: 'mail', items: [['alert_edge_enabled', t('Alerter quand un edge devient injoignable (et quand il revient)'), 'bool', null, t('Hors ligne = plus de statistiques reçues de l\'edge depuis 90 s, ou injoignable en HTTP par le main. Vérifié toutes les 30 s.')], ['alert_edge_mail_to', t('E-mail(s) destinataire(s) (séparés par des virgules)'), 'text', null, t('Envoyé avec le serveur SMTP ci-dessus.')], ['alert_edge_grace_minutes', t('Délai avant alerte (minutes)'), 'number', null, t('Évite les alertes sur une micro-coupure. Défaut : 2.')], ['alert_edge_discord', t('Envoyer aussi sur Discord'), 'bool'], ['alert_edge_discord_webhook', t('Webhook Discord des alertes (vide = celui des demandes clients)'), 'text']] },
  { group: t('E-mail du Bilan'), tab: 'mail', items: [['wrapped_link_days', t('Validité du lien Bilan (jours)'), 'number']] },
  { group: t('Domaines & SSL'), tab: 'network', items: [['reseller_domains_enabled', t('Les revendeurs peuvent demander leurs propres domaines (approbation admin)'), 'bool'], ['ssl_renew_days', t('Renouveler les certificats SSL quand il reste moins de N jours (vérification quotidienne)'), 'number'], ] },
  { group: t('Notifications'), tab: 'general', items: [['notify_push_enabled', t('Notifications push (nouveau ticket, nouveau message, domaine à approuver / approuvé) — chaque appareil doit ensuite être activé ci-dessous'), 'bool']] },
  { group: t('Statistiques & Bilan (wrapped)'), tab: 'general', items: [['watch_stats_enabled', t('Statistiques de visionnage par line (temps par chaîne, films / séries lancés, habitudes)'), 'bool'], ['vod_count_launches', t('Compter les lancements des films / épisodes en direct source (le lecteur passe par le panel puis est redirigé vers l\'origine : aucune bande passante consommée)'), 'bool'], ['wrapped_public_enabled', t('Lien public « Bilan » partageable aux clients (/wrapped/<jeton>)'), 'bool'], ['wrapped_link_days', t('Validité du lien Bilan (jours)'), 'number']] },
  { group: t('Espace client'), tab: 'client', items: [['client_portal_enabled', t('Espace client activé'), 'bool', null, t('Les clients se connectent avec les identifiants de leur line pour suivre leur abonnement, demander des ajouts et signaler des bugs.')], ['client_requests_per_day', t('Demandes maximum par utilisateur et par 24 h (tous types)'), 'number', null, t('0 = illimité (défaut : 10). Compte TOUS les types (ajouts films / séries, bugs) sur 24 h glissantes et s\'applique EN PLUS des quotas films / séries ci-dessous : mettez 0 ici si vous ne voulez que les quotas par type.')], ['client_max_pending', t('Demandes en attente maximum par utilisateur'), 'number', null, t('Au-delà, le client doit attendre que ses demandes soient traitées. 0 = illimité (défaut : 20).')], ['client_quota_movie_count', t('Demandes d\'ajout de FILMS max par utilisateur'), 'number', null, t('0 = illimité (dans la limite globale ci-dessus).')], ['client_quota_movie_period', t('… période (films)'), 'select', [['week', t('par semaine (7 jours glissants) — défaut')], ['day', t('par jour (24 h glissantes)')]]], ['client_quota_series_count', t('Demandes d\'ajout de SÉRIES max par utilisateur'), 'number', null, t('0 = illimité (dans la limite globale ci-dessus).')], ['client_quota_series_period', t('… période (séries)'), 'select', [['week', t('par semaine (7 jours glissants) — défaut')], ['day', t('par jour (24 h glissantes)')]]], ['client_portal_notice', t('Bandeau d\'information affiché aux clients'), 'textarea', null, t('Vide = pas de bandeau. Ex. maintenance en cours, délais de traitement…')], ['client_player_edge_mode', t('Chaînes diffusées par un edge (lecteur web)'), 'select', [['relay', t('Relais par le main (recommandé : fonctionne partout)')], ['direct', t('Direct : le navigateur lit sur l\'edge (économise la bande passante du main ; exige un edge à jour, en HTTPS si l\'espace client l\'est)')]], t('En relais, le main lit le flux de l\'edge et produit la version navigateur (CPU et bande passante sur le main).')], ['web_player_hevc_policy', t('Lecteur web : vidéos HEVC (x265)'), 'select', [['require', t('Navigateur avec décodeur HEVC obligatoire (aucun réencodage, aucun CPU — Firefox et Chrome sans accélération refusés)')], ['transcode', t('Réencoder en H.264 pour les navigateurs sans HEVC (~1 à 2 cœurs CPU par lecture)')]], t('Avec « obligatoire », le lecteur web affiche un message aux navigateurs incompatibles et renvoie vers l\'application.')], ['web_vod_max_height', t('Lecteur web : hauteur max des VOD réencodés (mode « réencoder » uniquement)'), 'number', null, t('0 = résolution d\'origine. 1080 par défaut ; 720 divise le CPU par ~2 pour un film HEVC 1080p réencodé à la volée (~1 à 2 cœurs par lecture). Les navigateurs qui décodent le HEVC (Safari, Edge / Chrome avec accélération matérielle) reçoivent la vidéo telle quelle.')], ['web_player_deinterlace', t('Lecteur web : désentrelacer les chaînes TNT / satellite (réencodage H.264, CPU élevé)'), 'bool', null, t('Désactivé : ces chaînes sont marquées « Appli uniquement » dans le lecteur web (aucun transcodage vidéo). Activé : une variante désentrelacée est produite à la demande, environ un cœur CPU par chaîne regardée sur le web.')], ['client_player_notice', t('Message en haut du lecteur web'), 'textarea', null, t('Affiché en bandeau au-dessus du lecteur (TV, films, séries). Vide = rien. Ex. : « Maintenance ce soir 23 h », « Le lecteur web est en bêta ».')], ['client_portal_renew_url', t('Lien du bouton « Renouveler »'), 'text', null, t('Vide = bouton masqué. Ex. lien vers votre boutique ou votre WhatsApp.')], ['client_portal_contact_email', t('E-mail de contact affiché aux clients'), 'text'], ['client_portal_logo_url', t('URL du logo (vide = logo par défaut)'), 'text']] },
  { group: t('Espace client : test de connexion et reprise de lecture'), tab: 'client', items: [
    ['client_speedtest_enabled', t('Page « Tester ma connexion »'), 'bool', null, t('Le client mesure le temps de réponse et le débit vers chaque serveur de diffusion et lit un verdict en clair. Limites : 5 tests par heure et par compte, 10 secondes et 25 Mo par mesure, refus si le serveur est proche de sa limite. Les résultats sont visibles dans la fiche de la line.')],
    ['client_resume_sync', t('Reprise de lecture entre appareils et rangée « Continuer à regarder »'), 'bool', null, t('La position des films et des épisodes est gardée sur le serveur, par line, depuis le lecteur web. Positions effacées après 6 mois.')]] },
  { group: t('E-mails aux clients'), tab: 'client', items: [['client_mail_enabled', t('Envoyer des e-mails aux clients (accusé de réception, changements de statut)'), 'bool', null, t('Utilise le serveur SMTP de l\'onglet E-mail. Le client doit avoir renseigné son adresse.')], ['client_discord_webhook', t('Webhook Discord (nouvelles demandes)'), 'text', null, t('URL de webhook d\'un salon Discord (Paramètres du salon → Intégrations → Webhooks). Chaque nouvelle demande y est publiée avec titre, type, affiche et détails.')], ['client_mail_admin_notify', t('Prévenir cet e-mail admin à chaque nouvelle demande (vide = non)'), 'text']] },
  { group: t('Multi-serveurs'), tab: 'streaming', items: [['lb_mode', t('Mode de load balancing'), 'select', [['clients', t('Moins de clients')], ['bandwidth', t('Bande passante : le plus gros serveur d\'abord (jusqu\'à 90 %)')], ['order', t('Ordre (poids puis ID)')], ['round_robin', t('Round-robin')], ['capacity', t('Capacité proportionnelle (% de clients max — ignore le poids)')]]], ['quality_recheck_minutes', t('Re-vérification de la qualité des flux (min, 0 = off)'), 'number'], ['probe_timeout_seconds', t('Timeout d\'analyse ffprobe (s)'), 'number']] },
];
/** Notifications sur CET appareil : état, activation, test */
function PushDevice() {
  const [st, setSt] = useState('…'); const [busy, setBusy] = useState(false); const toast = useToast();
  const refresh = () => pushState().then(setSt);
  useEffect(() => { refresh(); }, []);
  const on = async () => { setBusy(true); try { await enablePush(); toast.success(t('Notifications activées sur cet appareil')); } catch (e) { toast.error(e); } finally { setBusy(false); refresh(); } };
  const off = async () => { setBusy(true); try { await disablePush(); toast.info(t('Notifications désactivées sur cet appareil')); } finally { setBusy(false); refresh(); } };
  const test = async () => { try { const r = await post('/push/test'); toast.success(r.sent ? t('Notification de test envoyée') : t('Aucun appareil abonné')); } catch (e) { toast.error(e); } };
  const label = { unsupported: t('Non supporté par ce navigateur'), denied: t('Refusées dans le navigateur (à réautoriser dans ses réglages)'), on: t('Activées sur cet appareil'), off: t('Désactivées sur cet appareil') }[st] || st;
  return <div className="card p-4 mt-4 text-sm"><h3 className="font-medium mb-1">{t('Notifications sur cet appareil')}</h3>
    <p className="text-xs text-slate-500 mb-3">{t('Les notifications sont envoyées par appareil (téléphone, PC…). Sur iPhone, installez d\'abord le panel en Web App (Safari → Partager → Sur l\'écran d\'accueil) puis activez ici.')}{isIOS() && !isStandalone() ? t(' Vous êtes sur iPhone dans Safari : installez la Web App pour pouvoir activer.') : ''}</p>
    <div className="flex flex-wrap items-center gap-2"><Badge color={st === 'on' ? 'green' : st === 'denied' ? 'red' : 'gray'} dot>{label}</Badge>
      {st === 'off' && <button className="btn-primary !py-1.5" disabled={busy} onClick={on}>{t('Activer sur cet appareil')}</button>}
      {st === 'on' && <><button className="btn-secondary !py-1.5" onClick={test}>{t('Envoyer un test')}</button><button className="btn-secondary !py-1.5" disabled={busy} onClick={off}>{t('Désactiver')}</button></>}
    </div></div>;
}
const WELCOME_VARS = [['{username}', 'identifiant'], ['{password}', 'mot de passe'], ['{server_url}', 'adresse du serveur'], ['{m3u_url}', 'lien M3U'], ['{epg_url}', 'lien EPG'], ['{client_url}', 'espace client'], ['{exp_date}', 'date d\'expiration'], ['{max_connections}', 'connexions'], ['{panel}', 'nom du panel'], ['{email}', 'e-mail du client'], ['{contact}', 'adresse expéditeur']];
/** Carte de composition d'un e-mail (création de compte, réinitialisation) : modal sujet / corps, variables, aperçu, test */
function MailTemplateCard({ s, setS, kind, title, desc, vars, defaultSubject, defaultBody, toggleKey, toggleLabel }) {
  const [open, setOpen] = useState(false); const [subject, setSubject] = useState(''); const [body, setBody] = useState(''); const [prev, setPrev] = useState(null); const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const kS = `${kind}_mail_subject`, kB = `${kind}_mail_body`;
  const openEditor = () => { setPrev(null); setSubject(s[kS] || defaultSubject); setBody(s[kB] || defaultBody); setOpen(true); };
  useEffect(() => { if (!open) return; const tm = setTimeout(() => post(`/mail/${kind}-preview`, { subject, body }).then(setPrev).catch(() => {}), 300); return () => clearTimeout(tm); }, [open, subject, body, kind]);
  const insert = (v) => setBody((b) => b + v);
  const saveTpl = async () => { const next = { ...s, [kS]: subject, [kB]: body }; setS(next); try { await put('/settings', next); toast.success(t('E-mail enregistré')); setOpen(false); } catch (e) { toast.error(e); } };
  const sendTest = async () => { setBusy(true); try { await put('/settings', { ...s, [kS]: subject, [kB]: body }); await post(`/mail/${kind}-test`, { to }); toast.success(t('Test envoyé à {0}', to)); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="card p-4 mt-4 text-sm space-y-3">
    <div className="flex items-center justify-between flex-wrap gap-2"><h3 className="font-medium">{title}</h3>{toggleKey && <Toggle checked={s[toggleKey] !== false} onChange={(v) => setS({ ...s, [toggleKey]: v })} label={toggleLabel} />}</div>
    <p className="text-xs text-slate-500">{desc}</p>
    <div className="flex flex-wrap items-center gap-3"><button className="btn-secondary" onClick={openEditor}><Pencil size={15} />{t('Composer l\'e-mail')}</button></div>
    <Modal open={open} onClose={() => setOpen(false)} title={title} size="xl" footer={<><div className="flex items-center gap-2 mr-auto"><Input className="!w-56" type="email" placeholder="test@exemple.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-secondary" disabled={busy || !to} onClick={sendTest}>{t('Envoyer un test')}</button></div><button className="btn-secondary" onClick={() => setOpen(false)}>{t('Annuler')}</button><button className="btn-primary" onClick={saveTpl}><Save size={15} />{t('Enregistrer')}</button></>}>
      <div className="grid lg:grid-cols-2 gap-4">
        <div className="space-y-3">
          <Field label={t('Sujet')}><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label={t('Corps (HTML simple autorisé : <p>, <b>, <br>, <a>)')} hint={t('Cliquez sur une variable pour l\'insérer')}><Textarea rows={14} className="!font-sans !text-sm" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-1.5">{vars.map(([v, l]) => <button key={v} type="button" className="badge bg-bg-4 hover:bg-bg-3 text-slate-200 cursor-pointer" title={t(l)} onClick={() => insert(v)}>{v}</button>)}</div>
        </div>
        <div><div className="label">{t('Aperçu')}{prev?.subject ? ` — ${prev.subject}` : ''}</div><div className="rounded-lg overflow-hidden border border-line bg-white" style={{ height: 500 }}>{prev?.html ? <iframe title={t('aperçu')} srcDoc={prev.html} className="w-full h-full" /> : <div className="p-4 text-slate-500 text-xs">{t('Aperçu…')}</div>}</div></div>
      </div>
    </Modal>
  </div>;
}
export function WelcomeMail({ s, setS }) {
  return <MailTemplateCard s={s} setS={setS} kind="welcome" title={t('E-mail de création de compte')} vars={WELCOME_VARS} defaultSubject="Bienvenue sur {panel} — vos identifiants" defaultBody={DEFAULT_WELCOME_BODY} toggleKey="welcome_mail_on_create" toggleLabel={t('Proposé (coché) à la création d\'une line')}
    desc={<>{t('À la création d\'une line, l\'admin ou le revendeur peut envoyer cet e-mail au client : identifiants, lien M3U, espace client… Il peut aussi être renvoyé depuis la fiche de la line. Les revendeurs peuvent personnaliser leur propre version dans « E-mails & intégrations ». Pensez à')} <b>{t('Enregistrer')}</b> {t('en haut de page après modification du réglage.')}</>} />;
}
const RESET_VARS = [['{reset_url}', 'lien de réinitialisation'], ['{expires_min}', 'validité (minutes)'], ['{username}', 'identifiant'], ['{panel}', 'nom du panel'], ['{email}', 'e-mail du client'], ['{contact}', 'adresse expéditeur']];
export const DEFAULT_RESET_BODY = `<p>Bonjour,</p>
<p>Une réinitialisation du mot de passe de votre compte <b>{username}</b> a été demandée depuis l'espace client {panel}.</p>
<p><a href="{reset_url}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">Choisir un nouveau mot de passe</a></p>
<p>Ce lien est valable <b>{expires_min} minutes</b>. Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail : votre mot de passe reste inchangé.</p>
<p>Besoin d'aide ? {contact}</p>`;
const WRAPPED_VARS = [['{username}', 'identifiant'], ['{year}', 'année'], ['{panel}', 'nom du panel'], ['{hours}', 'temps regardé']];
export function WrappedMail({ s, setS }) {
  return <MailTemplateCard s={s} setS={setS} kind="wrapped" title={t('E-mail du Bilan annuel')} vars={WRAPPED_VARS} defaultSubject="Votre Bilan {year} sur {panel}" defaultBody="<p>Bonjour {username}, voici le résumé de votre année {year} sur {panel}.</p>"
    desc={t('Envoyé depuis Audience → Bilan annuel. Vous composez le sujet et le message d\'introduction ; les chiffres (temps regardé, chaîne préférée, films, épisodes) et le bouton vers le Bilan complet sont ajoutés automatiquement. L\'aperçu utilise des chiffres d\'exemple. E-mail en couleurs sombres fixes : il garde le même aspect sur un téléphone en mode clair ou sombre.')} />;
}
export function ResetMail({ s, setS }) {
  return <MailTemplateCard s={s} setS={setS} kind="reset" title={t('E-mail « mot de passe oublié » (espace client)')} vars={RESET_VARS} defaultSubject="{panel} — réinitialisation de votre mot de passe" defaultBody={DEFAULT_RESET_BODY}
    desc={t('Envoyé quand un client clique « Mot de passe oublié ? » sur l\'espace client (e-mail ou identifiant). Le lien {reset_url} est valable 60 minutes ; le nouveau mot de passe (8 caractères, majuscule, minuscule, chiffre, caractère spécial) remplace celui de la line. Les revendeurs peuvent personnaliser leur version dans « E-mails & intégrations ».')} />;
}
export const DEFAULT_WELCOME_BODY = `<p>Bonjour,</p>
<p>Votre compte <b>{panel}</b> est prêt. Voici vos identifiants :</p>
<p>Identifiant : <b>{username}</b><br>Mot de passe : <b>{password}</b><br>Serveur : <b>{server_url}</b><br>Connexions simultanées : <b>{max_connections}</b><br>Expiration : <b>{exp_date}</b></p>
<p>Lien M3U : <a href="{m3u_url}">{m3u_url}</a></p>
<p>Espace client (suivi, demandes, lecteur web) : <a href="{client_url}">{client_url}</a></p>
<p>Besoin d'aide ? Écrivez-nous : {contact}</p>`;

/** Réparation des textes (mojibake « Ã© », entités HTML…) dans films / séries / épisodes / chaînes / catégories : simulation puis application */
function RepairTexts() {
  const toast = useToast(); const [res, setRes] = useState(null); const [busy, setBusy] = useState(false); const [confirm, confirmDialog] = useConfirm();
  const run = async (apply) => {
    if (apply && !(await confirm(t('Appliquer la réparation sur {0} fiche(s) ? Les textes seront modifiés en base (pensez à une sauvegarde).', res?.total_rows ?? '?'), { danger: false }))) return;
    setBusy(true); try { const r = await post('/migration/repair-texts', { apply }); setRes(r); if (apply) toast.success(t('{0} fiche(s) réparée(s) ({1} champ(s))', r.total_rows, r.total_fields)); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return <div className="card p-4 mt-4 text-sm space-y-3">
    {confirmDialog}
    <h3 className="font-medium">{t('Réparer les textes (synopsis, titres, casting)')}</h3>
    <p className="text-xs text-slate-500">{t('Corrige les textes mal encodés hérités d\'anciens imports : « Ã© » → « é », « Â° » → « ° », « â€™ » → « ’ », entités HTML (&#39; &amp;), espaces invisibles. Tables : films, séries, épisodes, chaînes, catégories, bouquets. Lancez d\'abord la simulation : elle compte et montre des exemples sans rien modifier.')}</p>
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn-secondary" disabled={busy} onClick={() => run(false)}>{busy ? <Spinner /> : null}{t('Simuler')}</button>
      <button className="btn-primary" disabled={busy || !res || res.apply || !res.total_rows} onClick={() => run(true)}>{t('Appliquer la réparation')}</button>
      {res && <span className="text-xs text-slate-400">{res.apply ? t('Appliqué : ') : t('Simulation : ')}<b>{res.total_rows}</b> {t('fiche(s), {0} champ(s)', res.total_fields)} · {Object.entries(res.tables).map(([k, v]) => `${k} ${v.rows}`).join(' · ')}</span>}
    </div>
    {res?.samples?.length > 0 && <div className="max-h-72 overflow-auto rounded-lg border border-line"><table className="w-full text-xs"><thead className="sticky top-0 bg-bg-2"><tr><th className="th">{t('Table')}</th><th className="th">{t('Champ')}</th><th className="th">{t('Avant')}</th><th className="th">{t('Après')}</th></tr></thead>
      <tbody>{res.samples.map((x, i) => <tr key={i}><td className="td text-slate-500">{x.table} #{x.id}</td><td className="td text-slate-500">{x.field}</td><td className="td text-red-300/80 break-words max-w-xs">{x.before}</td><td className="td text-emerald-300 break-words max-w-xs">{x.after}</td></tr>)}</tbody></table></div>}
  </div>;
}

const EXPIRY_VARS = [['{name}', 'nom du client'], ['{renew_url}', 'lien de renouvellement'], ['{days_text}', '« dans 3 jours », « demain », « aujourd\'hui »'], ['{username}', 'identifiant de la line'], ['{exp_date}', 'date d\'expiration'], ['{days}', 'jours restants'], ['{panel}', 'nom du panel'], ['{email}', 'e-mail du client'], ['{max_connections}', 'connexions'], ['{contact}', t('adresse expéditeur')]];
/** Rappels d'expiration : activation, seuils, composition de l'e-mail avec aperçu et test */
/** 3.21.0 — journal des rappels d'expiration envoyés (200 derniers) */
function ReminderLog() {
  const [rows, setRows] = useState(null);
  const load = () => (rows ? setRows(null) : get('/lines/reminders/log').then(setRows).catch(() => setRows([])));
  return <div>
    <button className="btn-ghost !px-2" onClick={load}><Eye size={15} />{rows ? t('Masquer le journal') : t('Journal des rappels envoyés')}</button>
    {rows && (rows.length ? <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-line"><table className="w-full text-xs"><tbody>{rows.map((r) => <tr key={`${r.line_id}:${r.tier}:${r.exp_date}`} className="border-b border-line last:border-0">
      <td className="px-2 py-1 whitespace-nowrap text-slate-400">{fmtDate(r.sent_at)}</td><td className="px-2 py-1 break-all">{r.username}</td>
      <td className="px-2 py-1 whitespace-nowrap">{r.tier === 0 ? t('jour de l\'expiration') : t('{0} j avant', r.tier)}</td>
      <td className="px-2 py-1">{r.ok ? <span className="text-emerald-400">{t('envoyé')}{r.push > 0 ? ` + ${r.push} push` : ''}</span> : <span className="text-red-300" title={r.error || ''}>{t('échec ({0} essai(s)), sera retenté', r.attempts)}</span>}</td>
    </tr>)}</tbody></table></div> : <p className="text-xs text-slate-500 mt-2">{t('Aucun rappel envoyé pour le moment.')}</p>)}
  </div>;
}
function ExpiryMail({ s, setS, save }) {
  const [which, setWhich] = useState(''); // '' = message avant l'expiration ; '_0' = message du jour de l'expiration
  const [open, setOpen] = useState(false); const [subject, setSubject] = useState(''); const [body, setBody] = useState(''); const [prev, setPrev] = useState(null); const [days, setDays] = useState(7); const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const daysList = Array.isArray(s.expiry_mail_days) ? s.expiry_mail_days : [7, 3, 1];
  const loadTpl = (w) => { setWhich(w); setSubject(s[`expiry_mail_subject${w}`] || ''); setBody(s[`expiry_mail_body${w}`] || ''); setDays(w ? 0 : daysList[0] || 7); };
  const openEditor = () => { loadTpl(''); setOpen(true); };
  useEffect(() => { if (!open) return; const t = setTimeout(() => post('/mail/expiry-preview', { subject, body, days }).then(setPrev).catch(() => {}), 300); return () => clearTimeout(t); }, [open, subject, body, days]);
  const insert = (v) => setBody((b) => b + v);
  const saveTpl = async () => { const next = { ...s, [`expiry_mail_subject${which}`]: subject, [`expiry_mail_body${which}`]: body }; setS(next); try { await put('/settings', next); toast.success(t('E-mail enregistré')); setOpen(false); } catch (e) { toast.error(e); } };
  const sendTest = async () => { setBusy(true); try { await put('/settings', { ...s, [`expiry_mail_subject${which}`]: subject, [`expiry_mail_body${which}`]: body }); await post('/mail/expiry-test', { to, days }); toast.success(t('Test envoyé à {0}', to)); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const runNow = async () => { try { const r = await post('/mail/expiry-run'); toast.success(r.skipped ? t('Rappels désactivés ou SMTP absent') : t('{0} rappel(s) envoyé(s)', r.sent)); } catch (e) { toast.error(e); } };
  return <div className="card p-4 mt-4 text-sm space-y-3">
    <div className="flex items-center justify-between flex-wrap gap-2"><h3 className="font-medium">{t('Rappels d\'expiration automatiques')}</h3><Toggle checked={s.expiry_mail_enabled === true} onChange={(v) => setS({ ...s, expiry_mail_enabled: v })} label={t('Activés')} /></div>
    <p className="text-xs text-slate-500">{t('Un e-mail est envoyé automatiquement aux lines actives qui ont une adresse, quand leur expiration approche (vérification toutes les 6 h). Un seul envoi par seuil et par line. Pensez à')} <b>{t('Enregistrer')}</b> {t('en haut de page après modification.')}</p>
    <div className="flex flex-wrap items-center gap-3">
      <Field label={t('Seuils (jours avant expiration)')} className="!mb-0"><Input className="!w-40" value={daysList.join(', ')} onChange={(e) => setS({ ...s, expiry_mail_days: e.target.value.split(/[\s,;]+/).map(Number).filter((n) => n > 0) })} placeholder="7, 3, 1" /></Field>
      <button className="btn-secondary" onClick={openEditor}><Pencil size={15} />{t('Composer l\'e-mail')}</button>
      <button className="btn-secondary" onClick={runNow} title={t('Lance la vérification maintenant (respecte les seuils et l\'historique)')}><Send size={15} />{t('Exécuter maintenant')}</button>
    </div>
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      <Toggle checked={s.expiry_mail_day_of !== false} onChange={(v) => setS({ ...s, expiry_mail_day_of: v })} label={t('Message le jour de l\'expiration')} />
      <Toggle checked={s.expiry_mail_trials === true} onChange={(v) => setS({ ...s, expiry_mail_trials: v })} label={t('Prévenir aussi les essais')} />
      <Toggle checked={s.expiry_push_enabled !== false} onChange={(v) => setS({ ...s, expiry_push_enabled: v })} label={t('Notification sur les appareils du client')} />
    </div>
    <p className="text-xs text-slate-500">{t('Un renouvellement remet les rappels à zéro. Le client peut se désinscrire par le lien en bas de l\'e-mail ou dans son espace client. {renew_url} = le lien de renouvellement réglé dans l\'onglet Espace client, sinon l\'adresse de l\'espace client.')}</p>
    <ReminderLog />
    <Modal open={open} onClose={() => setOpen(false)} title={t('E-mail de rappel d\'expiration')} size="xl" footer={<><div className="flex items-center gap-2 mr-auto"><Input className="!w-56" type="email" placeholder="test@exemple.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-secondary" disabled={busy || !to} onClick={sendTest}>{t('Envoyer un test')}</button></div><button className="btn-secondary" onClick={() => setOpen(false)}>{t('Annuler')}</button><button className="btn-primary" onClick={saveTpl}>{t('Enregistrer l\'e-mail')}</button></>}>
      <div className="grid lg:grid-cols-2 gap-4">
        <div className="space-y-3">
          <Field label={t('Sujet')}><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label={t('Corps (HTML simple autorisé : <p>, <b>, <br>, <a>)')} hint={t('Cliquez sur une variable pour l\'insérer')}><Textarea rows={12} className="!font-sans !text-sm" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-1.5">{EXPIRY_VARS.map(([v, l]) => <button key={v} type="button" className="badge bg-bg-4 hover:bg-bg-3 text-slate-200 cursor-pointer" title={l} onClick={() => insert(v)}>{v}</button>)}</div>
          <Field label={t('Message à composer')} hint={t('Enregistrez avant de changer de message.')} className="!mb-0"><Select className="!w-64" value={which} onChange={(e) => loadTpl(e.target.value)} options={[{ value: '', label: t('Avant l\'expiration') }, { value: '_0', label: t('Le jour de l\'expiration') }]} /></Field>
          <Field label={t('Aperçu avec')} className={which ? 'hidden' : '!mb-0'}><Select className="!w-40" value={days} onChange={(e) => setDays(Number(e.target.value))} options={[...new Set([...daysList, days])].sort((a, b) => b - a).map((d) => ({ value: d, label: t('{0} jour(s) avant', d) }))} /></Field>
        </div>
        <div><div className="label">{t('Aperçu')}{prev?.subject ? ` — ${prev.subject}` : ''}</div><div className="rounded-lg overflow-hidden border border-line bg-white" style={{ height: 460 }}>{prev?.html ? <iframe title={t('aperçu')} srcDoc={prev.html} className="w-full h-full" /> : <div className="p-4 text-slate-500 text-xs">{t('Aperçu…')}</div>}</div></div>
      </div>
    </Modal>
  </div>;
}
function SmtpTest() {
  const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const [res, setRes] = useState(null); const toast = useToast();
  const run = async () => { setBusy(true); setRes(null); try { const r = await post('/mail/test', { to }); setRes(t('Envoyé ({0})', r.accepted?.join(', ') || 'OK')); toast.success(t('E-mail de test envoyé')); } catch (e) { setRes(t('Échec : {0}', e.message)); } finally { setBusy(false); } };
  return <div className="card p-4 mt-4 text-sm"><h3 className="font-medium mb-2">{t('Tester l\'envoi')}</h3><p className="text-xs text-slate-500 mb-3">{t('Enregistrez d\'abord les paramètres ci-dessus, puis envoyez un e-mail de test. Gmail : activez la validation en 2 étapes et créez un « mot de passe d\'application ». Le Bilan est envoyé depuis la page Audience (à tous) ou depuis la fiche d\'une line.')}</p>
    <div className="flex gap-2"><Input className="!w-72" type="email" placeholder="destinataire@exemple.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-primary" disabled={busy || !to} onClick={run}>{busy ? t('Envoi…') : t('Envoyer un test')}</button></div>
    {res && <div className={`text-xs mt-2 ${res.startsWith('Échec') ? 'text-red-400' : 'text-emerald-400'}`}>{res}</div>}</div>;
}
/** Pré-configurateur d'un profil de transcodage : chaque choix reconstruit la commande (elle reste modifiable à la main ensuite) */
function ProfileBuilder({ onArgs }) {
  const [o, setO] = useState(FFMPEG_DEFAULTS);
  const set = (k, v) => { const n = { ...o, [k]: v }; setO(n); onArgs(buildFfmpegArgs(n)); };
  const copy = o.video === 'copy';
  const sel = (k, label, options, disabled) => <Field label={label}><Select value={o[k]} disabled={disabled} onChange={(e) => set(k, e.target.value)} options={options} /></Field>;
  return <div className="border border-line rounded-lg p-3 space-y-3">
    <div><div className="text-sm font-medium">{t('Pré-configurateur')}</div><p className="text-xs text-slate-500">{t('Choisissez ce que vous voulez : la commande FFmpeg ci-dessous se construit toute seule. Vous pouvez encore la retoucher à la main.')}</p></div>
    <div className="grid sm:grid-cols-3 gap-3">
      {sel('video', t('Vidéo'), [{ value: 'copy', label: t('Copie (aucun réencodage)') }, { value: 'x264', label: t('H.264 — processeur (x264)') }, { value: 'nvenc', label: t('H.264 — carte NVIDIA (NVENC)') }, { value: 'qsv', label: t('H.264 — Intel Quick Sync') }, { value: 'x265', label: t('HEVC — processeur (x265)') }, { value: 'hevc_qsv', label: t('HEVC — Intel Quick Sync') }, { value: 'hevc_nvenc', label: t('HEVC — carte NVIDIA (NVENC)') }])}
      {sel('height', t('Résolution'), [{ value: '', label: t('Celle de la source') }, { value: '1080', label: '1080p' }, { value: '720', label: '720p' }, { value: '540', label: '540p' }, { value: '480', label: '480p' }, { value: '360', label: '360p' }], copy)}
      {sel('bitrate', t('Débit vidéo'), [{ value: '', label: t('Automatique (qualité constante)') }, { value: '8000', label: '8 Mbps' }, { value: '6000', label: '6 Mbps' }, { value: '4000', label: '4 Mbps' }, { value: '2500', label: '2,5 Mbps' }, { value: '1500', label: '1,5 Mbps' }, { value: '800', label: '800 kbps' }], copy)}
      {sel('fps', t('Images par seconde'), [{ value: '', label: t('Celles de la source') }, { value: '25', label: '25' }, { value: '30', label: '30' }, { value: '50', label: '50' }, { value: '60', label: '60' }], copy)}
      {sel('speed', t('Vitesse d\'encodage'), [{ value: 'fast', label: t('Rapide (moins de charge)') }, { value: 'balanced', label: t('Équilibrée') }, { value: 'quality', label: t('Qualité (plus de charge)') }], copy)}
      {sel('audio', t('Audio'), [{ value: 'copy', label: t('Copie') }, { value: 'aac', label: 'AAC' }])}
      {sel('audioBitrate', t('Débit audio'), [{ value: '96', label: '96 kbps' }, { value: '128', label: '128 kbps' }, { value: '192', label: '192 kbps' }, { value: '256', label: '256 kbps' }], o.audio === 'copy')}
      <div className="sm:col-span-2 flex flex-wrap items-end gap-x-6 gap-y-2 pb-2">
        <Toggle checked={!copy && !!o.deinterlace} onChange={(v) => !copy && set('deinterlace', v)} label={t('Désentrelacer (chaînes TNT / satellite)')} />
        <Toggle checked={o.audio !== 'copy' && !!o.stereo} onChange={(v) => o.audio !== 'copy' && set('stereo', v)} label={t('Audio en stéréo')} />
      </div>
    </div>
    {copy && <p className="text-xs text-amber-400">{t('En copie, la vidéo n\'est pas touchée : résolution, débit, images par seconde et désentrelacement ne s\'appliquent pas.')}</p>}
  </div>;
}

// only : n'affiche qu'un onglet, sans la barre d'onglets (page « Paramètres » du menu Espace client)
const ONLY_TITLES = { client: ['Paramètres de l\'espace client', 'Portail client, lecteur web et compatibilité des chaînes'], profiles: ['Transcode Profiles', 'Profils de transcodage FFmpeg, à choisir ensuite dans la fiche d\'un stream'], backup: ['Sauvegardes', 'Sauvegardes automatiques, serveurs distants, restauration et export'], logs: ['Logs & rétention', 'Ce qui est journalisé et combien de temps c\'est conservé'] };
export function Settings({ only = null }) {
  const [s, setS] = useState(null); const [profiles, setProfiles] = useState([]); const [cats, setCats] = useState([]); const [tab, setTab] = useState(only || 'general'); useUrlParam('tab', (v) => { if (!only) setTab(v); }); const [p, setP] = useState(null); const [c, setC] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const loadAll = () => { get('/settings').then(setS); get('/profiles?limit=100').then((r) => setProfiles(r.rows)); get('/categories?limit=1000').then((r) => setCats(r.rows)); };
  useEffect(loadAll, []);
  const save = async () => { try { await put('/settings', s); toast.success(t('Paramètres enregistrés')); } catch (e) { toast.error(e); } };
  if (!s) return null;
  return <div>
    <PageHeader title={ONLY_TITLES[only]?.[0] ? t(ONLY_TITLES[only][0]) : t('Paramètres')} sub={ONLY_TITLES[only]?.[1] ? t(ONLY_TITLES[only][1]) : t('Configuration globale du panel')}>{tab !== 'profiles' && <button className="btn-primary" onClick={save}><Save size={16} />{t('Enregistrer')}</button>}</PageHeader>
    {!only && <Tabs value={tab} onChange={setTab} tabs={[{ value: 'general', label: t('Général & accès') }, { value: 'streaming', label: t('Streaming & lecture') }, { value: 'network', label: t('Réseau, SSL & API') }, { value: 'mail', label: t('E-mail') }, { value: 'vod', label: t('VOD & TMDB') }, { value: 'replay', label: t('Replay') }, { value: 'offair', label: t('Vidéos off-air') }, { value: 'integrations', label: t('Intégrations') }]} />}
    {SETTINGS.some((g) => g.tab === tab) && <div className="grid lg:grid-cols-2 gap-4">{SETTINGS.filter((g) => g.tab === tab).map((g) => <div key={g.group} className="card p-4 space-y-3"><h3 className="font-medium">{g.group}</h3>{g.items.map(([k, l, ty, opts, hint]) => ty === 'profile' ? <Field key={k} label={l} hint={hint}><Select value={s[k] ?? ''} onChange={(e) => setS({ ...s, [k]: e.target.value ? Number(e.target.value) : null })} placeholder={t('— Profil intégré (x264) —')} options={profiles.map((p) => ({ value: p.id, label: p.name }))} /></Field> : ty === 'bool' ? <Toggle key={k} checked={!!s[k]} onChange={(v) => setS({ ...s, [k]: v })} label={l} /> : ty === 'select' ? <Field key={k} label={l} hint={k === 'timezone' ? t('{0} Il est {1} dans ce fuseau.', hint || '', tzNow(s[k] || 'Europe/Paris')) : hint}><Select value={s[k] ?? ''} onChange={(e) => setS({ ...s, [k]: e.target.value })} options={opts.map(([v, lab]) => ({ value: v, label: lab }))} /></Field> : ty === 'textarea' ? <Field key={k} label={l} hint={hint}><Textarea rows={3} className="!font-sans !text-sm" value={s[k] ?? ''} onChange={(e) => setS({ ...s, [k]: e.target.value })} /></Field> : <Field key={k} label={l} hint={hint}><Input type={ty} value={s[k] ?? ''} onChange={(e) => setS({ ...s, [k]: ty === 'number' ? Number(e.target.value) : e.target.value })} /></Field>)}</div>)}
      {tab === 'network' && <div className="card p-4 text-xs text-slate-400 lg:col-span-2"><p className="font-medium text-slate-200 mb-1">{t('Cloudflare')}</p>{t('Le proxy Cloudflare (nuage orange) ne doit servir que le')} <b>panel</b> : pour les <b>{t('flux vidéo')}</b>{t(', mettez le domaine en « DNS only » (nuage gris) — Cloudflare ralentit/coupe la vidéo et l\'interdit dans ses conditions. Quand le relai est activé, le module')} <code>real_ip</code> {t('de Nginx et le panel utilisent')} <code>{t('CF-Connecting-IP')}</code> {t(': les connexions, logs et bannissements affichent l\'IP réelle du client.')}</div>}</div>}
    {tab === 'general' && <PushDevice />}
    {tab === 'integrations' && <div className="mb-2"><button className="btn-secondary" onClick={async () => { try { await save(); await post('/security/alerts-test'); toast.success(t('Alerte de test envoyée sur Discord')); } catch (e) { toast.error(e); } }}>{t('Enregistrer et envoyer une alerte de test')}</button></div>}
    {tab === 'integrations' && <div><button className="btn-secondary" onClick={async () => { try { await save(); const r = await post('/security/discord-status-test'); toast.success(t('Message Discord envoyé') + ` (${r.services ?? 0})`); } catch (e) { toast.error(e); } }}>{t('Enregistrer et tester l\'envoi Discord')}</button></div>}
    {tab === 'mail' && <><SmtpTest /><WelcomeMail s={s} setS={setS} /><ResetMail s={s} setS={setS} /><WrappedMail s={s} setS={setS} /><ExpiryMail s={s} setS={setS} save={save} /></>}
    {tab === 'offair' && <OffairPanel s={s} setS={setS} />}
    {tab === 'replay' && <ReplaySettings />}
    {tab === 'vod' && <RepairTexts />}
    {tab === 'backup' && <BackupPanel s={s} setS={setS} save={save} />}
    {tab === 'client' && <ClientPortalPanel s={s} setS={setS} />}
    {tab === 'profiles' && <div className="card"><div className="p-3 border-b border-line flex justify-end"><button className="btn-primary" onClick={() => setP({ name: '', description: '', ffmpeg_args: '-c:v libx264 -preset veryfast -b:v 2500k -c:a aac -b:a 128k' })}><Plus size={15} />{t('Profil')}</button></div>
      <table className="w-full text-sm"><thead><tr><th className="th">Nom</th><th className="th">{t('Description')}</th><th className="th">{t('Arguments FFmpeg')}</th><th className="th"></th></tr></thead><tbody>{profiles.map((r) => <tr key={r.id}><td className="td font-medium">{r.name}</td><td className="td text-slate-400">{r.description}</td><td className="td font-mono text-xs">{r.ffmpeg_args}</td><td className="td text-right whitespace-nowrap"><button className="btn-icon" onClick={() => setP(r)}>✎</button><button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', r.name))) { await del(`/profiles/${r.id}`); loadAll(); } }}><Trash2 size={15} /></button></td></tr>)}</tbody></table>
      <Modal open={!!p} onClose={() => setP(null)} size="lg" title={t('Profil de transcodage')} footer={<><button className="btn-secondary" onClick={() => setP(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={async () => { try { if (p.id) await put(`/profiles/${p.id}`, p); else await post('/profiles', p); setP(null); loadAll(); } catch (e) { toast.error(e); } }}>{t('Enregistrer')}</button></>}>
        {p && <div className="space-y-3"><ProfileBuilder key={p.id || 'new'} onArgs={(a) => setP((x) => ({ ...x, ffmpeg_args: a }))} /><Field label="Nom"><Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></Field><Field label={t('Description')}><Input value={p.description || ''} onChange={(e) => setP({ ...p, description: e.target.value })} /></Field><Field label={t('Arguments FFmpeg (entre -i et la sortie HLS)')} hint={t('Ex. GPU NVIDIA : -c:v h264_nvenc -preset p4 -b:v 4000k -c:a aac · Intel QSV : -c:v h264_qsv')}><Textarea rows={3} value={p.ffmpeg_args} onChange={(e) => setP({ ...p, ffmpeg_args: e.target.value })} /></Field></div>}
      </Modal></div>}
    {tab === 'categories' && <div className="card"><div className="p-3 border-b border-line flex justify-end"><button className="btn-primary" onClick={() => setC({ type: 'live', name: '', sort_order: 0 })}><Plus size={15} />{t('Catégorie')}</button></div>
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Type')}</th><th className="th">Nom</th><th className="th">{t('Ordre')}</th><th className="th"></th></tr></thead><tbody>{cats.map((r) => <tr key={r.id}><td className="td"><Badge color={r.type === 'live' ? 'blue' : r.type === 'movie' ? 'purple' : 'yellow'}>{r.type}</Badge></td><td className="td">{r.name}</td><td className="td">{r.sort_order}</td><td className="td text-right whitespace-nowrap"><button className="btn-icon" onClick={() => setC(r)}>✎</button><button className="btn-icon text-red-400" onClick={async () => { if (await confirm(t('Supprimer "{0}" ?', r.name))) { await del(`/categories/${r.id}`); loadAll(); } }}><Trash2 size={15} /></button></td></tr>)}</tbody></table>
      <Modal open={!!c} onClose={() => setC(null)} title={t('Catégorie')} size="sm" footer={<><button className="btn-secondary" onClick={() => setC(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={async () => { try { const b = { type: c.type, name: c.name, sort_order: Number(c.sort_order) || 0 }; if (c.id) await put(`/categories/${c.id}`, b); else await post('/categories', b); setC(null); loadAll(); } catch (e) { toast.error(e); } }}>{t('Enregistrer')}</button></>}>
        {c && <div className="space-y-3"><Field label={t('Type')}><Select value={c.type} onChange={(e) => setC({ ...c, type: e.target.value })} options={['live', 'movie', 'series']} /></Field><Field label="Nom"><Input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></Field><Field label={t('Ordre')}><Input type="number" value={c.sort_order} onChange={(e) => setC({ ...c, sort_order: e.target.value })} /></Field></div>}
      </Modal></div>}
    {confirmDialog}
  </div>;
}

// ---------------- Espace client : gabarits d'e-mails ----------------
const CLIENT_MAIL_EVENTS = [
  ['received', t('Accusé de réception (nouvelle demande)'), t('Envoyé au client dès qu\'il crée une demande')],
  ['acknowledged', t('Statut « Demande prise en charge »'), null], ['in_progress', t('Statut « En cours de traitement »'), null], ['bug_fixed', t('Statut « Bug réglé »'), null],
  ['processed', t('Statut « Traité »'), null], ['added', t('Statut « Ajouté »'), null], ['unavailable', t('Statut « Pas encore dispo »'), null],
];
const CLIENT_MAIL_VARS = [['{panel}', t('nom du panel')], ['{username}', t('identifiant de la line')], ['{title}', t('titre / chaîne de la demande')], ['{kind_label}', t('type de demande')], ['{status_label}', t('libellé du statut')], ['{note}', t('note de l\'admin')], ['{portal_url}', t('lien de l\'espace client')], ['{exp_date}', t('date d\'expiration')], ['{days}', t('jours restants')], ['{contact}', t('e-mail de contact')]];
/** Lecteur web : chaînes compatibles / incompatibles (choix admin + détection automatique) */
const WEB_MODES = () => [['auto', t('Auto (détection)')], ['off', t('Incompatible (appli uniquement)')], ['on', t('Forcer compatible')]];
function WebCompatPanel() {
  const toast = useToast();
  const [rows, setRows] = useState(null); const [q, setQ] = useState(''); const [filter, setFilter] = useState('all'); const [sel, setSel] = useState(new Set()); const [busy, setBusy] = useState(false); const [link, setLink] = useState(null);
  const saveLink = async (url) => { setBusy(true); try { await put(`/streams/${link.id}/web-source`, { web_source: url }); setRows((rs) => rs.map((r) => (r.id === link.id ? { ...r, web_source: url } : r))); setLink(null); toast.success(url ? t('Lien lecteur web enregistré') : t('Lien lecteur web retiré')); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const load = () => get('/streams/web-compat').then(setRows).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const effective = (r) => (r.web_player === 'off' ? 'off' : r.web_source ? 'link' : r.web_player === 'on' ? 'on' : r.auto_unsupported ? 'auto-off' : 'auto-on');
  const list = (rows || []).filter((r) => (!q || `${r.name} ${r.category}`.toLowerCase().includes(q.toLowerCase())) && (filter === 'all' || (filter === 'off' ? effective(r) === 'off' || effective(r) === 'auto-off' : filter === 'manual' ? r.web_player !== 'auto' : effective(r) === filter)));
  const apply = async (ids, mode) => { if (!ids.length) return; setBusy(true); try { await put('/streams/web-compat', { ids, web_player: mode }); setRows((rs) => rs.map((r) => (ids.includes(r.id) ? { ...r, web_player: mode, auto_unsupported: mode === 'on' ? false : r.auto_unsupported } : r))); setSel(new Set()); toast.success(t('{0} chaîne(s) mise(s) à jour', ids.length)); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const nOff = (rows || []).filter((r) => effective(r) === 'off' || effective(r) === 'auto-off').length;
  const toggle = (id) => setSel((x) => { const n = new Set(x); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return <div className="card p-4 space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <div className="mr-auto"><h3 className="font-medium">{t('Lecteur web — chaînes compatibles / incompatibles')}</h3><p className="text-xs text-slate-500 mt-0.5">{t('Choisissez vous-même les chaînes marquées « Appli uniquement » dans le lecteur web. « Auto » suit la détection (chaînes entrelacées TNT / satellite) ; « Forcer compatible » ignore la détection (réencodage si la chaîne est entrelacée). Pour une chaîne entrelacée, vous pouvez aussi donner un lien non entrelacé réservé au lecteur web : il n\'est lancé que lorsqu\'un client ouvre la chaîne dans le lecteur web, et s\'arrête tout seul.')}{rows && <> · <b>{nOff}</b> {t('incompatible(s) sur {0}', rows.length)}</>}</p></div>
      <button className="btn-secondary" onClick={load}><RefreshCw size={15} />{t('Actualiser')}</button>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Input className="!w-60 text-xs" placeholder={t('Rechercher une chaîne…')} value={q} onChange={(e) => setQ(e.target.value)} />
      <Select className="!w-56 text-xs" value={filter} onChange={(e) => setFilter(e.target.value)} options={[{ value: 'all', label: t('Toutes') }, { value: 'off', label: t('Incompatibles (manuel + détection)') }, { value: 'auto-on', label: t('Compatibles (auto)') }, { value: 'manual', label: t('Réglées manuellement') }]} />
      {sel.size > 0 && <div className="flex items-center gap-1 text-xs ml-auto"><span className="text-slate-500">{t('{0} sélectionnée(s) →', sel.size)}</span>{WEB_MODES().map(([v, l]) => <button key={v} className="btn-secondary btn-sm" disabled={busy} onClick={() => apply([...sel], v)}>{l}</button>)}</div>}
    </div>
    {!rows ? <div className="py-8 flex justify-center"><Spinner /></div> : list.length ? <div className="max-h-96 overflow-auto rounded-lg border border-line">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-bg-2"><tr><th className="th w-8"><input type="checkbox" checked={list.length > 0 && list.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(list.map((r) => r.id)) : new Set())} /></th><th className="th">{t('Chaîne')}</th><th className="th">{t('Catégorie')}</th><th className="th">{t('État lecteur web')}</th><th className="th">{t('Réglage')}</th><th className="th">{t('Lien lecteur web')}</th></tr></thead>
        <tbody>{list.map((r) => { const eff = effective(r); return <tr key={r.id} className={`hover:bg-bg-3/60 ${!r.enabled ? 'opacity-50' : ''}`}>
          <td className="td"><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
          <td className="td"><div className="flex items-center gap-2">{r.logo && <img src={r.logo} alt="" className="w-6 h-6 object-contain rounded bg-black/20" loading="lazy" />}<span className="truncate max-w-[16rem]">{r.name}</span></div></td>
          <td className="td text-xs text-slate-500">{r.category || '—'}</td>
          <td className="td">{eff === 'off' ? <Badge color="red">{t('Appli uniquement')}</Badge> : eff === 'auto-off' ? <Badge color="yellow">{t('Appli uniquement (détection : entrelacée)')}</Badge> : eff === 'link' ? <Badge color="green">{t('Compatible (lien lecteur web)')}</Badge> : eff === 'on' ? <Badge color="blue">{t('Compatible (forcée)')}</Badge> : <Badge color="green">{t('Compatible')}</Badge>}</td>
          <td className="td"><Select className="!w-56 !py-1 text-xs" value={r.web_player} disabled={busy} onChange={(e) => apply([r.id], e.target.value)} options={WEB_MODES().map(([v, l]) => ({ value: v, label: l }))} /></td>
          <td className="td">{r.web_source ? <button type="button" className="text-xs font-mono text-slate-400 hover:text-accent truncate max-w-[14rem] block text-left underline decoration-dotted" title={r.web_source} onClick={() => setLink({ id: r.id, name: r.name, url: r.web_source, had: true })}>{r.web_source}</button> : <button type="button" className={`btn-secondary btn-sm ${eff === 'auto-off' ? '!border-accent !text-accent' : ''}`} onClick={() => setLink({ id: r.id, name: r.name, url: '', had: false })}><Plus size={13} />{t('Ajouter un lien pour lecteur web')}</button>}</td>
        </tr>; })}</tbody>
      </table>
    </div> : <Empty text={t('Aucune chaîne')} />}
    <Modal open={!!link} onClose={() => setLink(null)} title={t('Lien lecteur web — {0}', link?.name || '')} footer={<>{link?.had && <button className="btn-danger mr-auto" disabled={busy} onClick={() => saveLink('')}>{t('Retirer le lien')}</button>}<button className="btn-secondary" onClick={() => setLink(null)}>{t('Annuler')}</button><button className="btn-primary" disabled={busy || !link?.url.trim()} onClick={() => saveLink(link.url.trim())}>{t('Enregistrer')}</button></>}>
      {link && <div className="space-y-3">
        <Field label={t('Lien du flux non entrelacé')} hint={t('http(s), rtmp, rtsp, srt ou udp. Utilisé uniquement par le lecteur web ; les applications gardent le flux principal de la chaîne.')}><Input value={link.url} onChange={(e) => setLink({ ...link, url: e.target.value })} placeholder="http://source/chaine-progressive.m3u8" autoFocus /></Field>
        <p className="text-xs text-slate-500">{t('Le lien est lancé à la demande, quand un client ouvre la chaîne dans le lecteur web, puis arrêté environ une minute après le dernier spectateur. Si ce lien est lui aussi entrelacé ou dans un format non lisible par un navigateur, le panel le réencode (charge CPU).')}</p>
      </div>}
    </Modal>
  </div>;
}

function VodIntroPanel() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [st, setSt] = useState(null); const [busy, setBusy] = useState(false); const fileRef = useRef();
  const load = () => get('/vod-intro/status').then(setSt).catch(() => {});
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const upload = async () => {
    const f = fileRef.current?.files?.[0]; if (!f) return toast.error(t('Choisissez un fichier'));
    setBusy(true);
    try { const fd = new FormData(); fd.append('file', f); const r = await api('/vod-intro/upload', { method: 'POST', body: fd }); setSt((x) => ({ ...x, ...r, exists: true })); if (fileRef.current) fileRef.current.value = ''; toast.success(t('Intro enregistrée')); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const toggle = async (v) => { try { await put('/vod-intro', { enabled: v }); setSt((x) => ({ ...x, enabled: v })); } catch (e) { toast.error(e); } };
  const remove = async () => { if (!(await confirm(t('Supprimer l\'intro ?')))) return; try { await del('/vod-intro'); load(); } catch (e) { toast.error(e); } };
  return <div className="card p-4 space-y-3">
    {confirmDialog}
    <div>
      <h3 className="font-medium">{t('Intro VOD (lecteur web)')}</h3>
      <p className="text-xs text-slate-500 mt-0.5">{t('Un court clip (logo animé, façon Netflix) joué avant chaque film / épisode dans le lecteur web, uniquement au démarrage (pas lors d\'une reprise). Il est réencodé une fois en H.264 + AAC pour être lu par tous les navigateurs. Les applications qui lisent les liens directs ne passent pas par le panel : l\'intro n\'y apparaît pas.')}</p>
    </div>
    {st?.exists && <div className="flex flex-wrap items-center gap-3 text-sm bg-bg-3/60 rounded-lg p-3">
      <Badge color={st.enabled ? 'green' : 'gray'}>{st.enabled ? t('Active') : t('Désactivée')}</Badge>
      {st.info && <span className="text-xs text-slate-400">{st.info.duration ? `${Math.round(st.info.duration * 10) / 10} s` : ''} {st.info.width ? `· ${st.info.width}×${st.info.height}` : ''} {st.info.size ? `· ${fmtBytes(st.info.size)}` : ''}</span>}
      <a className="btn-secondary btn-sm ml-auto" href={`/client/api/vod-intro.mp4?v=${st.version || 0}`} target="_blank" rel="noreferrer"><Eye size={14} />{t('Aperçu')}</a>
      <Toggle checked={!!st.enabled} onChange={toggle} label={t('Activer')} />
      <button className="btn-icon text-red-400" onClick={remove} title={t('Supprimer')}><Trash2 size={15} /></button>
    </div>}
    <div className="flex flex-wrap items-end gap-2">
      <Field label={st?.exists ? t('Remplacer le clip') : t('Clip d\'intro (20 s max)')} hint={t('.mp4, .mov, .mkv ou .webm. Idéalement 1920×1080, même format que vos films.')} className="flex-1 min-w-[16rem]"><input ref={fileRef} type="file" accept=".mp4,.mov,.mkv,.webm,.m4v,video/*" className="input" /></Field>
      <button className="btn-primary" disabled={busy} onClick={upload}>{busy ? <Spinner /> : <Save size={15} />}{t('Envoyer')}</button>
    </div>
  </div>;
}

function ClientPortalPanel({ s, setS }) {
  const [open, setOpen] = useState('received'); const [preview, setPreview] = useState(null); const [busy, setBusy] = useState(false);
  const toast = useToast();
  const domain = (s.client_portal_domain || '').trim();
  const url = domain ? `https://${domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/` : '/client/';
  const doPreview = async (ev) => { setBusy(true); try { const r = await post('/requests/mail-preview', { event: ev, subject: s[`client_mail_${ev}_subject`] ?? '', body: s[`client_mail_${ev}_body`] ?? '' }); setPreview({ ev, ...r }); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="space-y-4 mt-4">
    <WebCompatPanel />
    <VodIntroPanel />
    <div className="card p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
      <div><div className="font-medium">{t('Accès à l\'espace client')}</div><div className="text-xs text-slate-500 mt-0.5">{domain ? t('Servi sur le domaine dédié {0} (et sur /client/ du panel).', domain) : t('Accessible sur /client/ du panel (aucun domaine dédié).')}</div></div>
      <a className="btn-secondary" href={url} target="_blank" rel="noreferrer"><ExternalLink size={15} />{t('Ouvrir l\'espace client')}</a>
    </div>
    <div className="card">
      <div className="p-4 border-b border-line"><h3 className="font-medium">{t('Gabarits des e-mails clients')}</h3>
        <p className="text-xs text-slate-500 mt-1">{t('Un sujet et un corps (HTML simple, inséré dans le cadre e-mail du panel) par événement, activable individuellement ; « coché par défaut » = préférence initiale des clients dans leur espace (chacun peut ensuite modifier). « Aperçu » affiche l\'e-mail tel qu\'il partira (avec le gabarit tel que saisi, même non enregistré). Pensez à')} <b>{t('Enregistrer')}</b> {t('en haut de page.')}</p>
        <div className="text-xs text-slate-400 mt-2 flex flex-wrap gap-x-3 gap-y-1">{CLIENT_MAIL_VARS.map(([v, d]) => <span key={v}><code className="text-slate-200">{v}</code> {d}</span>)}</div>
      </div>
      <div className="divide-y divide-line">
        {CLIENT_MAIL_EVENTS.map(([ev, label, desc]) => { const ks = `client_mail_${ev}_subject`, kb = `client_mail_${ev}_body`, ke = `client_mail_${ev}_enabled`; const isOpen = open === ev; const enabled = s[ke] !== false; const filled = !!(s[ks] && s[kb]); return <div key={ev}>
          <div className="w-full flex items-center gap-3 px-4 py-3 hover:bg-bg-3/60">
            <Toggle checked={enabled} onChange={(v) => setS({ ...s, [ke]: v })} />
            <button type="button" className="flex-1 flex items-center gap-3 text-left min-w-0" onClick={() => setOpen(isOpen ? null : ev)} aria-expanded={isOpen}>
              <Badge color={enabled && filled ? 'green' : 'gray'}>{!enabled ? t('Désactivé') : filled ? t('Actif') : t('Gabarit vide')}</Badge><span className="font-medium text-sm truncate">{label}</span>{desc && <span className="text-xs text-slate-500 hidden sm:inline">— {desc}</span>}<span className="ml-auto text-slate-500 text-xs">{isOpen ? '▲' : '▼'}</span>
            </button>
            <label className="flex items-center gap-1.5 text-xs text-slate-400 shrink-0 cursor-pointer" title={t('Case cochée par défaut dans l\'espace client (tant que le client n\'a pas choisi lui-même)')}><input type="checkbox" className="accent-indigo-500" checked={(s.client_mail_default_prefs || {})[ev] ?? (ev === 'added')} onChange={(e) => setS({ ...s, client_mail_default_prefs: { ...(s.client_mail_default_prefs || {}), [ev]: e.target.checked } })} />{t('coché par défaut')}</label>
            <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => doPreview(ev)}><Eye size={14} />{t('Aperçu')}</button>
          </div>
          {isOpen && <div className="px-4 pb-4 space-y-3">
            <Field label={t('Sujet')}><Input value={s[ks] ?? ''} onChange={(e) => setS({ ...s, [ks]: e.target.value })} placeholder="{panel} — {kind_label} : {title}" /></Field>
            <Field label={t('Corps (HTML)')}><Textarea rows={6} value={s[kb] ?? ''} onChange={(e) => setS({ ...s, [kb]: e.target.value })} placeholder="<p>Bonjour {username},</p><p>Votre demande « {title} » est maintenant : <b>{status_label}</b>.</p><p>{note}</p>" /></Field>
          </div>}
        </div>; })}
      </div>
    </div>
    <Modal open={!!preview} onClose={() => setPreview(null)} title={t('Aperçu — {0}', CLIENT_MAIL_EVENTS.find((x) => x[0] === preview?.ev)?.[1] || '')} size="lg">
      {preview && <div className="space-y-2 text-sm">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400"><span>{t('Sujet :')} <b className="text-slate-200">{preview.subject || '—'}</b></span><span>{t('Destinataire (exemple) :')} {preview.to || '—'}</span>{!preview.enabled && <Badge color="amber">{t('cet e-mail ne partira pas (désactivé ou gabarit vide)')}</Badge>}</div>
        <iframe title="preview" srcDoc={preview.html} className="w-full rounded-lg border border-line bg-white" style={{ height: '60vh' }} sandbox="" />
      </div>}
    </Modal>
  </div>;
}

// ---------------- Profil ----------------
export function Profile() {
  const { user, refreshMe } = useAuth(); const toast = useToast();
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'clair'); const [layout, setLayout] = useState(themeLayout());
  const [pw, setPw] = useState({ current: '', next: '' }); const [setup, setSetup] = useState(null); const [code, setCode] = useState(''); const [disablePw, setDisablePw] = useState(''); const [hist, setHist] = useState(false);
  const changePw = async () => { try { await post('/auth/password', pw); toast.success(t('Mot de passe modifié')); setPw({ current: '', next: '' }); } catch (e) { toast.error(e); } };
  const start2fa = async () => { try { setSetup(await post('/auth/2fa/setup')); } catch (e) { toast.error(e); } };
  const enable2fa = async () => { try { await post('/auth/2fa/enable', { code }); toast.success(t('2FA activé')); setSetup(null); refreshMe(); } catch (e) { toast.error(e); } };
  const disable2fa = async () => { try { await post('/auth/2fa/disable', { password: disablePw }); toast.success(t('2FA désactivé')); refreshMe(); } catch (e) { toast.error(e); } };
  return <div>
    <PageHeader title={t('Mon profil')} sub={`${user.username} · ${user.role}`} />
    {user.totp_required && !user.totp_enabled && <div className="mb-4 text-sm text-amber-300 bg-amber-500/10 border border-amber-500/40 rounded-lg px-4 py-3">{t('L\'authentification à deux facteurs est')} <b>obligatoire</b> {t('pour votre compte : configurez-la ci-dessous pour accéder au reste du panel.')}</div>}
    <div className="grid lg:grid-cols-2 gap-4">
      <div className="card p-4 space-y-3"><h3 className="font-medium flex items-center gap-2"><KeyRound size={16} />{t('Mot de passe')}</h3>
        <Field label={t('Mot de passe actuel')}><Input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field><Field label={t('Nouveau (8 caractères min)')}><Input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
        <button className="btn-primary" onClick={changePw}>{t('Modifier')}</button></div>
      <div className="card p-4 space-y-3"><h3 className="font-medium flex items-center gap-2"><ShieldCheck size={16} />{t('Authentification à deux facteurs (TOTP)')}</h3>
        {user.totp_enabled ? <><Badge color="green">{t('Activé')}</Badge><Field label={t('Mot de passe pour désactiver')}><Input type="password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} /></Field><button className="btn-danger" onClick={disable2fa}>{t('Désactiver le 2FA')}</button></>
          : setup ? <><p className="text-sm text-slate-400">{t('Ajoutez ce secret dans Google Authenticator / Aegis / Authy puis saisissez le code :')}</p><Copyable value={setup.secret} /><div className="text-xs text-slate-500 break-all">{setup.otpauth}</div><Field label={t('Code à 6 chiffres')}><Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={6} className="font-mono tracking-widest" /></Field><button className="btn-primary" onClick={enable2fa}>{t('Activer')}</button></>
          : <><Badge>{t('Désactivé')}</Badge><p className="text-sm text-slate-400">{t('Recommandé pour tous les comptes admin et revendeurs.')}</p><button className="btn-primary" onClick={start2fa}>{t('Configurer le 2FA')}</button></>}
      </div>
      <div className="card p-4 space-y-3"><h3 className="font-medium">{t('Thème du panel')}</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{THEMES.map(([k, l]) => <button key={k} onClick={async () => { applyTheme(k); setTheme(k); setLayout(themeLayout()); try { await put('/auth/theme', { theme: k }); } catch {} }} className={`rounded-lg border p-2 text-left text-xs ${theme === k ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-slate-500'}`} data-theme={k}>
          <div className="flex gap-1 mb-1"><span className="w-4 h-4 rounded bg-bg" /><span className="w-4 h-4 rounded bg-bg-3" /><span className="w-4 h-4 rounded bg-accent" /></div>{l}</button>)}</div>
        <p className="text-xs text-slate-500">{t('Mémorisé pour votre compte et ce navigateur.')}</p>
        <div className="label !mt-3">{t('Position du menu')}</div>
        <div className="flex gap-2">{[['side', t('Latéral (à gauche)')], ['top', t('Horizontal (en haut)')]].map(([k, l]) => <button key={k} type="button" aria-pressed={layout === k} onClick={() => { setMenuLayout(k); setLayout(k); }} className={`rounded-lg border px-3 py-2 text-xs ${layout === k ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-slate-500'}`}>{l}</button>)}</div>
        <p className="text-xs text-slate-500">{t('Fonctionne avec tous les thèmes, clairs ou sombres : la barre du haut prend la couleur du thème. Mémorisé pour ce navigateur.')}</p></div>
      <ApiKeyCard />
      <div className="card p-4 space-y-2"><h3 className="font-medium">{t('Crédits')}</h3><div className="text-3xl font-semibold text-amber-400">{user.credits}</div><button className="btn-secondary" onClick={() => setHist(true)}>{t('Historique')}</button></div>
    </div>
    <CreditHistory user={hist ? { id: 'me', username: user.username } : null} onClose={() => setHist(false)} />
  </div>;
}

// ---------------- Vidéos off-air ----------------
const OFFAIR = [
  ['down', t('Stream hors ligne'), t('Diffusée quand la source est indisponible ou que FFmpeg ne démarre pas')],
  ['banned', t('Line bannie / désactivée'), t('Diffusée aux lines désactivées ou bannies')],
  ['expired', t('Line expirée'), t('Diffusée aux lines dont la date d\'expiration est dépassée')],
  ['expiring', t('Line bientôt expirée'), t('Insérée quelques secondes au début de chaque lecture MPEG-TS (rappel de renouvellement)')],
  ['2ndip', t('Connexions max atteintes (2e IP)'), t('Diffusée quand la line dépasse son nombre de connexions simultanées')],
];
function OffairPanel({ s, setS }) {
  return <div className="space-y-4">
    <div className="card p-4 text-xs text-slate-400">{t('Indiquez pour chaque situation une vidéo (fichier local')} <code>/var/lib/iptv-panel/…</code>{t(', URL http(s) ou flux). Elle est lue en boucle par un stream système caché (non visible dans les listes ni dans les applications) et servie à la place du contenu demandé, dans le même format (HLS ou MPEG-TS) — l\'application ne voit aucune erreur. Conseil : MP4 H.264 + AAC, 10–30 s, résolution ≤ 1080p.')}</div>
    <div className="card divide-y divide-line">
      {OFFAIR.map(([k, label, desc]) => <div key={k} className="p-4 grid md:grid-cols-[220px_1fr] gap-3 items-start">
        <div><Toggle checked={!!s[`offair_${k}_enabled`]} onChange={(v) => setS({ ...s, [`offair_${k}_enabled`]: v })} label={label} /><p className="text-xs text-slate-500 mt-1">{desc}</p></div>
        <div className="space-y-2">
          <Input placeholder="/var/lib/iptv-panel/videos/off.mp4 ou https://…/video.mp4" value={s[`offair_${k}_url`] ?? ''} onChange={(e) => setS({ ...s, [`offair_${k}_url`]: e.target.value })} />
          {k === 'expiring' && <Field label={t('Jours avant expiration')}><Input type="number" className="max-w-[120px]" value={s.offair_expiring_days ?? 3} onChange={(e) => setS({ ...s, offair_expiring_days: Number(e.target.value) })} /></Field>}
        </div>
      </div>)}
    </div>
  </div>;
}

// ---------------- Clé API ----------------
function ApiKeyCard() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [info, setInfo] = useState(null); const [ips, setIps] = useState('');
  const load = () => get('/auth/api-key').then((i) => { setInfo(i); setIps((i.api_allowed_ips || []).join('\n')); }).catch(() => {});
  useEffect(() => { load(); }, []); // jamais « useEffect(load) » : load renvoie une promesse, React la prend pour la fonction de nettoyage et plante en quittant la page
  const gen = async () => { if (info?.api_key && !(await confirm(t('Générer une nouvelle clé ? L\'ancienne cessera de fonctionner.'), { danger: true }))) return; await post('/auth/api-key'); toast.success(t('Clé générée')); load(); };
  const revoke = async () => { if (await confirm(t('Révoquer la clé API ?'))) { await del('/auth/api-key'); load(); } };
  const saveIps = async () => { await put('/auth/api-key/ips', { ips: ips.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) }); toast.success(t('IPs enregistrées')); };
  if (!info) return null;
  const base = info.access_code ? `${info.base}/${info.access_code}/` : `${info.base}/api.php`;
  return <div className="card p-4 space-y-3 lg:col-span-2">
    <h3 className="font-medium">{t('Clé API (XUI.ONE / Xtream Codes legacy)')}</h3>
    <p className="text-xs text-slate-400">{t('Automatisez la création / prolongation de lines depuis un site, un bot ou un script. Les droits sont ceux de votre compte (un revendeur ne voit que ses lines et paie ses packages en crédits).')}</p>
    {info.api_key ? <>
      <Copyable value={info.api_key} />
      <div className="text-xs text-slate-400 space-y-1">
        <div>{t('XUI :')} <code className="text-slate-200">{base}?api_key={info.api_key}&action=get_lines</code></div>
        <div>{t('Créer :')} <code className="text-slate-200">{base}?api_key=…&action=create_line&username=u&password=p&max_connections=1&bouquets_selected=[1,2]&months=3</code></div>
        <div>{t('Legacy :')} <code className="text-slate-200">{info.base}/api.php?api_key=…&action=user&sub=create&user_data[username]=u&user_data[password]=p&user_data[bouquet]=[1]&user_data[exp_date]=1735689600</code></div>
        <div>{t('Actions : get_lines, get_line, create_line, edit_line, extend_line (months|days|package_id), delete_line, enable/disable/ban/unban_line, kill_line, create/edit/delete_mag, create/edit_enigma, get_users, create_user, add_credits, credit_logs, get_streams, create/edit/delete/start/stop/restart_stream, get_categories, create_channel, get_bouquets, create/edit_bouquet, get_packages, get_servers, live_connections, stats, activity_logs, client_logs, system_logs, login_logs…')}</div>
      </div>
      <Field label={t('IPs autorisées (CIDR, une par ligne — vide = toutes)')}><Textarea rows={2} value={ips} onChange={(e) => setIps(e.target.value)} /></Field>
      <div className="flex gap-2"><button className="btn-secondary" onClick={saveIps}>{t('Enregistrer les IPs')}</button><button className="btn-secondary" onClick={gen}>{t('Régénérer')}</button><button className="btn-danger" onClick={revoke}>{t('Révoquer')}</button></div>
    </> : <button className="btn-primary" onClick={gen}>{t('Générer une clé API')}</button>}
    {confirmDialog}
  </div>;
}

// ---------------- Sauvegardes ----------------
const fmtCount = (n) => (n === null || n === undefined ? '—' : n);
/** Modale récapitulative avant restauration : inspect → tester → restaurer maintenant */
function RestoreModal({ name, onClose, onStarted }) {
  const [insp, setInsp] = useState(null); const [err, setErr] = useState(null); const [test, setTest] = useState(null); const [testing, setTesting] = useState(false); const [starting, setStarting] = useState(false);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  useEffect(() => { setInsp(null); setErr(null); setTest(null); if (name) post('/backup/inspect', { name }).then(setInsp).catch((e) => setErr(e.message)); }, [name]);
  const runTest = async () => { setTesting(true); setTest(null); try { setTest(await post('/backup/test', { name })); } catch (e) { toast.error(e); } finally { setTesting(false); } };
  const restore = async () => {
    if (!(await confirm(t('Toutes les données actuelles seront remplacées par cette sauvegarde. Continuer ?'), { title: t('Restaurer maintenant') }))) return;
    setStarting(true);
    try { const r = await post('/backup/restore', { name }); if (!r.ok) throw new Error(r.error); try { sessionStorage.setItem('restore_ticket', r.ticket); } catch {} onStarted(); } catch (e) { toast.error(e); setStarting(false); }
  };
  const mysql = insp?.kind === 'mysql'; const unknown = insp && insp.kind === 'unknown';
  return <Modal open={!!name} onClose={onClose} title={t('Restaurer une sauvegarde')} size="md"
    footer={<><button className="btn-secondary" onClick={onClose}>{t('Fermer')}</button>
      {insp?.kind === 'panel' && <button className="btn-secondary" disabled={testing} onClick={runTest}>{testing ? t('Test en cours…') : t('Tester')}</button>}
      {insp?.kind === 'panel' && <button className="btn-danger" disabled={starting} onClick={restore}>{starting ? t('Démarrage…') : t('Restaurer maintenant')}</button>}</>}>
    {confirmDialog}
    <div className="space-y-3 text-sm">
      <div className="font-mono text-xs break-all">{name}</div>
      {err && <div className="text-red-400">{err}</div>}
      {!insp && !err && <div className="flex items-center gap-2 text-slate-400"><Spinner /> {t('Analyse du fichier…')}</div>}
      {mysql && <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-300">{t('Ce fichier vient d’un autre panel : utilisez Import (XUI / XC_VM / Xtream).')}</div>}
      {unknown && <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-300">{t('Ce fichier ne ressemble pas à une sauvegarde NetCast (tables _migrations / lines / streams absentes).')}</div>}
      {insp && <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[[t('Type'), insp.kind === 'panel' ? 'NetCast' : insp.kind === 'mysql' ? t('MySQL (autre panel)') : t('Inconnu')], [t('Version'), insp.version || '—'], [t('Taille'), fmtBytes(insp.size)], [t('Tables'), insp.tables.length],
          [t('Lines'), fmtCount(insp.counts.lines)], [t('Streams'), fmtCount(insp.counts.streams)], [t('Films'), fmtCount(insp.counts.movies)], [t('Séries'), fmtCount(insp.counts.series)], [t('Utilisateurs'), fmtCount(insp.counts.users)], [t('Serveurs'), fmtCount(insp.counts.servers)]]
          .map(([k, v]) => <div key={k} className="rounded-md border border-line px-2 py-1.5"><div className="text-[11px] uppercase text-slate-500">{k}</div><div className="font-medium">{v}</div></div>)}
      </div>}
      {test && <div className={`rounded-md border px-3 py-2 ${test.ok ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-red-500/40 bg-red-500/10'}`}>
        <div className="font-medium">{test.ok ? t('Test réussi') : t('Test échoué ({0} erreur(s))', test.error_count)} <span className="text-xs text-slate-400">— {test.mode === 'tempdb' ? 'base temporaire' : t('transaction annulée')}, {(test.duration_ms / 1000).toFixed(1)} s</span></div>
        {test.counts && <div className="text-xs text-slate-400 mt-1">{t('Lines')} {fmtCount(test.counts.lines)} · Streams {fmtCount(test.counts.streams)} {t('· Films')} {fmtCount(test.counts.movies)} {t('· Séries')} {fmtCount(test.counts.series)} {t('· Utilisateurs')} {fmtCount(test.counts.users)} {t('· Serveurs')} {fmtCount(test.counts.servers)}</div>}
        {!!test.errors?.length && <pre className="mt-2 text-xs whitespace-pre-wrap break-all max-h-40 overflow-y-auto">{test.errors.join('\n')}</pre>}
      </div>}
      {insp?.kind === 'panel' && <p className="text-xs text-slate-500">{t('La restauration remplace toute la base (lines, streams, VOD, utilisateurs, réglages). Les migrations manquantes sont appliquées ensuite et les caches sont vidés. Vous devrez peut-être vous reconnecter.')}</p>}
    </div>
  </Modal>;
}

/** Progression de la restauration en cours (poll toutes les 2 s), puis rechargement */
function RestoreProgress({ onDone }) {
  const [st, setSt] = useState(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => { try { let tk = null; try { tk = sessionStorage.getItem('restore_ticket'); } catch {} /* suivi par ticket : la session peut tomber pendant la restauration (comptes remplacés) */ const s = tk ? await (await fetch(`/api/setup/restore-progress?ticket=${encodeURIComponent(tk)}`)).json() : await get('/backup/restore/status'); if (tk && !s.state) { try { sessionStorage.removeItem('restore_ticket'); } catch {} throw new Error('ticket'); } if (stop) return; setSt(s); if (s.state === 'done' || s.state === 'error') { onDone(s); return; } } catch {} if (!stop) setTimeout(tick, 2000); };
    tick(); return () => { stop = true; };
  }, []);
  return <Modal open title={t('Restauration en cours')} onClose={() => {}} size="md">
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2"><Spinner /> {st?.step === 'psql' ? t('Import des données SQL…') : st?.step === 'migrate' ? t('Application des migrations…') : st?.step === 'cache' ? t('Purge des caches…') : t('Démarrage…')}</div>
      <pre className="text-xs whitespace-pre-wrap break-all max-h-60 overflow-y-auto bg-black/20 rounded-md p-2">{(st?.log || []).join('\n') || '…'}</pre>
      <p className="text-xs text-slate-500">{t('Ne fermez pas cette page.')}</p>
    </div>
  </Modal>;
}

const EMPTY_REMOTE = { name: '', host: '', port: 22, username: '', password: '', path: '/backups/iptv-panel', retention_days: 30, enabled: true };

/** Liste des serveurs SFTP de sauvegarde (table backup_remotes) : ajout / modification / test / suppression / fichiers distants. */
function RemotesPanel({ onFetched }) {
  const [remotes, setRemotes] = useState([]); const [edit, setEdit] = useState(null); const [files, setFiles] = useState(null); const [testing, setTesting] = useState(null);
  const toast = useToast(); const confirm = useConfirm();
  const load = () => get('/backup/remotes').then((r) => setRemotes(r.remotes || [])).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []);
  const test = async (r) => { setTesting(r.id); try { const res = await post(`/backup/remotes/${r.id}/test`); toast.success(t('Connexion OK — {0} sauvegarde(s) dans {1} ({2} s)', res.backups, r.path, (res.duration_ms / 1000).toFixed(1))); } catch (e) { toast.error(e); } finally { setTesting(null); } };
  const remove = async (r) => { if (!(await confirm(t('Supprimer le serveur distant « {0} » ? Les fichiers déjà envoyés ne sont pas supprimés.', r.name)))) return; try { await del(`/backup/remotes/${r.id}`); load(); } catch (e) { toast.error(e); } };
  const statusBadge = (r) => !r.last_status ? <Badge>{t('jamais envoyé')}</Badge> : r.last_status === 'ok' ? <Badge color="green">{t('OK')}</Badge> : <Badge color="red">{t('Erreur')}</Badge>;
  return <div className="pt-2 space-y-2">
    <div className="flex flex-wrap items-center gap-2"><h3 className="font-medium flex-1">{t('Serveurs distants (SFTP)')}</h3><button className="btn-secondary btn-sm" onClick={() => setEdit({ ...EMPTY_REMOTE })}><Plus size={14} /> {t('Ajouter')}</button></div>
    <p className="text-xs text-slate-500">{t('Chaque sauvegarde est envoyée vers tous les serveurs activés ; les anciens fichiers du panel plus vieux que la rétention sont supprimés sur chaque serveur (0 = illimité).')}</p>
    {!remotes.length && <div className="text-xs text-slate-500">{t('Aucun serveur distant configuré.')}</div>}
    <div className="divide-y divide-line/60 -mx-4">
      {remotes.map((r) => <div key={r.id} className={`px-4 py-2 text-sm space-y-1 ${r.enabled ? '' : 'opacity-60'}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium flex-1 min-w-0 truncate">{r.name}</span>
          {!r.enabled && <Badge>{t('désactivé')}</Badge>}
          {statusBadge(r)}
        </div>
        <div className="text-xs text-slate-400 break-all">{r.username ? r.username + '@' : ''}{r.host}:{r.port}{r.path} · {r.retention_days > 0 ? t('rétention {0} j', r.retention_days) : t('rétention illimitée')}{r.last_run_at ? ' · ' + t('dernier envoi {0}', fmtDate(r.last_run_at)) : ''}</div>
        {r.last_status === 'error' && r.last_error && <div className="text-xs text-red-400 break-words">{r.last_error}</div>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <button className="text-accent hover:underline" onClick={() => setEdit({ ...EMPTY_REMOTE, ...r, password: '' })}>{t('Modifier')}</button>
          <button className="text-accent hover:underline" disabled={testing === r.id} onClick={() => test(r)}>{testing === r.id ? t('Test…') : t('Tester')}</button>
          <button className="text-accent hover:underline" onClick={() => setFiles(r)}>{t('Voir les sauvegardes')}</button>
          <button className="text-red-400 hover:underline" onClick={() => remove(r)}>{t('Supprimer')}</button>
        </div>
      </div>)}
    </div>
    <RemoteModal remote={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />
    <RemoteFilesModal remote={files} onClose={() => setFiles(null)} onFetched={onFetched} />
  </div>;
}

function RemoteModal({ remote, onClose, onSaved }) {
  const [f, setF] = useState(remote); const [busy, setBusy] = useState(false); const [testing, setTesting] = useState(false); const toast = useToast();
  useEffect(() => { setF(remote); }, [remote]);
  if (!remote || !f) return null;
  const set = (k, v) => setF({ ...f, [k]: v });
  const save = async () => { setBusy(true); try { await post('/backup/remotes', f); toast.success(f.id ? t('Serveur distant mis à jour') : t('Serveur distant ajouté')); onSaved(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const test = async () => { setTesting(true); try { const res = await post(`/backup/remotes/${f.id || 0}/test`, f); toast.success(t('Connexion OK — {0} sauvegarde(s) dans {1} ({2} s)', res.backups, f.path || '/backups/iptv-panel', (res.duration_ms / 1000).toFixed(1))); } catch (e) { toast.error(e); } finally { setTesting(false); } };
  return <Modal open title={f.id ? t('Modifier le serveur distant') : t('Ajouter un serveur distant')} onClose={onClose} size="md"
    footer={<><button className="btn-secondary" disabled={testing || !f.host} onClick={test}>{testing ? t('Test…') : t('Tester la connexion')}</button><button className="btn-primary" disabled={busy || !f.host} onClick={save}>{busy ? t('Enregistrement…') : t('Enregistrer')}</button></>}>
    <div className="space-y-3">
      <Field label={t('Nom')}><Input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder={t('ex. NAS bureau')} /></Field>
      <div className="grid grid-cols-3 gap-3"><Field label={t('Hôte')} className="col-span-2"><Input value={f.host} onChange={(e) => set('host', e.target.value)} /></Field><Field label={t('Port')}><Input type="number" value={f.port} onChange={(e) => set('port', Number(e.target.value))} /></Field></div>
      <div className="grid grid-cols-2 gap-3"><Field label={t('Utilisateur')}><Input value={f.username || ''} onChange={(e) => set('username', e.target.value)} autoComplete="off" /></Field><Field label={t('Mot de passe')} hint={f.id && f.has_password ? t('Laisser vide pour conserver le mot de passe actuel') : undefined}><Input type="password" value={f.password || ''} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" /></Field></div>
      <div className="grid grid-cols-3 gap-3"><Field label={t('Dossier distant')} className="col-span-2"><Input value={f.path} onChange={(e) => set('path', e.target.value)} /></Field><Field label={t('Rétention (jours)')} hint={t('0 = illimité')}><Input type="number" min={0} value={f.retention_days} onChange={(e) => set('retention_days', Number(e.target.value))} /></Field></div>
      <Toggle checked={!!f.enabled} onChange={(v) => set('enabled', v)} label={t('Activé (reçoit chaque sauvegarde)')} />
    </div>
  </Modal>;
}

function RemoteFilesModal({ remote, onClose, onFetched }) {
  const [st, setSt] = useState({ files: null, error: null, loading: false }); const [fetching, setFetching] = useState(null); const toast = useToast();
  const load = async () => { if (!remote) return; setSt({ files: null, error: null, loading: true }); try { const r = await get(`/backup/remotes/${remote.id}/files`); setSt({ files: r.files, error: null, loading: false }); } catch (e) { setSt({ files: null, error: e.message, loading: false }); } };
  useEffect(() => { load(); }, [remote?.id]);
  if (!remote) return null;
  const fetchOne = async (name) => { setFetching(name); try { const r = await post(`/backup/remotes/${remote.id}/fetch`, { name }); toast.success(t('{0} rapatriée en local', r.name)); onFetched?.(); } catch (e) { toast.error(e); } finally { setFetching(null); } };
  return <Modal open title={t('Sauvegardes sur {0}', remote.name)} onClose={onClose} size="md" footer={<button className="btn-secondary" disabled={st.loading} onClick={load}><RefreshCw size={14} className={st.loading ? 'animate-spin' : ''} /> {t('Actualiser')}</button>}>
    <div className="space-y-2">
      <div className="text-xs text-slate-500 break-all">{remote.host}:{remote.port}{remote.path}</div>
      {st.loading && <div className="text-xs text-slate-400 flex items-center gap-1"><Spinner /> {t('Chargement…')}</div>}
      {st.error && <div className="text-xs text-red-400 break-words">{st.error}</div>}
      {st.files && !st.files.length && <div className="text-xs text-slate-500">{t('Aucune sauvegarde dans le dossier distant.')}</div>}
      {st.files?.map((f) => <div key={f.name} className="text-sm flex flex-wrap items-center gap-x-3 gap-y-1"><span className="font-mono text-xs flex-1 min-w-0 truncate" title={f.name}>{f.name}</span><span className="text-xs text-slate-400">{fmtBytes(f.size)} · {fmtDate(f.mtime)}</span><button className="text-xs text-accent hover:underline" disabled={fetching === f.name} onClick={() => fetchOne(f.name)}>{fetching === f.name ? t('Récupération…') : t('Récupérer')}</button></div>)}
    </div>
  </Modal>;
}


/** Export de la base au format d'un autre panel (fichier MySQL de données) */
function XuiExportCard({ download }) {
  const toast = useToast(); const [format, setFormat] = useState('xui'); const [busy, setBusy] = useState(false); const [last, setLast] = useState(null);
  const run = async () => { setBusy(true); try { const r = await post('/backup/xui-export', { format }); setLast(r); toast.success(t('Export généré')); await download(`/backup/xui-export/${r.name}`, r.name); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const n = (k) => last?.stats?.[k] || 0;
  return <div className="card p-4 space-y-3">
    <div><h3 className="font-medium">{t('Exporter au format XUI ONE / Xtream UI')}</h3>
      <p className="text-xs text-slate-500 mt-0.5">{t('Génère un fichier MySQL avec vos chaînes, films, séries, bouquets, lines, appareils MAG / Enigma2, packages, revendeurs et serveurs, à charger dans la base d\'un panel XUI ONE ou Xtream UI déjà installé. Ce n\'est pas une sauvegarde de ce panel : pour cela, utilisez les sauvegardes ci-dessous.')}</p></div>
    <div className="flex flex-wrap items-center gap-2">
      <Select className="!w-72" value={format} onChange={(e) => setFormat(e.target.value)} aria-label={t('Format')} options={[{ value: 'xui', label: t('XUI ONE / XC_VM') }, { value: 'xtream', label: t('Xtream UI / Xtream Codes v2') }]} />
      <button className="btn-primary" disabled={busy} onClick={run}>{busy ? t('Génération…') : t('Générer et télécharger')}</button>
      {last && <button className="text-xs text-accent hover:underline" onClick={() => download(`/backup/xui-export/${last.name}`, last.name)}>{t('retélécharger {0}', last.name)}</button>}
    </div>
    {last && <div className="text-xs text-slate-400">{t('{0} chaînes, {1} films, {2} séries ({3} épisodes), {4} bouquets, {5} lines, {6} appareils MAG, {7} revendeurs, {8} serveurs — {9}', n('streams_live'), n('streams_movies'), n('series'), n('streams_episodes'), n('bouquets'), n('lines'), n('mag_devices'), n('members'), n('servers'), fmtBytes(last.size))}
      {(last.offsets?.movie > 0 || last.offsets?.episode > 0) && <div className="text-amber-400 mt-1">{t('Dans ces panels, chaînes, films et épisodes partagent la même numérotation : les identifiants des films ont été décalés de {0} et ceux des épisodes de {1}.', last.offsets.movie, last.offsets.episode)}</div>}</div>}
    <div className="text-xs text-slate-500 space-y-1">
      <div>{t('Sur le serveur du panel cible :')} <code className="font-mono">gunzip -c fichier.sql.gz | mysql -u root -p {format === 'xui' ? 'xui' : 'xtream_iptvpro'}</code></div>
      <div>{t('Les mots de passe des revendeurs ne peuvent pas être repris (ils sont chiffrés différemment) : redéfinissez-les dans le panel cible. Les lines gardent leur identifiant et leur mot de passe. Ce qui existe déjà dans le panel cible (compte admin, serveur principal) n\'est pas écrasé.')}</div>
    </div>
  </div>;
}

function BackupPanel({ s, setS }) {
  const [data, setData] = useState({ history: [], files: [] }); const [busy, setBusy] = useState(false); const toast = useToast();
  const [restoreName, setRestoreName] = useState(null); const [restoring, setRestoring] = useState(false);
  const [uploading, setUploading] = useState(false);
  const load = () => get('/backup').then(setData).catch(() => {});
  useEffect(() => { load(); get('/backup/restore/status').then((r) => { if (r.state === 'running') setRestoring(true); }).catch(() => {}); }, []);
  const run = async () => { setBusy(true); try { const r = await post('/backup/run'); r.ok ? toast.success(t('Sauvegarde {0} créée{1}{2}', r.name, r.remotes?.length ? t(' — envoyée vers {0}/{1} serveur(s)', r.remotes.filter((x) => x.ok).length, r.remotes.length) : '', r.message ? ' — ' + r.message : '')) : toast.error(r.error); load(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const download = async (url, name) => { try { const res = await fetch(`/api${url}`, { headers: { authorization: `Bearer ${getAccess()}` } }); if (!res.ok) throw new Error('Téléchargement impossible'); const blob = await res.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name || (res.headers.get('content-disposition')?.match(/filename="([^"]+)"/) || [])[1] || 'backup.sql.gz'; a.click(); } catch (e) { toast.error(e); } };
  const upload = async (file) => {
    if (!file) return; setUploading(true);
    try {
      const fd = new FormData(); fd.append('file', file);
      const res = await fetch('/api/backup/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + getAccess() }, body: fd });
      const r = await res.json().catch(() => ({})); if (!res.ok) throw new Error(r.error || t('Envoi impossible'));
      toast.success(t('{0} importée', r.name)); if (r.inspect?.kind === 'mysql') toast.error(t('Ce fichier vient d\'un autre panel : utilisez Import (XUI / XC_VM / Xtream)')); load();
    } catch (e) { toast.error(e); } finally { setUploading(false); }
  };
  const quickTest = async (name) => { try { const r = await post('/backup/test', { name }); r.ok ? toast.success(`Test OK (${r.mode === 'tempdb' ? 'base temporaire' : t('transaction annulée')}, ${(r.duration_ms / 1000).toFixed(1)} s)`) : toast.error(t('Test échoué : {0}', r.errors[0] || r.error_count + ' erreur(s)')); } catch (e) { toast.error(e); } };
  const onRestoreDone = (st) => { setRestoring(false); if (st.state === 'done') { toast.success(t('Restauration terminée — rechargement…')); setTimeout(() => window.location.reload(), 1500); } else toast.error('Restauration échouée : ' + (st.error || '?')); };
  return <div className="grid lg:grid-cols-2 gap-4">
    <div className="card p-4 space-y-3"><h3 className="font-medium">{t('Sauvegarde automatique')}</h3>
      <Toggle checked={!!s.backup_enabled} onChange={(v) => setS({ ...s, backup_enabled: v })} label={t('Activer les sauvegardes planifiées')} />
      <div className="grid grid-cols-2 gap-3"><Field label={t('Intervalle (minutes)')} hint={t('ex. 60 = toutes les heures, 1440 = quotidien')}><Input type="number" value={s.backup_interval_minutes ?? 360} onChange={(e) => setS({ ...s, backup_interval_minutes: Number(e.target.value) })} /></Field><Field label={t('Sauvegardes locales conservées')}><Input type="number" value={s.backup_keep_local ?? 10} onChange={(e) => setS({ ...s, backup_keep_local: Number(e.target.value) })} /></Field></div>
      <p className="text-xs text-slate-500">{t('Pensez à cliquer « Enregistrer » en haut. Restauration manuelle :')} <code>gunzip -c fichier.sql.gz | psql "$DATABASE_URL"</code> {t('— ou utilisez « Restaurer » ci-contre.')}</p>
      <RemotesPanel onFetched={load} />
    </div>
    <XuiExportCard download={download} />
    <div className="card"><div className="px-4 py-3 border-b border-line flex flex-wrap items-center gap-2"><h3 className="font-medium flex-1">{t('Sauvegardes')}</h3><button className="btn-secondary" disabled={busy} onClick={run}>{busy ? t('En cours…') : t('Sauvegarder maintenant')}</button><button className="btn-primary" onClick={() => download('/backup/download')}>{t('Télécharger la base (instant T)')}</button></div>
      <div className="max-h-[60vh] overflow-y-auto divide-y divide-line/60">
        {data.files.map((f) => <div key={f.name} className="px-4 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1"><span className="font-mono text-xs flex-1 min-w-0 truncate" title={f.name}>{f.name}</span><span className="text-xs text-slate-400">{fmtBytes(f.size)}</span>
          <span className="flex items-center gap-2"><button className="text-xs text-accent hover:underline" onClick={() => download(`/backup/file/${f.name}`, f.name)}>{t('télécharger')}</button><button className="text-xs text-accent hover:underline" onClick={() => quickTest(f.name)}>{t('Tester')}</button><button className="text-xs text-red-400 hover:underline font-medium" onClick={() => setRestoreName(f.name)}>{t('Restaurer')}</button><button className="text-xs text-red-400 hover:underline" onClick={async () => { try { await del(`/backup/file/${f.name}`); } catch (e) { toast.error(e); } load(); }}>supprimer</button></span></div>)}
        {!data.files.length && <Empty text={t('Aucune sauvegarde locale')} />}
      </div>
      <div className="px-4 py-2 border-t border-line text-xs text-slate-500">{t('Historique :')} {data.history.slice(0, 5).map((h) => `${fmtDate(h.created_at)} ${h.status}${h.remote ? ' ⇪' : ''}`).join(' · ') || '—'}</div>
      <div className="px-4 py-3 border-t border-line space-y-2">
        <h4 className="font-medium text-sm">{t('Importer un fichier')}</h4>
        <div className="flex flex-wrap items-center gap-2"><input type="file" accept=".gz,.sql,application/gzip" className="text-xs" disabled={uploading} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />{uploading && <span className="text-xs text-slate-400 flex items-center gap-1"><Spinner /> {t('Envoi…')}</span>}</div>
        <p className="text-xs text-slate-500">{t('Fichier .sql.gz ou .sql téléchargé depuis ce panel (200 Mo max). Il apparaît ensuite dans la liste ci-dessus, prêt à être testé ou restauré.')}</p>
      </div>
    </div>
    <RestoreModal name={restoreName} onClose={() => setRestoreName(null)} onStarted={() => { setRestoreName(null); setRestoring(true); }} />
    {restoring && <RestoreProgress onDone={onRestoreDone} />}
  </div>;
}



/** Onglet Sécurité → VPN / Datacenters : ASN intégrés (+ ASxxxx de « ISP / VPN bloqués ») avec nom, état et bouton « Autoriser » */
function DatacenterAsn() {
  const [d, setD] = useState(null); const [q, setQ] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const load = () => get(`/security/datacenter-asn?q=${encodeURIComponent(q)}`).then(setD).catch((e) => toast.error(e));
  useEffect(() => { const tm = setTimeout(load, q ? 300 : 0); return () => clearTimeout(tm); }, [q]);
  const update = async () => { setBusy(true); try { const r = await post('/security/datacenter-asn/update', {}); toast.success(t('Listes mises à jour : {0} datacenters, {1} VPN', r.datacenter, r.vpn)); load(); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const allow = async (r) => { try { await post('/security/allowlist', { value: `AS${r.asn}`, label: r.name }); toast.success(t('AS{0} autorisé', r.asn)); load(); } catch (e) { toast.error(e); } };
  if (!d) return <div className="p-6 text-sm text-slate-500">{t('Chargement…')}</div>;
  const K = { vpn: ['purple', 'VPN'], datacenter: ['blue', t('datacenter')], custom: ['gray', t('ajouté à la main')] };
  return <div>
    <div className="px-3 py-3 border-b border-line text-xs space-y-2">
      <div className="flex flex-wrap items-center gap-2"><Badge color="blue">{d.counts.datacenter} {t('datacenters')}</Badge><Badge color="purple">{d.counts.vpn} VPN</Badge>{d.counts.custom > 0 && <Badge>{d.counts.custom} {t('ajouté(s) à la main')}</Badge>}
        <span className="text-slate-400">{d.builtin ? t('Liste intégrée (les listes en ligne n\'ont pas encore été téléchargées)') : t('Dernière mise à jour : {0} · automatique tous les {1} jours', d.updated_at ? fmtDate(d.updated_at) : '—', d.every_days)}</span>
        <button className="btn-secondary btn-sm ml-auto" disabled={busy} onClick={update}><RefreshCw size={13} className={busy ? 'animate-spin' : ''} />{busy ? t('Téléchargement…') : t('Mettre à jour maintenant')}</button></div>
      <div className={d.enabled && d.vpn_enabled ? 'text-slate-400' : 'text-amber-400'}>{t('Datacenters : {0} · VPN : {1}', d.enabled ? t('bloqués') : t('non bloqués'), d.vpn_enabled ? t('bloqués') : t('non bloqués'))} — {t('réglages dans « Paramètres de sécurité ». Les lines restreamer et celles avec « Bypass ISP bloqués » ne sont pas concernées ; chaque line peut autoriser les datacenters et / ou les VPN dans sa fiche. Un réseau présent dans les deux listes compte comme VPN.')}</div>
      <Input className="!w-72 text-xs" placeholder={t('Chercher un ASN ou un nom (ex. 16276, OVH)…')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Chercher un ASN')} />
    </div>
    <table className="w-full text-sm"><thead><tr><th className="th">ASN</th><th className="th">{t('Réseau')}</th><th className="th">{t('Type')}</th><th className="th">{t('État')}</th><th className="th"></th></tr></thead>
      <tbody>{d.rows.map((r) => <tr key={`${r.kind}-${r.asn}`}><td className="td font-mono">AS{r.asn}</td><td className="td">{r.name || '—'}</td><td className="td"><Badge color={K[r.kind][0]}>{K[r.kind][1]}</Badge>{r.kind === 'custom' && r.scope === 'all' && <span className="text-xs text-red-400 ml-1">{t('toutes les lines')}</span>}</td>
        <td className="td">{r.allowed ? <Badge color="green">{t('autorisé')}</Badge> : <Badge color="red">{t('bloqué')}</Badge>}</td>
        <td className="td text-right">{!r.allowed && <button className="btn-secondary btn-sm" onClick={() => allow(r)}>{t('Autoriser')}</button>}</td></tr>)}</tbody></table>
    {!d.rows.length && <Empty />}
    <p className="text-xs text-slate-500 px-3 py-2">{d.total > d.rows.length ? t('{0} premiers réseaux affichés sur {1} : utilisez la recherche. ', d.rows.length, d.total) : ''}{t('Sources : listes X4BNet/lists_vpn (datacenter et VPN) ; l\'ASN de chaque IP vient de la base GeoIP du panel. « Autoriser » ajoute le réseau à l\'onglet « Autorisés » (toutes les lines). Pour bloquer un autre réseau : onglet « ISP / VPN bloqués ».')}</p>
  </div>;
}
