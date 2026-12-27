// /api/streams : CRUD + start/stop/restart/probe + édition de masse + catégories + profils de transcodage
import { registerCrud } from '../lib/crud.js';
import { hiddenTest, maskDeep } from '../lib/visibility.js';
import { one, many, query } from '../db/pool.js';
import * as sm from '../services/streamManager.js';
import { archiveServersFor, remoteArchive } from '../services/archiveIndex.js';
import { parseM3u, createJob } from '../services/vodImport.js';
import { audit, sysLog } from '../lib/logger.js';
import { redis, cacheDelPattern } from '../lib/redis.js';
import { config } from '../config.js';
import { getSetting } from '../lib/settings.js';
import { request as undiciRequest } from 'undici';
import { pickServer } from '../services/loadBalancer.js';
import { normalizeCategories, bouquetsOf, syncBouquets, bulkBouquets, bouquetIdsSql, categoryNamesSql } from '../lib/content.js';

const FIELDS = ['web_player', 'name', 'epg_lang', 'category_id', 'category_ids', 'sources', 'source_type', 'logo', 'epg_channel_id', 'epg_source_id', 'transcode_profile_id', 'custom_ffmpeg_args', 'on_demand', 'server_ids', 'stream_order', 'enabled', 'tv_archive_duration', 'user_agent', 'http_headers', 'read_native', 'relay_map', 'source_maps', 'notes', 'is_radio', 'deinterlace', 'deinterlace_mode', 'tv_archive_hours', 'tv_archive_quality', 'tv_archive_server_id', 'log_quality_changes', 'server_modes', 'forced_fps', 'sources_info', 'scanned_at', 'abr'];
const RESTARTS_24H = `(SELECT count(*)::int FROM stream_restarts r WHERE r.stream_id = streams.id AND r.created_at > now() - interval '24 hours') AS restarts_24h`;

// heure de début « YYYY-MM-DD:HH-MM » dans le fuseau du panel (format du paramètre start de timeshift.php)
function fmtStart(epochSec) {
  const tz = getSetting('timezone', 'Europe/Paris');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(epochSec * 1000)).map((x) => [x.type, x.value]));
  return `${parts.year}-${parts.month}-${parts.day}:${parts.hour === '24' ? '00' : parts.hour}-${parts.minute}`;
}

