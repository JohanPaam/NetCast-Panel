// Connexion avec les identifiants de la line
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { LogIn, Eye, EyeOff } from 'lucide-react';
import { useClient } from '../App.jsx';
import { post } from '../lib/api.js';
import { Brand, Field, Input, ThemeToggle, Spinner } from '../components/ui.jsx';
import { STR } from '../strings.js';

export default function Login() {
  const { config, me, loading, login } = useClient();
  const nav = useNavigate();
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [show, setShow] = useState(false);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false); const [fLogin, setFLogin] = useState(''); const [fSent, setFSent] = useState(false); const [fBusy, setFBusy] = useState(false); const [fErr, setFErr] = useState('');
  if (loading) return <div className="min-h-screen flex items-center justify-center"><Spinner /></div>;
  if (me) return <Navigate to="/" replace />;
  const submit = async (e) => {
    e.preventDefault(); if (busy) return; setErr(''); setBusy(true);
    try { await login(u.trim(), p); nav('/', { replace: true }); }
    catch (ex) { setErr(ex.status === 401 ? STR.loginFailed : ex.message); }
    finally { setBusy(false); }
  };
  const disabled = config && config.portal_enabled === false;
  return (
    <div className="min-h-screen flex flex-col px-4 py-6" style={{ paddingTop: 'max(1.5rem, env(safe-area-inset-top))' }}>
      <div className="flex justify-end max-w-md w-full mx-auto"><ThemeToggle /></div>
      <main className="flex-1 flex items-center justify-center">
        <div className="w-full max-w-md">
          <div className="flex flex-col items-center text-center gap-3 mb-6"><Brand config={config} size="lg" /><p className="text-ink-soft text-sm">{STR.appTitle}</p></div>
          {forgot ? <form className="card p-6 sm:p-8 space-y-4" onSubmit={async (e) => { e.preventDefault(); if (fBusy) return; setFErr(''); setFBusy(true); try { await post('/forgot', { login: fLogin.trim() }); setFSent(true); } catch (ex) { setFErr(ex.message); } finally { setFBusy(false); } }} noValidate>
            <div><h1 className="text-xl font-bold text-ink-strong">{STR.forgot.title}</h1><p className="text-sm text-ink-soft mt-1">{STR.forgot.sub}</p></div>
            {fSent ? <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-500 text-sm px-3 py-2">{STR.forgot.sent}</div> : <>
              <Field label={STR.forgot.field} htmlFor="forgot-login"><Input id="forgot-login" autoFocus autoCapitalize="none" autoComplete="username" value={fLogin} onChange={(e) => setFLogin(e.target.value)} required /></Field>
              {fErr && <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 text-red-400 text-sm px-3 py-2">{fErr}</div>}
              <button type="submit" className="btn-primary w-full" disabled={fBusy || !fLogin.trim()}>{fBusy ? <Spinner /> : null}{STR.forgot.btn}</button>
            </>}
            <button type="button" className="text-sm text-accent hover:underline w-full text-center" onClick={() => { setForgot(false); setFSent(false); setFErr(''); }}>{STR.forgot.back}</button>
          </form>
          : <form className="card p-6 sm:p-8 space-y-4" onSubmit={submit} noValidate>
            <div><h1 className="text-xl font-bold text-ink-strong">{STR.loginTitle}</h1><p className="text-sm text-ink-soft mt-1">{STR.loginSub}</p></div>
            {disabled && <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-500 text-sm px-3 py-2">{STR.portalDisabled}</div>}
            <Field label={STR.username} htmlFor="login-user"><Input id="login-user" autoComplete="username" autoCapitalize="none" autoFocus value={u} onChange={(e) => setU(e.target.value)} required /></Field>
            <Field label={STR.password} htmlFor="login-pass">
              <div className="relative"><Input id="login-pass" type={show ? 'text' : 'password'} autoComplete="current-password" className="pr-11" value={p} onChange={(e) => setP(e.target.value)} required />
                <button type="button" className="btn-icon absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setShow(!show)} aria-label={show ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
            </Field>
            {err && <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 text-red-400 text-sm px-3 py-2">{err}</div>}
            <button type="submit" className="btn-primary w-full" disabled={busy || !u || !p}>{busy ? <Spinner /> : <LogIn size={17} />}{busy ? STR.loginBusy : STR.loginBtn}</button>
            <button type="button" className="text-sm text-accent hover:underline w-full text-center" onClick={() => setForgot(true)}>{STR.forgot.link}</button>
          </form>}
          {config?.contact_email && <p className="text-center text-xs text-ink-muted mt-6">{STR.contactUs} <a className="text-accent hover:underline" href={`mailto:${config.contact_email}`}>{config.contact_email}</a></p>}
        </div>
      </main>
    </div>
  );
}
