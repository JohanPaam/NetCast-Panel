// node --test test/v342.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x'; process.env.REDIS_URL ||= 'redis://127.0.0.1:1'; process.env.JWT_SECRET ||= 'x'.repeat(32);
const { nextBackupRate } = await import('../src/services/backup.js');
test('débit de sauvegarde asservi au CPU', () => {
  const M = 1024 * 1024;
  assert.equal(nextBackupRate(4 * M, 80, 20), 2 * M);          // 4 fois trop de CPU : divisé par 2 au plus par mesure
  assert.equal(nextBackupRate(4 * M, 25, 20), Math.round(4 * M * 0.8));
  assert.equal(nextBackupRate(4 * M, 20, 20), 4 * M);
  assert.equal(nextBackupRate(4 * M, 5, 20), 6 * M);           // marge : ×1,5 au plus
  assert.equal(nextBackupRate(200 * 1024, 100, 20), 128 * 1024); // plancher
  assert.equal(nextBackupRate(30 * M, 1, 20), 32 * M);         // plafond
  assert.equal(nextBackupRate(4 * M, 0, 20), 6 * M);           // aucune mesure : pas de division par zéro
});
test.after(() => setTimeout(() => process.exit(), 50));
