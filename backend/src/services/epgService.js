// Import XMLTV (fichiers multiples, .xml ou .xml.gz, http(s) ou file://) en streaming SAX
// + mapping automatique chaînes <-> streams par similarité de nom (pg_trgm).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import sax from 'sax';
import { request as undiciRequest } from 'undici';
import { pool, query, many, one } from '../db/pool.js';
import { sysLog } from '../lib/logger.js';
import { epgKeepDays, replaceOldProgrammes } from '../lib/epgWindow.js';

/** Jours de programmes passés à garder (3.16.0) : selon la plus longue durée de catch-up des chaînes */
const keepDays = async () => epgKeepDays((await one('SELECT COALESCE(max(GREATEST(tv_archive_hours, tv_archive_duration * 24)), 0)::int AS h FROM streams'))?.h);

function parseXmltvDate(s) {
  // 20240101120000 +0100
  if (!s) return null;
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?\s*([+-]\d{4})?/.exec(s.trim());
  if (!m) return null;
  const [, Y, M, D, h = '00', mi = '00', se = '00', tz = '+0000'] = m;
  return new Date(`${Y}-${M}-${D}T${h}:${mi}:${se}${tz.slice(0, 3)}:${tz.slice(3)}`);
}

async function openSource(url) {
  let stream;
  if (url.startsWith('file://') || url.startsWith('/')) {
    stream = fs.createReadStream(url.replace('file://', ''));
  } else {
    const res = await undiciRequest(url, { maxRedirections: 5, headers: { 'user-agent': 'IPTV-Panel EPG/1.0' } });
    if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);
    stream = Readable.from(res.body);
    if (url.endsWith('.gz') || res.headers['content-encoding'] === 'gzip' || res.headers['content-type']?.includes('gzip')) return stream.pipe(zlib.createGunzip());
    return stream;
  }
  if (url.endsWith('.gz')) return stream.pipe(zlib.createGunzip());
  return stream;
}

const running = new Set();

