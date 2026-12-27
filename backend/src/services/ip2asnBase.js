// Base ASN « ip2asn » (3.23.0) : troisième source, plus complète pour les adresses réellement routées, rafraîchie chaque semaine.
//   <DATA_DIR>/geoip/                      dossier de dépôt (SFTP) : un fichier au nom convenu y est pris en compte tout seul
//   <DATA_DIR>/geoip/ip2asn/current.tsv.gz  base en service (fichier normalisé : seules les lignes valides et routées)
//   <DATA_DIR>/geoip/ip2asn/previous.tsv.gz version précédente (bouton « Revenir à la version précédente »)
// Le MAIN contrôle le fichier (lib/ip2asn.js), l'installe et le range en base (table geo_bases) ; chaque EDGE reprend exactement ce fichier,
// le recontrôle et l'installe : même base partout. Rien de tout cela n'est dans le dépôt ni dans l'archive d'installation.
import fs from 'node:fs';
import path from 'node:path';
import cluster from 'node:cluster';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { one, query } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { readIp2asn, sha256File, IP2ASN_LIMITS, DROP_NAMES, fileInDir, listDirFiles } from '../lib/ip2asn.js';
import { setIp2asn, ip2asnMeta, setAsnOrder } from '../lib/geoip.js';

export const geoDir = () => path.join(config.dataDir, 'geoip');
const workDir = () => path.join(geoDir(), 'ip2asn');
const P = (n) => path.join(workDir(), n);
/** Source publique (domaine public, PDDL v1.0). Constantes : jamais une adresse saisie dans le panel. */
export const IP2ASN_URLS = ['https://iptoasn.com/data/ip2asn-v4.tsv.gz', 'https://iptoasn.com/data/ip2asn-v6.tsv.gz'];
const WEEK = 7 * 24 * 3600 * 1000;
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o), { mode: 0o640 });
export const ip2asnMode = () => (getSetting('ip2asn_mode', 'auto') === 'manual' ? 'manual' : 'auto');

export const geoFile = (name) => fileInDir(geoDir(), name);
export const listGeoFiles = () => listDirFiles(geoDir());
export { DROP_NAMES };

/** Ordre des sources ASN (réglage) appliqué à ce processus */
export const applyAsnOrder = () => setAsnOrder(getSetting('asn_source_order', ''));
/** Charge la base en service dans CE processus. Sans effet si c'est déjà la bonne. Lecture par morceaux : ne bloque pas les lecteurs. */
let loading = null;
export function loadIp2asn() {
  if (loading) return loading;
  applyAsnOrder();
  loading = (async () => {
    const meta = readJson(P('current.json'));
    if (!meta || !fs.existsSync(P('current.tsv.gz'))) { setIp2asn(null, null); return null; }
    if (ip2asnMeta()?.sha256 === meta.sha256) return meta;
    const t0 = Date.now();
    try { const { table } = await readIp2asn(P('current.tsv.gz')); setIp2asn(table, { ...meta, load_ms: Date.now() - t0 }); return meta; }
    catch (e) { console.warn('ip2asn : base en service illisible —', e.message); setIp2asn(null, null); return null; }
  })().finally(() => { loading = null; });
  return loading;
}

const setLast = (o) => redis.set(`geoip:ip2asn:last:${config.serverId}`, JSON.stringify({ at: Date.now(), ...o })).catch(() => {});
const lock = () => redis.set(`geoip:ip2asn:lock:${config.serverId}`, '1', 'EX', 600, 'NX');
const unlock = () => redis.del(`geoip:ip2asn:lock:${config.serverId}`).catch(() => {});

/** Met en service un fichier DÉJÀ contrôlé et normalisé : l'ancien devient « version précédente ». */
async function activate(tmp, meta) {
  if (fs.existsSync(P('current.tsv.gz'))) { fs.renameSync(P('current.tsv.gz'), P('previous.tsv.gz')); try { fs.renameSync(P('current.json'), P('previous.json')); } catch {} }
  fs.renameSync(tmp, P('current.tsv.gz')); writeJson(P('current.json'), meta);
}
/** Le main range la base en service dans geo_bases : c'est la référence des edges */
async function publishToEdges() {
  const meta = readJson(P('current.json')); if (!meta) return;
  const data = fs.readFileSync(P('current.tsv.gz'));
  await query(`INSERT INTO geo_bases (name, sha256, size, meta, data, updated_at) VALUES ('ip2asn', $1, $2, $3, $4, now())
               ON CONFLICT (name) DO UPDATE SET sha256 = EXCLUDED.sha256, size = EXCLUDED.size, meta = EXCLUDED.meta, data = EXCLUDED.data, updated_at = now()`, [meta.sha256, data.length, JSON.stringify(meta), data]);
}

