import test from 'node:test';
import assert from 'node:assert/strict';
import { moveUp, moveDown, toTop, toBottom, placeAt } from '../../frontend/src/lib/reorder.js';

const L = ['TF1', 'M6', 'F2', 'F3', 'C+'];
test('ordre des chaînes : monter / descendre une sélection', () => {
  assert.deepEqual(moveUp(L, ['F2']), ['TF1', 'F2', 'M6', 'F3', 'C+']);
  assert.deepEqual(moveUp(L, ['F2', 'F3']), ['TF1', 'F2', 'F3', 'M6', 'C+']);
  assert.deepEqual(moveUp(L, ['TF1', 'M6']), L); // bloc déjà en haut
  assert.deepEqual(moveDown(L, ['TF1', 'F2']), ['M6', 'TF1', 'F3', 'F2', 'C+']);
  assert.deepEqual(moveDown(L, ['C+']), L);
  assert.deepEqual(L, ['TF1', 'M6', 'F2', 'F3', 'C+']); // entrée intacte
});
test('ordre des chaînes : tout en haut / tout en bas / placer avant ou après une cible', () => {
  assert.deepEqual(toTop(L, ['F3', 'M6']), ['M6', 'F3', 'TF1', 'F2', 'C+']);
  assert.deepEqual(toBottom(L, ['TF1']), ['M6', 'F2', 'F3', 'C+', 'TF1']);
  assert.deepEqual(placeAt(L, ['TF1'], 'F3', true), ['M6', 'F2', 'F3', 'TF1', 'C+']);
  assert.deepEqual(placeAt(L, ['C+', 'F3'], 'TF1', false), ['F3', 'C+', 'TF1', 'M6', 'F2']);
  assert.deepEqual(placeAt(L, ['M6'], 'M6'), L); // cible dans la sélection
  assert.deepEqual(placeAt(L, [], 'M6'), L); assert.deepEqual(placeAt(L, ['M6'], 'absente'), L);
  assert.deepEqual(placeAt([1, 2, 3], new Set(['3']), 1, false), [3, 1, 2]); // identifiants numériques, sélection en texte
});
