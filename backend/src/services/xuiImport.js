// ============================================================
//  Import d'une base XUI.one / XC_VM / Xtream Codes v2
//  Sources : connexion MySQL directe (host/user/pass/db) ou fichier dump .sql (mysqldump)
//  XUI.one : stream_categories, streams (type 1 live / 2 film / 3 created / 4 radio / 5 épisode), streams_series,
//            streams_episodes, bouquets, users (= lines), mag_devices, reg_users (comptes), users_packages, epg
//  XC_VM   : streams_categories, lines (= lines), users (= comptes), enigma2_devices, output_formats — même table streams
//  IDs : avec l'option keep_ids (défaut : activée si les tables cibles sont vides) les IDs d'origine sont conservés
//  (catégories, streams, films, séries, épisodes = id du stream d'origine, bouquets, lines si la table est vide) et les
//  séquences sont avancées ; sinon les IDs sont recréés. Une table de correspondance est conservée dans migration_jobs.stats.
// ============================================================
import fs from 'node:fs';
import zlib from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';
import { query, one } from '../db/pool.js';
import { randomString, hashPassword } from '../lib/crypto.js';
import { cacheDelPattern } from '../lib/redis.js';
import { sysLog } from '../lib/logger.js';
import { sweepAddedRequests } from './requestAutoClose.js';

// ------------------------------------------------------------
//  Lecture : MySQL
// ------------------------------------------------------------
async function readMysql({ host, port = 3306, user, password, database }, tables) {
  const mysql = await import('mysql2/promise');
  const conn = await mysql.createConnection({ host, port: Number(port) || 3306, user, password, database, connectTimeout: 15000 });
  const out = {};
  try {
    for (const t of tables) {
      try { const [rows] = await conn.query(`SELECT * FROM \`${t}\``); out[t] = rows; } catch { out[t] = []; }
    }
  } finally { await conn.end(); }
  return out;
}

// ------------------------------------------------------------
//  Lecture : dump SQL (mysqldump) — parseur d'INSERT ... VALUES (...),(...);
// ------------------------------------------------------------
/** Parse les tuples d'UNE instruction « INSERT INTO t [(cols)] VALUES (...),(...); » et appelle onRow(row) pour chacun */
function parseInsert(text, start, columns, onRow) {
  let i = start;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i++;
    if (text[i] !== '(') break; // ';' de fin d'instruction (ou texte inattendu)
    i++;
    const values = []; let cur = ''; let inStr = false; let wasStr = false; let done = false; let quote = "'";
    while (i < text.length && !done) {
      const ch = text[i];
      if (inStr) {
        // échappements mysqldump : \' \" \\ \n \r \t \0 \Z ; '' = apostrophe littérale
        if (ch === '\\') { const n = text[i + 1]; cur += n === 'n' ? '\n' : n === 'r' ? '\r' : n === 't' ? '\t' : n === '0' ? '\0' : n === 'Z' ? '\x1a' : n; i += 2; continue; }
        if (ch === quote) { if (text[i + 1] === quote) { cur += quote; i += 2; continue; } inStr = false; i++; continue; }
        cur += ch; i++; continue;
      }
      if (ch === "'" || ch === '"') { inStr = true; wasStr = true; quote = ch; cur = ''; i++; continue; }
      if (ch === ',' || ch === ')') {
        values.push(wasStr ? cur : (cur.trim().toUpperCase() === 'NULL' ? null : cur.trim()));
        cur = ''; wasStr = false; i++;
        if (ch === ')') done = true;
        continue;
      }
      cur += ch; i++;
    }
    const row = {};
    values.forEach((v, k) => { if (columns && columns[k]) row[columns[k]] = v; });
    onRow(row);
  }
}

/** Lignes d'un flux texte, une à une. (readline met jusqu'à 1 024 lignes en attente quand le traitement est plus lent que la lecture :
 *  avec des INSERT d'1 Mo, cela faisait 1 Go en mémoire ; ici la lecture attend le traitement.) */
async function* dumpLines(input) {
  const dec = new StringDecoder('utf8'); let parts = [];
  for await (const chunk of input) {
    const str = dec.write(chunk); let pos = 0; let i;
    while ((i = str.indexOf('\n', pos)) !== -1) {
      parts.push(str.slice(pos, i)); pos = i + 1;
      let line = parts.length === 1 ? parts[0] : parts.join(''); parts = [];
      if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
      yield line;
    }
    if (pos < str.length) parts.push(str.slice(pos));
  }
  const last = parts.join('') + dec.end(); if (last) yield last;
}

// INSERT INTO, INSERT IGNORE INTO (mysqldump --insert-ignore, exports du panel) et REPLACE INTO
const INSERT_RE = /^(?:INSERT(?:\s+IGNORE)?|REPLACE)\s+INTO\s+`?(\w+)`?\s*(?:\(([^)]*)\))?\s*VALUES\s*/i;
/**
 * Lit un dump mysqldump (.sql ou .sql.gz) EN FLUX, instruction par instruction, et renvoie { table: [rows] } pour les tables
 * demandées (mêmes structures que readMysql). Le dump n'est jamais chargé en entier : un `mysqldump` complet d'un panel XUI
 * (journaux, activité… plusieurs Go) faisait tomber le processus par manque de mémoire (→ 502). Les INSERT des tables non
 * demandées sont sautés sans être analysés. rowFilter(table, row) → false : la ligne n'est pas gardée ; un objet : c'est lui qui est
 * gardé (ligne allégée). onBatch(table, rows) : les lignes de chaque INSERT sont remises au fur et à mesure et ne sont PAS gardées
 * en mémoire (table streams d'un gros catalogue : des centaines de milliers de fiches).
 */