/**
 * MAIN : contrôle complet des fichiers reçus, puis remplacement. Refusé (tronqué, illisible, trop gros, mauvais format) : l'ancienne base reste
 * en service et la raison est gardée pour la page Sécurité. Renvoie { ok, reason?, meta? }.
 */
export async function installIp2asn(files, source) {
  if (config.isEdge) return { ok: false, reason: 'La base se gère sur le main : les edges reprennent la sienne.' };
  if (!(await lock())) return { ok: false, reason: 'Une installation de la base est déjà en cours.' };
  fs.mkdirSync(workDir(), { recursive: true });
  const tmp = P(`incoming-${process.pid}.tmp`);
  try {
    const prev = readJson(P('current.json'));
    const { stats } = await readIp2asn(files, { out: tmp, prevRows: prev ? prev.v4 + prev.v6 : 0 });
    const meta = { sha256: stats.sha256, v4: stats.v4, v6: stats.v6, invalid: stats.invalid, skipped: stats.skipped, size: fs.statSync(tmp).size, source, date: new Date().toISOString() };
    if (prev?.sha256 === meta.sha256) { fs.unlinkSync(tmp); await setLast({ ok: true, source, same: true, ...meta }); return { ok: true, same: true, meta: prev }; }
    await activate(tmp, meta); await publishToEdges();
    await setLast({ ok: true, source, ...meta });
    await redis.publish('geoip:updated', '1').catch(() => {});
    sysLog('security', `Base ip2asn mise en service (${source}) : ${meta.v4} plages IPv4, ${meta.v6} IPv6, ${meta.invalid} lignes invalides ignorées`, { meta: { sha256: meta.sha256 } });
    return { ok: true, meta };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    const reason = String(e.message || e).slice(0, 300);
    await setLast({ ok: false, source, reason });
    sysLog('security', `Base ip2asn refusée (${source}) : ${reason}. L'ancienne base reste en service.`, { level: 'warn' });
    return { ok: false, reason };
  } finally { await unlock(); }
}

/** MAIN : revenir à la version précédente (les deux versions sont échangées : le bouton sert aussi à annuler le retour) */
export async function rollbackIp2asn() {
  if (config.isEdge) return { ok: false, reason: 'La base se gère sur le main.' };
  if (!fs.existsSync(P('previous.tsv.gz')) || !readJson(P('previous.json'))) return { ok: false, reason: 'Aucune version précédente.' };
  if (!(await lock())) return { ok: false, reason: 'Une installation de la base est déjà en cours.' };
  try {
    await readIp2asn(P('previous.tsv.gz')); // recontrôlée avant d'être remise en service
    const swap = (a, b) => { const t = P(`swap-${process.pid}`); fs.renameSync(P(a), t); fs.renameSync(P(b), P(a)); fs.renameSync(t, P(b)); };
    swap('current.tsv.gz', 'previous.tsv.gz'); swap('current.json', 'previous.json');
    await publishToEdges(); const meta = readJson(P('current.json'));
    await setLast({ ok: true, source: 'retour à la version précédente', ...meta });
    await redis.publish('geoip:updated', '1').catch(() => {});
    sysLog('security', 'Base ip2asn : retour à la version précédente', { meta: { sha256: meta.sha256 } });
    return { ok: true, meta };
  } catch (e) { return { ok: false, reason: `Version précédente inutilisable : ${e.message}` }; }
  finally { await unlock(); }
}

/** Téléchargement depuis la source publique, plafonné en taille et en durée. Le fichier reçu passe ensuite le même contrôle que les autres. */
async function download(url, dest) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 120000);
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'panel-geoip' } });
    if (!/^https:\/\/([a-z0-9-]+\.)?iptoasn\.com\//.test(res.url)) throw new Error('redirection vers un autre site refusée');
    if (!res.ok || !res.body) throw new Error(`la source a répondu ${res.status}`);
    const ws = fs.createWriteStream(dest, { mode: 0o640 }); let n = 0;
    try { for await (const chunk of res.body) { n += chunk.length; if (n > IP2ASN_LIMITS.fileBytes) throw new Error('téléchargement trop gros'); if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r)); } }
    finally { await new Promise((r) => ws.end(r)); }
  } catch (e) { try { fs.unlinkSync(dest); } catch {} throw new Error(e.name === 'AbortError' ? 'téléchargement trop long (2 minutes)' : e.message); }
  finally { clearTimeout(timer); }
}
export async function downloadIp2asn(source = 'téléchargement automatique') {
  if (config.isEdge) return { ok: false, reason: 'La base se gère sur le main.' };
  fs.mkdirSync(workDir(), { recursive: true });
  await redis.set('geoip:ip2asn:last_download', String(Date.now())).catch(() => {}); // même en cas d'échec : nouvel essai la semaine suivante, jamais en boucle
  const files = [];
  try {
    for (const [i, url] of IP2ASN_URLS.entries()) {
      const dest = P(`download-${i}.tmp`);
      try { await download(url, dest); files.push(dest); }
      catch (e) { if (i === 0) throw e; sysLog('security', `Base ip2asn : partie IPv6 non téléchargée (${e.message}), la base IPv4 est installée seule`, { level: 'warn' }); }
    }
    return await installIp2asn(files, source);
  } catch (e) {
    const reason = `Téléchargement impossible : ${String(e.message || e).slice(0, 200)}`;
    await setLast({ ok: false, source, reason }); return { ok: false, reason };
  } finally { for (const f of files) { try { fs.unlinkSync(f); } catch {} } }
}

