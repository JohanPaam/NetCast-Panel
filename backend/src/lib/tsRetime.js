// Recalage des horodatages MPEG-TS sans réencodage : réécrit PTS/DTS (en-têtes PES) et PCR (champ d'adaptation)
// avec un décalage en ticks 90 kHz, modulo 2^33. Sert à insérer une pub dans un flux live avec des timestamps continus
// (le lecteur ne voit aucune discontinuité) — tout en Node, pas de processus FFmpeg par spectateur.
import fs from 'node:fs';
import { Transform } from 'node:stream';

const PKT = 188; const WRAP = 2n ** 33n;
const readTs = (b, o) => (BigInt((b[o] >> 1) & 7) << 30n) | (BigInt(b[o + 1]) << 22n) | (BigInt((b[o + 2] >> 1) & 0x7f) << 15n) | (BigInt(b[o + 3]) << 7n) | BigInt((b[o + 4] >> 1) & 0x7f);
function writeTs(b, o, v, prefix) { // prefix : 0010 (PTS seul), 0011 (PTS), 0001 (DTS)
  v = ((v % WRAP) + WRAP) % WRAP;
  b[o] = (prefix << 4) | (Number((v >> 30n) & 7n) << 1) | 1;
  b[o + 1] = Number((v >> 22n) & 0xffn);
  b[o + 2] = (Number((v >> 15n) & 0x7fn) << 1) | 1;
  b[o + 3] = Number((v >> 7n) & 0xffn);
  b[o + 4] = (Number(v & 0x7fn) << 1) | 1;
}
/** Décale un paquet TS en place (offset en ticks 90 kHz, BigInt) */
export function retimePacket(p, off) {
  if (p[0] !== 0x47) return;
  const pusi = (p[1] & 0x40) !== 0; const afc = (p[3] >> 4) & 3;
  let o = 4;
  if (afc & 2) { // champ d'adaptation
    const len = p[4]; o = 5 + len;
    if (len > 0 && (p[5] & 0x10) && len >= 7) { // PCR
      const base = (BigInt(p[6]) << 25n) | (BigInt(p[7]) << 17n) | (BigInt(p[8]) << 9n) | (BigInt(p[9]) << 1n) | BigInt(p[10] >> 7);
      const nb = (((base + off) % WRAP) + WRAP) % WRAP;
      p[6] = Number((nb >> 25n) & 0xffn); p[7] = Number((nb >> 17n) & 0xffn); p[8] = Number((nb >> 9n) & 0xffn); p[9] = Number((nb >> 1n) & 0xffn);
      p[10] = (Number(nb & 1n) << 7) | (p[10] & 0x7f);
    }
  }
  if (!(afc & 1) || !pusi || o + 14 > PKT) return;
  if (p[o] !== 0 || p[o + 1] !== 0 || p[o + 2] !== 1) return; // pas un début de PES
  const sid = p[o + 3];
  if (sid === 0xbc || sid === 0xbe || sid === 0xbf || sid === 0xf0 || sid === 0xf1 || sid === 0xff || sid === 0xf2 || sid === 0xf8) return; // pas d'en-tête PES optionnel
  if ((p[o + 6] & 0xc0) !== 0x80) return;
  const flags = p[o + 7] >> 6;
  if (flags & 2) { writeTs(p, o + 9, readTs(p, o + 9) + off, flags === 3 ? 3 : 2); }
  if (flags === 3) { writeTs(p, o + 14, readTs(p, o + 14) + off, 1); }
}
/** Transform : flux TS → flux TS recalé */
export class RetimeTs extends Transform {
  constructor(offsetSecs) { super({ highWaterMark: 64 * 1024 }); this.off = BigInt(Math.round(offsetSecs * 90000)); this.rest = null; }
  _transform(chunk, enc, cb) {
    let buf = this.rest ? Buffer.concat([this.rest, chunk]) : Buffer.from(chunk); // copie : on modifie en place
    const n = Math.floor(buf.length / PKT) * PKT;
    for (let i = 0; i < n; i += PKT) retimePacket(buf.subarray(i, i + PKT), this.off);
    this.rest = n < buf.length ? buf.subarray(n) : null;
    cb(null, buf.subarray(0, n));
  }
  _flush(cb) { if (this.rest) this.push(this.rest); cb(); }
}
/** PTS (secondes) des débuts de PES d'un tampon TS : le premier trouvé, ou le plus grand si `last` — null si aucun */
function scanPts(buf, n, last = false) {
  let start = 0; while (start < n - PKT && !(buf[start] === 0x47 && buf[start + PKT] === 0x47)) start++;
  let best = null;
  for (let i = start; i + PKT <= n; i += PKT) {
    const p = buf.subarray(i, i + PKT); if (p[0] !== 0x47 || !(p[1] & 0x40)) continue;
    const afc = (p[3] >> 4) & 3; let o = 4; if (afc & 2) o = 5 + p[4];
    if (!(afc & 1) || o + 14 > PKT || p[o] !== 0 || p[o + 1] !== 0 || p[o + 2] !== 1) continue;
    const sid = p[o + 3]; if (!((sid >= 0xc0 && sid <= 0xef) || sid === 0xbd)) continue;
    if ((p[o + 6] & 0xc0) !== 0x80 || !(p[o + 7] & 0x80)) continue;
    const v = Number(readTs(p, o + 9)) / 90000;
    if (!last) return v;
    if (best == null || v > best) best = v;
  }
  return best;
}
/** Premier PTS (secondes) trouvé dans un fichier TS (lecture des premiers Ko) — null si absent */
export function firstPts(file, maxBytes = 512 * 1024) {
  let fd = null;
  try { fd = fs.openSync(file, 'r'); const buf = Buffer.allocUnsafe(Math.min(maxBytes, fs.fstatSync(fd).size)); return scanPts(buf, fs.readSync(fd, buf, 0, buf.length, 0)); }
  catch { return null; } finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
}
/** Dernier PTS (secondes) d'un fichier TS (lecture des derniers Ko) */
export function lastPts(file, maxBytes = 1024 * 1024) {
  let fd = null;
  try { fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; const len = Math.min(maxBytes, size); const buf = Buffer.allocUnsafe(len); return scanPts(buf, fs.readSync(fd, buf, 0, len, size - len), true); }
  catch { return null; } finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
}

