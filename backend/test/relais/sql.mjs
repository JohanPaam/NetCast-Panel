// 3.19.0 — les requêtes des alertes et du tableau de capacité, lancées sur une vraie base au schéma du panel
// (workflow GitHub, après l'essai de redémarrage qui a appliqué les migrations) :  node test/relais/sql.mjs
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais'; // base créée par run.mjs
process.env.DATABASE_URL = base.toString();
process.env.REDIS_URL = process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5';
const { collectProblems } = await import('../../src/services/alerts.js');
const { capacityReport } = await import('../../src/services/capacity.js');
const { query } = await import('../../src/db/pool.js');
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); console.log(`ok — ${what}`); };
let code = 0;
try {
  await query(`INSERT INTO server_stats (server_id, cpu, ram_used, ram_total, net_in_bps, net_out_bps, clients, streams_running) SELECT id, 42, 1, 2, 1000, 250000000, 77, 3 FROM servers ORDER BY id LIMIT 1`);
  const p = await collectProblems();
  check(Array.isArray(p), `contrôles des alertes : toutes les requêtes passent (${p.length} problème(s) relevé(s))`);
  const c = await capacityReport();
  check(c.servers.length >= 1 && c.total.servers === c.servers.length, `capacité : ${c.servers.length} serveur(s)`);
  const pk = c.servers.find((s) => s.peaks)?.peaks;
  check(pk?.['24h']?.clients?.v >= 77 && pk['30d'].net.v >= 250000000 && pk['7d'].cpu.at, 'capacité : pics 24 h / 7 j / 30 j lus dans l\'historique, avec leur date');
  check(c.history_since, 'capacité : début de l\'historique connu');
  console.log('ESSAI REQUÊTES : OK');
} catch (e) { console.error(e.stack || e.message); code = 1; }
process.exit(code);