/** MAIN : fichier déposé par SFTP sous un nom convenu. Pris une seule fois par version du fichier, et seulement quand il ne grossit plus. */
async function checkDropped() {
  const found = DROP_NAMES.map((n) => { const p = geoFile(n); if (!p) return null; const s = fs.statSync(p); return { p, n, sig: `${n}:${s.size}:${s.mtimeMs}`, age: Date.now() - s.mtimeMs }; }).filter(Boolean);
  if (!found.length || found.some((f) => f.age < 60000)) return; // dépôt en cours
  const sig = found.map((f) => f.sig).join('|'); const seen = readJson(P('dropped.json'));
  if (seen?.sig === sig) return;
  fs.mkdirSync(workDir(), { recursive: true }); writeJson(P('dropped.json'), { sig }); // noté avant : un fichier refusé n'est pas réessayé en boucle
  await installIp2asn(found.map((f) => f.p), `fichier déposé (${found.map((f) => f.n).join(', ')})`);
}

/** EDGE (ou main sans fichier, après une restauration) : reprendre la base du main, la recontrôler, l'installer */
async function syncFromMain() {
  const ref = await one(`SELECT sha256, meta FROM geo_bases WHERE name = 'ip2asn'`).catch(() => null);
  const local = readJson(P('current.json'));
  if (!ref) { if (!config.isEdge && local) await publishToEdges(); return; }
  if (local?.sha256 === ref.sha256 && fs.existsSync(P('current.tsv.gz'))) return;
  if (!config.isEdge && local) { await publishToEdges(); return; } // main : son fichier fait foi
  if (!(await lock())) return;
  fs.mkdirSync(workDir(), { recursive: true }); const tmp = P(`sync-${process.pid}.tmp`);
  try {
    const row = await one(`SELECT data FROM geo_bases WHERE name = 'ip2asn' AND sha256 = $1`, [ref.sha256]); if (!row?.data) return;
    fs.writeFileSync(tmp, row.data, { mode: 0o640 });
    if ((await sha256File(tmp)) !== ref.sha256) throw new Error('empreinte différente de celle du main');
    await readIp2asn(tmp); // même contrôle que sur le main
    await activate(tmp, ref.meta);
    await setLast({ ok: true, source: 'reprise de la base du main', ...ref.meta });
    await redis.publish('geoip:updated', '1').catch(() => {});
  } catch (e) { try { fs.unlinkSync(tmp); } catch {} await setLast({ ok: false, source: 'reprise de la base du main', reason: String(e.message).slice(0, 200) }); }
  finally { await unlock(); }
}

/** Processus principal de chaque serveur : dépôt et téléchargement hebdomadaire (main), reprise de la base du main (edges) */
let syncing = false;
export async function ip2asnTick() {
  if (!cluster.isPrimary || syncing) return; syncing = true;
  try {
    if (!config.isEdge) {
      await checkDropped();
      if (ip2asnMode() === 'auto') {
        const last = Number(await redis.get('geoip:ip2asn:last_download')) || 0;
        if (Date.now() - last >= WEEK) await downloadIp2asn();
      }
    }
    await syncFromMain();
  } catch (e) { console.warn('ip2asn :', e.message); }
  finally { syncing = false; }
}
export function startIp2asn() {
  setTimeout(ip2asnTick, 90_000).unref(); // après le démarrage, jamais pendant
  setInterval(ip2asnTick, 60_000).unref();
}

/** État pour la page Sécurité (main) */
export async function ip2asnState() {
  let last = null; try { last = JSON.parse(await redis.get(`geoip:ip2asn:last:${config.serverId}`)); } catch {}
  return { mode: ip2asnMode(), dir: geoDir(), drop_names: DROP_NAMES, urls: IP2ASN_URLS, limits: { file_mb: IP2ASN_LIMITS.fileBytes / 1048576, lines: IP2ASN_LIMITS.lines },
    current: readJson(P('current.json')), previous: readJson(P('previous.json')), loaded: ip2asnMeta(), last,
    last_download: Number(await redis.get('geoip:ip2asn:last_download').catch(() => 0)) || null };
}
