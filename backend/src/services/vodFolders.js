// Dossiers VOD surveillés sur n'importe quel serveur du panel (main = fs local, edge = ssh) :
// navigation dans les fichiers, scan -> boîte de réception VOD (ou ajout automatique), création directe de films / épisodes.
import fs from 'node:fs';
import path from 'node:path';
import { query, one, many } from '../db/pool.js';
import { config } from '../config.js';
import { sshExec, getServer } from './serverService.js';
import { cleanTitle, detectEpisode, SEASON_DIR_RE, folderName, episodeTitle } from './tmdbService.js';
import { getSetting } from '../lib/settings.js';
import { closeRequestsByTmdb } from './requestAutoClose.js';
import { sysLog } from '../lib/logger.js';
import { redis, cacheDelPattern } from '../lib/redis.js';
import { applyDefaultBouquets, bulkBouquets } from '../lib/content.js';
import { DEFAULT_IGNORE } from './watchUrls.js';

export const VIDEO_EXT = ['mp4', 'mkv', 'avi', 'mov', 'ts', 'm4v', 'webm', 'mpg', 'mpeg', 'wmv', 'flv'];
const EXT_SET = new Set(VIDEO_EXT.map((e) => '.' + e));
export const MIN_SIZE = 5 * 1024 * 1024;
const MAX_FILES = 20000;
const MAX_DEPTH = 8;

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const isVideo = (name) => EXT_SET.has(path.posix.extname(name).toLowerCase());
const isLocal = (server) => Number(server.id) === Number(config.serverId);

/** Chemin absolu, normalisé, sans `..` — sinon erreur */
export function safePath(p) {
  const s = String(p || '').trim();
  if (!s.startsWith('/')) throw new Error('Chemin absolu requis');
  if (s.includes('\0')) throw new Error('Chemin invalide');
  if (s.split('/').includes('..')) throw new Error('Chemin invalide (..)');
  const n = path.posix.normalize(s).replace(/\/+$/, '');
  return n || '/';
}

async function loadServer(serverId) {
  const server = await getServer(Number(serverId));
  if (!server) throw new Error('Serveur introuvable');
  return server;
}

/** Liste un dossier (non récursif) : { path, parent, entries: [{ name, type, size, mtime }] } */
export async function listDir(serverId, p) {
  const server = await loadServer(serverId);
  const dir = safePath(p || '/');
  let entries = [];
  if (isLocal(server)) {
    let list;
    try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { throw new Error(e.code === 'ENOENT' ? 'Dossier introuvable' : e.code === 'EACCES' ? 'Accès refusé (utilisateur iptv)' : e.message); }
    for (const e of list) {
      if (e.name.startsWith('.')) continue;
      let st; try { st = await fs.promises.stat(path.join(dir, e.name)); } catch { continue; }
      if (st.isDirectory()) entries.push({ name: e.name, type: 'dir', size: null, mtime: st.mtime.toISOString() });
      else if (st.isFile() && isVideo(e.name)) entries.push({ name: e.name, type: 'file', size: st.size, mtime: st.mtime.toISOString() });
    }
  } else {
    const r = await sshExec(server, `test -d ${shq(dir)} || { echo __NOTDIR__; exit 2; }; find -L ${shq(dir)} -maxdepth 1 -mindepth 1 -printf '%y\\t%s\\t%T@\\t%f\\n' 2>/dev/null`, { timeoutMs: 60000 });
    if (r.stdout.includes('__NOTDIR__')) throw new Error('Dossier introuvable');
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(r.stderr.trim() || `find : code ${r.code}`);
    for (const line of r.stdout.split('\n')) {
      const [type, size, mtime, ...rest] = line.split('\t'); const name = rest.join('\t');
      if (!name || name.startsWith('.')) continue;
      if (type === 'd') entries.push({ name, type: 'dir', size: null, mtime: new Date(Number(mtime) * 1000).toISOString() });
      else if (type === 'f' && isVideo(name)) entries.push({ name, type: 'file', size: Number(size), mtime: new Date(Number(mtime) * 1000).toISOString() });
    }
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'fr', { numeric: true }) : a.type === 'dir' ? -1 : 1));
  return { path: dir, parent: dir === '/' ? null : path.posix.dirname(dir), entries };
}

