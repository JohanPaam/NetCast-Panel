import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkWide } from '../src/routes/lines.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('modification de masse « toutes les lines » : réservée aux admins et aux actions de modification', () => {
  assert.equal(bulkWide({ all: true }, 'forced_server', true), true);
  assert.equal(bulkWide({ all: true }, 'forced_server', false), false); // revendeur
  for (const a of ['delete', 'ban', 'disable', 'kill', 'unban', 'enable', 'inconnue']) assert.equal(bulkWide({ all: true }, a, true), false, a);
  assert.equal(bulkWide({ all: 'true' }, 'forced_server', true), false); // booléen strict
  assert.equal(bulkWide({}, 'forced_server', true), false);
});
