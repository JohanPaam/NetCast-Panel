// Nouvelle demande : ajout (film / série) ou signalement de bug (chaîne TV / film / série / appareil)
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Send, Inbox } from 'lucide-react';
import { useClient } from '../App.jsx';
import { get, post } from '../lib/api.js';
import { Brand, Field, Input, Select, Textarea, Spinner, ThemeToggle, useToast } from '../components/ui.jsx';
import TmdbSearch from '../components/TmdbSearch.jsx';
import { STR } from '../strings.js';

const EMPTY = { title: '', tmdb_id: null, poster: null, year: '', season: '', episode: '', platform: '', stream_id: '', bug_type: 'loop', description: '' };
const BUG_TYPES = Object.entries(STR.bugTypes).map(([value, label]) => ({ value, label }));

export default function NewRequest() {
  const { config, me } = useClient(); const nav = useNavigate(); const toast = useToast();
  const [cat, setCat] = useState('add'); const [addType, setAddType] = useState('add_movie'); const [bugKind, setBugKind] = useState('bug_channel');
  const [f, setF] = useState(EMPTY); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const kind = cat === 'add' ? addType : cat === 'bug' ? bugKind : '';
  const up = (patch) => setF((s) => ({ ...s, ...patch }));
  // le titre/fiche TMDB est remis à zéro quand on change de type (film ↔ série)
  useEffect(() => { setF((s) => ({ ...s, title: '', tmdb_id: null, poster: null, year: '', season: '', episode: '', stream_id: '', description: '' })); setErr(''); }, [kind]);
  const [quota, setQuota] = useState(null);
  useEffect(() => { get('/requests/quota').then(setQuota).catch(() => setQuota(null)); }, []);
  const q = kind === 'add_movie' ? quota?.movie : kind === 'add_series' ? quota?.series : null;
  const quotaExhausted = !!(q && q.limit > 0 && q.remaining === 0);

  // chaînes (bug chaîne TV)
  const [channels, setChannels] = useState(null); const [chQ, setChQ] = useState('');
  useEffect(() => { if (kind === 'bug_channel' && channels === null) get('/channels').then((r) => setChannels(Array.isArray(r) ? r : [])).catch((e) => { toast.error(e); setChannels([]); }); }, [kind]);
  const chFiltered = useMemo(() => { const q = chQ.trim().toLowerCase(); const list = channels || []; return q ? list.filter((c) => c.name.toLowerCase().includes(q) || (c.category || '').toLowerCase().includes(q) || String(c.id) === q) : list; }, [channels, chQ]);
  const selectedCh = (channels || []).find((c) => String(c.id) === String(f.stream_id));
  const chOptions = useMemo(() => { const list = chFiltered.slice(0, 500); if (selectedCh && !list.includes(selectedCh)) list.unshift(selectedCh); return list.map((c) => ({ value: c.id, label: c.category ? `${c.name} — ${c.category}` : c.name })); }, [chFiltered, selectedCh]);

  const validate = () => {
    if (!kind) return STR.errKindRequired;
    if (['add_movie', 'add_series', 'bug_movie', 'bug_series'].includes(kind) && !f.title.trim()) return STR.errTitleRequired;
    if (kind === 'bug_channel' && !f.stream_id) return STR.errChannelRequired;
    if (kind === 'bug_device' && !f.description.trim()) return STR.errDescRequired;
    if (kind === 'add_movie' && dup) return STR.errMovieExists.replace('{title}', dup.name + (dup.year ? ` (${dup.year})` : ''));
    return '';
  };
  const submit = async (e) => {
    e.preventDefault(); if (busy) return;
    const v = validate(); setErr(v); if (v) return;
    const body = { kind };
    if (kind !== 'bug_channel' && kind !== 'bug_device') { body.title = f.title.trim(); if (f.tmdb_id) { body.tmdb_id = f.tmdb_id; body.poster = f.poster || undefined; } if (f.year) body.year = String(f.year).trim(); }
    if (kind === 'add_series' || kind === 'bug_series') { if (f.season.trim()) body.season = f.season.trim(); }
    if (kind === 'add_series' && f.platform.trim()) body.platform = f.platform.trim();
    if (kind === 'bug_series' && f.episode.trim()) body.episode = f.episode.trim();
    if (kind === 'bug_channel') { body.stream_id = Number(f.stream_id); body.channel_name = selectedCh?.name; body.bug_type = f.bug_type; }
    if (f.description.trim()) body.description = f.description.trim();
    setBusy(true);
    try { await post('/requests', body); toast.success(STR.requestSent); nav('/', { replace: true }); }
    catch (ex) { setErr(ex.message); toast.error(ex); }
    finally { setBusy(false); }
  };

  // film déjà au catalogue ? (vérifié à la sélection TMDB / saisie du titre, avec délai)
  const [dup, setDup] = useState(null);
  useEffect(() => {
    if (kind !== 'add_movie' || !f.title.trim() || f.title.trim().length < 2) { setDup(null); return; }
    const tm = setTimeout(() => { const qs = new URLSearchParams({ type: 'movie', title: f.title.trim(), tmdb_id: f.tmdb_id || '', year: f.year || '' }); get(`/check?${qs}`).then((r) => setDup(r.exists ? r.movie : null)).catch(() => setDup(null)); }, 400);
    return () => clearTimeout(tm);
  }, [kind, f.title, f.tmdb_id, f.year]);
  const tmdb = { title: f.title, tmdb_id: f.tmdb_id, poster: f.poster, year: f.year };
  const setTmdb = (v) => up({ title: v.title, tmdb_id: v.tmdb_id, poster: v.poster, year: v.year ?? f.year });
  const sectionTitle = { add_movie: STR.sectionAddMovie, add_series: STR.sectionAddSeries, bug_channel: STR.sectionBugChannel, bug_movie: STR.sectionBugMovie, bug_series: STR.sectionBugSeries, bug_device: STR.sectionBugDevice }[kind];

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 bg-bg/80 backdrop-blur border-b border-line" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center gap-2">
          <Link to="/" className="btn-icon" aria-label={STR.back}><ArrowLeft size={20} /></Link>
          <Brand config={config} />
          <div className="ml-auto"><ThemeToggle /></div>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 py-6 pb-16">
        <div className="flex items-center gap-3 mb-1"><div className="w-11 h-11 rounded-xl bg-pink-500/15 text-pink-500 flex items-center justify-center shrink-0" aria-hidden="true"><Inbox size={22} /></div><h1 className="text-2xl sm:text-3xl font-bold text-ink-strong">{STR.newTitle}</h1></div>
        <p className="text-ink-soft mb-5">{STR.newSub}</p>
        <form onSubmit={submit} noValidate className="space-y-4">
          <section className="card p-5 space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label={STR.accountUser} htmlFor="nr-user"><Input id="nr-user" value={me.username} readOnly /></Field>
              <Field label={STR.accountEmail} htmlFor="nr-mail" hint={!me.email ? STR.accountEmailMissing : undefined}><Input id="nr-mail" value={me.email || ''} readOnly placeholder="—" /></Field>
            </div>
            <Field label={STR.category} htmlFor="nr-cat"><Select id="nr-cat" value={cat} onChange={(e) => setCat(e.target.value)} options={[{ value: 'add', label: STR.catAdd }, { value: 'bug', label: STR.catBug }]} /></Field>
          </section>

          <section className="card p-5">
            {cat === 'add' ? <Field label={STR.addType} htmlFor="nr-type" hint={q && q.limit > 0 ? STR.quotaHint(q) : undefined}><Select id="nr-type" value={addType} onChange={(e) => setAddType(e.target.value)} options={[{ value: 'add_movie', label: STR.addMovie }, { value: 'add_series', label: STR.addSeries }]} /></Field>
              : <Field label={STR.bugType} htmlFor="nr-type"><Select id="nr-type" value={bugKind} onChange={(e) => setBugKind(e.target.value)} options={[{ value: 'bug_channel', label: STR.bugChannel }, { value: 'bug_movie', label: STR.bugMovie }, { value: 'bug_series', label: STR.bugSeries }]} /></Field>}
          </section>

          <section className="card p-5 space-y-4">
            <h2 className="font-bold text-ink-strong text-lg">{sectionTitle}</h2>

            {kind === 'add_movie' && <Field label={STR.movieName} htmlFor="nr-title"><TmdbSearch id="nr-title" type="movie" value={tmdb} onChange={setTmdb} />
              {dup && <div className="mt-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300"><b>{STR.movieExistsTitle}</b> {STR.movieExistsBody.replace('{title}', dup.name + (dup.year ? ` (${dup.year})` : ''))}</div>}
            </Field>}
            {kind === 'add_series' && <>
              <Field label={STR.seriesName} htmlFor="nr-title"><TmdbSearch id="nr-title" type="tv" value={tmdb} onChange={setTmdb} /></Field>
              <div className="grid sm:grid-cols-3 gap-4">
                <Field label={STR.seasonLabel} htmlFor="nr-season"><Input id="nr-season" placeholder={STR.seasonPlaceholder} value={f.season} onChange={(e) => up({ season: e.target.value })} /></Field>
                <Field label={STR.yearLabel} htmlFor="nr-year"><Input id="nr-year" inputMode="numeric" placeholder={STR.yearPlaceholder} value={f.year} onChange={(e) => up({ year: e.target.value })} /></Field>
                <Field label={STR.platformLabel} htmlFor="nr-platform"><Input id="nr-platform" placeholder={STR.platformPlaceholder} value={f.platform} onChange={(e) => up({ platform: e.target.value })} /></Field>
              </div>
            </>}

            {kind === 'bug_channel' && <>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="label" htmlFor="nr-ch-q">{STR.channel}</label>
                  <Input id="nr-ch-q" className="mb-2" placeholder={STR.channelSearch} value={chQ} onChange={(e) => setChQ(e.target.value)} autoComplete="off" />
                  {channels === null ? <div className="text-sm text-ink-muted flex items-center gap-2"><Spinner />{STR.channelsLoading}</div>
                    : <Select aria-label={STR.channel} value={f.stream_id} onChange={(e) => up({ stream_id: e.target.value })} placeholder={chOptions.length ? `${STR.channelSelect} (${chFiltered.length})` : STR.channelNone} options={chOptions} />}
                </div>
                <Field label={STR.bugKind} htmlFor="nr-bugtype"><Select id="nr-bugtype" value={f.bug_type} onChange={(e) => up({ bug_type: e.target.value })} options={BUG_TYPES} /></Field>
              </div>
              <Field label={`${STR.description} ${STR.optional}`} htmlFor="nr-desc"><Textarea id="nr-desc" rows={3} placeholder={STR.descriptionPlaceholder} value={f.description} onChange={(e) => up({ description: e.target.value })} /></Field>
            </>}

            {kind === 'bug_movie' && <>
              <Field label={STR.movieName} htmlFor="nr-title"><TmdbSearch id="nr-title" type="movie" value={tmdb} onChange={setTmdb} /></Field>
              <Field label={STR.yearLabel} htmlFor="nr-year" className="sm:max-w-[200px]"><Input id="nr-year" inputMode="numeric" placeholder={STR.yearPlaceholder} value={f.year} onChange={(e) => up({ year: e.target.value })} /></Field>
              <Field label={STR.descriptionBug} htmlFor="nr-desc"><Textarea id="nr-desc" rows={4} placeholder={STR.descriptionPlaceholder} value={f.description} onChange={(e) => up({ description: e.target.value })} /></Field>
            </>}

            {kind === 'bug_series' && <>
              <Field label={STR.seriesName} htmlFor="nr-title"><TmdbSearch id="nr-title" type="tv" value={tmdb} onChange={setTmdb} /></Field>
              <div className="grid sm:grid-cols-3 gap-4">
                <Field label={STR.yearLabel} htmlFor="nr-year"><Input id="nr-year" inputMode="numeric" placeholder={STR.yearPlaceholder} value={f.year} onChange={(e) => up({ year: e.target.value })} /></Field>
                <Field label={STR.seasonLabel} htmlFor="nr-season"><Input id="nr-season" value={f.season} onChange={(e) => up({ season: e.target.value })} /></Field>
                <Field label={STR.episodeLabel} htmlFor="nr-episode"><Input id="nr-episode" value={f.episode} onChange={(e) => up({ episode: e.target.value })} /></Field>
              </div>
              <Field label={STR.descriptionBug} htmlFor="nr-desc"><Textarea id="nr-desc" rows={4} placeholder={STR.descriptionPlaceholder} value={f.description} onChange={(e) => up({ description: e.target.value })} /></Field>
            </>}

            {kind === 'bug_device' && <Field label={STR.descriptionBug} htmlFor="nr-desc" hint={STR.descriptionDevice}><Textarea id="nr-desc" rows={5} required placeholder={STR.descriptionPlaceholder} value={f.description} onChange={(e) => up({ description: e.target.value })} /></Field>}

            {err && <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 text-red-400 text-sm px-3 py-2">{err}</div>}
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="submit" className="btn-primary" disabled={busy || quotaExhausted} title={quotaExhausted ? STR.quotaExhausted(q) : undefined}>{busy ? <Spinner /> : <Send size={16} />}{busy ? STR.sending : STR.send}</button>
              <Link to="/" className="btn-secondary">{STR.cancel}</Link>
            </div>
          </section>
        </form>
        {config?.contact_email && <p className="text-center text-xs text-ink-muted mt-8">{STR.contactUs} <a className="text-accent hover:underline" href={`mailto:${config.contact_email}`}>{config.contact_email}</a></p>}
      </main>
    </div>
  );
}
