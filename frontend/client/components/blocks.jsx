// Blocs de l'espace client (site builder) : blocs système (abonnement, appareils, demandes, status…) et blocs libres (hero, texte, image…)
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Check, X, Info, Plus, RefreshCw, ExternalLink, Users, PlayCircle, ChevronRight, Smartphone, Trash2, Zap } from 'lucide-react';
import { useClient } from '../App.jsx';
import { get, put, del, fmtDay } from '../lib/api.js';
import { Badge, Input, Select, Spinner, useToast } from './ui.jsx';
import RequestCard from './RequestCard.jsx';
import ServiceStatus from './ServiceStatus.jsx';
import { STR } from '../strings.js';
import { pushState, pushEnable, pushDisable } from '../lib/push.js';

const TABS = [['all', STR.tabAll], ['movies', STR.tabMovies], ['series', STR.tabSeries], ['bugs', STR.tabBugs]];
const TAB_KINDS = { movies: ['add_movie', 'bug_movie'], series: ['add_series', 'bug_series'], bugs: ['bug_channel', 'bug_movie', 'bug_series', 'bug_device'] };
const PENDING = ['pending', 'acknowledged', 'in_progress'];
const HISTORY = ['added', 'processed', 'bug_fixed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEMO_REQUESTS = [{ id: 1, kind: 'add_movie', title: 'Dune : deuxième partie', status: 'added', created_at: new Date(Date.now() - 3 * 86400e3).toISOString(), updated_at: new Date(Date.now() - 86400e3).toISOString() }, { id: 2, kind: 'bug_channel', title: 'TF1 HD', status: 'in_progress', created_at: new Date(Date.now() - 2 * 3600e3).toISOString() }];

/** Lien interne (/watch, /new…) ou externe (http…) */
export function SmartLink({ to, className, children, ...p }) {
  if (!to) return <span className={className}>{children}</span>;
  return /^https?:\/\//i.test(to) || /^mailto:|^tel:/i.test(to) ? <a href={to} target={/^https?:/i.test(to) ? '_blank' : undefined} rel="noopener noreferrer" className={className} {...p}>{children}</a> : <Link to={to} className={className} {...p}>{children}</Link>;
}
const btnClass = (style) => (style === 'secondary' ? 'btn-secondary' : style === 'link' ? 'text-accent hover:underline inline-flex items-center gap-1' : 'btn-primary');
const alignClass = (a) => (a === 'center' ? 'text-center items-center' : a === 'right' ? 'text-right items-end' : 'text-left items-start');
/** Texte simple : paragraphes, **gras**, liens [texte](url) */
function RichText({ text }) {
  if (!text) return null;
  const inline = (s) => s.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g).map((part, i) => { let m; if ((m = /^\*\*([^*]+)\*\*$/.exec(part))) return <b key={i}>{m[1]}</b>; if ((m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part))) return <SmartLink key={i} to={m[2]} className="text-accent hover:underline">{m[1]}</SmartLink>; return part; });
  return <div className="space-y-2 text-sm text-ink leading-relaxed">{String(text).split(/\n{2,}/).map((p, i) => <p key={i} className="whitespace-pre-wrap">{inline(p)}</p>)}</div>;
}

