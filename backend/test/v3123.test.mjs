import test from 'node:test';
import assert from 'node:assert/strict';
import { fullVerdict, showRefusalVideo } from '../src/services/lineAuth.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('line pleine : refus immédiat des nouveaux appareils, pas de ceux déjà connectés', () => {
  const active = [{ ip: '1.1.1.1', ua: 'vlc' }, { ip: '2.2.2.2', ua: 'tivi' }];
  assert.equal(fullVerdict(active, 2, '3.3.3.3', 'vlc'), true);
  assert.equal(fullVerdict(active, 2, '1.1.1.1', 'vlc'), false); // zapping : passe par le contrôle complet (remplacement)
  assert.equal(fullVerdict(active, 3, '3.3.3.3', 'vlc'), false);
});

test('vidéo de refus : réservée aux petites lines', () => {
  assert.equal(showRefusalVideo({ max_connections: 2 }), true);
  assert.equal(showRefusalVideo({ max_connections: 500 }), false);
  assert.equal(showRefusalVideo({ max_connections: 1, is_restreamer: true }), false);
});
