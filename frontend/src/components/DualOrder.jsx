// Ordre des chaînes en deux listes (3.14.0) : à gauche on sélectionne ce qu'on déplace (clic, Ctrl+clic, Maj+clic), à droite on choisit
// l'endroit ; « ‹ » place la sélection avant la chaîne choisie à droite, « › » après. Sous la liste : monter, descendre, tout en haut, tout en bas, A→Z.
import { useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsDown, ChevronsUp } from 'lucide-react';
import { t } from '../lib/i18n.js';
import { moveDown, moveUp, placeAt, toBottom, toTop } from '../lib/reorder.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function Pane({ ids, byId, isOn, onPick, label, hint }) {
  const [q, setQ] = useState(''); const nq = norm(q.trim());
  return <div className="min-w-0 flex flex-col border border-line rounded-lg bg-bg-3">
    <div className="px-3 py-2 border-b border-line text-xs"><span className="font-medium text-slate-200">{label}</span> <span className="text-slate-500">{hint}</span></div>
    <input className="w-full bg-transparent px-3 py-1.5 text-xs border-b border-line focus:outline-none" placeholder={t('Filtrer…')} aria-label={`${label} — ${t('Filtrer…')}`} value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="h-[45vh] md:h-[50vh] overflow-y-auto p-1 text-sm select-none" role="listbox" aria-label={label} aria-multiselectable="true">
      {ids.map((id, i) => { const r = byId.get(String(id)); const name = r?.name || `#${id}`; if (nq && !norm(name).includes(nq)) return null; const on = isOn(id); return (
        <button type="button" role="option" aria-selected={on} key={id} onClick={(e) => onPick(id, i, e)} className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left ${on ? 'bg-accent text-white' : 'hover:bg-bg-4'}`}>
          <span className={`w-9 shrink-0 text-right text-xs font-mono tabular-nums ${on ? 'text-white/80' : 'text-slate-500'}`}>{i + 1}</span>
          {r?.logo && <img src={r.logo} alt="" className="w-5 h-5 shrink-0 object-contain rounded" loading="lazy" />}
          <span className="truncate">{name}</span>
        </button>); })}
    </div>
  </div>;
}

export default function DualOrder({ ids, rows, onChange }) {
  const byId = useMemo(() => new Map(rows.map((r) => [String(r.id), r])), [rows]);
  const [sel, setSel] = useState(() => new Set()); const [target, setTarget] = useState(null); const anchor = useRef(null);
  const live = useMemo(() => new Set([...sel].filter((k) => ids.some((x) => String(x) === k))), [sel, ids]); // une chaîne retirée de la liste sort de la sélection
  const pick = (id, i, e) => {
    const k = String(id);
    if (e.shiftKey && anchor.current != null) { const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)]; setSel(new Set(ids.slice(a, b + 1).map(String))); return; }
    anchor.current = i;
    if (e.ctrlKey || e.metaKey) { const n = new Set(live); if (n.has(k)) n.delete(k); else n.add(k); setSel(n); } else setSel(new Set([k]));
  };
  const none = !live.size; const noTarget = none || target == null || live.has(String(target));
  const act = (fn) => () => onChange(fn(ids, live));
  const sortAZ = () => onChange([...ids].sort((a, b) => (byId.get(String(a))?.name || '').localeCompare(byId.get(String(b))?.name || '', 'fr', { numeric: true })));
  const B = ({ onClick, disabled, title, children }) => <button type="button" className="btn-secondary !px-2.5 !py-1.5" onClick={onClick} disabled={disabled} title={title} aria-label={title}>{children}</button>;
  return <div className="space-y-2">
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 items-center">
      <Pane ids={ids} byId={byId} isOn={(id) => live.has(String(id))} onPick={pick} label={t('1. Chaînes à déplacer')} hint={live.size ? t('{0} sélectionnée(s)', live.size) : t('clic, Ctrl+clic, Maj+clic')} />
      <div className="flex md:flex-col justify-center gap-2">
        <B onClick={() => onChange(placeAt(ids, live, target, false))} disabled={noTarget} title={t('Placer la sélection AVANT la chaîne choisie à droite')}><ChevronLeft size={16} /></B>
        <B onClick={() => onChange(placeAt(ids, live, target, true))} disabled={noTarget} title={t('Placer la sélection APRÈS la chaîne choisie à droite')}><ChevronRight size={16} /></B>
      </div>
      <Pane ids={ids} byId={byId} isOn={(id) => String(id) === String(target)} onPick={(id) => setTarget(id)} label={t('2. Les placer par rapport à')} hint={target != null ? (byId.get(String(target))?.name || '') : t('choisissez une chaîne')} />
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <B onClick={act(moveUp)} disabled={none} title={t('Monter')}><ArrowUp size={16} /></B>
      <B onClick={act(moveDown)} disabled={none} title={t('Descendre')}><ArrowDown size={16} /></B>
      <B onClick={act(toTop)} disabled={none} title={t('Tout en haut')}><ChevronsUp size={16} /></B>
      <B onClick={act(toBottom)} disabled={none} title={t('Tout en bas')}><ChevronsDown size={16} /></B>
      <button type="button" className="btn-secondary !py-1.5" onClick={sortAZ}>{t('A à Z')}</button>
      <span className="text-xs text-slate-500">{t('« ‹ » place la sélection avant la chaîne choisie à droite, « › » après.')}</span>
    </div>
  </div>;
}
