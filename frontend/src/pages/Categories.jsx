import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Tv, Film, Clapperboard } from 'lucide-react';
import { get, post, put, del } from '../lib/api.js';
import { Modal, Field, Input, Select, Badge, PageHeader, useToast, useConfirm, Tabs, Empty } from '../components/ui.jsx';

const TYPES = [{ value: 'live', label: t('Chaînes live'), icon: Tv }, { value: 'movie', label: t('Films'), icon: Film }, { value: 'series', label: t('Séries'), icon: Clapperboard }];

/** Modal réutilisable de création rapide (utilisé aussi depuis les formulaires stream / film / série) */
export function CategoryQuickAdd({ open, type, onClose, onCreated }) {
  const [name, setName] = useState(''); const toast = useToast();
  useEffect(() => { if (open) setName(''); }, [open]);
  const save = async () => {
    if (!name.trim()) return;
    try { const c = await post('/categories', { type, name: name.trim(), sort_order: 0 }); toast.success(t('Catégorie « {0} » créée', c.name)); onCreated(c); }
    catch (e) { toast.error(e); }
  };
  return <Modal open={open} onClose={onClose} title={t('Nouvelle catégorie')} size="sm" footer={<><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Créer')}</button></>}>
    <Field label={`Nom (${TYPES.find((t) => t.value === type)?.label || type})`}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder={t('Ex : Sport, Cinéma, Enfants…')} /></Field>
  </Modal>;
}

export default function Categories() {
  const [type, setType] = useState('live'); const [rows, setRows] = useState([]); const [edit, setEdit] = useState(null); const [counts, setCounts] = useState({});
  const toast = useToast(); const [confirm, confirmDialog] = useConfirm();
  const load = async () => {
    const r = await get(`/categories?limit=1000&f_type=${type}`); setRows(r.rows);
    // nombre d'éléments par catégorie
    const ep = type === 'live' ? '/streams' : type === 'movie' ? '/movies' : '/series';
    const all = await get(`${ep}?limit=1000`); const c = {}; for (const x of all.rows) c[x.category_id] = (c[x.category_id] || 0) + 1; setCounts(c);
  };
  useEffect(() => { load().catch((e) => toast.error(e)); }, [type]);
  const save = async () => {
    try { const b = { type, name: edit.name.trim(), sort_order: Number(edit.sort_order) || 0 }; if (edit.id) await put(`/categories/${edit.id}`, b); else await post('/categories', b); setEdit(null); load(); toast.success(t('Catégorie enregistrée')); }
    catch (e) { toast.error(e); }
  };
  const remove = async (r) => { if (await confirm(t('Supprimer « {0} » ? Les {1} élément(s) associés resteront sans catégorie.', r.name, counts[r.id] || 0))) { await del(`/categories/${r.id}`); load(); } };
  return <div>
    <PageHeader title={t('Catégories')} sub={t('Groupes affichés dans les applications (Smarters, TiviMate…) pour les chaînes, films et séries')}>
      <button className="btn-primary" onClick={() => setEdit({ name: '', sort_order: rows.length })}><Plus size={16} />{t('Nouvelle catégorie')}</button>
    </PageHeader>
    <Tabs value={type} onChange={setType} tabs={TYPES} />
    <div className="card overflow-x-auto">
      <table className="w-full text-sm"><thead><tr><th className="th w-16">{t('Ordre')}</th><th className="th">Nom</th><th className="th">{t('Éléments')}</th><th className="th text-right">{t('Actions')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="hover:bg-bg-3/60"><td className="td font-mono text-slate-400">{r.sort_order}</td><td className="td font-medium">{r.name}</td><td className="td"><Badge color={counts[r.id] ? 'blue' : 'gray'}>{counts[r.id] || 0}</Badge></td>
          <td className="td text-right whitespace-nowrap"><button className="btn-icon" onClick={() => setEdit(r)}><Pencil size={16} /></button><button className="btn-icon text-red-400" onClick={() => remove(r)}><Trash2 size={16} /></button></td></tr>)}</tbody></table>
      {!rows.length && <Empty text={t('Aucune catégorie — créez-en une, puis assignez-la depuis le formulaire du stream / film / série.')} />}
    </div>
    {confirmDialog}
    <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? t('Modifier la catégorie') : t('Nouvelle catégorie')} size="sm" footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>{t('Annuler')}</button><button className="btn-primary" onClick={save}>{t('Enregistrer')}</button></>}>
      {edit && <div className="space-y-3">
        <Field label={t('Type')}><Select value={type} onChange={(e) => setType(e.target.value)} options={TYPES} disabled={!!edit.id} /></Field>
        <Field label="Nom"><Input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && save()} /></Field>
        <Field label={t('Ordre d\'affichage')}><Input type="number" value={edit.sort_order} onChange={(e) => setEdit({ ...edit, sort_order: e.target.value })} /></Field>
      </div>}
    </Modal>
  </div>;
}