/** Importe une source EPG. Remplace ce que la source fournit ; les programmes passés qu'elle ne fournit plus sont gardés (3.16.0, replay). */
export async function importEpgSource(sourceId) {
  if (running.has(sourceId)) return { ok: false, error: 'déjà en cours' };
  running.add(sourceId);
  const src = await one('SELECT * FROM epg_sources WHERE id=$1', [sourceId]);
  if (!src) { running.delete(sourceId); return { ok: false, error: 'source introuvable' }; }
  const client = await pool.connect();
  let channels = 0, programmes = 0;
  try {
    const input = await openSource(src.url);
    const keepFrom = Date.now() - (await keepDays()) * 86400e3;
    await client.query('BEGIN');
    // 3.16.0 — les programmes de la source ne sont plus tous effacés avant l'import : les anciens sont retirés après, seulement là où la source les remplace
    const lastOld = (await client.query('SELECT COALESCE(max(id), 0) AS id FROM epg_programmes')).rows[0].id;
    await client.query('DELETE FROM epg_channels WHERE source_id=$1', [sourceId]);

    const parser = sax.createStream(true, { trim: true });
    let cur = null; // élément en cours (channel / programme)
    let textTarget = null;
    let batch = [];
    const flush = async () => {
      if (!batch.length) return;
      const values = []; const params = [];
      for (const p of batch) {
        params.push(sourceId, p.channel, p.start, p.stop, p.title, p.desc, p.lang, p.category);
        const n = params.length;
        values.push(`($${n - 7},$${n - 6},$${n - 5},$${n - 4},$${n - 3},$${n - 2},$${n - 1},$${n})`);
      }
      batch = [];
      await client.query(`INSERT INTO epg_programmes (source_id, channel_id, start_at, stop_at, title, description, lang, category) VALUES ${values.join(',')}`, params);
    };

    const pending = [];
    parser.on('opentag', (node) => {
      const a = node.attributes;
      if (node.name === 'channel') cur = { kind: 'channel', id: a.id, name: '', icon: '' };
      else if (node.name === 'programme') cur = { kind: 'programme', channel: a.channel, start: parseXmltvDate(a.start), stop: parseXmltvDate(a.stop), title: '', desc: '', lang: null, category: '' };
      else if (cur) {
        if (node.name === 'display-name' && !cur.name) textTarget = 'name';
        else if (node.name === 'icon' && cur.kind === 'channel') cur.icon = a.src || '';
        else if (node.name === 'title') { textTarget = 'title'; cur.lang = a.lang || null; }
        else if (node.name === 'desc') textTarget = 'desc';
        else if (node.name === 'category' && !cur.category) textTarget = 'category';
      }
    });
    parser.on('text', (t) => { if (cur && textTarget) { cur[textTarget] += t; } });
    parser.on('cdata', (t) => { if (cur && textTarget) { cur[textTarget] += t; } });
    parser.on('closetag', (name) => {
      if (['display-name', 'title', 'desc', 'category'].includes(name)) textTarget = null;
      if (name === 'channel' && cur?.kind === 'channel') {
        channels++;
        pending.push(client.query('INSERT INTO epg_channels (source_id, channel_id, display_name, icon) VALUES ($1,$2,$3,$4) ON CONFLICT (source_id, channel_id) DO UPDATE SET display_name=EXCLUDED.display_name, icon=EXCLUDED.icon', [sourceId, cur.id, cur.name.slice(0, 255), cur.icon]));
        cur = null;
      } else if (name === 'programme' && cur?.kind === 'programme') {
        if (cur.start && cur.stop && cur.stop > keepFrom) { programmes++; batch.push({ ...cur, title: cur.title.slice(0, 1000), category: cur.category.slice(0, 128) || null }); }
        cur = null;
        if (batch.length >= 500) pending.push(flush()); // le client pg sérialise les requêtes
      }
    });
    await new Promise((resolve, reject) => { parser.on('error', reject); parser.on('end', resolve); input.on('error', reject); input.pipe(parser); });
    await Promise.all(pending);
    await flush();
    await replaceOldProgrammes(client, sourceId, lastOld);
    await client.query('UPDATE epg_sources SET last_fetch_at=now(), last_status=$2, channels_count=$3, programmes_count=$4 WHERE id=$1', [sourceId, 'ok', channels, programmes]);
    await client.query('COMMIT');
    sysLog('epg', `EPG "${src.name}" importé : ${channels} chaînes, ${programmes} programmes`);
    return { ok: true, channels, programmes };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    await query('UPDATE epg_sources SET last_fetch_at=now(), last_status=$2 WHERE id=$1', [sourceId, 'error: ' + e.message.slice(0, 200)]);
    sysLog('epg', `Échec import EPG "${src.name}" : ${e.message}`, { level: 'error' });
    return { ok: false, error: e.message };
  } finally {
    client.release();
    running.delete(sourceId);
  }
}

/** Mapping automatique : pour chaque stream sans epg_channel_id, cherche la chaîne EPG la plus proche. */
export async function autoMapEpg({ threshold = 0.45, overwrite = false } = {}) {
  const streams = await many(overwrite ? 'SELECT id, name FROM streams' : 'SELECT id, name FROM streams WHERE epg_channel_id IS NULL OR epg_channel_id = \'\'');
  let mapped = 0;
  for (const s of streams) {
    const clean = s.name.replace(/\b(HD|FHD|UHD|4K|SD|FR|VIP|\||\[.*?\]|\(.*?\))\b/gi, '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
    if (!clean) continue;
    const hit = await one(
      `SELECT source_id, channel_id, similarity(lower(display_name), lower($1)) AS sim
       FROM epg_channels WHERE similarity(lower(display_name), lower($1)) > $2
       ORDER BY sim DESC LIMIT 1`, [clean, threshold]);
    if (hit) { await query('UPDATE streams SET epg_channel_id=$2, epg_source_id=$3 WHERE id=$1', [s.id, hit.channel_id, hit.source_id]); mapped++; }
  }
  sysLog('epg', `Auto-mapping EPG : ${mapped}/${streams.length} chaînes mappées`);
  return { mapped, total: streams.length };
}

/** Purge des programmes passés + rafraîchissement périodique des sources */
export function startEpgScheduler() {
  const tick = async () => {
    try {
      await query(`DELETE FROM epg_programmes WHERE stop_at < now() - ($1::int * interval '1 day')`, [await keepDays()]);
      const due = await many(`SELECT id FROM epg_sources WHERE enabled = true AND (last_fetch_at IS NULL OR last_fetch_at < now() - (refresh_hours || ' hours')::interval)`);
      for (const s of due) await importEpgSource(s.id);
    } catch (e) { console.error('[epg] scheduler', e.message); }
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 30 * 60 * 1000).unref();
}
