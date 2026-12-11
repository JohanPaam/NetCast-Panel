// Grille d'affiches Films / Séries : compteur, tri, favoris (localStorage), catégories (modale), recherche (débounce 300 ms),
// scroll infini (page/limit 60, IntersectionObserver), images lazy, « Revenir en haut ». Cache mémoire pour revenir de la fiche sans recharger.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Heart, Star } from 'lucide-react';
import { get } from '../lib/api.js';
import { Spinner, useToast } from '../components/ui.jsx';
import { STR } from '../strings.js';
import { BackToTop, CategoryModal, FavButton, LazyImg, SearchBox } from './shared.jsx';
import { FAV_KEYS, fmtNum, norm, qs, useDebounced, useFavorites, useIntersection } from './lib.js';

const S = STR.watch;
const LIMIT = 60;
const SORTS = [['added', S.sortAdded], ['name', S.sortName], ['year', S.sortYear], ['rating', S.sortRating]];
const cache = {}; // { [kind]: { params, rows, total, page, done, categories, scrollY } }

export default function VodGrid({ kind }) {
  const toast = useToast(); const toastRef = useRef(toast); toastRef.current = toast;
  const isMovies = kind === 'movies';
  const favKey = isMovies ? FAV_KEYS.movies : FAV_KEYS.series;
  const [favs, toggleFav, hasFav] = useFavorites(favKey);
  const prefs = useMemo(() => { try { return JSON.parse(localStorage.getItem(`sb_vod_${kind}`) || '{}'); } catch { return {}; } }, [kind]);
  const [sort, setSort] = useState(prefs.sort || 'added');
  const [cat, setCat] = useState(prefs.cat || 'all');
  const [favMode, setFavMode] = useState(false);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [catOpen, setCatOpen] = useState(false); const [sortOpen, setSortOpen] = useState(false);
  const [categories, setCategories] = useState(cache[kind]?.categories || null);
  const [state, setState] = useState(() => (cache[kind] ? { rows: cache[kind].rows, total: cache[kind].total, page: cache[kind].page, done: cache[kind].done, loading: false } : { rows: [], total: null, page: 0, done: false, loading: false }));
  const params = useMemo(() => ({ sort, category: cat === 'all' ? '' : cat, q: dq }), [sort, cat, dq]);
  const paramsKey = JSON.stringify(params);
  const reqRef = useRef(0);
  useEffect(() => { try { localStorage.setItem(`sb_vod_${kind}`, JSON.stringify({ sort, cat })); } catch {} }, [kind, sort, cat]);

  const fetchPage = useCallback(async (page, reset) => {
    const id = ++reqRef.current;
    setState((s) => ({ ...(reset ? { rows: [], total: null, page: 0, done: false } : s), loading: true }));
    try {
      const r = await get(`/catalog/${kind}${qs({ page, limit: LIMIT, ...params })}`);
      if (id !== reqRef.current) return;
      const rows = r.rows || [];
      if (r.categories && page === 1 && !params.q) { setCategories(r.categories); cache[kind] = { ...(cache[kind] || {}), categories: r.categories }; }
      setState((s) => {
        const all = reset ? rows : [...s.rows, ...rows];
        const done = rows.length < LIMIT || all.length >= (r.total || 0);
        const next = { rows: all, total: r.total ?? all.length, page, done, loading: false };
        cache[kind] = { ...(cache[kind] || {}), params: paramsKey, rows: all, total: next.total, page, done };
        return next;
      });
    } catch (e) { if (id === reqRef.current) { toastRef.current.error(e); setState((s) => ({ ...s, loading: false, done: true })); } }
  }, [kind, params, paramsKey]);

  // Changement de filtre → recharge page 1 (sauf si le cache correspond déjà : retour depuis une fiche)
  const firstRun = useRef(true);
  useEffect(() => {
    if (favMode) return;
    if (firstRun.current && cache[kind]?.params === paramsKey && cache[kind].rows) {
      firstRun.current = false;
      const y = cache[kind].scrollY || 0; if (y) requestAnimationFrame(() => window.scrollTo(0, y));
      return;
    }
    firstRun.current = false;
    fetchPage(1, true);
  }, [paramsKey, favMode, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  // Mémorise la position de scroll pour le retour
  useEffect(() => { const h = () => { if (cache[kind]) cache[kind].scrollY = window.scrollY; }; window.addEventListener('scroll', h, { passive: true }); return () => window.removeEventListener('scroll', h); }, [kind]);

  const loadMore = useCallback(() => { if (favMode || state.loading || state.done || state.page === 0) return; fetchPage(state.page + 1, false); }, [favMode, state.loading, state.done, state.page, fetchPage]);
  const sentinel = useIntersection(loadMore);

  // Mode favoris : liste locale filtrée/triée
  const favRows = useMemo(() => {
    if (!favMode) return null;
    let l = Object.values(favs);
    if (cat !== 'all') l = l.filter((x) => String(x.category_id) === String(cat));
    const nq = norm(dq); if (nq) l = l.filter((x) => norm(x.name).includes(nq));
    const cmp = { added: (a, b) => (b.at || 0) - (a.at || 0), name: (a, b) => String(a.name).localeCompare(String(b.name), 'fr'), year: (a, b) => (b.year || 0) - (a.year || 0), rating: (a, b) => (b.rating || 0) - (a.rating || 0) }[sort];
    return l.sort(cmp);
  }, [favMode, favs, cat, dq, sort]);

  const rows = favMode ? favRows : state.rows;
  const total = favMode ? favRows.length : state.total;
  const catItems = useMemo(() => [{ id: 'all', name: S.allCategories, count: categories ? categories.reduce((a, c) => a + (c.count || 0), 0) : null }, ...(categories || [])], [categories]);
  const catName = cat === 'all' ? S.allCategories : (categories || []).find((c) => String(c.id) === String(cat))?.name || S.category;
  const sortName = SORTS.find(([k]) => k === sort)?.[1];

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 bg-bg/90 backdrop-blur border-b border-line">
        <div className="px-3 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="text-sm sm:text-base text-ink-soft flex items-center gap-1 min-w-0">
            <span><span className="text-accent font-bold">{total === null ? '…' : fmtNum(total)}</span> {isMovies ? (total === 1 ? 'film' : 'films') : (total === 1 ? 'série' : 'séries')}</span>
            <span className="hidden sm:inline">—</span>
            <div className="relative">
              <button type="button" className="inline-flex items-center gap-1 hover:text-ink-strong" onClick={() => setSortOpen((o) => !o)} aria-haspopup="menu" aria-expanded={sortOpen}><span className="hidden sm:inline">{S.sort} :</span><span className="text-accent font-bold">{sortName}</span><ChevronDown size={14} /></button>
              {sortOpen && <>
                <div className="fixed inset-0 z-10" onClick={() => setSortOpen(false)} aria-hidden="true" />
                <div className="absolute left-0 top-full mt-1 z-20 card py-1 min-w-[180px] shadow-2xl" role="menu">
                  {SORTS.map(([k, l]) => <button key={k} type="button" role="menuitemradio" aria-checked={sort === k} className={`w-full text-left px-4 py-2 text-sm hover:bg-bg-3 ${sort === k ? 'text-accent font-semibold' : 'text-ink'}`} onClick={() => { setSort(k); setSortOpen(false); }}>{l}</button>)}
                </div>
              </>}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-2 flex-wrap">
            <button type="button" className={`chip !py-1.5 inline-flex items-center gap-1.5 border ${favMode ? 'border-accent text-accent bg-accent/10' : 'border-line'}`} onClick={() => setFavMode((f) => !f)} aria-pressed={favMode}><Heart size={15} fill={favMode ? 'currentColor' : 'none'} />{S.favorites}</button>
            <button type="button" className="chip !py-1.5 border border-line inline-flex items-center gap-1.5 max-w-[220px]" onClick={() => setCatOpen(true)} aria-haspopup="dialog"><span className="text-ink-muted hidden sm:inline">{S.category} :</span><span className="truncate font-semibold text-ink-strong">{catName}</span><ChevronDown size={14} className="shrink-0" /></button>
            <SearchBox value={q} onChange={setQ} placeholder={isMovies ? S.searchMovies : S.searchSeries} />
          </div>
        </div>
      </header>

      <main className="px-3 sm:px-5 py-4">
        {rows.length === 0 && !state.loading ? <div className="py-20 text-center text-sm text-ink-muted">{favMode ? S.noFav : S.noResult}</div>
          : <div className="grid gap-3 sm:gap-4 grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8">
            {rows.map((it) => <PosterCard key={it.id} item={it} kind={kind} fav={hasFav(it.id)} toggleFav={toggleFav} />)}
          </div>}
        {!favMode && <div ref={sentinel} className="h-12 flex items-center justify-center text-xs text-ink-muted mt-4">
          {state.loading ? <Spinner /> : state.done && rows.length > 0 ? S.endOfList : null}
        </div>}
      </main>
      <BackToTop />
      <CategoryModal open={catOpen} onClose={() => setCatOpen(false)} items={catItems} value={cat} onSelect={setCat} />
    </div>
  );
}

const PosterCard = memo(function PosterCard({ item, kind, fav, toggleFav }) {
  return (
    <Link to={`/watch/${kind}/${item.id}`} className="group block rounded-xl overflow-hidden bg-bg-2 border border-line hover:border-accent/70 focus-visible:border-accent transition-colors shadow-lg" title={item.name}>
      <div className="relative">
        <LazyImg src={item.poster} alt={item.name} className="aspect-[2/3] w-full" />
        <FavButton active={fav} onClick={() => toggleFav(item)} className={`absolute top-1.5 right-1.5 p-1.5 bg-black/55 ${fav ? '' : 'sm:opacity-0 sm:group-hover:opacity-100'}`} size={16} />
        {item.rating > 0 && <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 text-[11px] font-semibold bg-black/65 text-amber-300 rounded px-1.5 py-0.5"><Star size={11} fill="currentColor" />{Number(item.rating).toFixed(1)}</span>}
      </div>
      <div className="px-2 py-1.5">
        <div className="text-xs sm:text-[13px] font-medium text-ink-strong truncate">{item.name}</div>
        <div className="text-[11px] text-ink-muted">{item.year || ' '}</div>
      </div>
    </Link>
  );
});
