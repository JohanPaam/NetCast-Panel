// IPTV Checker : état d'une line Xtream (player_api.php du serveur visé) et test des chaînes d'une playlist M3U (ffprobe court).
// Aucun identifiant n'est journalisé ; les playlists chargées sont gardées 30 min dans <dataDir>/checker pour lister leurs catégories.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { one } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { parseM3u } from './vodImport.js';
import { qualityLabel } from './streamManager.js';

const UA = () => getSetting('default_user_agent', 'VLC/3.0.20 LibVLC/3.0.20');

/** Lien de line → { origin, username, password } : get.php / player_api.php (?username=&password=) ou /live|movie|series/user/pass/… ou /user/pass/id */
export function parseLineLink(link) {
  let u; try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  let username = u.searchParams.get('username'), password = u.searchParams.get('password');
  if (!username || !password) {
    const parts = u.pathname.split('/').filter(Boolean); if (['live', 'movie', 'series', 'timeshift'].includes(parts[0])) parts.shift();
    if (parts.length >= 3) [username, password] = parts.map(decodeURIComponent);
  }
  return username && password ? { origin: u.origin, username, password } : null;
}

const date = (v) => (v && Number(v) > 0 ? new Date(Number(v) * 1000).toISOString() : null);

export async function lineStatus(link) {
  const p = parseLineLink(link);
  if (!p) return { link, ok: false, error: 'Lien non reconnu (attendu : …/get.php?username=…&password=… ou …/live/utilisateur/motdepasse/…)' };
  const out = { link, server_host: new URL(p.origin).hostname, username: p.username };
  try {
    const r = await fetch(`${p.origin}/player_api.php?username=${encodeURIComponent(p.username)}&password=${encodeURIComponent(p.password)}`, { headers: { 'user-agent': UA() }, signal: AbortSignal.timeout(12000), redirect: 'follow' });
    out.powered_by = r.headers.get('x-powered-by') || r.headers.get('server') || null;
    const j = await r.json().catch(() => null); const ui = j?.user_info, si = j?.server_info || {};
    if (!ui) return { ...out, ok: false, error: `Réponse non Xtream (HTTP ${r.status})` };
    if (Number(ui.auth) === 0 && !ui.username) return { ...out, ok: false, status: ui.status || 'Invalid', error: 'Identifiants refusés' };
    // dernière connexion : absente de l'API Xtream ; connue seulement quand la line est une line de ce panel
    const local = await one('SELECT (SELECT max(started_at) FROM line_activity a WHERE a.line_id = l.id) AS last FROM lines l WHERE l.username=$1 AND l.password=$2', [p.username, p.password]).catch(() => null);
    return { ...out, ok: true, server_host: si.url || out.server_host, streaming_port: si.port || new URL(p.origin).port || (p.origin.startsWith('https') ? '443' : '80'), https_port: si.https_port || null,
      status: ui.status || null, line_type: String(ui.is_trial) === '1' ? 'Trial' : 'Official', start_date: date(ui.created_at), expiry_date: date(ui.exp_date), unlimited: !Number(ui.exp_date),
      allow_connection: ui.max_connections ?? null, active_connection: ui.active_cons ?? null, last_connection: local?.last || null, server_time: si.time_now || null, timezone: si.timezone || null, formats: ui.allowed_output_formats || [] };
  } catch (e) { return { ...out, ok: false, error: e.name === 'TimeoutError' ? 'Pas de réponse en 12 s' : `Serveur injoignable (${e.cause?.code || e.message})` }; }
}

/** Exécute fn sur chaque élément, n à la fois, en gardant l'ordre */
export async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const dir = () => path.join(config.dataDir, 'checker');
const fileOf = (id) => path.join(dir(), `${String(id).replace(/[^a-f0-9]/g, '')}.json`);

/** Charge une playlist M3U (30 min en cache) → { id, host, total, categories: [{ name, count }] } */
export async function loadPlaylist(url, refresh = false) {
  let u; try { u = new URL(String(url || '').trim()); } catch { throw Object.assign(new Error('Lien de playlist invalide'), { statusCode: 400 }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Lien http(s) attendu'), { statusCode: 400 });
  const id = crypto.createHash('sha1').update(u.href).digest('hex'); const f = fileOf(id);
  let items;
  if (!refresh && fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 30 * 60000) items = JSON.parse(fs.readFileSync(f, 'utf8'));
  else {
    const r = await fetch(u, { headers: { 'user-agent': UA() }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw Object.assign(new Error(`Playlist : HTTP ${r.status}`), { statusCode: 502 });
    const text = await r.text();
    if (text.length > 80 << 20) throw Object.assign(new Error('Playlist trop volumineuse (80 Mo maximum)'), { statusCode: 400 });
    items = parseM3u(text).map((x) => ({ name: x.name, group: x.group || '', url: x.url }));
    if (!items.length) throw Object.assign(new Error('Aucune chaîne trouvée : ce lien ne renvoie pas une playlist M3U'), { statusCode: 400 });
    fs.mkdirSync(dir(), { recursive: true });
    for (const old of fs.readdirSync(dir())) { const p = path.join(dir(), old); try { if (Date.now() - fs.statSync(p).mtimeMs > 30 * 60000) fs.unlinkSync(p); } catch {} }
    fs.writeFileSync(f, JSON.stringify(items));
  }
  const counts = new Map(); for (const x of items) counts.set(x.group, (counts.get(x.group) || 0) + 1);
  return { id, host: u.hostname, total: items.length, categories: [...counts].map(([name, count]) => ({ name, count })) };
}

export function playlistChannels(id, group) {
  const f = fileOf(id);
  if (!fs.existsSync(f)) throw Object.assign(new Error('Playlist expirée : rechargez-la'), { statusCode: 404 });
  return JSON.parse(fs.readFileSync(f, 'utf8')).filter((x) => x.group === group).slice(0, 5000);
}

/** Une chaîne répond-elle ? ffprobe court (12 s) : en ligne + qualité (résolution, codec) */
export function checkChannel(url) {
  return new Promise((resolve) => {
    if (!/^(https?|rtmp|rtsp|udp|srt):\/\//i.test(String(url))) return resolve({ url, online: false, error: 'lien non pris en charge' });
    const t0 = Date.now();
    const args = ['-v', 'error', '-print_format', 'json', '-show_streams', '-analyzeduration', '2000000', '-probesize', '2000000'];
    if (/^https?:/i.test(url)) args.push('-user_agent', UA(), '-rw_timeout', '10000000');
    execFile(config.ffprobe, [...args, url], { timeout: 12000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      let streams = []; try { streams = JSON.parse(stdout || '{}').streams || []; } catch {}
      const v = streams.find((s) => s.codec_type === 'video'), a = streams.find((s) => s.codec_type === 'audio');
      if (!streams.length) return resolve({ url, online: false, ms: Date.now() - t0, error: err?.killed ? 'pas de réponse en 12 s' : String(stderr || err?.message || 'aucun flux').trim().split('\n').pop().replace(`${url}: `, '').slice(0, 160) });
      const [n, d] = String(v?.avg_frame_rate || v?.r_frame_rate || '0/1').split('/').map(Number); const interlaced = !!v?.field_order && !['progressive', 'unknown'].includes(v.field_order);
      resolve({ url, online: true, ms: Date.now() - t0, quality: v ? qualityLabel({ width: v.width, height: v.height, fps: d ? Math.round(n / d) : 0, interlaced }) : 'audio', resolution: v ? `${v.width}×${v.height}` : null, video: v?.codec_name || null, audio: a?.codec_name || null });
    });
  });
}
