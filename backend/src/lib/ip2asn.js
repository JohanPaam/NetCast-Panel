// Base « ip2asn » (3.23.0) : fichier texte à tabulations, .tsv ou .tsv.gz, une plage par ligne :
//   IP de début <TAB> IP de fin <TAB> numéro d'AS <TAB> code pays <TAB> nom de l'opérateur
// AS 0 (« Not routed ») = plage ignorée. IPv4 et IPv6 acceptés, dans le même fichier ou dans deux fichiers.
// Le fichier est une DONNÉE NON FIABLE (téléchargée ou envoyée) : tout est plafonné, rien n'est exécuté, une ligne invalide est comptée et ignorée.
// Aucune dépendance au reste du panel : lecture, contrôle et recherche en mémoire (tableaux typés + recherche dichotomique).
import fs from 'node:fs';
import zlib from 'node:zlib';
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';

export const IP2ASN_LIMITS = {
  fileBytes: 64 * 1024 * 1024,    // fichier reçu (compressé ou non)
  rawBytes: 256 * 1024 * 1024,    // après décompression (protège d'une « bombe » gzip)
  lines: 3_000_000,
  lineLen: 400,
  minV4: 50_000,                  // une base IPv4 mondiale compte plusieurs centaines de milliers de plages : en dessous, fichier tronqué ou autre chose
  maxInvalidPct: 2,
  minVsPrevPct: 50,               // moins de la moitié des plages de la base en service : refusé (fichier tronqué)
};

export function ip4ToInt(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s); if (!m) return null;
  const a = +m[1], b = +m[2], c = +m[3], d = +m[4]; if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return ((a * 256 + b) * 256 + c) * 256 + d;
}
/** IPv6 → [64 bits hauts, 64 bits bas] (BigInt), ou null */
export function ip6ToPair(s) {
  if (s.length > 45 || !net.isIPv6(s)) return null;
  let str = s; const v4 = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(str);
  if (v4) { const n = ip4ToInt(v4[2]); if (n === null) return null; str = `${v4[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`; }
  const [head, tail] = str.split('::'); const h = head ? head.split(':') : []; const t = tail !== undefined && tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (groups.length !== 8) return null;
  let hi = 0n, lo = 0n;
  for (let i = 0; i < 8; i++) { const v = BigInt(parseInt(groups[i] || '0', 16)); if (i < 4) hi = (hi << 16n) | v; else lo = (lo << 16n) | v; }
  return [hi, lo];
}
const cmp6 = (ah, al, bh, bl) => (ah < bh ? -1 : ah > bh ? 1 : al < bl ? -1 : al > bl ? 1 : 0);

