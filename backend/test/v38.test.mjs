import test from 'node:test';
import assert from 'node:assert/strict';
import { segmentsFor, actionFor } from '../src/services/recordings.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('segmentsFor : fichiers minute qui recouvrent le créneau, triés', () => {
  const segs = [180, 0, 60, 120, 240].map((t) => ({ t }));
  assert.deepEqual(segmentsFor(segs, 90, 200).map((s) => s.t), [60, 120, 180]); // 60 couvre 60–120 → contient 90 ; 240 hors créneau
  assert.deepEqual(segmentsFor(segs, 120, 180).map((s) => s.t), [120]);         // bornes exactes : pas de minute en trop
  assert.deepEqual(segmentsFor(segs, 1000, 2000), []);
});

test('actionFor : attente, direct, archive, reprise après redémarrage', () => {
  const now = Date.parse('2026-01-01T12:00:00Z'); const at = (m) => new Date(now + m * 60000).toISOString();
  assert.equal(actionFor({ status: 'waiting', start_at: at(10), end_at: at(70) }, now), null);       // à venir
  assert.equal(actionFor({ status: 'waiting', start_at: at(-10), end_at: at(50) }, now), 'live');    // en cours
  assert.equal(actionFor({ status: 'waiting', start_at: at(-70), end_at: at(-1) }, now), null);      // vient de finir : on laisse l'archiveur fermer la minute
  assert.equal(actionFor({ status: 'waiting', start_at: at(-70), end_at: at(-10) }, now), 'archive');
  assert.equal(actionFor({ status: 'recording', start_at: at(-10), end_at: at(50) }, now), 'resume');
  assert.equal(actionFor({ status: 'recording', start_at: at(-70), end_at: at(-10) }, now), 'finalize');
  assert.equal(actionFor({ status: 'complete', start_at: at(-70), end_at: at(-10) }, now), null);
});
