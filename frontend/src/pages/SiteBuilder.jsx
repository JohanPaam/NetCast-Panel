// Site builder de l'espace client : blocs glisser-déposer, thème, menu, pied de page, aperçu en direct (iframe), brouillon / publication
import { t } from '../lib/i18n.js';
import { useEffect, useRef, useState, useCallback } from 'react';
import { Plus, Trash2, Eye, EyeOff, GripVertical, Copy, ChevronUp, ChevronDown, Upload, Save, Rocket, RotateCcw, ExternalLink, Loader2, Image as ImageIcon, X, Monitor, Smartphone } from 'lucide-react';
import { get, post, put, del, api, fmtBytes } from '../lib/api.js';
import { Modal, Field, Input, Select, Toggle, Badge, PageHeader, Textarea, Tabs, useToast, useConfirm } from '../components/ui.jsx';

const uid = () => 'b_' + Math.random().toString(36).slice(2, 9);
const SYSTEM_ICON = { watch_cta: '▶️', subscription: '🪪', help: '💬', devices: '📱', requests: '📋', status: '📡', notice: 'ℹ️' };
const FREE_ICON = { hero: '🖼️', text: '📝', html: '</>', image: '🏞️', buttons: '🔘', cards: '🧩', faq: '❓', video: '🎬', divider: '➖', countdown: '⏳' };
const LINK_HINT = () => t('Lien interne (/watch, /new, /status) ou URL https://…');

/** Téléversement d'une image du site (retourne l'URL) */
export function ImageField({ value, onChange, label }) {
  const ref = useRef(); const toast = useToast(); const [busy, setBusy] = useState(false);
  const up = async (file) => { if (!file) return; setBusy(true); try { const fd = new FormData(); fd.append('file', file); const r = await api('/site/upload', { method: 'POST', body: fd }); onChange(r.url); } catch (e) { toast.error(e); } finally { setBusy(false); if (ref.current) ref.current.value = ''; } };
  return <Field label={label}><div className="flex gap-2 items-center"><Input value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder="https://… ou téléverser" className="flex-1" /><input ref={ref} type="file" accept="image/*,video/mp4,video/webm" className="hidden" onChange={(e) => up(e.target.files?.[0])} /><button type="button" className="btn-secondary" disabled={busy} onClick={() => ref.current?.click()}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}</button>{value && <img src={value} alt="" className="w-9 h-9 rounded object-cover" onError={(e) => { e.target.style.display = 'none'; }} />}</div></Field>;
}
/** Liste éditable (boutons, liens, cartes, FAQ) */
export function ListEditor({ items = [], onChange, fields, addLabel, blank }) {
  const set = (i, patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i, d) => { const a = [...items]; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; onChange(a); };
  return <div className="space-y-2">
    {items.map((it, i) => <div key={i} className="rounded-lg border border-line p-2 space-y-2 bg-bg-3/40">
      <div className="grid sm:grid-cols-2 gap-2">{fields.map(([k, label, kind, opts]) => <Field key={k} label={label} className={kind === 'textarea' ? 'sm:col-span-2' : ''}>{kind === 'select' ? <Select value={it[k] ?? ''} onChange={(e) => set(i, { [k]: e.target.value })} options={opts} /> : kind === 'textarea' ? <Textarea rows={2} className="!font-sans !text-sm" value={it[k] ?? ''} onChange={(e) => set(i, { [k]: e.target.value })} /> : kind === 'image' ? <div className="flex gap-1"><Input value={it[k] ?? ''} onChange={(e) => set(i, { [k]: e.target.value })} /></div> : kind === 'bool' ? <label className="flex items-center gap-2 text-sm py-2"><input type="checkbox" className="accent-indigo-500" checked={!!it[k]} onChange={(e) => set(i, { [k]: e.target.checked })} />{opts || ''}</label> : <Input value={it[k] ?? ''} onChange={(e) => set(i, { [k]: e.target.value })} placeholder={opts} />}</Field>)}</div>
      <div className="flex gap-1 justify-end"><button type="button" className="btn-icon" onClick={() => move(i, -1)}><ChevronUp size={14} /></button><button type="button" className="btn-icon" onClick={() => move(i, 1)}><ChevronDown size={14} /></button><button type="button" className="btn-icon text-red-400" onClick={() => onChange(items.filter((_, j) => j !== i))}><Trash2 size={14} /></button></div>
    </div>)}
    <button type="button" className="btn-secondary btn-sm" onClick={() => onChange([...items, { ...blank }])}><Plus size={14} />{addLabel}</button>
  </div>;
}
export const BTN_STYLES = () => [{ value: 'primary', label: t('Principal') }, { value: 'secondary', label: t('Secondaire') }, { value: 'link', label: t('Lien') }];
export const ALIGN = () => [{ value: 'left', label: t('Gauche') }, { value: 'center', label: t('Centré') }, { value: 'right', label: t('Droite') }];

