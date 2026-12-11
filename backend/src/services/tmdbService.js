// Client TMDB : recherche + détails films / séries / épisodes, avec cache Redis.
import { request as undiciRequest } from 'undici';
import { getSetting } from '../lib/settings.js';
import { cacheGet } from '../lib/redis.js';

const BASE = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';

async function tmdb(pathname, params = {}) {
  const key = getSetting('tmdb_api_key', '');
  if (!key) throw new Error('Clé API TMDB non configurée (Paramètres)');
  const url = new URL(BASE + pathname);
  url.searchParams.set('api_key', key);
  url.searchParams.set('language', getSetting('tmdb_language', 'fr-FR'));
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  return cacheGet(`tmdb:${url.pathname}?${url.searchParams}`, 6 * 3600, async () => {
    const res = await undiciRequest(url, { headers: { accept: 'application/json' } });
    const body = await res.body.json();
    if (res.statusCode >= 400) throw new Error(body.status_message || `TMDB HTTP ${res.statusCode}`);
    return body;
  });
}

const img = (p, size = 'w500') => (p ? `${IMG}${size}${p}` : null);

const TAGS_RE = /\b(1080p|720p|2160p|4k|uhd|hdr|bluray|brrip|webrip|web-dl|webdl|hdtv|x264|x265|h264|h265|hevc|aac|ac3|dts|multi|vff|vfq|vf|vostfr|truefrench|french|subfrench|proper|repack|remux|dvdrip)\b.*$/i;
/** Nettoie un nom de fichier / titre M3U : "Avatar.2009.1080p.BluRay.x264-GRP" -> { title:"Avatar", year:2009 } */
export function cleanTitle(raw) {
  let s = String(raw || '').replace(/\.(mkv|mp4|avi|mov|m4v|ts|webm)$/i, '').replace(/[._]/g, ' ');
  s = s.replace(/^(FR|EN|VF|VOSTFR|VOST|MULTI|\[.*?\])\s*[-|:]\s*/i, '');
  let year = null;
  const ym = /[\(\[]?((19|20)\d{2})[\)\]]?/.exec(s);
  if (ym) { year = Number(ym[1]); s = s.slice(0, ym.index); }
  s = s.replace(TAGS_RE, '');
  s = s.replace(/[-|:]\s*$/, '').replace(/\s+/g, ' ').trim();
  return { title: s, year };
}

/**
 * Série découpée en volumes : « Les Contes de la Crypte-Vol 3 », « Nom - Volume 2 », « Nom Saison 4 », « Nom (Tome 2) » → { series: 'Nom', season: 3 }.
 * Sans cela, chaque volume devenait une série à part (3.11.1). season = null quand le nom ne porte pas de numéro de volume.
 */
export function splitVolume(name) {
  const m = /^(.+?)[\s._-]*[\[(]?\s*(?:vol(?:ume)?|saison|season|tome)\.?\s*(\d{1,2})\s*[\])]?$/i.exec(String(name || '').trim());
  return m && m[1].trim() ? { series: m[1].trim(), season: Number(m[2]) } : { series: String(name || '').trim(), season: null };
}
/** Applique splitVolume : le numéro de volume devient la saison, sauf si le fichier porte déjà une vraie saison (autre que 1) */
const withVolume = (series, season) => { const v = splitVolume(series); return v.season == null ? { series, season } : { series: v.series, season: season == null || season === 1 ? v.season : season }; };

/** Nom de série vide ou sans signification (« episode », « ep », « e »…) */
const EMPTY_SERIES = /^(?:episode|épisode|episodes|ep|e|s|saison|season)?$/i;
const stripExt = (s) => String(s || '').replace(/\.(mkv|mp4|avi|mov|m4v|ts|webm|mpg|mpeg|wmv|flv)$/i, '');
/**
 * Détecte "Nom S01E02" / "Nom S01.E02" / "S01 E01" / "S1E1" / "Nom 1x02" / "Nom - Saison 1 Episode 2" / "Episode 3" / "E03".
 * Retourne { series, season, episode, title } — series = '' si le nom ne contient pas de série, season = null si absente.
 */
