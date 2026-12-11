// Stream Providers : playlists M3U de partenaires / restreamers.
//  - un provider = une URL M3U (ou get.php Xtream) + User-Agent optionnel
//  - « Actualiser » télécharge la playlist et met à jour la liste des chaînes (les chaînes disparues sont marquées removed)
//  - « Scanner » analyse les chaînes (ffprobe : résolution, codecs, FPS, débit) en arrière-plan, 4 en parallèle
//  - « Importer » crée des streams (source = URL de la chaîne, logo, tvg-id → EPG) dans les catégories / serveurs choisis
import { one, many, query } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { audit, sysLog } from '../lib/logger.js';
import { parseM3u } from '../services/vodImport.js';
import * as sm from '../services/streamManager.js';
import { getSetting } from '../lib/settings.js';
import { request as undiciRequest } from 'undici';

const FIELDS = ['name', 'url', 'user_agent', 'enabled', 'notes'];

async function fetchPlaylist(p) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 60000);
  try {
    const res = await undiciRequest(p.url, { method: 'GET', signal: ac.signal, maxRedirections: 5, headers: { 'user-agent': p.user_agent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20') } });
    if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
    const text = await res.body.text();
    clearTimeout(t);
    if (!/#EXTM3U|#EXTINF/i.test(text)) throw new Error('Ce n\'est pas une playlist M3U (pas de #EXTINF)');
    return text;
  } catch (e) { clearTimeout(t); throw new Error(e.name === 'AbortError' ? 'aucune réponse en 60 s' : e.message); }
}

export async function refreshProvider(id) {
  const p = await one('SELECT * FROM providers WHERE id=$1', [id]);
  if (!p) throw new Error('Provider introuvable');
  try {
    const text = await fetchPlaylist(p);
    const items = parseM3u(text).filter((x) => /^(https?|rtmp|rtsp|udp|rtp):/i.test(x.url));
    const seen = new Set(); const t0 = new Date();
    let added = 0;
    for (const it of items) {
      if (seen.has(it.url)) continue; seen.add(it.url);
      const r = await query(`INSERT INTO provider_channels (provider_id, name, url, group_name, logo, tvg_id, seen_at, removed)
                             VALUES ($1,$2,$3,$4,$5,$6,now(),false)
                             ON CONFLICT (provider_id, url) DO UPDATE SET name = EXCLUDED.name, group_name = EXCLUDED.group_name, logo = EXCLUDED.logo, tvg_id = EXCLUDED.tvg_id, seen_at = now(), removed = false
                             RETURNING (xmax = 0) AS inserted`, [id, (it.name || it.tvgName || it.url).slice(0, 255), it.url, (it.group || '').slice(0, 255) || null, it.logo || null, (it.tvgId || '').slice(0, 128) || null]);
      if (r.rows[0]?.inserted) added++;
    }
    const gone = await query('UPDATE provider_channels SET removed = true WHERE provider_id=$1 AND seen_at < $2 AND removed = false', [id, t0]);
    await query('UPDATE providers SET last_fetch_at = now(), last_error = NULL, channels_count = $2 WHERE id=$1', [id, seen.size]);
    sysLog('provider', `Provider « ${p.name} » actualisé : ${seen.size} chaînes (${added} nouvelles, ${gone.rowCount} disparues)`, { meta: { provider_id: id } });
    return { ok: true, total: seen.size, added, removed: gone.rowCount };
  } catch (e) {
    await query('UPDATE providers SET last_fetch_at = now(), last_error = $2 WHERE id=$1', [id, e.message.slice(0, 500)]);
    sysLog('provider', `Provider « ${p.name} » : actualisation impossible — ${e.message}`, { level: 'error', meta: { provider_id: id } });
    throw e;
  }
}

const scanKey = (id) => `provider:scan:${id}`;
const scanState = async (id) => { try { const raw = await redis.get(scanKey(id)); return raw ? JSON.parse(raw) : null; } catch { return null; } };
async function scanChannels(providerId, ids, userAgent) {
  const running = await scanState(providerId);
  if (running && !running.finished) return running;
  const st = { total: ids.length, done: 0, ok: 0, down: 0, startedAt: Date.now() };
  const save = () => redis.set(scanKey(providerId), JSON.stringify(st), 'EX', 3600).catch(() => {});
  await save();
  (async () => {
    const queue = [...ids];
    const worker = async () => {
      while (queue.length) {
        const cid = queue.shift();
        const c = await one('SELECT id, url FROM provider_channels WHERE id=$1', [cid]);
        if (!c) { st.done++; continue; }
        const r = await sm.probe(c.url, { userAgent, timeoutMs: 20000 });
        const probe = r.ok ? { ok: true, video: r.video, audio: r.audio, quality: r.quality, bitrate: r.bitrate, probe_ms: r.probe_ms } : { ok: false, error: r.error };
        await query('UPDATE provider_channels SET status=$2, probe=$3, probed_at=now() WHERE id=$1', [cid, r.ok ? 'ok' : 'down', JSON.stringify(probe)]).catch(() => {});
        st.done++; if (r.ok) st.ok++; else st.down++; await save();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    sysLog('provider', `Scan provider #${providerId} terminé : ${st.ok} OK, ${st.down} en échec sur ${st.total}`, { meta: { provider_id: providerId } });
    st.finished = true; await redis.set(scanKey(providerId), JSON.stringify(st), 'EX', 15).catch(() => {});
  })().catch(() => redis.del(scanKey(providerId)).catch(() => {}));
  return st;
}

export default async function providerRoutes(app) {
  const admin = app.requireRole('admin');

  app.get('/', { preHandler: admin }, async () => {
    const rows = await many(`SELECT p.*, (SELECT count(*)::int FROM provider_channels c WHERE c.provider_id = p.id AND NOT c.removed) AS channels,
                                    (SELECT count(*)::int FROM provider_channels c WHERE c.provider_id = p.id AND NOT c.removed AND c.status = 'ok') AS channels_ok,
                                    (SELECT count(*)::int FROM provider_channels c WHERE c.provider_id = p.id AND NOT c.removed AND c.status = 'down') AS channels_down,
                                    (SELECT count(*)::int FROM provider_channels c WHERE c.provider_id = p.id AND c.stream_id IS NOT NULL) AS imported
                             FROM providers p ORDER BY p.name`);
    const scans = await Promise.all(rows.map((r) => scanState(r.id)));
    return rows.map((r, i) => ({ ...r, scan: scans[i] && !scans[i].finished ? scans[i] : null }));
  });
  app.post('/', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {};
    if (!b.name || !/^https?:\/\//i.test(b.url || '')) return reply.code(400).send({ error: 'Nom et URL http(s) requis' });
    const r = await one('INSERT INTO providers (name, url, user_agent, enabled, notes) VALUES ($1,$2,$3,$4,$5) RETURNING *', [String(b.name).slice(0, 128), b.url.trim(), b.user_agent || null, b.enabled !== false, b.notes || null]);
    await audit(req, 'provider.create', 'providers', r.id);
    refreshProvider(r.id).catch(() => {});
    return r;
  });
  app.put('/:id', { preHandler: admin }, async (req, reply) => {
    const b = req.body || {}; const sets = []; const params = [Number(req.params.id)];
    for (const k of FIELDS) if (b[k] !== undefined) { params.push(b[k]); sets.push(`${k} = $${params.length}`); }
    if (!sets.length) return reply.code(400).send({ error: 'Rien à modifier' });
    const r = await one(`UPDATE providers SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, params);
    await audit(req, 'provider.update', 'providers', r?.id);
    return r;
  });
  app.delete('/:id', { preHandler: admin }, async (req) => {
    await query('DELETE FROM providers WHERE id=$1', [Number(req.params.id)]);
    await audit(req, 'provider.delete', 'providers', Number(req.params.id));
    return { ok: true };
  });
  app.post('/:id/refresh', { preHandler: admin }, async (req, reply) => {
    try { return await refreshProvider(Number(req.params.id)); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  /** Groupes (catégories de la playlist) avec compteurs */
  app.get('/:id/groups', { preHandler: admin }, async (req) => many(`SELECT COALESCE(group_name, '') AS name, count(*)::int AS n FROM provider_channels WHERE provider_id=$1 AND NOT removed GROUP BY 1 ORDER BY 1`, [Number(req.params.id)]));
  /** Chaînes : ?q=&group=&status=ok|down|unknown|imported&page=&limit= */
  app.get('/:id/channels', { preHandler: admin }, async (req) => {
    const { q = '', group, status, page = 1, limit = 100 } = req.query;
    const where = ['c.provider_id = $1', 'NOT c.removed']; const params = [Number(req.params.id)];
    if (q) { params.push(`%${q}%`); where.push(`(c.name ILIKE $${params.length} OR c.tvg_id ILIKE $${params.length} OR c.url ILIKE $${params.length})`); }
    if (group !== undefined && group !== '') { params.push(group); where.push(`COALESCE(c.group_name, '') = $${params.length}`); }
    if (status === 'imported') where.push('c.stream_id IS NOT NULL');
    else if (status) { params.push(status); where.push(`c.status = $${params.length}`); }
    const lim = Math.min(500, Math.max(1, Number(limit) || 100)); const off = (Math.max(1, Number(page) || 1) - 1) * lim;
    const total = (await one(`SELECT count(*)::int AS n FROM provider_channels c WHERE ${where.join(' AND ')}`, params)).n;
    const rows = await many(`SELECT c.*, s.name AS stream_name FROM provider_channels c LEFT JOIN streams s ON s.id = c.stream_id WHERE ${where.join(' AND ')} ORDER BY c.group_name NULLS LAST, c.name LIMIT ${lim} OFFSET ${off}`, params);
    return { rows, total, page: Number(page) || 1, limit: lim };
  });
  /** Scan (ffprobe) : { ids: [...] } ou { all: true } ou { group } */
  app.post('/:id/scan', { preHandler: admin }, async (req, reply) => {
    const pid = Number(req.params.id); const p = await one('SELECT * FROM providers WHERE id=$1', [pid]);
    if (!p) return reply.code(404).send({ error: 'Introuvable' });
    const b = req.body || {};
    let ids;
    if (Array.isArray(b.ids) && b.ids.length) ids = b.ids.map(Number);
    else if (b.group !== undefined) ids = (await many(`SELECT id FROM provider_channels WHERE provider_id=$1 AND NOT removed AND COALESCE(group_name,'') = $2`, [pid, b.group])).map((r) => r.id);
    else ids = (await many('SELECT id FROM provider_channels WHERE provider_id=$1 AND NOT removed', [pid])).map((r) => r.id);
    if (!ids.length) return reply.code(400).send({ error: 'Aucune chaîne à scanner' });
    return { started: true, ...(await scanChannels(pid, ids, p.user_agent)) };
  });
  app.get('/:id/scan', { preHandler: admin }, async (req) => (await scanState(Number(req.params.id))) || { idle: true });
  /** Import en streams : { ids, category_ids, server_ids, on_demand, category_from_group } */
  app.post('/:id/import', { preHandler: admin }, async (req, reply) => {
    const pid = Number(req.params.id); const p = await one('SELECT * FROM providers WHERE id=$1', [pid]);
    if (!p) return reply.code(404).send({ error: 'Introuvable' });
    const b = req.body || {}; const ids = (b.ids || []).map(Number);
    if (!ids.length) return reply.code(400).send({ error: 'Aucune chaîne sélectionnée' });
    const baseCats = (b.category_ids || []).map(Number).filter(Boolean);
    const servers = (b.server_ids || []).map(Number).filter(Boolean);
    const onDemand = b.on_demand !== false;
    const chans = await many('SELECT * FROM provider_channels WHERE provider_id=$1 AND id = ANY($2)', [pid, ids]);
    let created = 0, skipped = 0;
    const maxOrder = (await one('SELECT COALESCE(max(stream_order), 0) AS m FROM streams'))?.m || 0;
    for (const [i, c] of chans.entries()) {
      if (c.stream_id) { skipped++; continue; }
      let cats = [...baseCats];
      if (b.category_from_group && c.group_name) {
        const cat = await one('INSERT INTO categories (type, name) VALUES ($1,$2) ON CONFLICT (type, name) DO UPDATE SET name = EXCLUDED.name RETURNING id', ['live', c.group_name.slice(0, 128)]);
        if (cat && !cats.includes(cat.id)) cats.push(cat.id);
      }
      const s = await one(`INSERT INTO streams (name, sources, category_id, category_ids, logo, epg_channel_id, on_demand, server_ids, user_agent, stream_order, enabled, notes)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11) RETURNING id`,
        [c.name, [c.url], cats[0] || null, cats, c.logo || null, c.tvg_id || null, onDemand, servers, p.user_agent || null, maxOrder + i + 1, `Provider : ${p.name}`]);
      await query('UPDATE provider_channels SET stream_id=$2 WHERE id=$1', [c.id, s.id]);
      created++;
    }
    await redis.del('cat:live:streams').catch(() => {});
    await audit(req, 'provider.import', 'providers', pid, { created, skipped });
    sysLog('provider', `Provider « ${p.name} » : ${created} chaîne(s) importée(s) en streams${skipped ? ` (${skipped} déjà importées)` : ''}`, { meta: { provider_id: pid } });
    return { ok: true, created, skipped };
  });
}
