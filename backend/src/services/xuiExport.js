// Export de la base au format d'un panel XUI ONE / XC_VM (format « xui ») ou Xtream UI / Xtream Codes v2 (format « xtream ») — 3.6.
// Produit un fichier .sql.gz de DONNÉES (INSERT IGNORE avec la liste des colonnes, sans CREATE TABLE) à charger dans la base MySQL
// d'un panel déjà installé :  gunzip -c fichier.sql.gz | mysql -u root -p <base>
// Ce qui existe déjà là-bas (compte admin, serveur principal, groupes) n'est pas écrasé. Les mots de passe des comptes du panel ne sont
// pas transposables (hachage différent) : ils sont à redéfinir. Les lines gardent identifiant et mot de passe.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { many, one } from '../db/pool.js';
import { config } from '../config.js';
import { getSetting } from '../lib/settings.js';

export const XUI_FORMATS = ['xui', 'xtream'];
export const exportDir = () => path.join(config.dataDir, 'exports');
const NAMES = {
  xui: { cats: 'streams_categories', series: 'streams_series', episodes: 'streams_episodes', lines: 'lines', members: 'users', packages: 'users_packages', servers: 'servers', streamSrv: 'streams_servers' },
  xtream: { cats: 'stream_categories', series: 'series', episodes: 'series_episodes', lines: 'users', members: 'reg_users', packages: 'packages', servers: 'streaming_servers', streamSrv: 'streams_sys' },
};

