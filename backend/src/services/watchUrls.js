// Pages web surveillées : découverte de nouveaux fichiers vidéo (films en direct source) -> boîte de réception VOD
// (ou ajout automatique avec titre deviné + TMDB si auto_add).
import { many, one, query } from '../db/pool.js';
import { scanUrls, createJob } from './vodImport.js';
import { sysLog } from '../lib/logger.js';
import { cleanTitle, detectEpisode } from './tmdbService.js';

export const DEFAULT_IGNORE = '^(playlist|index|master|stream|chunklist)[^/]*\\.m3u8$|maintenance|mise.?[aà].?jour|\\bmaj\\b|\\bupdate\\b|\\bsample\\b|\\btrailer\\b|\\btest\\b|\\bbande.?annonce\\b';
/** Comparaison d'URL tolérante : « Wayward%20Pines » et « Wayward Pines » désignent le même fichier (encodage différent selon la source) */
export const normUrl = (u) => { let x = String(u || '').trim(); try { x = decodeURIComponent(x); } catch {} return x.replace(/\/+$/, '').toLowerCase(); };
const variants = (u) => { const out = new Set([u]); try { const d = decodeURIComponent(u); out.add(d); out.add(encodeURI(d)); } catch {} try { out.add(encodeURI(u)); } catch {} return [...out]; };
/** Sources déjà connues (films, épisodes, boîte VOD) pour une liste d'URL, comparées en forme normalisée */
/** Nom de fichier normalisé d'une URL / d'un chemin (décodé, minuscules, sans query) — un même fichier déplacé dans un autre dossier reste reconnu */
export const baseName = (u) => { let x = String(u || '').split('?')[0]; try { x = decodeURIComponent(x); } catch {} return x.split('/').pop().trim().toLowerCase(); };
export async function knownUrls(urls) {
  const all = [...new Set(urls.flatMap(variants))];
  const rows = all.length ? [
    ...(await many('SELECT source AS u FROM movies WHERE source = ANY($1)', [all])),
    ...(await many('SELECT source AS u FROM episodes WHERE source = ANY($1)', [all])),
    ...(await many('SELECT url AS u FROM vod_inbox WHERE url = ANY($1)', [all])),
  ] : [];
  return new Set(rows.map((r) => normUrl(r.u)));
}
/** Clé « série|saison|numéro » d'un élément (série nettoyée, insensible à la casse) */
export const episodeKey = (series, season, episode) => `${String(series || '').replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()}|${Number(season)}|${Number(episode)}`;
/** Série / saison / numéro d'un élément (scan ou boîte) : champs fournis, sinon déduits de l'URL (…/Mr.Robot/S01/S01.E01.mkv) */
export function episodeOf(i) {
  const series = i.series || i.series_name, season = i.season, episode = i.episode;
  if (series && episode != null) return { series, season: season ?? 1, episode: Number(episode) };
  let p = i.file_path || '';
  if (!p && i.url) { try { p = decodeURIComponent(new URL(i.url).pathname); } catch { p = i.url.split('?')[0]; } }
  const d = detectEpisode(p);
  return d && d.series && d.episode >= 1 ? { series: d.series, season: d.season ?? 1, episode: d.episode, title: d.title } : null;
}
/**
 * Épisodes déjà présents dans le panel pour une liste d'éléments { series|series_name, season, episode, url|file_path } :
 * une seule requête pour toutes les séries candidates (nom identique nettoyé ou similarité >= 0,6). Retourne un Set de clés episodeKey.
 */
export async function knownEpisodeKeys(items) { return new Map([...(await existingEpisodes(items))].map(([k, v]) => [k, v])); }
/**
 * Épisodes déjà présents pour une liste d'éléments : Map clé episodeKey → { id, source, series_name } (série identique nettoyée,
 * similarité >= 0,6, ou nom déduit contenu dans le nom en base : « Andor » ⊂ « Star Wars : Andor »).
 */
