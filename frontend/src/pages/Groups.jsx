// Groups & Permissions (3.2) : droits communs à plusieurs utilisateurs. Priorité : surcharge de l'utilisateur > groupe > défaut du rôle.
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, UsersRound } from 'lucide-react';
import { get, post, put, del } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Modal, Field, Input, Badge, PageHeader, useToast, useConfirm, Empty } from '../components/ui.jsx';
import { PermissionsSection } from './Users.jsx';

export default function Groups() {
  const { hasRole } = useAuth(); const sa = hasRole('superadmin');
  const [rows, setRows] = useState([]); const [edit, setEdit] = useState(null);
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = () => get('/users/groups').then(setRows).catch((e) => toast.error(e));
  useEffect(() => { load(); }, []);
  const granted = (g) => Object.values(g.permissions || {}).filter(Boolean).length;
  const save = async () => { try { const b = { name: edit.name, description: edit.description, permissions: edit.permissions }; if (edit.id) await put(`/users/groups/${edit.id}`, b); else await post('/users/groups', b); setEdit(null); load(); toast.success(t('Groupe enregistré')); } catch (e) { toast.error(e); } };
  const remove = async (g) => { if (await confirm(t('Supprimer le groupe « {0} » ?\n\nSes {1} membre(s) reviennent aux droits par défaut de leur rôle.', g.name, g.members))) { try { await del(`/users/groups/${g.id}`); load(); } catch (e) { toast.error(e); } } };
  // dans un groupe, seules les cases cochées sont accordées : on ne garde que les « true » pour l'éditeur
  const open = (g) => setEdit(g ? { ...g, permissions: Object.fromEntries(Object.entries(g.permissions || {}).filter(([, v]) => typeof v === 'boolean')) } : { name: '', description: '', permissions: {} });

  return <div>
    <PageHeader title={t('Groups & Permissions')} sub={t('Un groupe donne les mêmes droits à plusieurs utilisateurs. Les droits du groupe remplacent ceux du rôle ; un réglage fait sur la fiche d\'un utilisateur reste prioritaire.')}>
      {sa && <button className="btn-primary" onClick={() => open(null)}><Plus size={16} />{t('Nouveau groupe')}</button>}
    </PageHeader>
    <div className="card overflow-x-auto">
      <table className="w-full text-sm"><thead><tr><th className="th">{t('Groupe')}</th><th className="th">{t('Description')}</th><th className="th">{t('Droits accordés')}</th><th className="th">{t('Membres')}</th><th className="th text-right">{t('Actions')}</th></tr></thead>
        <tbody>{rows.map((g) => <tr key={g.id} className="hover:bg-bg-3/60">
          <td className="td font-medium"><span className="inline-flex items-center gap-2"><UsersRound size={15} className="text-accent" />{g.name}</span></td>
          <td className="td text-slate-400">{g.description || '—'}</td>
          <td className="td"><Badge color="blue">{granted(g)} / {Object.keys(g.permissions || {}).length}</Badge></td>
          <td className="td">{g.members}</td>
          <td className="td text-right whitespace-nowrap">{sa && <><button className="btn-icon" aria-label={t('Modifier')} onClick={() => open(g)}><Pencil size={16} /></button><button className="btn-icon text-red-400" aria-label={t('Supprimer')} onClick={() => remove(g)}><Trash2 size={16} /></button></>}</td>
        </tr>)}</tbody></table>
      {!rows.length && <Empty text={t('Aucun groupe. Créez-en un, puis choisissez-le dans la fiche d\'un utilisateur.')} />}
    </div>
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} size="lg" title={edit?.id ? t('Groupe {0}', edit.name) : t('Nouveau groupe')} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('Nom')}><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={t('Support, Gestion VOD…')} /></Field>
        <Field label={t('Description')}><Input value={edit.description || ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
        <PermissionsSection edit={edit} setEdit={setEdit} group />
      </div>}
    </Modal>
  </div>;
}
