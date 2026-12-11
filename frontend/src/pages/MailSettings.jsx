import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Send, RotateCcw, Save, Mail } from 'lucide-react';
import { get, put, post } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Field, Input, Toggle, Badge, PageHeader, Textarea, useToast, useConfirm, Spinner } from '../components/ui.jsx';

/** Variables utilisables dans le sujet et le corps du rappel (identiques à celles du panel, cf. System.jsx) */
const EXPIRY_VARS = [['{username}', 'identifiant de la line'], ['{exp_date}', 'date d\'expiration'], ['{days}', 'jours restants'], ['{panel}', 'nom du panel'], ['{email}', 'e-mail du client'], ['{max_connections}', 'connexions'], ['{contact}', 'adresse expéditeur (la vôtre)']];
const EMPTY = { smtp_host: '', smtp_port: 587, smtp_secure: false, smtp_user: '', smtp_password: '', smtp_from: '', smtp_from_name: '', expiry_mail_enabled: false, expiry_mail_days: [30, 7], expiry_mail_subject: '', expiry_mail_body: '', welcome_mail_subject: '', welcome_mail_body: '', reset_mail_subject: '', reset_mail_body: '' };
const RESET_VARS = [['{reset_url}', 'lien de réinitialisation'], ['{expires_min}', 'validité (minutes)'], ['{username}', 'identifiant'], ['{panel}', 'nom du panel'], ['{email}', 'e-mail du client'], ['{contact}', 'adresse expéditeur (la vôtre)']];
const WELCOME_VARS = [['{username}', 'identifiant'], ['{password}', 'mot de passe'], ['{server_url}', 'adresse du serveur'], ['{m3u_url}', 'lien M3U'], ['{epg_url}', 'lien EPG'], ['{client_url}', 'espace client'], ['{exp_date}', 'date d\'expiration'], ['{max_connections}', 'connexions'], ['{panel}', 'nom du panel'], ['{email}', 'e-mail du client'], ['{contact}', 'adresse expéditeur (la vôtre)']];

/**
 * Page « E-mails » d'un revendeur / sous-revendeur : SMTP propre + rappel d'expiration propre.
 * Sans hôte SMTP, la configuration du parent (sous-revendeur) ou du panel s'applique.
 */
