// Status des services : vérifications périodiques (ping ICMP, port TCP, HTTP) avec latence, historique 7 jours,
// résumé pour l'espace client (état, latence, disponibilité 24 h / 7 j, derniers points).
import net from 'node:net';
import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { one, many, query } from '../db/pool.js';
import { sysLog } from '../lib/logger.js';
import { redis } from '../lib/redis.js';

const running = new Set();
let timer = null;

export function parseTarget(m) {
  const t = String(m.target || '').trim();
  if (m.type === 'http') return { url: /^https?:\/\//i.test(t) ? t : `http://${t}` };
  const mm = /^\[?([^\]/:]+)\]?(?::(\d+))?$/.exec(t.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''));
  return { host: mm ? mm[1] : t, port: Number(m.port) || (mm && mm[2] ? Number(mm[2]) : null) };
}

/** Une vérification → { ok, latency_ms, error } */
export async function runCheck(m) {
  const timeout = Math.max(500, Number(m.timeout_ms) || 5000);
  const t0 = process.hrtime.bigint();
  const ms = () => Number((process.hrtime.bigint() - t0) / 1000n) / 1000;
  try {
    if (m.type === 'http') {
      const { url } = parseTarget(m);
      const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeout), headers: { 'User-Agent': 'NetCast-Monitor/1.0' } });
      try { await res.body?.cancel(); } catch {}
      const latency = Math.round(ms());
      if (res.status >= 400) return { ok: false, latency_ms: latency, error: `HTTP ${res.status}` };
      return { ok: true, latency_ms: latency };
    }
    const { host, port } = parseTarget(m);
    if (!host) return { ok: false, error: 'cible vide' };
    if (m.type === 'tcp') {
      if (!port) return { ok: false, error: 'port requis' };
      await new Promise((res, rej) => {
        const s = net.connect({ host, port, timeout });
        s.once('connect', () => { s.destroy(); res(); });
        s.once('timeout', () => { s.destroy(); rej(new Error('timeout')); });
        s.once('error', (e) => { s.destroy(); rej(e); });
      });
      return { ok: true, latency_ms: Math.round(ms()) };
    }
    // ping ICMP (binaire ping ; cap_net_raw ou setuid sur la plupart des distributions) ; repli TCP si un port est renseigné
    let out;
    try { out = await new Promise((res, rej) => execFile('ping', ['-n', '-c', '1', '-W', String(Math.max(1, Math.ceil(timeout / 1000))), host], { timeout: timeout + 2000 }, (e, so, se) => (e ? rej(Object.assign(new Error((so || se || e.message).trim().split('\n').slice(-1)[0].slice(0, 120)), { code: e.code })) : res(so)))); }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      // binaire ping absent (apt install iputils-ping) : repli sur une connexion TCP 443 puis 80 pour mesurer quand même
      for (const p of [port || 443, 80]) { try { await new Promise((res, rej) => { const s = net.connect({ host, port: p, timeout }); s.once('connect', () => { s.destroy(); res(); }); s.once('timeout', () => { s.destroy(); rej(new Error('timeout')); }); s.once('error', (er) => { s.destroy(); rej(er); }); }); return { ok: true, latency_ms: Math.round(ms()) }; } catch {} }
      throw new Error('ping non installé (apt install iputils-ping) et aucun port TCP 443/80 joignable');
    }
    const mt = /time[=<]\s*([\d.]+)\s*ms/i.exec(out);
    return { ok: true, latency_ms: mt ? Math.round(parseFloat(mt[1])) : Math.round(ms()) };
  } catch (e) {
    let error = String(e?.message || e || 'erreur').slice(0, 160);
    if (/ENOTFOUND|EAI_AGAIN/.test(error)) error = 'nom introuvable (DNS)';
    else if (/ECONNREFUSED/.test(error)) error = 'connexion refusée';
    else if (/timeout|TimeoutError|aborted/i.test(error)) error = 'délai dépassé';
    else if (/100% packet loss|Destination Host Unreachable/i.test(error)) error = 'aucune réponse';
    return { ok: false, latency_ms: null, error };
  }
}