// ---------------- blocs libres
function HeroBlock({ props }) {
  return <section className={`card overflow-hidden relative p-6 sm:p-10 flex flex-col gap-3 ${alignClass(props.align)}`} style={props.image ? { backgroundImage: `linear-gradient(rgba(0,0,0,.45), rgba(0,0,0,.65)), url(${props.image})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}>
    {props.title && <h2 className={`text-2xl sm:text-4xl font-bold ${props.image ? 'text-white' : 'text-ink-strong'}`}>{props.title}</h2>}
    {props.subtitle && <p className={`max-w-2xl ${props.image ? 'text-white/85' : 'text-ink-soft'}`}>{props.subtitle}</p>}
    {!!props.buttons?.length && <div className="flex flex-wrap gap-2 mt-2">{props.buttons.map((b, i) => <SmartLink key={i} to={b.to || b.href} className={btnClass(b.style)}>{b.label}</SmartLink>)}</div>}
  </section>;
}
function TextBlock({ props }) { return <section className={`card p-5 ${alignClass(props.align)}`}>{props.title && <h2 className="font-semibold text-ink-strong text-lg mb-2">{props.title}</h2>}<RichText text={props.text} /></section>; }
function HtmlBlock({ props }) { return <section className="site-html" dangerouslySetInnerHTML={{ __html: props.html || '' }} />; }
function ImageBlock({ props }) {
  if (!props.url) return null;
  const w = props.width === 'small' ? 'max-w-sm' : props.width === 'medium' ? 'max-w-2xl' : 'w-full';
  const img = <img src={props.url} alt={props.caption || ''} className={`${w} mx-auto rounded-2xl`} loading="lazy" />;
  return <figure className="text-center">{props.link ? <SmartLink to={props.link}>{img}</SmartLink> : img}{props.caption && <figcaption className="text-xs text-ink-muted mt-2">{props.caption}</figcaption>}</figure>;
}
function ButtonsBlock({ props }) { return <div className={`flex flex-wrap gap-2 ${props.align === 'center' ? 'justify-center' : props.align === 'right' ? 'justify-end' : ''}`}>{(props.buttons || []).map((b, i) => <SmartLink key={i} to={b.to || b.href} className={btnClass(b.style)}>{b.label}</SmartLink>)}</div>; }
function CardsBlock({ props }) {
  const cols = Number(props.columns) === 2 ? 'sm:grid-cols-2' : Number(props.columns) === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-2 lg:grid-cols-3';
  return <div className={`grid gap-3 ${cols}`}>{(props.items || []).map((c, i) => { const body = <><div className="flex items-center gap-3 mb-2">{c.icon && <span className="text-2xl" aria-hidden="true">{c.icon}</span>}{c.image && <img src={c.image} alt="" className="w-10 h-10 rounded-lg object-cover" />}<h3 className="font-semibold text-ink-strong">{c.title}</h3></div><RichText text={c.text} /></>; return c.link ? <SmartLink key={i} to={c.link} className="card p-4 hover:border-accent transition-colors block">{body}</SmartLink> : <div key={i} className="card p-4">{body}</div>; })}</div>;
}
function FaqBlock({ props }) {
  const [open, setOpen] = useState(null);
  return <section className="card p-5">{props.title && <h2 className="font-semibold text-ink-strong text-lg mb-3">{props.title}</h2>}<div className="divide-y divide-line">{(props.items || []).map((it, i) => <div key={i}><button type="button" className="w-full flex items-center justify-between gap-3 py-3 text-left font-medium text-ink-strong" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}><span>{it.q}</span><span className="text-xs text-ink-muted">{open === i ? '▲' : '▼'}</span></button>{open === i && <div className="pb-3"><RichText text={it.a} /></div>}</div>)}</div></section>;
}
function VideoBlock({ props }) {
  if (!props.url) return null;
  const yt = /(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(props.url);
  return <figure className="text-center">{yt ? <div className="aspect-video rounded-2xl overflow-hidden"><iframe className="w-full h-full" src={`https://www.youtube-nocookie.com/embed/${yt[1]}`} title="video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen /></div> : <video src={props.url} controls playsInline className="w-full rounded-2xl bg-black" />}{props.caption && <figcaption className="text-xs text-ink-muted mt-2">{props.caption}</figcaption>}</figure>;
}
function DividerBlock({ props }) { const h = props.spacing === 'lg' ? 'my-8' : props.spacing === 'sm' ? 'my-2' : 'my-4'; return <hr className={`border-line ${h}`} />; }
function CountdownBlock({ props }) {
  const [now, setNow] = useState(Date.now()); useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  const target = props.date ? new Date(props.date).getTime() : 0; if (!target) return null;
  const left = Math.max(0, target - now); const d = Math.floor(left / 86400e3), h = Math.floor((left % 86400e3) / 3600e3), m = Math.floor((left % 3600e3) / 60e3), s = Math.floor((left % 60e3) / 1000);
  return <section className="card p-5 text-center">{props.title && <h2 className="font-semibold text-ink-strong text-lg mb-3">{props.title}</h2>}<div className="flex justify-center gap-3 sm:gap-6 tabular-nums">{[[d, 'j'], [h, 'h'], [m, 'min'], [s, 's']].map(([v, l]) => <div key={l}><div className="text-3xl sm:text-4xl font-bold text-ink-strong">{String(v).padStart(2, '0')}</div><div className="text-xs text-ink-muted">{l}</div></div>)}</div></section>;
}

// ---------------- blocs système
function WatchCtaBlock({ props }) {
  return <Link to="/watch" className="group flex items-center gap-4 rounded-2xl border border-accent/40 bg-gradient-to-r from-accent/25 via-accent/10 to-bg-2 p-4 sm:p-5 hover:border-accent transition-colors shadow-[0_10px_30px_-18px_rgb(var(--c-accent)/.8)]">
    <span className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-accent text-white flex items-center justify-center shrink-0 shadow-lg"><PlayCircle size={30} /></span>
    <span className="min-w-0 flex-1"><span className="block text-lg sm:text-xl font-bold text-ink-strong">{props.title || STR.watch.cta}</span><span className="block text-sm text-ink-soft">{props.subtitle || STR.watch.ctaSub} <InfoTip lines={STR.watch.ctaInfoLines} label={STR.watch.ctaInfo} /></span></span>
    <ChevronRight size={22} className="text-accent shrink-0 group-hover:translate-x-1 transition-transform" />
  </Link>;
}
function SubscriptionCard({ props }) { const { me, setMe, config } = useClient(); return <div className="card p-5 space-y-5">{props.title && <h2 className="font-semibold text-ink-strong">{props.title}</h2>}<SubscriptionBlock me={me} renewUrl={config?.renew_url} /><EmailBlock me={me} setMe={setMe} /><LowLatencyBlock me={me} setMe={setMe} /></div>; }
function HelpCard({ props }) {
  const { config } = useClient();
  return <div className="card p-5 flex flex-col justify-center gap-4">
    {config?.notice && <div className="rounded-xl bg-accent/10 border border-accent/25 px-4 py-3 text-sm text-ink whitespace-pre-wrap break-words">{config.notice}</div>}
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <div><div className="text-sm text-ink-soft">{props.title || STR.helpTitle}</div><div className="font-semibold text-ink-strong">{props.text || STR.helpText}</div></div>
      <Link to="/new" className="btn-primary"><Plus size={17} />{STR.newRequest}</Link>
    </div>
    {config?.contact_email && <p className="text-xs text-ink-muted">{STR.contactUs} <a className="text-accent hover:underline" href={`mailto:${config.contact_email}`}>{config.contact_email}</a></p>}
  </div>;
}
function NoticeBlock() { const { config } = useClient(); if (!config?.notice) return null; return <div className="rounded-xl bg-accent/10 border border-accent/25 px-4 py-3 text-sm text-ink whitespace-pre-wrap break-words">{config.notice}</div>; }
function StatusCard({ props }) { return <section>{props.title && <h2 className="section-title">{props.title}</h2>}<ServiceStatus compact={!!props.compact} /></section>; }
export function RequestsBlock() {
  const { preview } = useClient(); const toast = useToast();
  const [rows, setRows] = useState(null); const [tab, setTab] = useState('all'); const [sort, setSort] = useState('recent');
  const load = () => (preview ? Promise.resolve(setRows(DEMO_REQUESTS)) : get('/requests').then((r) => setRows(r.rows || [])).catch((e) => { toast.error(e); setRows([]); }));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = useMemo(() => { const kinds = TAB_KINDS[tab]; const list = (rows || []).filter((r) => !kinds || kinds.includes(r.kind)); const ts = (r) => new Date(r.updated_at || r.created_at).getTime() || 0; return list.sort((a, b) => (sort === 'recent' ? ts(b) - ts(a) : ts(a) - ts(b))); }, [rows, tab, sort]);
  const sections = [[STR.sectionPending, filtered.filter((r) => PENDING.includes(r.status))], [STR.sectionUnavailable, filtered.filter((r) => r.status === 'unavailable')], [STR.sectionHistory, filtered.filter((r) => HISTORY.includes(r.status))]];
  const remove = async (r) => { if (preview) return; if (!window.confirm(STR.deleteRequestConfirm)) return; try { await del(`/requests/${r.id}`); setRows((s) => s.filter((x) => x.id !== r.id)); toast.success(STR.deleted); } catch (e) { toast.error(e); } };
  return <div>
    <div className="flex flex-wrap items-center gap-2 border-b border-line pb-3" role="tablist">
      {TABS.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={tab === v} className={`chip ${tab === v ? 'chip-active' : ''}`} onClick={() => setTab(v)}>{l}</button>)}
      <div className="ml-auto flex items-center gap-2">
        <Select aria-label={STR.sortLabel} className="!w-auto !py-1.5" value={sort} onChange={(e) => setSort(e.target.value)} options={[{ value: 'recent', label: STR.sortRecent }, { value: 'oldest', label: STR.sortOldest }]} />
        <button type="button" className="btn-icon" onClick={load} title="Actualiser" aria-label="Actualiser"><RefreshCw size={16} className={rows === null ? 'animate-spin' : ''} /></button>
      </div>
    </div>
    {rows === null ? <div className="flex justify-center py-12"><Spinner /></div> : sections.map(([title, list]) => <section key={title}>
      <h2 className="section-title">{title} {list.length > 0 && <span className="text-sm font-medium text-ink-muted">({list.length})</span>}</h2>
      {list.length === 0 ? <div className="card p-8 text-center text-sm text-ink-muted">{STR.emptyCategory}</div> : <div className="grid gap-3 lg:grid-cols-2">{list.map((r) => <RequestCard key={r.id} r={r} onDelete={remove} />)}</div>}
    </section>)}
  </div>;
}

const RENDERERS = { hero: HeroBlock, text: TextBlock, html: HtmlBlock, image: ImageBlock, buttons: ButtonsBlock, cards: CardsBlock, faq: FaqBlock, video: VideoBlock, divider: DividerBlock, countdown: CountdownBlock, watch_cta: WatchCtaBlock, subscription: SubscriptionCard, help: HelpCard, notice: NoticeBlock, status: StatusCard, requests: RequestsBlock };
/** Rend la liste des blocs ; en mise en page « default », abonnement et aide consécutifs sont affichés côte à côte (comme l'accueil historique) */
export function BlockRenderer({ blocks = [], layout = 'default', confirm }) {
  const vis = blocks.filter((b) => b.visible !== false && RENDERERS[b.type]);
  const out = [];
  for (let i = 0; i < vis.length; i++) {
    const b = vis[i]; const C = RENDERERS[b.type];
    if (layout === 'default' && b.type === 'subscription' && vis[i + 1]?.type === 'help') { const n = vis[i + 1]; const N = RENDERERS[n.type]; out.push(<div key={b.id} className="grid md:grid-cols-2 gap-4"><C props={b.props || {}} confirm={confirm} /><N props={n.props || {}} confirm={confirm} /></div>); i++; continue; }
    out.push(<div key={b.id} data-block={b.type}><C props={b.props || {}} confirm={confirm} /></div>);
  }
  return <div className="space-y-4">{out}</div>;
}

/** Petit « i » : infobulle au survol (desktop) / au toucher (mobile), sans suivre le lien parent */
export function InfoTip({ lines, label }) {
  const [open, setOpen] = useState(false); const [touch, setTouch] = useState(false); // tactile : le tap bascule (les événements souris émulés sont ignorés)
  useEffect(() => { if (!open) return; const h = () => setOpen(false); document.addEventListener('click', h); return () => document.removeEventListener('click', h); }, [open]);
  return <span className="relative inline-block align-middle" onTouchStart={() => setTouch(true)} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }} onMouseEnter={() => { if (!touch) setOpen(true); }} onMouseLeave={() => { if (!touch) setOpen(false); }}>
    <span role="button" tabIndex={0} aria-label={label} aria-expanded={open} className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-ink-soft/60 text-ink-soft text-[10px] font-bold leading-none hover:border-accent hover:text-accent cursor-help">i</span>
    {open && <span className="absolute z-20 left-1/2 -translate-x-1/2 sm:left-auto sm:right-0 sm:translate-x-0 top-6 w-72 max-w-[85vw] card p-3 text-xs text-ink font-normal text-left shadow-xl space-y-1">{lines.map((l, i) => <span key={i} className="block">{l}</span>)}</span>}
  </span>;
}
const DEVICE_ICON = (t) => { const x = String(t || '').toLowerCase(); return /tvos|tizen|samsung|lg|webos|\btv\b|firetv|fire tv|roku/.test(x) ? '📺' : /mac|windows|linux/.test(x) ? '💻' : /android|ios|iphone|ipad/.test(x) ? '📱' : '📟'; };
export function SubscriptionBlock({ me, renewUrl }) {
  const status = me.status === 'Expired' ? ['red', STR.statusExpired] : me.status === 'Disabled' ? ['gray', STR.statusDisabled] : ['green', STR.statusActive];
  const days = me.days_left;
  const unlimited = !me.exp_date || days === null || days === undefined;
  const headline = unlimited ? STR.unlimited : days >= 0 ? STR.daysLeft(days) : STR.daysLate(-days);
  const pct = unlimited ? 100 : Math.max(0, Math.min(100, (days / 365) * 100));
  return <div>
    <div className="flex items-center justify-between gap-2"><div className="text-sm text-ink-soft">{STR.subscription}</div><Badge color={status[0]} dot>{status[1]}</Badge></div>
    <div className={`text-2xl sm:text-3xl font-bold mt-1 ${!unlimited && days < 0 ? 'text-red-400' : 'text-ink-strong'}`}>{headline}</div>
    <div className="text-sm text-ink-soft mt-1">{unlimited ? STR.noExpiry : STR.expiresOn(fmtDay(me.exp_date))}</div>
    <div className="h-1.5 rounded-full bg-bg-4 mt-3 overflow-hidden" aria-hidden="true"><div className={`h-full rounded-full ${status[0] === 'red' ? 'bg-red-500' : status[0] === 'gray' ? 'bg-slate-500' : 'bg-accent'}`} style={{ width: `${pct}%` }} /></div>
    {me.max_connections > 0 && <div className="text-xs text-ink-muted mt-2 inline-flex items-center gap-1"><Users size={13} />{STR.connections(me.max_connections)}</div>}
    {renewUrl && <a href={renewUrl} target="_blank" rel="noopener noreferrer" className="btn-primary w-full mt-4"><ExternalLink size={16} />{STR.renew}</a>}
  </div>;
}

