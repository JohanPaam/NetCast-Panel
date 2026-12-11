import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveOutput } from '../src/services/lineAuth.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('format de sortie : le format demandé est remplacé par celui que la line autorise', () => {
  assert.equal(resolveOutput({ allowed_outputs: ['ts'] }, 'm3u8'), 'ts');
  assert.equal(resolveOutput({ allowed_outputs: ['m3u8'] }, 'ts'), 'm3u8');
  assert.equal(resolveOutput({ allowed_outputs: ['m3u8', 'ts'] }, 'ts'), 'ts');
  assert.equal(resolveOutput({ allowed_outputs: [] }, 'm3u8'), 'm3u8'); // rien de coché = tout autorisé
  assert.equal(resolveOutput({}, 'ts'), 'ts');
  assert.equal(resolveOutput({ allowed_outputs: ['rtmp'] }, 'ts'), null); // aucun format lisible autorisé : refus
});
