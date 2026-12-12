// v3.15.0 : page Versions — comparaison de versions, lecture de la release, argument et vérification d'archive de l'assistant root
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cmpVersions, isTag, fetchLatest, mergeRun } from '../src/lib/versions.js';

test('comparaison de versions', () => {
  assert.equal(cmpVersions('3.14.10', '3.14.9'), 1);
  assert.equal(cmpVersions('3.14.9', '3.14.10'), -1);
  assert.equal(cmpVersions('3.15.0', '3.14.99'), 1);
  assert.equal(cmpVersions('4.0.0', '3.99.99'), 1);
  assert.equal(cmpVersions('v3.15.0', '3.15.0'), 0);
  assert.equal(cmpVersions('3.15', '3.15.0'), 0);
});

const BAD = ['3.15.0', 'v3.15', 'v3.15.0 ', ' v3.15.0', 'v3.15.0;id', 'v3.15.0 --help', '../v3.15.0', '/tmp/v3.15.0', 'v3.15.0/..', 'v3.15.x', 'v3.15.0-rc1', 'latest', '', '$(id)', 'v3.15.0\nv1.0.0', 'v99999.1.1'];
test('numéro de version : vX.Y.Z accepté, tout le reste refusé (service)', () => {
  for (const ok of ['v3.15.0', 'v3.14.10', 'v10.0.1']) assert.ok(isTag(ok), ok);
  for (const bad of [...BAD, null, undefined, 3, ['v3.15.0']]) assert.ok(!isTag(bad), JSON.stringify(bad));
});

test('dernière release : erreurs en clair, sans le jeton', async () => {
  const token = 'JETON_DE_TEST_SECRET_0123456789';
  const res = (status, body) => async (url, opts) => { assert.equal(opts.headers.authorization, `Bearer ${token}`); assert.ok(!url.includes(token)); return { status, ok: status === 200, json: async () => body }; };
  for (const [status, re] of [[401, /401/], [404, /404/], [403, /403/], [500, /500/]]) {
    const e = await fetchLatest({ token, fetchFn: res(status, {}) }).then(() => null, (x) => x);
    assert.match(e.message, re); assert.ok(!e.message.includes(token) && !e.message.includes('SECRET'), 'le jeton n\'apparaît pas dans le message');
  }
  const net = await fetchLatest({ token, fetchFn: async () => { throw Object.assign(new TypeError(`fetch failed ${token}`), { cause: { code: 'ENOTFOUND' } }); } }).then(() => null, (x) => x);
  assert.match(net.message, /injoignable \(ENOTFOUND\)/); assert.ok(!net.message.includes(token));
  assert.deepEqual(await fetchLatest({ token, fetchFn: res(200, { tag_name: 'v3.15.1', published_at: '2026-12-13T10:00:00Z', body: 'notes' }) }), { latest: '3.15.1', published_at: '2026-12-13T10:00:00Z', notes: 'notes' });
  await assert.rejects(fetchLatest({ token, fetchFn: res(200, { tag_name: 'v3.15.1; rm -rf /' }) }), /inattendu/);
});

test('état d\'une mise à jour : étapes du service puis de l\'assistant', () => {
  const run = { version: '3.15.1', from: '3.15.0', started: 1_000_000, step: 'backup', status: 'running', backup: null };
  assert.equal(mergeRun(null, null), null);
  assert.equal(mergeRun(run, null, 1_001_000).step, 'backup');
  const h = { ...run, step: 'helper', backup: 'b.sql.gz' };
  assert.deepEqual(mergeRun(h, null, 1_001_000), { version: '3.15.1', from: '3.15.0', started_at: 1_000_000, backup: 'b.sql.gz', step: 'download', status: 'running', error: null });
  assert.equal(mergeRun(h, { version: 'v3.15.1', step: 'install', status: 'running', error: '', at: 1010 }, 1_011_000).step, 'install');
  assert.equal(mergeRun(h, { version: 'v3.15.1', step: 'done', status: 'ok', error: '', at: 1100 }, 1_101_000).status, 'done');
  assert.equal(mergeRun(h, { version: 'v3.15.1', step: 'verify', status: 'failed', error: 'somme', at: 1005 }, 1_006_000).error, 'somme');
  // état d'une mise à jour précédente (autre version, ou plus ancien que le lancement) : ignoré
  assert.equal(mergeRun(h, { version: 'v3.15.0', step: 'done', status: 'ok', at: 1100 }, 1_101_000).status, 'running');
  assert.equal(mergeRun(h, { version: 'v3.15.1', step: 'done', status: 'ok', at: 900 }, 1_001_000).status, 'running');
  assert.equal(mergeRun(h, null, 1_000_000 + 46 * 60e3).status, 'failed');
});

