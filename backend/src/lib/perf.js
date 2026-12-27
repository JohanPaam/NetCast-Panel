// Diagnostic de performance : retard de la boucle d'événements Node (event loop lag), CPU / mémoire du processus,
// latence PostgreSQL et Redis, état du pool, routes les plus lentes (fenêtre glissante), processus FFmpeg / fallocate.
// Exposé sur /api/servers/perf et affiché dans Serveurs → Diagnostic. Alerte dans Logs quand le panel devient lent.
import fs from 'node:fs';
import os from 'node:os';
import cluster from 'node:cluster';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { pool, one, many } from '../db/pool.js';
import { redis } from './redis.js';
import { config } from '../config.js';
import { sysLog } from './logger.js';

const loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable();
const routes = new Map(); // "GET /x" -> { n, total, max, slow }
let lastCpu = process.cpuUsage(); let lastCpuAt = Date.now(); let cpuPct = 0;
let lastAlert = 0; let lagMaxWindow = 0;

export function perfHook(app) {
  app.addHook('onResponse', async (req, reply) => {
    const ms = reply.elapsedTime ?? reply.getResponseTime?.() ?? 0;
    const key = `${req.method} ${req.routeOptions?.url || req.routerPath || req.url.split('?')[0]}`;
    const r = routes.get(key) || { n: 0, total: 0, max: 0, slow: 0 };
    r.n++; r.total += ms; if (ms > r.max) r.max = ms; if (ms > 1000) r.slow++;
    routes.set(key, r);
  });
}

// fenêtre glissante : remise à zéro toutes les 5 min, alerte si la boucle d'événements a été bloquée > 500 ms ou lag moyen > 200 ms
setInterval(() => {
  const u = process.cpuUsage(lastCpu); const dt = Date.now() - lastCpuAt; lastCpu = process.cpuUsage(); lastCpuAt = Date.now();
  cpuPct = dt > 0 ? Math.round(((u.user + u.system) / 1000) / dt * 100) : 0;
  const max = loop.max / 1e6, mean = loop.mean / 1e6;
  if (max > lagMaxWindow) lagMaxWindow = max;
  if ((max > 500 || mean > 200) && Date.now() - lastAlert > 10 * 60_000) {
    lastAlert = Date.now();
    const top = topRoutes(3).map((r) => `${r.route} (${r.avg} ms moy., max ${r.max} ms)`).join(' ; ');
    sysLog('system', `Panel lent sur le serveur ${config.serverId} : boucle Node bloquée jusqu'à ${Math.round(max)} ms (moyenne ${Math.round(mean)} ms), CPU du processus ${cpuPct} % — routes les plus lentes : ${top || 'aucune'}. Voir Serveurs → Diagnostic.`, { level: 'warn', meta: { server_id: config.serverId } });
  }
  loop.reset();
}, 10_000).unref();
setInterval(() => { routes.clear(); lagMaxWindow = 0; }, 5 * 60_000).unref();

function topRoutes(n = 10) {
  return [...routes.entries()].map(([route, r]) => ({ route, n: r.n, avg: Math.round(r.total / r.n), max: Math.round(r.max), slow: r.slow })).sort((a, b) => b.avg * Math.log(b.n + 1) - a.avg * Math.log(a.n + 1)).slice(0, n);
}
function countProcs(name) {
  let n = 0;
  try { for (const d of fs.readdirSync('/proc')) { if (!/^\d+$/.test(d)) continue; try { const c = fs.readFileSync(`/proc/${d}/comm`, 'utf8').trim(); if (c === name) n++; } catch {} } } catch {}
  return n;
}
async function timed(fn) { const t = process.hrtime.bigint(); try { await fn(); return Number(process.hrtime.bigint() - t) / 1e6; } catch (e) { return -1; } }

export async function perfSnapshot() {
  const pgMs = await timed(() => one('SELECT 1'));
  const redisMs = await timed(() => redis.ping());
  let pg = null;
  try {
    pg = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE state = 'active')::int AS active,
                           count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_tx,
                           count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting,
                           coalesce(max(EXTRACT(EPOCH FROM (now() - query_start))) FILTER (WHERE state = 'active' AND query NOT ILIKE '%pg_stat_activity%'), 0)::int AS longest_active_s,
                           (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max_connections
                    FROM pg_stat_activity WHERE datname = current_database()`);
  } catch {}
  let slowQueries = [];
  try { slowQueries = await many(`SELECT left(query, 120) AS query, calls::int, round(mean_exec_time::numeric, 1)::float AS mean_ms, round(total_exec_time::numeric)::float AS total_ms FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) ORDER BY total_exec_time DESC LIMIT 8`); } catch {}
  let hls = null; try { const s = fs.statfsSync(config.hlsDir); hls = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch {}
  const mem = process.memoryUsage();
  return {
    server_id: config.serverId, version: config.version, uptime_s: Math.round(process.uptime()), role: cluster.isWorker ? `worker ${cluster.worker.id}` : 'principal', workers: Number(process.env.CLUSTER_WORKERS_ACTIVE || 0),
    loop: { mean_ms: Math.round(loop.mean / 1e6), max_ms: Math.round(loop.max / 1e6), p99_ms: Math.round(loop.percentile(99) / 1e6), max_window_ms: Math.round(lagMaxWindow) },
    cpu: { process_pct: cpuPct, cores: os.cpus().length, load1: os.loadavg()[0] },
    memory: { rss: mem.rss, heap_used: mem.heapUsed, heap_total: mem.heapTotal, total: os.totalmem(), free: os.freemem() },
    pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: config.db.max },
    pg: { latency_ms: pgMs, ...(pg || {}) }, redis: { latency_ms: redisMs },
    geoip: await import('./geoip.js').then(async (g) => { const st = g.geoipStatus(); return { ...st, problems: (await import('./accessRules.js')).geoProblems(st) }; }).catch(() => null),
    procs: { ffmpeg: countProcs('ffmpeg'), ffprobe: countProcs('ffprobe'), fallocate: countProcs('fallocate') },
    hls, routes: topRoutes(10), slow_queries: slowQueries,
  };
}