export async function existingEpisodes(items) {
  const eps = items.map(episodeOf).filter(Boolean);
  const names = [...new Set(eps.map((e) => episodeKey(e.series, 0, 0).split('|')[0]).filter(Boolean))];
  if (!names.length) return new Map();
  const rows = await many(`SELECT n.name AS cand, e.id, e.source, e.season, e.episode, s.name AS series_name,
        (lower(trim(regexp_replace(regexp_replace(s.name, '[._]', ' ', 'g'), '\\s+', ' ', 'g'))) = n.name) AS exact
      FROM unnest($1::text[]) AS n(name)
      JOIN series s ON lower(trim(regexp_replace(regexp_replace(s.name, '[._]', ' ', 'g'), '\\s+', ' ', 'g'))) = n.name OR similarity(s.name, n.name) >= 0.6
        OR (length(n.name) >= 4 AND (' ' || lower(regexp_replace(regexp_replace(s.name, '[._:\\-]', ' ', 'g'), '\\s+', ' ', 'g')) || ' ') LIKE ('% ' || n.name || ' %'))
      JOIN episodes e ON e.series_id = s.id`, [names]).catch(() => []);
  const m = new Map();
  for (const r of rows) { const k = `${r.cand}|${r.season}|${r.episode}`; const cur = m.get(k); if (!cur || (r.exact && !cur.exact)) m.set(k, { id: r.id, source: r.source, series_name: r.series_name, exact: !!r.exact }); }
  return m;
}
/** Dossier « série » d'un lien : dernier segment du chemin qui n'est pas un dossier de saison (S01, Season 2, Saison 3) ni le fichier */
const seriesFolder = (u) => {
  let p = String(u || '').split('?')[0]; try { p = decodeURIComponent(p); } catch {}
  const segs = p.replace(/^https?:\/\/[^/]+/i, '').split('/').filter(Boolean); segs.pop();
  while (segs.length && /^(s\d{1,2}|season\s*\d+|saison\s*\d+|\d{1,2})$/i.test(segs[segs.length - 1])) segs.pop();
  return (segs.pop() || '').replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
};
/** Épisodes en base portant le même nom de fichier (dossier différent) : Map nom de fichier normalisé → { id, source, series_name } */
export async function existingByFilename(urls) {
  const names = [...new Set(urls.map(baseName).filter((n) => n.length >= 12))];
  if (!names.length) return new Map();
  const rows = await many(`SELECT e.id, e.source, s.name AS series_name FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.source IS NOT NULL`).catch(() => []);
  const m = new Map(); const want = new Set(names);
  for (const r of rows) { const bn = baseName(r.source); if (want.has(bn) && !m.has(bn)) m.set(bn, { id: r.id, source: r.source, series_name: r.series_name }); }
  return m;
}
/**
 * Pour un élément : l'épisode existant sous un AUTRE lien (même série + saison + numéro, ou même nom de fichier), sinon null.
 * Un lien strictement identique (ou identique à l'encodage près) n'est pas un « lien différent » : il est traité comme déjà connu.
 */
export function existingFor(i, epMap, fileMap) {
  const url = i.url || i.file_path || '';
  const e = episodeOf(i);
  let hit = e ? epMap.get(episodeKey(e.series, e.season, e.episode)) : null;
  // série reconnue par similarité / inclusion seulement (« Lost » ⊂ « Lost in Space ») : il faut une preuve supplémentaire —
  // même dossier de série, ou même nom de fichier — sinon on ne conclut pas à un doublon
  if (hit && !hit.exact) { const sameFolder = seriesFolder(url) && seriesFolder(url) === seriesFolder(hit.source); const sameFile = baseName(url) === baseName(hit.source); if (!sameFolder && !sameFile) hit = null; }
  if (!hit) hit = fileMap.get(baseName(url)) || null;
  if (!hit) return null;
  return normUrl(hit.source) === normUrl(url) ? null : hit;
}
/** Élément déjà connu par son épisode (série + saison + numéro existants) ? */
export const isKnownEpisode = (i, keys) => { const e = episodeOf(i); return !!(e && keys.has(episodeKey(e.series, e.season, e.episode))); };