/** Liste récursive des fichiers vidéo (>= MIN_SIZE) : [{ path, size }] — plafond MAX_FILES */
export async function listFilesRecursive(server, root) {
  root = safePath(root);
  const out = [];
  if (isLocal(server)) {
    const walk = async (d, depth) => {
      if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
      let list; try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (out.length >= MAX_FILES) return;
        if (e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        let st; try { st = await fs.promises.stat(p); } catch { continue; }
        if (st.isDirectory()) await walk(p, depth + 1);
        else if (st.isFile() && isVideo(e.name) && st.size >= MIN_SIZE) out.push({ path: p, size: st.size });
      }
    };
    await walk(root, 0);
  } else {
    const names = VIDEO_EXT.map((e) => `-iname '*.${e}'`).join(' -o ');
    const cmd = `find -L ${shq(root)} -maxdepth ${MAX_DEPTH + 1} -type f \\( ${names} \\) -size +${Math.floor(MIN_SIZE / 1024) - 1}k -not -path '*/.*' -printf '%s\\t%p\\n' 2>/dev/null | head -n ${MAX_FILES}`;
    const r = await sshExec(server, cmd, { timeoutMs: 600000 });
    for (const line of r.stdout.split('\n')) {
      const i = line.indexOf('\t'); if (i < 0) continue;
      const size = Number(line.slice(0, i)); const p = line.slice(i + 1);
      if (p && size >= MIN_SIZE) out.push({ path: p, size });
    }
  }
  return out;
}

const SEASON_DIR = SEASON_DIR_RE;
const cleanName = (s) => String(s || '').replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Analyse un fichier -> { kind: 'movie'|'episode', title, year, series, season, episode, ep_title } (kindHint = 'movies'|'series'|'auto')
 * Série : nom de fichier (« Ma Serie S01E02 »), sinon dossier parent au-dessus du dossier de saison (« …/Mr.Robot/S01/S01.E01.mkv »),
 * sinon dossier parent (« …/Ma Serie/E03.mkv »). Le dossier n'est utilisé que si le nom de fichier ne contient pas de série.
 */
export function analyzeFile(filePath, kindHint = 'auto') {
  const name = path.posix.basename(filePath);
  const parentDir = path.posix.basename(path.posix.dirname(filePath));
  const grandDir = path.posix.basename(path.posix.dirname(path.posix.dirname(filePath)));
  const seasonDir = SEASON_DIR.exec(parentDir);
  const parsed = detectEpisode(filePath);
  const stem = name.replace(/\.[^.]+$/, '');
  if (kindHint !== 'movies' && (parsed || seasonDir || kindHint === 'series')) {
    let series = parsed?.series || '';
    if (!series) series = folderName(seasonDir ? grandDir : parentDir) || cleanName(seasonDir ? grandDir : parentDir);
    let season = parsed?.season ?? (seasonDir ? Number(seasonDir[1]) : null);
    let episode = parsed?.episode ?? null;
    if (episode == null) { const m = /(?:^|\D)(?:e|ep|episode|épisode)?\s*(\d{1,3})(?!\d)/i.exec(stem); if (m) episode = Number(m[1]); }
    if (season == null && episode != null) season = 1;
    return { kind: 'episode', series: series.slice(0, 255), season, episode, ep_title: parsed?.title || null, title: series, year: null };
  }
  const { title, year } = cleanTitle(name);
  return { kind: 'movie', title: (title || cleanName(stem)).slice(0, 255), year, series: null, season: null, episode: null, ep_title: null };
}

function ignoreRegex() {
  try { const p = getSetting('inbox_ignore_pattern', DEFAULT_IGNORE); return p ? new RegExp(p, 'i') : null; } catch { return new RegExp(DEFAULT_IGNORE, 'i'); }
}
const extOf = (p) => (path.posix.extname(p).slice(1) || 'mp4').toLowerCase();
const inboxUrl = (serverId, filePath) => `file://srv${serverId}${filePath}`;
const catFields = (ids) => { const a = [...new Set((ids || []).map(Number).filter((n) => n > 0))]; return { category_ids: a, category_id: a[0] ?? null }; };
const useTmdb = () => !!getSetting('tmdb_api_key', '');