/** server_modes { sid: active|on_demand } → nettoyage + server_ids dérivé (serveurs non « off ») ; vide = n'importe quel serveur (legacy) */
function normModes(b) {
  if (b.server_modes === undefined || b.server_modes === null) return {};
  const src = typeof b.server_modes === 'string' ? JSON.parse(b.server_modes || '{}') : b.server_modes;
  const modes = {}; for (const [k, v] of Object.entries(src || {})) { const id = Number(k); if (id > 0 && (v === 'active' || v === 'on_demand')) modes[String(id)] = v; }
  if (!Object.keys(modes).length) return { server_modes: '{}' }; // vide = configuration héritée : server_ids tels quels
  return { server_modes: JSON.stringify(modes), server_ids: Object.keys(modes).map(Number).sort((a, b) => a - b) };
}
export default async function streamRoutes(app) {
  // Permissions granulaires (lib/permissions.js) : un admin peut en être privé, un revendeur peut en recevoir
  const P = (...k) => app.requirePermission(...k);
  /** 3.25 — toutes les permissions citées sont requises (action + sous-droit de l'information renvoyée) */
  const PA = (...k) => async (req, reply) => { await app.authenticate(req, reply); if (reply.sent) return; if (!k.every((p) => app.hasPermission(req, p))) return reply.code(403).send({ error: 'Permission refusée' }); };
  /** Line nommée par un compte non admin : seulement une des siennes (ou de sa descendance) */
  const ownLine = async (req, name) => { const scope = await app.scopeUserIds(req); if (!scope) return true; if (!name) return false; return !!(await one('SELECT 1 AS ok FROM lines WHERE username=$1 AND owner_id = ANY($2)', [String(name), scope])); };
  const SOURCE_ONLY = new Set(['sources', 'source_type', 'restart_on_edit', 'user_agent', 'http_headers', 'sources_info']);
  /** Résultat de scan envoyé avec l'enregistrement (formulaire) : enregistré tel quel, daté ; absent = scan en base inchangé */
  const scanFields = (b) => (Array.isArray(b.sources_info) ? { sources_info: JSON.stringify(b.sources_info.filter((x) => x && typeof x === 'object' && typeof x.url === 'string').slice(0, 50)), scanned_at: new Date() } : { sources_info: undefined, scanned_at: undefined });
  /** Modification d'un flux : streams_edit pour les paramètres, streams_sources pour la liste des sources (un utilisateur n'ayant que streams_sources ne peut modifier que les sources) */
  const permUpdate = async (req, reply) => {
    await app.authenticate(req, reply); if (reply.sent) return;
    const keys = Object.keys(req.body || {}); const touchesSources = keys.includes('sources');
    const onlySources = keys.length > 0 && keys.every((k) => SOURCE_ONLY.has(k));
    if (touchesSources && !app.hasPermission(req, 'streams_sources')) return reply.code(403).send({ error: 'Permission refusée : modification des sources' });
    if (!onlySources && !app.hasPermission(req, 'streams_edit')) return reply.code(403).send({ error: 'Permission refusée : modification du flux' });
  };
  registerCrud(app, {
    guards: { read: P('streams_view'), create: P('streams_create'), update: permUpdate, delete: P('streams_delete'), bulk: async (req, reply) => (req.body?.action === 'delete' ? P('streams_delete') : P('streams_bulk'))(req, reply) },
    table: 'streams', fields: FIELDS, listMap: liveClients, hidden: (req) => hiddenTest('stream', req.user), filterCols: { bouquet: 'bouquet_ids', server: 'server_ids', mode: 'relay_map' }, search: ['streams.name', 'streams.epg_channel_id', 'streams.notes', "array_to_string(streams.sources, ' ')"], invalidate: ['cat:live:*'], orderBy: 'streams.stream_order ASC, streams.id ASC',
    listSelect: `streams.*, c.name AS category_name, ${categoryNamesSql('streams')}, ${bouquetIdsSql('stream', 'streams')}, ${RESTARTS_24H}, p.name AS profile_name`,
    listJoin: 'LEFT JOIN categories c ON c.id = streams.category_id LEFT JOIN transcode_profiles p ON p.id = streams.transcode_profile_id', extraWhere: 'streams.system_key IS NULL',
    customFilters: {
      // bouquet : chaînes d'un bouquet ; 'none' = dans aucun bouquet
      bouquet: (v, params) => { if (v === 'none') return 'NOT EXISTS (SELECT 1 FROM bouquets b WHERE streams.id = ANY(b.stream_ids))'; params.push(Number(v) || 0); return `streams.id = ANY(SELECT unnest(stream_ids) FROM bouquets WHERE id = $${params.length})`; },
      // serveur : autorisé (server_ids) OU en cours d'exécution dessus ; 'any' = tous serveurs (server_ids vide)
      server: (v, params) => { if (v === 'any') return "coalesce(array_length(streams.server_ids, 1), 0) = 0"; params.push(Number(v) || 0); return `($${params.length} = ANY(streams.server_ids) OR streams.server_id = $${params.length})`; },
      // mode : 'relay' = au moins un relais configuré (relay_map), 'direct' = aucun
      mode: (v) => v === 'relay' ? "streams.relay_map IS NOT NULL AND streams.relay_map::text NOT IN ('{}', 'null')" : v === 'direct' ? "(streams.relay_map IS NULL OR streams.relay_map::text IN ('{}', 'null'))" : '',
    },
    beforeCreate: (b) => ({ ...b, ...scanFields(b), ...normModes(b), ...(b.tv_archive_hours !== undefined ? { tv_archive_duration: Math.ceil((Number(b.tv_archive_hours) || 0) / 24) } : {}), ...normalizeCategories(b), sources: normSources(b.sources), http_headers: b.http_headers ? JSON.stringify(b.http_headers) : undefined, relay_map: b.relay_map ? JSON.stringify(b.relay_map) : undefined, source_maps: b.source_maps ? JSON.stringify(b.source_maps) : undefined }),
    beforeUpdate: async (b, req) => { if (b.relay_map !== undefined && req?.params?.id) { const old = await one('SELECT relay_map FROM streams WHERE id=$1', [req.params.id]); req._prevRelay = old?.relay_map || {}; } return {  ...b, ...scanFields(b), ...normModes(b), ...(b.tv_archive_hours !== undefined ? { tv_archive_duration: Math.ceil((Number(b.tv_archive_hours) || 0) / 24) } : {}), ...normalizeCategories(b), sources: b.sources !== undefined ? normSources(b.sources) : undefined, http_headers: b.http_headers ? JSON.stringify(b.http_headers) : undefined, relay_map: b.relay_map ? JSON.stringify(b.relay_map) : undefined, source_maps: b.source_maps ? JSON.stringify(b.source_maps) : undefined }; },
    beforeDelete: async (id) => { await stopAnywhere(id); await query('UPDATE bouquets SET stream_ids = array_remove(stream_ids, $1) WHERE $1 = ANY(stream_ids)', [Number(id)]).catch(() => {}); await cacheDelPattern('line:content:*').catch(() => {}); },
    onChange: async (action, id, req) => {
      if ((action === 'create' || action === 'update') && id) {
        if (Array.isArray(req.body?.bouquet_ids)) await syncBouquets('stream', id, req.body.bouquet_ids);
        if (action === 'update' && req.body?.restart_on_edit === true) {
          // « Redémarrer après modification » = le flux doit tourner après l'enregistrement, même s'il avait été arrêté par un admin
          await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [id]).catch(() => {});
          await restartEverywhere(id).catch(() => {});
          await syncServers(id, { force: true }).catch(() => {});
          return;
        }
        // relais modifié : redémarre le flux sur les serveurs cibles concernés (leur source change)
        if (action === 'update' && req._prevRelay && req.body?.relay_map !== undefined && req.body.restart_on_edit !== true) {
          const nw = req.body.relay_map || {}; const running = await sm.runningServers(id).catch(() => []);
          for (const sid of running) if (String(nw[String(sid)] || '') !== String(req._prevRelay[String(sid)] || '')) {
            if (sid === config.serverId) sm.restart(id).catch(() => {}); else await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'restart', id }));
          }
        }
        // applique la répartition serveurs (démarre / arrête sur les bons serveurs) — flux permanents : immédiat
        syncServers(id).catch(() => {});
      }
    },
  });

  const admin = app.requireRole('admin'); // eslint-disable-line no-unused-vars
  const permView = P('streams_view'), permRestart = P('streams_restart'), permStartStop = P('streams_start_stop'), permLogs = P('streams_logs');
  const permBulk = P('streams_bulk'), permTools = P('streams_tools'), permArchive = P('streams_archive'), permImport = P('streams_import'), permEdit = P('streams_edit');

  // détail enrichi (bouquets)
  app.get('/:id/full', { preHandler: permView }, async (req, reply) => {
    const s = await one('SELECT * FROM streams WHERE id=$1', [req.params.id]);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    return { ...s, bouquet_ids: await bouquetsOf('stream', s.id), running_servers: await sm.runningServers(s.id), ...sm.localState(s.id) };
  });

  app.post('/:id/start', { preHandler: permStartStop }, async (req, reply) => {
    const s = await one('SELECT id, server_ids FROM streams WHERE id=$1', [req.params.id]);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    await audit(req, 'stream.start', 'streams', s.id);
    await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [s.id]);
    try { const r = await syncServers(s.id, { force: true }); const ls = sm.localState(s.id); return app.hasPermission(req, 'streams_view_servers') ? { ok: true, local: ls, ...ls, started_on: r.started, targets: r.targets, running: r.running } : { ok: true }; }
    catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  /** Carte « quel serveur exécute quel flux » (Redis, 1 appel) : { streamId: [serverId, …] } */
  // ---------- Lecteur web : compatibilité des chaînes (auto / incompatible / forcée) ----------
  app.get('/web-compat', { preHandler: permView }, async () => {
    const rows = await many(`SELECT id, name, logo, category_id, web_player, web_source, sources, current_source_idx, codec_info, sources_info, deinterlace_mode, custom_ffmpeg_args, enabled FROM streams WHERE system_key IS NULL ORDER BY stream_order ASC, id ASC`);
    const pipe = redis.pipeline(); for (const r of rows) pipe.exists(`web:unsupported:${r.id}`); const unsup = await pipe.exec().catch(() => []);
    const cats = new Map((await many(`SELECT id, name FROM categories WHERE type='live'`)).map((c) => [c.id, c.name]));
    return rows.map((r, i) => { const d = sm.webDecisionFromRow(r); return { id: r.id, name: r.name, logo: r.logo, category: cats.get(r.category_id) || '', enabled: r.enabled, web_player: r.web_player || 'auto', web_source: r.web_source || '', auto_unsupported: !!d?.deinterlace || !!unsup[i]?.[1], interlaced: !!d?.deinterlace }; });
  });
  /** Lien dédié au lecteur web d'une chaîne (flux non entrelacé, lancé à la demande). web_source vide = retiré. */
  app.put('/:id/web-source', { preHandler: permEdit }, async (req, reply) => {
    const id = Number(req.params.id); const url = String(req.body?.web_source || '').trim();
    if (url && (url.length > 2000 || !/^(https?|rtmp|rtsp|srt|udp):\/\/\S+$/i.test(url))) return reply.code(400).send({ error: 'Lien invalide : il doit commencer par http://, https://, rtmp://, rtsp://, srt:// ou udp://' });
    const row = await one('UPDATE streams SET web_source=$2 WHERE id=$1 AND system_key IS NULL RETURNING id', [id, url || null]);
    if (!row) return reply.code(404).send({ error: 'Introuvable' });
    await redis.del(`web:probe:src:${id}`, `web:unsupported:${id}`).catch(() => {});
    await cacheDelPattern('cpc:live:*').catch(() => {});
    await audit(req, 'stream.web_source', 'streams', id, { set: !!url });
    return { ok: true, web_source: url };
  });
  app.put('/web-compat', { preHandler: permEdit }, async (req, reply) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : [req.body?.id]).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const mode = String(req.body?.web_player || 'auto');
    if (!['auto', 'off', 'on'].includes(mode)) return reply.code(400).send({ error: 'Mode invalide' });
    if (!ids.length) return reply.code(400).send({ error: 'Aucune chaîne' });
    await query(`UPDATE streams SET web_player=$2 WHERE id = ANY($1)`, [ids, mode]);
    if (mode === 'on') { const pipe = redis.pipeline(); for (const id of ids) pipe.del(`web:unsupported:${id}`); await pipe.exec().catch(() => {}); }
    await cacheDelPattern('cpc:live:*').catch(() => {}); // catalogue du lecteur web (cache 60 s)
    await audit(req, 'stream.web_compat', 'streams', ids[0], { ids, web_player: mode });
    return { ok: true, updated: ids.length };
  });

  app.get('/running/map', { preHandler: permView }, async (req) => {
    const map = await sm.runningMap();
    // 3.25 — sans le sous-droit « serveurs qui diffusent » : on sait qu'un flux tourne, pas sur quel serveur (0 = serveur non précisé)
    return app.hasPermission(req, 'streams_view_servers') ? map : Object.fromEntries(Object.keys(map || {}).map((k) => [k, [0]]));
  });
  /** Détail par serveur (démarré à, clients, source) pour chaque flux en cours — bouton « +N » de la colonne état */
  app.get('/running/details', { preHandler: permView }, async () => sm.runningDetails());
  app.post('/:id/stop', { preHandler: permStartStop }, async (req) => {
    await audit(req, 'stream.stop', 'streams', Number(req.params.id));
    return { ok: await stopAnywhere(req.params.id) };
  });
  app.post('/:id/restart', { preHandler: permRestart }, async (req, reply) => {
    await audit(req, 'stream.restart', 'streams', Number(req.params.id));
    await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [Number(req.params.id)]);
    try {
      const id = Number(req.params.id);
      const r1 = await restartEverywhere(id); const r2 = await syncServers(id, { force: true });
      const remote = [...new Set([...(r2.running || []), ...(r2.targets || [])])].filter((x) => x !== config.serverId);
      if (remote.length) setTimeout(async () => {
        const r = await playTest(id).catch((e) => ({ error: e.message }));
        if (r.error) return sysLog('stream', `#${id} : test de lecture impossible — ${r.error}`, { level: 'warn', meta: { stream_id: id } });
        for (const x of r.results.filter((x) => remote.includes(x.server_id))) sysLog('stream', `#${id} : test de lecture (${x.ext}) sur ${x.server} → ${x.verdict === 'OK' ? `OK (${x.bytes} octets en ${x.ms} ms)` : x.verdict} — ${x.url}`, { level: x.verdict === 'OK' ? 'info' : 'error', meta: { stream_id: id, server_id: x.server_id } });
      }, 12000).unref();
      return app.hasPermission(req, 'streams_view_servers') ? { ok: true, restarted: r1, ...r2 } : { ok: true };
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  /** Ordre d'affichage dans le panel (stream_order), indépendant de l'ordre des bouquets : { ids: [...] } */
  app.post('/reorder', { preHandler: permBulk }, async (req) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean);
    const start = Number(req.body?.start) || 0;
    // une seule requête (tout ou rien) au lieu d'une par chaîne
    await query('UPDATE streams s SET stream_order = $2::int + v.ord - 1 FROM unnest($1::int[]) WITH ORDINALITY AS v(id, ord) WHERE s.id = v.id', [ids, start]);
    await cacheDelPattern('cat:live:*');
    await audit(req, 'stream.reorder', 'streams', null, { count: ids.length });
    return { ok: true };
  });
  /** Efface les erreurs (dernier message, compteur, historique des redémarrages) d'un stream ou de tous */
  const clearErrors = async (ids) => {
    const w = ids ? 'WHERE id = ANY($1)' : ''; const p = ids ? [ids] : [];
    await query(`UPDATE streams SET last_error = NULL, restart_count = 0, status = CASE WHEN status IN ('error','no_source') THEN 'stopped' ELSE status END ${w}`, p);
    await query(`DELETE FROM stream_restarts ${ids ? 'WHERE stream_id = ANY($1)' : ''}`, p);
    if (ids) for (const id of ids) sm.resetRestarts?.(id); else sm.resetRestarts?.();
  };
  app.post('/:id/clear-errors', { preHandler: permEdit }, async (req) => { await clearErrors([Number(req.params.id)]); await audit(req, 'stream.clear_errors', 'streams', Number(req.params.id)); return { ok: true }; });
  app.post('/clear-errors', { preHandler: permBulk }, async (req) => { const ids = req.body?.ids?.length ? req.body.ids.map(Number) : null; await clearErrors(ids); await audit(req, 'stream.clear_errors_all', 'streams', null, { ids }); return { ok: true }; });

  /** Actions de masse sur l'état : start / stop / restart */
  app.post('/bulk-action', { preHandler: permBulk }, async (req) => {
    const { ids = [], action } = req.body || {};
    await audit(req, `stream.bulk_${action}`, 'streams', null, { ids });
    if (action === 'start' || action === 'restart') await query('UPDATE streams SET admin_stopped=false WHERE id = ANY($1)', [ids.map(Number)]);
    for (const id of ids) {
      if (action === 'start') syncServers(id, { force: true }).catch(() => {});
      else if (action === 'stop') stopAnywhere(id);
      else if (action === 'restart') restartEverywhere(id).then(() => syncServers(id, { force: true })).catch(() => {});
    }
    return { ok: true, count: ids.length };
  });

  /**
   * Édition de masse : { ids, set: { category_ids?, add_category_ids?, server_ids?, add_server_ids?, transcode_profile_id?, on_demand?, enabled?, user_agent?, tv_archive_duration? },
   *                     bouquets: { set?: [], add?: [], remove?: [] }, restart?: bool }
   */
  /** Répartition serveurs en masse : { ids, mode: 'add'|'remove'|'move'|'set', servers: [id…], from, to }
   *  add = ajoute les serveurs à chaque flux ; remove = les retire ; move = remplace `from` par `to` ; set = liste exacte (vide = n'importe quel serveur).
   *  Applique immédiatement la répartition (démarre / arrête sur les bons serveurs) pour les flux permanents ou en cours. */
  app.post('/bulk-servers', { preHandler: permBulk }, async (req, reply) => {
    const { ids = [], mode, servers = [], from, to } = req.body || {};
    const list = ids.map(Number).filter(Boolean); const srv = (servers || []).map(Number).filter(Boolean);
    if (!list.length) return reply.code(400).send({ error: 'Aucun flux sélectionné' });
    const known = new Set((await many('SELECT id FROM servers WHERE enabled = true')).map((r) => r.id));
    for (const x of [...srv, from, to].filter((v) => v != null)) if (!known.has(Number(x))) return reply.code(400).send({ error: `Serveur ${x} inconnu ou désactivé` });
    const newMode = ['active', 'on_demand'].includes(req.body?.new_mode) ? req.body.new_mode : null;
    // un mode est demandé : les flux en configuration héritée passent d'abord en modes par serveur (server_ids ou main + on_demand global)
    if (newMode) await query(`UPDATE streams s SET server_modes = (SELECT COALESCE(jsonb_object_agg(x::text, CASE WHEN s.on_demand THEN 'on_demand' ELSE 'active' END), '{}'::jsonb)
      FROM unnest(CASE WHEN cardinality(s.server_ids) > 0 THEN s.server_ids ELSE ARRAY(SELECT id FROM servers WHERE type = 'main' LIMIT 1) END) x)
      WHERE s.id = ANY($1) AND COALESCE(s.server_modes, '{}'::jsonb) = '{}'::jsonb`, [list]);
    // add : un flux « sans serveur » (= main) garde le main et reçoit les serveurs ajoutés
    if (mode === 'add' && srv.length) await query(`UPDATE streams SET server_ids = (SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest((CASE WHEN server_ids = '{}' THEN ARRAY(SELECT id FROM servers WHERE type = 'main' LIMIT 1) ELSE server_ids END) || $2::int[]) x) WHERE id = ANY($1)`, [list, srv]);
    else if (mode === 'remove' && srv.length) await query(`UPDATE streams SET server_ids = COALESCE((SELECT array_agg(x ORDER BY x) FROM unnest(server_ids) x WHERE NOT (x = ANY($2::int[]))), '{}') WHERE id = ANY($1)`, [list, srv]);
    else if (mode === 'move' && from && to) await query(`UPDATE streams SET server_ids = (SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(array_replace(CASE WHEN server_ids = '{}' THEN ARRAY[1] ELSE server_ids END, $2::int, $3::int)) x) WHERE id = ANY($1)`, [list, Number(from), Number(to)]);
    else if (mode === 'set') await query('UPDATE streams SET server_ids = $2 WHERE id = ANY($1)', [list, srv]);
    else return reply.code(400).send({ error: 'Mode ou serveurs manquants' });
    // flux à modes par serveur : on réaligne server_modes sur la nouvelle liste (serveurs retirés → supprimés ; ajoutés → mode demandé, sinon on_demand global)
    const touched = mode === 'move' ? [Number(to)] : srv;
    await query(`UPDATE streams s SET server_modes = (SELECT COALESCE(jsonb_object_agg(x::text, CASE WHEN $2::text IS NOT NULL AND x = ANY($3::int[]) THEN $2::text ELSE COALESCE(s.server_modes ->> x::text, $2::text, CASE WHEN s.on_demand THEN 'on_demand' ELSE 'active' END) END), '{}'::jsonb) FROM unnest(s.server_ids) x)
      WHERE s.id = ANY($1) AND COALESCE(s.server_modes, '{}'::jsonb) <> '{}'::jsonb`, [list, newMode, touched]);
    if (newMode && mode === 'set') await query(`UPDATE streams s SET server_modes = (SELECT COALESCE(jsonb_object_agg(x::text, $2::text), '{}'::jsonb) FROM unnest(s.server_ids) x) WHERE s.id = ANY($1)`, [list, newMode]);
    await audit(req, 'stream.bulk_servers', 'streams', null, { ids: list, mode, servers: srv, from, to, new_mode: newMode });
    // applique tout de suite : flux en cours quelque part -> force (démarre sur les nouvelles cibles, arrête sur les anciennes)
    const running = await sm.runningMap().catch(() => ({}));
    let applied = 0;
    for (const id of list) { const on = (running[String(id)] || []).length > 0; syncServers(id, { force: on }).catch(() => {}); applied++; await new Promise((r) => setTimeout(r, 150)); }
    return { ok: true, count: applied };
  });
  app.post('/bulk-edit', { preHandler: permBulk }, async (req, reply) => {
    const { ids = [], set = {}, bouquets, restart = false } = req.body || {};
    if (!ids.length) return reply.code(400).send({ error: 'ids requis' });
    const sets = []; const params = [ids.map(Number)];
    const push = (sql, v) => { params.push(v); sets.push(sql.replace('?', `$${params.length}`)); };
    let catChanged = false;
    if (Array.isArray(set.category_ids)) { push('category_ids = ?', set.category_ids.map(Number)); catChanged = true; }
    if (Array.isArray(set.add_category_ids) && set.add_category_ids.length) { push('category_ids = (SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), \'{}\') FROM unnest(category_ids || ?::int[]) x)', set.add_category_ids.map(Number)); catChanged = true; }
    if (Array.isArray(set.remove_category_ids) && set.remove_category_ids.length) { push(`category_ids = COALESCE((SELECT array_agg(x) FROM unnest(category_ids) x WHERE NOT (x = ANY(?::int[]))), '{}')`, set.remove_category_ids.map(Number)); catChanged = true; }
    if (Array.isArray(set.server_ids)) push('server_ids = ?', set.server_ids.map(Number));
    if (Array.isArray(set.add_server_ids) && set.add_server_ids.length) push('server_ids = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(server_ids || ?::int[]) x)', set.add_server_ids.map(Number));
    // modes par serveur : { sid: active | on_demand | off } fusionné flux par flux ('off' = retiré) ; server_ids recalculé
    let modesPatch = null;
    if (set.server_modes_patch && typeof set.server_modes_patch === 'object') { modesPatch = {}; for (const [k, v] of Object.entries(set.server_modes_patch)) if (Number(k) > 0 && ['active', 'on_demand', 'off'].includes(v)) modesPatch[String(Number(k))] = v; if (!Object.keys(modesPatch).length) modesPatch = null; }
    if (modesPatch) { push(`server_modes = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each_text(COALESCE(server_modes, '{}'::jsonb) || ?::jsonb) AS e(k, v) WHERE e.v <> 'off')`, JSON.stringify(modesPatch)); }
    if (set.transcode_profile_id !== undefined) push('transcode_profile_id = ?', set.transcode_profile_id || null);
    if (set.custom_ffmpeg_args !== undefined) push('custom_ffmpeg_args = ?', set.custom_ffmpeg_args || null);
    if (typeof set.on_demand === 'boolean') push('on_demand = ?', set.on_demand);
    if (typeof set.enabled === 'boolean') push('enabled = ?', set.enabled);
    if (set.user_agent !== undefined) push('user_agent = ?', set.user_agent || null);
    if (set.tv_archive_duration !== undefined) { push('tv_archive_duration = ?', Number(set.tv_archive_duration) || 0); push('tv_archive_hours = ?', (Number(set.tv_archive_duration) || 0) * 24); }
    if (set.tv_archive_hours !== undefined) { push('tv_archive_hours = ?', Number(set.tv_archive_hours) || 0); push('tv_archive_duration = ?', Math.ceil((Number(set.tv_archive_hours) || 0) / 24)); }
    if (set.tv_archive_server_id !== undefined) push('tv_archive_server_id = ?', set.tv_archive_server_id ? Number(set.tv_archive_server_id) : null);
    if (set.epg_source_id !== undefined) push('epg_source_id = ?', set.epg_source_id || null);
    // flux en configuration héritée (server_modes vide) : matérialiser d'abord les modes depuis server_ids (ou main) + on_demand global, pour ne pas perdre les autres serveurs
    if (modesPatch) await query(`UPDATE streams s SET server_modes = (SELECT COALESCE(jsonb_object_agg(x::text, CASE WHEN s.on_demand THEN 'on_demand' ELSE 'active' END), '{}'::jsonb)
      FROM unnest(CASE WHEN cardinality(s.server_ids) > 0 THEN s.server_ids ELSE ARRAY(SELECT id FROM servers WHERE type = 'main' LIMIT 1) END) x)
      WHERE s.id = ANY($1) AND COALESCE(s.server_modes, '{}'::jsonb) = '{}'::jsonb`, [ids.map(Number)]);
    if (sets.length) await query(`UPDATE streams SET ${sets.join(', ')} WHERE id = ANY($1)`, params);
    if (modesPatch) await query(`UPDATE streams SET server_ids = COALESCE((SELECT array_agg((k)::int ORDER BY (k)::int) FROM jsonb_object_keys(server_modes) AS t(k)), '{}') WHERE id = ANY($1)`, [ids.map(Number)]);
    if (catChanged) await query(`UPDATE streams SET category_id = category_ids[1] WHERE id = ANY($1)`, [ids.map(Number)]);
    if (bouquets) await bulkBouquets('stream', ids, bouquets);
    await cacheDelPattern('cat:live:*');
    await audit(req, 'stream.bulk_edit', 'streams', null, { ids, set, bouquets });
    if (restart) for (const id of ids) if (sm.isRunning(id)) sm.restart(id).catch(() => {});
    if (Array.isArray(set.server_ids) || set.add_server_ids?.length || modesPatch) for (const id of ids) syncServers(Number(id)).catch(() => {});
    if (set.enabled === false) for (const id of ids) stopAnywhere(id);
    return { ok: true, count: ids.length };
  });

  /** Scanne toutes les sources d'un flux (pistes, codecs, résolution, FPS, débit) -> sources_info */
  const probeAll = async (sources, userAgent, httpHeaders) => {
    const hdr = httpHeaders && typeof httpHeaders === 'object' ? Object.entries(httpHeaders).map(([k, v]) => `${k}: ${v}\r\n`).join('') : '';
    return Promise.all((sources || []).map(async (url, i) => ({ index: i, url, ...(await sm.probe(url, { userAgent, headers: hdr || undefined })), scanned_at: new Date() })));
  };
  /** Pourquoi une line ne voit-elle pas cette chaîne ? Vérifications point par point */
  app.get('/:id/visibility', { preHandler: permView }, async (req, reply) => {
    const s = await one('SELECT id, name, enabled, system_key, is_radio, category_id, category_ids FROM streams WHERE id=$1', [req.params.id]);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const username = String(req.query.username || '').trim();
    const lineScope = await app.scopeUserIds(req); // 3.25 — un revendeur ne teste que ses lines
    const line = username ? await one(`SELECT id, username, enabled, admin_enabled, exp_date, bouquet_ids, package_id FROM lines WHERE username=$1${lineScope ? ' AND owner_id = ANY($2)' : ''}`, lineScope ? [username, lineScope] : [username]) : null;
    const checks = [];
    checks.push({ ok: !!s.enabled, label: 'Stream activé', detail: s.enabled ? '' : 'Le stream est désactivé' });
    const inB = await many('SELECT id, name FROM bouquets WHERE $1 = ANY(stream_ids) ORDER BY id', [s.id]);
    checks.push({ ok: inB.length > 0, label: 'Présent dans au moins un bouquet', detail: inB.map((b) => b.name).join(', ') || 'Dans aucun bouquet' });
    const liveCats = new Set((await many("SELECT id FROM categories WHERE type='live'")).map((c) => c.id));
    const cids = (s.category_ids?.length ? s.category_ids : s.category_id != null ? [s.category_id] : []).map(Number);
    const validCats = cids.filter((c) => liveCats.has(c));
    checks.push({ ok: validCats.length > 0, label: 'Catégorie live valide', detail: validCats.length ? `catégorie(s) ${validCats.join(', ')}` : `catégories ${cids.join(', ') || 'aucune'} : aucune n'est une catégorie LIVE existante — les apps masquent la chaîne. Assignez une catégorie live.` });
    if (username) {
      if (!line) checks.push({ ok: false, label: `Line « ${username} »`, detail: 'Line introuvable' });
      else {
        checks.push({ ok: !!(line.enabled && line.admin_enabled), label: 'Line active', detail: line.enabled && line.admin_enabled ? '' : 'Line désactivée' });
        checks.push({ ok: !line.exp_date || new Date(line.exp_date) > new Date(), label: 'Line non expirée', detail: line.exp_date ? `expire le ${new Date(line.exp_date).toLocaleDateString('fr-FR')}` : 'illimitée' });
        let ids = line.bouquet_ids || [];
        if (!ids.length && line.package_id) ids = (await one('SELECT bouquet_ids FROM packages WHERE id=$1', [line.package_id]))?.bouquet_ids || [];
        const common = inB.filter((b) => ids.map(Number).includes(b.id));
        checks.push({ ok: common.length > 0, label: 'Un bouquet en commun', detail: common.length ? common.map((b) => b.name).join(', ') : `bouquets de la line : ${ids.join(', ') || 'aucun'} ; bouquets du stream : ${inB.map((b) => b.id).join(', ') || 'aucun'}` });
        const { lineContent } = await import('../services/lineAuth.js');
        const content = await lineContent(line);
        checks.push({ ok: content.streams.includes(s.id), label: 'Présent dans le contenu calculé de la line (cache)', detail: content.streams.includes(s.id) ? `position ${content.streams.indexOf(s.id) + 1} / ${content.streams.length}` : 'absent — cache line:content périmé ? (purgé maintenant)' });
        if (!content.streams.includes(s.id)) await cacheDelPattern(`line:content:${line.id}:*`).catch(() => {});
      }
    }
    return { stream: { id: s.id, name: s.name }, line: line ? { id: line.id, username: line.username } : null, checks, ok: checks.every((c) => c.ok), hint: 'Les apps mettent en cache la playlist : après correction, rechargez la playlist / l\'EPG dans l\'application (ou attendez 60 s pour le cache API).' };
  });
  /** Scan des sources — accepte la liste NON enregistrée du formulaire ({ sources, user_agent, http_headers }) : analyse et mapping possibles avant d'enregistrer */
  app.post('/:id/scan', { preHandler: PA('streams_tools', 'streams_view_sources') }, async (req, reply) => {
    const s = await one('SELECT * FROM streams WHERE id=$1', [req.params.id]);
    if (!s) return reply.code(404).send({ error: 'Introuvable' });
    const b = req.body || {};
    const sources = Array.isArray(b.sources) && b.sources.length ? b.sources.map(String).slice(0, 50) : (s.sources || []);
    const results = await probeAll(sources, b.user_agent ?? s.user_agent, b.http_headers ?? s.http_headers);
    if (JSON.stringify(sources) === JSON.stringify(s.sources || [])) await query('UPDATE streams SET sources_info=$2, scanned_at=now() WHERE id=$1', [s.id, JSON.stringify(results)]);
    await audit(req, 'stream.scan', 'streams', s.id);
    return results;
  });
  /** Scan d'une liste d'URLs sans stream enregistré (création) */
  app.post('/scan-urls', { preHandler: permTools }, async (req) => {
    const b = req.body || {}; const sources = (Array.isArray(b.sources) ? b.sources : []).map(String).filter(Boolean).slice(0, 50);
    return probeAll(sources, b.user_agent, b.http_headers);
  });
  /** Scan de masse (arrière-plan) */
  app.post('/bulk-scan', { preHandler: PA('streams_tools', 'streams_view_sources') }, async (req) => {
    const ids = (req.body?.ids || []).map(Number);
    (async () => { for (const id of ids) { const s = await one('SELECT * FROM streams WHERE id=$1', [id]); if (!s) continue; const results = await Promise.all((s.sources || []).map(async (url, i) => ({ index: i, url, ...(await sm.probe(url, { userAgent: s.user_agent })), scanned_at: new Date() }))); await query('UPDATE streams SET sources_info=$2, scanned_at=now() WHERE id=$1', [id, JSON.stringify(results)]); } })().catch(() => {});
    return { ok: true, count: ids.length };
  });
  /** Log FFmpeg du flux (ce serveur) */
  /** Log FFmpeg : local, sinon demandé au serveur qui exécute le flux (réponse via Redis) */
  app.get('/:id/log', { preHandler: PA('streams_logs', 'streams_view_sources') }, async (req) => {
    const id = Number(req.params.id);
    const local = sm.logTail(id, 20000);
    if (local || sm.isRunning(id)) return { log: local, server_id: config.serverId };
    const s = await one('SELECT server_id, server_ids FROM streams WHERE id=$1', [id]);
    const running = await sm.runningServers(id).catch(() => []);
    const remote = running.find((x) => x !== config.serverId) || (s?.server_id && s.server_id !== config.serverId ? s.server_id : null) || (s?.server_ids?.find((x) => x !== config.serverId));
    if (!remote) return { log: '' };
    const nonce = Math.random().toString(36).slice(2, 10);
    await redis.publish(`server:${remote}:cmd`, JSON.stringify({ cmd: 'log', id, nonce }));
    for (let i = 0; i < 20; i++) { const raw = await redis.get(`stream:${id}:log:${nonce}`); if (raw != null) { await redis.del(`stream:${id}:log:${nonce}`); return { log: raw, server_id: remote }; } await new Promise((r) => setTimeout(r, 200)); }
    return { log: '', server_id: remote, error: `Le serveur ${remote} n'a pas répondu (version ancienne ou hors ligne — Serveurs → Tester la liaison)` };
  });

  /** Test de lecture réel : simule une application (line active) contre chaque serveur qui exécute le flux, en TS et en HLS.
   *  Renvoie pour chaque serveur : URL appelée, code HTTP, octets reçus en 5 s, erreur réseau. */
  app.get('/:id/play-test', { preHandler: PA('streams_tools', 'streams_view_servers') }, async (req, reply) => {
    if (!(await ownLine(req, req.query.line))) return reply.code(403).send({ error: 'Indiquez une de vos lines pour ce test' });
    return playTest(Number(req.params.id), { lineName: req.query.line, ip: req.ip });
  });

  /** Historique des redémarrages d'un flux (source concernée, source suivante, durée de vie, raison) */
  app.get('/:id/restarts', { preHandler: permLogs }, async (req) => {
    const id = Number(req.params.id);
    const rows = await many('SELECT id, created_at, reason, source_idx, source, next_source_idx, uptime_s FROM stream_restarts WHERE stream_id=$1 ORDER BY id DESC LIMIT 100', [id]);
    const st = await one('SELECT name, sources, restart_count FROM streams WHERE id=$1', [id]);
    return { stream: st, rows };
  });

  /** Connexions actives sur ce flux (lecteurs .ts / HLS, tous serveurs) */
  app.get('/:id/clients', { preHandler: PA('streams_view', 'streams_view_clients') }, async (req) => {
    const id = Number(req.params.id);
    const { readConns } = await import('../services/lineAuth.js');
    const ids = await redis.smembers(`stream:${id}:clients`);
    const conns = (await readConns(ids)).map((c) => ({ ...c, started: Number(c.started) })).sort((a, b) => a.started - b.started);
    // 3.25 — un revendeur voit le nombre total, mais seulement le détail des connexions de ses lines, avec ses sous-droits
    const scope = await app.scopeUserIds(req);
    if (!scope) return { count: conns.length, connections: conns };
    const mine = new Set((await many('SELECT id FROM lines WHERE owner_id = ANY($1)', [scope])).map((l) => String(l.id)));
    return { count: conns.length, connections: maskDeep('line', req.user, conns.filter((c) => mine.has(String(c.line_id)))) };
  });

  /** Analyse d'une source (ffprobe) sans l'enregistrer */
  app.post('/probe', { preHandler: permTools }, async (req) => {
    const { url, user_agent } = req.body || {};
    return sm.probe(url, { userAgent: user_agent });
  });

  /** Aperçu d'un flux en cours : renvoie l'URL HLS admin (token temporaire) */
  /** Aperçu admin : lit le flux LÀ OÙ IL TOURNE (main ou edge) sans jamais le relancer ni en démarrer une copie ailleurs.
   *  Flux arrêté : démarré sur le serveur que le load balancer choisirait pour un lecteur (jamais sur le main s'il n'y est pas assigné). */
  app.get('/:id/preview', { preHandler: permTools }, async (req, reply) => {
    const id = Number(req.params.id);
    const stream = await one('SELECT id, name, server_ids, relay_map, admin_stopped FROM streams WHERE id=$1', [id]);
    if (!stream) return reply.code(404).send({ error: 'Stream introuvable' });
    let where = null;
    const running = await sm.runningServers(id);
    if (running.includes(config.serverId)) where = config.serverId;
    else if (running.length) where = running[0];
    else {
      const { server, local, offline } = await pickServer(stream, null, null);
      if (offline) return reply.code(503).send({ error: 'Les serveurs de ce flux sont hors ligne : impossible de le démarrer' });
      if (local || !server || server.id === config.serverId) {
        try { await sm.start(id, { manual: true }); } catch (e) { return reply.code(500).send({ error: e.message }); }
        where = config.serverId;
      } else {
        if (stream.admin_stopped) await query('UPDATE streams SET admin_stopped=false WHERE id=$1', [id]).catch(() => {});
        await redis.publish(`server:${server.id}:cmd`, JSON.stringify({ cmd: 'start', id, manual: true }));
        const t0 = Date.now(); let on = false;
        while (Date.now() - t0 < 20000) { await new Promise((r) => setTimeout(r, 500)); if (await sm.runningOn(id, server.id)) { on = true; break; } }
        if (!on) return reply.code(504).send({ error: `Le serveur ${server.name || server.id} n'a pas démarré le flux (voir ses logs)` });
        where = server.id;
      }
    }
    const tok = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    await redis.hset(`preview:${tok}`, { id, sid: where }); await redis.expire(`preview:${tok}`, 600);
    return { url: `/api/streams/preview/${tok}/index.m3u8`, server_id: where };
  });
  app.get('/preview/:tok/:file', async (req, reply) => {
    const meta = await redis.hgetall(`preview:${req.params.tok}`).catch(() => null);
    if (!meta?.id) return reply.code(404).send('expired');
    const id = Number(meta.id); const sid = Number(meta.sid || config.serverId);
    const file = String(req.params.file || '').replace(/[^a-z0-9_.]/gi, '');
    const rewrite = (txt) => txt.split('\n').map((l) => (l && !l.startsWith('#') ? `/api/streams/preview/${req.params.tok}/${l.trim()}` : l)).join('\n');
    if (sid !== config.serverId) {
      // flux sur un autre serveur : proxy de ses fichiers HLS via l'accès interne (jeton de relais)
      const srv = await one('SELECT id, host, http_port FROM servers WHERE id=$1', [sid]);
      if (!srv) return reply.code(404).send('nf');
      const url = `http://${srv.host}${srv.http_port === 80 ? '' : ':' + srv.http_port}/internal/hls/${id}/${file}?token=${sm.relayToken(id)}`;
      let res;
      try { res = await undiciRequest(url, { method: 'GET', headersTimeout: 8000, bodyTimeout: 20000 }); } catch { return reply.code(502).send('unreachable'); }
      if (res.statusCode !== 200) { await res.body.text().catch(() => {}); return reply.code(res.statusCode === 403 ? 502 : 404).send('nf'); }
      if (file.endsWith('.m3u8')) return reply.type('application/vnd.apple.mpegurl').header('Cache-Control', 'no-cache').send(rewrite(await res.body.text()));
      return reply.type('video/mp2t').send(res.body);
    }
    const fs = await import('node:fs'); const path = await import('node:path');
    const f = path.join(config.hlsDir, String(id), file);
    if (!fs.existsSync(f)) return reply.code(404).send('nf');
    if (file.endsWith('.m3u8')) return reply.type('application/vnd.apple.mpegurl').header('Cache-Control', 'no-cache').send(rewrite(fs.readFileSync(f, 'utf8')));
    return reply.type('video/mp2t').send(fs.createReadStream(f));
  });

  /** Programme EPG en cours / suivant pour une liste de chaînes (survol dans la liste) */
  app.get('/now-playing', { preHandler: permView }, async (req) => {
    const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 200);
    if (!ids.length) return {};
    const rows = await many(`SELECT s.id, p.title, p.description, p.start_at, p.stop_at, p.category,
        (SELECT n.title FROM epg_programmes n WHERE n.channel_id = s.epg_channel_id AND (s.epg_source_id IS NULL OR n.source_id = s.epg_source_id) AND n.start_at >= p.stop_at ORDER BY n.start_at LIMIT 1) AS next_title,
        (SELECT n.start_at FROM epg_programmes n WHERE n.channel_id = s.epg_channel_id AND (s.epg_source_id IS NULL OR n.source_id = s.epg_source_id) AND n.start_at >= p.stop_at ORDER BY n.start_at LIMIT 1) AS next_start
      FROM streams s JOIN LATERAL (SELECT * FROM epg_programmes p WHERE p.channel_id = s.epg_channel_id AND (s.epg_source_id IS NULL OR p.source_id = s.epg_source_id) AND p.start_at <= now() AND p.stop_at > now() ORDER BY p.start_at DESC LIMIT 1) p ON true
      WHERE s.id = ANY($1) AND s.epg_channel_id IS NOT NULL AND s.epg_channel_id <> ''`, [ids]);
    const out = {}; for (const r of rows) out[r.id] = r; return out;
  });

  /** Inventaire des enregistrements catch-up d'une chaîne : segments (local + serveurs qui la diffusent), plages continues, programmes EPG couverts */
  /** Qualité adaptative : qualités proposées par une source (bouton « Vérifier la source » de la fiche d'un stream) */
  app.post('/abr-check', { preHandler: permEdit }, async (req, reply) => {
    const { sourceRenditions, labelOf } = await import('../services/abr.js');
    const url = String(req.body?.url || '').trim(); if (!/^https?:\/\//i.test(url)) return reply.code(400).send({ error: 'La qualité adaptative demande une source HLS en http(s) (lien .m3u8)' });
    try { const r = await sourceRenditions(url, { userAgent: req.body?.user_agent || getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20'), headers: req.body?.http_headers && typeof req.body.http_headers === 'object' ? req.body.http_headers : null }); return { renditions: r.map((x) => ({ ...x, label: labelOf(x) })) }; }
    catch (e) { return reply.code(502).send({ error: `Source illisible depuis le serveur principal : ${e.message}` }); }
  });
  app.get('/:id/archive', { preHandler: PA('streams_archive', 'streams_view_archive') }, async (req, reply) => {
    const id = Number(req.params.id);
    const stream = await one('SELECT id, name, epg_channel_id, epg_source_id, tv_archive_hours, tv_archive_duration, tv_archive_server_id, tv_archive_quality FROM streams WHERE id=$1', [id]);
    if (!stream) return reply.code(404).send({ error: 'Stream introuvable' });
    const segSecs = Number(getSetting('archive_segment_seconds', 60)) || 60;
    const servers = []; const all = [];
    for (const srv of await archiveServersFor(stream)) {
      try {
        let data;
        if (srv.id === config.serverId) { const fs = await import('node:fs'); const path = await import('node:path'); const dir = sm.archivePath(id); let segs = []; try { segs = fs.readdirSync(dir).filter((f) => /^\d+\.ts$/.test(f)).map((f) => { let size = 0; try { size = fs.statSync(path.join(dir, f)).size; } catch {} return { t: Number(f.slice(0, -3)), size }; }).sort((a, b) => a.t - b.t); } catch {} data = { segments: segs, archiver: await sm.archiverState(id) }; }
        else data = await remoteArchive(srv, id);
        const size = data.segments.reduce((a, x) => a + x.size, 0);
        servers.push({ id: srv.id, name: srv.name, type: srv.type, segments: data.segments.length, size, archiver: data.archiver || null, first: data.segments[0]?.t || null, last: data.segments.at(-1)?.t || null });
        for (const x of data.segments) all.push({ ...x, server_id: srv.id });
      } catch (e) { servers.push({ id: srv.id, name: srv.name, type: srv.type, error: e.message }); }
    }
    all.sort((a, b) => a.t - b.t);
    // plages continues (trou > 2 segments = nouvelle plage)
    const ranges = [];
    for (const x of all) { const r = ranges.at(-1); if (r && x.server_id === r.server_id && x.t - r.end_t <= segSecs * 2.5) { r.end_t = x.t; r.size += x.size; r.segments++; } else ranges.push({ server_id: x.server_id, start_t: x.t, end_t: x.t, size: x.size, segments: 1 }); }
    const out = ranges.map((r) => ({ ...r, start: new Date(r.start_t * 1000).toISOString(), end: new Date((r.end_t + segSecs) * 1000).toISOString(), duration_s: r.end_t + segSecs - r.start_t }));
    // programmes EPG dans la fenêtre couverte
    let programmes = [];
    if (stream.epg_channel_id && all.length) {
      const from = new Date(all[0].t * 1000), to = new Date((all.at(-1).t + segSecs) * 1000);
      const params = [stream.epg_channel_id, from, to]; let where = 'channel_id = $1 AND stop_at > $2 AND start_at < $3';
      if (stream.epg_source_id) { params.push(stream.epg_source_id); where += ` AND source_id = $${params.length}`; }
      const rows = await many(`SELECT title, description, category, start_at, stop_at FROM epg_programmes WHERE ${where} ORDER BY start_at`, params);
      programmes = rows.map((p) => {
        const ps = new Date(p.start_at).getTime() / 1000, pe = new Date(p.stop_at).getTime() / 1000; let covered = 0, size = 0; let sid = null;
        for (const x of all) { const a = Math.max(x.t, ps), b = Math.min(x.t + segSecs, pe); if (b > a) { covered += b - a; size += x.size * ((b - a) / segSecs); sid = sid ?? x.server_id; } }
        const dur = Math.max(1, pe - ps);
        return { title: p.title, description: p.description, category: p.category, start: p.start_at, stop: p.stop_at, duration_s: dur, covered_s: Math.round(covered), covered_pct: Math.min(100, Math.round(covered / dur * 100)), size: Math.round(size), server_id: sid, start_param: fmtStart(ps), duration_min: Math.ceil(dur / 60) };
      }).filter((p) => p.covered_s >= 30);
    }
    return { stream: { id: stream.id, name: stream.name, hours: Number(stream.tv_archive_hours) || Number(stream.tv_archive_duration) * 24 || 0, quality: stream.tv_archive_quality || getSetting('archive_quality', 'off') || 'off', server_id: stream.tv_archive_server_id || null }, segment_seconds: segSecs, servers, ranges: out, programmes, total_size: all.reduce((a, x) => a + x.size, 0) };
  });
  /** Suppression d'une plage d'archive (epoch from/to en secondes) sur un serveur */
  app.delete('/:id/archive', { preHandler: permArchive }, async (req, reply) => {
    const id = Number(req.params.id); const from = Number(req.query.from) || 0, to = Number(req.query.to) || 0, sid = Number(req.query.server_id) || config.serverId;
    if (!to) return reply.code(400).send({ error: 'from/to requis' });
    if (sid === config.serverId) { const fs = await import('node:fs'); const path = await import('node:path'); const dir = sm.archivePath(id); let n = 0; try { for (const f of fs.readdirSync(dir)) { const m = /^(\d+)\.ts$/.exec(f); if (m && Number(m[1]) >= from && Number(m[1]) <= to) { fs.unlinkSync(path.join(dir, f)); n++; } } } catch {} await audit(req, 'stream.archive_delete', 'streams', id, { from, to, n }); return { deleted: n }; }
    const srv = await one('SELECT id, name, host, http_port FROM servers WHERE id=$1', [sid]); if (!srv) return reply.code(404).send({ error: 'Serveur introuvable' });
    try { const r = await remoteArchive(srv, id, 'DELETE', `&from=${from}&to=${to}`); await audit(req, 'stream.archive_delete', 'streams', id, { from, to, server_id: sid, n: r.deleted }); return r; } catch (e) { return reply.code(502).send({ error: e.message }); }
  });

  /** Import M3U de chaînes live (texte collé ou URL) */
  app.post('/import-m3u', { preHandler: permImport }, async (req, reply) => {
    let { content, url, category, on_demand = true, transcode_profile_id } = req.body || {};
    if (url) { const r = await undiciRequest(url, { maxRedirections: 5 }); content = await r.body.text(); }
    if (!content) return reply.code(400).send({ error: 'content ou url requis' });
    const items = parseM3u(content).filter((i) => i.url);
    if (!items.length) return reply.code(400).send({ error: 'Aucune entrée trouvée' });
    const job = await createJob({ type: 'm3u', target: 'live', items, options: { category, on_demand, transcode_profile_id, tmdb: false }, userId: req.user.id });
    return { job, count: items.length };
  });

  /** Historique des redémarrages d'un flux */

  /** État runtime en masse (pour la vue liste) */
  app.get('/state/all', { preHandler: P('streams_view') }, async () => liveClients(await many(`SELECT id, status, clients, bitrate_kbps, server_id, pid, restart_count, current_source_idx, last_error, started_at, codec_info, ${RESTARTS_24H} FROM streams WHERE system_key IS NULL`)));
}

/** Nombre de clients lu dans Redis au moment de la réponse : la colonne streams.clients n'est rafraîchie que toutes les 10 s par le
 *  moteur, la fenêtre de détail lit Redis en direct. En cas d'erreur Redis, on garde la colonne en base. */
async function liveClients(rows) {
  try { const { streamClientCounts } = await import('../services/lineAuth.js'); const n = await streamClientCounts(rows.map((r) => r.id)); return rows.map((r) => ({ ...r, clients: n[r.id] })); } catch { return rows; }
}

function normSources(s) {
  if (Array.isArray(s)) return s.map((x) => String(x).trim()).filter(Boolean);
  if (typeof s === 'string') return s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return [];
}

/** Arrête un flux, localement ou sur l'edge qui le fait tourner (via commande Redis). */
/** Redémarre un flux partout où il tourne (local + edges) — utilisé après modification. */
async function restartEverywhere(id) {
  id = Number(id);
  const servers = await sm.runningServers(id).catch(() => []);
  let done = false; const where = [];
  if (sm.isRunning(id) || sm.localState(id).running) { await sm.restart(id); done = true; where.push(config.serverId); }
  for (const sid of servers) if (sid !== config.serverId) { await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'restart', id })); done = true; where.push(sid); }
  sysLog('stream', `#${id} : redémarrage demandé${where.length ? ` sur [${where.join(',')}]` : ' — aucun serveur ne l\'exécutait, démarrage sur les serveurs cibles'}`, { meta: { stream_id: id } });
  return done;
}
/**
 * Met les serveurs en conformité avec la configuration du flux :
 *  - cibles = server_ids (vide = ce serveur main) ; les maîtres de relais tournent en interne sans être « cibles clients »
 *  - flux permanent (ou force) : démarre sur chaque cible où il ne tourne pas
 *  - arrête sur tout serveur qui l'exécute sans être cible ni maître de relais d'une cible
 */