export function EmailBlock({ me, setMe }) {
  const toast = useToast();
  const [edit, setEdit] = useState(false); const [val, setVal] = useState(me.email || ''); const [busy, setBusy] = useState(false); const [help, setHelp] = useState(false);
  const save = async () => {
    const email = val.trim();
    if (email && !EMAIL_RE.test(email)) return toast.error(STR.contactEmailInvalid);
    setBusy(true);
    try { const r = await put('/me/email', { email }); setMe({ ...me, ...r }); setEdit(false); toast.success(STR.contactEmailSaved); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return <div className="border-t border-line pt-4">
    <div className="flex items-center gap-1.5 text-sm text-ink-soft">
      <span>{STR.contactEmail}</span>
      <button type="button" className="btn-icon !p-0.5 text-accent" onClick={() => setHelp(!help)} aria-expanded={help} aria-label={STR.contactEmailHelp} title={STR.contactEmailHelp}><Info size={14} /></button>
    </div>
    {help && <p className="text-xs text-ink-muted mt-1">{STR.contactEmailHelp}</p>}
    {edit ? <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <label className="sr-only" htmlFor="email-edit">{STR.contactEmailEdit}</label>
      <Input id="email-edit" type="email" autoFocus autoComplete="email" placeholder={STR.contactEmailPlaceholder} value={val} onChange={(e) => setVal(e.target.value)} />
      <button type="submit" className="btn-primary !px-3" disabled={busy} aria-label={STR.save}>{busy ? <Spinner /> : <Check size={17} />}</button>
      <button type="button" className="btn-secondary !px-3" onClick={() => { setEdit(false); setVal(me.email || ''); }} aria-label={STR.cancel}><X size={17} /></button>
    </form>
      : <button type="button" className="mt-2 w-full input flex items-center justify-between gap-2 text-left hover:border-accent" onClick={() => setEdit(true)} aria-label={STR.contactEmailEdit}>
        <span className={`truncate ${me.email ? 'font-medium' : 'text-ink-muted'}`}>{me.email || STR.contactEmailEmpty}</span><Pencil size={15} className="text-ink-soft shrink-0" />
      </button>}
    <MailPrefs me={me} setMe={setMe} />
  </div>;
}

/** Quels e-mails de suivi le client souhaite recevoir (défaut : seulement « Ajouté ») */
/** 3.21.0 — rappel d'expiration en notification sur CET appareil (masqué si le navigateur ne sait pas, ou si l'exploitant l'a coupé) */
function PushToggle() {
  const { config } = useClient(); const toast = useToast(); const [st, setSt] = useState(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (config?.push) pushState().then(setSt).catch(() => setSt('unsupported')); }, [config?.push]);
  if (!config?.push || !st || st === 'unsupported') return null;
  const toggle = async () => { setBusy(true); try { setSt(st === 'on' ? await pushDisable() : await pushEnable()); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <label className="flex items-center gap-2 text-sm cursor-pointer">
    <input type="checkbox" className="accent-indigo-500 w-4 h-4" checked={st === 'on'} disabled={busy || st === 'denied'} onChange={toggle} />
    <span>{STR.pushDevice}{st === 'denied' && <span className="text-ink-muted"> ({STR.pushDenied})</span>}</span>
  </label>;
}
const MAIL_EVENTS = [['added', STR.prefAdded], ['unavailable', STR.prefUnavailable], ['processed', STR.prefProcessed], ['bug_fixed', STR.prefBugFixed], ['acknowledged', STR.prefAcknowledged], ['in_progress', STR.prefInProgress], ['received', STR.prefReceived]];
function MailPrefs({ me, setMe }) {
  const toast = useToast(); const [open, setOpen] = useState(false); const [busy, setBusy] = useState(null);
  const prefs = me.mail_prefs || { added: true };
  const on = MAIL_EVENTS.filter(([k]) => prefs[k]).length;
  const toggle = async (k) => {
    setBusy(k);
    try { const r = await put('/me/mail-prefs', { [k]: !prefs[k] }); setMe({ ...me, ...r }); } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  return <div className="mt-3">
    <button type="button" className="w-full flex items-center justify-between text-sm text-ink-soft hover:text-ink" onClick={() => setOpen(!open)} aria-expanded={open}>
      <span>{STR.mailPrefsTitle} <span className="text-ink-muted">({on}/{MAIL_EVENTS.length})</span></span><span className="text-xs">{open ? '▲' : '▼'}</span>
    </button>
    {open && <div className="mt-2 space-y-1.5">
      <p className="text-xs text-ink-muted">{STR.mailPrefsHelp}</p>
      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" className="accent-indigo-500 w-4 h-4" checked={me.expiry_reminders !== false} disabled={busy === 'expiry'} onChange={async () => { setBusy('expiry'); try { const r = await put('/me/mail-prefs', { expiry: me.expiry_reminders === false }); setMe({ ...me, ...r }); } catch (e) { toast.error(e); } finally { setBusy(null); } }} />
        <span>{STR.prefExpiry}</span>
      </label>
      <PushToggle />
      {MAIL_EVENTS.map(([k, label]) => <label key={k} className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" className="accent-indigo-500 w-4 h-4" checked={!!prefs[k]} disabled={busy === k} onChange={() => toggle(k)} />
        <span>{label}</span>
      </label>)}
    </div>}
  </div>;
}

/** Bascule mode faible latence (préchargement réduit côté lecteur .ts) */
export function LowLatencyBlock({ me, setMe }) {
  const toast = useToast(); const [busy, setBusy] = useState(false);
  const LL = STR.lowLatency;
  const toggle = async () => {
    setBusy(true);
    try { const r = await put('/me/low-latency', { enabled: !me.low_latency_mode }); setMe({ ...me, ...r }); toast.success(LL.saved); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return <div className="border-t border-line pt-4 mt-1">
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-center gap-2 min-w-0">
        <Zap size={15} className={me.low_latency_mode ? 'text-accent shrink-0' : 'text-ink-muted shrink-0'} />
        <div className="min-w-0">
          <div className="text-sm font-medium text-ink flex items-center gap-1.5">{LL.title}{me.low_latency_mode && <span className="text-[10px] font-semibold uppercase tracking-wide text-accent">{LL.enabled}</span>}</div>
          <p className="text-xs text-ink-muted mt-0.5">{LL.help}</p>
        </div>
      </div>
      <button type="button" className={`shrink-0 mt-0.5 text-sm font-medium px-3 py-1 rounded-lg border transition-colors ${me.low_latency_mode ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/20' : 'border-line bg-bg-3 text-ink-soft hover:text-ink hover:border-line'}`} disabled={busy} onClick={toggle}>
        {me.low_latency_mode ? LL.disable : LL.enable}
      </button>
    </div>
  </div>;
}