/** Nettoyage : les éléments « à valider » dont le fichier existe déjà (film / épisode, même URL sous un autre encodage, ou même série + saison + numéro) passent en « ajouté » */
export async function purgeKnownPending(watchUrlId = null) {
  const rows = await many(`SELECT id, url, file_path, series_name, season, episode, is_episode, existing_episode_id FROM vod_inbox WHERE status = 'pending' AND url IS NOT NULL${watchUrlId ? ' AND watch_url_id = $1' : ''}`, watchUrlId ? [watchUrlId] : []);
  if (!rows.length) return 0;
  const all = [...new Set(rows.flatMap((r) => variants(r.url)))];
  const known = new Set([
    ...(await many('SELECT source AS u FROM movies WHERE source = ANY($1)', [all])),
    ...(await many('SELECT source AS u FROM episodes WHERE source = ANY($1)', [all])),
  ].map((r) => normUrl(r.u)));
  const dup = rows.filter((r) => known.has(normUrl(r.url))).map((r) => r.id);
  if (dup.length) await query(`UPDATE vod_inbox SET status = 'added' WHERE id = ANY($1)`, [dup]);
  // épisode déjà présent sous un autre lien → « lien différent » (l'admin remplace ou ignore)
  const rest = rows.filter((r) => !dup.includes(r.id) && r.is_episode);
  if (rest.length) {
    const epMap = await existingEpisodes(rest); const fileMap = await existingByFilename(rest.map((r) => r.url));
    for (const r of rest) { const ex = existingFor(r, epMap, fileMap); if (ex && (r.existing_episode_id !== ex.id)) await query(`UPDATE vod_inbox SET existing_episode_id=$2, existing_source=$3 WHERE id=$1`, [r.id, ex.id, ex.source]); else if (!ex && r.existing_episode_id) await query(`UPDATE vod_inbox SET existing_episode_id=NULL, existing_source=NULL WHERE id=$1`, [r.id]); }
  }
  return dup.length;
}
/** Titre deviné affiché dans la boîte : « Mr Robot S01E01 » pour un épisode (série depuis le dossier si besoin), titre nettoyé sinon */
const guessedName = (i) => {
  if (i.isEpisode && i.series && i.episode != null) return `${i.series} S${String(i.season ?? 1).padStart(2, '0')}E${String(i.episode).padStart(2, '0')}${i.title ? ` ${i.title}` : ''}`.slice(0, 255);
  return (cleanTitle(i.name).title || i.name).slice(0, 255);
};
let running = false;
export async function scanWatchUrl(w) {
  const purged = await purgeKnownPending(w.id).catch(() => 0);
  if (purged) sysLog('import', `Page surveillée « ${w.label || w.url} » : ${purged} élément(s) déjà présent(s) dans le panel retiré(s) de la boîte de réception`);
  const items = await scanUrls([w.url], { depth: Number(w.depth) || 3 });
  // fichiers techniques à ne jamais proposer (playlist.m3u8, maintenance, mise à jour, sample, trailer…) : réglage inbox_ignore_pattern
  const { getSetting } = await import('../lib/settings.js');
  let ignoreRe = null; try { const p = getSetting('inbox_ignore_pattern', DEFAULT_IGNORE); if (p) ignoreRe = new RegExp(p, 'i'); } catch { ignoreRe = new RegExp(DEFAULT_IGNORE, 'i'); }
  const isJunk = (i) => { if (!ignoreRe) return false; const file = decodeURIComponent((i.url || '').split('?')[0].split('/').pop() || ''); return ignoreRe.test(file) || ignoreRe.test(i.name || ''); };
  const wanted = items.filter((i) => !isJunk(i) && ((w.target === 'both') || (w.target === 'series' ? i.isEpisode : !i.isEpisode)));
  if (!wanted.length) { await query('UPDATE watch_urls SET last_scan_at=now(), last_found=0 WHERE id=$1', [w.id]); return { found: 0, added: 0 }; }
  const urls = wanted.map((i) => i.url);
  const known = await knownUrls(urls);
  const fresh = wanted.filter((i) => !known.has(normUrl(i.url)));
  // épisodes déjà présents sous un autre lien : proposés comme « lien différent » (remplacer / ignorer), jamais ajoutés automatiquement
  const epMap = await existingEpisodes(fresh.filter((i) => i.isEpisode)); const fileMap = await existingByFilename(fresh.map((i) => i.url));
  const exOf = (i) => (i.isEpisode ? existingFor(i, epMap, fileMap) : null);
  let added = 0;
  const epFields = (i) => (i.isEpisode ? [i.series || null, i.season ?? null, i.episode ?? null] : [null, null, null]);
  if (fresh.length) {
    if (w.auto_add) {
      const cat = w.category_id ? (await one('SELECT name FROM categories WHERE id=$1', [w.category_id]))?.name : null;
      const movies = fresh.filter((i) => !i.isEpisode), eps = fresh.filter((i) => i.isEpisode && !exOf(i));
      for (const i of fresh.filter((x) => x.isEpisode && exOf(x))) { const ex = exOf(i); await query(`INSERT INTO vod_inbox (watch_url_id, url, guessed_name, is_episode, series_name, season, episode, existing_episode_id, existing_source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (url) DO NOTHING`, [w.id, i.url, guessedName(i), true, ...epFields(i), ex.id, ex.source]); }
      if (movies.length) await createJob({ type: 'watch_url', target: 'movie', items: movies, options: { category: cat, tmdb: true, direct_source: true, skip_existing: true, default_bouquets: true } });
      if (eps.length) await createJob({ type: 'watch_url', target: 'series', items: eps, options: { category: cat, category_from_group: false, tmdb: true, direct_source: true, skip_existing: true, default_bouquets: true } });
      for (const i of fresh.filter((x) => !(x.isEpisode && exOf(x)))) await query(`INSERT INTO vod_inbox (watch_url_id, url, guessed_name, is_episode, status, series_name, season, episode) VALUES ($1,$2,$3,$4,'added',$5,$6,$7) ON CONFLICT (url) DO NOTHING`, [w.id, i.url, guessedName(i), !!i.isEpisode, ...epFields(i)]);
      added = fresh.length;
    } else {
      for (const i of fresh) { const ex = exOf(i); await query(`INSERT INTO vod_inbox (watch_url_id, url, guessed_name, is_episode, series_name, season, episode, existing_episode_id, existing_source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (url) DO NOTHING`, [w.id, i.url, guessedName(i), !!i.isEpisode, ...epFields(i), ex?.id ?? null, ex?.source ?? null]); }
    }
    sysLog('import', `Page surveillée « ${w.label || w.url} » : ${fresh.length} nouveau(x) fichier(s)${w.auto_add ? ' ajouté(s) automatiquement' : ' en attente dans la boîte de réception VOD'}`);
  }
  await query('UPDATE watch_urls SET last_scan_at=now(), last_found=$2 WHERE id=$1', [w.id, fresh.length]);
  return { found: fresh.length, added };
}

