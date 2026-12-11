// Composants partagés du lecteur : modale de catégories avec compteurs, affiche lazy, barre de recherche, bouton favori, retour en haut.
import { memo, useEffect, useRef, useState } from 'react';
import { ArrowUp, Heart, Search, X, Image as ImageIcon } from 'lucide-react';
import { STR } from '../strings.js';
import { fmtNum, norm } from './lib.js';

const S = STR.watch;

/** Modale « Catégories » : items = [{ id, name, count }] ; value = id sélectionné ('all' | 'fav' | id) */
export function CategoryModal({ open, onClose, items, value, onSelect, title = S.categories }) {
  const [q, setQ] = useState('');
  const activeRef = useRef(null);
  useEffect(() => { if (!open) return; setQ(''); const h = (e) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); document.body.style.overflow = 'hidden'; return () => { window.removeEventListener('keydown', h); document.body.style.overflow = ''; }; }, [open, onClose]);
  useEffect(() => { if (open) setTimeout(() => activeRef.current?.scrollIntoView({ block: 'center' }), 0); }, [open]);
  if (!open) return null;
  const nq = norm(q);
  const list = nq ? items.filter((c) => norm(c.name).includes(nq)) : items;
  return (
    <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex flex-col items-center p-4 sm:p-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-lg flex items-center justify-between mb-3">
        <h2 className="text-2xl sm:text-3xl font-bold text-accent">{title}</h2>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={S.close}><X size={22} /></button>
      </div>
      {items.length > 12 && <input autoFocus className="input max-w-lg mb-3" placeholder={S.search + '…'} value={q} onChange={(e) => setQ(e.target.value)} aria-label={S.search} />}
      <div className="w-full max-w-lg card overflow-y-auto flex-1 min-h-0 divide-y divide-line">
        {list.map((c) => {
          const active = String(c.id) === String(value);
          return <button key={c.id} ref={active ? activeRef : undefined} type="button" onClick={() => { onSelect(c.id); onClose(); }} className={`w-full px-4 py-3 text-center text-base sm:text-lg transition-colors ${active ? 'bg-bg-4 text-ink-strong border-l-4 border-accent' : 'text-ink hover:bg-bg-3'}`} aria-current={active ? 'true' : undefined}>
            <span className="font-medium">{c.name}</span>{c.count !== undefined && c.count !== null && <span className="text-accent"> | {fmtNum(c.count)}</span>}
          </button>;
        })}
        {list.length === 0 && <div className="p-6 text-center text-sm text-ink-muted">{S.noResult}</div>}
      </div>
    </div>
  );
}

/** Champ de recherche repliable (icône loupe) */
export function SearchBox({ value, onChange, placeholder, autoOpen = false, className = '' }) {
  const [open, setOpen] = useState(autoOpen || !!value);
  const ref = useRef(null);
  useEffect(() => { if (open) ref.current?.focus(); }, [open]);
  if (!open) return <button type="button" className={`btn-icon !p-2.5 rounded-full bg-bg-3 border border-line ${className}`} onClick={() => setOpen(true)} aria-label={S.search} title={S.search}><Search size={18} /></button>;
  return (
    <div className={`relative ${className}`}>
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none" />
      <input ref={ref} className="input !pl-9 !pr-9 !py-2 w-full sm:w-64" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={S.search} onKeyDown={(e) => { if (e.key === 'Escape') { onChange(''); setOpen(false); } }} />
      <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 btn-icon !p-1" onClick={() => { onChange(''); setOpen(false); }} aria-label={S.close}><X size={14} /></button>
    </div>
  );
}

/** Bouton favori (cœur) */
export function FavButton({ active, onClick, className = '', size = 18 }) {
  return <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); onClick(); }} className={`rounded-full transition-colors ${active ? 'text-red-500' : 'text-white/80 hover:text-white'} ${className}`} aria-label={active ? S.removeFav : S.addFav} title={active ? S.removeFav : S.addFav} aria-pressed={active}>
    <Heart size={size} fill={active ? 'currentColor' : 'none'} />
  </button>;
}

/** Image lazy avec placeholder (ne re-rend que la carte concernée) */
export const LazyImg = memo(function LazyImg({ src, alt = '', className = '', iconSize = 28 }) {
  const [state, setState] = useState(src ? 'loading' : 'none');
  useEffect(() => { setState(src ? 'loading' : 'none'); }, [src]);
  return (
    <div className={`relative overflow-hidden bg-bg-3 ${className}`}>
      {state !== 'ok' && <div className="absolute inset-0 flex items-center justify-center text-ink-muted"><ImageIcon size={iconSize} /></div>}
      {src && state !== 'error' && <img src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={() => setState('ok')} onError={() => setState('error')} className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${state === 'ok' ? 'opacity-100' : 'opacity-0'}`} />}
    </div>
  );
});

/** Bouton « Revenir en haut » (fenêtre ou conteneur) */
export function BackToTop({ target, threshold = 600 }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = target?.current || window;
    const h = () => setShow((el === window ? window.scrollY : el.scrollTop) > threshold);
    el.addEventListener('scroll', h, { passive: true }); h();
    return () => el.removeEventListener('scroll', h);
  }, [target, threshold]);
  if (!show) return null;
  const go = () => { const el = target?.current || window; el.scrollTo({ top: 0, behavior: 'smooth' }); };
  return <button type="button" onClick={go} className="fixed bottom-20 md:bottom-6 right-4 z-40 btn-primary !rounded-full shadow-xl"><ArrowUp size={16} />{S.backToTop}</button>;
}

/** Chip de genre/acteur */
export const Chip = ({ children, accent }) => <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-medium border ${accent ? 'border-accent/60 text-accent' : 'border-line bg-bg-3 text-ink'}`}>{children}</span>;
