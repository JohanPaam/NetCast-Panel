// Petits composants UI de l'espace client : toasts, champs, badges, bascule de thème, confirmation.
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, Moon, Sun, X } from 'lucide-react';
import { STR } from '../strings.js';
import { applyTheme, getTheme } from '../lib/theme.js';

// ---- Toasts ----
const ToastCtx = createContext(null);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, type) => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s, { id, msg, type }]);
    setTimeout(() => setItems((s) => s.filter((x) => x.id !== id)), 5000);
  }, []);
  const toast = { info: (m) => push(m, 'info'), success: (m) => push(m, 'success'), error: (m) => push(m?.message || String(m), 'error') };
  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <div className="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:right-4 sm:w-96 z-[100] space-y-2" role="status" aria-live="polite">
        {items.map((x) => (
          <div key={x.id} className={`card px-4 py-3 text-sm flex gap-2 items-start shadow-xl animate-[fadeIn_.2s] ${x.type === 'error' ? 'border-red-500/50' : x.type === 'success' ? 'border-emerald-500/50' : ''}`}>
            {x.type === 'error' ? <AlertTriangle size={16} className="text-red-400 mt-0.5 shrink-0" /> : x.type === 'success' ? <CheckCircle2 size={16} className="text-emerald-400 mt-0.5 shrink-0" /> : <Info size={16} className="text-accent mt-0.5 shrink-0" />}
            <span className="flex-1 break-words">{x.msg}</span>
            <button className="btn-icon !p-1 -mr-1 -mt-1" aria-label="Fermer" onClick={() => setItems((s) => s.filter((y) => y.id !== x.id))}><X size={14} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---- Champs ----
export function Field({ label, hint, htmlFor, children, className = '' }) {
  return <div className={className}><label className="label" htmlFor={htmlFor}>{label}</label>{children}{hint && <p className="text-xs text-ink-muted mt-1">{hint}</p>}</div>;
}
export const Input = ({ className = '', ...p }) => <input {...p} className={`input ${className}`} />;
export const Textarea = ({ className = '', ...p }) => <textarea {...p} className={`input min-h-[110px] ${className}`} />;
export const Select = ({ options = [], placeholder, className = '', ...p }) => (
  <select {...p} className={`input ${className}`}>
    {placeholder !== undefined && <option value="">{placeholder}</option>}
    {options.map((o) => (typeof o === 'object' ? <option key={o.value} value={o.value}>{o.label}</option> : <option key={o} value={o}>{o}</option>))}
  </select>
);

// ---- Badges ----
const COLORS = { green: 'bg-emerald-500/15 text-emerald-500', red: 'bg-red-500/15 text-red-500', yellow: 'bg-amber-500/15 text-amber-500', blue: 'bg-sky-500/15 text-sky-500', gray: 'bg-slate-500/15 text-ink-soft', purple: 'bg-violet-500/15 text-violet-500', indigo: 'bg-accent/15 text-accent' };
export const Badge = ({ color = 'gray', children, dot }) => <span className={`badge ${COLORS[color] || COLORS.gray}`}>{dot && <span className="w-1.5 h-1.5 rounded-full bg-current" />}{children}</span>;
export const STATUS_COLOR = { pending: 'yellow', acknowledged: 'blue', in_progress: 'indigo', bug_fixed: 'green', processed: 'green', added: 'green', unavailable: 'red' };
export const StatusBadge = ({ status }) => <Badge color={STATUS_COLOR[status] || 'gray'} dot>{STR.statuses[status] || status}</Badge>;

export const Spinner = ({ className = '' }) => <Loader2 size={18} className={`animate-spin ${className}`} aria-label={STR.loading} />;

// ---- Bascule de thème ----
export function ThemeToggle() {
  const [theme, setTheme] = useState(getTheme());
  useEffect(() => { applyTheme(theme); }, [theme]);
  const dark = theme === 'dark';
  return <button type="button" className="btn-icon" onClick={() => setTheme(dark ? 'light' : 'dark')} title={dark ? STR.themeLight : STR.themeDark} aria-label={dark ? STR.themeLight : STR.themeDark}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>;
}

// ---- Confirmation ----
export function useConfirm() {
  const [state, setState] = useState(null);
  const confirm = (message) => new Promise((resolve) => setState({ message, resolve }));
  const close = (v) => { state?.resolve(v); setState(null); };
  useEffect(() => { if (!state) return; const h = (e) => e.key === 'Escape' && close(false); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [state]);
  const dialog = state ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70" onMouseDown={(e) => e.target === e.currentTarget && close(false)} role="dialog" aria-modal="true">
      <div className="card w-full max-w-sm p-5 shadow-2xl">
        <p className="text-sm text-ink">{state.message}</p>
        <div className="flex justify-end gap-2 mt-4"><button className="btn-secondary" onClick={() => close(false)}>{STR.cancel}</button><button className="btn-danger" autoFocus onClick={() => close(true)}>{STR.delete}</button></div>
      </div>
    </div>) : null;
  return [confirm, dialog];
}

/** Logo + nom du panel (depuis /config) */
export function Brand({ config, size = 'md' }) {
  const box = size === 'lg' ? 'w-14 h-14 rounded-2xl text-2xl' : 'w-9 h-9 rounded-xl text-base';
  return <div className="flex items-center gap-3 min-w-0">
    {config?.logo_url ? <img src={config.logo_url} alt="" className={`${box} object-contain shrink-0`} /> : <div className={`${box} bg-accent text-white flex items-center justify-center font-bold shrink-0`} aria-hidden="true">▶</div>}
    <span className={`font-bold text-ink-strong truncate ${size === 'lg' ? 'text-2xl' : 'text-base'}`}>{config?.panel_name || 'NetCast'}</span>
  </div>;
}
