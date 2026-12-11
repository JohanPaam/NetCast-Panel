// Profil CPU d'un processus Node (inspector / V8 sampling profiler) : « où part le CPU ? », par fonction et par fichier.
// Utilisé par Serveurs → Diagnostic → « Profiler le CPU » (worker API ou processus principal, local ou edge).
import inspector from 'node:inspector';
import cluster from 'node:cluster';

export async function cpuProfile(seconds = 15) {
  seconds = Math.max(3, Math.min(60, Number(seconds) || 15));
  const session = new inspector.Session(); session.connect();
  const post = (m, p = {}) => new Promise((res, rej) => session.post(m, p, (e, r) => (e ? rej(e) : res(r))));
  const cpu0 = process.cpuUsage(); const t0 = Date.now();
  try {
    await post('Profiler.enable'); await post('Profiler.setSamplingInterval', { interval: 1000 }); await post('Profiler.start');
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const { profile } = await post('Profiler.stop');
    const cpu = process.cpuUsage(cpu0); const wall = Date.now() - t0;
    const nodes = profile.nodes || []; const total = nodes.reduce((a, n) => a + (n.hitCount || 0), 0) || 1;
    const short = (u) => String(u || '').replace(/^file:\/\/.*?\/backend\//, '').replace(/^node:/, 'node:');
    const byFn = new Map(); const byFile = new Map();
    for (const n of nodes) {
      const h = n.hitCount || 0; if (!h) continue; const cf = n.callFrame || {};
      const file = cf.url ? short(cf.url) : '';
      const fn = `${cf.functionName || '(anonyme)'}${file ? ` — ${file}:${(cf.lineNumber || 0) + 1}` : ''}`;
      byFn.set(fn, (byFn.get(fn) || 0) + h);
      const fk = file || cf.functionName || '(programme)'; byFile.set(fk, (byFile.get(fk) || 0) + h);
    }
    // temps inclusif par fichier : chaque échantillon est attribué à tous les fichiers de sa pile (une fois par fichier)
    const parentOf = new Map(); for (const n of nodes) for (const c of n.children || []) parentOf.set(c, n.id);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const incl = new Map();
    for (const n of nodes) {
      const h = n.hitCount || 0; if (!h) continue; const seen = new Set(); let cur = n;
      while (cur) { const f = cur.callFrame?.url ? short(cur.callFrame.url) : null; if (f && !seen.has(f)) { seen.add(f); incl.set(f, (incl.get(f) || 0) + h); } cur = byId.get(parentOf.get(cur.id)); }
    }
    const pct = (h) => Math.round((h / total) * 1000) / 10;
    const list = (m, n = 25) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, h]) => ({ name: k, pct: pct(h) }));
    return {
      pid: process.pid, role: cluster.isWorker ? `worker ${cluster.worker.id}` : 'principal', seconds, samples: total, wall_ms: wall,
      cpu_pct: Math.round(((cpu.user + cpu.system) / 1000) / wall * 1000) / 10, user_pct: Math.round((cpu.user / 1000) / wall * 1000) / 10, system_pct: Math.round((cpu.system / 1000) / wall * 1000) / 10,
      top_functions: list(byFn, 30), top_files_self: list(byFile, 15), top_files_inclusive: list(incl, 15),
    };
  } finally { try { session.disconnect(); } catch {} }
}