/** Test de lecture réel : simule une application (line active) contre chaque serveur qui exécute le flux, en TS et en HLS.
 *  Renvoie pour chaque serveur : URL appelée, code HTTP, octets reçus en 5 s, erreur réseau, verdict. */
export async function playTest(id, { lineName = null, ip = '127.0.0.1' } = {}) {
  const st = await one('SELECT id, name, server_ids, enabled FROM streams WHERE id=$1', [id]);
  if (!st) return { error: 'Flux introuvable' };
  const line = lineName
    ? await one('SELECT id, username, password FROM lines WHERE username=$1', [String(lineName)])
    : await one(`SELECT l.id, l.username, l.password FROM lines l WHERE l.enabled = true AND (l.exp_date IS NULL OR l.exp_date > now()) AND l.is_trial = false
                 AND EXISTS (SELECT 1 FROM bouquets b WHERE b.id = ANY(l.bouquet_ids) AND $1 = ANY(b.stream_ids)) ORDER BY l.id LIMIT 1`, [id]).catch(() => null)
      || await one(`SELECT id, username, password FROM lines WHERE enabled = true AND (exp_date IS NULL OR exp_date > now()) ORDER BY id LIMIT 1`);
  if (!line) return { error: 'Aucune line active pour tester (créez une line avec ce flux dans son bouquet)' };
  const { onlineServers, serverBaseUrl } = await import('../services/loadBalancer.js');
  const servers = await onlineServers();
  const running = await sm.runningServers(id).catch(() => []);
  const targets = servers.filter((s) => running.includes(s.id) || (st.server_ids?.length ? st.server_ids.includes(s.id) : s.id === config.serverId));
  const fetchOne = async (url) => {
    const t0 = Date.now(); const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 5000);
    try {
      const res = await undiciRequest(url, { method: 'GET', signal: ac.signal, maxRedirections: 0, headers: { 'user-agent': 'NetCast-PlayTest/1.0', 'x-forwarded-for': ip } });
      let bytes = 0;
      try { for await (const chunk of res.body) { bytes += chunk.length; if (bytes > 1_500_000) break; } } catch {}
      clearTimeout(timer);
      return { status: res.statusCode, location: res.headers.location || null, bytes, ms: Date.now() - t0, content_type: res.headers['content-type'] || null };
    } catch (e) { clearTimeout(timer); return { status: 0, bytes: 0, ms: Date.now() - t0, error: e.name === 'AbortError' ? 'aucune réponse en 5 s' : e.message }; }
  };
  const results = [];
  for (const s of targets) {
    const base = serverBaseUrl(s);
    for (const ext of ['ts', 'm3u8']) {
      const url = `${base}/live/${line.username}/${line.password}/${id}.${ext}`;
      const r = await fetchOne(url);
      let verdict;
      if (r.status === 0) verdict = `INJOIGNABLE — ${r.error} (pare-feu ? port ${s.http_port} fermé ? nginx arrêté ?)`;
      else if (r.status === 302) verdict = `REDIRIGE vers ${r.location} (ce serveur ne se considère pas comme exécutant le flux)`;
      else if (r.status !== 200) verdict = `HTTP ${r.status}`;
      else if (ext === 'ts' && r.bytes < 64_000) verdict = `HTTP 200 mais ${r.bytes} octets en ${r.ms} ms — pas de vidéo (FFmpeg ne produit rien : voir Log FFmpeg)`;
      else verdict = 'OK';
      results.push({ server_id: s.id, server: s.name, online: s.online, running: running.includes(s.id), ext, url: url.replace(`/${line.password}/`, '/***/'), ...r, verdict });
    }
  }
  return { stream: st.name, line: line.username, results, app_url: `${serverBaseUrl(servers.find((s) => s.id === config.serverId) || { host: '127.0.0.1', http_port: config.port })}/live/${line.username}/***/${id}.ts` };
}