export function parseEpisode(raw) {
  const s = stripExt(raw);
  let m = /^(.*?)[\s._-]*S(\d{1,2})[\s._-]*E(\d{1,3})(?:[\s._-]*(.*))?$/i.exec(s);
  if (!m) m = /^(.*?)[\s._-]*(\d{1,2})x(\d{1,3})(?:[\s._-]*(.*))?$/i.exec(s);
  if (!m) m = /^(.*?)[\s._-]*(?:saison|season)\s*(\d{1,2})[\s._-]*(?:episode|épisode|ep|e)\s*(\d{1,3})(?:[\s._-]*(.*))?$/i.exec(s);
  let season = null;
  if (!m) {
    // numéro seul : « Episode 3 », « Ep.03 », « E03 » (au moins 2 chiffres pour la forme courte, pour ne pas confondre « Wall-E 2 »)
    const n = /^(.*?)(?:^|[\s._-])(?:(?:episode|épisode|ep)[\s._-]*(\d{1,3})|E(\d{2,3}))(?:[\s._-]+(.*))?$/i.exec(s);
    if (!n) return null;
    m = [n[0], n[1], null, n[2] || n[3], n[4]];
  } else season = Number(m[2]);
  let series = cleanTitle(m[1]).title;
  if (EMPTY_SERIES.test(series)) series = '';
  ({ series, season } = withVolume(series, season));
  return { series, season, episode: Number(m[3]), title: (m[4] || '').replace(/[._]/g, ' ').replace(TAGS_RE, '').replace(/^[\s\-–]+/, '').replace(/[\s\-–]+$/, '').trim() || null };
}

/** Dossier de saison : « S01 », « S1 », « Season 1 », « Saison 1 » */
export const SEASON_DIR_RE = /^(?:season|saison|s)\s*[._-]?\s*(\d{1,2})$/i;
export const isSeasonDir = (name) => SEASON_DIR_RE.test(String(name || '').trim());
/** Nom lisible d'un dossier : points / underscores → espaces, tags qualité retirés */
export const folderName = (dir) => { const raw = String(dir || '').trim(); if (!raw) return ''; return cleanTitle(raw).title || raw.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim(); };

/**
 * Analyse le chemin complet d'un fichier (chemin local ou pathname d'URL décodé) :
 * nom de série pris dans le nom de fichier, sinon dans le dossier parent au-dessus du dossier de saison
 * (…/Mr.Robot/S01/S01.E01.mkv → « Mr Robot ») ou dans le dossier parent lui-même s'il n'est pas un dossier de saison.
 * Retourne null si le nom de fichier n'a pas de numéro d'épisode.
 * { series, season, episode, title, series_from_folder, season_dir }
 */
export function detectEpisode(filePath) {
  const parts = String(filePath || '').split('?')[0].split('/').filter(Boolean);
  const name = parts.pop() || '';
  const parsed = parseEpisode(name);
  if (!parsed) return null;
  const parent = parts.at(-1) || '', grand = parts.at(-2) || '';
  const sd = SEASON_DIR_RE.exec(parent.trim());
  let series = parsed.series, fromFolder = false;
  if (!series) { series = folderName(sd ? grand : parent); fromFolder = !!series; }
  if (EMPTY_SERIES.test(series) || isSeasonDir(series)) { series = ''; fromFolder = false; }
  let season = parsed.season ?? (sd ? Number(sd[1]) : null);
  if (fromFolder) ({ series, season } = withVolume(series, season)); // dossier « Nom-Vol 3 » : volume = saison
  season = season ?? 1;
  return { series, season, episode: parsed.episode, title: parsed.title, series_from_folder: fromFolder, season_dir: !!sd };
}
/** Titre d'épisode jamais vide : titre fourni / TMDB / déduit du nom, sinon « Épisode N » */
export const episodeTitle = (episode, ...candidates) => { for (const c of candidates) { const s = String(c || '').trim(); if (s) return s.slice(0, 255); } return `Épisode ${Number(episode) || 1}`; };

