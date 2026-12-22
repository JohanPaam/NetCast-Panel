// 3.18.0 — sauvegarde avant mise à jour : mot de passe hors des arguments, état de la mise à jour (annulée, passée, interrompue)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pgConn } from '../src/lib/pgconn.js';
import { mergeRun } from '../src/lib/versions.js';

test('adresse PostgreSQL : le mot de passe sort de l\'adresse', () => {
  assert.deepEqual(pgConn('postgres://iptv:secret@127.0.0.1:5432/iptv'), { dbname: 'postgres://iptv@127.0.0.1:5432/iptv', env: { PGPASSWORD: 'secret' } });
  const enc = pgConn('postgres://iptv:p%40ss%3Aw%2Frd@db.test:5432/iptv?sslmode=require');
  assert.equal(enc.env.PGPASSWORD, 'p@ss:w/rd'); assert.equal(enc.dbname, 'postgres://iptv@db.test:5432/iptv?sslmode=require');
  assert.deepEqual(pgConn('postgres://iptv@127.0.0.1/iptv'), { dbname: 'postgres://iptv@127.0.0.1/iptv', env: {} });
  assert.deepEqual(pgConn('dbname=iptv'), { dbname: 'dbname=iptv', env: {} });
  for (const u of ['postgres://iptv:secret@127.0.0.1:5432/iptv', 'postgresql://a:b%20c@h/d']) assert.ok(!pgConn(u).dbname.includes(pgConn(u).env.PGPASSWORD) && !/:[^/@]+@/.test(pgConn(u).dbname));
});

test('aucun appel à pg_dump / psql ne reçoit l\'adresse complète en argument', () => {
  const src = (f) => fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
  const backup = src('../src/services/backup.js');
  for (const l of backup.split('\n').filter((x) => /spawn\((?:'nice', \[.*)?'(pg_dump|psql|pg_restore)'/.test(x))) { assert.ok(!/connectionString|, url\]/.test(l), l.trim().slice(0, 120)); assert.match(l, /pg\.dbname/); assert.match(l, /pg\.env/); }
  const sh = src('../../install.sh').split('\n').filter((l) => !/^\s*#/.test(l));
  for (const l of sh) { if (/"\$(DB_URL|DATABASE_URL)"/.test(l) && /\b(psql|pg_dump|pg_restore)\b/.test(l)) assert.match(l, /pg_url "\$(DB_URL|DATABASE_URL)"|pg_pass|PGPASSWORD/, l.trim().slice(0, 140)); }
  assert.ok(!sh.some((l) => /psql -c .*PASSWORD '\$pw'/.test(l)), 'le mot de passe du rôle passe par l\'entrée standard');
});

const noBash = process.platform === 'win32' && !process.env.UPD_BASH_TESTS && 'bash : lancé sous Linux (CI)';
test('installeur : pg_pass et pg_url', { skip: noBash }, () => {
  const fns = fs.readFileSync(fileURLToPath(new URL('../../install.sh', import.meta.url)), 'utf8').split('\n').filter((l) => /^pg_(pass|url)\(\) /.test(l)).join('\n');
  // script écrit dans un fichier : passé en argument, ses barres obliques inverses seraient modifiées sous Windows
  const file = path.join(os.tmpdir(), `pgfn-${process.pid}.sh`);
  const run = (code) => { fs.writeFileSync(file, `${fns}\n${code}\n`); try { return spawnSync('bash', [file], { encoding: 'utf8' }).stdout; } finally { fs.rmSync(file, { force: true }); } };
  assert.equal(run(`pg_pass 'postgres://iptv:secret@127.0.0.1:5432/iptv'`), 'secret');
  assert.equal(run(`pg_url 'postgres://iptv:secret@127.0.0.1:5432/iptv'`), 'postgres://iptv@127.0.0.1:5432/iptv');
  assert.equal(run(`pg_pass 'postgres://iptv:p%40ss%3Aw@h/d'`), 'p@ss:w');
  assert.equal(run(`pg_pass 'postgres://iptv@h/d'`), '');
  assert.equal(run(`pg_url 'postgres://iptv@h/d'`), 'postgres://iptv@h/d');
});

test('état de la mise à jour : avancement, sauvegarde passée, annulation, interruption', () => {
  const run = { version: '3.18.1', from: '3.18.0', started: 1_000_000, step: 'backup', status: 'running', backup: null, beat: 1_010_000, progress: { bytes: 5_000_000, seconds: 10 } };
  assert.deepEqual(mergeRun(run, null, 1_011_000).progress, { bytes: 5_000_000, seconds: 10 });
  assert.equal(mergeRun({ ...run, step: 'launch' }, null, 1_011_000).progress, undefined, 'l\'avancement ne concerne que l\'étape de sauvegarde');
  // plus de nouvelles du processus qui sauvegardait (panel redémarré) : la mise à jour est déclarée interrompue
  const lost = mergeRun(run, null, 1_010_000 + 61_000);
  assert.equal(lost.status, 'failed'); assert.match(lost.error, /interrompue/);
  assert.equal(mergeRun(run, null, 1_010_000 + 30_000).status, 'running');
  assert.equal(mergeRun({ ...run, status: 'cancelled' }, null, 1_500_000).status, 'cancelled');
  assert.equal(mergeRun({ ...run, step: 'helper', backup_skipped: true }, null, 1_011_000).backup_skipped, true);
  assert.equal(mergeRun({ ...run, step: 'helper' }, null, 1_011_000).backup_skipped, undefined);
});
