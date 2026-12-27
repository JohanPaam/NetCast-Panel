// Navigateur de fichiers des serveurs du panel (main = disque local, edge = SSH) — modale réutilisable.
//   <FileBrowser open serverId path mode="file"|"dir" multiple onClose onSelect={(payload) => …} />
//   mode "dir"  : onSelect({ server_id, path })
//   mode "file" : onSelect({ server_id, path (dossier courant), files: [{ path, name, size }] })
import { t } from '../lib/i18n.js';
import { useEffect, useState } from 'react';
import { Folder, FileVideo, ArrowUp, RefreshCw, Check, CheckSquare, Square, ChevronRight, Server } from 'lucide-react';
import { get, fmtBytes } from '../lib/api.js';
import { Modal, Select, Empty, Spinner } from '../components/ui.jsx';

// browseUrl (3.23.0) : la liste vient de cette route et de nulle part ailleurs — pas de choix de serveur, pas de saisie de chemin, pas de navigation.
export default function FileBrowser({ open, serverId, path: initialPath, mode = 'file', multiple = false, title, onClose, onSelect, browseUrl = null, hint = null }) {
  const [servers, setServers] = useState([]); const [sid, setSid] = useState(serverId || ''); const [dir, setDir] = useState(null); const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false); const [sel, setSel] = useState(new Set()); const [sort, setSort] = useState('name'); const [pathInput, setPathInput] = useState('');
  useEffect(() => { if (!open) return; if (browseUrl) { setSid('1'); setSel(new Set()); return; } get('/servers?limit=100').then((r) => { const rows = r.rows || r; setServers(rows); setSid((s) => s || serverId || rows.find((x) => x.type === 'main')?.id || rows[0]?.id || ''); }).catch(() => {}); setSel(new Set()); }, [open]);
  useEffect(() => { if (open && serverId) setSid(serverId); }, [open, serverId]);
  const load = async (p) => {
    if (!sid) return;
    setLoading(true); setErr(''); setSel(new Set());
    try { const d = await get(browseUrl || `/vod-folders/browse?server_id=${sid}&path=${encodeURIComponent(p || '/')}`); setDir(d); setPathInput(d.path); } catch (e) { setErr(e.message || String(e)); setDir((d) => d || { path: p || '/', parent: null, entries: [] }); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (open && sid) load(initialPath || '/'); }, [open, sid]);
  if (!open) return null;
  const files = (dir?.entries || []).filter((e) => e.type === 'file'); const dirs = (dir?.entries || []).filter((e) => e.type === 'dir');
  const sorted = (list) => [...list].sort((a, b) => sort === 'size' ? (b.size || 0) - (a.size || 0) : sort === 'mtime' ? new Date(b.mtime) - new Date(a.mtime) : a.name.localeCompare(b.name, 'fr', { numeric: true }));
  const crumbs = dir ? dir.path.split('/').filter(Boolean) : [];
  const join = (base, name) => (base === '/' ? '' : base) + '/' + name;
  const toggle = (name) => setSel((s) => { const n = new Set(multiple ? s : []); n.has(name) ? n.delete(name) : n.add(name); return n; });
  const allSelected = files.length > 0 && sel.size === files.length;
  const confirm = () => {
    if (mode === 'dir') { onSelect?.({ server_id: Number(sid), path: dir.path }); return; }
    const chosen = files.filter((f) => sel.has(f.name)).map((f) => ({ path: join(dir.path, f.name), name: f.name, size: f.size }));
    if (!chosen.length) return;
    onSelect?.({ server_id: Number(sid), path: dir.path, files: chosen });
  };
  const srvOpts = servers.map((s) => ({ value: s.id, label: `${s.name || 'serveur #' + s.id}${s.type === 'main' ? ' (main)' : ' (edge)'}` }));
  return <Modal open={open} onClose={onClose} size="lg" title={title || (mode === 'dir' ? t('Choisir un dossier') : multiple ? t('Choisir des fichiers') : t('Choisir un fichier'))}
    footer={<><span className="flex-1 text-xs text-slate-500 truncate">{mode === 'dir' ? dir?.path : sel.size ? `${sel.size} fichier(s) · ${fmtBytes(files.filter((f) => sel.has(f.name)).reduce((a, f) => a + (f.size || 0), 0))}` : ''}</span><button className="btn-secondary" onClick={onClose}>{t('Annuler')}</button><button className="btn-primary" disabled={!dir || (mode === 'file' && !sel.size)} onClick={confirm}><Check size={15} />{mode === 'dir' ? t('Choisir ce dossier') : t('Sélectionner{0}', sel.size > 1 ? ` (${sel.size})` : '')}</button></>}>
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        {browseUrl ? <div className="flex-1 min-w-0 font-mono text-xs text-slate-400 truncate">{dir?.path}</div> : <div className="flex items-center gap-1 min-w-0 flex-1"><Server size={15} className="text-slate-400 shrink-0" /><Select className="!w-auto flex-1 min-w-[140px]" value={sid} onChange={(e) => setSid(e.target.value)} options={srvOpts} /></div>}
        <Select className="!w-32" value={sort} onChange={(e) => setSort(e.target.value)} options={[{ value: 'name', label: t('Tri : nom') }, { value: 'size', label: t('Tri : taille') }, { value: 'mtime', label: t('Tri : date') }]} />
        <button className="btn-icon" title={t('Actualiser')} onClick={() => load(dir?.path)}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /></button>
      </div>
      {!browseUrl && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); load(pathInput); }}><input className="input font-mono text-xs flex-1 min-w-0" value={pathInput} onChange={(e) => setPathInput(e.target.value)} placeholder="/media/films" /><button type="submit" className="btn-secondary !px-3">{t('Aller')}</button></form>}
      <div className={browseUrl ? 'hidden' : 'flex items-center gap-1 text-xs flex-wrap'}>
        <button className="btn-icon !p-1" disabled={!dir?.parent} title={t('Dossier parent')} onClick={() => load(dir.parent)}><ArrowUp size={14} /></button>
        <button className="hover:underline text-slate-300" onClick={() => load('/')}>/</button>
        {crumbs.map((c, i) => <span key={i} className="flex items-center gap-1 min-w-0"><ChevronRight size={12} className="text-slate-500" /><button className="hover:underline truncate max-w-[160px]" onClick={() => load('/' + crumbs.slice(0, i + 1).join('/'))}>{c}</button></span>)}
      </div>
      {err && <div className="text-sm text-red-400 bg-red-500/10 rounded-lg p-2">{err}</div>}
      <div className="border border-line rounded-lg overflow-hidden max-h-[50vh] overflow-y-auto">
        {mode === 'file' && multiple && files.length > 0 && <button className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-300 bg-bg-3 border-b border-line hover:bg-bg-4" onClick={() => setSel(allSelected ? new Set() : new Set(files.map((f) => f.name)))}>{allSelected ? <CheckSquare size={14} /> : <Square size={14} />}{t('Tout sélectionner (')}{files.length} {browseUrl ? t('fichier(s))') : t('fichier(s) vidéo du dossier)')}</button>}
        {loading && !dir?.entries?.length ? <div className="p-6 flex justify-center"><Spinner /></div> : <ul className="divide-y divide-line text-sm">
          {sorted(dirs).map((d) => <li key={'d' + d.name}><button className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-bg-3 min-w-0" onDoubleClick={() => load(join(dir.path, d.name))} onClick={() => load(join(dir.path, d.name))}><Folder size={16} className="text-amber-400 shrink-0" /><span className="truncate flex-1">{d.name}</span><ChevronRight size={14} className="text-slate-500 shrink-0" /></button></li>)}
          {mode === 'file' && sorted(files).map((f) => <li key={'f' + f.name}><label className={`flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-bg-3 min-w-0 ${sel.has(f.name) ? 'bg-accent/10' : ''}`}><input type={multiple ? 'checkbox' : 'radio'} className="accent-indigo-500 shrink-0" checked={sel.has(f.name)} onChange={() => toggle(f.name)} /><FileVideo size={16} className="text-sky-400 shrink-0" /><span className="truncate flex-1" title={f.name}>{f.name}</span><span className="text-xs text-slate-500 font-mono shrink-0">{fmtBytes(f.size)}</span></label></li>)}
          {!loading && !dirs.length && (mode === 'dir' || !files.length) && <li><Empty text={mode === 'dir' ? t('Aucun sous-dossier') : browseUrl ? t('Aucun fichier dans ce dossier') : t('Aucun fichier vidéo ni sous-dossier ici')} /></li>}
        </ul>}
      </div>
      <p className="text-xs text-slate-500">{hint || t('Serveur main : lecture directe du disque (utilisateur iptv). Serveur edge : listing via SSH. Seuls les fichiers vidéo (mp4, mkv, avi, mov, ts, m4v, webm, mpg, wmv, flv) sont affichés.')}</p>
    </div>
  </Modal>;
}