/** Valeur SQL MySQL : NULL, nombre, ou chaîne échappée (objets et tableaux en JSON) */
export function sqlValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return "'" + s.replace(/[\0\n\r\x1a'"\\]/g, (c) => ({ '\0': '\\0', '\n': '\\n', '\r': '\\r', '\x1a': '\\Z', "'": "\\'", '"': '\\"', '\\': '\\\\' })[c]) + "'";
}
const unix = (d) => (d ? Math.floor(new Date(d).getTime() / 1000) : null);
const ceil = (n, step = 100000) => Math.ceil((n + 1) / step) * step;
/**
 * XUI range chaînes, films et épisodes dans UNE table (streams) : leurs identifiants doivent être distincts. Les nôtres viennent de
 * trois tables. S'ils se chevauchent, les films puis les épisodes sont décalés au-dessus (dizaines de milliers rondes).
 */
export function idOffsets(streamIds, movieIds, episodeIds) {
  const max = (a) => a.reduce((m, x) => (x > m ? x : m), 0);
  const overlap = (a, set) => a.some((x) => set.has(x));
  const used = new Set(streamIds);
  const movie = overlap(movieIds, used) ? ceil(max(streamIds)) : 0;
  for (const id of movieIds) used.add(id + movie);
  const episode = overlap(episodeIds, used) ? ceil(Math.max(max(streamIds), max(movieIds) + movie)) : 0;
  return { movie, episode };
}

export async function exportXui(format = 'xui') {
  if (!XUI_FORMATS.includes(format)) throw new Error('Format inconnu');
  const T = NAMES[format]; const xui = format === 'xui';
  fs.mkdirSync(exportDir(), { recursive: true });
  const name = `export-${format}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)}.sql.gz`; // à la milliseconde : deux exports lancés ensemble n'écrivent pas le même fichier
  const file = path.join(exportDir(), name);
  const gz = zlib.createGzip({ level: 1 }); const out = fs.createWriteStream(file); gz.pipe(out);
  const w = async (txt) => { if (!gz.write(txt)) await once(gz, 'drain'); };
  const stats = {};
  /** INSERT IGNORE par paquets de 200 lignes ; rows = objets { colonne: valeur } de mêmes clés */
  const insert = async (table, rows, statKey = table) => {
    if (!rows.length) return;
    const cols = Object.keys(rows[0]); const head = `INSERT IGNORE INTO \`${table}\` (${cols.map((c) => '`' + c + '`').join(', ')}) VALUES\n`;
    for (let i = 0; i < rows.length; i += 200) await w(head + rows.slice(i, i + 200).map((r) => '(' + cols.map((c) => sqlValue(r[c])).join(', ') + ')').join(',\n') + ';\n');
    stats[statKey] = (stats[statKey] || 0) + rows.length;
  };
  /** Parcourt une grosse table par tranches de 5000 (jamais toute la table en mémoire) */
  const paged = async (sql, fn) => { let last = 0; for (;;) { const rows = await many(sql, [last]); if (!rows.length) break; last = rows[rows.length - 1].id; await fn(rows); await new Promise((r) => setImmediate(r)); } };

  const servers = await many('SELECT * FROM servers ORDER BY id');
  const mainId = servers.find((s) => s.type === 'main')?.id ?? config.serverId;
  const sid = (id) => (Number(id) === Number(mainId) ? 1 : Number(id)); // le serveur principal d'un panel XUI porte l'id 1
  const ids = async (t, where = '') => (await many(`SELECT id FROM ${t} ${where} ORDER BY id`)).map((r) => r.id);
  const off = idOffsets(await ids('streams', 'WHERE system_key IS NULL'), await ids('movies'), await ids('episodes'));
  const M = (id) => id + off.movie, E = (id) => id + off.episode;

  await w(`-- Export ${getSetting('panel_name', 'Panel')} ${config.version} au format ${xui ? 'XUI ONE / XC_VM' : 'Xtream UI / Xtream Codes v2'} — ${new Date().toISOString()}\n`
    + `-- Données seules (INSERT IGNORE) : à charger dans la base d'un panel déjà installé :  gunzip -c ${name} | mysql -u root -p <base>\n`
    + `-- Les comptes du panel (revendeurs) sont créés avec un mot de passe inutilisable : à redéfinir dans le panel cible.\n`
    + (off.movie || off.episode ? `-- Identifiants décalés pour tenir dans la table streams : films +${off.movie}, épisodes +${off.episode}.\n` : '')
    + `SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET SESSION sql_mode='';\n\n`);

  // ---- serveurs (le principal existe déjà dans le panel cible : il n'est pas exporté) ----
  await insert(T.servers, servers.filter((s) => s.id !== mainId).map((s) => ({ id: s.id, server_name: s.name, domain_name: (s.domains || [])[0] || '', server_ip: s.host, ssh_port: s.ssh_port || 22, http_broadcast_port: s.http_port || 80, https_broadcast_port: s.https_port || 443, total_clients: s.max_clients || 1000, ...(xui ? { is_main: 0, enabled: s.enabled ? 1 : 0 } : { status: 1 }) })), 'servers');

  // ---- catégories ----
  const cats = await many('SELECT * FROM categories ORDER BY id');
  await insert(T.cats, cats.map((c) => ({ id: c.id, category_type: c.type, category_name: c.name, parent_id: c.parent_id || 0, cat_order: c.sort_order || 0 })), 'categories');
  const catVal = (r) => { const l = (r.category_ids?.length ? r.category_ids : r.category_id ? [r.category_id] : []).map(Number); return xui ? JSON.stringify(l) : l[0] ?? null; };

  // ---- EPG ----
  const epg = await many('SELECT id, name, url FROM epg_sources ORDER BY id');
  await insert('epg', epg.map((e) => ({ id: e.id, epg_name: e.name, epg_file: e.url })), 'epg');

  const srvRows = []; // clé primaire auto-incrémentée laissée au panel cible
  const flushSrv = async () => { await insert(T.streamSrv, srvRows.splice(0), 'streams_servers'); };
  const addSrv = (streamId, serverIds, modes = {}) => { for (const s of serverIds.length ? serverIds : [mainId]) srvRows.push({ stream_id: streamId, server_id: sid(s), on_demand: modes[String(s)] === 'on_demand' ? 1 : 0 }); };
  /** fichier local d'un serveur → « s:<id>:/chemin » (convention XUI) */
  const vodSource = (r) => (/^\//.test(r.source || '') ? `s:${sid(r.server_ids?.[0] ?? mainId)}:${r.source}` : r.source);

  // ---- chaînes et radios ----
  await paged('SELECT * FROM streams WHERE system_key IS NULL AND id > $1 ORDER BY id LIMIT 5000', async (rows) => {
    await insert('streams', rows.map((s) => ({
      id: s.id, type: s.is_radio ? 4 : 1, category_id: catVal(s), stream_display_name: s.name, stream_source: JSON.stringify(s.sources || []), stream_icon: s.logo || '', notes: s.notes || '',
      movie_properties: xui ? null : '', read_native: s.read_native ? 1 : 0, target_container: xui ? null : '[]', stream_all: 0, direct_source: 0, tv_archive_duration: Number(s.tv_archive_duration) || 0,
      tv_archive_server_id: s.tv_archive_server_id ? sid(s.tv_archive_server_id) : 0, epg_id: s.epg_source_id || null, channel_id: s.epg_channel_id || null, custom_ffmpeg: s.custom_ffmpeg_args || '', order: s.stream_order || 0, added: unix(s.created_at),
    })), 'streams_live');
    for (const s of rows) addSrv(s.id, (s.server_ids || []).map(Number), Object.keys(s.server_modes || {}).length ? s.server_modes : (s.on_demand ? Object.fromEntries((s.server_ids?.length ? s.server_ids : [mainId]).map((x) => [String(x), 'on_demand'])) : {}));
    await flushSrv();
  });

  // ---- films ----
  const props = (m) => ({ kinopoisk_url: '', tmdb_id: m.tmdb_id || '', name: m.name, o_name: m.name, cover_big: m.poster || '', movie_image: m.poster || '', releasedate: m.year ? `${m.year}-01-01` : '', episode_run_time: m.duration_secs ? Math.round(m.duration_secs / 60) : '', youtube_trailer: m.trailer || '', director: m.director || '', actors: m.cast_list || '', cast: m.cast_list || '', description: m.plot || '', plot: m.plot || '', age: '', mpaa_rating: '', rating_count_kinopoisk: 0, country: '', genre: m.genre || '', backdrop_path: m.backdrop ? [m.backdrop] : [], duration_secs: m.duration_secs || 0, duration: m.duration_secs ? new Date(m.duration_secs * 1000).toISOString().slice(11, 19) : '', video: [], audio: [], bitrate: 0, rating: m.rating != null ? String(m.rating) : '' });
  await paged('SELECT * FROM movies WHERE id > $1 ORDER BY id LIMIT 5000', async (rows) => {
    await insert('streams', rows.map((m) => ({
      id: M(m.id), type: 2, category_id: catVal(m), stream_display_name: m.name, stream_source: JSON.stringify([vodSource(m)]), stream_icon: m.poster || '', notes: '',
      movie_properties: JSON.stringify(props(m)), read_native: 0, target_container: xui ? m.container || 'mp4' : JSON.stringify([m.container || 'mp4']), stream_all: 0, direct_source: m.direct_source ? 1 : 0, tv_archive_duration: 0,
      tv_archive_server_id: 0, epg_id: null, channel_id: null, custom_ffmpeg: '', order: 0, added: unix(m.added_at),
    })), 'streams_movies');
    for (const m of rows) if (!/^https?:\/\//i.test(m.source || '')) addSrv(M(m.id), (m.server_ids || []).map(Number));
    await flushSrv();
  });

  // ---- séries et épisodes ----
  const series = await many('SELECT * FROM series ORDER BY id');
  await insert(T.series, series.map((s) => ({ id: s.id, title: s.name, category_id: catVal(s), cover: s.poster || '', cover_big: s.poster || '', genre: s.genre || '', plot: s.plot || '', cast: s.cast_list || '', rating: Math.round(Number(s.rating) || 0), director: s.director || '', [xui ? 'release_date' : 'releaseDate']: s.release_date ? new Date(s.release_date).toISOString().slice(0, 10) : s.year ? `${s.year}-01-01` : '', last_modified: unix(s.updated_at) || 0, tmdb_id: s.tmdb_id || 0, backdrop_path: JSON.stringify(s.backdrop ? [s.backdrop] : []), youtube_trailer: '', ...(xui ? { year: s.year || null } : {}) })), 'series');
  const seriesName = new Map(series.map((s) => [s.id, s.name])); const epRows = [];
  await paged('SELECT * FROM episodes WHERE id > $1 ORDER BY id LIMIT 5000', async (rows) => {
    await insert('streams', rows.map((e) => ({
      id: E(e.id), type: 5, category_id: xui ? '[]' : null, stream_display_name: `${seriesName.get(e.series_id) || 'Série'} - S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}${e.title ? ' - ' + e.title : ''}`, stream_source: JSON.stringify([vodSource(e)]), stream_icon: e.still || '', notes: '',
      movie_properties: JSON.stringify({ tmdb_id: '', releasedate: e.air_date ? new Date(e.air_date).toISOString().slice(0, 10) : '', plot: e.plot || '', duration_secs: e.duration_secs || 0, duration: e.duration_secs ? new Date(e.duration_secs * 1000).toISOString().slice(11, 19) : '', movie_image: e.still || '', video: [], audio: [], bitrate: 0, rating: e.rating != null ? String(e.rating) : '', season: e.season }),
      read_native: 0, target_container: xui ? e.container || 'mp4' : JSON.stringify([e.container || 'mp4']), stream_all: 0, direct_source: e.direct_source ? 1 : 0, tv_archive_duration: 0, tv_archive_server_id: 0, epg_id: null, channel_id: null, custom_ffmpeg: '', order: 0, added: unix(e.added_at),
    })), 'streams_episodes');
    for (const e of rows) { epRows.push({ season_num: e.season, [xui ? 'episode_num' : 'sort']: e.episode, series_id: e.series_id, stream_id: E(e.id) }); if (!/^https?:\/\//i.test(e.source || '')) addSrv(E(e.id), (e.server_ids || []).map(Number)); }
    await insert(T.episodes, epRows.splice(0), 'episodes_links'); await flushSrv();
  });

  // ---- bouquets (Xtream UI : films et chaînes dans la même liste) ----
  const bouquets = await many('SELECT * FROM bouquets ORDER BY id');
  const radioIds = new Set((await many('SELECT id FROM streams WHERE is_radio')).map((r) => r.id));
  await insert('bouquets', bouquets.map((b) => { const ch = (b.stream_ids || []).map(Number), mv = (b.movie_ids || []).map((x) => M(Number(x)));
    return xui ? { id: b.id, bouquet_name: b.name, bouquet_channels: JSON.stringify(ch.filter((x) => !radioIds.has(x))), bouquet_movies: JSON.stringify(mv), bouquet_radios: JSON.stringify(ch.filter((x) => radioIds.has(x))), bouquet_series: JSON.stringify((b.series_ids || []).map(Number)), bouquet_order: b.sort_order || 0 }
      : { id: b.id, bouquet_name: b.name, bouquet_channels: JSON.stringify([...ch, ...mv]), bouquet_series: JSON.stringify((b.series_ids || []).map(Number)), bouquet_order: b.sort_order || 0 }; }));

  // ---- packages ----
  const packages = await many('SELECT * FROM packages ORDER BY id');
  await insert(T.packages, packages.map((p) => ({ id: p.id, package_name: p.name, is_trial: p.is_trial ? 1 : 0, is_official: p.is_trial ? 0 : 1, trial_credits: p.is_trial ? Number(p.credits_cost) || 0 : 0, official_credits: p.is_trial ? 0 : Number(p.credits_cost) || 0, trial_duration: p.is_trial ? p.duration_days : 0, trial_duration_in: 'days', official_duration: p.is_trial ? 0 : p.duration_days, official_duration_in: 'days', groups: '[2]', bouquets: JSON.stringify((p.bouquet_ids || []).map(Number)), max_connections: p.max_connections || 1 })), 'packages');

  // ---- comptes du panel (hors super-administrateurs : le panel cible a le sien) ; groupes XUI par défaut : 1 = admin, 2 = revendeur ----
  const members = await many(`SELECT * FROM users WHERE role <> 'superadmin' ORDER BY id`);
  await insert(T.members, members.map((u) => ({ id: u.id, username: u.username, password: '!', email: u.email || '', member_group_id: u.role === 'admin' ? 1 : 2, credits: Number(u.credits) || 0, notes: u.notes || '', status: u.status === 'active' ? 1 : 0, owner_id: u.parent_id || 0, date_registered: unix(u.created_at) })), 'members');
  const memberIds = new Set(members.map((u) => u.id));

  // ---- lines, appareils MAG et Enigma2 ----
  const mags = [], e2s = []; let devAuto = 0;
  const maxDev = Number((await one('SELECT COALESCE(MAX(device_id), 0) AS m FROM lines')).m) || 0;
  await paged('SELECT * FROM lines WHERE id > $1 ORDER BY id LIMIT 5000', async (rows) => {
    await insert(T.lines, rows.map((l) => ({
      id: l.id, member_id: memberIds.has(l.owner_id) ? l.owner_id : 1, username: l.username, password: l.password, exp_date: unix(l.exp_date), admin_enabled: l.admin_enabled ? 1 : 0, enabled: l.enabled ? 1 : 0,
      admin_notes: l.notes || '', reseller_notes: l.reseller_notes || '', bouquet: JSON.stringify((l.bouquet_ids || []).map(Number)), max_connections: l.max_connections || 1, is_restreamer: l.is_restreamer ? 1 : 0,
      allowed_ips: JSON.stringify(l.allowed_ips || []), allowed_ua: JSON.stringify(l.allowed_user_agents || []), is_trial: l.is_trial ? 1 : 0, created_at: unix(l.created_at), is_mag: l.line_type === 'mac' ? 1 : 0, is_e2: l.line_type === 'enigma2' ? 1 : 0,
      force_server_id: l.forced_server_id ? sid(l.forced_server_id) : 0, is_isplock: l.is_isplock ? 1 : 0, forced_country: l.forced_country || '', bypass_ua: l.bypass_ua ? 1 : 0,
    })), 'lines');
    for (const l of rows) {
      const dev = l.device_id || maxDev + (++devAuto);
      if (l.line_type === 'mac' && l.mac_address) mags.push({ mag_id: dev, user_id: l.id, mac: Buffer.from(l.mac_address).toString('base64') });
      if (l.line_type === 'enigma2' && l.mac_address) e2s.push({ device_id: dev, user_id: l.id, mac: l.mac_address });
    }
    await insert('mag_devices', mags.splice(0)); await insert('enigma2_devices', e2s.splice(0));
  });

  await w('\nSET FOREIGN_KEY_CHECKS=1;\n');
  gz.end(); await once(out, 'finish');
  // on ne garde que les 3 derniers exports
  const old = fs.readdirSync(exportDir()).filter((f) => /^export-(xui|xtream)-.*\.sql\.gz$/.test(f)).sort().reverse().slice(3);
  for (const f of old) { try { fs.unlinkSync(path.join(exportDir(), f)); } catch {} }
  return { name, file, size: fs.statSync(file).size, format, stats, offsets: off };
}
/** Chemin d'un export à partir de son nom (jamais de chemin fourni par le client) */
export function exportPath(name) {
  const n = String(name || '');
  if (!/^export-(xui|xtream)-[0-9T-]+\.sql\.gz$/.test(n)) throw new Error('Nom de fichier invalide');
  return path.join(exportDir(), n);
}
