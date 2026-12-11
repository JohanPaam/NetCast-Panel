// Import massif : M3U (live / VOD), CSV, scan de dossier serveur — avec auto-matching TMDB.
// Chaque import est un job (table import_jobs) exécuté en arrière-plan, progression consultable.
import { fixMojibake } from '../lib/remoteUrl.js';
import fs from 'node:fs';
import path from 'node:path';
import { parse as csvParse } from 'csv-parse/sync';
import { query, one, many } from '../db/pool.js';
import { cacheDelPattern } from '../lib/redis.js';
import { sysLog } from '../lib/logger.js';
import { autoMatchMovie, episodeDetails, detectEpisode, cleanTitle, isSeasonDir, folderName, episodeTitle } from './tmdbService.js';
import { getSetting } from '../lib/settings.js';
import { request as undiciRequest } from 'undici';
import { closeRequestsByTmdb } from './requestAutoClose.js';

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mov', '.m4v', '.webm', '.ts']);

/** Parse un M3U : retourne [{ name, url, group, logo, tvgId }] */
const urlVariants = (u) => { const out = new Set([u]); try { const d = decodeURIComponent(u); out.add(d); out.add(encodeURI(d)); } catch {} try { out.add(encodeURI(u)); } catch {} return [...out]; };
export function parseM3u(text) {
  const out = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = (k) => { const m = new RegExp(`${k}="([^"]*)"`).exec(line); return m ? m[1] : ''; };
      const name = line.slice(line.lastIndexOf(',') + 1).trim();
      cur = { name, group: attr('group-title'), logo: attr('tvg-logo'), tvgId: attr('tvg-id'), tvgName: attr('tvg-name') };
    } else if (!line.startsWith('#') && cur) {
      cur.url = line; out.push(cur); cur = null;
    }
  }
  return out;
}

async function ensureCategory(type, name) {
  if (!name) return null;
  const c = await one('INSERT INTO categories (type, name) VALUES ($1,$2) ON CONFLICT (type, name) DO UPDATE SET name=EXCLUDED.name RETURNING id', [type, name.slice(0, 128)]);
  return c.id;
}