// ---- Versions asynchrones avec mémoire (replay) : ne bloquent pas le processus et ne relisent pas un fichier déjà sondé ----
// Sur un stockage distant (SFTP), sonder 120 fichiers d'un programme de 2 h en lecture synchrone de 256 Ko chacun prenait des minutes
// avant le premier octet envoyé, et figeait tous les autres spectateurs du processus.
const ptsCache = new Map(); // fichier → { fp, lp, lpSize }
const cached = (file) => { let c = ptsCache.get(file); if (!c) { if (ptsCache.size > 50000) ptsCache.clear(); c = {}; ptsCache.set(file, c); } return c; };
/** { size, fp } d'un fichier TS : taille actuelle + premier PTS (16 Ko lus, 256 Ko si rien trouvé ; mémorisé : il ne change jamais) */
export async function probeTs(file) {
  let fh = null;
  try {
    fh = await fs.promises.open(file, 'r'); const size = (await fh.stat()).size; const c = cached(file);
    if (c.fp === undefined && size >= PKT * 2) {
      for (const len of [16 * 1024, 256 * 1024]) { const buf = Buffer.allocUnsafe(Math.min(len, size)); const { bytesRead } = await fh.read(buf, 0, buf.length, 0); const v = scanPts(buf, bytesRead); if (v != null) { c.fp = v; break; } if (len >= size) break; }
      if (c.fp === undefined && size > 256 * 1024) c.fp = null; // rien dans les 256 premiers Ko d'un fichier déjà gros : inutile de relire
    }
    return { size, fp: c.fp ?? null };
  } catch { return { size: 0, fp: null }; } finally { if (fh) await fh.close().catch(() => {}); }
}
/** Dernier PTS d'un fichier TS (256 derniers Ko), mémorisé tant que sa taille ne change pas */
export async function lastPtsAsync(file) {
  let fh = null;
  try {
    fh = await fs.promises.open(file, 'r'); const size = (await fh.stat()).size; const c = cached(file);
    if (c.lpSize !== size) { const len = Math.min(256 * 1024, size); const buf = Buffer.allocUnsafe(len); const { bytesRead } = await fh.read(buf, 0, len, size - len); c.lp = scanPts(buf, bytesRead, true); c.lpSize = size; }
    return c.lp ?? null;
  } catch { return null; } finally { if (fh) await fh.close().catch(() => {}); }
}