/** Diagnostic d'une page surveillée : ce que le scan voit et pourquoi chaque fichier est retenu ou écarté */
export async function diagnoseWatchUrl(w) {
  const { request: undiciRequest } = await import('undici');
  const out = { url: w.url, depth: Number(w.depth) || 3, target: w.target, http: null, content_type: null, links_total: 0, video_found: 0, junk: [], wrong_type: [], known: [], known_episode: [], fresh: [], error: null };
  try {
    const res = await undiciRequest(w.url, { maxRedirections: 5, headers: { 'user-agent': 'Mozilla/5.0 IPTV-Panel', accept: 'text/html,*/*' }, bodyTimeout: 20000, headersTimeout: 20000 });
    out.http = res.statusCode; out.content_type = String(res.headers['content-type'] || '');
    const html = await res.body.text(); out.links_total = (html.match(/href\s*=/gi) || []).length; out.html_bytes = html.length;
    if (res.statusCode >= 400) out.error = `HTTP ${res.statusCode}`;
    else if (!out.content_type.includes('text/html') && !out.content_type.includes('xml')) out.error = `Content-Type ${out.content_type || 'inconnu'} : la page n'est pas du HTML, le panel ne peut pas y lire de liens`;
  } catch (e) { out.error = e.message; return out; }
  const items = await scanUrls([w.url], { depth: out.depth });
  out.video_found = items.length;
  const { getSetting } = await import('../lib/settings.js');
  let ignoreRe = null; try { const p = getSetting('inbox_ignore_pattern', DEFAULT_IGNORE); if (p) ignoreRe = new RegExp(p, 'i'); } catch { ignoreRe = new RegExp(DEFAULT_IGNORE, 'i'); }
  const urls = items.map((i) => i.url);
  const known = urls.length ? await knownUrls(urls) : new Set();
  const epKeys = await existingEpisodes(items.filter((i) => i.isEpisode)); const fileMapD = await existingByFilename(urls);
  for (const i of items) {
    const file = decodeURIComponent((i.url || '').split('?')[0].split('/').pop() || '');
    const label = i.isEpisode && i.series ? `${file}  →  ${i.series} S${String(i.season ?? 1).padStart(2, '0')}E${String(i.episode).padStart(2, '0')}` : file;
    if (ignoreRe && (ignoreRe.test(file) || ignoreRe.test(i.name || ''))) { out.junk.push(file); continue; }
    if (!((w.target === 'both') || (w.target === 'series' ? i.isEpisode : !i.isEpisode))) { out.wrong_type.push(file); continue; }
    if (known.has(normUrl(i.url))) { out.known.push(label); continue; }
    if (i.isEpisode && existingFor(i, epKeys, fileMapD)) { out.known_episode.push(label + '  (lien différent : ' + (existingFor(i, epKeys, fileMapD).source || '') + ')'); continue; }
    out.fresh.push(label);
  }
  out.ignore_pattern = getSetting('inbox_ignore_pattern', DEFAULT_IGNORE);
  return out;
}

export async function scanAllWatchUrls() {
  if (running) return; running = true;
  try { for (const w of await many('SELECT * FROM watch_urls WHERE enabled = true ORDER BY id')) { try { await scanWatchUrl(w); } catch (e) { sysLog('import', `Page surveillée ${w.url} : ${e.message}`, { level: 'warn' }); } } }
  finally { running = false; }
}
