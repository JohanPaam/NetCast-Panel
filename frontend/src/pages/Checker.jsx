import { t, locale } from '../lib/i18n.js';
import { useRef, useState } from 'react';
import { Search, Play, Square, RefreshCw, CheckCircle2, XCircle } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { useUrlParam } from '../lib/urlParam.js';
import { Textarea, Input, Badge, PageHeader, Tabs, useToast, Empty } from '../components/ui.jsx';

const lines = (txt) => [...new Set(String(txt).split(/\s+/).map((x) => x.trim()).filter(Boolean))];
const fmt = (d) => (d ? new Date(d).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
// lien affiché sans le mot de passe
const mask = (link) => String(link).replace(/(password=)[^&]+/i, '$1•••').replace(/^(https?:\/\/[^/]+\/(?:(?:live|movie|series)\/)?[^/?]+\/)[^/?]+(\/)/i, '$1•••$2');

function StatusChecker() {
  const [txt, setTxt] = useState(''); const [rows, setRows] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  const run = async () => { setBusy(true); try { setRows(await post('/checker/status', { links: lines(txt) })); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  const F = ({ k, v, color }) => <div className="flex gap-2 py-0.5"><span className="text-slate-500 w-36 shrink-0 font-mono text-xs pt-0.5">{k}:</span><span className={`min-w-0 break-all ${color || ''}`}>{v ?? '—'}</span></div>;
  return <div className="space-y-4">
    <div className="card p-4 space-y-3">
      <div className="text-sm text-slate-400">{t('Collez un ou plusieurs liens de line (un par ligne, 50 maximum) : lien M3U get.php, player_api.php, ou lien de lecture /live/utilisateur/motdepasse/…')}</div>
      <Textarea rows={4} className="!font-mono !text-xs" value={txt} onChange={(e) => setTxt(e.target.value)} placeholder={'http://serveur:8080/get.php?username=…&password=…&type=m3u_plus\nhttp://autre-serveur/get.php?username=…&password=…'} />
      <button className="btn-primary" disabled={busy || !lines(txt).length} onClick={run}><Search size={15} />{busy ? t('Vérification…') : t('Vérifier {0} line(s)', lines(txt).length)}</button>
    </div>
    {rows && !rows.length && <Empty />}
    {rows && <div className="grid lg:grid-cols-2 gap-4">{rows.map((r, i) => <div key={i} className="card p-4 text-sm">
      <div className="flex items-center gap-2 mb-2">{r.ok ? <CheckCircle2 size={16} className="text-emerald-400 shrink-0" /> : <XCircle size={16} className="text-red-400 shrink-0" />}<span className="font-mono text-xs text-slate-400 truncate" title={mask(r.link)}>{mask(r.link)}</span></div>
      {!r.ok && <div className="text-red-400 mb-2">{r.error}</div>}
      {(r.ok || r.server_host) && <>
        <F k="server_host" v={r.server_host} /><F k="streaming_port" v={r.streaming_port} /><F k="username" v={r.username} />
        <F k="status" v={r.status} color={r.status === 'Active' ? 'text-emerald-400 font-medium' : r.status ? 'text-red-400 font-medium' : ''} />
        {r.ok && <><F k="line_type" v={r.line_type} /><F k="start_date" v={fmt(r.start_date)} /><F k="expiry_date" v={r.unlimited ? t('Illimitée') : fmt(r.expiry_date)} />
          <F k="allow_connection" v={r.allow_connection} /><F k="active_connection" v={r.active_connection} /><F k="last_connection" v={r.last_connection ? fmt(r.last_connection) : t('— (non fourni par ce serveur)')} />
          <F k="server_time" v={r.server_time ? `${r.server_time}${r.timezone ? ` (${r.timezone})` : ''}` : null} /></>}
        <F k="powered_by" v={r.powered_by} />
      </>}
    </div>)}</div>}
  </div>;
}

function Playlist({ pl }) {
  const [q, setQ] = useState(''); const [cat, setCat] = useState(null); const [chans, setChans] = useState([]); const [sel, setSel] = useState(new Set()); const [res, setRes] = useState({}); const [prog, setProg] = useState(null); const [par, setPar] = useState(1);
  const stop = useRef(false); const toast = useToast();
  const open = async (name) => { setCat(name); setChans([]); setSel(new Set()); try { setChans(await get(`/checker/playlists/${pl.id}/channels?group=${encodeURIComponent(name)}`)); } catch (e) { toast.error(e); } };
  const scan = async (urls) => {
    stop.current = false; setProg({ done: 0, total: urls.length });
    try { for (let i = 0; i < urls.length && !stop.current; i += par) { const out = await post('/checker/scan', { urls: urls.slice(i, i + par), parallel: par }); setRes((x) => ({ ...x, ...Object.fromEntries(out.map((o) => [o.url, o])) })); setProg({ done: Math.min(i + par, urls.length), total: urls.length }); } }
    catch (e) { toast.error(e); } finally { setProg(null); }
  };
  const tested = chans.filter((c) => res[c.url]); const up = tested.filter((c) => res[c.url].online).length;
  const toggle = (u) => setSel((s) => { const n = new Set(s); n.has(u) ? n.delete(u) : n.add(u); return n; });
  return <div className="card p-4 text-sm">
    <div className="flex flex-wrap items-center gap-2 mb-3"><span className="font-medium">{pl.host}</span><Badge color="blue">{t('{0} chaîne(s)', pl.total)}</Badge><Badge>{t('{0} catégorie(s)', pl.categories.length)}</Badge></div>
    <div className="grid md:grid-cols-[260px_minmax(0,1fr)] gap-4">
      <div><Input className="mb-2 text-xs" placeholder={t('Filtrer les catégories…')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-[420px] overflow-y-auto border border-line rounded-lg">{pl.categories.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).map((c) => <button key={c.name} className={`w-full flex justify-between gap-2 px-3 py-1.5 text-left text-xs border-b border-line/50 ${cat === c.name ? 'bg-accent/15 text-white' : 'hover:bg-bg-3'}`} onClick={() => open(c.name)}><span className="truncate">{c.name || t('(sans catégorie)')}</span><span className="text-slate-500">{c.count}</span></button>)}</div></div>
      <div className="min-w-0">{cat === null ? <Empty text={t('Choisissez une catégorie pour afficher ses chaînes, puis scannez la catégorie entière ou seulement les chaînes cochées.')} /> : <>
        <div className="flex flex-wrap items-center gap-2 mb-2">
          {prog ? <><button className="btn-secondary" onClick={() => { stop.current = true; }}><Square size={14} />{t('Arrêter')}</button><span className="text-xs text-slate-400">{prog.done} / {prog.total}</span><div className="flex-1 min-w-[80px] h-1.5 rounded bg-bg-4 overflow-hidden"><div className="h-full bg-accent" style={{ width: `${(prog.done / prog.total) * 100}%` }} /></div></>
            : <><button className="btn-primary" disabled={!chans.length} onClick={() => scan(chans.map((c) => c.url))}><Play size={14} />{t('Scanner la catégorie ({0})', chans.length)}</button><button className="btn-secondary" disabled={!sel.size} onClick={() => scan([...sel])}><Play size={14} />{t('Scanner la sélection ({0})', sel.size)}</button><label className="text-xs text-slate-400 flex items-center gap-1" title={t('Chaque test occupe une connexion de la line : ne dépassez pas son nombre de connexions autorisées, sinon des chaînes en ligne apparaissent hors ligne.')}>{t('Tests simultanés')}<select className="input !w-auto !py-1 text-xs" value={par} onChange={(e) => setPar(Number(e.target.value))}>{[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></label></>}
          {tested.length > 0 && <span className="text-xs ml-auto"><span className="text-emerald-400">{up} {t('en ligne')}</span> · <span className="text-red-400">{tested.length - up} {t('hors ligne')}</span></span>}
        </div>
        <div className="max-h-[420px] overflow-auto border border-line rounded-lg"><table className="w-full text-xs"><thead><tr><th className="th w-8"><input type="checkbox" checked={chans.length > 0 && sel.size === chans.length} onChange={(e) => setSel(e.target.checked ? new Set(chans.map((c) => c.url)) : new Set())} aria-label={t('Tout cocher')} /></th><th className="th">{t('Chaîne')}</th><th className="th">{t('État')}</th><th className="th">{t('Qualité')}</th><th className="th">{t('Codecs')}</th></tr></thead>
          <tbody>{chans.map((c, i) => { const r = res[c.url]; return <tr key={i} className="hover:bg-bg-3/60"><td className="td"><input type="checkbox" checked={sel.has(c.url)} onChange={() => toggle(c.url)} aria-label={c.name} /></td><td className="td font-medium">{c.name}</td>
            <td className="td whitespace-nowrap">{r ? <span title={r.error || ''}><Badge color={r.online ? 'green' : 'red'}>{r.online ? t('En ligne') : t('Hors ligne')}</Badge></span> : <span className="text-slate-600">—</span>}{r?.online && <span className="text-slate-500 ml-2">{(r.ms / 1000).toFixed(1)} s</span>}</td>
            <td className="td whitespace-nowrap">{r?.online ? <>{r.quality}{r.resolution && <span className="text-slate-500 ml-1">{r.resolution}</span>}</> : r ? <span className="text-slate-500" title={r.error}>{String(r.error || '').slice(0, 40)}</span> : ''}</td>
            <td className="td text-slate-400 whitespace-nowrap">{r?.online ? [r.video, r.audio].filter(Boolean).join(' / ') : ''}</td></tr>; })}</tbody></table>
          {cat !== null && !chans.length && <Empty text={t('Chargement…')} />}</div>
        {chans.length >= 5000 && <p className="text-xs text-amber-400 mt-1">{t('Catégorie limitée aux 5000 premières chaînes.')}</p>}
      </>}</div>
    </div>
  </div>;
}

function PlaylistChecker() {
  const [txt, setTxt] = useState(''); const [pls, setPls] = useState(null); const [busy, setBusy] = useState(false); const toast = useToast();
  const load = async (refresh) => { setBusy(true); try { setPls(await post('/checker/playlists', { urls: lines(txt), refresh })); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  return <div className="space-y-4">
    <div className="card p-4 space-y-3">
      <div className="text-sm text-slate-400">{t('Collez un ou plusieurs liens de playlist M3U (un par ligne, 10 maximum). La playlist est préchargée pour afficher ses catégories ; rien n\'est testé avant de lancer un scan.')}</div>
      <Textarea rows={3} className="!font-mono !text-xs" value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="http://serveur:8080/get.php?username=…&password=…&type=m3u_plus&output=ts" />
      <div className="flex gap-2"><button className="btn-primary" disabled={busy || !lines(txt).length} onClick={() => load(false)}><Search size={15} />{busy ? t('Chargement…') : t('Charger {0} playlist(s)', lines(txt).length)}</button>{pls && <button className="btn-secondary" disabled={busy} onClick={() => load(true)} title={t('Retélécharger les playlists (cache de 30 min)')}><RefreshCw size={15} />{t('Recharger')}</button>}</div>
    </div>
    {(pls || []).map((pl) => pl.error ? <div key={pl.url} className="card p-4 text-sm"><div className="font-mono text-xs text-slate-400 truncate mb-1">{mask(pl.url)}</div><div className="text-red-400">{pl.error}</div></div> : <Playlist key={pl.id} pl={pl} />)}
  </div>;
}

export default function Checker() {
  const [tab, setTab] = useState('status'); useUrlParam('tab', setTab, 'status');
  return <div>
    <PageHeader title={t('IPTV Checker')} sub={t('Vérifier l\'état d\'une line et tester les chaînes d\'une playlist M3U')} />
    <Tabs value={tab} onChange={setTab} tabs={[{ value: 'status', label: t('IPTV status checker') }, { value: 'playlist', label: t('M3U playlist checker') }]} />
    {tab === 'status' ? <StatusChecker /> : <PlaylistChecker />}
  </div>;
}
