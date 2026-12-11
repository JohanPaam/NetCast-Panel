// Access Codes (3.3) : adresses d'entrée supplémentaires du panel, réservées aux admins ou aux revendeurs.
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2, Save, Dices } from 'lucide-react';
import { get, put } from '../lib/api.js';
import { Input, Select, Toggle, PageHeader, Copyable, Empty, Spinner, useToast } from '../components/ui.jsx';

const SCOPES = [{ value: 'all', label: 'Tous les comptes' }, { value: 'admin', label: 'Admins seulement' }, { value: 'reseller', label: 'Revendeurs seulement' }];
const gen = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; const r = crypto.getRandomValues(new Uint8Array(12)); return [...r].map((x) => a[x % a.length]).join('') + '7'; };

export default function AccessCodes() {
  const [d, setD] = useState(null); const [codes, setCodes] = useState([]); const [dirty, setDirty] = useState(false);
  const toast = useToast();
  const load = () => get('/security/access-codes').then((r) => { setD(r); setCodes(r.codes || []); setDirty(false); }).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []);
  const upd = (i, patch) => { setCodes((l) => l.map((c, j) => (j === i ? { ...c, ...patch } : c))); setDirty(true); };
  const save = async () => { try { await put('/security/access-codes', { codes }); toast.success(t('Codes d\'accès enregistrés')); load(); } catch (e) { toast.error(e); } };
  if (!d) return <div className="flex justify-center py-16"><Spinner /></div>;
  const url = (c) => `${d.base}/${c}/`;

  return <div>
    <PageHeader title={t('Access Codes')} sub={t('Adresses d\'entrée du panel. Sans le bon code dans l\'adresse, le panel répond « introuvable ».')}>
      {d.main && <button className="btn-secondary" onClick={() => { setCodes((l) => [...l, { code: gen(), label: '', scope: 'reseller', enabled: true }]); setDirty(true); }}><Plus size={16} />{t('Ajouter un code')}</button>}
      {d.main && <button className="btn-primary" disabled={!dirty} onClick={save}><Save size={16} />{t('Enregistrer')}</button>}
    </PageHeader>
    <div className="card p-4 mb-4">
      <div className="text-sm font-medium mb-1">{t('Code principal')}</div>
      {d.main ? <><div className="max-w-xl"><Copyable value={url(d.main)} /></div><p className="text-xs text-slate-500 mt-2">{t('Ouvert à tous les comptes. Il se change dans')} <Link to="/settings" className="text-accent hover:underline">{t('Paramètres → Général & accès')}</Link>.</p></>
        : <p className="text-sm text-amber-400">{t('Aucun code principal : le panel est accessible sans code. Définissez d\'abord le code principal dans')} <Link to="/settings" className="text-accent hover:underline">{t('Paramètres → Général & accès')}</Link> {t('— les codes supplémentaires ne fonctionnent qu\'avec lui (un administrateur garde ainsi toujours une entrée).')}</p>}
    </div>
    {d.main && <div className="card overflow-x-auto">
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Code')}</th><th className="th">{t('Libellé')}</th><th className="th">{t('Qui peut se connecter')}</th><th className="th">{t('Adresse')}</th><th className="th">{t('Actif')}</th><th className="th"></th></tr></thead>
        <tbody>{codes.map((c, i) => <tr key={i}>
          <td className="td"><div className="flex gap-1"><Input className="!w-48 font-mono" value={c.code} onChange={(e) => upd(i, { code: e.target.value.trim() })} aria-label={t('Code')} /><button className="btn-icon" title={t('Générer un code')} aria-label={t('Générer un code')} onClick={() => upd(i, { code: gen() })}><Dices size={15} /></button></div></td>
          <td className="td"><Input className="!w-44" value={c.label || ''} onChange={(e) => upd(i, { label: e.target.value })} placeholder={t('Revendeurs, support…')} aria-label={t('Libellé')} /></td>
          <td className="td"><Select className="!w-52" value={c.scope || 'all'} onChange={(e) => upd(i, { scope: e.target.value })} options={SCOPES.map((s) => ({ value: s.value, label: t(s.label) }))} aria-label={t('Qui peut se connecter')} /></td>
          <td className="td"><div className="max-w-xs"><Copyable value={url(c.code)} /></div></td>
          <td className="td"><Toggle checked={c.enabled !== false} onChange={(v) => upd(i, { enabled: v })} /></td>
          <td className="td text-right"><button className="btn-icon text-red-400" aria-label={t('Supprimer')} onClick={() => { setCodes((l) => l.filter((_, j) => j !== i)); setDirty(true); }}><Trash2 size={15} /></button></td>
        </tr>)}</tbody></table>
      {!codes.length && <Empty text={t('Aucun code supplémentaire. Exemple : un code « Revendeurs seulement » à donner à vos revendeurs, pour garder le code principal pour vous.')} />}
      <p className="text-xs text-slate-500 p-3 border-t border-line">{t('Un code : 6 à 64 caractères (lettres, chiffres, - ou _) dont au moins un chiffre. Un compte qui n\'a pas le droit d\'utiliser un code est refusé comme avec un mauvais mot de passe.')}</p>
    </div>}
  </div>;
}
