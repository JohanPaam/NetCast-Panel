// Réinitialisation du mot de passe depuis le lien reçu par e-mail (/reset/<jeton>)
import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { Check, X, Eye, EyeOff, KeyRound } from 'lucide-react';
import { useClient } from '../App.jsx';
import { get, post, setToken } from '../lib/api.js';
import { Brand, Field, Input, ThemeToggle, Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';

const S = STR.forgot;
const RULES = [
  ['len', (p) => p.length >= 8], ['upper', (p) => /[A-Z]/.test(p)], ['lower', (p) => /[a-z]/.test(p)], ['digit', (p) => /\d/.test(p)],
  ['special', (p) => /[!@$*_.,:;-]/.test(p)], ['allowed', (p) => /^[A-Za-z0-9!@$*_.,:;-]*$/.test(p)],
];

export default function Reset() {
  const { token } = useParams(); const nav = useNavigate(); const toast = useToast();
  const { config, setMe, refreshMe } = useClient();
  const [info, setInfo] = useState(null); const [bad, setBad] = useState(false);
  const [p1, setP1] = useState(''); const [p2, setP2] = useState(''); const [show, setShow] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { get(`/reset/${encodeURIComponent(token)}`).then(setInfo).catch(() => setBad(true)); }, [token]);
  const checks = RULES.map(([k, f]) => [k, f(p1)]);
  const ok = checks.every(([, v]) => v) && p1 === p2;
  const submit = async (e) => {
    e.preventDefault(); if (busy || !ok) return; setErr(''); setBusy(true);
    try {
      const r = await post('/reset', { token, password: p1 });
      setToken(r.token); setMe(r.line); await refreshMe();
      toast.success(S.done);
      nav('/', { replace: true });
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };
  return (
    <div className="min-h-screen flex flex-col px-4 py-6" style={{ paddingTop: 'max(1.5rem, env(safe-area-inset-top))' }}>
      <div className="flex justify-end max-w-md w-full mx-auto"><ThemeToggle /></div>
      <main className="flex-1 flex items-center justify-center">
        <div className="w-full max-w-md">
          <div className="flex flex-col items-center text-center gap-3 mb-6"><Brand config={config} size="lg" /><p className="text-ink-soft text-sm">{STR.appTitle}</p></div>
          {bad ? <div className="card p-6 sm:p-8 space-y-4 text-center">
            <p className="text-sm text-red-400">{S.invalid}</p>
            <Link to="/login" className="btn-primary w-full">{S.back}</Link>
          </div> : !info ? <div className="flex justify-center py-10"><Spinner /></div> : <form className="card p-6 sm:p-8 space-y-4" onSubmit={submit} noValidate>
            <div><h1 className="text-xl font-bold text-ink-strong">{S.resetTitle}</h1><p className="text-sm text-ink-soft mt-1">{S.resetSub(info.username)}</p></div>
            <Field label={S.newPassword} htmlFor="reset-p1">
              <div className="relative"><Input id="reset-p1" type={show ? 'text' : 'password'} autoComplete="new-password" autoFocus className="pr-11" value={p1} onChange={(e) => setP1(e.target.value)} required />
                <button type="button" className="btn-icon absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setShow(!show)} aria-label={show ? 'Masquer' : 'Afficher'}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
            </Field>
            <ul className="text-xs grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1" aria-live="polite">
              {checks.map(([k, v]) => <li key={k} className={`flex items-center gap-1.5 ${v ? 'text-emerald-500' : 'text-ink-muted'}`}>{v ? <Check size={13} /> : <X size={13} />}{S.rules[k]}</li>)}
            </ul>
            <Field label={S.confirm} htmlFor="reset-p2"><Input id="reset-p2" type={show ? 'text' : 'password'} autoComplete="new-password" value={p2} onChange={(e) => setP2(e.target.value)} required /></Field>
            {p2 && p1 !== p2 && <p className="text-xs text-red-400">{S.mismatch}</p>}
            <p className="text-xs text-ink-muted">{S.hint}</p>
            {err && <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 text-red-400 text-sm px-3 py-2">{err}</div>}
            <button type="submit" className="btn-primary w-full" disabled={busy || !ok}>{busy ? <Spinner /> : <KeyRound size={17} />}{S.resetBtn}</button>
            <Link to="/login" className="block text-sm text-accent hover:underline w-full text-center">{S.back}</Link>
          </form>}
        </div>
      </main>
    </div>
  );
}
