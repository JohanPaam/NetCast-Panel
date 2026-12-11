import { t, LANGS, getLang, setLang } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { get } from '../lib/api.js';

export default function Login() {
  const { login, panelName } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ username: '', password: '', totp: '' });
  const [needTotp, setNeedTotp] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // 3.14.1 — restauration de sauvegarde en cours : la connexion échoue tant qu'elle n'est pas finie ; on l'affiche au lieu de laisser deviner
  const [restore, setRestore] = useState(null);
  useEffect(() => {
    let stop = false; let seen = false; let timer = null;
    const tick = async () => {
      let tk = ''; try { tk = sessionStorage.getItem('restore_ticket') || ''; } catch {}
      try {
        const st = await (await fetch(`/api/setup/restore-progress${tk ? `?ticket=${encodeURIComponent(tk)}` : ''}`)).json();
        if (stop) return;
        if (st.running) { seen = true; setRestore({ running: true, step: st.step, last: (st.log || []).slice(-1)[0] }); }
        else { // terminée (vue en cours ici, ou ticket de cet onglet) : on l'annonce une fois ; sinon rien à suivre
          if (seen || st.state === 'done' || st.state === 'error') { setRestore({ running: false, error: st.state === 'error' ? st.error || 'erreur' : null }); try { sessionStorage.removeItem('restore_ticket'); } catch {} }
          return;
        }
      } catch {}
      timer = setTimeout(tick, 3000);
    };
    tick(); return () => { stop = true; clearTimeout(timer); };
  }, []);

  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = await login(f.username, f.password, f.totp || undefined);
      if (r.totp) { setNeedTotp(true); return; }
      // Première installation : mot de passe temporaire à changer et/ou assistant non terminé → /setup (superadmin)
      let me = null; try { me = await get('/auth/me'); } catch {}
      if (me && (me.must_change_password || me.setup_done === false)) {
        if (me.user?.role === 'superadmin') { nav('/setup'); return; }
        if (me.must_change_password) { nav('/profile'); return; }
      }
      nav('/');
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[radial-gradient(ellipse_at_top,rgba(99,102,241,.15),transparent_60%)]">
      <form onSubmit={submit} className="card w-full max-w-sm p-8 space-y-5">
        <div className="text-center">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-accent flex items-center justify-center text-white text-2xl font-bold shadow-lg shadow-accent/30">▶</div>
          <h1 className="mt-4 text-xl font-semibold">{panelName}</h1>
          <p className="text-sm text-slate-400">{t('Connexion à l\'administration')}</p>
        </div>
        {restore?.running && <div className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2" role="status"><b>{t('Restauration d\'une sauvegarde en cours')}</b>{restore.step ? ` (${restore.step})` : ''}. {t('La connexion sera possible à la fin, avec les identifiants de la sauvegarde.')}{restore.last && <div className="mt-1 font-mono text-xs opacity-80 break-words">{restore.last}</div>}</div>}
        {restore && !restore.running && <div className={`text-sm rounded-lg px-3 py-2 border ${restore.error ? 'text-red-400 bg-red-500/10 border-red-500/30' : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'}`} role="status">{restore.error ? `${t('La restauration a échoué')} : ${restore.error}` : t('Restauration terminée : connectez-vous avec les identifiants de la sauvegarde.')}</div>}
        {err && <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{err}</div>}
        {!needTotp ? (
          <>
            <div><label className="label">{t('Utilisateur')}</label><input className="input" autoFocus value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} required /></div>
            <div><label className="label">{t('Mot de passe')}</label><input className="input" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></div>
          </>
        ) : (
          <div>
            <label className="label flex items-center gap-1"><ShieldCheck size={14} />{t('Code 2FA')}</label>
            <input className="input text-center tracking-[.5em] font-mono text-lg" autoFocus inputMode="numeric" maxLength={6} value={f.totp} onChange={(e) => setF({ ...f, totp: e.target.value.replace(/\D/g, '') })} required />
          </div>
        )}
        <button className="btn-primary w-full justify-center" disabled={busy}><Lock size={16} />{busy ? t('Connexion…') : t('Se connecter')}</button>
        <div className="flex justify-center mt-3"><select value={getLang()} onChange={(e) => setLang(e.target.value)} className="input text-xs py-1 w-auto" aria-label={t('Langue')}>{LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}</select></div>
      </form>
    </div>
  );
}
