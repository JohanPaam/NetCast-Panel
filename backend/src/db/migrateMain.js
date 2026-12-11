// Changement de serveur main (v2.9.5) — exécuté par install.sh --migrate-main sur le NOUVEAU main, après restauration de la base.
//   node src/db/migrateMain.js fix --ip <ip publique du nouveau main> [--merge-edge <id de l'ancien edge devenu main>]
//       → servers #1 = ce serveur (hôte, en ligne) ; si cette machine était un edge, toutes les références à son ancien id
//         (flux, VOD, lines forcées, domaines, dossiers VOD, relais…) sont réécrites vers 1 et son ancienne ligne supprimée ;
//         le réglage « edge_main_host » est aligné sur la nouvelle IP.
//   node src/db/migrateMain.js repair-edges
//       → pour chaque edge : ouvre PostgreSQL / Redis de CE main à son IP et réécrit son .env (DATABASE_URL, REDIS_URL, MAIN_URL)
//         par SSH, puis le redémarre (= bouton « Réparer l'accès » de la page Serveurs, pour tous les edges d'un coup).
import { pool, one, many, query } from './pool.js';
import { loadSettings } from '../lib/settings.js';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const isIp = (v) => /^(\d{1,3}\.){3}\d{1,3}$/.test(String(v || ''));

async function fix() {
  const ip = opt('--ip'); const oldId = Number(opt('--merge-edge')) || 0;
  if (!isIp(ip)) throw new Error('--ip <ip publique du nouveau main> requis');
  if (oldId === 1) throw new Error('--merge-edge : l\'id 1 est déjà le main');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const main = (await c.query('SELECT id, name, host FROM servers WHERE id=1')).rows[0];
    if (!main) throw new Error('aucun serveur #1 (main) dans la sauvegarde restaurée');
    await c.query(`UPDATE servers SET host=$1, status='online', type='main', enabled=true WHERE id=1`, [ip]);
    console.log(`[migrate-main] serveur #1 « ${main.name} » : hôte ${main.host} → ${ip}`);
    if (oldId) {
      const edge = (await c.query('SELECT id, name, host FROM servers WHERE id=$1', [oldId])).rows[0];
      if (!edge) console.log(`[migrate-main] ancien edge #${oldId} absent de la base (déjà fusionné ?)`);
      else {
        // colonnes INTEGER *server_id et INTEGER[] *server_ids de toutes les tables : réécriture oldId → 1
        const cols = (await c.query(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema='public' AND (column_name ~ 'server_id$' OR column_name ~ 'server_ids$') AND table_name <> 'servers'`)).rows;
        for (const col of cols) {
          const t = `"${col.table_name}"`, k = `"${col.column_name}"`;
          const r = col.data_type === 'ARRAY'
            ? await c.query(`UPDATE ${t} SET ${k} = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(array_replace(${k}, $1::int, 1)) x) WHERE $1 = ANY(${k})`, [oldId])
            : await c.query(`UPDATE ${t} SET ${k} = 1 WHERE ${k} = $1`, [oldId]);
          if (r.rowCount) console.log(`[migrate-main]   ${col.table_name}.${col.column_name} : ${r.rowCount} ligne(s) → serveur 1`);
        }
        // JSONB clé = id de serveur (streams.server_modes : {"<id>": mode} ; streams.relay_map : {"<id>": <id source>})
        for (const k of ['server_modes', 'relay_map']) {
          const r = await c.query(`UPDATE streams SET ${k} = (${k} - $1::text) || jsonb_build_object('1', ${k}->$1::text) WHERE ${k} ? $1::text`, [String(oldId)]);
          if (r.rowCount) console.log(`[migrate-main]   streams.${k} (clé) : ${r.rowCount} flux → serveur 1`);
        }
        // relay_map valeur = id du serveur source (nombre ou texte)
        const rv = await c.query(`UPDATE streams SET relay_map = (SELECT jsonb_object_agg(key, CASE WHEN value::text IN ($1, '"' || $1 || '"') THEN to_jsonb(1) ELSE value END) FROM jsonb_each(relay_map)) WHERE relay_map::text LIKE '%' || $1 || '%' AND relay_map <> '{}'::jsonb`, [String(oldId)]);
        if (rv.rowCount) console.log(`[migrate-main]   streams.relay_map (source) : ${rv.rowCount} flux → serveur 1`);
        // un relais « du main vers lui-même » n'a plus de sens après la fusion : retiré
        await c.query(`UPDATE streams SET relay_map = relay_map - '1' WHERE relay_map->>'1' = '1'`);
        await c.query('DELETE FROM servers WHERE id=$1', [oldId]);
        console.log(`[migrate-main] ancien edge #${oldId} « ${edge.name } » (${edge.host}) fusionné dans le main #1 et supprimé`);
      }
    }
    // certificats SSL : ils n'existent pas sur cette machine → re-demandés (bouton « Appliquer » de Domaines, commande apply-domains,
    // ou automatiquement par le renouvellement quotidien) dès que les DNS pointent ici
    const d = await c.query(`UPDATE domains SET ssl_status='pending', ssl_info=NULL, ssl_error=NULL WHERE server_id=1 AND ssl_enabled`);
    if (d.rowCount) console.log(`[migrate-main] ${d.rowCount} domaine(s) SSL du main à re-certifier (DNS → ${ip}, puis Domaines → Appliquer)`);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  // écriture directe (le panel est arrêté pendant la migration et recharge ses réglages au démarrage)
  await query(`INSERT INTO settings (key, value) VALUES ('edge_main_host', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(ip)]);
  console.log(`[migrate-main] réglage edge_main_host = ${ip} (adresse directe du main pour les edges)`);
  // Services (v2.9.25+) : les serveurs référencés dans services_config / service_hosting suivent la fusion oldId → 1
  if (oldId) {
    const row = await one(`SELECT value FROM settings WHERE key='services_config'`).catch(() => null);
    if (row?.value) {
      const c = row.value; const fix1 = (v) => (Number(v) === oldId ? 1 : v);
      for (const k of ['client']) if (c[k]) c[k].server = fix1(c[k].server);
      if (c.api) c.api.servers = [...new Set((c.api.servers || []).map(fix1))];
      await query(`UPDATE settings SET value=$1::jsonb, updated_at=now() WHERE key='services_config'`, [JSON.stringify(c)]);
      await query(`INSERT INTO settings (key, value) VALUES ('service_hosting', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify({ client: c.client?.server ?? null })]);
      console.log(`[migrate-main] services_config : serveur ${oldId} → 1`);
    }
  }
  const edges = await many(`SELECT id, name, host FROM servers WHERE id <> 1 AND enabled = true ORDER BY id`);
  console.log(edges.length ? `[migrate-main] ${edges.length} edge(s) à réaligner : ${edges.map((e) => `#${e.id} ${e.name} (${e.host})`).join(', ')}` : '[migrate-main] aucun edge');
}

