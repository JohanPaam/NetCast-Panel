import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingMigrations } from '../src/db/migrate.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('migrations : un fichier renommé n\'est pas rejoué, un nouveau numéro l\'est', () => {
  const applied = new Set(['001_init.sql', '006_v15_ancien_nom.sql', '007_x.sql']);
  assert.deepEqual(pendingMigrations(['001_init.sql', '006_v15_base.sql', '007_x.sql', '008_nouveau.sql'], applied), ['008_nouveau.sql']);
  assert.deepEqual(pendingMigrations(['001_init.sql', '002_b.sql'], new Set()), ['001_init.sql', '002_b.sql']);
  assert.deepEqual(pendingMigrations(['010_a.sql'], new Set(['001_a.sql'])), ['010_a.sql']); // 010 n'est pas 001
});
