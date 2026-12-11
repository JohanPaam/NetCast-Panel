import { Link } from 'react-router-dom';
// Composants UI réutilisables : Modal, Field, Badge, StatCard, Confirm, Toast, Tabs, Spinner
import { t } from '../lib/i18n.js';
import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { X, AlertTriangle, CheckCircle2, Info, Loader2 } from 'lucide-react';

// ---- Toasts ----
const ToastCtx = createContext(null);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, type = 'info') => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s, { id, msg, type }]);
    setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), 4500);
  }, []);
  const toast = { info: (m) => push(m, 'info'), success: (m) => push(m, 'success'), error: (m) => push(m?.message || String(m), 'error') };
  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <div className="fixed bottom-4 right-4 z-[100] space-y-2 w-80">
        {items.map((t) => (
          <div key={t.id} className={`card px-4 py-3 text-sm flex gap-2 items-start shadow-xl animate-[fadeIn_.2s] ${t.type === 'error' ? 'border-red-500/50' : t.type === 'success' ? 'border-emerald-500/50' : ''}`}>
            {t.type === 'error' ? <AlertTriangle size={16} className="text-red-400 mt-0.5" /> : t.type === 'success' ? <CheckCircle2 size={16} className="text-emerald-400 mt-0.5" /> : <Info size={16} className="text-accent mt-0.5" />}
            <span className="flex-1 break-words">{t.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---- Modal ----
export function Modal({ open, onClose, title, children, footer, size = 'md' }) {
  useEffect(() => { if (!open) return; const h = (e) => e.key === 'Escape' && onClose?.(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [open, onClose]);
  if (!open) return null;
  const w = { sm: 'max-w-md', md: 'max-w-2xl', lg: 'max-w-4xl', xl: 'max-w-6xl' }[size];
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 sm:p-8 bg-black/75 overflow-y-auto" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`card w-full ${w} shadow-2xl my-auto`}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-line">
          <h3 className="font-semibold text-slate-100">{title}</h3>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="px-5 py-4 max-h-[70vh] overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-line flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

// ---- Confirm ----
export function useConfirm() {
  const [state, setState] = useState(null);
  const confirm = (message, { title = t('Confirmation'), danger = true } = {}) => new Promise((resolve) => setState({ message, title, danger, resolve }));
  const dialog = (
    <Modal open={!!state} onClose={() => { state?.resolve(false); setState(null); }} title={state?.title} size="sm"
      footer={<>
        <button className="btn-secondary" onClick={() => { state.resolve(false); setState(null); }}>{t('Annuler')}</button>
        <button className={state?.danger ? 'btn-danger' : 'btn-primary'} onClick={() => { state.resolve(true); setState(null); }}>{t('Confirmer')}</button>
      </>}>
      <p className="text-sm text-slate-300 whitespace-pre-wrap break-words">{state?.message}</p>
    </Modal>
  );
  return [confirm, dialog];
}

// ---- Form fields ----
export function Field({ label, hint, children, className = '' }) {
  return <div className={className}><label className="label">{label}</label>{children}{hint && <p className="text-xs text-slate-500 mt-1">{hint}</p>}</div>;
}
export const Input = (p) => <input {...p} className={`input ${p.className || ''}`} />;
export const Textarea = (p) => <textarea {...p} className={`input font-mono text-xs ${p.className || ''}`} />;
export const Select = ({ options = [], placeholder, ...p }) => (
  <select {...p} className={`input ${p.className || ''}`}>
    {placeholder !== undefined && <option value="">{placeholder}</option>}
    {options.map((o) => (typeof o === 'object' ? <option key={o.value} value={o.value}>{o.label}</option> : <option key={o} value={o}>{o}</option>))}
  </select>
);
export function Toggle({ checked, onChange, label }) {
  return (
    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
      <span onClick={() => onChange(!checked)} className={`relative w-10 h-5 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-bg-4'}`}>
        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${checked ? 'left-5' : 'left-0.5'}`} />
      </span>
      {label && <span className="text-sm text-slate-300" onClick={() => onChange(!checked)}>{label}</span>}
    </label>
  );
}
/** Sélecteur multiple avec recherche (bouquets, serveurs, ...) */
export function MultiSelect({ options, value = [], onChange, placeholder = t('Rechercher…') }) {
  const [q, setQ] = useState('');
  const sel = new Set(value.map(String));
  const filtered = options.filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="bg-bg-3 border border-line rounded-lg">
      <input className="w-full bg-transparent px-3 py-2 text-sm border-b border-line focus:outline-none" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-44 overflow-y-auto p-1">
        {filtered.length === 0 && <div className="text-xs text-slate-500 px-2 py-1">{t('Aucun résultat')}</div>}
        {filtered.map((o) => (
          <label key={o.value} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-bg-4 cursor-pointer text-sm">
            <input type="checkbox" className="accent-indigo-500" checked={sel.has(String(o.value))} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => String(v) !== String(o.value)))} />
            {o.label}
          </label>
        ))}
      </div>
      <div className="px-3 py-1 text-xs text-slate-500 border-t border-line flex justify-between"><span>{value.length} {t('sélectionné(s)')}</span>{value.length > 0 && <button className="hover:text-white" onClick={() => onChange([])}>vider</button>}</div>
    </div>
  );
}

// ---- Badges ----
const COLORS = { green: 'bg-emerald-500/15 text-emerald-400', red: 'bg-red-500/15 text-red-400', yellow: 'bg-amber-500/15 text-amber-400', blue: 'bg-sky-500/15 text-sky-400', gray: 'bg-slate-500/15 text-slate-400', purple: 'bg-violet-500/15 text-violet-400' };
export const Badge = ({ color = 'gray', children, dot }) => <span className={`badge ${COLORS[color]}`}>{dot && <span className={`w-1.5 h-1.5 rounded-full mr-1.5 ${color === 'green' ? 'bg-emerald-400 animate-pulse' : 'bg-current'}`} />}{children}</span>;
export function StatusBadge({ status }) {
  const map = { running: ['green', t('En ligne')], starting: ['yellow', t('Démarrage')], stopped: ['gray', t('Arrêté')], error: ['red', t('Erreur')], no_source: ['red', t('Sans source')], online: ['green', t('Online')], offline: ['red', t('Offline')], installing: ['yellow', t('Installation')], Active: ['green', t('Active')], Expired: ['red', t('Expirée')], Disabled: ['gray', t('Désactivée')], active: ['green', t('Actif')], disabled: ['gray', t('Désactivé')], banned: ['red', t('Banni')], done: ['green', t('Terminé')], pending: ['gray', t('En attente')] };
  const [c, l] = map[status] || ['gray', status];
  return <Badge color={c} dot={status === 'running' || status === 'online'}>{l}</Badge>;
}

// ---- Stat card ----
/** Tuile de statistique : icône dans un carré coloré (tone = sky | emerald | violet | pink | amber | red | indigo), tendance (delta)
 *  et mini-courbe (spark = tableau de nombres). color reste accepté (ancienne API : classe de couleur du texte de l'icône). */
const TONES = { sky: ['from-sky-500/30 to-cyan-500/10 text-sky-300', '#38bdf8'], emerald: ['from-emerald-500/30 to-teal-500/10 text-emerald-300', '#34d399'], violet: ['from-violet-500/30 to-fuchsia-500/10 text-violet-300', '#a78bfa'], pink: ['from-pink-500/30 to-rose-500/10 text-pink-300', '#f472b6'], amber: ['from-amber-500/30 to-orange-500/10 text-amber-300', '#fbbf24'], red: ['from-red-500/30 to-rose-500/10 text-red-300', '#f87171'], indigo: ['from-indigo-500/30 to-blue-500/10 text-indigo-300', '#818cf8'] };
function Spark({ data, color }) {
  const v = (data || []).map(Number).filter((x) => Number.isFinite(x)); if (v.length < 2) return null;
  const w = 90, h = 32, min = Math.min(...v), max = Math.max(...v), span = max - min || 1;
  const pts = v.map((x, i) => [(i / (v.length - 1)) * w, h - 2 - ((x - min) / span) * (h - 6)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const id = `sp-${color.replace('#', '')}`;
  return <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="absolute right-3 bottom-2 h-8 w-20 opacity-70 pointer-events-none"><defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity=".45" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs><path d={`${d} L${w} ${h} L0 ${h} Z`} fill={`url(#${id})`} /><path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" /></svg>;
}
export function StatCard({ icon: Icon, label, value, sub, color = 'text-accent', tone, delta, spark, to, onClick }) {
  const tn = TONES[tone];
  const inner = <>
      {Icon && <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${tn ? `bg-gradient-to-br ${tn[0]} ring-1 ring-white/10 shadow-[0_8px_20px_-10px_rgba(0,0,0,.6)]` : `bg-bg-3 ${color}`}`}><Icon size={22} /></div>}
      <div className="min-w-0 flex-1">
        <div className="text-xs text-slate-400 uppercase tracking-wide">{label}</div>
        <div className="flex items-baseline gap-x-2 flex-wrap min-w-0"><div className="text-xl font-semibold text-slate-100 whitespace-nowrap">{value}</div>{delta != null && delta !== '' && <span className={`text-[11px] font-medium ${String(delta).startsWith('-') ? 'text-red-400' : String(delta).startsWith('+') ? 'text-emerald-400' : 'text-slate-500'}`}>{delta}</span>}</div>
        {sub && <div className="text-xs text-slate-500 truncate">{sub}</div>}
      </div>
      {spark && <Spark data={spark} color={tn ? tn[1] : '#818cf8'} />}
    </>;
  const hasSpark = !!(spark && spark.length > 1);
  const cls = 'card p-4 flex items-center gap-4' + (hasSpark ? ' relative overflow-hidden' : '') + (to || onClick ? ' hover:border-accent/60 hover:bg-bg-3/40 transition cursor-pointer' : '');
  if (to) return <Link to={to} className={cls}>{inner}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls + ' text-left w-full'}>{inner}</button>;
  return <div className={cls}>{inner}</div>;
}

export const Spinner = ({ className = '' }) => <Loader2 size={18} className={`animate-spin ${className}`} />;
export function PageHeader({ title, sub, children }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
      <div><h1 className="text-2xl font-semibold text-slate-100">{title}</h1>{sub && <p className="text-sm text-slate-400 mt-0.5">{sub}</p>}</div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="flex gap-1 border-b border-line mb-4 overflow-x-auto">
      {tabs.map((t) => <button key={t.value} onClick={() => onChange(t.value)} className={`px-3 py-2 text-sm border-b-2 -mb-px whitespace-nowrap ${value === t.value ? 'border-accent text-white' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>{t.label}</button>)}
    </div>
  );
}
export function Empty({ text = t('Aucun élément') }) { return <div className="text-center text-slate-500 py-10 text-sm">{text}</div>; }
export async function copyText(value) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(value); return true; } } catch {}
  // http:// (contexte non sécurisé) : repli via un textarea + execCommand
  try { const ta = document.createElement('textarea'); ta.value = value; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); document.body.removeChild(ta); return ok; } catch { return false; }
}
export function Copyable({ value }) {
  const toast = useToast();
  return <div className="flex gap-1 items-stretch">
    <input readOnly value={value} onFocus={(e) => e.target.select()} className="font-mono text-xs bg-bg-3 px-2 py-1 rounded border border-line flex-1 min-w-0 text-slate-200 focus:outline-none focus:border-accent" />
    <button type="button" className="btn-secondary !py-1 !px-2 text-xs" onClick={async () => { (await copyText(value)) ? toast.success(t('Copié')) : toast.error(t('Copie impossible : sélectionnez le texte et Ctrl+C')); }}>{t('Copier')}</button>
  </div>;
}
