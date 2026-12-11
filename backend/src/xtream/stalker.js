// ============================================================
//  Portail Stalker / MAG (Ministra) minimal — lines de type "mac"
//  Endpoints : /portal.php, /server/load.php, /stalker_portal/server/load.php, /c/
//  Le STB s'identifie par le cookie mac=XX:XX:... ; la lecture passe ensuite
//  par les URLs Xtream classiques (/live/u/p/id.ts) avec les identifiants de la line.
// ============================================================
import { findLineByMac, lineStatus, lineContent, checkLineAccess } from '../services/lineAuth.js';
import { catalog } from './playerApi.js';
import { many, one, query } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';

function macFromReq(req) {
  const cookie = req.headers.cookie || '';
  const m = /mac=([0-9A-Fa-f:%]+)/.exec(cookie);
  const mac = m ? decodeURIComponent(m[1]) : (req.query?.mac || '');
  return mac.toUpperCase();
}
const js = (data) => ({ js: data });

export default async function stalkerRoutes(app) {
  app.get('/c/', async (req, reply) => reply.type('text/html').send('<html><head><meta http-equiv="refresh" content="0; url=/c/index.html"></head></html>'));
  app.get('/c/index.html', async (req, reply) => reply.type('text/html').send('<html><body>Portal OK</body></html>'));

  const handler = async (req, reply) => {
    const q = { ...(req.query || {}), ...(req.body || {}) };
    const type = q.type, action = q.action;
    const mac = macFromReq(req);
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const base = `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;

    if (type === 'stb' && action === 'handshake') return js({ token: Buffer.from(mac + ':' + Date.now()).toString('base64').replace(/=/g, '') });

    const line = await findLineByMac(mac);
    if (!line && mac) { const { registerFailure } = await import('../plugins/security.js'); registerFailure(req.ip, 'mac').catch(() => {}); }
    const st = line ? lineStatus(line) : 'Invalid';
    const access = line ? await checkLineAccess(line, req) : { ok: false };

    if (type === 'stb' && action === 'get_profile') {
      return js({
        id: line?.id ?? 0, name: mac, sname: mac, mac, status: st === 'Active' && access.ok ? 0 : 1, block_msg: st !== 'Active' ? st : (access.reason || ''),
        tariff_plan_id: 1, ls: 0, tv_genre_id: 0, default_timezone: getSetting('timezone', 'Europe/Paris'), locale: 'fr_FR', stb_type: 'MAG',
        parent_password: '0000', bright: 200, contrast: 127, saturation: 127, video_out: 'hdmi', playback_buffer_bytes: 0, playback_buffer_size: 0,
        audio_out: 1, mode: 1, hd: 1, show_channel_logo: 1, plasma_saving: 0, timeslot: 0, ts_enabled: 0, timeshift_enabled: 0,
      });
    }
    if (!line || st !== 'Active') return js({ status: 1, msg: st });

    if (type === 'account_info' && action === 'get_main_info') {
      return js({ mac, phone: line.exp_date ? new Date(line.exp_date).toISOString().slice(0, 10) : 'Unlimited', login: line.username, status: 0 });
    }
    if (type === 'stb' && (action === 'get_localization' || action === 'log' || action === 'set_parent_password')) return js({});
    if (type === 'watchdog') {
      // événements MAG (3.2) : le boîtier interroge régulièrement ; on lui remet le plus ancien en attente. Aucun en attente = réponse d'avant.
      if (action === 'confirm_event') { const id = Number(q.event_active_id); if (id) await query(`UPDATE mag_events SET status='confirmed', confirmed_at=now() WHERE id=$1 AND line_id=$2`, [id, line.id]); return js(true); }
      const ev = await one(`UPDATE mag_events SET status='sent', sent_at=now() WHERE id = (SELECT id FROM mag_events WHERE line_id=$1 AND status='pending' ORDER BY id LIMIT 1) RETURNING *`, [line.id]);
      if (!ev) return js({ data: [] });
      return js({ data: { msgs: 1, id: String(ev.id), event: ev.event, need_confirm: ev.event === 'send_msg' ? 1 : 0, msg: ev.msg || '', reboot_after_ok: 0, auto_hide_timeout: 0, send_time: new Date(ev.created_at).toISOString().slice(0, 19).replace('T', ' '), additional_services_on: 1, updated: { anec: 0, vclub: 0 } } });
    }
    if (type === 'epg' && action === 'get_data_table') return js({ data: [], total_items: 0 });

    const content = await lineContent(line);

    if (type === 'itv' && action === 'get_genres') {
      const cats = await catalog.liveCategories();
      return js([{ id: '*', title: 'All', alias: 'all' }, ...cats.map((c) => ({ id: String(c.id), title: c.name, alias: c.name.toLowerCase() }))]);
    }
    if (type === 'itv' && (action === 'get_all_channels' || action === 'get_ordered_list')) {
      const allowed = new Set(content.streams);
      let rows = (await catalog.streams()).filter((s) => allowed.has(s.id));
      if (q.genre && q.genre !== '*') rows = rows.filter((s) => String(s.category_id) === String(q.genre));
      const data = rows.map((s, i) => ({
        id: String(s.id), name: s.name, number: String(i + 1), tv_genre_id: String(s.category_id ?? 0), logo: s.logo || '', xmltv_id: s.epg_channel_id || '',
        cmd: `ffmpeg ${base}/live/${line.username}/${line.password}/${s.id}.ts`, use_http_tmp_link: '0', censored: 0, fav: 0, lock: 0, archive: 0, enable_tv_archive: 0,
      }));
      if (action === 'get_all_channels') return js({ data, total_items: data.length });
      const page = Math.max(1, Number(q.p || 1)); const per = 14;
      return js({ total_items: data.length, max_page_items: per, selected_item: 0, cur_page: page, data: data.slice((page - 1) * per, page * per) });
    }
    if ((type === 'itv' || type === 'vod') && action === 'create_link') {
      const cmd = String(q.cmd || '').replace(/^ffmpeg\s+/, '').replace(/^auto\s+/, '');
      return js({ id: 0, cmd: `ffmpeg ${cmd}`, streamer_id: 0, link_id: 0, load: 0, error: '' });
    }
    if (type === 'itv' && action === 'get_epg_info') return js({ data: {} });

    if (type === 'vod' && action === 'get_categories') {
      const cats = await catalog.movieCategories();
      return js([{ id: '*', title: 'All' }, ...cats.map((c) => ({ id: String(c.id), title: c.name }))]);
    }
    if (type === 'vod' && action === 'get_ordered_list') {
      const allowed = new Set(content.movies);
      let rows = (await catalog.movies()).filter((m) => allowed.has(m.id));
      if (q.category && q.category !== '*') rows = rows.filter((m) => String(m.category_id) === String(q.category));
      const page = Math.max(1, Number(q.p || 1)); const per = 14;
      const data = rows.slice((page - 1) * per, page * per).map((m) => ({
        id: String(m.id), name: m.name, screenshot_uri: m.poster || '', rating_imdb: m.rating ?? '', category_id: String(m.category_id ?? 0),
        cmd: `${base}/movie/${line.username}/${line.password}/${m.id}.${m.container || 'mp4'}`, is_series: 0,
      }));
      return js({ total_items: rows.length, max_page_items: per, cur_page: page, data });
    }
    return js({});
  };
  for (const p of ['/portal.php', '/server/load.php', '/stalker_portal/server/load.php', '/c/portal.php', '/c/server/load.php']) {
    app.get(p, handler);
    app.post(p, handler);
  }
}