// ------------------------------------------------------------ création directe (fichier sur un serveur)
/** Crée un film à partir d'un fichier local d'un serveur. Retourne la ligne + tmdb_matched */
export async function createMovieFromFile({ server_id, file_path, title, year, tmdb_id, keep_title, category_ids, bouquet_ids, direct_source = false, tmdb = true }) {
  file_path = safePath(file_path);
  const rawTitle = String(title || cleanTitle(path.posix.basename(file_path)).title || path.posix.basename(file_path)).trim();
  let meta = null;
  if (tmdb !== false && useTmdb()) {
    try { const { movieDetails, autoMatchMovie } = await import('./tmdbService.js'); meta = tmdb_id ? await movieDetails(Number(tmdb_id)) : await autoMatchMovie(year ? `${rawTitle} (${year})` : rawTitle); }
    catch (e) { sysLog('vod', `TMDB « ${rawTitle} » : ${e.message}`, { level: 'warn' }); }
  }
  const ct = cleanTitle(rawTitle);
  const cats = catFields(category_ids);
  const row = await one(
    `INSERT INTO movies (name, category_id, category_ids, source, container, server_ids, tmdb_id, imdb_id, year, plot, poster, backdrop, rating, duration_secs, genre, director, cast_list, trailer, tmdb_data, direct_source, enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,true) RETURNING *`,
    [(keep_title ? rawTitle : meta?.name || ct.title || rawTitle).slice(0, 255), cats.category_id, cats.category_ids, file_path, extOf(file_path), [Number(server_id)], meta?.tmdb_id ?? null, meta?.imdb_id ?? null,
     meta?.year ?? (Number(year) || ct.year || null), meta?.plot ?? null, meta?.poster ?? null, meta?.backdrop ?? null, meta?.rating ?? null, meta?.duration_secs ?? null, meta?.genre ?? null, meta?.director ?? null, meta?.cast_list ?? null, meta?.trailer ?? null,
     JSON.stringify(meta?.tmdb_data || {}), !!direct_source]);
  const bq = await applyDefaultBouquets('movie', row.id).catch(() => []);
  if (Array.isArray(bouquet_ids) && bouquet_ids.length) await bulkBouquets('movie', [row.id], { add: bouquet_ids });
  await cacheDelPattern('cat:movie*').catch(() => {});
  if (row.tmdb_id) closeRequestsByTmdb('add_movie', row.tmdb_id).catch(() => {}); // demandes clients pour ce film → « ajouté »
  return { ...row, tmdb_matched: !!meta, bouquets: bq };
}

/**
 * Série existante (id, tmdb_id, même nom ou même nom nettoyé — insensible à la casse), sinon créée (fiche TMDB si clé et tmdb !== false).
 * Jamais de doublon : une série déjà présente avec le tmdb_id trouvé est réutilisée.
 */