/** Une ligne → { v: 4|6, s, e, asn, cc, name } ; { skip: true } (non routé, vide, commentaire) ; null = invalide */
export function parseIp2asnLine(line) {
  if (!line || line === '\r' || line[0] === '#') return { skip: true };
  const f = line.replace(/\r$/, '').split('\t'); if (f.length < 3) return null;
  if (!/^\d{1,10}$/.test(f[2])) return null;
  const asn = Number(f[2]); if (asn > 4294967295) return null;
  const name = String(f[4] ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
  const cc = /^[A-Za-z]{2}$/.test(f[3] || '') ? f[3].toUpperCase() : '';
  if (f[0].includes(':')) {
    const s = ip6ToPair(f[0]), e = ip6ToPair(f[1]); if (!s || !e || cmp6(s[0], s[1], e[0], e[1]) > 0) return null;
    return asn === 0 ? { skip: true } : { v: 6, s, e, asn, cc, name };
  }
  const s = ip4ToInt(f[0]), e = ip4ToInt(f[1]); if (s === null || e === null || s > e) return null;
  return asn === 0 ? { skip: true } : { v: 4, s, e, asn, cc, name };
}

function newTable() {
  return { n4: 0, s4: new Uint32Array(1 << 16), e4: new Uint32Array(1 << 16), a4: new Uint32Array(1 << 16), i4: new Uint32Array(1 << 16),
    n6: 0, sh: new BigUint64Array(1 << 14), sl: new BigUint64Array(1 << 14), eh: new BigUint64Array(1 << 14), el: new BigUint64Array(1 << 14), a6: new Uint32Array(1 << 14), i6: new Uint32Array(1 << 14),
    names: [''], nameIdx: new Map([['', 0]]) };
}
const grow = (arr, n) => { if (n < arr.length) return arr; const b = new arr.constructor(arr.length * 2); b.set(arr); return b; };
function addRow(t, r) {
  let i = t.nameIdx.get(r.name); if (i === undefined) { i = t.names.length; t.names.push(r.name); t.nameIdx.set(r.name, i); }
  if (r.v === 4) {
    if (t.n4 && r.s <= t.e4[t.n4 - 1]) return false; // plages triées et sans recouvrement, sinon la recherche dichotomique serait fausse
    for (const k of ['s4', 'e4', 'a4', 'i4']) t[k] = grow(t[k], t.n4);
    t.s4[t.n4] = r.s; t.e4[t.n4] = r.e; t.a4[t.n4] = r.asn; t.i4[t.n4] = i; t.n4++; return true;
  }
  if (t.n6 && cmp6(r.s[0], r.s[1], t.eh[t.n6 - 1], t.el[t.n6 - 1]) <= 0) return false;
  for (const k of ['sh', 'sl', 'eh', 'el', 'a6', 'i6']) t[k] = grow(t[k], t.n6);
  t.sh[t.n6] = r.s[0]; t.sl[t.n6] = r.s[1]; t.eh[t.n6] = r.e[0]; t.el[t.n6] = r.e[1]; t.a6[t.n6] = r.asn; t.i6[t.n6] = i; t.n6++; return true;
}
const trim = (t) => { for (const k of ['s4', 'e4', 'a4', 'i4']) t[k] = t[k].slice(0, t.n4); for (const k of ['sh', 'sl', 'eh', 'el', 'a6', 'i6']) t[k] = t[k].slice(0, t.n6); t.nameIdx = null; return t; };

/**
 * Lit et contrôle un ou plusieurs fichiers ip2asn. Lecture par morceaux : la boucle d'événements de Node n'est jamais bloquée plus de quelques ms.
 * `out` (facultatif) : chemin d'un fichier .tsv.gz où sont réécrites les seules lignes valides et routées (la base « normalisée » distribuée aux serveurs).
 * `prevRows` : nombre de plages de la base en service (contrôle anti-troncature).
 * Renvoie { table, stats } ou lève une Error dont le message est la raison du refus, lisible par l'exploitant.
 */
export async function readIp2asn(files, { limits = IP2ASN_LIMITS, out = null, prevRows = 0 } = {}) {
  const t = newTable(); const st = { files: 0, bytes: 0, raw: 0, lines: 0, v4: 0, v6: 0, skipped: 0, invalid: 0, sha256: null };
  let gz = null, ws = null;
  if (out) { gz = zlib.createGzip({ level: 6 }); ws = fs.createWriteStream(out, { mode: 0o640 }); gz.pipe(ws); gz.on('error', () => {}); ws.on('error', () => {}); } // une erreur de sortie ne doit jamais faire tomber le processus
  const write = async (s) => { if (gz && !gz.write(s)) await new Promise((r) => gz.once('drain', r)); };
  try {
    for (const file of [].concat(files)) {
      const stat = await fs.promises.lstat(file).catch(() => null);
      if (!stat || !stat.isFile()) throw new Error('fichier introuvable, ou ce n\'est pas un fichier ordinaire');
      if (stat.size > limits.fileBytes) throw new Error(`fichier trop gros (${Math.round(stat.size / 1048576)} Mo, maximum ${Math.round(limits.fileBytes / 1048576)} Mo)`);
      if (!stat.size) throw new Error('fichier vide');
      st.files++; st.bytes += stat.size;
      const fd = await fs.promises.open(file, 'r'); const magic = Buffer.alloc(2); await fd.read(magic, 0, 2, 0); await fd.close();
      const isGz = magic[0] === 0x1f && magic[1] === 0x8b; // d'après le contenu, pas d'après le nom
      const src = fs.createReadStream(file); const stream = isGz ? src.pipe(zlib.createGunzip()) : src;
      src.on('error', (e) => stream.destroy(e));
      let rest = '', skipLong = false; const batch = [];
      const one = (line) => {
        if (++st.lines > limits.lines) throw new Error(`trop de lignes (plus de ${limits.lines})`);
        const r = parseIp2asnLine(line);
        if (!r) { st.invalid++; return; }
        if (r.skip) { st.skipped++; return; }
        if (!addRow(t, r)) { st.invalid++; return; }
        if (r.v === 4) st.v4++; else st.v6++;
        if (gz) batch.push(line.replace(/\r$/, ''));
      };
      try {
        for await (const chunk of stream) {
          st.raw += chunk.length;
          if (st.raw > limits.rawBytes) throw new Error(`contenu trop gros une fois décompressé (plus de ${Math.round(limits.rawBytes / 1048576)} Mo)`);
          let text = chunk.toString('latin1');
          if (skipLong) { const nl = text.indexOf('\n'); if (nl < 0) continue; text = text.slice(nl + 1); skipLong = false; } // suite d'une ligne interminable : jetée
          const parts = (rest + text).split('\n'); rest = parts.pop();
          for (const line of parts) { if (line.length > limits.lineLen) { st.lines++; st.invalid++; } else one(line); }
          if (rest.length > limits.lineLen) { rest = ''; skipLong = true; st.lines++; st.invalid++; } // ligne interminable : ignorée sans la garder en mémoire
          if (batch.length) { await write(batch.join('\n') + '\n'); batch.length = 0; }
        }
      } catch (e) {
        stream.destroy(); src.destroy();
        if (/unexpected end of file|incorrect header|invalid|Z_BUF|Z_DATA/i.test(String(e.code || '') + ' ' + e.message) && !/trop|plus de/.test(e.message)) throw new Error('fichier compressé tronqué ou illisible');
        throw e;
      }
      if (rest && !skipLong) one(rest);
      if (batch.length) { await write(batch.join('\n') + '\n'); batch.length = 0; }
    }
    const rows = st.v4 + st.v6, seen = rows + st.invalid;
    if (st.v4 < limits.minV4) throw new Error(`seulement ${st.v4} plages IPv4 valides (au moins ${limits.minV4} attendues) : fichier tronqué, ou ce n'est pas une base ip2asn`);
    if (seen && (100 * st.invalid) / seen > limits.maxInvalidPct) throw new Error(`${st.invalid} lignes invalides sur ${seen} (plus de ${limits.maxInvalidPct} %) : fichier abîmé ou mauvais format`);
    if (prevRows && rows < (prevRows * limits.minVsPrevPct) / 100) throw new Error(`${rows} plages, contre ${prevRows} dans la base en service : fichier probablement tronqué`);
    if (gz) { await new Promise((res, rej) => { ws.on('finish', res); ws.on('error', rej); gz.end(); }); st.sha256 = await sha256File(out); }
    return { table: trim(t), stats: st };
  } catch (e) {
    if (gz) { gz.unpipe(ws); gz.destroy(); await new Promise((r) => { ws.once('close', r); ws.destroy(); }); await fs.promises.unlink(out).catch(() => {}); }
    throw e;
  }
}
export const sha256File = (file) => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

/** Recherche : { asn, name } ou null */
export function ip2asnLookup(t, ip) {
  if (!t) return null;
  if (ip.includes(':')) {
    const p = ip6ToPair(ip); if (!p) return null;
    let lo = 0, hi = t.n6 - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (cmp6(p[0], p[1], t.sh[m], t.sl[m]) < 0) hi = m - 1; else if (cmp6(p[0], p[1], t.eh[m], t.el[m]) > 0) lo = m + 1; else return { asn: t.a6[m], name: t.names[t.i6[m]] }; }
    return null;
  }
  const n = ip4ToInt(ip); if (n === null) return null;
  let lo = 0, hi = t.n4 - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (n < t.s4[m]) hi = m - 1; else if (n > t.e4[m]) lo = m + 1; else return { asn: t.a4[m], name: t.names[t.i4[m]] }; }
  return null;
}

/** Noms convenus : un fichier ainsi nommé, déposé dans le dossier geoip du MAIN, est contrôlé puis mis en service tout seul */
export const DROP_NAMES = ['ip2asn-v4.tsv.gz', 'ip2asn-v4.tsv', 'ip2asn-v6.tsv.gz', 'ip2asn-v6.tsv', 'ip2asn-combined.tsv.gz', 'ip2asn-combined.tsv'];
/** Nom de fichier du dossier `dir` → chemin, ou null. Jamais de sous-dossier, de « .. », de lien symbolique ni d'autre extension. */
export function fileInDir(dir, name) {
  const n = String(name ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.tsv(\.gz)?$/.test(n) || n.includes('..')) return null;
  const p = path.join(dir, n);
  if (path.dirname(path.resolve(p)) !== path.resolve(dir)) return null;
  try { return fs.lstatSync(p).isFile() ? p : null; } catch { return null; }
}
export function listDirFiles(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.tsv(\.gz)?$/.test(e.name)).map((e) => { const s = fs.statSync(path.join(dir, e.name)); return { name: e.name, type: 'file', size: s.size, mtime: s.mtime }; }); } catch { return []; }
}