async function progress(jobId, fields) {
  const keys = Object.keys(fields);
  await query(`UPDATE import_jobs SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [jobId, ...keys.map((k) => (typeof fields[k] === 'object' ? JSON.stringify(fields[k]) : fields[k]))]);
}

/** Crée un job et lance le traitement en arrière-plan. items = [{name, url|path, group, logo, tvgId, season?, episode?}] */
export async function createJob({ type, target, items, options = {}, userId }) {
  const job = await one('INSERT INTO import_jobs (type, target, total, options, created_by, status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [type, target, items.length, JSON.stringify(options), userId ?? null, 'running']);
  runJob(job.id, target, items, options).catch((e) => sysLog('import', `Job #${job.id} erreur : ${e.message}`, { level: 'error' }));
  return job;
}

async function runJob(jobId, target, items, options) {
  const errors = []; let processed = 0, matched = 0, skipped = 0;
  const useTmdb = options.tmdb !== false && !!getSetting('tmdb_api_key', '');
  const seriesCache = new Map(); // name -> series row
  // épisodes forcés : numérotation calculée AVANT la boucle — numéros lus dans les noms d'abord, puis les fichiers sans numéro
  // reçoivent le compteur (dans l'ordre du scan) en sautant les numéros déjà pris → aucune collision / écrasement
  const forcedNumbers = new Map();
  if (options.force_episodes && target === 'series') {
    const force = options.force_episodes; const used = new Set();
    const baseOf = (it) => path.basename(decodeURIComponent((it.path || it.url || it.name).split('?')[0])).replace(/\.[a-z0-9]{2,4}$/i, '');
    if (force.numbering !== 'sequential') for (const it of items) { const n = forcedEpisodeNumber(baseOf(it), detectEpisode(it.path || (it.url ? decodeURIComponent(new URL(it.url).pathname) : it.name))); if (n != null && !used.has(n)) { forcedNumbers.set(it, n); used.add(n); } }
    let counter = force.start_number;
    for (const it of items) { if (forcedNumbers.has(it)) continue; while (used.has(counter)) counter++; forcedNumbers.set(it, counter); used.add(counter); counter++; }
  }

  for (const it of items) {
    try {
      // noms en mojibake (« NÂ°94 », « Ã©pisode ») : réparés pour l'affichage ; l'URL est laissée telle quelle (résolue à la lecture, lib/remoteUrl.js)
      for (const k of ['name', 'series', 'title', 'group']) if (typeof it[k] === 'string') it[k] = fixMojibake(it[k]);
      if (target === 'live') {
        const catId = await ensureCategory('live', options.category || it.group || 'Import');
        await query(`INSERT INTO streams (name, category_id, sources, logo, epg_channel_id, on_demand, transcode_profile_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [it.name.slice(0, 255), catId, [it.url], it.logo || null, it.tvgId || null, options.on_demand !== false, options.transcode_profile_id || null]);
      } else if (target === 'movie') {
        // catégorie : celle du formulaire, sinon le groupe (group-title / dossier parent) si l'option « catégories depuis les groupes » est active
        const catId = await ensureCategory('movie', options.category || (options.category_from_group !== false ? it.group : null) || 'Films');
        const src = it.url || it.path;
        if (options.skip_existing !== false && (await one('SELECT id FROM movies WHERE source = ANY($1)', [urlVariants(src)]))) { processed++; skipped++; continue; }
        const ext = (path.extname(src.split('?')[0]).slice(1) || 'mp4').toLowerCase();
        let meta = null;
        if (useTmdb) { try { meta = await autoMatchMovie(it.name); } catch (e) { errors.push(`${it.name}: TMDB ${e.message}`); } }
        if (meta) matched++;
        const { title, year } = cleanTitle(it.name);
        const mv = await one(
          `INSERT INTO movies (name, category_id, source, container, tmdb_id, imdb_id, year, plot, poster, backdrop, rating, duration_secs, genre, director, cast_list, trailer, tmdb_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
          [(meta?.name || title || it.name).slice(0, 255), catId, src, ext === 'm3u8' ? 'm3u8' : ext, meta?.tmdb_id ?? null, meta?.imdb_id ?? null, meta?.year ?? year, meta?.plot ?? null,
           meta?.poster ?? it.logo ?? null, meta?.backdrop ?? null, meta?.rating ?? null, meta?.duration_secs ?? null, meta?.genre ?? null, meta?.director ?? null, meta?.cast_list ?? null, meta?.trailer ?? null,
           JSON.stringify(meta?.tmdb_data || {})]);
        if (options.default_bouquets && mv?.id) { const { applyDefaultBouquets } = await import('../lib/content.js'); await applyDefaultBouquets('movie', mv.id).catch(() => {}); }
        if (options.direct_source) await query('UPDATE movies SET direct_source=true WHERE source=$1', [src]);
        // Auto-clôture des demandes d'ajout pour ce TMDB ID
        if (meta?.tmdb_id) closeRequestsByTmdb('add_movie', meta.tmdb_id).catch(() => {});
      } else if (target === 'series') {
        // série / saison / numéro : fournis (CSV, scan), sinon déduits du nom de fichier et des dossiers (…/Mr.Robot/S01/S01.E01.mkv)
        const src = it.url || it.path;
        const det = detectEpisode(it.path || (it.url ? decodeURIComponent(new URL(it.url).pathname) : it.name));
        let ep = it.season && it.episode ? { series: it.series || det?.series || cleanTitle(it.name).title, season: Number(it.season), episode: Number(it.episode), title: it.title || det?.title || null } : det;
        const force = options.force_episodes;
        if (force) { // épisodes forcés : série et saison imposées ; numéros calculés en amont (forcedNumbers)
          const base = path.basename(decodeURIComponent((it.path || it.url || it.name).split('?')[0])).replace(/\.[a-z0-9]{2,4}$/i, '');
          const episode = forcedNumbers.get(it);
          ep = { series: force.series_name || null, season: force.season, episode, title: det?.title || base.replace(/^.*?(?:S\d{1,2}\s*E\d{1,3}|\bE\d{1,3}\b|\b\d{1,3}x\d{1,3}\b|\b[ée]p(?:isode)?\.?\s*\d{1,3}\b)\s*[-_. ]*/i, '').replace(/^\s*\d{1,3}\s*[-_. ]+/, '').replace(/[-_ ]+\s*\d{1,3}\s*$/, '').replace(/\s*\(\d{1,3}\)\s*$/, '').replace(/[._]+/g, ' ').trim() || null };
        }
        if (!ep || !(ep.episode >= 1)) { errors.push(`${it.name}: format SxxEyy non reconnu`); processed++; continue; }
        if (!ep.series && !force) { errors.push(`${it.name}: nom de série introuvable (nom de fichier ou dossier parent)`); processed++; continue; }
        if (!(ep.season >= 0)) ep.season = 1;
        const key = force ? `#forced` : ep.series.toLowerCase();
        let s = seriesCache.get(key);
        if (!s && force) { // série forcée : existante (id), sinon TMDB / nouveau nom
          const { ensureSeries } = await import('./vodFolders.js');
          const catId = await ensureCategory('series', options.category || 'Séries');
          s = await ensureSeries({ series_id: force.series_id, series_name: force.series_name, tmdb_id: force.tmdb_id, category_ids: catId ? [catId] : [], tmdb: useTmdb });
          if (!s) { errors.push(`${it.name}: série forcée introuvable`); processed++; continue; }
          seriesCache.set(key, s);
        }
        if (!s) {
          // série réutilisée si elle existe (même nom nettoyé ou même tmdb_id), sinon créée. Un dossier de saison (S01) n'est jamais une catégorie.
          const { ensureSeries, findSeriesByName } = await import('./vodFolders.js');
          s = await findSeriesByName(ep.series);
          if (!s) {
            const groupCat = options.category_from_group !== false && it.group && !isSeasonDir(it.group) && it.group.toLowerCase() !== key ? it.group : null;
            const catId = await ensureCategory('series', options.category || groupCat || 'Séries');
            s = await ensureSeries({ series_name: ep.series, tmdb_id: it.tmdb_id, category_ids: catId ? [catId] : [], tmdb: useTmdb });
            if (s.tmdb_id) matched++;
          }
          seriesCache.set(key, s);
        }
        if (options.skip_existing !== false && (await one('SELECT id FROM episodes WHERE source = ANY($1)', [urlVariants(src)]))) { processed++; skipped++; continue; }
        const ext = (path.extname(src.split('?')[0]).slice(1) || 'mp4').toLowerCase();
        const em = useTmdb && s.tmdb_id ? await episodeDetails(s.tmdb_id, ep.season, ep.episode) : {};
        const realTitle = String(em.title || ep.title || '').trim().slice(0, 255) || null;
        await query(
          `INSERT INTO episodes (series_id, season, episode, title, source, container, plot, still, duration_secs, air_date, rating, direct_source)
           VALUES ($1,$2,$3,COALESCE($4, $13),$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (series_id, season, episode) DO UPDATE SET source=EXCLUDED.source, container=EXCLUDED.container, title=COALESCE($4, NULLIF(episodes.title, ''), $13), plot=COALESCE(EXCLUDED.plot, episodes.plot), still=COALESCE(EXCLUDED.still, episodes.still), direct_source=EXCLUDED.direct_source`,
          [s.id, ep.season, ep.episode, realTitle, src, ext, em.plot ?? null, em.still ?? null, em.duration_secs ?? null, em.air_date ?? null, em.rating ?? null, !!options.direct_source, episodeTitle(ep.episode)]);
        if (options.default_bouquets && s?.id) { const { applyDefaultBouquets } = await import('../lib/content.js'); await applyDefaultBouquets('series', s.id).catch(() => {}); }
      }
    } catch (e) {
      errors.push(`${it.name}: ${e.message}`.slice(0, 300));
    }
    processed++;
    if (processed % 10 === 0 || processed === items.length) await progress(jobId, { processed, matched, errors: errors.slice(0, 200) });
  }
  for (const t of ['streams', 'movies', 'series']) await query(`UPDATE ${t} SET category_ids = ARRAY[category_id] WHERE category_ids = '{}' AND category_id IS NOT NULL`);
  await progress(jobId, { processed, matched, errors: errors.slice(0, 200), status: 'done', finished_at: new Date() });
  await cacheDelPattern('cat:*');
  sysLog('import', `Import #${jobId} terminé : ${processed} éléments, ${matched} matchés TMDB, ${skipped} déjà présents, ${errors.length} erreurs`);
}

/** Watch folder : importe automatiquement les nouveaux fichiers d'un dossier (films + épisodes SxxEyy). */
let watchRunning = false;
export async function runWatchFolder() {
  if (watchRunning || !getSetting('watch_folder_enabled', false)) return;
  const dir = String(getSetting('watch_folder_path', '') || '');
  if (!dir.startsWith('/')) return;
  watchRunning = true;
  try {
    const items = scanFolder(dir);
    if (!items.length) return;
    const sources = items.map((i) => i.path || i.url);
    const known = new Set([...(await many('SELECT source FROM movies WHERE source = ANY($1)', [sources])), ...(await many('SELECT source FROM episodes WHERE source = ANY($1)', [sources]))].map((r) => r.source));
    const fresh = items.filter((i) => !known.has(i.path || i.url));
    if (!fresh.length) return;
    const catId = getSetting('watch_folder_category_id', null);
    const cat = catId ? (await one('SELECT name FROM categories WHERE id=$1', [catId]))?.name : null;
    const movies = fresh.filter((i) => !i.isEpisode), eps = fresh.filter((i) => i.isEpisode);
    if (movies.length) await createJob({ type: 'watch', target: 'movie', items: movies, options: { category: cat, tmdb: true, skip_existing: true } });
    if (eps.length) await createJob({ type: 'watch', target: 'series', items: eps, options: { category: cat, tmdb: true, skip_existing: true } });
    sysLog('import', `Watch folder : ${movies.length} film(s) et ${eps.length} épisode(s) détectés dans ${dir}`);
  } catch (e) { sysLog('import', `Watch folder : ${e.message}`, { level: 'warn' }); }
  finally { watchRunning = false; }
}

/**
 * Groupe (→ catégorie optionnelle) d'un fichier : dossier parent pour un film ; pour un épisode, le dossier au-dessus
 * de la série (jamais le dossier de saison ni le dossier de la série elle-même), vide s'il n'y en a pas.
 */
function itemGroup(p, parsed) {
  const parts = String(p || '').split('/').filter(Boolean); parts.pop();
  if (!parsed) return parts.at(-1) || '';
  if (parts.length && isSeasonDir(parts.at(-1))) parts.pop();
  if (parts.length && parsed.series && folderName(parts.at(-1)).toLowerCase() === parsed.series.toLowerCase()) parts.pop();
  return parts.at(-1) || '';
}

/** Scan récursif d'un dossier du serveur -> items */
export function scanFolder(dir, { maxFiles = 20000 } = {}) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 6 || out.length >= maxFiles) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (VIDEO_EXT.has(path.extname(e.name).toLowerCase())) {
        const parsed = detectEpisode(p);
        out.push({ name: e.name, path: p, group: itemGroup(p, parsed), isEpisode: !!parsed, season: parsed?.season, episode: parsed?.episode, series: parsed?.series || undefined, title: parsed?.title || undefined });
      }
    }
  };
  walk(path.resolve(dir), 0);
  return out;
}

