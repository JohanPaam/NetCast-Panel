// Qualité adaptative (3.11.0) : une source HLS « maîtresse » qui propose plusieurs qualités est recopiée qualité par qualité, sans réencodage.
// Le flux principal (index.m3u8) reste la qualité la plus haute : sortie TS, catch-up, relais et lecteur web ne changent pas.
// Les autres qualités sont écrites dans hls/<id>/q<n>/ par le même FFmpeg (même point de départ, mêmes numéros de segments),
// et les lecteurs HLS reçoivent une playlist maîtresse qui les liste : c'est le lecteur qui choisit et change de qualité.
import fs from 'node:fs';
import path from 'node:path';

export const ABR_MAX = 6;

/** Playlist maîtresse → variantes [{ program (rang dans la source = programme FFmpeg), bandwidth, resolution, codecs, height }] ; [] si ce n'est pas une playlist maîtresse */
export function parseMaster(text) {
  const out = []; const lines = String(text || '').split(/\r?\n/); let program = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^#EXT-X-STREAM-INF:(.*)$/.exec(lines[i].trim()); if (!m) continue;
    let uri = ''; for (let j = i + 1; j < lines.length; j++) { const l = lines[j].trim(); if (l && !l.startsWith('#')) { uri = l; break; } }
    if (!uri) continue;
    const attr = (k) => { const a = new RegExp(`(?:^|,)${k}=("[^"]*"|[^,]*)`, 'i').exec(m[1]); return a ? a[1].replace(/^"|"$/g, '') : ''; };
    const resolution = attr('RESOLUTION'); const height = Number(resolution.split('x')[1]) || 0;
    out.push({ program: program++, bandwidth: Number(attr('BANDWIDTH')) || 0, resolution, height, codecs: attr('CODECS') });
  }
  return out;
}

/**
 * Qualités retenues, de la plus haute à la plus basse : q = 0 pour la plus haute (flux principal), 1…n pour les suivantes.
 * Moins de deux qualités vidéo = pas d'adaptatif. Les variantes audio seules (sans résolution) sont ignorées quand il y a de la vidéo.
 */
export function pickRenditions(variants) {
  const video = variants.filter((v) => v.height > 0); const list = (video.length >= 2 ? video : []).slice().sort((a, b) => b.bandwidth - a.bandwidth || b.height - a.height).slice(0, ABR_MAX);
  return list.map((v, q) => ({ q, ...v }));
}

/** Lit la source et renvoie ses qualités (liste vide : source non HLS, injoignable ou à une seule qualité) */
export async function sourceRenditions(url, { userAgent, headers } = {}) {
  if (!/^https?:\/\//i.test(String(url))) return [];
  const r = await fetch(url, { headers: { 'user-agent': userAgent || 'VLC/3.0.20 LibVLC/3.0.20', ...(headers || {}) }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = (await r.text()).slice(0, 200000);
  return text.startsWith('#EXTM3U') ? pickRenditions(parseMaster(text)) : [];
}

export const labelOf = (r) => `${r.height ? r.height + 'p' : 'audio'} ${(r.bandwidth / 1e6).toFixed(1)} Mbit/s`;
export const abrFile = (dir) => path.join(dir, 'abr.json');
export const writeAbr = (dir, renditions) => { try { if (renditions?.length >= 2) fs.writeFileSync(abrFile(dir), JSON.stringify({ renditions })); else fs.unlinkSync(abrFile(dir)); } catch {} };

/** Playlist maîtresse servie aux lecteurs : une entrée par qualité prête ; url(q) = adresse de la playlist de cette qualité */
export function masterPlaylist(renditions, url) {
  return ['#EXTM3U', '#EXT-X-VERSION:3', ...renditions.flatMap((r) => [`#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth}${r.resolution ? `,RESOLUTION=${r.resolution}` : ''}${r.codecs ? `,CODECS="${r.codecs}"` : ''}`, url(r.q)]), ''].join('\n');
}