async function syncServers(id, { force = false } = {}) {
  id = Number(id);
  const s = await one('SELECT id, enabled, on_demand, admin_stopped, server_ids, relay_map, server_modes FROM streams WHERE id=$1', [id]);
  if (!s) return { started: [], stopped: [] };
  const modes = s.server_modes && typeof s.server_modes === 'object' ? s.server_modes : {};
  const hasModes = Object.keys(modes).length > 0;
  // server_ids vide = « n'importe quel serveur » : le load balancer place le flux où il veut (edge compris) ; le main ne lance
  // alors le flux que chez lui (permanent) et ne coupe/verrouille JAMAIS un autre serveur qui le diffuse.
  // server_ids renseigné = liste exclusive : les serveurs non listés sont arrêtés et verrouillés 2 min.
  const exclusive = !!s.server_ids?.length;
  const targets = (exclusive ? s.server_ids : [config.serverId]).map(Number);
  const masters = new Set(targets.map((t) => Number(s.relay_map?.[String(t)] || 0)).filter((m) => m && !targets.includes(m)));
  let running = await sm.runningServers(id).catch(() => []);
  // le serveur local fait foi sur son propre état (une clé Redis peut survivre 45 s à un processus mort)
  running = running.filter((r) => r !== config.serverId); if (sm.isRunning(id) || sm.localState(id).running) running.push(config.serverId);
  const started = [], stopped = [];
  const shouldRun = s.enabled && !s.admin_stopped && (force || !s.on_demand || hasModes);
  // modes par serveur : seuls les serveurs « actif » sont lancés d'office (les « on-demand » attendent un spectateur), sauf démarrage forcé
  const wantsStart = (t) => force || !hasModes ? true : modes[String(t)] === 'active';
  if (force && !s.enabled) sysLog('stream', `#${id} : démarrage refusé — flux désactivé`, { level: 'warn', meta: { stream_id: id } });
  // cibles + maîtres : relances autorisées ; serveurs retirés : verrou 2 min contre les relances automatiques (relais, lecteurs)
  for (const t of [...targets, ...masters]) await redis.del(sm.DENY_KEY(id, t)).catch(() => {});
  if (exclusive) for (const r of running) if (!targets.includes(r) && !masters.has(r)) await redis.set(sm.DENY_KEY(id, r), '1', 'EX', 120).catch(() => {});
  // flux « n'importe où » déjà en cours sur un autre serveur : on ne le double pas sur le main
  const startTargets = exclusive || !running.length ? targets : [];
  if (shouldRun) for (const t of startTargets) if (!running.includes(t) && wantsStart(t)) {
    if (t === config.serverId) await sm.start(id, { manual: force }).catch((e) => sysLog('stream', `#${id} : démarrage local impossible : ${e.message}`, { level: 'error', meta: { stream_id: id } }));
    else {
      await redis.publish(`server:${t}:cmd`, JSON.stringify({ cmd: 'start', id, manual: force }));
      // vérification différée : si le serveur distant n'a rien lancé sous 8 s, on le dit clairement dans les logs
      // 12 s après : test de lecture réel contre le serveur distant, résultat dans Logs (inutile de cliquer « Tester la lecture »)
      setTimeout(async () => {
        const r = await playTest(id).catch((e) => ({ error: e.message }));
        if (r.error) return sysLog('stream', `#${id} : test de lecture sur le serveur ${t} impossible — ${r.error}`, { level: 'warn', meta: { stream_id: id, server_id: t } });
        for (const x of r.results.filter((x) => x.server_id === t)) sysLog('stream', `#${id} : test de lecture (${x.ext}) sur ${x.server} → ${x.verdict === 'OK' ? `OK (${x.bytes} octets en ${x.ms} ms)` : x.verdict} — ${x.url}`, { level: x.verdict === 'OK' ? 'info' : 'error', meta: { stream_id: id, server_id: t } });
      }, 12000).unref();
      setTimeout(async () => { const on = await sm.runningOn(id, t).catch(() => true); if (!on) { const st = await redis.hgetall(`server:${t}:stats`).catch(() => null); sysLog('stream', `#${id} : le serveur ${t} n'a pas démarré le flux après la demande du main — ${st?.ts ? `il est en ligne (version ${st.version || 'ancienne, < 1.9.5'}) mais ne traite pas les commandes : mettez-le à jour depuis Serveurs et testez la liaison` : 'il ne joint pas Redis du main (hors ligne ?)'}`, { level: 'error', meta: { stream_id: id, server_id: t } }); } }, 8000).unref();
    }
    started.push(t);
  }
  if (exclusive) for (const r of running) if (!targets.includes(r) && !masters.has(r)) {
    if (r === config.serverId) await sm.stop(id).catch(() => {});
    else await redis.publish(`server:${r}:cmd`, JSON.stringify({ cmd: 'stop', id }));
    stopped.push(r);
  }
  if (force || started.length || stopped.length) sysLog('stream', `#${id} : répartition serveurs — cibles [${targets.join(',')}], en cours [${running.join(',')}], démarré sur [${started.join(',')}], arrêté sur [${stopped.join(',')}]`, { meta: { stream_id: id } });
  return { started, stopped, targets, running };
}
/** Arrêt administratif : marque admin_stopped (aucun relance automatique) et coupe le flux sur TOUS les serveurs qui le diffusent. */
export async function stopAnywhere(id, { admin = true } = {}) {
  id = Number(id);
  if (admin) await query('UPDATE streams SET admin_stopped=true WHERE id=$1', [id]);
  let stopped = false;
  if (sm.isRunning(id) || sm.localState(id).running) { await sm.stop(id); stopped = true; }
  const servers = await sm.runningServers(id).catch(() => []);
  for (const sid of servers) if (sid !== config.serverId) { await redis.publish(`server:${sid}:cmd`, JSON.stringify({ cmd: 'stop', id })); stopped = true; }
  if (!stopped) await query(`UPDATE streams SET status='stopped', pid=NULL, clients=0 WHERE id=$1`, [id]);
  return stopped;
}

// ---- Catégories & profils : routes séparées ----
export async function categoryRoutes(app) {
  const read = app.requirePermission('categories_manage', 'streams_view_bouquets', 'vod_view_bouquets'), write = app.requirePermission('categories_manage');
  registerCrud(app, { guards: { read, create: write, update: write, delete: write, bulk: write }, table: 'categories', fields: ['type', 'name', 'sort_order', 'parent_id'], orderBy: 'type, sort_order, name', invalidate: ['cat:*'],
    listSelect: `categories.*, (SELECT count(*)::int FROM streams s WHERE categories.id = ANY(s.category_ids)) + (SELECT count(*)::int FROM movies m WHERE categories.id = ANY(m.category_ids)) + (SELECT count(*)::int FROM series x WHERE categories.id = ANY(x.category_ids)) AS items_count` });
}
export async function profileRoutes(app) {
  registerCrud(app, { guards: { read: app.requirePermission('streams_view', 'vod_view') }, table: 'transcode_profiles', fields: ['name', 'description', 'ffmpeg_args'], orderBy: 'id' });
}