/** CSV : colonnes acceptées name,url,category,logo,tvg_id,season,episode,series,title */
export function parseCsv(text) {
  const rows = csvParse(text, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true, delimiter: [',', ';', '\t'] });
  return rows.map((r) => ({
    name: r.name || r.title || r.Name || '', url: r.url || r.source || r.URL || r.path || '', group: r.category || r.group || r['group-title'] || '',
    logo: r.logo || r.poster || '', tvgId: r.tvg_id || r['tvg-id'] || '', season: r.season ? Number(r.season) : undefined, episode: r.episode ? Number(r.episode) : undefined, series: r.series || undefined, title: r.episode_title || undefined,
  })).filter((r) => r.name && r.url);
}

export const listJobs = () => many('SELECT j.*, u.username AS created_by_name FROM import_jobs j LEFT JOIN users u ON u.id=j.created_by ORDER BY j.id DESC LIMIT 50');

/**
 * Scanne une ou plusieurs pages web (listing de dossier Apache/Nginx, page HTML avec liens) et
 * récupère les liens de fichiers vidéo, en suivant les sous-dossiers (profondeur max 3).
 * Retourne des items { name, url, group, isEpisode, season, episode, series } prêts pour createJob.
 */
export async function scanUrls(urls, { depth = 3, maxFiles = 5000 } = {}) {
  const out = []; const seen = new Set();
  const visit = async (url, level, group) => {
    if (level > depth || out.length >= maxFiles || seen.has(url)) return;
    seen.add(url);
    let html;
    try {
      const res = await undiciRequest(url, { maxRedirections: 5, headers: { 'user-agent': 'Mozilla/5.0 IPTV-Panel', accept: 'text/html,*/*' }, bodyTimeout: 20000, headersTimeout: 20000 });
      if (res.statusCode >= 400) return;
      const ct = String(res.headers['content-type'] || '');
      if (!ct.includes('text/html') && !ct.includes('xml')) return;
      html = await res.body.text();
    } catch { return; }
    const base = new URL(url);
    const links = [...html.matchAll(/href\s*=\s*["']([^"'#?]+)(\?[^"']*)?["']/gi)].map((m) => m[1] + (m[2] || ''));
    for (const raw of links) {
      let abs; try { abs = new URL(raw, base).toString(); } catch { continue; }
      if (!abs.startsWith(base.origin)) continue; // on reste sur le même hôte
      const pathname = decodeURIComponent(new URL(abs).pathname);
      const ext = path.extname(pathname.split('?')[0]).toLowerCase();
      if (VIDEO_EXT.has(ext)) {
        if (seen.has(abs)) continue; seen.add(abs);
        const name = path.basename(pathname);
        const parsed = detectEpisode(pathname);
        out.push({ name, url: abs, group: parsed ? itemGroup(pathname, parsed) : (group || path.basename(path.dirname(pathname))), isEpisode: !!parsed, season: parsed?.season, episode: parsed?.episode, series: parsed?.series || undefined, title: parsed?.title || undefined });
      } else if (abs.endsWith('/') && abs.length > url.length && !/\.\.\//.test(raw) && !/^\?/.test(raw)) {
        await visit(abs, level + 1, decodeURIComponent(path.basename(abs.replace(/\/$/, ''))));
      }
    }
  };
  for (const u of urls) await visit(u.trim(), 0, null);
  return out;
}

/** Numéro d'épisode dans un nom de fichier (épisodes forcés) : SxxEyy, Eyy, 1x05, « Ep 5 », « Episode 05 », « 05 - titre », « - 05 » ; null si rien */
export function forcedEpisodeNumber(base, det) {
  if (det?.episode >= 1) return det.episode;
  const pats = [/\bS\d{1,2}\s*E(\d{1,3})\b/i, /\b\d{1,2}x(\d{1,3})\b/i, /\bE(\d{1,3})\b/i, /\b[ée]p(?:isode)?\.?\s*(\d{1,3})\b/i, /^\s*(\d{1,3})\s*[-_. ]/, /[-_ ]\s*(\d{1,3})\s*$/, /\((\d{1,3})\)\s*$/];
  for (const re of pats) { const m = re.exec(base); if (m) { const n = Number(m[1]); if (n >= 1 && n < 1000) return n; } }
  return null;
}