export async function ensureSeries({ series_id, series_name, tmdb_id, category_ids, tmdb = true }) {
  if (series_id) { const s = await one('SELECT * FROM series WHERE id=$1', [Number(series_id)]); if (s) return s; }
  const name = String(series_name || '').trim();
  if (!name) throw new Error('Série requise');
  if (tmdb_id) { const s = await one('SELECT * FROM series WHERE tmdb_id=$1', [Number(tmdb_id)]); if (s) return s; }
  const found = await findSeriesByName(name);
  if (found) return found;
  let meta = null;
  if (tmdb !== false && useTmdb()) { try { const { seriesDetails, autoMatchSeries } = await import('./tmdbService.js'); meta = tmdb_id ? await seriesDetails(Number(tmdb_id)) : await autoMatchSeries(name); } catch {} }
  if (meta?.tmdb_id) {
    const byTmdb = await one('SELECT * FROM series WHERE tmdb_id=$1', [meta.tmdb_id]); if (byTmdb) return byTmdb;
    if (meta.name) { const byName = await findSeriesByName(meta.name); if (byName) return byName; }
  }
  const cats = catFields(category_ids);
  const s = await one(`INSERT INTO series (name, category_id, category_ids, tmdb_id, year, release_date, plot, poster, backdrop, rating, genre, cast_list, director, tmdb_data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [(meta?.name || name).slice(0, 255), cats.category_id, cats.category_ids, meta?.tmdb_id ?? null, meta?.year ?? null, meta?.release_date ?? null, meta?.plot ?? null, meta?.poster ?? null, meta?.backdrop ?? null, meta?.rating ?? null, meta?.genre ?? null, meta?.cast_list ?? null, meta?.director ?? null, JSON.stringify(meta?.tmdb_data || {})]);
  await cacheDelPattern('cat:series*').catch(() => {});
  if (s.tmdb_id) closeRequestsByTmdb('add_series', s.tmdb_id).catch(() => {}); // demandes clients pour cette série → « ajouté »
  return s;
}

/** Série par nom exact ou par nom nettoyé (« Mr.Robot » = « Mr Robot »), insensible à la casse et aux accents (« Serie X » = « Série X », 3.11.2) */
const ACC_FROM = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', ACC_TO = 'aaaaaaceeeeiiiinooooouuuuyy';
const foldName = (s) => [...String(s || '').toLowerCase()].map((c) => { const k = ACC_FROM.indexOf(c); return k < 0 ? c : ACC_TO[k]; }).join('');
export async function findSeriesByName(name) {
  const raw = String(name || '').trim(); if (!raw) return null;
  const cleaned = folderName(raw) || raw; const F = (x) => `translate(lower(${x}), '${ACC_FROM}', '${ACC_TO}')`;
  return one(`SELECT * FROM series WHERE ${F('name')} = ANY($1) OR ${F(`trim(regexp_replace(regexp_replace(name, '[._]', ' ', 'g'), '\\s+', ' ', 'g'))`)} = ANY($1) ORDER BY (lower(name) = $2) DESC, id LIMIT 1`, [[...new Set([foldName(raw), foldName(cleaned)])], raw.toLowerCase()]);
}

/** Crée / met à jour un épisode à partir d'un fichier local d'un serveur (titre jamais vide : fourni / TMDB / « Épisode N ») */
export async function createEpisodeFromFile({ server_id, file_path, series, season, episode, title, direct_source = false }) {
  file_path = safePath(file_path);
  season = Number(season); episode = Number(episode);
  if (!(season >= 0) || !(episode >= 1)) throw new Error('Saison et numéro d\'épisode requis');
  let em = {};
  if (series.tmdb_id && useTmdb()) { try { const { episodeDetails } = await import('./tmdbService.js'); em = (await episodeDetails(series.tmdb_id, season, episode)) || {}; } catch {} }
  const realTitle = String(title || em.title || '').trim().slice(0, 255) || null;
  const row = await one(`INSERT INTO episodes (series_id, season, episode, title, source, container, server_ids, plot, still, duration_secs, air_date, rating, direct_source) VALUES ($1,$2,$3,COALESCE($4, $14),$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT (series_id, season, episode) DO UPDATE SET source=EXCLUDED.source, container=EXCLUDED.container, server_ids=EXCLUDED.server_ids, title=COALESCE($4, NULLIF(episodes.title, ''), $14), plot=COALESCE(EXCLUDED.plot, episodes.plot), still=COALESCE(EXCLUDED.still, episodes.still), direct_source=EXCLUDED.direct_source RETURNING *`,
    [series.id, season, episode, realTitle, file_path, extOf(file_path), [Number(server_id)], em.plot ?? null, em.still ?? null, em.duration_secs ?? null, em.air_date ?? null, em.rating ?? null, !!direct_source, episodeTitle(episode)]);
  await cacheDelPattern('cat:series*').catch(() => {});
  return row;
}

/** Marque comme ajoutés les éléments de la boîte correspondant à ce fichier */
async function markInboxAdded(server_id, file_path, kind, id) {
  await query(`UPDATE vod_inbox SET status='added', added_id=$3, added_kind=$4 WHERE server_id=$1 AND file_path=$2`, [Number(server_id), file_path, id, kind]).catch(() => {});
}

/**
 * Création directe depuis le navigateur de fichiers :
 * { server_id, files: [{ path, size?, episode?, title? }], kind: 'movie'|'episode', series_id?, series_name?, tmdb_id?, season?, direct_source?, category_ids?, bouquet_ids? }
 * Épisodes : numéro parsé du nom (SxxEyy / 1x02 / « 03 »), sinon fourni par fichier, sinon ordre alphabétique.
 */
export async function addFiles({ server_id, files, kind, series_id, series_name, tmdb_id, season, direct_source = false, category_ids = [], bouquet_ids = [], user } = {}) {
  const server = await loadServer(server_id);
  const list = (Array.isArray(files) ? files : []).map((f) => ({ ...f, path: safePath(typeof f === 'string' ? f : f.path) })).filter((f) => isVideo(f.path));
  if (!list.length) throw new Error('Aucun fichier vidéo sélectionné');
  list.sort((a, b) => a.path.localeCompare(b.path, 'fr', { numeric: true }));
  const created = []; const errors = [];
  if (kind === 'movie') {
    for (const f of list) {
      try {
        const a = analyzeFile(f.path, 'movies');
        const row = await createMovieFromFile({ server_id: server.id, file_path: f.path, title: f.title || a.title, year: a.year, category_ids, bouquet_ids, direct_source });
        await markInboxAdded(server.id, f.path, 'movie', row.id);
        created.push({ id: row.id, name: row.name, path: f.path, tmdb_matched: row.tmdb_matched });
      } catch (e) { errors.push(`${path.posix.basename(f.path)} : ${e.message}`); }
    }
    return { kind, created, errors, count: created.length };
  }
  if (kind !== 'episode') throw new Error('kind : movie | episode');
  const series = await ensureSeries({ series_id, series_name: series_name || analyzeFile(list[0].path, 'series').series, tmdb_id, category_ids });
  // numéros : 1re passe = numéros fournis / parsés du nom ; 2e passe = fichiers sans numéro sur les numéros libres (ordre alphabétique)
  const plan = list.map((f) => { const a = analyzeFile(f.path, 'series'); const n = f.episode ? Number(f.episode) : a.episode; return { f, a, n: n >= 1 ? n : null }; });
  const used = new Set(); let next = 1;
  for (const p of plan) { if (p.n && !used.has(p.n)) used.add(p.n); else p.n = null; }
  for (const p of plan) { if (p.n) continue; while (used.has(next)) next++; p.n = next; used.add(next); }
  for (const { f, a, n } of plan) {
    try {
      const s = season !== undefined && season !== null && season !== '' ? Number(season) : a.season ?? 1;
      const row = await createEpisodeFromFile({ server_id: server.id, file_path: f.path, series, season: s, episode: n, title: f.title || a.ep_title, direct_source });
      await markInboxAdded(server.id, f.path, 'episode', row.id);
      created.push({ id: row.id, season: s, episode: n, path: f.path });
    } catch (e) { errors.push(`${path.posix.basename(f.path)} : ${e.message}`); }
  }
  await applyDefaultBouquets('series', series.id).catch(() => {});
  if (Array.isArray(bouquet_ids) && bouquet_ids.length) await bulkBouquets('series', [series.id], { add: bouquet_ids });
  sysLog('vod', `${created.length} épisode(s) ajouté(s) à « ${series.name } » depuis ${server.name || server.id}${user ? ` par ${user.username}` : ''}`);
  return { kind, series_id: series.id, series_name: series.name, created, errors, count: created.length };
}

// ------------------------------------------------------------ scan d'un dossier surveillé
/** Scanne un dossier surveillé -> boîte VOD (ou ajout automatique). Retourne { found, added, skipped } */
export async function scanFolder(folderId) {
  const folder = await one('SELECT * FROM vod_folders WHERE id=$1', [Number(folderId)]);
  if (!folder) throw new Error('Dossier introuvable');
  const server = await loadServer(folder.server_id);
  const lockKey = `vodfolder:scan:${folder.id}`;
  if (!(await redis.set(lockKey, '1', 'EX', 1800, 'NX'))) throw new Error('Scan déjà en cours');
  try {
    const all = await listFilesRecursive(server, folder.path);
    const re = ignoreRegex();
    const files = all.filter((f) => !(re && re.test(path.posix.basename(f.path))));
    const paths = files.map((f) => f.path);
    const known = new Set();
    if (paths.length) {
      for (const r of await many('SELECT file_path AS p FROM vod_inbox WHERE server_id=$1 AND file_path = ANY($2)', [server.id, paths])) known.add(r.p);
      for (const r of await many(`SELECT source AS p FROM movies WHERE source = ANY($1) AND ($2 = ANY(server_ids) OR server_ids = '{}')`, [paths, server.id])) known.add(r.p);
      for (const r of await many(`SELECT source AS p FROM episodes WHERE source = ANY($1) AND ($2 = ANY(server_ids) OR server_ids = '{}')`, [paths, server.id])) known.add(r.p);
    }
    const fresh = files.filter((f) => !known.has(f.path));
    let added = 0; const skipped = files.length - fresh.length;
    for (const f of fresh) {
      const a = analyzeFile(f.path, folder.kind);
      const guessed = a.kind === 'episode' ? `${a.series}${a.season != null && a.episode != null ? ` S${String(a.season).padStart(2, '0')}E${String(a.episode).padStart(2, '0')}` : ''}` : a.year ? `${a.title} (${a.year})` : a.title;
      let addedId = null, addedKind = null;
      if (folder.auto_add) {
        try {
          if (a.kind === 'movie') { const row = await createMovieFromFile({ server_id: server.id, file_path: f.path, title: a.title, year: a.year, category_ids: folder.category_ids, direct_source: folder.direct_source }); addedId = row.id; addedKind = 'movie'; }
          else if (a.season != null && a.episode != null) { const series = await ensureSeries({ series_name: a.series, category_ids: folder.category_ids }); const row = await createEpisodeFromFile({ server_id: server.id, file_path: f.path, series, season: a.season, episode: a.episode, title: a.ep_title, direct_source: folder.direct_source }); await applyDefaultBouquets('series', series.id).catch(() => {}); addedId = row.id; addedKind = 'episode'; }
          if (addedId) added++;
        } catch (e) { sysLog('vod', `Dossier ${folder.path} : ${path.posix.basename(f.path)} : ${e.message}`, { level: 'warn' }); }
      }
      await query(`INSERT INTO vod_inbox (watch_url_id, url, guessed_name, is_episode, status, folder_id, server_id, file_path, file_size, season, episode, series_name, added_id, added_kind)
        VALUES (NULL,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (url) DO NOTHING`,
        [inboxUrl(server.id, f.path), guessed.slice(0, 255), a.kind === 'episode', addedId ? 'added' : 'pending', folder.id, server.id, f.path, f.size, a.season, a.episode, a.series, addedId, addedKind]);
    }
    await query('UPDATE vod_folders SET last_scan_at=now(), last_count=$2 WHERE id=$1', [folder.id, fresh.length]);
    if (fresh.length) sysLog('vod', `Dossier « ${server.name || server.id} : ${folder.path} » : ${fresh.length} nouveau(x) fichier(s)${folder.auto_add ? `, ${added} ajouté(s) automatiquement` : ' en attente dans la boîte VOD'}`);
    return { found: fresh.length, added, skipped, total: files.length };
  } finally { await redis.del(lockKey).catch(() => {}); }
}

let running = false;
export async function scanAllVodFolders() {
  if (running) return; running = true;
  try { for (const f of await many('SELECT id, path FROM vod_folders WHERE enabled = true ORDER BY id')) { try { await scanFolder(f.id); } catch (e) { sysLog('vod', `Dossier ${f.path} : ${e.message}`, { level: 'warn' }); } } }
  finally { running = false; }
}

/** Planification (main, processus principal) : scan de tous les dossiers actifs toutes les vod_folders_minutes (défaut 30) */
export function startVodFoldersScheduler() {
  let last = 0;
  setInterval(() => { const every = (Number(getSetting('vod_folders_minutes', 30)) || 30) * 60000; if (Date.now() - last >= every) { last = Date.now(); scanAllVodFolders().catch(() => {}); } }, 60_000).unref();
}