async function checkOne(m) {
  if (running.has(m.id)) return; running.add(m.id);
  try {
    const r = await runCheck(m);
    const changed = m.last_ok !== null && m.last_ok !== undefined && m.last_ok !== r.ok;
    await query(`UPDATE monitors SET last_ok=$2, last_latency_ms=$3, last_error=$4, last_checked_at=now(), status_since = CASE WHEN last_ok IS DISTINCT FROM $2 THEN now() ELSE COALESCE(status_since, now()) END WHERE id=$1`, [m.id, r.ok, r.latency_ms ?? null, r.error || null]);
    await query(`INSERT INTO monitor_checks (monitor_id, ok, latency_ms, error) VALUES ($1,$2,$3,$4)`, [m.id, r.ok, r.latency_ms ?? null, r.error || null]);
    if (changed) sysLog('monitor', `${r.ok ? 'Rétabli' : 'Incident'} : « ${m.name} » (${m.type} ${m.target}${m.port ? ':' + m.port : ''})${r.ok ? ` — ${r.latency_ms} ms` : ` — ${r.error}`}`, { level: r.ok ? 'info' : 'warn', meta: { monitor_id: m.id } });
    await redis.publish('monitors:changed', String(m.id)).catch(() => {});
  } catch (e) { console.error('[monitor]', m.id, e.message); }
  finally { running.delete(m.id); }
}

export function startMonitoring() {
  if (timer) return;
  const tick = async () => {
    try {
      const due = await many(`SELECT * FROM monitors WHERE enabled AND (last_checked_at IS NULL OR last_checked_at < now() - (GREATEST(5, interval_secs) || ' seconds')::interval)`);
      await Promise.all(due.map(checkOne));
    } catch (e) { console.error('[monitor]', e.message); }
  };
  timer = setInterval(tick, 5000); timer.unref();
  tick().catch(() => {});
  setInterval(() => query(`DELETE FROM monitor_checks WHERE at < now() - interval '7 days'`).catch(() => {}), 3600_000).unref();
}

/** Résumé pour l'espace client / le panel : état courant + dispo + derniers points */
export async function monitorsSummary({ publicOnly = true, points = 40 } = {}) {
  const rows = await many(`SELECT m.*,
      (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE ok) / NULLIF(COUNT(*), 0), 2) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '24 hours') AS uptime_24h,
      (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE ok) / NULLIF(COUNT(*), 0), 2) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '7 days') AS uptime_7d,
      (SELECT ROUND(AVG(latency_ms)) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.ok AND c.at > now() - interval '24 hours') AS avg_latency_24h
     FROM monitors m WHERE enabled ${publicOnly ? 'AND public' : ''} ORDER BY sort_order, id`);
  const ids = rows.map((r) => r.id);
  const pts = ids.length ? await many(`SELECT monitor_id, at, ok, latency_ms FROM (SELECT monitor_id, at, ok, latency_ms, ROW_NUMBER() OVER (PARTITION BY monitor_id ORDER BY at DESC) rn FROM monitor_checks WHERE monitor_id = ANY($1)) x WHERE rn <= $2 ORDER BY at`, [ids, points]) : [];
  const byId = {}; for (const p of pts) (byId[p.monitor_id] = byId[p.monitor_id] || []).push({ t: p.at, ok: p.ok, ms: p.latency_ms });
  return rows.map((m) => ({ id: m.id, name: m.name, type: m.type, description: m.description || null, ...(publicOnly ? {} : { target: m.target, port: m.port, interval_secs: m.interval_secs, timeout_ms: m.timeout_ms, public: m.public, enabled: m.enabled, sort_order: m.sort_order }),
    ok: m.last_ok, latency_ms: m.last_latency_ms, error: m.last_error, checked_at: m.last_checked_at, since: m.status_since, uptime_24h: m.uptime_24h == null ? null : Number(m.uptime_24h), uptime_7d: m.uptime_7d == null ? null : Number(m.uptime_7d), avg_latency_24h: m.avg_latency_24h == null ? null : Number(m.avg_latency_24h), points: byId[m.id] || [] }));
}
