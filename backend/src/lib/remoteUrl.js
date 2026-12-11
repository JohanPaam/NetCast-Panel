// Liens VOD distants (films / épisodes sur un serveur HTTP) : encodage et réparation des caractères « cassés ».
// Problème typique : un nom de fichier contenant « N°94 » enregistré en mojibake (« NÂ°94 », UTF-8 relu en Latin-1) ou non
// encodé (parenthèses, °, accents). Le serveur d'origine attend l'URL percent-encodée de l'un des deux (vrai nom ou nom
// mojibake). On teste les candidats (requête Range 0-0) et on mémorise celui qui répond (6 h).
import crypto from 'node:crypto';
import { request as undiciRequest } from 'undici';
import { redis } from './redis.js';
import { getSetting } from './settings.js';

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
/** Percent-encode propre de chaque segment du chemin (sans double-encoder ce qui l'est déjà) ; la query est conservée */
export function encodeUrlPath(url) {
  const m = /^(https?:\/\/[^/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(String(url || '').trim());
  if (!m) return String(url || '').trim();
  const path = m[2].split('/').map((seg) => encodeURIComponent(safeDecode(seg))).join('/');
  return m[1] + path + (m[3] || '');
}
// ---- mojibake : UTF-8 relu en Windows-1252 / Latin-1 (« Ã© » = é, « Â° » = °, « â€™ » = ’, « â€‹ » = espace invisible)
const CP1252 = new Map(); // caractère → octet d'origine (0x80-0xFF)
{ const dec = new TextDecoder('windows-1252'); for (let b = 0x80; b <= 0xFF; b++) { const ch = dec.decode(Uint8Array.of(b)); if (!CP1252.has(ch)) CP1252.set(ch, b); } }
const byteOf = (ch) => { const c = ch.codePointAt(0); if (c < 0x80) return c; if (c >= 0x80 && c <= 0x9F) return c; /* contrôle C1 brut */ return CP1252.get(ch) ?? null; };
// continuation 0xA0 (NBSP) souvent normalisée en espace simple par les imports (« Ã  » = à) : une espace après un octet de tête vaut 0xA0
const contByte = (ch) => (ch === ' ' ? 0xA0 : byteOf(ch));
const utf8 = new TextDecoder('utf-8', { fatal: true });
export const MOJIBAKE_RE = /[\u00C2-\u00F4](?:[ \u0080-\u00BF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178])/;
/**
 * Répare les séquences mojibake d'une chaîne SANS toucher au texte déjà correct (chaînes mixtes « é … Ã© » gérées) :
 * chaque séquence « octet de tête C2-F4 + 1 à 3 octets de continuation (vus comme caractères cp1252) » est redécodée en UTF-8.
 */
export function fixMojibake(s) {
  s = String(s || ''); if (!MOJIBAKE_RE.test(s)) return s;
  let out = ''; const chars = [...s];
  for (let i = 0; i < chars.length; i++) {
    const b0 = byteOf(chars[i]);
    const need = b0 === null ? 0 : b0 >= 0xC2 && b0 <= 0xDF ? 1 : b0 >= 0xE0 && b0 <= 0xEF ? 2 : b0 >= 0xF0 && b0 <= 0xF4 ? 3 : 0;
    if (need && i + need < chars.length) {
      const bytes = [b0]; let ok = true;
      for (let k = 1; k <= need; k++) { const b = contByte(chars[i + k]); if (b === null || b < 0x80 || b > 0xBF) { ok = false; break; } bytes.push(b); }
      if (ok) { try { out += utf8.decode(Uint8Array.from(bytes)); i += need; continue; } catch {} }
    }
    out += chars[i];
  }
  // double mojibake (« Ã\u0083Â© ») : une seconde passe tant que ça change
  return MOJIBAKE_RE.test(out) && out !== s ? fixMojibake(out) : out;
}
/** Entités HTML courantes dans les synopsis importés (&#39; &amp; &quot; &eacute; …) */
const ENT = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ucirc: 'û', ugrave: 'ù', icirc: 'î', iuml: 'ï', euml: 'ë', oelig: 'œ', laquo: '«', raquo: '»', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—' };
export function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => { if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; } const v = ENT[e.toLowerCase()]; return v !== undefined ? v : m; });
}
/** Réparation complète d'un texte d'affichage (titre, synopsis, casting) : mojibake + entités HTML + espaces invisibles */
export function repairText(s) {
  if (s === null || s === undefined) return s;
  let t = fixMojibake(String(s));
  t = decodeEntities(t);
  t = t.replace(/[​-‍﻿]/g, '').replace(/ /g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  return t;
}
/** « N°94 » → « NÂ°94 » (le fichier distant porte lui-même le nom cassé) */
export function toMojibake(s) { s = String(s || ''); return /[^\x00-\x7F]/.test(s) ? Buffer.from(s, 'utf8').toString('latin1') : s; }

/** Candidats d'URL (dédupliqués) : encodée telle quelle, mojibake réparé, mojibake forcé, brute */
export function urlCandidates(url) {
  const raw = String(url || '').trim();
  const decoded = raw.split('/').map(safeDecode).join('/');
  const list = [encodeUrlPath(raw), encodeUrlPath(fixMojibake(decoded)), encodeUrlPath(toMojibake(fixMojibake(decoded))), raw];
  return [...new Set(list.filter(Boolean))];
}
const needsResolve = (url) => /[^\x00-\x7F]|%[0-9A-Fa-f]{2}|[ ()\[\]]/.test(String(url || ''));

async function probe(url, timeoutMs) {
  try {
    const res = await undiciRequest(url, { method: 'GET', headers: { 'user-agent': getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20'), range: 'bytes=0-0' }, maxRedirections: 5, headersTimeout: timeoutMs, bodyTimeout: timeoutMs });
    try { await res.body.dump({ limit: 1024 }); } catch {}
    return res.statusCode >= 200 && res.statusCode < 300;
  } catch { return false; }
}

/**
 * URL distante utilisable : le premier candidat qui répond 2xx (cache 6 h), sinon l'URL encodée. Rapide (aucune requête)
 * quand l'URL est purement ASCII sans caractère à encoder.
 */
export async function resolveRemoteUrl(url, { timeoutMs = 8000 } = {}) {
  const raw = String(url || '').trim();
  if (!/^https?:\/\//i.test(raw)) return raw;
  const cands = urlCandidates(raw);
  if (!needsResolve(raw) || cands.length === 1) return cands[0];
  const key = `vod:url:${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 24)}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return cached;
  for (const c of cands) { if (await probe(c, timeoutMs)) { await redis.set(key, c, 'EX', 6 * 3600).catch(() => {}); return c; } }
  return cands[0];
}
