import test from 'node:test';
import assert from 'node:assert/strict';
import { daysToBuild } from '../src/services/activityRollup.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('daysToBuild : aujourd\'hui toujours, hier jusqu\'à son recalcul après minuit, historique manquant du plus récent au plus ancien', () => {
  const today = '2026-12-02';
  assert.deepEqual(daysToBuild({ today, first: null, built: new Map() }), [today]);                                   // table vide
  assert.deepEqual(daysToBuild({ today, first: '2026-11-29', built: new Map() }), [today, '2026-12-01', '2026-11-30', '2026-11-29']);
  const built = new Map([['2026-12-01', new Date(2026, 11, 1, 23, 50)], ['2026-11-30', new Date(2026, 11, 1, 0, 10)]]);
  assert.deepEqual(daysToBuild({ today, first: '2026-11-29', built }), [today, '2026-12-01', '2026-11-29']);           // hier calculé avant sa fin → refait ; 30/11 fini → gardé
  built.set('2026-12-01', new Date(2026, 11, 2, 0, 5)); built.set('2026-11-29', new Date(2026, 11, 2, 0, 6));
  assert.deepEqual(daysToBuild({ today, first: '2026-11-29', built }), [today]);                                      // tout est à jour
});
