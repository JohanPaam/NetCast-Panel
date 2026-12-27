// /api/epg : sources XMLTV, import, mapping, recherche de chaînes EPG
import { registerCrud } from '../lib/crud.js';
import { hiddenTest } from '../lib/visibility.js';
import { many, one, query } from '../db/pool.js';
import { importEpgSource, autoMapEpg } from '../services/epgService.js';
import { cacheDelPattern } from '../lib/redis.js';

export default async function epgRoutes(app) {
  registerCrud(app, { guards: { read: app.requirePermission('epg_manage', 'streams_view'), create: app.requirePermission('epg_manage'), update: app.requirePermission('epg_manage'), delete: app.requirePermission('epg_manage'), bulk: app.requirePermission('epg_manage') }, table: 'epg_sources', hidden: (req) => hiddenTest('epg', req.user), fields: ['name', 'url', 'enabled', 'refresh_hours'], orderBy: 'id' });
  const admin = app.requirePermission('epg_manage');

  app.post('/:id/import', { preHandler: admin }, async (req) => {
    importEpgSource(Number(req.params.id)); // arrière-plan
    return { ok: true, message: 'Import lancé' };
  });
  app.post('/automap', { preHandler: admin }, async (req) => {
    const r = await autoMapEpg({ threshold: Number(req.body?.threshold) || 0.45, overwrite: !!req.body?.overwrite });
    await cacheDelPattern('cat:live:*');
    return r;
  });
  /** Recherche de chaînes EPG (mapping manuel) */
  app.get('/channels', { preHandler: app.authenticate }, async (req) => {
    const { q = '', source_id, limit = 30 } = req.query;
    const params = [`%${q}%`]; let where = 'display_name ILIKE $1 OR channel_id ILIKE $1';
    if (source_id) { params.push(source_id); where = `(${where}) AND source_id = $2`; }
    return many(`SELECT c.*, s.name AS source_name FROM epg_channels c JOIN epg_sources s ON s.id=c.source_id WHERE ${where} ORDER BY similarity(display_name, $1) DESC, display_name LIMIT ${Math.min(Number(limit) || 30, 200)}`, params);
  });
  /** Programmes d'une chaîne (aperçu) */
  app.get('/programmes', { preHandler: app.authenticate }, async (req) => {
    const { channel_id, source_id } = req.query;
    const params = [channel_id]; let where = 'channel_id=$1';
    if (source_id) { params.push(source_id); where += ' AND source_id=$2'; }
    return many(`SELECT * FROM epg_programmes WHERE ${where} AND stop_at > now() ORDER BY start_at LIMIT 50`, params);
  });
  /** Grille des programmes : chaînes du panel (mappées ou non) + programmes dans la fenêtre [from, from+hours] */
  app.get('/grid', { preHandler: app.authenticate }, async (req) => {
    const { from, hours = 6, category_id, q = '', page = 1, limit = 40, only_mapped } = req.query;
    const start = from ? new Date(from) : new Date(); if (Number.isNaN(start.getTime())) return { streams: [], total: 0 };
    const h = Math.min(Math.max(Number(hours) || 6, 1), 48); const end = new Date(start.getTime() + h * 3600e3);
    const lim = Math.min(Math.max(Number(limit) || 40, 5), 200); const off = (Math.max(Number(page) || 1, 1) - 1) * lim;
    const params = []; const where = ['streams.system_key IS NULL', 'streams.enabled = true', 'NOT streams.is_radio'];
    if (q) { params.push(`%${q}%`); where.push(`streams.name ILIKE $${params.length}`); }
    if (category_id) { params.push(Number(category_id)); where.push(`(streams.category_id = $${params.length} OR $${params.length} = ANY(streams.category_ids))`); }
    if (only_mapped === '1') where.push("streams.epg_channel_id IS NOT NULL AND streams.epg_channel_id <> ''");
    const w = 'WHERE ' + where.join(' AND ');
    const total = (await one(`SELECT count(*)::int AS n FROM streams ${w}`, params)).n;
    const streams = await many(`SELECT id, name, logo, epg_channel_id, epg_source_id, status, clients, tv_archive_hours FROM streams ${w} ORDER BY stream_order ASC, id ASC LIMIT ${lim} OFFSET ${off}`, params);
    const mapped = streams.filter((s) => s.epg_channel_id);
    let progs = [];
    if (mapped.length) {
      // (source_id, channel_id) par chaîne ; source nulle = n'importe quelle source
      progs = await many(`SELECT p.channel_id, p.source_id, p.start_at, p.stop_at, p.title, p.description, p.category
                          FROM epg_programmes p WHERE p.channel_id = ANY($1) AND p.stop_at > $2 AND p.start_at < $3 ORDER BY p.start_at`, [[...new Set(mapped.map((s) => s.epg_channel_id))], start, end]);
    }
    const byChan = new Map();
    for (const p of progs) { const k = p.channel_id; if (!byChan.has(k)) byChan.set(k, []); byChan.get(k).push(p); }
    return {
      from: start.toISOString(), to: end.toISOString(), hours: h, total, page: Number(page) || 1, limit: lim,
      streams: streams.map((s) => {
        let list = byChan.get(s.epg_channel_id) || [];
        if (s.epg_source_id && list.some((p) => p.source_id === s.epg_source_id)) list = list.filter((p) => p.source_id === s.epg_source_id);
        return { id: s.id, name: s.name, logo: s.logo, status: s.status, clients: s.clients, mapped: !!s.epg_channel_id, tv_archive_hours: Number(s.tv_archive_hours) || 0, programmes: list.map((p) => ({ title: p.title, description: p.description, category: p.category, start: p.start_at, stop: p.stop_at })) };
      }),
    };
  });
  app.get('/stats', { preHandler: app.authenticate }, async () => ({
    mapped: (await one(`SELECT count(*)::int AS n FROM streams WHERE epg_channel_id IS NOT NULL AND epg_channel_id <> ''`)).n,
    unmapped: (await one(`SELECT count(*)::int AS n FROM streams WHERE epg_channel_id IS NULL OR epg_channel_id = ''`)).n,
    programmes: (await one(`SELECT count(*)::int AS n FROM epg_programmes`)).n,
  }));
}
