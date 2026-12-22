// 3.18.0 — essai réel de la sauvegarde (workflow GitHub : Ubuntu, PostgreSQL, Redis, pg_dump) :  node test/relais/dump.mjs
// Vérifie : mot de passe absent des arguments de pg_dump, une seule sauvegarde à la fois, avancement, annulation propre.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const ADMIN = process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
const PASS = 'Mot2Passe-essai-dump'; // rôle créé pour l'essai, supprimé à la fin
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); console.log(`ok — ${what}`); };
const pgDumps = () => fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)).map((p) => { try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0').join(' '); } catch { return ''; } }).filter((c) => /(^|\/|\s)pg_dump\s/.test(c));

const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
await admin.query('DROP TABLE IF EXISTS dumptest_big'); await admin.query('DROP ROLE IF EXISTS dumptest');
await admin.query(`CREATE ROLE dumptest LOGIN SUPERUSER PASSWORD '${PASS}'`);
await admin.query("CREATE TABLE dumptest_big AS SELECT g AS id, md5(g::text) || md5((g * 7)::text) AS v FROM generate_series(1, 700000) g");

const u = new URL(ADMIN); u.username = 'dumptest'; u.password = PASS;
process.env.DATABASE_URL = u.toString();
process.env.REDIS_URL = process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dumptest-'));
const { createDump, dumpComplete, backupDir } = await import('../../src/services/backup.js');
const { redis } = await import('../../src/lib/redis.js');
let code = 0;
try {
  await redis.del('backup:dump:lock');
  const seen = [];
  const a = createDump({ onProgress: (p) => seen.push(p) });
  await sleep(2500);
  const procs = pgDumps();
  check(procs.length === 1, `un seul pg_dump en cours (${procs.length})`);
  check(!procs.some((c) => c.includes(PASS)), 'le mot de passe n\'est dans les arguments d\'aucun pg_dump');
  check(procs[0].includes('dumptest@'), 'pg_dump reçoit l\'adresse sans mot de passe');
  const second = await createDump().then(() => 'lancée', (e) => (e.busy ? 'refusée' : `erreur ${e.message}`));
  check(second === 'refusée', `une seconde sauvegarde pendant la première est refusée (${second})`);
  check(pgDumps().length === 1, 'toujours un seul pg_dump');
  const r = await a;
  check(fs.existsSync(r.file) && r.size > 1e6 && (await dumpComplete(r.file)), `sauvegarde complète (${(r.size / 1e6).toFixed(1)} Mo)`);
  check(seen.length >= 2 && seen.at(-1).bytes > 0 && seen.at(-1).seconds >= 1, `avancement reçu (${seen.length} mesures, ${seen.at(-1)?.bytes} octets)`);
  check(!(await redis.get('backup:dump:lock')), 'verrou libéré après la sauvegarde');

  const before = fs.readdirSync(backupDir()).length;
  const ac = new AbortController();
  const c = createDump({ signal: ac.signal }).then(() => 'terminée', (e) => e.message);
  await sleep(2000); ac.abort();
  check(/annulée/.test(await c), 'sauvegarde annulée : erreur « Sauvegarde annulée »');
  await sleep(1000);
  check(pgDumps().length === 0, 'plus aucun pg_dump après l\'annulation');
  check(fs.readdirSync(backupDir()).length === before, 'fichier partiel supprimé');
  check(!(await redis.get('backup:dump:lock')), 'verrou libéré après l\'annulation');
  console.log('ESSAI SAUVEGARDE : OK');
} catch (e) { console.error(e.message); code = 1; }
finally {
  await admin.query('DROP TABLE IF EXISTS dumptest_big').catch(() => {}); await admin.query('DROP ROLE IF EXISTS dumptest').catch(() => {}); await admin.end().catch(() => {});
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(code);
}