async function repairEdges() {
  await loadSettings(true);
  const { repairEdgeAccess } = await import('../services/serverService.js');
  const edges = await many(`SELECT * FROM servers WHERE id <> 1 AND enabled = true ORDER BY id`);
  if (!edges.length) { console.log('[migrate-main] aucun edge à réaligner'); return; }
  let ko = 0;
  for (const s of edges) {
    process.stdout.write(`[migrate-main] edge #${s.id} ${s.name} (${s.host}) : `);
    try { const r = await repairEdgeAccess(s); console.log(r.ok ? 'OK' : `ÉCHEC\n${r.output}`); if (!r.ok) ko++; }
    catch (e) { console.log(`ÉCHEC (${e.message})`); ko++; }
  }
  if (ko) { console.log(`[migrate-main] ${ko} edge(s) en échec : vérifiez leurs identifiants SSH dans Serveurs puis « Réparer l'accès »`); process.exitCode = 2; }
}

/** Domaines du main : server_name nginx + certificats Let's Encrypt (à lancer quand les DNS pointent vers ce serveur) */
async function applyDomains() {
  await loadSettings(true);
  const { applyServer } = await import('../services/domainService.js');
  const r = await applyServer(1, { ssl: true });
  console.log(`[migrate-main] domaines du main appliqués : ${Array.isArray(r) ? r.join(' | ') : JSON.stringify(r)}`);
  const bad = await many(`SELECT name, ssl_error FROM domains WHERE server_id=1 AND ssl_enabled AND ssl_status <> 'ok'`);
  if (bad.length) { console.log(`[migrate-main] SSL non obtenu pour : ${bad.map((d) => `${d.name}${d.ssl_error ? ` (${d.ssl_error.slice(0, 120)})` : ''}`).join(', ')}`); process.exitCode = 2; }
}

try {
  if (cmd === 'fix') await fix();
  else if (cmd === 'repair-edges') await repairEdges();
  else if (cmd === 'apply-domains') await applyDomains();
  else { console.error('usage : migrateMain.js fix --ip <ip> [--merge-edge <id>] | repair-edges | apply-domains'); process.exitCode = 1; }
} catch (e) { console.error(`[migrate-main] ERREUR : ${e.message}`); process.exitCode = 1; }
finally { await pool.end().catch(() => {}); try { const { redis } = await import('../lib/redis.js'); redis.disconnect(); } catch {} setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); }
