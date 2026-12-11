// Sources « plateforme » (v2.9.35) : un lien de page YouTube / Twitch / Dailymotion (/ Kick, Vimeo…) collé tel quel comme source
// est résolu en URL de flux direct (HLS) avec yt-dlp au moment du démarrage de FFmpeg et du scan. Ces URL expirent
// (quelques heures) : la résolution est refaite à chaque (re)démarrage ; un cache Redis court évite de marteler la plateforme.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';

const RE = /^https?:\/\/(?:www\.|m\.|live\.)?(youtube\.com|youtu\.be|twitch\.tv|dailymotion\.com|dai\.ly|kick\.com|vimeo\.com|facebook\.com|fb\.watch|tiktok\.com|rumble\.com)\//i;
export const isPlatformUrl = (u) => RE.test(String(u || '').trim());
export const platformName = (u) => { const m = RE.exec(String(u || '').trim()); if (!m) return null; const h = m[1].toLowerCase(); return h.startsWith('youtu') ? 'YouTube' : h === 'twitch.tv' ? 'Twitch' : h.startsWith('dai') ? 'Dailymotion' : h === 'kick.com' ? 'Kick' : h === 'vimeo.com' ? 'Vimeo' : h.startsWith('f') ? 'Facebook' : h === 'tiktok.com' ? 'TikTok' : 'Rumble'; };

export function ytdlpPath() {
  for (const p of [process.env.YTDLP_PATH, '/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp']) if (p && fs.existsSync(p)) return p;
  return null;
}

/** Résout un lien de page en URL de flux direct ; { url, title, live } ou lève une erreur lisible */
export async function resolvePlatformUrl(pageUrl, { userAgent, timeoutMs = 45000, force = false } = {}) {
  const key = `platform:resolve:${pageUrl}`;
  if (!force) { const c = await redis.get(key).catch(() => null); if (c) { try { return JSON.parse(c); } catch {} } }
  const bin = ytdlpPath();
  if (!bin) throw new Error('yt-dlp absent : sudo bash install.sh --update (ou : iptv-panel-helper ytdlp-update)');
  // -g : URL(s) directes ; format : un flux HLS/DASH « best » (un seul fichier muxé de préférence pour FFmpeg -c copy)
  // --print implique la simulation : 3 blocs imprimés dans l'ordre → titre, is_live, URL(s). Format muxé (vidéo+audio) HLS de préférence.
  const args = ['--no-playlist', '--no-warnings', '--no-check-certificates', '--socket-timeout', '20', '-f', 'best[protocol^=m3u8][acodec!=none]/best[acodec!=none][vcodec!=none]/best', '--print', '%(title)s', '--print', '%(is_live)s', '--print', 'urls'];
  if (userAgent) args.push('--user-agent', userAgent);
  const cookies = getSetting('platform_cookies_file', '') || '/etc/iptv-panel/cookies.txt';
  if (cookies && fs.existsSync(cookies)) args.push('--cookies', cookies);
  args.push(pageUrl);
  const out = await new Promise((resolve, reject) => execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 << 20 }, (e, stdout, stderr) => {
    if (e && !stdout) return reject(new Error(tidy(stderr || e.message)));
    resolve(String(stdout || ''));
  }));
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
  const urls = lines.filter((l) => /^https?:\/\//i.test(l));
  if (!urls.length) throw new Error('yt-dlp : aucune URL de flux renvoyée (direct terminé ? vidéo privée ?)');
  const title = lines[0] && !/^https?:\/\//i.test(lines[0]) ? lines[0] : '';
  const live = /^True$/i.test(lines[1] || '');
  const res = { url: urls[0], title, live, resolved_at: new Date().toISOString() };
  // direct : URL valable quelques heures (Twitch ~ 1 h) → cache 10 min ; VOD : 1 h
  await redis.set(key, JSON.stringify(res), 'EX', live ? 600 : 3600).catch(() => {});
  return res;
}
export const forgetPlatformUrl = (pageUrl) => redis.del(`platform:resolve:${pageUrl}`).catch(() => {});

function tidy(s) {
  const t = String(s || '').split('\n').map((l) => l.replace(/^ERROR:\s*/, '').trim()).filter(Boolean);
  const last = t[t.length - 1] || 'yt-dlp : échec';
  if (/not currently live|is offline|does not exist/i.test(last)) return `chaîne hors ligne : ${last.slice(0, 200)}`;
  if (/Sign in to confirm|cookies|login required|Private video/i.test(last)) return `accès refusé par la plateforme (connexion / cookies requis) : ${last.slice(0, 160)}`;
  return last.slice(0, 300);
}

/** Version installée de yt-dlp (ou null) */
export function ytdlpVersion() {
  const bin = ytdlpPath(); if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => execFile(bin, ['--version'], { timeout: 10000 }, (e, out) => resolve(e ? null : String(out).trim())));
}
export { sysLog };