export async function searchMovie(title, year) {
  const r = await tmdb('/search/movie', { query: title, year });
  return (r.results || []).slice(0, 8).map((m) => ({ tmdb_id: m.id, title: m.title, original_title: m.original_title, year: m.release_date ? Number(m.release_date.slice(0, 4)) : null, poster: img(m.poster_path, 'w342'), rating: m.vote_average, plot: m.overview }));
}
export async function searchSeries(title, year) {
  const r = await tmdb('/search/tv', { query: title, first_air_date_year: year });
  return (r.results || []).slice(0, 8).map((m) => ({ tmdb_id: m.id, title: m.name, original_title: m.original_name, year: m.first_air_date ? Number(m.first_air_date.slice(0, 4)) : null, poster: img(m.poster_path, 'w342'), rating: m.vote_average, plot: m.overview }));
}

/** Détails complets d'un film -> champs de la table movies */
export async function movieDetails(tmdbId) {
  const m = await tmdb(`/movie/${tmdbId}`, { append_to_response: 'credits,videos,external_ids' });
  const trailer = (m.videos?.results || []).find((v) => v.site === 'YouTube' && v.type === 'Trailer');
  return {
    tmdb_id: m.id, imdb_id: m.imdb_id || m.external_ids?.imdb_id || null, name: m.title, year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
    plot: m.overview, poster: img(m.poster_path), backdrop: img(m.backdrop_path, 'w1280'), rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : null,
    duration_secs: m.runtime ? m.runtime * 60 : null, genre: (m.genres || []).map((g) => g.name).join(', '),
    director: (m.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name).join(', '),
    cast_list: (m.credits?.cast || []).slice(0, 10).map((c) => c.name).join(', '),
    trailer: trailer ? trailer.key : null,
    tmdb_data: { original_title: m.original_title, release_date: m.release_date, tagline: m.tagline, countries: (m.production_countries || []).map((c) => c.iso_3166_1) },
  };
}

/** Détails d'une série -> champs de la table series (+ liste des saisons) */
export async function seriesDetails(tmdbId) {
  const s = await tmdb(`/tv/${tmdbId}`, { append_to_response: 'credits,external_ids' });
  return {
    tmdb_id: s.id, name: s.name, year: s.first_air_date ? Number(s.first_air_date.slice(0, 4)) : null, release_date: s.first_air_date || null,
    plot: s.overview, poster: img(s.poster_path), backdrop: img(s.backdrop_path, 'w1280'), rating: s.vote_average ? Math.round(s.vote_average * 10) / 10 : null,
    genre: (s.genres || []).map((g) => g.name).join(', '), cast_list: (s.credits?.cast || []).slice(0, 10).map((c) => c.name).join(', '),
    director: (s.created_by || []).map((c) => c.name).join(', '),
    tmdb_data: { original_name: s.original_name, seasons: (s.seasons || []).map((x) => ({ season_number: x.season_number, episode_count: x.episode_count, poster: img(x.poster_path, 'w342') })), status: s.status },
  };
}

/** Détails d'un épisode */
export async function episodeDetails(tmdbId, season, episode) {
  try {
    const e = await tmdb(`/tv/${tmdbId}/season/${season}/episode/${episode}`);
    return { title: e.name, plot: e.overview, still: img(e.still_path, 'w500'), air_date: e.air_date || null, rating: e.vote_average ? Math.round(e.vote_average * 10) / 10 : null, duration_secs: e.runtime ? e.runtime * 60 : null };
  } catch { return {}; }
}

/** Auto-match : meilleur résultat pour un titre nettoyé (film) */
export async function autoMatchMovie(rawName) {
  const { title, year } = cleanTitle(rawName);
  if (!title) return null;
  let results = await searchMovie(title, year);
  if (!results.length && year) results = await searchMovie(title);
  return results[0] ? movieDetails(results[0].tmdb_id) : null;
}
export async function autoMatchSeries(rawName) {
  const { title, year } = cleanTitle(rawName);
  if (!title) return null;
  let results = await searchSeries(title, year);
  if (!results.length && year) results = await searchSeries(title);
  return results[0] ? seriesDetails(results[0].tmdb_id) : null;
}
