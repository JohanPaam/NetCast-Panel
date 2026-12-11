// Applique les migrations SQL de ./migrations dans l'ordre, une seule fois chacune.
import fs from 'node:fs';
import path from 'node:path';
import { pool } from './pool.js';
import { config } from '../config.js';

/** Migrations à appliquer. Une migration est reconnue par son numéro (préfixe avant « _ ») : un fichier renommé n'est jamais rejoué. */
export function pendingMigrations(files, applied) { const num = (f) => String(f).split('_')[0]; const done = new Set([...applied].map(num)); return files.filter((f) => !applied.has(f) && !done.has(num(f))); }

export async function migrate() {
  const dir = path.join(config.rootDir, 'migrations');
  const t0 = Date.now();
  if (process.argv[1]?.endsWith('migrate.js')) { console.log('[migrate] connexion à PostgreSQL…'); const c = await pool.connect(); c.release(); console.log(`[migrate] connecté en ${Date.now() - t0} ms`); }
  await pool.query(`CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now())`);
  const applied = new Set((await pool.query('SELECT name FROM _migrations')).rows.map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const pending = pendingMigrations(files, applied);
  // --pending : n'applique rien, code de sortie 0 = base à jour, 2 = migrations en attente (installeur)
  if (process.argv.includes('--pending')) { console.log(`[migrate] ${pending.length} migration(s) en attente`); process.exit(pending.length ? 2 : 0); }
  if (!pending.length) { console.log('[migrate] base à jour'); return; }
  for (const f of pending) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    for (let attempt = 1; attempt <= 3; attempt++) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Un ALTER TABLE attend un verrou exclusif : si le panel tourne pendant la mise à jour, une transaction ouverte
        // (import, EPG…) peut bloquer indéfiniment. On n'attend que 20 s, puis on coupe les connexions qui bloquent.
        await client.query("SET LOCAL lock_timeout = '20s'");
        await client.query("SET LOCAL statement_timeout = '5min'");
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        console.log(`[migrate] applied ${f} (${Date.now() - t0} ms)`);
        client.release();
        break;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        if (e.code === '55P03' && attempt < 3) {
          console.warn(`[migrate] ${f} : verrou occupé par le panel en cours d'exécution, fermeture des connexions bloquantes (essai ${attempt}/3)…`);
          await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                               WHERE datname = current_database() AND pid <> pg_backend_pid()
                                 AND (state = 'idle in transaction' OR xact_start < now() - interval '15 seconds')`).catch(() => {});
          client.release();
          continue;
        }
        console.error(`[migrate] FAILED ${f}:`, e.message);
        client.release();
        throw e;
      }
    }
  }
}

if (process.argv[1] && process.argv[1].endsWith('migrate.js')) {
  migrate().then(() => process.exit(0)).catch(() => process.exit(1));
}

/**
 * Index de recherche texte de l'historique des connexions (user-agent, ISP), créés en tâche de fond après le démarrage :
 * CONCURRENTLY ne bloque pas l'écriture des connexions pendant la construction (plusieurs millions de lignes), mais ne peut pas tourner dans une migration.
 */
export async function ensureActivityIndexes() {
  for (const col of ['user_agent', 'isp']) {
    const name = `idx_line_activity_${col}_trgm`;
    try {
      const idx = (await pool.query(`SELECT i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = $1`, [name])).rows[0];
      if (idx?.indisvalid) continue;
      if (idx) await pool.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`); // construction interrompue par un redémarrage
      await pool.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON line_activity USING gin (${col} gin_trgm_ops)`);
    } catch (e) { console.warn(`index ${name} :`, e.message); }
  }
}
