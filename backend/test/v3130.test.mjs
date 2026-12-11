import test from 'node:test';
import assert from 'node:assert/strict';
import { guideWindow } from '../src/routes/clientPlayer.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('guide client : fenêtre bornée et arrondie à la demi-heure', () => {
  const now = Date.UTC(2026, 11, 9, 20, 47, 12);
  assert.deepEqual(guideWindow({ from: '2026-12-09T20:47:12Z', hours: '6' }, now), { from: Date.UTC(2026, 11, 9, 20, 30), hours: 6 });
  assert.deepEqual(guideWindow({}, now), { from: Date.UTC(2026, 11, 9, 20, 30), hours: 6 }); // sans paramètre : maintenant
  assert.equal(guideWindow({ from: 'n\'importe quoi', hours: '999' }, now).hours, 12);
  assert.equal(guideWindow({ hours: '0' }, now).hours, 6);
  // jamais plus de 8 jours en arrière ni 15 jours en avant (pas d'aspiration de toute la table)
  assert.equal(guideWindow({ from: '2020-01-01T00:00:00Z' }, now).from, Date.UTC(2026, 11, 1, 20, 30));
  assert.equal(guideWindow({ from: '2030-01-01T00:00:00Z' }, now).from, Date.UTC(2026, 11, 24, 20, 30));
});