export async function readMysqlDump(file, tables = TABLES, rowFilter = null, onBatch = null) {
  const want = tables ? new Set(tables) : null; // null = toutes les tables du dump
  const out = tables ? Object.fromEntries(tables.map((t) => [t, []])) : {};
  const cols = {};
  const fd = fs.openSync(file, 'r'); const magic = Buffer.alloc(2); fs.readSync(fd, magic, 0, 2, 0); fs.closeSync(fd);
  const raw = fs.createReadStream(file); const input = magic[0] === 0x1f && magic[1] === 0x8b ? raw.pipe(zlib.createGunzip()) : raw;
  let create = null;  // table dont on lit le CREATE TABLE (colonnes)
  let stmt = null;    // instruction INSERT en cours d'accumulation (dumps où elle s'étale sur plusieurs lignes, ex. phpMyAdmin)
  let skipping = false; // INSERT d'une table non demandée : on saute jusqu'à la fin de l'instruction
  const ends = (l) => { let e = l.length; while (e > 0 && (l.charCodeAt(e - 1) === 32 || l.charCodeAt(e - 1) === 13 || l.charCodeAt(e - 1) === 9)) e--; return e > 0 && l.charCodeAt(e - 1) === 59; }; // se termine par ';'
  const flush = async () => {
    const m = INSERT_RE.exec(stmt.text); stmt = null;
    if (!m) return;
    const table = m[1]; const columns = m[2] ? m[2].split(',').map((c) => c.trim().replace(/`/g, '')) : cols[table]; if (!out[table]) out[table] = [];
    const dest = onBatch ? [] : out[table];
    parseInsert(m.input, m[0].length, columns, (row) => { const r = rowFilter ? rowFilter(table, row) : true; if (r) dest.push(r === true ? row : r); });
    if (onBatch && dest.length) await onBatch(table, dest);
  };
  try {
    for await (const line of dumpLines(input)) {
      if (stmt) { stmt.text += '\n' + line; if (ends(line)) await flush(); continue; }
      if (skipping) { if (ends(line)) skipping = false; continue; }
      if (create) { // colonnes : lignes « `nom` type … » ; les KEY / PRIMARY / UNIQUE ne commencent pas par un backtick
        const c = /^\s*`(\w+)`\s/.exec(line); if (c) cols[create].push(c[1]); else if (/^\s*\)/.test(line)) create = null;
        continue;
      }
      if (/^(?:INSERT(?:\s+IGNORE)?|REPLACE)\s+INTO\s/i.test(line)) {
        const t = /^(?:INSERT(?:\s+IGNORE)?|REPLACE)\s+INTO\s+`?(\w+)`?/i.exec(line);
        if (!t || (want && !want.has(t[1]))) { skipping = !ends(line); continue; }
        stmt = { text: line }; if (ends(line)) await flush();
        continue;
      }
      const ct = /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?`?(\w+)`?\s*\(/i.exec(line);
      if (ct && (!want || want.has(ct[1]))) { create = ct[1]; cols[create] = []; }
    }
  } finally { raw.destroy(); }
  return out;
}

// ------------------------------------------------------------
//  E-mails des lines : recherche username → e-mail dans les tables du dump
// ------------------------------------------------------------
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const USER_COLS = ['username', 'line_username', 'user', 'login', 'user_name'];
const EMAIL_COLS = ['email', 'contact', 'notes', 'admin_notes', 'reseller_notes', 'note', 'comment', 'description'];
const hasEmail = (row) => Object.values(row).some((v) => typeof v === 'string' && v.includes('@') && EMAIL_RE.test(v));
const userOf = (row) => { for (const c of USER_COLS) { const v = row[c]; if (typeof v === 'string' && v.trim()) return v.trim(); } return null; };
const emailOf = (row) => {
  const keys = [...EMAIL_COLS.filter((c) => c in row), ...Object.keys(row).filter((c) => !EMAIL_COLS.includes(c) && !USER_COLS.includes(c))];
  for (const c of keys) { const v = row[c]; if (typeof v === 'string' && v.includes('@')) { const m = v.match(EMAIL_RE); if (m) return m[0].toLowerCase(); } }
  return null;
};

/**
 * Extrait { username: email } de données { table: [rows] } (dump ou MySQL). Les tables de lines (users XUI / lines XC_VM) sont
 * prioritaires, puis toute autre table ayant une colonne username + une valeur ressemblant à un e-mail ; les tables de comptes
 * du panel (reg_users XUI / users XC_VM) sont ignorées. Renvoie { map, by_table }.
 */
export function extractLineEmails(data, { xcvm = null } = {}) {
  const isXcvm = xcvm != null ? !!xcvm : normalize(data).dialect === 'XC_VM';
  const lineTable = isXcvm ? 'lines' : 'users';
  const skip = new Set(isXcvm ? ['users', 'reg_users'] : ['reg_users']);
  const order = [lineTable, ...Object.keys(data).filter((t) => t !== lineTable && !skip.has(t))];
  const map = {}; const byTable = {};
  for (const t of order) {
    for (const row of data[t] || []) {
      const u = userOf(row); if (!u || map[u]) continue;
      const e = emailOf(row); if (!e) continue;
      map[u] = e; byTable[t] = (byTable[t] || 0) + 1;
    }
  }
  return { map, by_table: byTable };
}

/** Parcourt TOUT le dump (toutes les tables, seules les lignes contenant username + e-mail sont gardées en mémoire) */
export async function scanDumpEmails(file) {
  const data = await readMysqlDump(file, null, (t, row) => hasEmail(row) && !!userOf(row));
  // les clés de data = tables ayant des INSERT dans le dump (même sans ligne retenue) → dialecte par présence des tables
  return extractLineEmails(data, { xcvm: 'lines' in data && !('reg_users' in data) });
}

/** Analyse d'un dump XUI / XC_VM / Xtream sans l'importer : { dialect, tables, counts:{table:n}, streams_by_type } */
export async function inspectMysqlDump(file) {
  // seules les tables de lines sont gardées en mémoire (recherche des e-mails) ; le reste est compté au passage
  const n = {}; const byType = {};
  const data = await readMysqlDump(file, TABLES, (t, row) => { n[t] = (n[t] || 0) + 1; if (t === 'streams') byType[Number(row.type)] = (byType[Number(row.type)] || 0) + 1; return t === 'users' || t === 'lines'; });
  const counts = {}; for (const t of TABLES) counts[t] = n[t] || null;
  counts.streams_by_type = Object.fromEntries(Object.entries(byType).map(([t, c]) => [TYPE_LABEL[t] || `type ${t}`, c]));
  const xcvm = n.lines > 0 || (n.streams_categories > 0 && !n.stream_categories); // même règle que normalize()
  counts.dialect = xcvm ? 'XC_VM' : 'XUI';
  counts.emails_found = Object.keys(extractLineEmails(data, { xcvm }).map).length; // e-mails de lines trouvés (tables users / lines)
  return { ...counts, tables: TABLES.filter((t) => counts[t] != null) };
}

const J = (v, d) => { if (v == null || v === '') return d; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return d; } };
const ts = (v) => (v && Number(v) > 0 ? new Date(Number(v) * 1000) : null);
// entier ou null : les fiches XUI contiennent parfois du texte ou un décimal là où un entier est attendu (« NaN » faisait échouer la ligne)
const intOrNull = (v) => { const n = Math.round(Number(v)); return v != null && v !== '' && Number.isFinite(n) && Math.abs(n) < 2147483647 ? n : null; };
// noms Xtream UI / Xtream Codes v2 équivalents (3.6) : repris sous le nom XUI après lecture
const TABLE_ALIASES = { series: 'streams_series', series_episodes: 'streams_episodes', packages: 'users_packages', member_groups: 'users_groups', streaming_servers: 'servers', streams_sys: 'streams_servers' };
const TABLES = [...Object.keys(TABLE_ALIASES), 'stream_categories', 'streams_categories', 'streams', 'streams_series', 'streams_episodes', 'bouquets', 'users', 'lines', 'mag_devices', 'enigma2_devices', 'reg_users', 'users_groups', 'users_packages', 'output_formats', 'epg', 'servers', 'streams_servers'];
// types de la table streams (XUI / XC_VM) : 1 live, 2 film, 3 created channel, 4 radio, 5 épisode de série
const TYPE_LABEL = { 1: 'chaînes live', 2: 'films', 3: 'chaînes créées', 4: 'radios', 5: 'épisodes de séries' };

/**
 * Détecte le dialecte et renvoie les jeux de données normalisés :
 *   XUI.one / XC v2 : stream_categories, users (= lines), reg_users (= comptes panel)
 *   XC_VM           : streams_categories, lines (= lines), users (= comptes panel), enigma2_devices
 */
function normalize(data) {
  const isXcvm = (data.lines || []).length > 0 || ((data.streams_categories || []).length > 0 && !(data.stream_categories || []).length);
  return {
    dialect: isXcvm ? 'XC_VM' : 'XUI',
    categories: (data.streams_categories || []).length ? data.streams_categories : data.stream_categories || [],
    lines: isXcvm ? data.lines || [] : data.users || [],
    members: isXcvm ? data.users || [] : data.reg_users || [],
  };
}
const durationDays = (n, unit) => { n = Number(n) || 0; const u = String(unit || 'day').toLowerCase(); return u.startsWith('month') ? n * 30 : u.startsWith('year') ? n * 365 : u.startsWith('hour') ? Math.max(1, Math.round(n / 24)) : u.startsWith('week') ? n * 7 : n; };
const firstContainer = (v) => { const c = String(v || '').replace(/[\[\]"]/g, '').split(',').map((x) => x.trim()).filter(Boolean)[0]; return c || 'mp4'; };

/**
 * Lance l'import. source = { type: 'mysql', host, port, user, password, database } | { mysql: {host,…} } | { type: 'sql', file } | { dump: '/chemin.sql[.gz]' }
 * options = { lines: true, users: true, streams: true, vod: true, bouquets: true, epg: true, packages: true, direct_source_vod: false,
 *             keep_ids: undefined (= auto : conservés si catégories/streams/films/séries/épisodes/bouquets sont vides) | true | false }
 */
export async function runXuiImport(jobId, source, options = {}) {
  const errors = []; const stats = {}; const map = { cat: {}, stream: {}, movie: {}, series: {}, episode: {}, bouquet: {}, user: {}, line: {}, epg: {}, package: {}, server: {} };
  const bump = (k) => (stats[k] = (stats[k] || 0) + 1);
  const save = () => query('UPDATE migration_jobs SET stats=$2, errors=$3 WHERE id=$1', [jobId, JSON.stringify(stats), JSON.stringify(errors.slice(0, 300))]).catch(() => {});
  // options.on_progress(étape, fait, total) : suivi en direct (import en ligne de commande) ; options.fail_fast : la première
  // erreur sur une ligne arrête l'import (au lieu d'être notée puis ignorée)
  const progressCb = typeof options.on_progress === 'function' ? options.on_progress : () => {};
  const rowError = (msg, e) => { const full = `${msg}: ${e.message}${e.detail ? ' — ' + e.detail : ''}${e.code ? ' [' + e.code + ']' : ''}`; if (options.fail_fast) throw new Error(full); errors.push(full); };
  try {
    const dumpFile = source.dump || (source.type === 'sql' ? source.file : null);
    progressCb('lecture du dump', 0, 0);
    // Dump : la table streams (chaînes, films, épisodes : la plus grosse) n'est PAS gardée en mémoire — elle est comptée ici puis relue
    // et importée par lots plus bas ; streams_servers est réduite à ses 3 colonnes utiles. (Un gros catalogue dépassait la mémoire de Node.)
    const byType = {}; let streamsTotal = 0;
    const slim = (t, row) => { if (t === 'streams') { streamsTotal++; byType[Number(row.type)] = (byType[Number(row.type)] || 0) + 1; return false; } if (t === 'streams_servers' || t === 'streams_sys') return { stream_id: row.stream_id, server_id: row.server_id, on_demand: row.on_demand }; return true; };
    const data = dumpFile ? await readMysqlDump(dumpFile, TABLES, slim) : await readMysql(source.mysql || source, TABLES);
    for (const [alias, t] of Object.entries(TABLE_ALIASES)) if (!(data[t] || []).length && (data[alias] || []).length) data[t] = data[alias];
    for (const e of data.streams_episodes || []) e.episode_num ??= e.sort;          // Xtream UI : numéro d'épisode dans « sort »
    for (const sr of data.streams_series || []) sr.release_date ??= sr.releaseDate; // Xtream UI : « releaseDate »
    if (!dumpFile) { streamsTotal = (data.streams || []).length; for (const s of data.streams || []) byType[Number(s.type)] = (byType[Number(s.type)] || 0) + 1; }
    const N = normalize(data);
    stats.dialect = N.dialect;
    stats.read = Object.fromEntries(TABLES.filter((t) => (data[t] || []).length).map((t) => [t, data[t].length])); if (streamsTotal) stats.read.streams = streamsTotal;
    stats.streams_by_type = Object.fromEntries(Object.entries(byType).map(([t, n]) => [TYPE_LABEL[t] || `type ${t}`, n]));

    // ---- conservation des IDs d'origine ----
    // existing[t] = ids déjà présents dans la table cible ; un id déjà pris → logique habituelle (mise à jour / nouvel id)
    const KEEP_TABLES = ['categories', 'streams', 'movies', 'series', 'episodes', 'bouquets', 'lines'];
    const existing = {};
    for (const t of KEEP_TABLES) existing[t] = new Set((await query(`SELECT id FROM ${t}`)).rows.map((r) => r.id));
    const keepIds = options.keep_ids === undefined || options.keep_ids === null ? KEEP_TABLES.filter((t) => t !== 'lines').every((t) => !existing[t].size) : !!options.keep_ids;
    const keepLineIds = keepIds && !existing.lines.size;
    stats.keep_ids = keepIds;
    /** id d'origine à réutiliser pour la table t (null si non conservé / déjà pris) */
    const keep = (t, id) => { const n = Number(id); if (!(t === 'lines' ? keepLineIds : keepIds) || !Number.isInteger(n) || n <= 0 || existing[t].has(n)) return null; existing[t].add(n); return n; };
    /** INSERT avec id explicite si conservé : colonnes/valeurs préfixées par (id) */
    const withId = (t, id, sqlCols, vals) => { const k = keep(t, id); return k == null ? [sqlCols, vals] : [sqlCols.replace('(', '(id, '), [k, ...vals]]; };
    const renum = (sqlCols, vals) => `${sqlCols} VALUES (${vals.map((_, i) => '$' + (i + 1)).join(',')})`;
    await save();

    // ---- serveurs / load balancers (table servers) : identifiants d'origine conservés ----
    // Le main d'origine est rattaché au main de ce panel ; les autres sont créés comme edges NON installés et désactivés
    // (page Serveurs : renseigner l'accès SSH puis installer). Les contenus gardent ainsi leur serveur (sources « s:<id>:/chemin »,
    // table streams_servers) au lieu de le perdre quand les LB sont recréés à la main avec de nouveaux identifiants.
    if (options.servers !== false && (data.servers || []).length) {
      const ours = (await query('SELECT id, type, host FROM servers')).rows; const mainId = ours.find((x) => x.type === 'main')?.id ?? null;
      const taken = new Set(ours.map((x) => x.id)); const byHost = new Map(ours.map((x) => [String(x.host), x.id]));
      const xs = [...data.servers].sort((a, b) => Number(a.id) - Number(b.id)); const xMain = xs.find((x) => Number(x.is_main) === 1) || xs[0];
      for (const sv of xs) {
        try {
          const host = String(sv.server_ip || sv.domain_name || '').split(',')[0].trim(); const name = String(sv.server_name || `Serveur ${sv.id}`).slice(0, 64);
          if (sv === xMain && mainId != null) { map.server[sv.id] = mainId; bump('servers_main'); continue; }
          if (host && byHost.has(host)) { map.server[sv.id] = byHost.get(host); bump('servers_existing'); continue; }
          if (!host) { errors.push(`Serveur #${sv.id} « ${name} » ignoré : aucune adresse (server_ip / domain_name)`); continue; }
          const id = Number(sv.id); const keepId = Number.isInteger(id) && id > 0 && !taken.has(id);
          const vals = [name, 'edge', host, Number(sv.http_broadcast_port) || 80, Number(sv.https_broadcast_port) || 443, host, Number(sv.ssh_port) || 22, Number(sv.total_clients) || 1000, false, 'offline'];
          const row = await one(`INSERT INTO servers ${renum(keepId ? '(id, name, type, host, http_port, https_port, ssh_host, ssh_port, max_clients, enabled, status)' : '(name, type, host, http_port, https_port, ssh_host, ssh_port, max_clients, enabled, status)', keepId ? [id, ...vals] : vals)} RETURNING id`, keepId ? [id, ...vals] : vals);
          taken.add(row.id); byHost.set(host, row.id); map.server[sv.id] = row.id; bump('servers');
          if (!keepId) errors.push(`Serveur « ${name} » : l'identifiant d'origine ${sv.id} est déjà pris sur ce panel, il devient ${row.id} (ses contenus sont rattachés au nouvel identifiant)`);
        } catch (e) { rowError(`serveur #${sv.id}`, e); }
      }
      await query(`SELECT setval(pg_get_serial_sequence('servers', 'id'), COALESCE((SELECT max(id) FROM servers), 0) + 1, false)`).catch(() => {});
    }
    // serveurs de chaque contenu (streams_servers) : { stream_id: Map(serveur → 'active' | 'on_demand') }
    const srvOf = {};
    for (const r of data.streams_servers || []) { const sid = map.server[r.server_id]; if (sid == null) continue; (srvOf[r.stream_id] ||= new Map()).set(sid, Number(r.on_demand) === 1 ? 'on_demand' : 'active'); }
    /** source XUI « s:<id serveur>:/chemin » = fichier local sur ce serveur → { src: chemin, sids: [serveur] } ; sinon source inchangée, aucun serveur imposé */
    const localSource = (raw) => { const m = /^s:(\d+):(.+)$/.exec(String(raw || '')); return m ? { src: m[2], sids: map.server[m[1]] != null ? [map.server[m[1]]] : [] } : { src: raw, sids: [] }; };

    // ---- catégories (avec parent) ----
    if (!N.categories.length) errors.push('Aucune catégorie trouvée (tables stream_categories / streams_categories) : les contenus seront importés sans catégorie');
    for (const c of N.categories) {
      const type = ({ live: 'live', movie: 'movie', series: 'series', radio: 'live', created_live: 'live' })[c.category_type] || 'live';
      const name = String(c.category_name || 'Sans nom').slice(0, 128);
      let row = await one('SELECT id FROM categories WHERE type=$1 AND name=$2', [type, name]);
      if (row) await query('UPDATE categories SET sort_order=$2 WHERE id=$1', [row.id, Number(c.cat_order) || 0]);
      else { const [cols, vals] = withId('categories', c.id, '(type, name, sort_order)', [type, name, Number(c.cat_order) || 0]); row = await one(`INSERT INTO categories ${renum(cols, vals)} RETURNING id`, vals); }
      map.cat[c.id] = row.id; bump('categories');
    }
    for (const c of N.categories) if (Number(c.parent_id) && map.cat[c.parent_id] && map.cat[c.id]) await query('UPDATE categories SET parent_id=$2 WHERE id=$1', [map.cat[c.id], map.cat[c.parent_id]]).catch(() => {});
    const catIds = (v) => { const raw = J(v, null); const arr = Array.isArray(raw) ? raw : raw != null && raw !== '' ? [raw] : []; return arr.map((x) => map.cat[x]).filter(Boolean); };

    // ---- EPG (avant les streams pour lier epg_id) ----
    if (options.epg !== false) for (const e of data.epg || []) {
      if (!e.epg_file) continue;
      try {
        let row = await one('SELECT id FROM epg_sources WHERE url=$1', [e.epg_file]);
        if (!row) { row = await one('INSERT INTO epg_sources (name, url, enabled, refresh_hours) VALUES ($1,$2,$3,$4) RETURNING id', [String(e.epg_name || e.epg_file).slice(0, 128), e.epg_file, true, 12]); bump('epg_sources'); }
        map.epg[e.id] = row.id;
      } catch (er) { rowError(`epg #${e.id}`, er); }
    }

    // ---- streams : chaînes (1, 3), radios (4), films (2), épisodes (5) — tous dans la table streams ----
    const episodesByStream = {};
    for (const e of data.streams_episodes || []) episodesByStream[e.stream_id] = e;
    const seriesRows = {};
    for (const s of data.streams_series || []) seriesRows[s.id] = s;
    let progress = 0;
    // Détection des doublons EN MÉMOIRE (chargée une fois, tenue à jour) : avant, chaque film / épisode / chaîne déclenchait une
    // recherche dans une table sans index (source, lower(name)…) → temps quadratique, des heures sur un gros catalogue.
    const movieBySource = new Map((await query('SELECT id, source FROM movies')).rows.map((r) => [r.source, r.id]));
    const seriesByName = new Map(); for (const r of (await query('SELECT id, name FROM series ORDER BY id DESC')).rows) seriesByName.set(String(r.name).toLowerCase(), r.id);
    const episodeByKey = new Map((await query('SELECT id, series_id, season, episode FROM episodes')).rows.map((r) => [`${r.series_id}|${r.season}|${r.episode}`, r.id]));
    const streamByNameSrc = new Map(); const streamByName = new Map();
    for (const r of (await query('SELECT id, name, sources[1] AS src FROM streams WHERE system_key IS NULL ORDER BY id DESC')).rows) { streamByNameSrc.set(`${r.name}\u0000${r.src}`, r.id); streamByName.set(r.name, r.id); }

    const importContent = async (s) => {
      const type = Number(s.type);
      const sources = J(s.stream_source, []).filter(Boolean);
      const props = J(s.movie_properties, {});
      const cats = catIds(s.category_id);
      const container = firstContainer(s.target_container);
      const year = Number(s.year) || (props.releasedate ? Number(String(props.releasedate).slice(0, 4)) || null : null);
      const rating = Number(s.rating) || (props.rating ? Number(props.rating) || null : null);
      const tmdb = Number(s.tmdb_id) || intOrNull(props.tmdb_id);
      const rawSrc = sources[0] || ''; const { src: src0, sids } = localSource(rawSrc); // VOD : fichier local d'un serveur → chemin + serveur
      try {
        if (type === 2 && options.vod !== false) { // film
          const dupId = src0 ? movieBySource.get(src0) ?? movieBySource.get(rawSrc) : null; const dup = dupId ? { id: dupId } : null;
          if (dup) { await query('UPDATE movies SET name=$2, category_id=COALESCE($3, category_id), category_ids=(SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::int[]) FROM unnest(COALESCE(movies.category_ids, ARRAY[]::int[]) || $4::int[]) AS x), poster=COALESCE($5, poster), tmdb_id=COALESCE($6, tmdb_id), year=COALESCE($7, year), rating=COALESCE($8, rating), source=$9, server_ids=CASE WHEN cardinality($10::int[]) > 0 THEN $10::int[] ELSE server_ids END WHERE id=$1', [dup.id, String(s.stream_display_name || 'Sans titre').slice(0, 255), cats[0] ?? null, cats, props.cover_big || props.movie_image || s.stream_icon || null, tmdb, year, rating, src0, sids]); movieBySource.set(src0, dup.id); map.movie[s.id] = dup.id; bump('movies_updated'); return; }
          const [mc, mv] = withId('movies', s.id, '(name, category_id, category_ids, source, container, tmdb_id, year, plot, poster, backdrop, rating, duration_secs, genre, director, cast_list, trailer, tmdb_data, direct_source, enabled, server_ids)',
            [String(s.stream_display_name || 'Sans titre').slice(0, 255), cats[0] ?? null, cats, src0 || '', container,
             tmdb, year, props.plot || props.description || null, props.cover_big || props.movie_image || s.stream_icon || null, Array.isArray(props.backdrop_path) ? props.backdrop_path[0] : (typeof props.backdrop_path === 'string' ? props.backdrop_path : null),
             rating, intOrNull(props.duration_secs), props.genre || null, props.director || null, props.cast || props.actors || null, props.youtube_trailer || null, JSON.stringify(props), !!options.direct_source_vod || Number(s.direct_source) === 1, Number(s.direct_proxy) !== 2, sids]);
          const row = await one(`INSERT INTO movies ${renum(mc, mv)} RETURNING id`, mv);
          map.movie[s.id] = row.id; bump('movies'); if (src0) movieBySource.set(src0, row.id);
        } else if (type === 5 && options.vod !== false) { // épisode de série
          const ep = episodesByStream[s.id]; if (!ep) { errors.push(`Épisode stream #${s.id} "${s.stream_display_name}" sans liaison dans streams_episodes`); return; }
          let seriesId = map.series[ep.series_id];
          if (!seriesId && seriesRows[ep.series_id]?.title) {
            const exId = seriesByName.get(String(seriesRows[ep.series_id].title).toLowerCase()); const ex = exId ? { id: exId } : null;
            if (ex) { const sr = seriesRows[ep.series_id]; const scats = catIds(sr.category_id); if (scats.length) await query('UPDATE series SET category_id=$2, category_ids=(SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::int[]) FROM unnest(COALESCE(series.category_ids, ARRAY[]::int[]) || $3::int[]) AS x), poster=COALESCE(poster, $4), tmdb_id=COALESCE(tmdb_id, $5) WHERE id=$1', [ex.id, scats[0], scats, sr.cover_big || sr.cover || null, Number(sr.tmdb_id) || null]); seriesId = map.series[ep.series_id] = ex.id; bump('series_updated'); }
          }
          if (!seriesId) {
            const sr = seriesRows[ep.series_id] || {};
            const scats = catIds(sr.category_id);
            const [sc, sv] = withId('series', ep.series_id, '(name, category_id, category_ids, tmdb_id, year, release_date, plot, poster, backdrop, rating, genre, cast_list, director, tmdb_data)',
              [String(sr.title || `Série ${ep.series_id}`).slice(0, 255), scats[0] ?? null, scats, Number(sr.tmdb_id) || null, Number(sr.year) || (sr.release_date ? Number(String(sr.release_date).slice(0, 4)) || null : null), sr.release_date && /^\d{4}-\d{2}-\d{2}/.test(sr.release_date) ? sr.release_date.slice(0, 10) : null,
               sr.plot || null, sr.cover_big || sr.cover || null, (J(sr.backdrop_path, [])[0]) || null, Number(sr.rating) || null, sr.genre || null, sr.cast || null, sr.director || null, JSON.stringify({ imported_from: N.dialect, xui_id: ep.series_id, youtube_trailer: sr.youtube_trailer || '' })]);
            const row = await one(`INSERT INTO series ${renum(sc, sv)} RETURNING id`, sv);
            seriesId = map.series[ep.series_id] = row.id; bump('series'); seriesByName.set(String(sr.title || `Série ${ep.series_id}`).slice(0, 255).toLowerCase(), row.id);
          }
          const info = props;
          // id de l'épisode = id du stream d'origine (c'est lui que les apps utilisent dans les URLs /series/…/<id>)
          const epKey = `${seriesId}|${Number(ep.season_num) || 1}|${Number(ep.episode_num) || 1}`; const dupEpId = episodeByKey.get(epKey); const dupEp = dupEpId ? { id: dupEpId } : null;
          let row;
          if (dupEp) { await query('UPDATE episodes SET source=$2, container=$3, server_ids=CASE WHEN cardinality($4::int[]) > 0 THEN $4::int[] ELSE server_ids END WHERE id=$1', [dupEp.id, src0 || '', container, sids]); row = dupEp; }
          else {
            const [ec, ev] = withId('episodes', s.id, '(series_id, season, episode, title, source, container, plot, still, duration_secs, air_date, rating, direct_source, server_ids)',
              [seriesId, Number(ep.season_num) || 1, Number(ep.episode_num) || 1, s.stream_display_name || null, src0 || '', container,
               info.plot || null, info.movie_image || null, intOrNull(info.duration_secs), info.releasedate && /^\d{4}-\d{2}-\d{2}/.test(info.releasedate) ? info.releasedate.slice(0, 10) : null, info.rating ? Number(info.rating) || null : null, !!options.direct_source_vod || Number(s.direct_source) === 1, sids]);
            row = await one(`INSERT INTO episodes ${renum(ec, ev)} RETURNING id`, ev); episodeByKey.set(epKey, row.id);
          }
          map.episode[s.id] = row.id; bump('episodes');
        } else if ((type === 1 || type === 3 || type === 4) && options.streams !== false) { // live / created / radio
          const name = String(s.stream_display_name || 'Sans nom').slice(0, 255);
          const lbs = srvOf[s.id] ? [...srvOf[s.id].keys()] : []; const lbModes = JSON.stringify(srvOf[s.id] ? Object.fromEntries(srvOf[s.id]) : {}); // serveurs qui diffusent la chaîne (streams_servers)
          const dupId = sources[0] ? streamByNameSrc.get(`${name}\u0000${sources[0]}`) : streamByName.get(name); const dup = dupId ? { id: dupId } : null;
          if (dup) { await query('UPDATE streams SET sources=$2, category_id=COALESCE($3, category_id), category_ids=(SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::int[]) FROM unnest(COALESCE(streams.category_ids, ARRAY[]::int[]) || $4::int[]) AS x), logo=COALESCE($5, logo), epg_channel_id=COALESCE($6, epg_channel_id), stream_order=$7, tv_archive_duration=CASE WHEN $8 > 0 THEN $8 ELSE tv_archive_duration END, is_radio=$9, server_ids=CASE WHEN cardinality($10::int[]) > 0 THEN $10::int[] ELSE server_ids END, server_modes=CASE WHEN cardinality($10::int[]) > 0 THEN $11::jsonb ELSE server_modes END WHERE id=$1', [dup.id, sources.length ? sources : ['http://invalid.local/'], cats[0] ?? null, cats, s.stream_icon || null, s.channel_id || null, Number(s.order) || 0, options.catchup ? Number(s.tv_archive_duration) || 0 : 0, type === 4, lbs, lbModes]); map.stream[s.id] = dup.id; bump('streams_updated'); return; }
          const [lc, lv] = withId('streams', s.id, '(name, category_id, category_ids, sources, logo, epg_channel_id, epg_source_id, on_demand, enabled, tv_archive_duration, user_agent, custom_ffmpeg_args, stream_order, read_native, notes, is_radio, server_ids, server_modes)',
            [String(s.stream_display_name || 'Sans nom').slice(0, 255), cats[0] ?? null, cats, sources.length ? sources : ['http://invalid.local/'], s.stream_icon || null, s.channel_id || null, map.epg[s.epg_id] ?? null,
             Number(s.stream_all) === 1 ? false : true, true, options.catchup ? Number(s.tv_archive_duration) || 0 : 0, s.custom_user_agent || null, s.custom_ffmpeg || null, Number(s.order) || 0, Number(s.read_native) === 1, s.notes || null, type === 4, lbs, lbModes]);
          const row = await one(`INSERT INTO streams ${renum(lc, lv)} RETURNING id`, lv);
          map.stream[s.id] = row.id; bump(type === 4 ? 'radios' : 'streams'); streamByNameSrc.set(`${name}\u0000${sources[0] || 'http://invalid.local/'}`, row.id); streamByName.set(name, row.id);
        }
      } catch (e) { rowError(`contenu #${s.id} (type ${type}) « ${s.stream_display_name} »`, e); }
    };
    const afterContent = async () => { if (++progress % 500 === 0) { await save(); progressCb('contenus (chaînes, films, épisodes)', progress, streamsTotal); } };
    if (dumpFile) await readMysqlDump(dumpFile, ['streams'], null, async (t, rows) => { for (const s of rows) { await importContent(s); await afterContent(); } });
    else for (const s of [...(data.streams || [])].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || Number(a.id) - Number(b.id))) { await importContent(s); await afterContent(); }
    await save(); progressCb('contenus (chaînes, films, épisodes)', progress, progress);

    // ---- bouquets ----
    if (options.bouquets !== false) for (const b of data.bouquets || []) {
      try {
        const streamIds = J(b.bouquet_channels, []).concat(J(b.bouquet_radios, [])).map((x) => map.stream[x]).filter(Boolean);
        const movieIds = [...new Set([...J(b.bouquet_movies, []), ...J(b.bouquet_channels, [])].map((x) => map.movie[x]).filter(Boolean))]; // Xtream UI range les films dans bouquet_channels
        const seriesIds = J(b.bouquet_series, []).map((x) => map.series[x]).filter(Boolean);
        const name = String(b.bouquet_name || `Bouquet ${b.id}`).slice(0, 128);
        let row = await one('SELECT id FROM bouquets WHERE name=$1', [name]);
        if (row) await query('UPDATE bouquets SET stream_ids=$2, movie_ids=$3, series_ids=$4 WHERE id=$1', [row.id, streamIds, movieIds, seriesIds]);
        else { const [bc, bv] = withId('bouquets', b.id, '(name, stream_ids, movie_ids, series_ids, sort_order)', [name, streamIds, movieIds, seriesIds, Number(b.bouquet_order) || 0]); row = await one(`INSERT INTO bouquets ${renum(bc, bv)} RETURNING id`, bv); }
        map.bouquet[b.id] = row.id; bump('bouquets');
      } catch (e) { rowError(`bouquet #${b.id}`, e); }
    }
    const bqIds = (v) => J(v, []).map((x) => map.bouquet[x]).filter(Boolean);

    // ---- packages (users_packages) ----
    if (options.packages !== false) for (const p of data.users_packages || []) {
      try {
        const bqs = bqIds(p.bouquets);
        const mk = async (name, days, cost, trial) => { const r = await one(`INSERT INTO packages (name, duration_days, max_connections, credits_cost, bouquet_ids, is_trial, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) ON CONFLICT (name) DO UPDATE SET duration_days=EXCLUDED.duration_days, credits_cost=EXCLUDED.credits_cost, bouquet_ids=EXCLUDED.bouquet_ids RETURNING id`, [name.slice(0, 128), days, Number(p.max_connections) || 1, cost, bqs, trial]); bump('packages'); return r.id; };
        if (p.is_official === undefined || p.is_official === null || Number(p.is_official) === 1) map.package[p.id] = await mk(String(p.package_name || `Package ${p.id}`), durationDays(p.official_duration, p.official_duration_in) || 30, Number(p.official_credits) || 0, false);
        if (Number(p.is_trial) === 1) await mk(`${p.package_name || `Package ${p.id}`} (essai)`, durationDays(p.trial_duration, p.trial_duration_in) || 1, Number(p.trial_credits) || 0, true);
      } catch (e) { rowError(`package #${p.id}`, e); }
    }

    // ---- comptes du panel (reg_users XUI / users XC_VM) : mots de passe non migrables -> mot de passe temporaire ----
    if (options.users !== false) {
      const groups = Object.fromEntries((data.users_groups || []).map((g) => [String(g.group_id), g]));
      const byId = Object.fromEntries(N.members.map((u) => [String(u.id), u]));
      const isAdminU = (u) => { const g = groups[String(u?.member_group_id)]; return g ? Number(g.is_admin) === 1 : Number(u?.member_group_id) === 1; };
      // sous-revendeur = rattaché à un revendeur (pas à un admin)
      const roleOf = (u) => (isAdminU(u) ? 'admin' : Number(u.owner_id) && byId[String(u.owner_id)] && !isAdminU(byId[String(u.owner_id)]) ? 'subreseller' : 'reseller');
      let nu = 0;
      for (const u of N.members) {
        try {
          if (String(u.username).toLowerCase() === 'admin') continue;
          const tmp = randomString(12);
          const row = await one(`INSERT INTO users (username, email, password_hash, role, credits, notes, status, api_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (username) DO UPDATE SET credits=EXCLUDED.credits RETURNING id`,
            [String(u.username).slice(0, 64), u.email || null, await hashPassword(tmp), roleOf(u), Number(u.credits) || 0, `Importé de ${N.dialect} (id ${u.id}). Mot de passe temporaire : ${tmp}${u.notes ? ' — ' + u.notes : ''}`, Number(u.status) === 0 ? 'disabled' : 'active', u.api_key && String(u.api_key).length >= 16 ? String(u.api_key).slice(0, 64) : null]).catch(async (e) => {
              if (e.code === '23505' && /api_key/.test(e.detail || '')) return one(`INSERT INTO users (username, email, password_hash, role, credits, notes, status) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (username) DO UPDATE SET credits=EXCLUDED.credits RETURNING id`, [String(u.username).slice(0, 64), u.email || null, await hashPassword(tmp), roleOf(u), Number(u.credits) || 0, `Importé de ${N.dialect} (id ${u.id}). Mot de passe temporaire : ${tmp}`, Number(u.status) === 0 ? 'disabled' : 'active']);
              throw e;
            });
          map.user[u.id] = row.id; bump('users');
        } catch (e) { rowError(`compte ${u.username}`, e); }
        if (++nu % 100 === 0) progressCb('comptes du panel', nu, N.members.length);
      }
      for (const u of N.members) if (u.owner_id && map.user[u.id] && map.user[u.owner_id]) await query('UPDATE users SET parent_id=$2 WHERE id=$1', [map.user[u.id], map.user[u.owner_id]]).catch(() => {});
    }

    // ---- lines + MAC + Enigma2 ----
    if (options.lines !== false) {
      const normOut = (k) => { k = String(k || '').toLowerCase(); return k === 'hls' || k === 'm3u8' ? 'm3u8' : k === 'ts' || k === 'mpegts' ? 'ts' : null; };
      const outputs = {}; for (const o of data.output_formats || []) outputs[String(o.access_output_id ?? o.id)] = normOut(o.output_ext) || normOut(o.output_key) || normOut(o.output_name);
      const outputsOf = (v) => { const ids = J(v, []); const keys = ids.map((i) => outputs[String(i)] || ({ 1: 'm3u8', 2: 'ts' })[Number(i)]).filter(Boolean); return keys.length ? [...new Set(keys)] : ['m3u8', 'ts']; };
      const macOf = (m) => { let mac = String(m || ''); if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i.test(mac)) { try { mac = Buffer.from(mac, 'base64').toString('utf8'); } catch {} } return /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i.test(mac) ? mac.toUpperCase() : null; };
      // devIds : numéro de l'appareil dans XUI (mag_id / device_id), celui que l'exploitant voit dans « MAG Devices » — pas l'id de la line
      const macs = {}; const devIds = {}; const hasMag = new Set(); const hasE2 = new Set();
      for (const m of data.mag_devices || []) { hasMag.add(String(m.user_id)); devIds[m.user_id] = intOrNull(m.mag_id ?? m.id); const mac = macOf(m.mac); if (mac) macs[m.user_id] = mac; }
      const e2macs = {}; for (const m of data.enigma2_devices || []) { hasE2.add(String(m.user_id)); devIds[m.user_id] ??= intOrNull(m.device_id ?? m.id); const mac = macOf(m.mac) || macOf(m.original_mac); if (mac) e2macs[m.user_id] = mac; }
      const lineEmails = extractLineEmails(data, { xcvm: N.dialect === 'XC_VM' }).map;
      let n = 0;
      for (const u of N.lines) {
        if (++n % 500 === 0) { await save(); progressCb('lines', n, N.lines.length); }
        try {
          // line MAG / Enigma2 dont l'appareil a été supprimé dans XUI : elle n'apparaît plus dans son panel, on ne la reprend pas
          // (et on retire celle qu'un import précédent aurait créée). Règle appliquée seulement si le dump contient la table des appareils.
          if ((hasMag.size && Number(u.is_mag) === 1 && !hasMag.has(String(u.id))) || (hasE2.size && Number(u.is_e2) === 1 && !hasE2.has(String(u.id)))) {
            await query(`DELETE FROM lines WHERE username = $1 AND line_type IN ('mac', 'enigma2') AND mac_address IS NULL`, [String(u.username).slice(0, 64)]);
            bump('lines_orphan_skipped'); continue;
          }
          const bqs = bqIds(u.bouquet);
          const mac = macs[u.id] || null;
          const isE2 = Number(u.is_e2) === 1 || !!e2macs[u.id];
          const lineType = mac || Number(u.is_mag) === 1 ? 'mac' : isE2 ? 'enigma2' : 'm3u';
          const email = lineEmails[String(u.username)] || null; // e-mail trouvé dans le dump (colonnes email / contact / notes…)
          const [nc, nv] = withId('lines', u.id, '(username, password, line_type, mac_address, owner_id, package_id, bouquet_ids, max_connections, exp_date, is_trial, enabled, admin_enabled, is_restreamer, allowed_ips, allowed_user_agents, allowed_outputs, forced_country, notes, reseller_notes, created_at, is_isplock, bypass_ua, contact, last_ip, last_active_at, email, forced_server_id, device_id)',
            [String(u.username).slice(0, 64), String(u.password || randomString(10)).slice(0, 64), lineType, mac || e2macs[u.id] || null, map.user[u.member_id] ?? null, map.package[u.package_id] ?? null, bqs,
             Number(u.max_connections) || 1, ts(u.exp_date), Number(u.is_trial) === 1, Number(u.enabled) === 1, Number(u.admin_enabled) === 1, Number(u.is_restreamer) === 1,
             J(u.allowed_ips, []), J(u.allowed_ua, []), outputsOf(u.allowed_outputs), u.forced_country && u.forced_country !== 'ALL' ? String(u.forced_country).slice(0, 2) : null, u.admin_notes || null, u.reseller_notes || null, ts(u.created_at) || new Date(),
             Number(u.is_isplock) === 1, Number(u.bypass_ua) === 1, u.contact || null, u.last_ip && /^[0-9a-f.:]+$/i.test(u.last_ip) ? u.last_ip : null, ts(u.last_activity), email, map.server[u.force_server_id] ?? null, lineType === 'm3u' ? null : devIds[u.id] ?? null]);
          const row = await one(
            `INSERT INTO lines ${renum(nc, nv)}
             ON CONFLICT (username) DO UPDATE SET password=EXCLUDED.password, bouquet_ids=EXCLUDED.bouquet_ids, max_connections=EXCLUDED.max_connections, exp_date=EXCLUDED.exp_date, enabled=EXCLUDED.enabled, admin_enabled=EXCLUDED.admin_enabled, email=COALESCE(lines.email, EXCLUDED.email), notes=COALESCE(NULLIF(EXCLUDED.notes, ''), lines.notes), reseller_notes=COALESCE(NULLIF(EXCLUDED.reseller_notes, ''), lines.reseller_notes), line_type=EXCLUDED.line_type, mac_address=COALESCE(EXCLUDED.mac_address, lines.mac_address), forced_server_id=COALESCE(EXCLUDED.forced_server_id, lines.forced_server_id), device_id=COALESCE(EXCLUDED.device_id, lines.device_id) RETURNING id`, nv);
          if (email) bump('lines_with_email');
          map.line[u.id] = row.id; bump(lineType === 'mac' ? 'lines_mac' : lineType === 'enigma2' ? 'lines_enigma2' : 'lines');
        } catch (e) { rowError(`line ${u.username} (#${u.id})`, e); }
      }
    }

    progressCb('finalisation', 0, 0);
    for (const t of ['streams', 'movies', 'series']) await query(`UPDATE ${t} SET category_ids = ARRAY[category_id] WHERE category_ids = '{}' AND category_id IS NOT NULL`);
    // séquences avancées après max(id) (toujours : sans risque, et indispensable après des INSERT avec id explicite)
    for (const t of KEEP_TABLES) await query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT max(id) FROM ${t}), 0) + 1, false)`).catch((e) => errors.push(`séquence ${t}: ${e.message}`));
    await cacheDelPattern('cat:*'); await cacheDelPattern('line:*');
    // demandes clients dont le film / la série vient d'arriver (correspondance TMDB) → « ajouté »
    stats.requests_closed = await sweepAddedRequests().catch(() => 0);
    stats.map_sizes = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, Object.keys(v).length]));
    await query('UPDATE migration_jobs SET status=$2, stats=$3, errors=$4, finished_at=now() WHERE id=$1', [jobId, 'done', JSON.stringify(stats), JSON.stringify(errors.slice(0, 300))]);
    sysLog('import', `Import ${N.dialect} #${jobId} terminé : ${JSON.stringify(stats)}${errors.length ? ` (${errors.length} erreurs)` : ''}`);
    return { ok: true, stats, errors };
  } catch (e) {
    errors.push(e.message);
    await query('UPDATE migration_jobs SET status=$2, stats=$3, errors=$4, finished_at=now() WHERE id=$1', [jobId, 'error', JSON.stringify(stats), JSON.stringify(errors.slice(0, 300))]);
    sysLog('import', `Import XUI #${jobId} échoué : ${e.message}`, { level: 'error' });
    return { ok: false, stats, errors, error: e };
  }
}

/** Test de connexion MySQL + comptage des tables */
export async function testMysql(src) {
  const mysql = await import('mysql2/promise');
  const conn = await mysql.createConnection({ host: src.host, port: Number(src.port) || 3306, user: src.user, password: src.password, database: src.database, connectTimeout: 15000 });
  const counts = {};
  try {
    for (const t of TABLES) { try { const [r] = await conn.query(`SELECT count(*) AS n FROM \`${t}\``); counts[t] = r[0].n; } catch { counts[t] = null; } }
    try { const [r] = await conn.query('SELECT type, count(*) AS n FROM `streams` GROUP BY type'); counts.streams_by_type = Object.fromEntries(r.map((x) => [TYPE_LABEL[x.type] || `type ${x.type}`, x.n])); } catch {}
    counts.dialect = counts.lines != null && counts.lines > 0 ? 'XC_VM' : counts.reg_users != null ? 'XUI.one' : 'inconnu';
  } finally { await conn.end(); }
  return counts;
}
