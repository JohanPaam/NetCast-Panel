// node --test test/v36.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x'; process.env.REDIS_URL ||= 'redis://127.0.0.1:1'; process.env.JWT_SECRET ||= 'x'.repeat(32);
const { sqlValue, idOffsets, exportPath } = await import('../src/services/xuiExport.js');
test('sqlValue : échappement MySQL', () => {
  assert.equal(sqlValue(null), 'NULL'); assert.equal(sqlValue(undefined), 'NULL'); assert.equal(sqlValue(12), '12'); assert.equal(sqlValue(NaN), 'NULL'); assert.equal(sqlValue(true), '1');
  assert.equal(sqlValue("L'Odyssée"), "'L\\'Odyssée'");
  assert.equal(sqlValue('a\\b'), "'a\\\\b'");
  assert.equal(sqlValue('l1\nl2\r'), "'l1\\nl2\\r'");
  assert.equal(sqlValue([1, 2]), "'[1,2]'");
  assert.equal(sqlValue({ a: 'x"y' }), "'{\\\"a\\\":\\\"x\\\\\\\"y\\\"}'");
  assert.equal(sqlValue("'); DROP TABLE lines; --"), "'\\'); DROP TABLE lines; --'");
});
test('idOffsets : identifiants distincts dans la table streams', () => {
  assert.deepEqual(idOffsets([1, 2], [10, 11], [20]), { movie: 0, episode: 0 });               // déjà distincts (base importée de XUI)
  assert.deepEqual(idOffsets([1, 77], [77, 78], [500]), { movie: 100000, episode: 0 });
  assert.deepEqual(idOffsets([1, 77], [77], [77]), { movie: 100000, episode: 200000 });
  assert.deepEqual(idOffsets([1], [5], [5]), { movie: 0, episode: 100000 });
  assert.deepEqual(idOffsets([], [], []), { movie: 0, episode: 0 });
});
test('exportPath : jamais de chemin libre', () => {
  assert.throws(() => exportPath('../../etc/passwd')); assert.throws(() => exportPath('iptv-panel-2026.sql.gz')); assert.throws(() => exportPath('export-xui-../x.sql.gz'));
  assert.match(exportPath('export-xui-2026-11-25T21-52-51.sql.gz'), /exports\/export-xui-2026-11-25T21-52-51\.sql\.gz$/);
});
test.after(() => setTimeout(() => process.exit(), 50));