// ---- Assistant root (bash) : lancé tel quel, sans droits root ----
const HELPER = fileURLToPath(new URL('../../deploy/iptv-panel-helper', import.meta.url));
const ROOT = /^UPD_ROOT="([a-z-]+)"/m.exec(fs.readFileSync(HELPER, 'utf8').replace(/^UPD_REPO="[^"]*"; /m, ''))?.[1];
const noBash = process.platform === 'win32' && !process.env.UPD_BASH_TESTS && 'bash : lancé sous Linux (CI)';
const helper = (...args) => { const r = spawnSync('bash', [HELPER, ...args], { encoding: 'utf8', input: '\n' }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };

test('assistant : panel-update n\'accepte qu\'un numéro vX.Y.Z', { skip: noBash }, () => {
  for (const bad of BAD) { const r = helper('panel-update', bad); assert.equal(r.code, 2, `${JSON.stringify(bad)} → ${r.out}`); assert.match(r.out, /version invalide/); }
  for (const extra of [['v3.15.0', 'v3.15.1'], ['v3.15.0', '--force'], []]) assert.equal(helper('panel-update', ...extra).code, 2);
  // format accepté : on atteint le contrôle suivant (droits root), rien n'est lancé
  if (process.getuid?.() !== 0) { const r = helper('panel-update', 'v3.15.0'); assert.equal(r.code, 1, r.out); assert.match(r.out, /root requis/); }
});

test('assistant : vérification de l\'archive', { skip: noBash }, () => {
  assert.ok(ROOT, 'UPD_ROOT lu dans l\'assistant');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  // fabrique <dir>/<nom>/pkg.tar.gz + SHA256SUMS ; tarArgs : options tar supplémentaires (chemins piégés)
  const make = (name, { root = ROOT, version = '3.15.1', tarArgs = '', sums = '' } = {}) => {
    const d = path.join(dir, name); fs.mkdirSync(path.join(d, root, 'backend'), { recursive: true });
    fs.writeFileSync(path.join(d, root, 'install.sh'), '#!/bin/bash\n'); fs.writeFileSync(path.join(d, root, 'evil'), 'x');
    fs.writeFileSync(path.join(d, root, 'backend', 'package.json'), JSON.stringify({ name: 'x', version }, null, 2));
    const r = spawnSync('bash', ['-c', `cd "$1" && tar -czf pkg.tar.gz ${tarArgs} "$2" && { [ -n "$3" ] && echo "$3  $4.tar.gz" || echo "$(sha256sum pkg.tar.gz | cut -c1-64)  $4.tar.gz"; } > SHA256SUMS`, 'sh', d, root, sums, ROOT], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return (tag, cur) => helper('panel-update-verify', path.join(d, 'pkg.tar.gz'), path.join(d, 'SHA256SUMS'), tag, cur);
  };
  try {
    let r = make('bonne')('v3.15.1', '3.15.0'); assert.equal(r.code, 0, r.out); assert.match(r.out, /archive vérifiée/);
    r = make('dix', { version: '3.14.10' })('v3.14.10', '3.14.9'); assert.equal(r.code, 0, r.out);
    r = make('somme', { sums: 'a'.repeat(64) })('v3.15.1', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /somme SHA-256 incorrecte/);
    r = make('racine', { root: 'autre-dossier' })('v3.15.1', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /hors du dossier/);
    r = make('ancienne', { version: '3.14.9' })('v3.14.9', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /pas plus récente/);
    r = make('meme', { version: '3.15.0' })('v3.15.0', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /pas plus récente/);
    r = make('autre-version')('v3.15.2', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /contient la version 3\.15\.1/);
    r = make('points', { tarArgs: `--transform 's,^${ROOT}/evil$,${ROOT}/../evil,'` })('v3.15.1', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /« \.\. »/);
    r = make('absolu', { tarArgs: `-P --transform 's,^${ROOT}/evil$,/tmp/evil,'` })('v3.15.1', '3.15.0'); assert.equal(r.code, 1); assert.match(r.out, /hors du dossier/);
    // arguments de la commande interne : version au mauvais format refusée
    assert.equal(helper('panel-update-verify', 'a', 'b', '3.15.1', '3.15.0').code, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('assistant : les commandes internes sont refusées derrière sudo', { skip: noBash }, () => {
  for (const c of ['panel-update-run', 'panel-update-verify']) {
    const r = spawnSync('bash', [HELPER, c, 'v3.15.1'], { encoding: 'utf8', env: { ...process.env, SUDO_UID: '1000' } });
    assert.equal(r.status, 2); assert.match(r.stdout, /commande interne/);
  }
});
