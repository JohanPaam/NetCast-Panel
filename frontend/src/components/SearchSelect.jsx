// Sélecteur à recherche (une seule valeur) : tape pour filtrer, clique pour choisir — remplace un <select> trop long (séries, catégories)
import { t } from '../lib/i18n.js';
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export default function SearchSelect({ options = [], value, onChange, placeholder = t('Rechercher…'), allLabel = null, className = '' }) {
  const [q, setQ] = useState(''); const [open, setOpen] = useState(false); const box = useRef(null);
  const cur = options.find((o) => String(o.value) === String(value ?? ''));
  useEffect(() => { const h = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const list = (q ? options.filter((o) => String(o.label).toLowerCase().includes(q.toLowerCase())) : options).slice(0, 200);
  return <div ref={box} className={`relative ${className}`}>
    <div className="relative">
      <input className="input pr-7" value={open ? q : (cur?.label ?? '')} placeholder={cur ? cur.label : (allLabel || placeholder)} onFocus={() => { setOpen(true); setQ(''); }} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
      {cur && !open && <button type="button" className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white" onClick={() => onChange('')} aria-label={t('Effacer')}><X size={14} /></button>}
    </div>
    {open && <div className="absolute z-40 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-line bg-bg-2 shadow-xl text-sm">
      {allLabel && <button type="button" className="w-full text-left px-3 py-1.5 hover:bg-bg-4 text-slate-400" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(''); setOpen(false); }}>{allLabel}</button>}
      {list.length === 0 && <div className="px-3 py-2 text-xs text-slate-500">{t('Aucun résultat')}</div>}
      {list.map((o) => <button type="button" key={o.value} className={`w-full text-left px-3 py-1.5 hover:bg-bg-4 ${String(o.value) === String(value ?? '') ? 'text-accent' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(o.value); setOpen(false); }}>{o.label}</button>)}
      {options.length > 200 && list.length >= 200 && <div className="px-3 py-1 text-[11px] text-slate-500">{t('Affinez la recherche…')}</div>}
    </div>}
  </div>;
}