/** Formulaire des propriétés selon le type de bloc */
function BlockProps({ block, onChange }) {
  const p = block.props || {}; const set = (patch) => onChange({ ...block, props: { ...p, ...patch } });
  switch (block.type) {
    case 'hero': return <>
      <Field label={t('Titre')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>
      <Field label={t('Sous-titre')}><Textarea rows={2} className="!font-sans !text-sm" value={p.subtitle || ''} onChange={(e) => set({ subtitle: e.target.value })} /></Field>
      <ImageField label={t('Image de fond (optionnelle)')} value={p.image} onChange={(v) => set({ image: v })} />
      <Field label={t('Alignement')}><Select value={p.align || 'left'} onChange={(e) => set({ align: e.target.value })} options={ALIGN()} /></Field>
      <Field label={t('Boutons')}><ListEditor items={p.buttons || []} onChange={(v) => set({ buttons: v })} addLabel={t('Ajouter un bouton')} blank={{ label: '', to: '/watch', style: 'primary' }} fields={[['label', t('Texte'), 'text'], ['to', t('Lien'), 'text', LINK_HINT()], ['style', t('Style'), 'select', BTN_STYLES()]]} /></Field></>;
    case 'text': return <>
      <Field label={t('Titre (optionnel)')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>
      <Field label={t('Texte')} hint={t('Paragraphes séparés par une ligne vide ; **gras** ; [lien](https://…)')}><Textarea rows={8} className="!font-sans !text-sm" value={p.text || ''} onChange={(e) => set({ text: e.target.value })} /></Field>
      <Field label={t('Alignement')}><Select value={p.align || 'left'} onChange={(e) => set({ align: e.target.value })} options={ALIGN()} /></Field></>;
    case 'html': return <Field label={t('HTML')} hint={t('Inséré tel quel dans la page (styles inline ou classes Tailwind de l\'espace client).')}><Textarea rows={12} value={p.html || ''} onChange={(e) => set({ html: e.target.value })} /></Field>;
    case 'image': return <>
      <ImageField label={t('Image')} value={p.url} onChange={(v) => set({ url: v })} />
      <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Légende')}><Input value={p.caption || ''} onChange={(e) => set({ caption: e.target.value })} /></Field><Field label={t('Lien au clic (optionnel)')}><Input value={p.link || ''} onChange={(e) => set({ link: e.target.value })} placeholder={LINK_HINT()} /></Field></div>
      <Field label={t('Largeur')}><Select value={p.width || 'full'} onChange={(e) => set({ width: e.target.value })} options={[{ value: 'full', label: t('Pleine largeur') }, { value: 'medium', label: t('Moyenne') }, { value: 'small', label: t('Petite') }]} /></Field></>;
    case 'buttons': return <>
      <Field label={t('Alignement')}><Select value={p.align || 'left'} onChange={(e) => set({ align: e.target.value })} options={ALIGN()} /></Field>
      <ListEditor items={p.buttons || []} onChange={(v) => set({ buttons: v })} addLabel={t('Ajouter un bouton')} blank={{ label: '', to: '', style: 'primary' }} fields={[['label', t('Texte'), 'text'], ['to', t('Lien'), 'text', LINK_HINT()], ['style', t('Style'), 'select', BTN_STYLES()]]} /></>;
    case 'cards': return <>
      <Field label={t('Colonnes')}><Select value={String(p.columns || 3)} onChange={(e) => set({ columns: Number(e.target.value) })} options={['2', '3', '4']} /></Field>
      <ListEditor items={p.items || []} onChange={(v) => set({ items: v })} addLabel={t('Ajouter une carte')} blank={{ icon: '', title: '', text: '', link: '', image: '' }} fields={[['icon', t('Emoji / icône'), 'text', '📺'], ['title', t('Titre'), 'text'], ['image', t('Image (URL, optionnelle)'), 'text'], ['link', t('Lien (optionnel)'), 'text', LINK_HINT()], ['text', t('Texte'), 'textarea']]} /></>;
    case 'faq': return <>
      <Field label={t('Titre')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>
      <ListEditor items={p.items || []} onChange={(v) => set({ items: v })} addLabel={t('Ajouter une question')} blank={{ q: '', a: '' }} fields={[['q', t('Question'), 'text'], ['a', t('Réponse'), 'textarea']]} /></>;
    case 'video': return <><ImageField label={t('Vidéo (URL mp4 / webm, ou lien YouTube)')} value={p.url} onChange={(v) => set({ url: v })} /><Field label={t('Légende')}><Input value={p.caption || ''} onChange={(e) => set({ caption: e.target.value })} /></Field></>;
    case 'divider': return <Field label={t('Espacement')}><Select value={p.spacing || 'md'} onChange={(e) => set({ spacing: e.target.value })} options={[{ value: 'sm', label: t('Petit') }, { value: 'md', label: t('Moyen') }, { value: 'lg', label: t('Grand') }]} /></Field>;
    case 'countdown': return <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Titre')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field><Field label={t('Date / heure cible')}><Input type="datetime-local" value={p.date || ''} onChange={(e) => set({ date: e.target.value })} /></Field></div>;
    case 'watch_cta': return <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Titre (vide = texte par défaut)')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field><Field label={t('Sous-titre')}><Input value={p.subtitle || ''} onChange={(e) => set({ subtitle: e.target.value })} /></Field></div>;
    case 'subscription': return <Field label={t('Titre (optionnel)')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>;
    case 'help': return <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Titre (vide = « Besoin d\'aide ? »)')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field><Field label={t('Texte')}><Input value={p.text || ''} onChange={(e) => set({ text: e.target.value })} /></Field></div>;
    case 'status': return <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Titre (optionnel)')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field><div className="flex items-end pb-2"><Toggle checked={!!p.compact} onChange={(v) => set({ compact: v })} label={t('Une colonne (compact)')} /></div></div>;
    default: return <p className="text-xs text-slate-500">{t('Ce bloc n\'a pas d\'option : il affiche les données du panel.')}</p>;
  }
}

export default function SiteBuilder() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [data, setData] = useState(null); const [site, setSite] = useState(null); const [dirty, setDirty] = useState(false); const [saving, setSaving] = useState(false);
  const [sel, setSel] = useState(null); const [tab, setTab] = useState('blocks'); const [drag, setDrag] = useState(null); const [over, setOver] = useState(null);
  const [preview, setPreview] = useState(null); const [mobile, setMobile] = useState(false); const [assets, setAssets] = useState(null); const iframe = useRef();
  const load = () => get('/site').then((d) => { setData(d); setSite(d.draft); setDirty(false); }).catch((e) => toast.error(e));
  useEffect(() => { load(); post('/site/preview-token').then(setPreview).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (patch) => { setSite((s) => ({ ...s, ...patch })); setDirty(true); };
  const blocks = site?.home?.blocks || [];
  const setBlocks = (b) => update({ home: { ...site.home, blocks: b } });
  const types = data?.block_types || {};
  // sauvegarde auto du brouillon (1,2 s après la dernière modification) + rechargement de l'aperçu
  const saveDraft = useCallback(async (s) => { setSaving(true); try { await put('/site/draft', { site: s }); setDirty(false); iframe.current?.contentWindow?.postMessage({ type: 'site:reload' }, '*'); } catch (e) { toast.error(e); } finally { setSaving(false); } }, [toast]);
  useEffect(() => { if (!dirty || !site) return; const tm = setTimeout(() => saveDraft(site), 1200); return () => clearTimeout(tm); }, [site, dirty, saveDraft]);
  const addBlock = (type) => { const b = { id: uid(), type, visible: true, props: { ...(types[type]?.props || {}) } }; setBlocks([...blocks, b]); setSel(b.id); setTab('blocks'); };
  const patchBlock = (id, nb) => setBlocks(blocks.map((b) => (b.id === id ? nb : b)));
  const removeBlock = (id) => { setBlocks(blocks.filter((b) => b.id !== id)); if (sel === id) setSel(null); };
  const dupBlock = (b) => { const i = blocks.findIndex((x) => x.id === b.id); const nb = { ...JSON.parse(JSON.stringify(b)), id: uid() }; const a = [...blocks]; a.splice(i + 1, 0, nb); setBlocks(a); setSel(nb.id); };
  const moveBlock = (id, d) => { const i = blocks.findIndex((x) => x.id === id); const j = i + d; if (j < 0 || j >= blocks.length) return; const a = [...blocks]; [a[i], a[j]] = [a[j], a[i]]; setBlocks(a); };
  const onDrop = (targetId) => { if (!drag || drag === targetId) { setDrag(null); setOver(null); return; } const a = [...blocks]; const from = a.findIndex((b) => b.id === drag); const [it] = a.splice(from, 1); const to = a.findIndex((b) => b.id === targetId); a.splice(to, 0, it); setBlocks(a); setDrag(null); setOver(null); };
  const publish = async () => { if (!(await confirm(t('Publier cette mise en page ? Elle sera visible immédiatement par tous vos clients.'), { danger: false }))) return; try { await put('/site/draft', { site }); await post('/site/publish', {}); toast.success(t('Site publié')); load(); } catch (e) { toast.error(e); } };
  const discard = async () => { if (!(await confirm(t('Abandonner le brouillon et revenir à la version publiée ?')))) return; try { await post('/site/discard', {}); load(); } catch (e) { toast.error(e); } };
  const reset = async () => { if (!(await confirm(t('Remettre la mise en page par défaut (brouillon) ?')))) return; try { const r = await post('/site/reset', {}); setSite(r.draft); setDirty(true); } catch (e) { toast.error(e); } };
  const loadAssets = () => get('/site/assets').then(setAssets).catch(() => setAssets([]));
  if (!site) return <div className="py-10 flex justify-center"><Loader2 className="animate-spin" /></div>;
  const selected = blocks.find((b) => b.id === sel);
  const th = site.theme || {};
  const previewUrl = preview ? `/client/?draft=${preview.token}` : null;

  return <div>
    <PageHeader title={t('Site client (builder)')} sub={t('Construisez l\'accueil de l\'espace client par blocs : glisser-déposer, thème, menu, pied de page. Brouillon enregistré automatiquement, aperçu en direct ; « Publier » rend la version visible aux clients.')}>
      <span className="text-xs text-slate-500">{saving ? t('Enregistrement…') : dirty ? t('Modifications non enregistrées') : data?.has_draft ? t('Brouillon enregistré (non publié)') : t('À jour')}</span>
      {previewUrl && <a className="btn-secondary" href={previewUrl} target="_blank" rel="noreferrer"><ExternalLink size={15} />{t('Ouvrir l\'aperçu')}</a>}
      <button className="btn-secondary" onClick={discard} disabled={!data?.has_draft && !dirty}><RotateCcw size={15} />{t('Abandonner')}</button>
      <button className="btn-primary" onClick={publish}><Rocket size={15} />{t('Publier')}</button>
    </PageHeader>
    <div className="grid xl:grid-cols-[380px_1fr] gap-4">
      <div className="space-y-3">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'blocks', label: t('Blocs') }, { value: 'add', label: t('+ Ajouter') }, { value: 'theme', label: t('Thème') }, { value: 'nav', label: t('Menu & pied') }, { value: 'media', label: t('Images') }]} />
        {tab === 'blocks' && <div className="space-y-2">
          <p className="text-xs text-slate-500">{t('Glissez les blocs pour les réordonner ; cliquez pour modifier. Les blocs système affichent les données du panel.')}</p>
          {blocks.map((b, i) => <div key={b.id} draggable onDragStart={() => setDrag(b.id)} onDragOver={(e) => { e.preventDefault(); setOver(b.id); }} onDragLeave={() => setOver(null)} onDrop={() => onDrop(b.id)} onDragEnd={() => { setDrag(null); setOver(null); }}
            className={`card p-2 flex items-center gap-2 cursor-pointer ${sel === b.id ? '!border-accent' : ''} ${over === b.id && drag !== b.id ? 'ring-2 ring-accent/60' : ''} ${b.visible === false ? 'opacity-50' : ''}`} onClick={() => setSel(b.id)}>
            <GripVertical size={16} className="text-slate-500 cursor-grab shrink-0" />
            <span className="w-6 text-center shrink-0">{SYSTEM_ICON[b.type] || FREE_ICON[b.type] || '▪️'}</span>
            <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{types[b.type]?.label || b.type}</div><div className="text-[11px] text-slate-500 truncate">{b.props?.title || b.props?.text?.slice(0, 50) || b.props?.caption || (types[b.type]?.system ? t('bloc système') : '')}</div></div>
            <button className="btn-icon !p-1" title={b.visible === false ? t('Afficher') : t('Masquer')} onClick={(e) => { e.stopPropagation(); patchBlock(b.id, { ...b, visible: b.visible === false }); }}>{b.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}</button>
            <button className="btn-icon !p-1" onClick={(e) => { e.stopPropagation(); moveBlock(b.id, -1); }} disabled={i === 0}><ChevronUp size={14} /></button>
            <button className="btn-icon !p-1" onClick={(e) => { e.stopPropagation(); moveBlock(b.id, 1); }} disabled={i === blocks.length - 1}><ChevronDown size={14} /></button>
          </div>)}
          {!blocks.length && <div className="text-center text-sm text-slate-500 py-6">{t('Aucun bloc. Ajoutez-en depuis l\'onglet « + Ajouter ».')}</div>}
          <div className="flex gap-2 pt-2"><button className="btn-secondary btn-sm" onClick={() => setTab('add')}><Plus size={14} />{t('Ajouter un bloc')}</button><button className="btn-secondary btn-sm ml-auto" onClick={reset}><RotateCcw size={14} />{t('Mise en page par défaut')}</button></div>
          <Field label={t('Disposition')}><Select value={site.home?.layout || 'default'} onChange={(e) => update({ home: { ...site.home, layout: e.target.value } })} options={[{ value: 'default', label: t('Classique : abonnement et aide côte à côte') }, { value: 'stack', label: t('Empilée : chaque bloc sur toute la largeur') }]} /></Field>
        </div>}
        {tab === 'add' && <div className="space-y-3">
          <div><div className="text-xs uppercase tracking-wide text-slate-500 mb-1">{t('Contenu libre')}</div><div className="grid grid-cols-2 gap-2">{Object.entries(types).filter(([, v]) => !v.system).map(([k, v]) => <button key={k} className="card p-2 text-left text-sm hover:border-accent flex items-center gap-2" onClick={() => addBlock(k)}><span>{FREE_ICON[k] || '▪️'}</span>{v.label}</button>)}</div></div>
          <div><div className="text-xs uppercase tracking-wide text-slate-500 mb-1">{t('Blocs système (données du panel)')}</div><div className="grid grid-cols-2 gap-2">{Object.entries(types).filter(([, v]) => v.system).map(([k, v]) => <button key={k} className="card p-2 text-left text-sm hover:border-accent flex items-center gap-2" onClick={() => addBlock(k)}><span>{SYSTEM_ICON[k] || '▪️'}</span>{v.label}</button>)}</div></div>
        </div>}
        {tab === 'theme' && <div className="card p-3 space-y-3">
          <Field label={t('Mode')}><Select value={th.mode || 'user'} onChange={(e) => update({ theme: { ...th, mode: e.target.value } })} options={[{ value: 'user', label: t('Au choix du client (bouton clair / sombre)') }, { value: 'dark', label: t('Sombre imposé') }, { value: 'light', label: t('Clair imposé') }]} /></Field>
          <div className="grid grid-cols-2 gap-3">
            {[['accent', t('Couleur d\'accent')], ['bg', t('Fond de page')], ['card', t('Fond des cartes')], ['text', t('Texte')]].map(([k, l]) => <Field key={k} label={l}><div className="flex gap-2 items-center"><input type="color" value={/^#[0-9a-f]{6}$/i.test(th[k] || '') ? th[k] : '#6366f1'} onChange={(e) => update({ theme: { ...th, [k]: e.target.value } })} className="w-10 h-9 rounded cursor-pointer bg-transparent" /><Input value={th[k] || ''} onChange={(e) => update({ theme: { ...th, [k]: e.target.value } })} placeholder={t('défaut')} /><button className="btn-icon" title={t('Défaut')} onClick={() => update({ theme: { ...th, [k]: '' } })}><X size={14} /></button></div></Field>)}
          </div>
          <div className="grid grid-cols-2 gap-3"><Field label={t('Police (CSS)')}><Input value={th.font || ''} onChange={(e) => update({ theme: { ...th, font: e.target.value } })} placeholder="Inter, system-ui, sans-serif" /></Field><Field label={t('Arrondis')}><Input value={th.radius || ''} onChange={(e) => update({ theme: { ...th, radius: e.target.value } })} placeholder="16px" /></Field></div>
          <Field label={t('CSS personnalisé')} hint={t('Appliqué à tout l\'espace client (classes : .card, .btn-primary, .section-title…)')}><Textarea rows={6} value={th.css || ''} onChange={(e) => update({ theme: { ...th, css: e.target.value } })} placeholder=".card { border-radius: 24px }" /></Field>
          <div className="space-y-2 border-t border-line pt-3"><div className="text-xs uppercase tracking-wide text-slate-500">{t('En-tête')}</div>
            {[['show_logo', t('Logo et nom')], ['greeting', t('« Bonjour, <client> »')], ['show_status_link', t('Lien « Status des services »')], ['show_theme_toggle', t('Bouton clair / sombre')], ['show_logout', t('Bouton Déconnexion')]].map(([k, l]) => <Toggle key={k} checked={site.header?.[k] !== false} onChange={(v) => update({ header: { ...site.header, [k]: v } })} label={l} />)}
            <p className="text-xs text-slate-500">{t('Logo et nom du panel : Espace client → Paramètres (URL du logo) et Nom du panel.')}</p>
          </div>
        </div>}
        {tab === 'nav' && <div className="card p-3 space-y-3">
          <Field label={t('Liens du menu (en-tête)')}><ListEditor items={site.nav || []} onChange={(v) => update({ nav: v })} addLabel={t('Ajouter un lien')} blank={{ label: '', to: '' }} fields={[['label', t('Texte'), 'text'], ['to', t('Lien'), 'text', LINK_HINT()]]} /></Field>
          <Field label={t('Pied de page — texte')}><Textarea rows={3} className="!font-sans !text-sm" value={site.footer?.text || ''} onChange={(e) => update({ footer: { ...site.footer, text: e.target.value } })} placeholder={t('© 2026 Mon service — Tous droits réservés')} /></Field>
          <Field label={t('Pied de page — liens')}><ListEditor items={site.footer?.links || []} onChange={(v) => update({ footer: { ...site.footer, links: v } })} addLabel={t('Ajouter un lien')} blank={{ label: '', to: '' }} fields={[['label', t('Texte'), 'text'], ['to', t('Lien'), 'text', LINK_HINT()]]} /></Field>
        </div>}
        {tab === 'media' && <div className="card p-3 space-y-3">
          <ImageField label={t('Téléverser une image (puis copiez son URL dans un bloc)')} value="" onChange={() => loadAssets()} />
          <button className="btn-secondary btn-sm" onClick={loadAssets}><ImageIcon size={14} />{t('Lister les images')}</button>
          {assets && <div className="grid grid-cols-3 gap-2">{assets.map((a) => <div key={a.name} className="relative group"><img src={a.url} alt="" className="w-full h-20 object-cover rounded border border-line" /><div className="text-[10px] text-slate-500 truncate" title={a.url}>{fmtBytes(a.size)}</div><button className="absolute top-1 right-1 btn-icon !p-1 bg-black/60 text-white hidden group-hover:block" onClick={() => { navigator.clipboard?.writeText(a.url); toast.success(t('URL copiée')); }} title={t('Copier l\'URL')}><Copy size={12} /></button><button className="absolute top-1 left-1 btn-icon !p-1 bg-black/60 text-red-300 hidden group-hover:block" onClick={async () => { await del(`/site/assets/${encodeURIComponent(a.name)}`); loadAssets(); }}><Trash2 size={12} /></button></div>)}{!assets.length && <div className="col-span-3 text-xs text-slate-500">{t('Aucune image')}</div>}</div>}
        </div>}
        {selected && <div className="card p-3 space-y-3 border-accent/50">
          <div className="flex items-center gap-2"><span>{SYSTEM_ICON[selected.type] || FREE_ICON[selected.type]}</span><div className="font-medium flex-1">{types[selected.type]?.label}</div>{types[selected.type]?.system && <Badge color="blue">{t('système')}</Badge>}<button className="btn-icon" title={t('Dupliquer')} onClick={() => dupBlock(selected)}><Copy size={14} /></button><button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => removeBlock(selected.id)}><Trash2 size={14} /></button><button className="btn-icon" onClick={() => setSel(null)}><X size={14} /></button></div>
          <BlockProps block={selected} onChange={(nb) => patchBlock(selected.id, nb)} />
        </div>}
      </div>
      <div className="card overflow-hidden flex flex-col min-h-[70vh]">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-line text-xs text-slate-500"><span>{t('Aperçu en direct (brouillon, données de démonstration)')}</span><span className="ml-auto flex gap-1"><button className={`btn-icon !p-1 ${!mobile ? 'text-accent' : ''}`} onClick={() => setMobile(false)} title={t('Ordinateur')}><Monitor size={15} /></button><button className={`btn-icon !p-1 ${mobile ? 'text-accent' : ''}`} onClick={() => setMobile(true)} title={t('Mobile')}><Smartphone size={15} /></button></span></div>
        <div className="flex-1 bg-black/20 flex justify-center">{previewUrl ? <iframe ref={iframe} title="preview" src={previewUrl} className={`bg-white h-full min-h-[70vh] ${mobile ? 'w-[400px] border-x border-line' : 'w-full'}`} /> : <div className="p-6 text-sm text-slate-500">{t('Aperçu indisponible')}</div>}</div>
      </div>
    </div>
    {confirmDialog}
  </div>;
}