export default function MailSettings() {
  const { user } = useAuth();
  const [f, setF] = useState(null); const [eff, setEff] = useState(null); const [hasPwd, setHasPwd] = useState(false);
  const [busy, setBusy] = useState(false); const [to, setTo] = useState(user?.email || ''); const [testBusy, setTestBusy] = useState(false); const [daysText, setDaysText] = useState('30, 7');
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();

  const load = async () => {
    try {
      const r = await get('/users/me/mail-settings');
      const { effective, has_password, ...rest } = r;
      setF({ ...EMPTY, ...rest, smtp_password: '' }); setEff(effective); setHasPwd(!!has_password);
      setDaysText((Array.isArray(rest.expiry_mail_days) && rest.expiry_mail_days.length ? rest.expiry_mail_days : [30, 7]).join(', '));
    } catch (e) { toast.error(e); }
  };
  useEffect(() => { load(); }, []);
  if (!f) return <div className="p-8 text-center"><Spinner /></div>;

  const s = (k) => (e) => setF({ ...f, [k]: e?.target ? (e.target.type === 'number' ? Number(e.target.value) : e.target.value) : e });
  const parseDays = () => [...new Set(daysText.split(/[\s,;]+/).map(Number).filter((n) => n > 0))].sort((a, b) => b - a);
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, expiry_mail_days: parseDays() };
      if (!body.smtp_password) delete body.smtp_password; // vide = conservé
      await put('/users/me/mail-settings', body);
      toast.success(t('Réglages e-mail enregistrés'));
      await load();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const reset = async () => {
    if (!(await confirm(t('Effacer votre configuration SMTP et votre gabarit ? La configuration du panel (ou de votre revendeur) sera utilisée.')))) return;
    setBusy(true);
    try { await put('/users/me/mail-settings', { reset: true }); toast.success(t('Configuration du panel utilisée')); await load(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const sendTest = async () => {
    setTestBusy(true);
    try { const r = await post('/users/me/mail-settings/test', { to }); toast.success(t('E-mail de test envoyé à {0} ({1})', to, r.accepted?.join(', ') || 'OK')); }
    catch (e) { toast.error(e); } finally { setTestBusy(false); }
  };
  const insert = (v) => setF({ ...f, expiry_mail_body: (f.expiry_mail_body || '') + v });
  const hasOwn = !!f.smtp_host;
  const effLabel = eff?.source === 'reseller' ? t('Votre propre SMTP') : eff?.source === 'parent' ? t('SMTP de votre revendeur ({0})', eff.owner_name || '') : t('SMTP du panel');

  return (
    <div>
      <PageHeader title={t('E-mails & intégrations')} sub={t('Votre serveur d\'envoi et vos e-mails, utilisés pour les lines dont vous êtes propriétaire')}>
        <button className="btn-secondary" disabled={busy} onClick={reset} title={t('Vide tout : la configuration du panel s\'applique')}><RotateCcw size={16} />{t('Utiliser la configuration du panel')}</button>
        <button className="btn-primary" disabled={busy} onClick={save}><Save size={16} />{t('Enregistrer')}</button>
      </PageHeader>
      {confirmDialog}

      <div className="card p-4 text-sm flex flex-wrap items-center gap-3">
        <Mail size={18} className="text-slate-400" />
        <div><div className="font-medium">{t('Configuration effective :')} <Badge color={eff?.source === 'reseller' ? 'green' : 'gray'}>{effLabel}</Badge></div>
          <div className="text-xs text-slate-500">{eff?.smtp_host ? `${eff.smtp_host} · ${eff.smtp_from || '—'}` : t('Aucun SMTP disponible : les e-mails ne peuvent pas partir')}{eff?.expiry_mail_enabled ? ` · ${t('rappels automatiques : {0} j', (eff.expiry_mail_days || []).join(', '))}` : ` · ${t('rappels automatiques désactivés')}`}</div></div>
      </div>

      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <div className="card p-4 space-y-3 text-sm">
          <h3 className="font-medium">{t('Serveur SMTP')}</h3>
          <p className="text-xs text-slate-500">{t('Laissez l\'hôte vide pour utiliser la configuration du panel (ou celle de votre revendeur si vous êtes sous-revendeur). Gmail : activez la validation en 2 étapes et créez un « mot de passe d\'application ».')}</p>
          <div className="grid sm:grid-cols-3 gap-3">
            <Field label={t('Hôte')} className="sm:col-span-2"><Input value={f.smtp_host || ''} onChange={s('smtp_host')} placeholder="smtp.exemple.com" /></Field>
            <Field label={t('Port')}><Input type="number" value={f.smtp_port || 587} onChange={s('smtp_port')} /></Field>
          </div>
          <Toggle checked={f.smtp_secure === true} onChange={(v) => setF({ ...f, smtp_secure: v })} label={t('Connexion sécurisée (SSL/TLS, port 465)')} />
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={t('Utilisateur')}><Input value={f.smtp_user || ''} onChange={s('smtp_user')} autoComplete="off" /></Field>
            <Field label={t('Mot de passe')} hint={hasPwd ? t('Un mot de passe est enregistré : laissez vide pour le conserver') : ''}><Input type="password" value={f.smtp_password || ''} onChange={s('smtp_password')} autoComplete="new-password" placeholder={hasPwd ? '••••••••' : ''} /></Field>
            <Field label={t('Adresse expéditeur')}><Input type="email" value={f.smtp_from || ''} onChange={s('smtp_from')} placeholder="contact@exemple.com" /></Field>
            <Field label={t('Nom d\'expéditeur')}><Input value={f.smtp_from_name || ''} onChange={s('smtp_from_name')} placeholder={t('Mon service IPTV')} /></Field>
          </div>
          <div className="border-t border-line pt-3">
            <div className="label">{t('Envoyer un test avec cette configuration')}</div>
            <p className="text-xs text-slate-500 mb-2">{t('Enregistrez d\'abord, puis envoyez un e-mail de test.')}</p>
            <div className="flex flex-wrap gap-2"><Input className="!w-64" type="email" placeholder="destinataire@exemple.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-secondary" disabled={testBusy || !to || !hasOwn} title={!hasOwn ? t('Renseignez et enregistrez un hôte SMTP') : ''} onClick={sendTest}><Send size={15} />{testBusy ? t('Envoi…') : t('Envoyer un test à {0}', to || '…')}</button></div>
          </div>
        </div>

        <div className="card p-4 space-y-3 text-sm">
          <div className="flex items-center justify-between flex-wrap gap-2"><h3 className="font-medium">{t('Rappel d\'expiration')}</h3><Toggle checked={f.expiry_mail_enabled === true} onChange={(v) => setF({ ...f, expiry_mail_enabled: v })} label={t('Rappels automatiques activés')} /></div>
          <p className="text-xs text-slate-500">{t('Avec vos propres seuils, un e-mail est envoyé automatiquement à vos lines actives qui ont une adresse quand leur expiration approche (vérification toutes les 6 h, un seul envoi par seuil et par line). Sujet et corps vides = ceux du panel. Le bouton « Envoyer le rappel d\'expiration » de la page Lines utilise aussi ce gabarit et ce SMTP.')}</p>
          <Field label={t('Seuils (jours avant expiration)')}><Input className="!w-40" value={daysText} onChange={(e) => setDaysText(e.target.value)} placeholder="30, 7" /></Field>
          <Field label={t('Sujet')}><Input value={f.expiry_mail_subject || ''} onChange={s('expiry_mail_subject')} placeholder={t('Votre abonnement {panel} expire dans {days} jours')} /></Field>
          <Field label={t('Corps (HTML simple autorisé : <p>, <b>, <br>, <a>)')} hint={t('Cliquez sur une variable pour l\'insérer')}><Textarea rows={10} className="!font-sans !text-sm" value={f.expiry_mail_body || ''} onChange={s('expiry_mail_body')} placeholder={t('<p>Bonjour,</p><p>Votre abonnement <b>{username}</b> expire le <b>{exp_date}</b> ({days} jour(s)). Contactez-nous : {contact}</p>')} /></Field>
          <div className="flex flex-wrap gap-1.5">{EXPIRY_VARS.map(([v, l]) => <button key={v} type="button" className="badge bg-bg-4 hover:bg-bg-3 text-slate-200 cursor-pointer" title={t(l)} onClick={() => insert(v)}>{v}</button>)}</div>
        </div>
      </div>

      <WelcomeMailCard f={f} setF={setF} />
      <TemplateCard f={f} setF={setF} kind="reset" title={t('E-mail « mot de passe oublié » (espace client)')} desc={t('Envoyé quand un de vos clients clique « Mot de passe oublié ? » sur l\'espace client. Le lien {reset_url} est valable 60 minutes. Sujet et corps vides = gabarit du panel. Pensez à « Enregistrer » en haut de page.')} vars={RESET_VARS} />
    </div>
  );
}

/** E-mail de création de compte propre au revendeur (sujet / corps vides = gabarit du panel), aperçu en direct + test */
function WelcomeMailCard({ f, setF }) {
  const [prev, setPrev] = useState(null); const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => { const tm = setTimeout(() => post('/mail/welcome-preview', { subject: f.welcome_mail_subject || '', body: f.welcome_mail_body || '' }).then(setPrev).catch(() => {}), 400); return () => clearTimeout(tm); }, [f.welcome_mail_subject, f.welcome_mail_body]);
  const insert = (v) => setF({ ...f, welcome_mail_body: (f.welcome_mail_body || '') + v });
  const sendTest = async () => { setBusy(true); try { await post('/mail/welcome-test', { to }); toast.success(t('Test envoyé à {0} (avec le gabarit enregistré)', to)); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="card p-4 space-y-3 text-sm mt-4">
    <h3 className="font-medium">{t('E-mail de création de compte')}</h3>
    <p className="text-xs text-slate-500">{t('Proposé (case à cocher) quand vous créez une line, et renvoyable depuis la fiche de la line : identifiants, lien M3U, espace client… Sujet et corps vides = gabarit du panel. Pensez à « Enregistrer » en haut de page.')}</p>
    <div className="grid lg:grid-cols-2 gap-4">
      <div className="space-y-3">
        <Field label={t('Sujet')}><Input value={f.welcome_mail_subject || ''} onChange={(e) => setF({ ...f, welcome_mail_subject: e.target.value })} placeholder={prev?.subject || t('Bienvenue sur {panel} — vos identifiants')} /></Field>
        <Field label={t('Corps (HTML simple autorisé : <p>, <b>, <br>, <a>)')} hint={t('Cliquez sur une variable pour l\'insérer')}><Textarea rows={12} className="!font-sans !text-sm" value={f.welcome_mail_body || ''} onChange={(e) => setF({ ...f, welcome_mail_body: e.target.value })} placeholder={t('Vide = gabarit du panel (voir l\'aperçu)')} /></Field>
        <div className="flex flex-wrap gap-1.5">{WELCOME_VARS.map(([v, l]) => <button key={v} type="button" className="badge bg-bg-4 hover:bg-bg-3 text-slate-200 cursor-pointer" title={t(l)} onClick={() => insert(v)}>{v}</button>)}</div>
        <div className="flex flex-wrap items-center gap-2"><Input className="!w-56" type="email" placeholder="test@exemple.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-secondary btn-sm" disabled={busy || !to} onClick={sendTest}><Send size={14} />{t('Envoyer un test')}</button></div>
      </div>
      <div><div className="label">{t('Aperçu')}{prev?.subject ? ` — ${prev.subject}` : ''}</div><div className="rounded-lg overflow-hidden border border-line bg-white" style={{ height: 420 }}>{prev?.html ? <iframe title={t('aperçu')} srcDoc={prev.html} className="w-full h-full" /> : <div className="p-4 text-slate-500 text-xs">{t('Aperçu…')}</div>}</div></div>
    </div>
  </div>;
}

/** Carte gabarit générique (kind = welcome | reset) : sujet / corps propres au revendeur, aperçu en direct, test */
function TemplateCard({ f, setF, kind, title, desc, vars }) {
  const [prev, setPrev] = useState(null); const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const kS = `${kind}_mail_subject`, kB = `${kind}_mail_body`;
  useEffect(() => { const tm = setTimeout(() => post(`/mail/${kind}-preview`, { subject: f[kS] || '', body: f[kB] || '' }).then(setPrev).catch(() => {}), 400); return () => clearTimeout(tm); }, [f[kS], f[kB], kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const insert = (v) => setF({ ...f, [kB]: (f[kB] || '') + v });
  const sendTest = async () => { setBusy(true); try { await post(`/mail/${kind}-test`, { to }); toast.success(t('Test envoyé à {0} (avec le gabarit enregistré)', to)); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="card p-4 space-y-3 text-sm mt-4">
    <h3 className="font-medium">{title}</h3>
    <p className="text-xs text-slate-500">{desc}</p>
    <div className="grid lg:grid-cols-2 gap-4">
      <div className="space-y-3">
        <Field label={t('Sujet')}><Input value={f[kS] || ''} onChange={(e) => setF({ ...f, [kS]: e.target.value })} placeholder={prev?.subject || ''} /></Field>
        <Field label={t('Corps (HTML simple autorisé : <p>, <b>, <br>, <a>)')} hint={t('Cliquez sur une variable pour l\'insérer')}><Textarea rows={10} className="!font-sans !text-sm" value={f[kB] || ''} onChange={(e) => setF({ ...f, [kB]: e.target.value })} placeholder={t('Vide = gabarit du panel (voir l\'aperçu)')} /></Field>
        <div className="flex flex-wrap gap-1.5">{vars.map(([v, l]) => <button key={v} type="button" className="badge bg-bg-4 hover:bg-bg-3 text-slate-200 cursor-pointer" title={t(l)} onClick={() => insert(v)}>{v}</button>)}</div>
        <div className="flex flex-wrap items-center gap-2"><Input className="!w-56" type="email" placeholder="test@exemple.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn-secondary btn-sm" disabled={busy || !to} onClick={sendTest}><Send size={14} />{t('Envoyer un test')}</button></div>
      </div>
      <div><div className="label">{t('Aperçu')}{prev?.subject ? ` — ${prev.subject}` : ''}</div><div className="rounded-lg overflow-hidden border border-line bg-white" style={{ height: 380 }}>{prev?.html ? <iframe title={t('aperçu')} srcDoc={prev.html} className="w-full h-full" /> : <div className="p-4 text-slate-500 text-xs">{t('Aperçu…')}</div>}</div></div>
    </div>
  </div>;
}

