// Process Monitor (3.1) : processus du panel sur CE serveur (FFmpeg par flux, Node, nginx, PostgreSQL, Redis…) lus dans /proc.
import fs from 'node:fs';
import os from 'node:os';
import { config } from '../config.js';

const WATCH = new Set(['ffmpeg', 'ffprobe', 'node', 'nginx', 'postgres', 'redis-server', 'sshfs', 'yt-dlp', 'pg_dump', 'gzip', 'rsync']);
export const KILLABLE = new Set(['ffmpeg', 'ffprobe']);
const TICK = 100; const PAGE = 4096; // CLK_TCK et taille de page sous Linux x86-64 / arm64

/** Une ligne de /proc/<pid>/stat → { comm, ticks, start, rss } (le nom peut contenir des espaces et des parenthèses) */
export function parseStat(raw) {
  const a = raw.indexOf('('), b = raw.lastIndexOf(')'); if (a < 0 || b < 0) return null;
  const f = raw.slice(b + 2).split(' ');
  return { comm: raw.slice(a + 1, b), ticks: Number(f[11]) + Number(f[12]), start: Number(f[19]), rss: Number(f[21]) * PAGE };
}
function readAll() {
  const out = new Map();
  let pids = []; try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch {}
  for (const pid of pids) { try { const s = parseStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); if (s && WATCH.has(s.comm)) out.set(Number(pid), s); } catch {} }
  return out;
}
/** Rôle et flux d'un processus d'après sa ligne de commande */
export function describe(comm, cmd, hlsDir = config.hlsDir) {
  if (comm === 'ffmpeg' || comm === 'ffprobe') {
    const esc = hlsDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let m = new RegExp(`${esc}/(\\d+)(/web)?/`).exec(cmd); if (m) return { kind: m[2] ? 'web' : 'live', stream_id: Number(m[1]) };
    m = /\/archive\/(\d+)\//.exec(cmd) || /\/(\d+)\/%s\.ts/.exec(cmd); if (m) return { kind: 'archive', stream_id: Number(m[1]) };
    return { kind: comm === 'ffprobe' ? 'probe' : 'other', stream_id: null };
  }
  if (comm === 'node') return { kind: /iptv-panel|src\/server\.js/.test(cmd) ? 'panel' : 'node', stream_id: null };
  return { kind: 'system', stream_id: null };
}

/** Deux lectures espacées de 500 ms : % CPU réel de chaque processus (100 = un cœur entier) */
export async function procSnapshot() {
  const a = readAll(); const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 500));
  const b = readAll(); const dt = (Date.now() - t0) / 1000;
  let up = 0; try { up = Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]); } catch {}
  const procs = [];
  for (const [pid, s] of b) {
    const prev = a.get(pid);
    let cmd = ''; try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); } catch {}
    procs.push({ pid, name: s.comm, cpu: prev ? Math.round(((s.ticks - prev.ticks) / TICK / dt) * 1000) / 10 : 0, rss: s.rss, uptime_s: Math.max(0, Math.round(up - s.start / TICK)), ...describe(s.comm, cmd),
      // jamais d'identifiants dans la sortie : mots de passe d'URL et de chaînes de connexion masqués
      cmd: cmd.replace(/(:\/\/[^:/\s@]+):[^@\s/]+@/g, '$1:***@').replace(/([?&](?:password|token|pass|key)=)[^&\s]+/gi, '$1***').slice(0, 600) });
  }
  return { server_id: config.serverId, cores: os.cpus().length, load: os.loadavg(), mem: { total: os.totalmem(), free: os.freemem() }, procs: procs.sort((x, y) => y.cpu - x.cpu) };
}
/** Arrêt d'un FFmpeg / ffprobe (le moteur relance tout seul un flux permanent). Jamais un autre processus. */
export function killProc(pid) {
  pid = Number(pid); if (!Number.isInteger(pid) || pid <= 1) throw new Error('pid invalide');
  let s = null; try { s = parseStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch {}
  if (!s) throw new Error(`processus ${pid} introuvable`);
  if (!KILLABLE.has(s.comm)) throw new Error(`seuls les processus FFmpeg peuvent être arrêtés d'ici (${pid} = ${s.comm})`);
  process.kill(pid, 'SIGTERM'); return { ok: true, pid, name: s.comm };
}
