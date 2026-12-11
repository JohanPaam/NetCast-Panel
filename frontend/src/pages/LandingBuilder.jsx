// Page d'accueil publique (racine du panel) : builder par blocs, thème, aperçu en direct, brouillon / publication
import { t } from '../lib/i18n.js';
import { useEffect, useRef, useState, useCallback } from 'react';
import { Plus, Trash2, Eye, EyeOff, GripVertical, Copy, ChevronUp, ChevronDown, Rocket, RotateCcw, ExternalLink, Loader2, X, Monitor, Smartphone } from 'lucide-react';
import { get, post, put } from '../lib/api.js';
import { Field, Input, Select, Toggle, Badge, PageHeader, Textarea, Tabs, useToast, useConfirm } from '../components/ui.jsx';
import { ImageField, ListEditor, BTN_STYLES, ALIGN } from './SiteBuilder.jsx';

const uid = () => 'l_' + Math.random().toString(36).slice(2, 9);
export const ICON = { hero: '🖼️', text: '📝', html: '</>', image: '🏞️', buttons: '🔘', cards: '🧩', divider: '➖', footer: '🔚' };
const HREF_HINT = () => t('URL https://… (votre site), ou lien interne /client');

export function BlockProps({ block, onChange, logo }) {
  const p = block.props || {}; const set = (patch) => onChange({ ...block, props: { ...p, ...patch } });
  const btnFields = [['label', t('Texte'), 'text'], ['href', t('Lien'), 'text', HREF_HINT()], ['style', t('Style'), 'select', BTN_STYLES()]];
  switch (block.type) {
    case 'hero': return <>
      <ImageField label={t('Logo (vide = logo du panel)')} value={p.logo} onChange={(v) => set({ logo: v })} />
      {!p.logo && logo && <p className="text-[11px] text-slate-500 -mt-2">{t('Logo utilisé :')} <code>{logo}</code> — {t('modifiable dans Espace client → Paramètres (URL du logo)')}</p>}
      <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Taille du logo (px)')}><Input type="number" min={24} max={400} value={p.logo_size ?? 96} onChange={(e) => set({ logo_size: Number(e.target.value) || 96 })} /></Field><Field label={t('Alignement')}><Select value={p.align || 'center'} onChange={(e) => set({ align: e.target.value })} options={ALIGN()} /></Field></div>
      <Field label={t('Titre')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>
      <Field label={t('Sous-titre')}><Input value={p.subtitle || ''} onChange={(e) => set({ subtitle: e.target.value })} /></Field>
      <Field label={t('Texte')} hint={t('Paragraphes séparés par une ligne vide')}><Textarea rows={4} className="!font-sans !text-sm" value={p.text || ''} onChange={(e) => set({ text: e.target.value })} /></Field>
      <Field label={t('Boutons')}><ListEditor items={p.buttons || []} onChange={(v) => set({ buttons: v })} addLabel={t('Ajouter un bouton')} blank={{ label: '', href: 'https://', style: 'primary' }} fields={btnFields} /></Field></>;
    case 'text': return <>
      <Field label={t('Titre (optionnel)')}><Input value={p.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>
      <Field label={t('Texte')} hint={t('Paragraphes séparés par une ligne vide')}><Textarea rows={8} className="!font-sans !text-sm" value={p.text || ''} onChange={(e) => set({ text: e.target.value })} /></Field>
      <Field label={t('Alignement')}><Select value={p.align || 'left'} onChange={(e) => set({ align: e.target.value })} options={ALIGN()} /></Field></>;
    case 'buttons': return <>
      <Field label={t('Alignement')}><Select value={p.align || 'center'} onChange={(e) => set({ align: e.target.value })} options={ALIGN()} /></Field>
      <ListEditor items={p.buttons || []} onChange={(v) => set({ buttons: v })} addLabel={t('Ajouter un bouton')} blank={{ label: '', href: 'https://', style: 'primary' }} fields={btnFields} /></>;
    case 'cards': return <>
      <Field label={t('Colonnes')}><Select value={String(p.columns || 3)} onChange={(e) => set({ columns: Number(e.target.value) })} options={['1', '2', '3', '4']} /></Field>
      <ListEditor items={p.items || []} onChange={(v) => set({ items: v })} addLabel={t('Ajouter une carte')} blank={{ icon: '', title: '', text: '', link: '', link_label: '' }} fields={[['icon', t('Emoji / icône'), 'text', '📺'], ['title', t('Titre'), 'text'], ['link', t('Lien (optionnel)'), 'text', HREF_HINT()], ['link_label', t('Texte du lien'), 'text', t('En savoir plus')], ['text', t('Texte'), 'textarea']]} /></>;
    case 'image': return <>
      <ImageField label={t('Image')} value={p.url} onChange={(v) => set({ url: v })} />
      <div className="grid sm:grid-cols-2 gap-3"><Field label={t('Légende')}><Input value={p.caption || ''} onChange={(e) => set({ caption: e.target.value })} /></Field><Field label={t('Lien au clic (optionnel)')}><Input value={p.link || ''} onChange={(e) => set({ link: e.target.value })} placeholder={HREF_HINT()} /></Field></div>
      <Field label={t('Largeur')}><Select value={p.width || 'md'} onChange={(e) => set({ width: e.target.value })} options={[{ value: 'sm', label: t('Petite') }, { value: 'md', label: t('Moyenne') }, { value: 'lg', label: t('Grande') }, { value: 'full', label: t('Pleine largeur') }]} /></Field></>;
    case 'html': return <Field label={t('HTML')} hint={t('Inséré tel quel dans la page (styles inline). Variables CSS disponibles : --bg, --bg2, --text, --muted, --accent.')}><Textarea rows={12} value={p.html || ''} onChange={(e) => set({ html: e.target.value })} /></Field>;
    case 'divider': return <Field label={t('Espacement')}><Select value={p.spacing || 'md'} onChange={(e) => set({ spacing: e.target.value })} options={[{ value: 'sm', label: t('Petit') }, { value: 'md', label: t('Moyen') }, { value: 'lg', label: t('Grand') }]} /></Field>;
    case 'footer': return <>
      <Field label={t('Texte')}><Input value={p.text || ''} onChange={(e) => set({ text: e.target.value })} /></Field>
      <Field label={t('Liens')}><ListEditor items={p.links || []} onChange={(v) => set({ links: v })} addLabel={t('Ajouter un lien')} blank={{ label: '', href: 'https://' }} fields={[['label', t('Texte'), 'text'], ['href', t('Lien'), 'text', HREF_HINT()]]} /></Field></>;
    default: return null;
  }
}

export default function LandingBuilder() {
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const [data, setData] = useState(null); const [page, setPage] = useState(null); const [dirty, setDirty] = useState(false); const [saving, setSaving] = useState(false);
  const [sel, setSel] = useState(null); const [tab, setTab] = useState('blocks'); const [drag, setDrag] = useState(null); const [over, setOver] = useState(null);
  const [preview, setPreview] = useState(null); const [mobile, setMobile] = useState(false); const [rev, setRev] = useState(0);
  const load = () => get('/landing').then((d) => { setData(d); setPage(d.draft); setDirty(false); }).catch((e) => toast.error(e));
  useEffect(() => { load(); const tok = () => post('/landing/preview-token').then(setPreview).catch(() => {}); tok(); const iv = setInterval(tok, 8 * 60 * 1000); return () => clearInterval(iv); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (patch) => { setPage((s) => ({ ...s, ...patch })); setDirty(true); };
  const blocks = page?.blocks || [];
  const setBlocks = (b) => update({ blocks: b });
  const types = data?.block_types || {};
  const saveDraft = useCallback(async (s) => { setSaving(true); try { await put('/landing/draft', { page: s }); setDirty(false); setRev((r) => r + 1); } catch (e) { toast.error(e); } finally { setSaving(false); } }, [toast]);
  useEffect(() => { if (!dirty || !page) return; const tm = setTimeout(() => saveDraft(page), 1000); return () => clearTimeout(tm); }, [page, dirty, saveDraft]);
  const addBlock = (type) => { const b = { id: uid(), type, visible: true, props: JSON.parse(JSON.stringify(types[type]?.props || {})) }; setBlocks([...blocks, b]); setSel(b.id); setTab('blocks'); };
  const patchBlock = (id, nb) => setBlocks(blocks.map((b) => (b.id === id ? nb : b)));
  const removeBlock = (id) => { setBlocks(blocks.filter((b) => b.id !== id)); if (sel === id) setSel(null); };
  const dupBlock = (b) => { const i = blocks.findIndex((x) => x.id === b.id); const nb = { ...JSON.parse(JSON.stringify(b)), id: uid() }; const a = [...blocks]; a.splice(i + 1, 0, nb); setBlocks(a); setSel(nb.id); };
  const moveBlock = (id, d) => { const i = blocks.findIndex((x) => x.id === id); const j = i + d; if (j < 0 || j >= blocks.length) return; const a = [...blocks]; [a[i], a[j]] = [a[j], a[i]]; setBlocks(a); };
  const onDrop = (targetId) => { if (!drag || drag === targetId) { setDrag(null); setOver(null); return; } const a = [...blocks]; const from = a.findIndex((b) => b.id === drag); const [it] = a.splice(from, 1); const to = a.findIndex((b) => b.id === targetId); a.splice(to, 0, it); setBlocks(a); setDrag(null); setOver(null); };
  const publish = async () => { if (!(await confirm(t('Publier cette page ? Elle sera visible immédiatement sur la racine du panel.'), { danger: false }))) return; try { await put('/landing/draft', { page }); await post('/landing/publish', {}); toast.success(t('Page publiée')); load(); } catch (e) { toast.error(e); } };
  const discard = async () => { if (!(await confirm(t('Abandonner le brouillon et revenir à la version publiée ?')))) return; try { await post('/landing/discard', {}); load(); } catch (e) { toast.error(e); } };
  const reset = async () => { if (!(await confirm(t('Remettre la page par défaut (brouillon) ?')))) return; try { const r = await post('/landing/reset', {}); setPage(r.draft); setDirty(true); } catch (e) { toast.error(e); } };
  if (!page) return <div className="py-10 flex justify-center"><Loader2 className="animate-spin" /></div>;
  const selected = blocks.find((b) => b.id === sel);
  const th = page.theme || {};
  const previewUrl = preview ? `/landing?draft=${preview.token}&r=${rev}` : null;

  return <div>
    <PageHeader title={t('Page d\'accueil (racine du panel)')} sub={t('Page publique affichée sur la racine du domaine du panel (à la place de « Not found » quand un access code masque le panel) : logo, texte, boutons vers votre site. Brouillon enregistré automatiquement ; « Publier » met la page en ligne.')}>
      <span className="text-xs text-slate-500">{saving ? t('Enregistrement…') : dirty ? t('Modifications non enregistrées') : data?.has_draft ? t('Brouillon enregistré (non publié)') : t('À jour')}</span>
      {previewUrl && <a className="btn-secondary" href={previewUrl} target="_blank" rel="noreferrer"><ExternalLink size={15} />{t('Ouvrir l\'aperçu')}</a>}
      <button className="btn-secondary" onClick={discard} disabled={!data?.has_draft && !dirty}><RotateCcw size={15} />{t('Abandonner')}</button>
      <button className="btn-primary" onClick={publish}><Rocket size={15} />{t('Publier')}</button>
    </PageHeader>
    {!data?.access_code && <div className="card p-3 mb-4 text-sm text-amber-300 border-amber-500/30">{t('Aucun access code n\'est défini (Paramètres → Sécurité) : la racine du panel affiche la connexion admin. La page reste accessible sur /landing. Dès qu\'un access code est défini, elle s\'affiche sur la racine.')}</div>}
    <div className="grid xl:grid-cols-[380px_1fr] gap-4">
      <div className="space-y-3">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'blocks', label: t('Blocs') }, { value: 'add', label: t('+ Ajouter') }, { value: 'theme', label: t('Thème') }]} />
        {tab === 'blocks' && <div className="space-y-2">
          <Toggle checked={page.enabled !== false} onChange={(v) => update({ enabled: v })} label={t('Page activée (désactivée = « Not found » sur la racine)')} />
          <Field label={t('Titre de l\'onglet navigateur')}><Input value={page.title || ''} onChange={(e) => update({ title: e.target.value })} placeholder="NetCast" /></Field>
          <p className="text-xs text-slate-500">{t('Glissez les blocs pour les réordonner ; cliquez pour modifier.')}</p>
          {blocks.map((b, i) => <div key={b.id} draggable onDragStart={() => setDrag(b.id)} onDragOver={(e) => { e.preventDefault(); setOver(b.id); }} onDragLeave={() => setOver(null)} onDrop={() => onDrop(b.id)} onDragEnd={() => { setDrag(null); setOver(null); }}
            className={`card p-2 flex items-center gap-2 cursor-pointer ${sel === b.id ? '!border-accent' : ''} ${over === b.id && drag !== b.id ? 'ring-2 ring-accent/60' : ''} ${b.visible === false ? 'opacity-50' : ''}`} onClick={() => setSel(b.id)}>
            <GripVertical size={16} className="text-slate-500 cursor-grab shrink-0" />
            <span className="w-6 text-center shrink-0">{ICON[b.type] || '▪️'}</span>
            <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{types[b.type]?.label || b.type}</div><div className="text-[11px] text-slate-500 truncate">{b.props?.title || b.props?.text?.slice(0, 50) || b.props?.caption || ''}</div></div>
            <button className="btn-icon !p-1" title={b.visible === false ? t('Afficher') : t('Masquer')} onClick={(e) => { e.stopPropagation(); patchBlock(b.id, { ...b, visible: b.visible === false }); }}>{b.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}</button>
            <button className="btn-icon !p-1" onClick={(e) => { e.stopPropagation(); moveBlock(b.id, -1); }} disabled={i === 0}><ChevronUp size={14} /></button>
            <button className="btn-icon !p-1" onClick={(e) => { e.stopPropagation(); moveBlock(b.id, 1); }} disabled={i === blocks.length - 1}><ChevronDown size={14} /></button>
          </div>)}
          {!blocks.length && <div className="text-center text-sm text-slate-500 py-6">{t('Aucun bloc. Ajoutez-en depuis l\'onglet « + Ajouter ».')}</div>}
          <div className="flex gap-2 pt-2"><button className="btn-secondary btn-sm" onClick={() => setTab('add')}><Plus size={14} />{t('Ajouter un bloc')}</button><button className="btn-secondary btn-sm ml-auto" onClick={reset}><RotateCcw size={14} />{t('Page par défaut')}</button></div>
        </div>}
        {tab === 'add' && <div className="grid grid-cols-2 gap-2">{Object.entries(types).map(([k, v]) => <button key={k} className="card p-2 text-left text-sm hover:border-accent flex items-center gap-2" onClick={() => addBlock(k)}><span>{ICON[k] || '▪️'}</span>{v.label}</button>)}</div>}
        {tab === 'theme' && <div className="card p-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {[['accent', t('Couleur d\'accent')], ['bg', t('Fond de page')], ['bg2', t('Fond des cartes')], ['text', t('Texte')], ['muted', t('Texte secondaire')]].map(([k, l]) => <Field key={k} label={l}><div className="flex gap-2 items-center"><input type="color" value={/^#[0-9a-f]{6}$/i.test(th[k] || '') ? th[k] : '#6366f1'} onChange={(e) => update({ theme: { ...th, [k]: e.target.value } })} className="w-10 h-9 rounded cursor-pointer bg-transparent" /><Input value={th[k] || ''} onChange={(e) => update({ theme: { ...th, [k]: e.target.value } })} /><button className="btn-icon" title={t('Défaut')} onClick={() => update({ theme: { ...th, [k]: data?.defaults?.theme?.[k] || '' } })}><X size={14} /></button></div></Field>)}
          </div>
          <div className="grid grid-cols-2 gap-3"><Field label={t('Police (CSS)')}><Input value={th.font || ''} onChange={(e) => update({ theme: { ...th, font: e.target.value } })} placeholder="Inter, system-ui, sans-serif" /></Field><Field label={t('Arrondis (px)')}><Input type="number" min={0} max={40} value={th.radius ?? 14} onChange={(e) => update({ theme: { ...th, radius: e.target.value } })} /></Field></div>
          <Field label={t('CSS personnalisé')} hint={t('Classes : .hero, .btn, .btn.primary, .card, .cards, footer…')}><Textarea rows={6} value={th.css || ''} onChange={(e) => update({ theme: { ...th, css: e.target.value } })} placeholder="h1 { font-weight: 900 }" /></Field>
        </div>}
        {selected && <div className="card p-3 space-y-3 border-accent/50">
          <div className="flex items-center gap-2"><span>{ICON[selected.type]}</span><div className="font-medium flex-1">{types[selected.type]?.label}</div><Badge color="gray">{selected.type}</Badge><button className="btn-icon" title={t('Dupliquer')} onClick={() => dupBlock(selected)}><Copy size={14} /></button><button className="btn-icon text-red-400" title={t('Supprimer')} onClick={() => removeBlock(selected.id)}><Trash2 size={14} /></button><button className="btn-icon" onClick={() => setSel(null)}><X size={14} /></button></div>
          <BlockProps block={selected} onChange={(nb) => patchBlock(selected.id, nb)} logo={data?.logo} />
        </div>}
      </div>
      <div className="card overflow-hidden flex flex-col min-h-[70vh]">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-line text-xs text-slate-500"><span>{t('Aperçu en direct (brouillon)')}</span><span className="ml-auto flex gap-1"><button className={`btn-icon !p-1 ${!mobile ? 'text-accent' : ''}`} onClick={() => setMobile(false)} title={t('Ordinateur')}><Monitor size={15} /></button><button className={`btn-icon !p-1 ${mobile ? 'text-accent' : ''}`} onClick={() => setMobile(true)} title={t('Mobile')}><Smartphone size={15} /></button></span></div>
        <div className="flex-1 bg-black/20 flex justify-center">{previewUrl ? <iframe key={rev} title="preview" src={previewUrl} className={`bg-white h-full min-h-[70vh] ${mobile ? 'w-[400px] border-x border-line' : 'w-full'}`} /> : <div className="p-6 text-sm text-slate-500">{t('Aperçu indisponible')}</div>}</div>
      </div>
    </div>
    {confirmDialog}
  </div>;
}
